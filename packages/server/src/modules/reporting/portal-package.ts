import { comparativeSource } from './package-comparative.js';
import { supplementaryDigest } from './package-calculation.js';
import { accountingGeneration, nativePortalJournalWorkspaceHint } from '../fieldwork/public.js';
import { packageValidationStatus } from './package-validation.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { requireNativePortalTerms } from '../commercial/public.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { financeIdentity, portalFinanceSnapshot, type PortalFinanceGrant } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { cashFacts } from './cash-review.js';
import { clientPresentation } from './package-presentation.js';
import { BUILD_PACKAGE, packageRequestHash, readPackageRequest } from './package-request.js';
import { currentStatementPin } from './statement-pins.js';
import { statementHash } from './statement-json.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied', 'Package unavailable.');
const stale = () => new UiError(409, 'revision.stale', 'Refresh the package and review the current report.');
class PackageUnavailable extends UiError {
  constructor() { super(400, 'gate.blocked', 'The report is unavailable for management approval.'); }
}
const unavailable = () => new PackageUnavailable();
const conflict = () => new UiError(409, 'idempotency.conflict');
const guid = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const input = z.strictObject({ decision: z.enum(['APPROVED', 'CHANGES_REQUIRED', 'REJECTED']),
  requestId: guid, expectedLatestDecisionId: guid.nullable(), expectedHash: hash, reviewed: z.boolean(),
  presentationRevisionId: guid.nullable(), presentationCompositionId: guid.nullable(), compositionManifestDigest: hash.nullable(),
  evidenceReference: z.string().trim().min(1).max(2000).refine(v => !v.includes('\0')),
  comment: z.string().trim().max(4000).refine(v => !v.includes('\0')).nullish().transform(v => v ?? '') });

async function membership(tx: Tx, grants: PortalFinanceGrant[], packageId: string) {
  if (!guid.safeParse(packageId).success || !grants.length) throw denied();
  const record = await tx.financialPackage.findFirst({ where: { id: packageId,
    build: { firmId: grants[0]!.firmId, engagementId: { in: grants.map(g => g.engagementId) },
      operation: { state: 'COMPLETED', type: BUILD_PACKAGE } } },
    select: { build: { select: { clientId: true, engagementId: true } } } });
  const grant = grants.find(g => g.engagementId === record?.build.engagementId && g.clientId === record.build.clientId);
  if (!grant) throw denied();
  return grant;
}

async function currentSeal(tx: Tx, packageId: string, facts: Awaited<ReturnType<typeof cashFacts>>,
  prior: Awaited<ReturnType<typeof comparativeSource>>) {
  const { scope } = facts;
  // Never substitute a prior composition when the latest candidate has gone stale.
  const seal = await tx.statementComposition.findFirst({ where: { pin: { packageId, predecessorId: { not: null }, package: { build: scope } } },
    orderBy: [{ selectedAt: 'desc' }, { id: 'desc' }], include: { pin: { include: {
      package: { select: { calculationHash: true } },
      artifacts: { select: { format: true, renderId: true, render: { select: { digest: true, state: true } } } },
    } } } });
  if (!seal) return null;
  const { pin } = seal;
  const c = await clientPresentation(tx, packageId, pin.layoutId, facts, prior);
  if (!c.validated || !currentStatementPin(c, pin)) throw unavailable();
  const { calculationHash: packageHash } = pin.package;
  const formats = ['pdf', 'docx', 'xlsx'].map(Format => {
    const a = pin.artifacts.find(a => a.format === Format);
    if (!a?.render.digest || a.render.state !== 'COMPLETED') throw unavailable();
    return { Format, ArtifactId: a.renderId, ArtifactSha256Hex: a.render.digest };
  });
  if (statementHash({ Version: 'statement-composition.v1', PresentationRevisionId: pin.id,
    PackageCalculationHash: packageHash, Formats: formats }) !== seal.manifestDigest) throw unavailable();
  const composition = { presentationRevisionId: pin.id, compositionId: seal.id, compositionManifestDigest: seal.manifestDigest,
    pdfSha256Hex: formats[0]!.ArtifactSha256Hex, wordSha256Hex: formats[1]!.ArtifactSha256Hex,
    excelSha256Hex: formats[2]!.ArtifactSha256Hex, selectedAt: seal.selectedAt.toISOString() };
  return { pdfId: formats[0]!.ArtifactId, composition };
}

