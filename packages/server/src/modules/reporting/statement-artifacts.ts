import { comparativeSource } from './package-comparative.js';
import { statementHash } from './statement-json.js';
import type { Prisma, StatementPin } from '../../generated/prisma/client.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { candidateContent } from './statement-readiness.js';
import { DOCX_CONTENT_TYPE } from '../../platform/docx.js';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork, packageContext } from '../fieldwork/public.js';
import { packageReviewContext } from './cash-review.js';
import { invalidPackage, readPackageRequest } from './package-request.js';
import { presentationContext } from './package-presentation.js';
import { currentStatementPin, pinSummary, revisionHash, rendererVersion } from './statement-pins.js';

const request = z.strictObject({ format: z.string().trim().toLowerCase().pipe(z.enum(['pdf', 'xlsx', 'docx'])) });
const stale = () => new UiError(409, 'revision.stale', 'This statement draft cannot be rendered from the current sources.');

// Preparation never creates a StatementArtifact. Only the explicit download command can publish it.
export async function prepareStatementArtifact(actor: StaffSessionActor, packageId: string, pinId: string, body: unknown) {
  const parsed = request.extend({ renderId: z.uuid().optional() }).safeParse(body);
  if (!parsed.success) throw invalidPackage('Choose a valid statement format and render.');
  const { format, renderId } = parsed.data;
  const result = await resolveArtifact(actor, packageId, pinId, format, true, renderId);
  return renderStatus(result, renderId);
}

async function renderStatus(result: RenderState, renderId?: string) {
  const id = result.saved ?? result.pending;
  if (renderId && renderId !== id) throw stale();
  if (result.saved) return { renderId: id, state: 'SAVED' };
  const job = await db.statementRender.findUniqueOrThrow({ where: { id }, select: { state: true } });
  return { renderId: id, state: job.state === 'COMPLETED' ? 'READY' : job.state };
}

function resolveArtifact(actor: StaffSessionActor, packageId: string, pinId: string, format: string,
  prepare: boolean, completedId?: string): Promise<RenderState> {
  return db.$transaction(async tx => {
    const { scope } = await packageReviewContext(actor, packageId, tx);
    await lockPeriodWork(tx, actor, scope);
    const pin = await tx.statementPin.findFirst({ where: { id: pinId, packageId, package: { build: scope },
      OR: [{ predecessorId: null }, { artifacts: { some: { promotedFrom: { not: null } } } }] } });
    if (!pin) throw new UiError(403, 'scope.denied');
    const saved = await tx.statementArtifact.findUnique({ where: { pinId_format: { pinId, format } } });
    // A previously saved file remains historical evidence. Never regenerate it on a stale source.
    if (saved) {
      if (prepare) {
        const pkg = await tx.financialPackage.findFirstOrThrow({ where: { id: packageId, build: scope },
          select: { currency: true, build: { select: { request: true } } } });
        await comparativeSource(tx, scope, actor.userId, readPackageRequest(pkg.build.request), pkg.currency);
      }
      return { saved: saved.renderId };
    }
    const c = await presentationContext(tx, actor, packageId, { layoutVersionId: pin.layoutId });
    const compatible = pin.rendererVersion === rendererVersion ||
      (format !== 'docx' && pin.rendererVersion === 'auditspherejs.statement-pdf-xlsx.v1') ||
      (format === 'pdf' && pin.rendererVersion === 'auditspherejs.statement-pdf.v1');
    if (!compatible || !currentStatementPin(c, pin)) throw stale();
    await requireStaffSession(tx, actor);
    if (prepare && completedId) {
      const job = await tx.statementRender.findFirst({ where: { id: completedId, pinId, format }, select: { id: true } });
      if (!job) throw stale();
      return { pending: job.id };
    }
    return queueRender(tx, actor, c, pin, format, null, completedId, prepare);
  }, { timeout: 15000 });
}

