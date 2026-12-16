import { comparativeSource } from './package-comparative.js';
import { packageValidationStatus } from './package-validation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { storedCash } from './cash-digest.js';
import { statementManifest, type SourceReview } from './statement-manifest.js';
import { readStatementSources } from './statement-sources.js';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { cashFacts, packageReviewContext } from './cash-review.js';
import { supplementaryDigest } from './package-calculation.js';
import { BUILD_PACKAGE, invalidPackage, packageRequestHash, readPackageRequest } from './package-request.js';
import { primaryStatements } from './primary-statements.js';
import { cashStatement } from './statement-cash.js';
import { equityStatement } from './statement-equity.js';
import { layoutHash, layoutLines } from './statement-layout.js';

const selection = z.strictObject({ layoutVersionId: z.uuid().toLowerCase().optional() });
const balancesSchema = z.array(z.object({ destinationCode: z.string().min(1), statementSection: z.string().min(1),
  currency: z.string(), amount: z.string() })).min(1).max(20000);
const validations = z.array(z.object({ code: z.string(), passed: z.boolean(), detail: z.string() }));
const stale = () => new UiError(409, 'revision.stale', 'Reload the statement package and review its source evidence.');

export async function packagePresentation(actor: StaffSessionActor, id: string, query: unknown) {
  return (await presentationContext(db, actor, id, query)).draft;
}

export async function presentationContext(tx: Prisma.TransactionClient, actor: StaffSessionActor, id: string, query: unknown) {
  return calculatePresentation(tx, id, query, await packageReviewContext(actor, id, tx), actor);
}

export async function clientPresentation(tx: Prisma.TransactionClient, id: string, layoutVersionId: string,
  facts: Awaited<ReturnType<typeof cashFacts>>, prior: Awaited<ReturnType<typeof comparativeSource>>) {
  return calculatePresentation(tx, id, { layoutVersionId }, facts, null, prior);
}

