import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockedJournal } from './journal-actions.js';
import { managementReceipt, review } from './journal-review.js';
import { blocked, conflict, denied, digest, stale } from './period-journal.js';
import { VALIDATE_PERIOD } from './period-ui.js';

type Tx = Prisma.TransactionClient;
type Current = Awaited<ReturnType<typeof review>>;
const invalid = () => new UiError(400, 'request.invalid', 'Review the exact draft and provide a disposition, reason and evidence reference.');
const text = (limit: number) => z.string().max(limit).refine(value => value.trim().length > 0 && !value.includes('\0'));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const input = z.strictObject({
  requestId: z.uuid().toLowerCase().refine(id => id !== '00000000-0000-0000-0000-000000000000'), reviewBasis: hash,
  decision: z.enum(['ACCEPTED', 'REJECTED', 'PARTIAL']), reason: text(4000), evidenceReference: text(2000), reviewed: z.boolean(),
});

function command(actor: Actor, journalId: string, body: unknown, executing: boolean) {
  const result = input.safeParse(body);
  if (!result.success || result.data.reviewed !== executing) throw invalid();
  const { requestId, reviewBasis, decision, reason, evidenceReference } = result.data;
  // Hash the actual input before trimming: consent and the transport stage are not the intent.
  const requestHash = dotnetJsonHash({ FirmId: actor.firmId, UserId: actor.userId, JournalId: journalId, client: false,
    RequestId: requestId, ReviewBasis: reviewBasis, Decision: decision, Reason: reason, EvidenceReference: evidenceReference });
  return { requestId, reviewBasis, requestHash, decision, reason: reason.trim(), evidenceReference: evidenceReference.trim() };
}

async function authority(tx: Tx, actor: Actor, scope: Scope) {
  const userId = actor.userId;
  const identity = await tx.user.findFirst({ where: { id: userId, active: true,
    role: { in: ['PREPARER', 'REVIEWER', 'APPROVER'] } }, select: { role: true } });
  if (!identity || !await tx.membership.findFirst({ where: { ...scope, userId, role: identity.role }, select: { userId: true } }))
    throw denied();
  const now = new Date();
  const [read, manage, post, record] = await Promise.all([
    planningCapability(tx, userId, 'ENGAGEMENT_READ', scope, now),
    planningCapability(tx, userId, 'ADJUSTMENT_MANAGE', scope, now),
    planningCapability(tx, userId, 'ADJUSTMENT_POST', scope, now),
    planningCapability(tx, userId, 'ADJUSTMENT_MANAGEMENT_EVIDENCE', scope, now),
  ]);
  if (!read || (!manage && !post)) throw denied();
  return manage && record;
}

async function inspect(tx: Tx, actor: Actor, { view, scope, decisionId }: Current) {
  const writer = await authority(tx, actor, scope);
  const { clientId, engagementId, journalId, journalNumber, revision, status, purpose, datasetId, datasetRevision,
    datasetDigest, periodStart, periodEnd, currency, reason, evidenceReference, lines, totalDebit, totalCredit,
    managementDecision: management } = view;
  const dataset = await tx.periodDataset.findFirst({ where: { ...scope, id: datasetId, importState: 'SEALED' },
    select: { importedByUserId: true, revision: true, operation: { select: { type: true, state: true, result: true } },
      decision: { select: { id: true, acceptedByUserId: true, sourceIdentityHash: true } } } });
  if (!dataset || dataset.decision?.id !== decisionId || !Number.isSafeInteger(datasetRevision)) throw stale();
  const validation = { datasetId, revision: String(dataset.revision), controlTotal: '0.000000',
    balanced: true, validationStatus: 'Accepted', issues: [] };
  const validated = dataset.operation.type === VALIDATE_PERIOD && dataset.operation.state === 'COMPLETED' &&
    isDeepStrictEqual(dataset.operation.result, { ...validation, digest: digest(validation) }) &&
    dataset.decision.acceptedByUserId !== dataset.importedByUserId && dataset.decision.sourceIdentityHash === datasetDigest;
  const blocker = view.blocker ?? (!writer ? 'Current authority to record offline evidence is required.'
    : !validated ? 'The exact source must have a retained balanced validation and independent acceptance.'
    : status !== 'Draft' ? 'Management evidence requires the exact draft revision.'
    : management ? 'A decision is already retained for this revision. Corrections require a new linked journal.'
    : totalDebit !== totalCredit || totalDebit === '0.000000' ? 'The retained draft must balance.' : null);
  const reviewBasis = digest({ mode: 'journal.management.offline.v1', basis: view.reviewBasis,
    decisionId, validation: validated, writer, blocker });
  return { writer, view: { journalId, clientId, engagementId, journalNumber, revision, status, purpose, datasetId,
    datasetRevision, datasetDigest, periodStart, periodEnd, currency, reason, evidenceReference, lines, totalDebit, totalCredit,
    reviewBasis, evidenceMode: 'OFFLINE', canDecide: blocker === null, blocker, management } };
}

