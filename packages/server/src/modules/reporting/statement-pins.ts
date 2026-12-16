import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { StatementPin } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork, packageContext } from '../fieldwork/public.js';
import { packageReviewContext } from './cash-review.js';
import { presentationContext } from './package-presentation.js';
import { invalidPackage } from './package-request.js';
import { statementHash } from './statement-json.js';
import { layoutHash, layoutLines } from './statement-layout.js';

type Context = Awaited<ReturnType<typeof presentationContext>>;
type Header = Omit<StatementPin, 'snapshot'> & { composition?: { id: string; manifestDigest: string } | null };
const selection = z.strictObject({ layoutVersionId: z.uuid().toLowerCase() });
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'revision.stale', 'The saved draft or its source review is no longer current.');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const rendererVersion = 'auditspherejs.statement-office.v1';

export function revisionHash(c: Context, pin: Pick<Header, 'layoutId' | 'layoutHash' | 'sourceHash' | 'snapshotHash' | 'builderVersion' | 'rendererVersion' | 'displayPolicy'>) {
  const m = c.metadata;
  const prior = c.request.supplementaryInformation?.comparative;
  return statementHash({ Version: 'auditsphere.statement-presentation-revision.v1', FirmId: c.scope.firmId,
    ClientId: c.scope.clientId, EngagementId: c.scope.engagementId, PackageId: m.packageId, Revision: 1,
    Generation: c.generation, PeriodId: m.periodId, BookId: m.bookId, Basis: m.basis, Framework: m.framework,
    TaxonomyVersion: m.taxonomyVersion, TemplateVersion: m.templateVersion, CalculationEngineVersion: m.calculationEngineVersion,
    Currency: m.currency, PeriodStart: m.periodStart, PeriodEnd: m.periodEnd, PackageCalculationHash: m.packageCalculationHash,
    LayoutVersionId: pin.layoutId, LayoutHash: pin.layoutHash, ComparativePackageId: prior?.packageId ?? null,
    ComparativePackageRevision: prior ? 1 : null,
    ComparativePackageGeneration: c.priorGeneration, ComparativeCalculationHash: c.draft.manifest.comparativeCalculationHash,
    ComparativeBasis: prior?.basis ?? null, ComparativeEvidenceReference: prior?.evidenceReference ?? null,
    NoteSourceManifestHash: pin.sourceHash, BuilderVersion: pin.builderVersion, RendererVersion: pin.rendererVersion,
    DisplayPolicy: pin.displayPolicy, SnapshotSha256Hex: pin.snapshotHash });
}

export function pinSummary(c: Context, pin: Header, validLayout: boolean, artifactFormats: string[] = []) {
  const { builderVersion, rendererVersion, displayPolicy } = pin;
  const prior = c.request.supplementaryInformation?.comparative;
  return { revisionId: pin.id, ...c.metadata, layoutVersionId: pin.layoutId, layoutHash: pin.layoutHash,
    comparativePackageId: prior?.packageId ?? null, comparativeCalculationHash: c.draft.manifest.comparativeCalculationHash,
    comparativeBasis: prior?.basis ?? null, comparativeEvidenceReference: prior?.evidenceReference ?? null,
    noteSourceManifestHash: pin.sourceHash, builderVersion, rendererVersion, displayPolicy, status: pin.predecessorId ? 'CANDIDATE' : 'UNAPPROVED_DRAFT',
    revisionHash: pin.revisionHash, snapshotSha256Hex: pin.snapshotHash, createdAt: pin.createdAt.toISOString(),
    sourceIsCurrent: validLayout && c.current && pin.sourceHash === c.draft.manifest.noteSourceManifestHash && revisionHash(c, pin) === pin.revisionHash,
    artifactFormats, predecessorRevisionId: pin.predecessorId, compositionId: pin.composition?.id ?? null, compositionManifestDigest: pin.composition?.manifestDigest ?? null };
}

