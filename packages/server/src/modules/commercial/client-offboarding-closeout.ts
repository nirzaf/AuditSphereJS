import { matchesReviewHistory, reviewedEvidence } from './client-offboarding-evidence.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { ClientOffboardingRecord } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { clientArchiveHistory } from './client-archive-ui.js';
import { assessOffboarding, requirePreparation } from './client-offboarding-readiness.js';

const invalid = (message: string) => new UiError(400, 'crm.invalid', message);
const stale = () => new UiError(409, 'generation.stale', 'The client or its obligations changed. Refresh readiness and retry.');
const conflict = () => new UiError(409, 'idempotency.conflict', 'This request identity belongs to a different review.');
const unreadable = () => new UiError(409, 'gate.blocked', 'The retained offboarding review receipt is unreadable.');

function parse(body: unknown, recovery: boolean) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('A review is required.');
  const input = body as Record<string, unknown>;
  const text = (key: string) => typeof input[key] === 'string' ? input[key] : '';
  const expected = text('expectedRevision');
  if (!/^\d{1,19}$/.test(expected) || BigInt(expected) > 9223372036854775807n)
    throw invalid('A non-negative expected archive revision is required.');
  const notes = text('dispositionNotes').trim();
  if (!notes || notes.length > 2000 || notes.includes('\0')) throw invalid('Review notes are required and must not exceed 2,000 characters.');
  if (input['archiveClientOnCloseout'] !== undefined && input['archiveClientOnCloseout'] !== false)
    throw new UiError(409, 'gate.blocked', 'Offboarding review does not archive a client. Use the separate reviewed archive action when authorized.');
  const requestKey = text('requestKey').trim().toLowerCase();
  const digest = text('expectedReadinessDigest').trim().toLowerCase();
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestKey) ||
      (recovery && requestKey !== input['requestKey'])) throw invalid('A canonical request identity is required.');
  if (!/^[a-f0-9]{64}$/.test(digest) || (recovery && digest !== input['expectedReadinessDigest']))
    throw invalid('The reviewed readiness SHA-256 is required.');
  const items = input['acknowledgedActionItems'] ?? [];
  if (!Array.isArray(items) || items.length > 200 || !items.every((i): i is string => typeof i === 'string' && !!i.trim() && i.length <= 100)
      || new Set(items).size !== items.length) throw invalid('Acknowledged items must be distinct and non-empty.');
  return { requestKey, digest, notes, revision: BigInt(expected), items: [...items].sort() };
}
type Intent = ReturnType<typeof parse>;

function receipt(record: ClientOffboardingRecord, actor: StaffSessionActor, intent: Intent) {
  const view = reviewedEvidence(record);
  if (!view) throw unreadable();
  if (record.decidedByUserId !== actor.userId || record.readinessDigest !== intent.digest || record.dispositionNotes !== intent.notes ||
      view.archiveRevision !== intent.revision.toString() || JSON.stringify(record.acknowledgedActionItems) !== JSON.stringify(intent.items))
    throw conflict();
  return {
    recordId: record.id, clientId: record.clientId, status: record.status, readinessOverallState: view.overallState,
    readinessDigest: record.readinessDigest, dispositionNotes: record.dispositionNotes, acknowledgedActionItems: record.acknowledgedActionItems,
    decidedByUserId: record.decidedByUserId, decidedAt: record.decidedAt.toISOString(), isArchived: view.isArchived,
    archiveRevision: view.archiveRevision, requestKey: record.requestKey,
  };
}

async function review(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string, intent: Intent, recovery: boolean) {
  const { firmId, userId } = actor;
  await requirePreparation(tx, actor, clientId);
  // Same lock as archive/restore. Recovery can prove absence only after a later revision has committed.
  const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  if (!rows.length) throw new UiError(403, 'scope.denied', 'Client unavailable.');
  const key = { firmId, clientId, requestKey: intent.requestKey };
  const existing = await tx.clientOffboardingRecord.findUnique({ where: { firmId_clientId_requestKey: key } });
  const retained = existing ? receipt(existing, actor, intent) : null;
  if (retained) {
    const event = await tx.clientLifecycleEvent.findFirst({
      where: { firmId, clientId, revision: intent.revision || 1n }, select: { eventKind: true },
    });
    if (!matchesReviewHistory(retained, event, rows[0]?.status)) throw unreadable();
  }
  if (recovery) {
    const { revision } = await clientArchiveHistory(tx, firmId, clientId);
    if (!retained && revision <= intent.revision) throw stale();
    return {
      outcome: retained ? 'COMMITTED_RECEIPT' : 'SUPERSEDED_WITHOUT_COMMIT',
      clientId, actorUserId: userId, requestKey: intent.requestKey, readinessDigest: intent.digest,
      expectedArchiveRevision: intent.revision.toString(), currentArchiveRevision: revision.toString(), receipt: retained,
    };
  }
  if (retained) return retained;
  const snapshot = await assessOffboarding(tx, actor, clientId);
  if (snapshot.archiveRevision !== intent.revision.toString() || snapshot.readinessDigest !== intent.digest) throw stale();
  const actionable = new Set(snapshot.sections.flatMap(s => s.items.filter(i => i.state === 'ACTION_REQUIRED').map(i => i.key)));
  if (intent.items.some(key => !actionable.has(key)))
    throw invalid('Acknowledged items must be distinct action-required items from the reviewed readiness snapshot.');
  await requirePreparation(tx, actor, clientId);
  const record = await tx.clientOffboardingRecord.create({ data: {
    ...key, decidedByUserId: userId, decidedAt: new Date(), readinessDigest: snapshot.readinessDigest,
    readinessSnapshot: snapshot, dispositionNotes: intent.notes, acknowledgedActionItems: intent.items,
  } });
  return receipt(record, actor, intent);
}

export async function offboardingReview(actor: StaffSessionActor, clientId: string, body: unknown, recovery: boolean) {
  const intent = parse(body, recovery);
  // Retry a serialization race from a fresh snapshot. A duplicate must pass the full intent comparison.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await db.$transaction(tx => review(tx, actor, clientId, intent, recovery),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 25000 });
      await requirePreparation(db, actor, clientId);
      return result;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) ||
          !(error.code === 'P2034' || error.code === 'P2002' || (error.code === 'P2010' && error.meta?.['code'] === '40001'))) throw error;
    }
  }
  throw stale();
}