export async function statementArtifact(actor: StaffSessionActor, packageId: string, pinId: string, body: unknown) {
  const parsed = request.safeParse(body);
  if (!parsed.success) throw invalidPackage('Choose PDF, Word or Excel for this draft.');
  const { format } = parsed.data;
  const resolve = (completedId?: string) => resolveArtifact(actor, packageId, pinId, format, false, completedId);
  const result = await waitForRender(resolve);
  const file = await db.statementRender.findFirstOrThrow({ where: { id: result.saved, state: 'COMPLETED', pinId, format },
    select: { bytes: true, digest: true } });
  if (!file.bytes || !file.digest || createHash('sha256').update(file.bytes).digest('hex') !== file.digest) throw stale();
  const { scope } = await packageReviewContext(actor, packageId);
  // Historical files can outlive approval, but access to both engagements is still required.
  const pkg = await db.financialPackage.findFirstOrThrow({ where: { id: packageId, build: scope },
    select: { currency: true, build: { select: { request: true } } } });
  await comparativeSource(db, scope, actor.userId, readPackageRequest(pkg.build.request), pkg.currency);
  return { bytes: Buffer.from(file.bytes), digest: file.digest,
    contentType: format === 'docx' ? DOCX_CONTENT_TYPE : format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    name: 'auditsphere-statement-presentation-' + packageId + '-' + pinId.replaceAll('-', '') + '.' + format };
}

type Context = Awaited<ReturnType<typeof presentationContext>>;
type RenderState = { saved: string; pending?: never } | { pending: string; saved?: never };

async function queueRender(tx: Prisma.TransactionClient, actor: StaffSessionActor, c: Context, pin: StatementPin,
  format: string, promotedFrom: string | null, completedId?: string, prepareOnly = false): Promise<RenderState> {
  const { id: pinId, packageId } = pin;
  const { scope } = c;
  const existing = await tx.statementRender.findFirst({ where: { pinId, format, state: { not: 'FAILED' } },
    select: { id: true, state: true, digest: true } });
  if (completedId && existing?.id !== completedId) throw stale();
  if (!prepareOnly && existing?.state === 'COMPLETED') {
    await tx.statementArtifact.create({ data: { renderId: existing.id, pinId, format, promotedFrom } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
      action: promotedFrom ? 'STATEMENT_CANDIDATE_CREATED' : 'STATEMENT_ARTIFACT_SAVED',
      payload: { pinId, promotedFrom, approvalId: pin.approvalId, packageId, format, renderId: existing.id, digest: existing.digest } } });
    return { saved: existing.id };
  }
  if (existing) return { pending: existing.id };
  const id = randomUUID();
  await tx.statementRender.create({ data: { id, actorId: actor.userId, pinId, format, identity: {
    ...c.metadata, rendererVersion: pin.rendererVersion, snapshotHash: pin.snapshotHash, layoutId: pin.layoutId,
    layoutHash: pin.layoutHash, sourceHash: pin.sourceHash } }, select: { id: true } });
  await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
    action: 'STATEMENT_RENDER_QUEUED', payload: { packageId, pinId, format, renderId: id } } });
  return { pending: id };
}

async function waitForRender(resolve: (completedId?: string) => Promise<RenderState>) {
  let result = await resolve();
  const deadline = Date.now() + 45000;
  while (result.pending && Date.now() < deadline) {
    await delay(300);
    const job = await db.statementRender.findUniqueOrThrow({ where: { id: result.pending }, select: { state: true } });
    if (job.state === 'FAILED') throw invalidPackage('The worker could not render the saved draft. Retry the request.');
    if (job.state === 'COMPLETED') result = await resolve(result.pending);
  }
  if (!result.saved) throw new UiError(503, 'render.pending');
  return result;
}

const blocked = (message: string) => new UiError(400, 'gate.blocked', message);

const candidateRequest = z.strictObject({ renderId: z.uuid().optional() });