export async function saveStatementPin(actor: Actor, packageId: string, body: unknown) {
  const parsed = selection.safeParse(body);
  if (!parsed.success) throw invalidPackage('Select the exact published statement layout.');
  return db.$transaction(async tx => {
    const { scope } = await packageReviewContext(actor, packageId, tx);
    await lockPeriodWork(tx, actor, scope);
    const c = await presentationContext(tx, actor, packageId, parsed.data);
    const { layoutHash, layoutVersionId: layoutId, noteSourceManifestHash: sourceHash } = c.draft.manifest;
    if (!c.current || !sourceHash) throw stale();
    if (!c.draft.canPin) throw denied();
    await packageContext(tx, scope, actor.userId, c.request);
    const snapshot = Buffer.from(JSON.stringify({ ...c.draft, canPin: false }));
    if (snapshot.length > 8 * 1024 * 1024) throw invalidPackage('The saved draft exceeds 8 MiB.');
    const data = { packageId, layoutId, layoutHash, sourceHash, snapshotHash: sha(snapshot),
      builderVersion: c.draft.manifest.builderVersion, displayPolicy: c.draft.manifest.displayPolicy, rendererVersion };
    const hash = revisionHash(c, data);
    const existing = await tx.statementPin.findUnique({ where: { packageId_revisionHash: { packageId, revisionHash: hash } } });
    if (existing && (!snapshot.equals(existing.snapshot) || existing.snapshotHash !== data.snapshotHash)) throw stale();
    const pin = existing ?? await tx.statementPin.create({ data: { ...data, snapshot, id: randomUUID(),
      actorId: actor.userId, revisionHash: hash } });
    if (!existing) await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
      action: 'STATEMENT_DRAFT_PINNED', payload: { packageId, revisionId: pin.id, revisionHash: hash } } });
    await requireStaffSession(tx, actor);
    const formats = await tx.statementArtifact.findMany({ where: { pinId: pin.id }, select: { format: true } });
    return pinSummary(c, pin, true, formats.map(a => a.format).sort());
  }, { timeout: 20000 });
}

export function currentStatementPin(c: Context, pin: StatementPin) {
  return pinSummary(c, pin, c.draft.manifest.layoutHash === pin.layoutHash).sourceIsCurrent &&
    sha(pin.snapshot) === pin.snapshotHash;
}

export async function statementPins(actor: Actor, packageId: string, revisionId?: string) {
  const { scope } = await packageReviewContext(actor, packageId);
  const where = { packageId, package: { build: scope }, OR: [
    { predecessorId: null }, { artifacts: { some: { promotedFrom: { not: null } } } },
  ] };
  if (revisionId) {
    const pin = await db.statementPin.findFirst({ where: { ...where, id: revisionId } });
    if (!pin) throw denied();
    const c = await presentationContext(db, actor, packageId, { layoutVersionId: pin.layoutId });
    if (!currentStatementPin(c, pin)) throw stale();
    const saved = JSON.parse(Buffer.from(pin.snapshot).toString('utf8'));
    if (saved.canPin !== false || saved.status !== (pin.predecessorId ? 'CANDIDATE' : 'UNAPPROVED_DRAFT') || saved.manifest.packageId !== packageId ||
        saved.manifest.layoutVersionId !== pin.layoutId || saved.manifest.layoutHash !== pin.layoutHash ||
        saved.manifest.builderVersion !== pin.builderVersion || saved.manifest.displayPolicy !== pin.displayPolicy ||
        saved.manifest.calculationHash !== c.metadata.packageCalculationHash ||
        saved.manifest.noteSourceManifestHash !== pin.sourceHash) throw stale();
    return saved;
  }
  const rows = await db.statementPin.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50, omit: { snapshot: true }, include: { composition: true, artifacts: { select: { format: true } }, layout: { select: { status: true, layoutHash: true, lines: true } } } });
  if (!rows.length) return [];
  const c = await presentationContext(db, actor, packageId, { layoutVersionId: rows[0]!.layoutId });
  return rows.map(row => pinSummary(c, row, row.layout.status === 'PUBLISHED' && row.layout.layoutHash === row.layoutHash &&
    layoutHash(layoutLines.parse(row.layout.lines)) === row.layoutHash, row.artifacts.map(a => a.format).sort()));
}