// Never combine a retained decision with scope or source proof from another snapshot.
async function consistent<T>(actor: Actor, journalId: string, read: (tx: Tx, current: Current) => Promise<T>) {
  const load = () => db.$transaction(async tx => read(tx, await review(tx, actor, journalId)), { isolationLevel: 'RepeatableRead' });
  const first = await load();
  const last = await load();
  if (!isDeepStrictEqual(first, last)) throw stale();
  return last;
}

export async function journalManagement(actor: Actor, journalId: string) {
  return (await consistent(actor, journalId, (tx, current) => inspect(tx, actor, current))).view;
}

export async function previewManagement(actor: Actor, journalId: string, body: unknown) {
  const intent = command(actor, journalId, body, false);
  const { writer, view } = await consistent(actor, journalId, (tx, current) => inspect(tx, actor, current));
  if (!writer) throw denied();
  if (intent.reviewBasis !== view.reviewBasis) throw stale();
  const { reviewBasis, requestHash, decision, reason, evidenceReference } = intent;
  return { value: { reviewBasis, requestHash, decision, evidenceMode: view.evidenceMode, reason, evidenceReference,
    canProceed: view.canDecide, blocker: view.blocker } };
}

async function prior(tx: Tx, actor: Actor, journalId: string, requestId: string, requestHash: string) {
  const where = { firmId: actor.firmId, actorId: actor.userId, requestId };
  const row = await tx.nativeJournalManagementDecision.findFirst({ where });
  if (!row) {
    if (await tx.periodJournalCreation.findFirst({ where }) || await tx.periodJournalAction.findFirst({ where }) ||
        await tx.journalReflection.findFirst({ where })) throw conflict();
    return null;
  }
  if (row.actorEpoch !== actor.generation) throw new UiError(409, 'generation.stale');
  if (row.journalId !== journalId || row.requestHash !== requestHash) throw conflict();
  return managementReceipt(row);
}

export async function managementLookup(actor: Actor, journalId: string, requestId: string, requestHash: string) {
  if (!hash.safeParse(requestHash).success || requestId === '00000000-0000-0000-0000-000000000000') throw invalid();
  return consistent(actor, journalId, async (tx, current) => {
    await authority(tx, actor, current.scope);
    const receipt = await prior(tx, actor, journalId, requestId, requestHash);
    return { found: receipt !== null, receipt };
  });
}

export async function executeManagement(actor: Actor, journalId: string, body: unknown) {
  const intent = command(actor, journalId, body, true);
  return lockedJournal(actor, journalId, intent.requestId, async (tx, current) => {
    const { scope, decisionId } = current;
    if (!await authority(tx, actor, scope)) throw denied();
    const retained = await prior(tx, actor, journalId, intent.requestId, intent.requestHash);
    if (retained) return { value: retained };
    const { view } = await inspect(tx, actor, current);
    if (view.reviewBasis !== intent.reviewBasis) throw stale();
    if (!view.canDecide) throw blocked(view.blocker ?? 'The draft is no longer open for management evidence.');
    const row = await tx.nativeJournalManagementDecision.create({ data: {
      ...scope, ...intent, id: randomUUID(), actionId: randomUUID(), journalId, journalRevision: view.revision,
      sourceDecisionId: decisionId, actorId: actor.userId, actorEpoch: actor.generation,
    } });
    // External management evidence is not a technical journal transition or a client signature.
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
      action: 'JOURNAL_MANAGEMENT_RECORDED', payload: { journalId, revision: view.revision, decisionId: row.id, eventId: row.actionId } } });
    if (!await authority(tx, actor, scope)) throw denied();
    return { value: managementReceipt(row) };
  });
}