export async function prepareStatementCandidate(actor: StaffSessionActor, packageId: string, draftId: string, body: unknown) {
  const parsed = candidateRequest.safeParse(body);
  if (!parsed.success) throw invalidPackage('Select the exact saved draft.');
  const { renderId } = parsed.data;
  return renderStatus(await resolveCandidate(actor, packageId, draftId, true, renderId), renderId);
}

function resolveCandidate(actor: StaffSessionActor, packageId: string, draftId: string, prepare: boolean, completedId?: string) {
  // Re-evaluate under the period lock both before dispatch and before making the successor visible.
  return db.$transaction<RenderState>(async tx => {
    const { scope } = await packageReviewContext(actor, packageId, tx);
    await lockPeriodWork(tx, actor, scope);
    const draft = await tx.statementPin.findFirst({ where: { id: draftId, packageId, predecessorId: null, package: { build: scope } },
      include: { artifacts: { where: { format: 'pdf' } }, contentReviews: { orderBy: { sequence: 'desc' }, take: 1 } } });
    if (!draft) throw new UiError(403, 'scope.denied');
    const c = await presentationContext(tx, actor, packageId, { layoutVersionId: draft.layoutId });
    await packageContext(tx, scope, actor.userId, c.request);
    if (!c.validated) throw blocked('The financial package must be validated before promoting to candidate.');
    if (!currentStatementPin(c, draft)) throw stale();
    if (!draft.artifacts.length) throw blocked('Render the draft statement presentation PDF before promoting to a candidate.');
    const saved = await tx.statementArtifact.findUnique({ where: { promotedFrom: draftId } });
    if (saved) {
      if (completedId && completedId !== saved.renderId) throw stale();
      return { saved: saved.renderId };
    }
    const latest = draft.contentReviews[0] ?? null;
    const original = JSON.parse(Buffer.from(draft.snapshot).toString('utf8'));
    const { checks, warnings, unresolved } = candidateContent(draft, original, latest);
    if (unresolved.length) throw blocked('Unresolved checks: ' + unresolved.join(', ') + '.');
    if (!latest || latest.decision !== 'APPROVED' || latest.actorId === draft.actorId || latest.snapshotHash !== draft.snapshotHash)
      throw blocked('An independent content approval of this exact draft is required.');
    const snapshot = Buffer.from(JSON.stringify({ ...original, status: 'CANDIDATE', checks, warnings }));
    if (snapshot.length > 8 * 1024 * 1024) throw invalidPackage('The candidate exceeds 8 MiB.');
    const { layoutId, layoutHash, sourceHash, builderVersion, rendererVersion, displayPolicy } = draft;
    const data = { packageId, layoutId, layoutHash, sourceHash, builderVersion, rendererVersion, displayPolicy,
      snapshotHash: createHash('sha256').update(snapshot).digest('hex') };
    const hash = revisionHash(c, data);
    const staged = await tx.statementPin.findUnique({ where: { packageId_revisionHash: { packageId, revisionHash: hash } } });
    if (completedId && !staged) throw stale();
    const pin = staged ?? await tx.statementPin.create({ data: { ...data, id: randomUUID(), actorId: actor.userId,
      predecessorId: draftId, approvalId: latest.id, revisionHash: hash, snapshot } });
    if (pin.predecessorId !== draftId || pin.approvalId !== latest.id || !snapshot.equals(pin.snapshot)) throw stale();
    if (prepare && completedId) {
      const job = await tx.statementRender.findFirst({ where: { id: completedId, pinId: pin.id, format: 'pdf' }, select: { id: true } });
      if (!job) throw stale();
      return { pending: job.id };
    }
    const result = await queueRender(tx, actor, c, pin, 'pdf', draftId, completedId, prepare);
    await requireStaffSession(tx, actor);
    return result;
  }, { timeout: 20000 });
}

