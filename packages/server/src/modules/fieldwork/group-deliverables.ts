import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { GroupDeliverable, GroupDeliveryAction } from '../../generated/prisma/client.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { parse, scoped } from './consolidation-workspace.js';
import { latestReport } from './consolidation-runs.js';

const formatVersion = 'GROUP_DELIVERABLE_V1';
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'generation.stale', 'Review the current report and artifact revision.');
const conflict = () => new UiError(409, 'idempotency.conflict', 'Request identity already used for a different action.');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const digest = z.string().trim().regex(/^[a-f0-9]{64}$/i).toLowerCase();
const uuid = z.string().trim().toLowerCase().pipe(z.uuid()).refine(s => s !== '00000000-0000-0000-0000-000000000000');
const revision = z.int().positive();
const build = z.strictObject({ runId: uuid, expectedRunHash: digest, expectedGroupRevision: revision, requestKey: uuid });
const action = z.strictObject({ expectedDeliverableRevision: revision, expectedDeliverableSha256: digest, requestKey: uuid });
const issue = action.extend({ expectedGroupRevision: revision, authorizedReleaseKey: z.string().trim().min(1).max(100) });
const archive = action.extend({ reason: z.string().trim().min(1).max(2000) });
type RecordWithActions = GroupDeliverable & { actions: GroupDeliveryAction[] };

function receipt(d: RecordWithActions, groupId: string, through = 3) {
  if (sha(d.deliverableJson) !== d.deliverableSha256) throw new UiError(409, 'gate.blocked', 'Artifact integrity check failed.');
  const issued = through >= 2 && d.actions.find(x => x.action === 'ISSUE') || null;
  const archived = through >= 3 && d.actions.find(x => x.action === 'ARCHIVE') || null;
  return { deliverableId: d.id, scopeVersionId: d.scopeId, groupId, runId: d.runId, runHash: d.runHash,
    inputManifestDigest: d.runHash, deliverableSha256: d.deliverableSha256, formatVersion,
    status: archived ? 'ARCHIVED' : issued ? 'ISSUED' : 'BUILT', revision: archived ? 3 : issued ? 2 : 1,
    createdByUserId: d.createdByUserId, createdAt: d.createdAt, requestKey: d.requestKey,
    issuedByUserId: issued?.actorId ?? null, issuedAt: issued?.decidedAt ?? null, issueRequestKey: issued?.requestKey ?? null,
    authorizedReleaseKey: issued?.detail ?? null, archivedByUserId: archived?.actorId ?? null, archivedAt: archived?.decidedAt ?? null,
    archiveRequestKey: archived?.requestKey ?? null, archiveReason: archived?.detail ?? null, deliverableJson: d.deliverableJson };
}

// Emit decimal tokens directly from canonical Decimal6 output without a binary float conversion.
function decimal(value: string) {
  if (!/^-?(0|[1-9]\d*)\.\d{6}$/.test(value)) throw stale();
  return (JSON as JSON & { rawJSON(s: string): unknown }).rawJSON(value);
}