async function current(tx: Tx, grants: PortalFinanceGrant[], packageId: string, authorized?: PortalFinanceGrant) {
  const grant = authorized ?? await membership(tx, grants, packageId);
  const { firmId, clientId, engagementId } = grant;
  const scope = { firmId, clientId, engagementId };
  const facts = await cashFacts(tx, scope, packageId, null);
  if (!facts.view.approved) throw unavailable();
  const pkg = await tx.financialPackage.findFirst({ where: { id: packageId, build: scope },
    select: { calculationHash: true, currency: true, statementTotals: true, supplementaryHash: true, validations: true,
      build: { select: { request: true, requestHash: true, generation: true } } } });
  if (!pkg || packageValidationStatus(pkg.supplementaryHash, pkg.validations) !== 'VALIDATED' ||
      BigInt((await accountingGeneration(tx, scope)).inputGeneration) !== pkg.build.generation) throw unavailable();
  const { calculationHash: packageHash, currency, build } = pkg;
  const request = readPackageRequest(build.request);
  const { framework, periodStart, periodEnd, templateVersion, supplementaryInformation: s } = request;
  const prior = await comparativeSource(tx, scope, grants, request, currency);
  if (prior) {
    const previous = await cashFacts(tx, prior.scope, prior.id, null);
    if (!previous.view.approved || !s || packageRequestHash(request) !== build.requestHash ||
        supplementaryDigest(s, currency, prior.binding) !== pkg.supplementaryHash) throw unavailable();
  }
  const seal = await currentSeal(tx, packageId, facts, prior);
  const composition = seal?.composition ?? null;
  const where = { packageId, compositionId: composition?.compositionId ?? null };
  const management = await tx.packageDecision.findFirst({ where: { ...where, stage: 'MANAGEMENT_APPROVAL' },
    orderBy: { sequence: 'desc' }, select: { decision: true, decidedAt: true } });
  const latest = await tx.packageDecision.findFirst({ where, orderBy: { sequence: 'desc' }, select: { id: true } });
  const totals = z.array(z.object({ section: z.string(), amount: z.string() })).parse(pkg.statementTotals);
  return { pdfId: seal?.pdfId, view: { packageId, framework, periodStart, periodEnd, currency, templateVersion,
    packageHash, hasCashFlow: !!s?.cashFlowLines.length, hasDisclosures: !!s?.disclosures.length,
    managementDecision: management?.decision ?? 'PENDING', managementDecidedAt: management?.decidedAt.toISOString() ?? null,
    statementTotals: totals.map(t => ({ statementSection: t.section, amount: t.amount })), composition,
    latestDecisionId: latest?.id ?? null } };
}

const workspacePage = z.string().regex(/^(0|[1-9][0-9]{0,4})$/).transform(Number).refine(v => v <= 10_000);
const workspaceSize = z.enum(['10', '25', '50']).transform(Number);
const workspaceInput = z.strictObject({
  page: workspacePage.optional(), pageSize: workspaceSize.optional(),
  packagePage: workspacePage.optional(), packagePageSize: workspaceSize.optional(),
});
const workspaceScanLimit = 50;