async function calculatePresentation(tx: Prisma.TransactionClient, id: string, query: unknown,
  { scope, view }: Awaited<ReturnType<typeof packageReviewContext>>, actor: StaffSessionActor | null, clientPrior?: Awaited<ReturnType<typeof comparativeSource>>) {
  const parsed = selection.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const pack = await loadPackage(tx, scope, id);
  const { calculationHash, currency, build } = pack;
  const request = readPackageRequest(build.request);
  const { framework, periodEnd, supplementaryInformation: s } = request;
  const prior = actor ? await comparativeSource(tx, scope, actor.userId, request, currency) : clientPrior;
  if (prior?.id !== s?.comparative?.packageId) throw stale();
  if (!z.object({ id: z.literal(id), calculationHash: z.literal(calculationHash) }).safeParse(build.operation.result).success ||
      packageRequestHash(request) !== build.requestHash ||
      (s ? supplementaryDigest(s, currency, prior?.binding) : null) !== pack.supplementaryHash) throw stale();
  const previous = prior ? await cashFacts(tx, prior.scope, prior.id, null) : undefined;
  const earlier = prior ? await loadPackage(tx, prior.scope, prior.id) : undefined;
  if (prior && earlier && (earlier.calculationHash !== prior.calculationHash ||
      !z.object({ id: z.literal(prior.id), calculationHash: z.literal(prior.calculationHash) })
        .safeParse(earlier.build.operation.result).success)) throw stale();
  const first = await manifestInput(tx, scope, id, pack, view);
  const second = prior && earlier && previous ? await manifestInput(tx, prior.scope, prior.id, earlier, previous.view) : undefined;
  const noteSourceManifestHash = first && (!prior || second) ? statementManifest(first, second) : null;
  const layout = await tx.statementLayout.findFirst({ where: { firmId: scope.firmId, clientId: scope.clientId,
    frameworkPolicy: framework, status: 'PUBLISHED', ...(parsed.data.layoutVersionId && { id: parsed.data.layoutVersionId }) },
    orderBy: [{ versionNumber: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, layoutHash: true, lines: true, client: { select: { name: true } } } });
  if (!layout) throw new UiError(400, 'mapping.incomplete',
    'No published statement layout applies to this package. Publish a layout for this client and framework before presenting statements.');
  const lines = layoutLines.parse(layout.lines);
  if (layoutHash(lines) !== layout.layoutHash) throw stale();
  const period = (data: Pick<typeof pack, 'lines' | 'validations'>, schedules: typeof s, facts: typeof view) => {
    const balances = balancesSchema.safeParse(data.lines);
    if (!balances.success) throw invalidPackage('The statement requires between 1 and 20,000 mapped balances.');
    if (balances.data.some(b => b.currency !== currency)) throw stale();
    const checks = validations.parse(data.validations);
    const lineage = checks.filter(c => c.code === 'CASH_FLOW_SOURCE_LINEAGE');
    const sourceResolved = lineage.length === 1 && lineage[0]?.passed === true && facts.resolvedMovements === facts.movements;
    return { balances: balances.data, currency,
      notes: (schedules?.noteLines ?? []).map(n => ({ ...n, currency })), disclosures: schedules?.disclosures ?? [],
      equityLines: schedules?.equityLines ?? [], equityTransfers: schedules?.equityTransfers ?? [],
      cashBeginning: schedules?.cashBeginning ?? null, cashEnding: schedules?.cashEnding ?? null,
      cashFlowLines: (schedules?.cashFlowLines ?? []).map(m => ({ ...m, sourceResolved })),
      fxCashEffects: schedules?.fxCashEffects ?? [], fxCashAssessment: schedules?.fxCashAssessment ?? null,
      cashFlowSourceApproved: facts.approved, packageValidations: checks };
  };
  const now = period(pack, s, view);
  const checks = now.packageValidations;
  const then = prior && previous && earlier ? period(earlier, prior.input.supplementaryInformation, previous.view) : undefined;
  const calculate = () => ({
    primary: primaryStatements(lines, now, then), equity: equityStatement(now, then), cash: cashStatement(now, then),
  });
  let result: ReturnType<typeof calculate>;
  try { result = calculate(); } catch (error) {
    if (!(error instanceof Error) || !/^[A-Z_]+$/.test(error.message)) throw error;
    throw invalidPackage('The published layout and package failed the statement check ' + error.message + '.');
  }
  const { primary, equity, cash } = result;
  const { dataset, periodId } = build.mapping.decision;
  const current = view.approved && noteSourceManifestHash !== null && await isLatest(tx, scope, pack) &&
    (!prior || !!previous?.view.approved && !!earlier && await isLatest(tx, prior.scope, earlier));
  const canPin = current && !!actor && await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope);
  if (actor && prior) {
    const latestPrior = await cashFacts(tx, prior.scope, prior.id, null);
    if (JSON.stringify(latestPrior.view) !== JSON.stringify(previous?.view)) throw stale();
    await comparativeSource(tx, scope, actor.userId, request, currency);
  }
  const last = actor ? await packageReviewContext(actor, id, tx) : await cashFacts(tx, scope, id, null);
  if (JSON.stringify(last.view) !== JSON.stringify(view)) throw stale();
  // Source identity alone does not authorize or persist a presentation revision.
  const draft = { status: 'UNAPPROVED_DRAFT', canPin, displayDecimals: 0,
    header: { entity: layout.client.name, framework, currency, currentPeriodEnd: periodEnd, priorPeriodEnd: prior?.input.periodEnd ?? null,
      reference: 'FSP-' + id.slice(0, 8).toUpperCase() + '-' + periodEnd },
    manifest: { packageId: id, calculationHash, layoutVersionId: layout.id, layoutHash: layout.layoutHash,
      comparativePackageId: prior?.id ?? null, comparativeCalculationHash: prior?.calculationHash ?? null,
      ...(s?.comparative && { comparativeBasis: s.comparative.basis, comparativeEvidenceReference: s.comparative.evidenceReference }),
      builderVersion: 'auditspherejs.statement-draft.v1',
      displayPolicy: 'whole units; half-even rounding of displayed amounts; negatives in brackets; zero shown as a dash',
      noteSourceManifestHash },
    statements: [...primary.statements, equity.statement, cash.statement], notes: primary.notes,
    checks: [...primary.checks, ...equity.checks, ...cash.checks],
    warnings: [...primary.warnings, ...(prior && !current ? [{ code: 'COMPARATIVE_DRAFT',
      detail: 'Pinning requires both periods to have current accepted sources and approved cash reviews.' }] : []), { code: 'NOTE_CONTENT_PENDING',
      detail: 'Displayed note text and references are preparer-supplied and unreviewed. Disclosure applicability, ordered policy approval and complete source-backed schedules remain open.' },
    ...equity.warnings, ...cash.warnings] };
  return { draft, scope, current, request, priorGeneration: earlier?.build.generation ?? null, validated: packageValidationStatus(pack.supplementaryHash, checks) === 'VALIDATED', generation: build.generation, metadata: {
    packageId: id, packageCalculationHash: calculationHash, periodId, bookId: dataset.bookId, basis: dataset.period.basis,
    framework, taxonomyVersion: build.mapping.taxonomy.name, templateVersion: request.templateVersion,
    calculationEngineVersion: 'auditsphere.fs-engine.v1', currency, periodStart: request.periodStart, periodEnd } };
}