export const buildDeliverable = (a: Actor, scopeId: string, body: unknown) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  const { runId, expectedRunHash: runHash, expectedGroupRevision, requestKey } = parse(build, body);
  const { groupId, groupRevision, firmId, reportingCurrency, method, openingBasis } = ctx.scope;
  if (expectedGroupRevision !== groupRevision) throw stale();
  const prior = await tx.groupDeliverable.findUnique({ where: { scopeId_requestKey: { scopeId, requestKey } } });
  if (prior) {
    if (prior.createdByUserId !== a.userId || prior.runId !== runId || prior.runHash !== runHash) throw conflict();
    return { value: receipt({ ...prior, actions: [] }, groupId, 1) };
  }
  const report = await latestReport(tx, ctx.scope, a);
  if (report.state !== 'CURRENT_APPROVED' || report.runId !== runId || report.runHash !== runHash) throw stale();
  const run = await tx.consolidationRun.findUniqueOrThrow({ where: { id: runId }, select: { inputManifest: true } });
  const pins = await tx.componentPin.findMany({ where: { scopeId }, orderBy: { id: 'asc' },
    select: { id: true, clientId: true, packageHash: true, pack: { select: { reportingCurrency: true, periodBasis: true, taxonomyVersion: true,
      mappingVersion: true, engagement: { select: { client: { select: { name: true, firmId: true } } } } } } } });
  if (pins.some(pin => !pin.pack)) throw new UiError(400, 'gate.blocked', 'Internal package delivery requires retained group archive evidence.');
  const createdAt = new Date();
  const deliverableJson = JSON.stringify({ formatVersion, firmId, groupId, groupRevision, scopeVersionId: scopeId,
    runId, runHash, inputManifest: run.inputManifest, reportingCurrency, method, openingBasis,
    runApprovedAt: report.approvedAt, builtAt: createdAt, builtByUserId: a.userId,
    components: pins.map(({ id, clientId, packageHash, pack }) => {
      if (!pack || pack.engagement.client.firmId !== firmId) throw denied();
      return { componentId: id, clientId, clientName: pack.engagement.client.name, sourceType: 'EXTERNAL_PACK',
        packageHash, currency: pack.reportingCurrency, ownershipPercent: decimal('100.000000'), controlMethod: 'CONTROLLED',
        periodBasis: pack.periodBasis, taxonomyVersion: pack.taxonomyVersion, mappingVersion: pack.mappingVersion };
    }),
    lines: report.lines.map(l => ({ component: l.component, taxonomyCode: l.taxonomyCode,
      componentAmount: decimal(l.componentAmount), alignmentAmount: decimal(l.alignmentAmount),
      eliminationAmount: decimal(l.eliminationAmount), consolidatedAmount: decimal(l.consolidatedAmount), currency: l.currency })),
  });
  const row = await tx.groupDeliverable.create({ data: { scopeId, runId, runHash, requestKey, createdAt,
    createdByUserId: a.userId, deliverableJson, deliverableSha256: sha(deliverableJson) } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.deliverable.built',
    detail: { firmId, scopeId, runId, deliverableId: row.id, digest: row.deliverableSha256 } } });
  return { value: receipt({ ...row, actions: [] }, groupId) };
});

export const decideDelivery = (a: Actor, scopeId: string, deliverableId: string, kind: 'ISSUE' | 'ARCHIVE', body: unknown) =>
  scoped(a, scopeId, true, async (tx, ctx) => {
    if (!ctx.canRelease) throw denied();
    const v = kind === 'ISSUE' ? parse(issue, body) : parse(archive, body);
    const detail = 'reason' in v ? v.reason : v.authorizedReleaseKey;
    if ('expectedGroupRevision' in v && v.expectedGroupRevision !== ctx.scope.groupRevision) throw stale();
    const row = await tx.groupDeliverable.findFirst({ where: { id: deliverableId, scopeId },
      include: { actions: true, run: { select: { createdByUserId: true } } } });
    if (!row) throw denied();
    const prior = await tx.groupDeliveryAction.findUnique({ where: { scopeId_action_requestKey: {
      scopeId, action: kind, requestKey: v.requestKey } } });
    const expected = kind === 'ISSUE' ? 1 : 2;
    if (prior) {
      if (prior.deliverableId !== row.id || prior.actorId !== a.userId || prior.detail !== detail ||
          v.expectedDeliverableRevision !== expected || v.expectedDeliverableSha256 !== row.deliverableSha256) throw conflict();
      return { value: receipt(row, ctx.scope.groupId, expected + 1) };
    }
    const current = receipt(row, ctx.scope.groupId);
    if (current.revision !== v.expectedDeliverableRevision || current.deliverableSha256 !== v.expectedDeliverableSha256) throw stale();
    if (current.revision !== expected) throw new UiError(400, 'gate.blocked');
    if (kind === 'ISSUE') {
      if (a.userId === row.run.createdByUserId) throw new UiError(400, 'mapping.invalid', 'Independent issuance required.');
      const report = await latestReport(tx, ctx.scope, a);
      if (report.state !== 'CURRENT_APPROVED' || report.runId !== row.runId || report.runHash !== row.runHash) throw stale();
    }
    const saved = await tx.groupDeliveryAction.create({ data: { deliverableId, scopeId, action: kind,
      requestKey: v.requestKey, detail, actorId: a.userId } });
    await tx.securityEvent.create({ data: { actorId: a.userId, action: kind === 'ISSUE'
      ? 'consolidation.deliverable.issued' : 'consolidation.deliverable.archived',
      detail: { firmId: a.firmId, scopeId, deliverableId, digest: row.deliverableSha256 } } });
    return { value: receipt({ ...row, actions: [...row.actions, saved] }, ctx.scope.groupId) };
  });