export async function clientPackageWorkspace(token: string, query: unknown) {
  const parsed = workspaceInput.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const packagePage = parsed.data.packagePage ?? 0, packagePageSize = parsed.data.packagePageSize ?? 10;
  const asOfDateUtc = new Date().toISOString().slice(0, 10);
  const read = () => portalFinanceSnapshot(token, async (tx, grants, session) => {
    await requireNativePortalTerms(tx, grants, session.portalUserId);
    const [grant] = grants;
    if (!grant || grants.length !== 1) throw denied();
    const { firmId, clientId, engagementId } = grant;
    const candidates = await tx.financialPackage.findMany({
      where: { build: { firmId, clientId, engagementId, operation: { state: 'COMPLETED', type: BUILD_PACKAGE } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: workspaceScanLimit + 1,
      select: { id: true, supplementaryHash: true, validations: true },
    });
    if (candidates.length > workspaceScanLimit) {
      throw new UiError(409, 'gate.blocked', 'The package workspace cannot reliably evaluate this many candidates.');
    }
    const packages = [];
    for (const candidate of candidates) {
      if (packageValidationStatus(candidate.supplementaryHash, candidate.validations) !== 'VALIDATED') continue;
      try {
        const { view } = await current(tx, grants, candidate.id, grant);
        const { framework, periodStart, periodEnd, currency } = view;
        packages.push({ id: view.packageId, framework, periodStart, periodEnd, currency });
      } catch (error) {
        // Only known ineligible detail records can be omitted. Unexpected provenance or read errors fail closed.
        if (!(error instanceof PackageUnavailable)) throw error;
      }
    }
    const journalAccess = await nativePortalJournalWorkspaceHint(tx, { firmId, clientId, engagementId });
    return { scope: { firmId, clientId, engagementId, portalUserId: session.portalUserId }, packages, sessionId: session.id, journalAccess };
  });
  const result = await read();
  if (!isDeepStrictEqual(result, await read())) throw stale();
  const start = packagePage * packagePageSize;
  return {
    nativeValidatedPackagesOnly: true, engagementCount: 1,
    ...(result.journalAccess ? { nativePublishedJournalsAvailable: true } : {}),
    firstSignIn: { completed: true, identityPath: 'UNOBSERVED', canComplete: false, message: 'Current terms recorded.' },
    pendingOnboarding: null, requests: null, hasMoreRequests: null,
    packages: result.packages.slice(start, start + packagePageSize), asOfDateUtc,
    hasMorePackages: start + packagePageSize < result.packages.length, packagePage, packagePageSize,
  };
}

export function clientPackage(token: string, packageId: string) {
  return portalFinanceSnapshot(token, async (tx, grants) => (await current(tx, grants, packageId)).view);
}

export function clientPdf(token: string, packageId: string, compositionId: string) {
  return portalFinanceSnapshot(token, async (tx, grants) => {
    const { pdfId, view } = await current(tx, grants, packageId);
    if (!pdfId || !view.composition || compositionId !== view.composition.compositionId) throw stale();
    const render = await tx.statementRender.findUnique({ where: { id: pdfId }, select: { bytes: true } });
    const digest = view.composition.pdfSha256Hex;
    if (!render?.bytes || createHash('sha256').update(render.bytes).digest('hex') !== digest) throw unavailable();
    return { bytes: Buffer.from(render.bytes), digest, name: 'financial-statements-' + packageId + '-' + compositionId.replaceAll('-', '') + '.pdf' };
  });
}

export function clientReceipt(token: string, packageId: string, requestId: string) {
  return portalFinanceSnapshot(token, async (tx, grants, session) => {
    const grant = await membership(tx, grants, packageId);
    if (!guid.safeParse(requestId).success) throw denied();
    const row = await tx.packageDecision.findFirst({ where: { packageId, requestId, portalUserId: session.portalUserId, portalMembershipId: grant.id,
      stage: 'MANAGEMENT_APPROVAL', evidenceMode: 'SIGNED_IN' }, select: { id: true, decision: true, decidedAt: true,
      package: { select: { calculationHash: true } }, composition: { select: { id: true, pinId: true, manifestDigest: true } } } });
    return { requestId, found: !!row, decisionId: row?.id ?? null, decision: row?.decision ?? null,
      packageHash: row?.package.calculationHash ?? null, presentationRevisionId: row?.composition?.pinId ?? null,
      presentationCompositionId: row?.composition?.id ?? null, compositionManifestDigest: row?.composition?.manifestDigest ?? null,
      decidedAt: row?.decidedAt.toISOString() ?? null };
  });
}

export async function clientDecision(token: string, packageId: string, body: unknown) {
  const parsed = input.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const data = parsed.data;
  if (!data.reviewed) throw stale();
  const { decision, requestId, evidenceReference, comment, presentationCompositionId: compositionId } = data;
  const requestHash = statementHash({ ...data, packageId });
  return db.$transaction(async tx => {
    const first = await financeIdentity(tx, token);
    const grant = await membership(tx, first.grants, packageId);
    const { firmId, clientId, engagementId } = grant;
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PortalUser" WHERE id = ${first.session.portalUserId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "PortalSession" WHERE id = ${first.session.id}::uuid FOR SHARE`;
    const recheck = async () => {
      const latest = await financeIdentity(tx, token);
      if (JSON.stringify(first) !== JSON.stringify(latest)) throw denied();
    };
    await recheck();
    const prior = await tx.packageDecision.findUnique({ where: { packageId_requestId: { packageId, requestId } } });
    if (prior) {
      if (prior.portalUserId !== first.session.portalUserId || prior.portalMembershipId !== grant.id || prior.requestHash !== requestHash) throw conflict();
      return { value: prior.id };
    }
    if (!await tx.engagement.findFirst({ where: { id: engagementId, firmId, clientId,
      state: { in: ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'] }, client: { status: { not: 'ARCHIVED' } },
      holds: { none: { releasedAt: null } } } })) throw unavailable();
    const { view } = await current(tx, first.grants, packageId, grant);
    if (data.expectedHash !== view.packageHash || data.expectedLatestDecisionId !== view.latestDecisionId ||
        data.presentationRevisionId !== (view.composition?.presentationRevisionId ?? null) || compositionId !== (view.composition?.compositionId ?? null) ||
        data.compositionManifestDigest !== (view.composition?.compositionManifestDigest ?? null)) throw stale();
    if (view.managementDecision === decision) throw conflict();
    // The retained staff text is evidence only. Never project internal references into the portal.
    const text = compositionId ? null : await tx.packageTextRender.findFirst({ where: { packageId,
      state: 'COMPLETED', version: 'financial-package-text.v1' }, select: { id: true, bytes: true, digest: true } });
    if (!compositionId && (!text?.bytes?.length || createHash('sha256').update(text.bytes).digest('hex') !== text.digest))
      throw unavailable();
    const tail = await tx.packageDecision.findFirst({ where: { packageId }, orderBy: { sequence: 'desc' }, select: { sequence: true } });
    const id = randomUUID();
    await tx.packageDecision.create({ data: { id, packageId, compositionId, textRenderId: text?.id ?? null, portalUserId: first.session.portalUserId, portalMembershipId: grant.id, requestId, requestHash,
      previousId: view.latestDecisionId, sequence: (tail?.sequence ?? 0) + 1, stage: 'MANAGEMENT_APPROVAL',
      evidenceMode: 'SIGNED_IN', decision, evidenceReference, comment } });
    await tx.auditEvent.create({ data: { engagementId, actorKind: 'PORTAL', actorId: first.session.portalUserId,
      action: 'PACKAGE_DECISION_RECORDED', payload: { packageId, compositionId, decisionId: id, requestHash,
        manifestDigest: view.composition?.compositionManifestDigest ?? null, textRenderId: text?.id ?? null,
        textDigest: text?.digest ?? null, stage: 'MANAGEMENT_APPROVAL', decision, evidenceMode: 'SIGNED_IN' } } });
    await recheck();
    return { value: id };
  }, { timeout: 30000 });
}