export async function promoteStatement(actor: StaffSessionActor, packageId: string, draftId: string, body: unknown) {
  const parsed = candidateRequest.safeParse(body);
  if (!parsed.success) throw invalidPackage('Select the exact saved draft.');
  const resolve = (completedId?: string) => resolveCandidate(actor, packageId, draftId, false, completedId);
  const result = parsed.data.renderId ? await resolve(parsed.data.renderId) : await waitForRender(resolve);
  if (!result.saved) throw new UiError(409, 'revision.stale', 'The candidate is still rendering. Check progress before confirming.');
  const { scope } = await packageReviewContext(actor, packageId);
  const pin = await db.statementPin.findFirst({ where: { packageId, predecessorId: draftId, package: { build: scope },
    artifacts: { some: { renderId: result.saved, promotedFrom: draftId } } },
    include: { composition: true, artifacts: { select: { format: true } } } });
  if (!pin) throw stale();
  const c = await presentationContext(db, actor, packageId, { layoutVersionId: pin.layoutId });
  return pinSummary(c, pin, true, pin.artifacts.map(a => a.format).sort());
}

const requiredFormats = ['pdf', 'docx', 'xlsx'] as const;

export async function composeStatement(actor: StaffSessionActor, packageId: string, pinId: string, body: unknown) {
  if (!z.strictObject({}).safeParse(body).success) throw invalidPackage('Select the exact signing candidate.');
  // Commit each missing render separately. Never wait for a worker while holding the period lock.
  const select = (seal: boolean) => db.$transaction(async tx => {
    const { scope } = await packageReviewContext(actor, packageId, tx);
    await lockPeriodWork(tx, actor, scope);
    const pin = await tx.statementPin.findFirst({ where: { id: pinId, packageId, package: { build: scope } },
      include: { composition: true, artifacts: { include: { render: { select: { digest: true } } } } } });
    if (!pin || (pin.predecessorId && !pin.artifacts.some(a => a.promotedFrom === pin.predecessorId)))
      throw new UiError(403, 'scope.denied');
    if (!pin.predecessorId) throw blocked('Only a candidate presentation revision can be selected as a composition.');
    const c = await presentationContext(tx, actor, packageId, { layoutVersionId: pin.layoutId });
    await packageContext(tx, scope, actor.userId, c.request);
    await requireStaffSession(tx, actor);
    if (!pin.composition) {
      if (!c.validated || !currentStatementPin(c, pin)) throw stale();
      if (!seal) return null;
    }
    const Formats = requiredFormats.map(Format => {
      const receipt = pin.artifacts.find(a => a.format === Format);
      if (!receipt?.render.digest) throw stale();
      return { Format, ArtifactId: receipt.renderId, ArtifactSha256Hex: receipt.render.digest };
    });
    const packageCalculationHash = c.metadata.packageCalculationHash;
    const manifestDigest = statementHash({ Version: 'statement-composition.v1', PresentationRevisionId: pinId,
      PackageCalculationHash: packageCalculationHash, Formats });
    const record = pin.composition ?? await tx.statementComposition.create({ data: {
      id: randomUUID(), pinId, manifestDigest, actorId: actor.userId } });
    if (record.manifestDigest !== manifestDigest) throw stale();
    if (!pin.composition) await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
      action: 'STATEMENT_COMPOSITION_SEALED', payload: { packageId, pinId, compositionId: record.id, manifestDigest } } });
    return { value: { id: record.id, firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId,
      financialPackageId: packageId, presentationRevisionId: pinId, packageCalculationHash, manifestDigest,
      pdfArtifactId: Formats[0]!.ArtifactId, pdfSha256Hex: Formats[0]!.ArtifactSha256Hex,
      wordArtifactId: Formats[1]!.ArtifactId, wordSha256Hex: Formats[1]!.ArtifactSha256Hex,
      excelArtifactId: Formats[2]!.ArtifactId, excelSha256Hex: Formats[2]!.ArtifactSha256Hex,
      selectedByUserId: record.actorId, selectedAt: record.selectedAt.toISOString() } };
  }, { timeout: 20000 });
  const existing = await select(false);
  if (existing) return existing;
  for (const format of requiredFormats) await statementArtifact(actor, packageId, pinId, { format });
  return select(true);
}