type Facts = Awaited<ReturnType<typeof packageReviewContext>>;
type Package = Awaited<ReturnType<typeof loadPackage>>;

async function loadPackage(tx: Prisma.TransactionClient, scope: Facts['scope'], id: string) {
  const pack = await tx.financialPackage.findFirst({ where: { id, build: { ...scope,
    operation: { state: 'COMPLETED', type: BUILD_PACKAGE } } }, select: {
    createdAt: true, cashFlow: true, cashEvidence: true, lineage: { select: { batchId: true, movements: true } },
    statementSources: true, calculationHash: true, supplementaryHash: true, currency: true, lines: true, validations: true,
    build: { select: { actorId: true, generation: true, mapping: { select: { taxonomy: { select: { name: true } },
      decision: { select: { id: true, periodId: true, entity: true,
      dataset: { select: { bookId: true, period: { select: { basis: true } } } } } } } }, request: true, requestHash: true, operation: { select: { result: true } } } } } });
  if (!pack) throw new UiError(403, 'scope.denied');
  return pack;
}

async function isLatest(tx: Prisma.TransactionClient, scope: Facts['scope'], pack: Package) {
  const { dataset, periodId, entity, id } = pack.build.mapping.decision;
  const latest = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId, currency: pack.currency, entity,
    dataset: { bookId: dataset.bookId } }, orderBy: { generation: 'desc' }, select: { id: true } });
  return latest?.id === id;
}

async function manifestInput(tx: Prisma.TransactionClient, scope: Facts['scope'], id: string, pack: Package, view: Facts['view']) {
  if (pack.statementSources === null) return undefined;
  const { currency, build } = pack;
  const request = readPackageRequest(build.request);
  const { supplementaryInformation: s, periodEnd } = request;
  const sources = readStatementSources(pack.statementSources, id, currency, s);
  const cash = storedCash.safeParse({ cashFlow: pack.cashFlow, evidence: pack.cashEvidence, movements: pack.lineage?.movements ?? [] });
  if (!cash.success) throw stale();
  // The review UI is capped at 50. Read all decisions and preserve UTC microseconds before hashing.
  const reviews = await tx.$queryRaw<SourceReview[]>`
    SELECT r.id, r.decision, r.reason, r."actorId",
      to_char(r."reviewedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS utc
    FROM "PackageCashReview" r JOIN "FinancialPackage" p ON p.id = r."packageId"
    JOIN "FinancialPackageBuild" b ON b."operationId" = p."operationId"
    WHERE p.id = ${id}::uuid AND b."firmId" = ${scope.firmId}::uuid AND b."clientId" = ${scope.clientId}::uuid
      AND b."engagementId" = ${scope.engagementId}::uuid ORDER BY r.sequence DESC`;
  if ((reviews[0]?.id ?? null) !== view.latestReviewId) throw stale();
  const { periodId, dataset } = build.mapping.decision;
  return { ...scope, id, periodId, bookId: dataset.bookId, currency,
    periodStart: request.periodStart, periodEnd, supplementaryHash: pack.supplementaryHash,
    actorId: build.actorId, createdAt: pack.createdAt, batchId: pack.lineage?.batchId ?? null,
    sources, cash: cash.data, schedules: s, reviews };
}