export const readDelivery = (a: Actor, scopeId: string, id: string | null) => scoped(a, scopeId, false, async (tx, ctx) => {
  const deliverableId = id ?? (await tx.groupDeliveryAction.findFirst({ where: { scopeId, action: 'ISSUE' },
    orderBy: [{ decidedAt: 'desc' }, { deliverableId: 'desc' }], select: { deliverableId: true } }))?.deliverableId;
  if (!deliverableId) throw denied();
  const row = await tx.groupDeliverable.findFirst({ where: { scopeId, id: deliverableId }, include: { actions: true } });
  if (!row) throw denied();
  return receipt(row, ctx.scope.groupId);
});

const groupDeliverablePayloadSchema = z.object({
  formatVersion: z.literal(formatVersion),
  firmId: uuid,
  groupId: uuid,
  scopeVersionId: uuid,
  runId: uuid,
  runHash: digest,
  components: z.array(z.unknown()),
  lines: z.array(z.unknown()),
});

/**
 * Isolated retention restore verifier for an archived group deliverable payload.
 * Verifies SHA-256, formatVersion, firmId, groupId, and scopeVersionId BEFORE writing
 * any file to `targetDir`.
 */
export function verifyAndRestoreGroupDeliverable(
  deliverableBytes: Uint8Array,
  expected: { firmId: string; groupId: string; scopeVersionId: string; expectedSha256: string },
  targetDir: string,
) {
  const actualSha = createHash('sha256').update(deliverableBytes).digest('hex');
  if (actualSha !== expected.expectedSha256.toLowerCase()) {
    throw new Error('Group deliverable SHA-256 verification failed');
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(deliverableBytes).toString('utf8'));
  } catch {
    throw new Error('Group deliverable payload is not valid UTF-8 JSON');
  }
  const parsed = groupDeliverablePayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error('Group deliverable schema validation failed');
  }
  const doc = parsed.data;
  if (doc.firmId !== expected.firmId.toLowerCase() || doc.groupId !== expected.groupId.toLowerCase() || doc.scopeVersionId !== expected.scopeVersionId.toLowerCase()) {
    throw new Error('Group deliverable firm, group, or scope identity mismatch');
  }

  const root = resolve(targetDir);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'group-deliverable.json'), deliverableBytes);
  const manifest = {
    schemaVersion: 'group-retention-manifest.v1',
    firmId: doc.firmId,
    groupId: doc.groupId,
    scopeVersionId: doc.scopeVersionId,
    runId: doc.runId,
    runHash: doc.runHash,
    deliverableSha256: actualSha,
    componentCount: doc.components.length,
    lineCount: doc.lines.length,
  };
  writeFileSync(join(root, 'retention-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return {
    ...manifest,
    restoredFiles: ['group-deliverable.json', 'retention-manifest.json'] as const,
  };
}
