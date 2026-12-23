import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { ambiguousGraphSubmission } from '../../platform/notifications.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { currentAdministrator } from './tenant-administration.js';
import { PROVISION_WORKSPACE, RETRY_AFTER_MS } from './workspace-provisioning.js';

/**
 * Reviewed operator commands for background operations (source OperationCommandWorkspace and
 * OperationRecoveryService, docs/parity D-P68). Each action is previewed against an exact server snapshot,
 * needs explicit assent bound to that preview's hash, and commits with an immutable command event and
 * receipt. A receipt records a local operator transition only, never a successful provider effect.
 */
type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'firmId' | 'userId' | 'generation'>;
export const OPERATION_ACTIONS = ['RETRY', 'CANCEL', 'LIFT_QUARANTINE', 'APPROVE_RECOVERY_RESTART'] as const;
type Action = typeof OPERATION_ACTIONS[number];
export const RETRYABLE_STATES = ['PROVIDER_BLOCKED', 'DEAD_LETTER', 'AUTHORIZATION_BLOCKED', 'RESULT_UNCERTAIN'] as const;
const MAX_INPUT = 65_000, MAX_PREVIEW = 250_000, MAX_SNAPSHOT = 150_000;
const NIL = '00000000-0000-0000-0000-000000000000';
const REVIEW_REQUIRED = 'Recovery actions require a current preview, explicit review assent, and an immutable command receipt.';

/** Kinds whose re-arm and cancellation are proven safe here. Other kinds are re-run from their own workspace. */
/** A queued commercial email (source CommercialMailDeliveryHandler.Kind), addressed by its notification id. */
export const COMMERCIAL_MAIL_DELIVERY = 'COMMERCIAL_MAIL_DELIVERY';
const REARMABLE = new Set<string>([PROVISION_WORKSPACE, COMMERCIAL_MAIL_DELIVERY]);
const CANCELLABLE = new Set<string>([PROVISION_WORKSPACE]);
const PROVIDER_KINDS = new Set<string>([PROVISION_WORKSPACE]);

const refuse = (code: string, message: string) => {
  const status = code === 'scope.denied' ? 403
    : code === 'revision.stale' || code === 'idempotency.conflict' || code === 'generation.stale' ? 409 : 400;
  return new UiError(status, code, message);
};
const denied = () => refuse('scope.denied', 'Access denied.');
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const guid = z.guid().toLowerCase().refine(value => value !== NIL);
const text = (value: string | null | undefined, max: number) => typeof value === 'string' && value.trim().length > 0 &&
  value.trim().length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

export type OperationInput = { action: Action; operationId: string | null; recoverySessionId: string | null; disposition: string | null; findings: string | null };
const inputSchema = z.object({
  action: z.enum(OPERATION_ACTIONS), operationId: guid.nullable().optional(), recoverySessionId: guid.nullable().optional(),
  disposition: z.string().max(2000).nullable().optional(), findings: z.string().max(10_000).nullable().optional(),
}).strict();
const requestSchema = z.object({
  requestId: guid, input: z.unknown(), reviewBasis: z.string().nullable().optional(),
  expectedRequestHash: z.string().nullable().optional(), reviewed: z.boolean().optional(),
}).strict();

/** Source OperationCommandWorkspace.Canonical: exactly one action's fields; unrelated fields must be null. */
export function canonicalInput(raw: unknown): OperationInput | null {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { action, operationId = null, recoverySessionId = null, disposition = null, findings = null } = parsed.data;
  const base = { action, operationId, recoverySessionId, disposition: null, findings: null } as OperationInput;
  switch (action) {
    case 'RETRY': return operationId && !recoverySessionId && disposition === null && findings === null ? base : null;
    case 'CANCEL': return operationId && !recoverySessionId && findings === null && text(disposition, 2000) ? { ...base, disposition: disposition!.trim() } : null;
    case 'LIFT_QUARANTINE': return !operationId && disposition === null && findings === null ? base : null;
    case 'APPROVE_RECOVERY_RESTART': return !operationId && recoverySessionId && disposition === null && text(findings, 10_000) ? { ...base, findings: findings!.trim() } : null;
  }
}

type OperationRow = Prisma.BackgroundOperationGetPayload<{ select: typeof operationSelect }>;
const operationSelect = {
  id: true, firmId: true, clientId: true, engagementId: true, type: true, correlationId: true, state: true, attemptCount: true, result: true,
  errorCode: true, unknownCode: true, updatedAt: true, completedAt: true, failedAt: true, cancelledAt: true, operatorRevision: true,
  rearmedAt: true, providerRetryAt: true, cancellationDisposition: true,
} as const;
const authorization = ['AUTHORIZATION_DENIED', 'AUTHORIZATION_REVOKED', 'SCOPE_DENIED', 'workspace-provisioning-authority-changed'];
const provider = ['PROVIDER_BLOCKED', 'PROVIDER_UNAVAILABLE'];

/** The source's operator status vocabulary over the JS operation states. */
export function operationStatus(row: { state: string; type: string; errorCode: string | null; attemptCount: number;
  rearmedAt?: Date | null; cancellationDisposition?: string | null }): string {
  switch (row.state) {
    case 'FAILED': return authorization.includes(row.errorCode ?? '') ? 'AUTHORIZATION_BLOCKED'
      : provider.includes(row.errorCode ?? '') ? 'PROVIDER_BLOCKED' : 'DEAD_LETTER';
    case 'UNKNOWN': return 'RESULT_UNCERTAIN';
    case 'RUNNING': return 'CLAIMED';
    case 'QUEUED': return row.rearmedAt || PROVIDER_KINDS.has(row.type) && row.attemptCount > 0 ? 'RETRY_WAIT' : 'PENDING';
    case 'CANCELLED': return row.cancellationDisposition ? 'CANCELLED_WITH_DISPOSITION' : 'CANCELLED';
    default: return row.state;
  }
}
export function nextAttemptAt(row: { state: string; type: string; attemptCount: number; updatedAt: Date; providerRetryAt: Date | null }): Date | null {
  if (row.state !== 'QUEUED' || !PROVIDER_KINDS.has(row.type)) return null;
  if (!row.attemptCount) return row.providerRetryAt;
  return new Date(Math.max(row.updatedAt.getTime() + RETRY_AFTER_MS, row.providerRetryAt?.getTime() ?? 0));
}

type ScheduledOperation = Pick<OperationRow, 'clientId' | 'type' | 'state' | 'updatedAt' | 'providerRetryAt' | 'attemptCount' | 'rearmedAt' | 'errorCode'>;

/** Read a page's active workspace waits in one firm-scoped query. */
export async function workspaceWaits(tx: Tx, firmId: string, rows: ScheduledOperation[], now: Date) {
  const clients = new Set(rows.filter(row => row.type === PROVISION_WORKSPACE && row.state === 'QUEUED').map(row => row.clientId));
  const waits = new Map<string, Date>();
  if (!clients.size) return waits;
  const workspaces = await tx.clientWorkspace.findMany({
    where: { firmId, purpose: 'PRIMARY', clientId: { in: [...clients] }, manualRetryAt: { gt: now } },
    select: { clientId: true, manualRetryAt: true },
  });
  for (const workspace of workspaces) if (workspace.manualRetryAt) waits.set(workspace.clientId, workspace.manualRetryAt);
  return waits;
}

export function operationSchedule(row: ScheduledOperation, waits?: ReadonlyMap<string, Date>) {
  const manual = row.type === PROVISION_WORKSPACE && row.state === 'QUEUED' ? waits?.get(row.clientId) : null;
  const attempt = nextAttemptAt(row);
  return {
    status: manual ? 'RETRY_WAIT' : operationStatus(row),
    nextAttemptAt: manual && (!attempt || manual > attempt) ? manual : attempt,
  };
}

const instant = (value: Date | null) => value ? value.toISOString() : null;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function operationSnapshot(tx: Tx, row: OperationRow, now: Date) {
  const claim = await tx.outboxEvent.findFirst({ where: { operationId: row.id, completedAt: null, failedAt: null, dispatchClaimExpiresAt: { gt: now } }, select: { id: true } });
  const schedule = operationSchedule(row, await workspaceWaits(tx, row.firmId, [row], now));
  const providerAttempt = PROVIDER_KINDS.has(row.type) && row.attemptCount > 0 && (row.state === 'QUEUED' || row.state === 'RUNNING');
  const code = row.state === 'UNKNOWN' ? row.unknownCode : row.errorCode;
  return {
    id: row.id, clientId: row.clientId, engagementId: row.engagementId, targetId: row.engagementId,
    correlationId: row.correlationId && uuidPattern.test(row.correlationId) ? row.correlationId.toLowerCase() : row.id,
    kind: row.type, requestDigest: sha256(JSON.stringify([row.firmId, row.clientId, row.engagementId, row.id, row.type])),
    expectedRevision: row.operatorRevision.toString(), attemptToken: String(row.attemptCount), attemptCount: String(row.attemptCount),
    status: schedule.status, isReconciliation: providerAttempt,
    hasLease: row.state === 'RUNNING' || !!claim || providerAttempt && !row.providerRetryAt && row.updatedAt.getTime() > now.getTime() - RETRY_AFTER_MS,
    errorCode: code && /^[A-Z0-9_.:-]{1,120}$/.test(code) ? code : null, cancellationDisposition: row.cancellationDisposition,
    nextAttemptAt: instant(schedule.nextAttemptAt), completedAt: instant(row.completedAt ?? row.failedAt ?? row.cancelledAt),
    hasResultEvidence: row.state === 'COMPLETED' && row.result !== null,
  };
}
/** Commercial mail codes the source raises as authorization blocks; the others are refusals of the artifact. */
const MAIL_AUTHORIZATION_CODES = new Set(['COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED', 'COMMERCIAL_MAIL_SCOPE_OR_STATE_CONFLICT']);

/** The operator view of one commercial email: its latest attempt decides the status, and a re-arm reopens it once. */
async function commercialMailSnapshot(tx: Tx, firmId: string, notificationId: string, lock: boolean, now: Date) {
  if (lock) await tx.$queryRaw`SELECT public.lock_commercial_mail_review(${firmId}::uuid, ${notificationId}::uuid)`;
  const mail = await tx.commercialNotification.findFirst({ where: { firmId, id: notificationId },
    select: { id: true, firmId: true, practiceClientId: true, deliveryState: true } });
  if (!mail) return null;
  const latest = await tx.commercialMailDeliveryAttempt.findFirst({ where: { firmId, notificationId }, orderBy: { sequence: 'desc' } });
  const rearms = await tx.commercialMailRearm.findMany({ where: { firmId, notificationId }, select: { afterSequence: true } });
  const rearmed = !!latest && rearms.some(r => r.afterSequence === latest.sequence);
  const status = !latest ? (mail.deliveryState === 'QUEUED' ? 'PENDING' : 'DEAD_LETTER')
    : latest.state === 'REJECTED' && ambiguousGraphSubmission(latest.code) ? 'RESULT_UNCERTAIN'
    : rearmed ? 'RETRY_WAIT'
    : latest.state === 'STARTED' ? 'CLAIMED'
    : latest.state === 'ACCEPTED' ? 'COMPLETED'
    : latest.state === 'UNKNOWN' ? 'RESULT_UNCERTAIN'
    : latest.state === 'BLOCKED' && MAIL_AUTHORIZATION_CODES.has(latest.code ?? '') ? 'AUTHORIZATION_BLOCKED' : 'PROVIDER_BLOCKED';
  const attempts = String(latest?.sequence ?? 0);
  return {
    id: mail.id, clientId: mail.practiceClientId, engagementId: null as string | null, targetId: mail.id, correlationId: mail.id,
    kind: COMMERCIAL_MAIL_DELIVERY, requestDigest: sha256(JSON.stringify([mail.firmId, mail.practiceClientId, null, mail.id, COMMERCIAL_MAIL_DELIVERY])),
    expectedRevision: String(rearms.length), attemptToken: attempts, attemptCount: attempts,
    status, isReconciliation: status === 'RESULT_UNCERTAIN',
    hasLease: latest?.state === 'STARTED' && latest.leaseExpiresAt.getTime() > now.getTime(),
    errorCode: latest?.code && /^[A-Z0-9_.:-]{1,120}$/.test(latest.code) ? latest.code : null, cancellationDisposition: null as string | null,
    nextAttemptAt: null as string | null, completedAt: rearmed ? null : instant(latest?.completedAt ?? null),
    hasResultEvidence: latest?.state === 'ACCEPTED' && !!latest.providerReceipt,
  };
}

export type OperationSnapshot = {
  operatingMode: string; deploymentEpoch: string; recoveryEpoch: string; policyGeneration: string;
  operation: (Omit<Awaited<ReturnType<typeof operationSnapshot>>, 'clientId' | 'engagementId'> & { clientId: string | null; engagementId: string | null }) | null;
  recoverySession: { id: string; externalEpoch: string; restorePoint: string; reconciliationScope: string; findings: string;
    createdAt: string; approvedRestartAt: string | null; approvedByUserId: string | null } | null;
};

/** Locks the firm's persisted safety state for the transaction; a missing state is never inferred. */
async function lockAuthority(tx: Tx, actor: Actor, exclusive: boolean) {
  const rows = exclusive
    ? await tx.$queryRaw<{ firmId: string }[]>`SELECT "firmId"::text AS "firmId" FROM "FirmOperationSafety" WHERE "firmId" = ${actor.firmId}::uuid FOR UPDATE`
    : await tx.$queryRaw<{ firmId: string }[]>`SELECT "firmId"::text AS "firmId" FROM "FirmOperationSafety" WHERE "firmId" = ${actor.firmId}::uuid FOR SHARE`;
  const safety = rows.length ? await tx.firmOperationSafety.findUnique({ where: { firmId: actor.firmId } }) : null;
  if (!safety || !await currentAdministrator(actor, tx)) throw denied();
  return safety;
}
const currentSession = (tx: Tx, firmId: string) => tx.operationRecoverySession.findFirst({
  where: { firmId }, orderBy: [{ externalEpoch: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] });

async function snapshot(tx: Tx, actor: Actor, operationId: string | null, lock: boolean, now: Date): Promise<OperationSnapshot | null> {
  const firm = await tx.firmOperationSafety.findUnique({ where: { firmId: actor.firmId } });
  if (!firm) return null;
  let row: OperationRow | null = null;
  let mail: Awaited<ReturnType<typeof commercialMailSnapshot>> = null;
  if (operationId) {
    if (lock) await tx.$queryRaw`SELECT id FROM background_operations WHERE id = ${operationId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    row = await tx.backgroundOperation.findFirst({ where: { id: operationId, firmId: actor.firmId }, select: operationSelect });
    if (!row) mail = await commercialMailSnapshot(tx, actor.firmId, operationId, lock, now);
    if (!row && !mail) return null;
  }
  const session = await currentSession(tx, actor.firmId);
  return {
    operatingMode: firm.operatingMode, deploymentEpoch: firm.deploymentEpoch.toString(), recoveryEpoch: firm.recoveryEpoch.toString(),
    policyGeneration: firm.policyGeneration.toString(), operation: row ? await operationSnapshot(tx, row, now) : mail,
    recoverySession: session ? { id: session.id, externalEpoch: session.externalEpoch.toString(), restorePoint: session.restorePoint,
      reconciliationScope: session.reconciliationScope, findings: session.findings, createdAt: session.createdAt.toISOString(),
      approvedRestartAt: instant(session.approvedRestartAt), approvedByUserId: session.approvedByUserId } : null,
  };
}

/** Source OperationCommandWorkspace.Eligibility, with the JS kinds whose re-arm and cancellation are supported. */
export function eligibility(before: OperationSnapshot, action: Action): string[] {
  const blockers: string[] = [];
  const op = before.operation, session = before.recoverySession;
  if (action === 'RETRY' || action === 'CANCEL') {
    if (!op) blockers.push('Select an exact firm-owned operation.');
    else {
      if (op.hasLease) blockers.push('The operation holds a lease.');
      if (action === 'RETRY') {
        if (before.operatingMode !== 'LOCAL_ONLY') blockers.push('Re-arm requires local-only operating mode.');
        if (!(RETRYABLE_STATES as readonly string[]).includes(op.status)) blockers.push('The current operation is not retryable.');
        else if (!REARMABLE.has(op.kind)) blockers.push('This kind of operation is re-run from its own workspace, not re-armed here.');
        else if (op.kind === COMMERCIAL_MAIL_DELIVERY && op.status === 'RESULT_UNCERTAIN')
          blockers.push('An email whose delivery outcome is uncertain is reconciled, never sent again.');
      } else if (!['PENDING', 'RETRY_WAIT'].includes(op.status) || op.isReconciliation) {
        blockers.push('Only queued work without an unknown effect can be cancelled.');
      } else if (!CANCELLABLE.has(op.kind)) blockers.push('This kind of operation is managed from its own workspace, not cancelled here.');
    }
  } else {
    if (before.operatingMode !== 'RECOVERY_QUARANTINE') blockers.push('The firm is not awaiting recovery restart.');
    if (before.deploymentEpoch === '9223372036854775807') blockers.push('The deployment epoch limit has been reached.');
    if (action === 'APPROVE_RECOVERY_RESTART') {
      if (!session || session.externalEpoch !== before.recoveryEpoch || session.approvedRestartAt !== null)
        blockers.push('Only the current unapproved recovery session can receive a restart approval.');
    } else if (session ? session.externalEpoch !== before.recoveryEpoch || !session.approvedRestartAt || !session.approvedByUserId || !session.findings.trim()
      : before.recoveryEpoch !== '0') blockers.push('Approve the exact current recovery session and findings before lifting quarantine.');
  }
  return blockers;
}

/** The source's positive actor epoch: the staff session generation counted from 1 (generation 0 is the first lifetime). */
const epoch = (actor: Actor) => BigInt(actor.generation) + 1n;
export const reviewBasis = (actor: Actor, before: OperationSnapshot) =>
  sha256(JSON.stringify([1, actor.firmId, actor.userId, actor.generation, before]));
export const requestHash = (actor: Actor, requestId: string, input: OperationInput, before: OperationSnapshot) =>
  sha256(JSON.stringify([1, actor.firmId, actor.userId, actor.generation, requestId, input, reviewBasis(actor, before)]));

function transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '15s'`);
    return work(tx);
  }, { timeout: 20_000 });
}

export type OperationCommandState = ReturnType<typeof stateFrom>;
function stateFrom(actor: Actor, before: OperationSnapshot) {
  const retry = eligibility(before, 'RETRY'), cancel = eligibility(before, 'CANCEL');
  const lift = eligibility(before, 'LIFT_QUARANTINE'), approve = eligibility(before, 'APPROVE_RECOVERY_RESTART');
  return { before, reviewBasis: reviewBasis(actor, before), canRetry: !retry.length, canCancel: !cancel.length,
    canLiftQuarantine: !lift.length, canApproveRecoveryRestart: !approve.length, blockers: [] as string[],
    retryBlockers: retry, cancelBlockers: cancel, liftQuarantineBlockers: lift, approveRecoveryRestartBlockers: approve };
}

async function stateIn(tx: Tx, actor: Actor, operationId: string | null, recoverySessionId: string | null, now: Date) {
  await lockAuthority(tx, actor, false);
  const before = await snapshot(tx, actor, operationId, false, now);
  if (!before) throw denied();
  if (recoverySessionId && before.recoverySession?.id !== recoverySessionId)
    throw refuse('revision.stale', 'The selected recovery session is no longer current.');
  const end = await snapshot(tx, actor, operationId, false, now);
  if (JSON.stringify(before) !== JSON.stringify(end)) throw refuse('revision.stale', 'The operation changed during inspection.');
  if (!await currentAdministrator(actor, tx)) throw denied();
  return stateFrom(actor, before);
}

const stateQuery = z.object({ operationId: z.string().optional(), recoverySessionId: z.string().optional() }).strict();
export async function commandState(actor: Actor, query: unknown) {
  const parsed = stateQuery.safeParse(query ?? {});
  const ids = parsed.success ? [parsed.data.operationId, parsed.data.recoverySessionId].map(id => id === undefined ? null : guid.safeParse(id)) : null;
  if (!ids || ids.some(id => id !== null && !id.success)) throw refuse('operations.invalid', 'Provide exact nonempty identifiers.');
  const [operationId, recoverySessionId] = ids.map(id => id?.success ? id.data : null) as [string | null, string | null];
  return transaction(tx => stateIn(tx, actor, operationId, recoverySessionId, new Date()));
}

function summaryFor(input: OperationInput, before: OperationSnapshot) {
  switch (input.action) {
    case 'RETRY': return `Re-arm ${before.operation!.kind}; unknown effects remain reconciliation-only.`;
    case 'CANCEL': return 'Cancel the exact queued operation and retain its disposition.';
    case 'APPROVE_RECOVERY_RESTART': return 'Record the exact current recovery findings and restart once.';
    case 'LIFT_QUARANTINE': return 'Lift the exact approved quarantine once; no provider outcome is asserted.';
  }
}

async function previewIn(tx: Tx, actor: Actor, requestId: string, input: OperationInput, reviewBasisValue: string | null | undefined, now: Date) {
  const state = await stateIn(tx, actor, input.operationId, input.recoverySessionId, now);
  if (reviewBasisValue != null && reviewBasisValue !== state.reviewBasis) throw refuse('revision.stale', 'The operator review basis changed. Review again.');
  const blockers = eligibility(state.before, input.action);
  if (input.action === 'LIFT_QUARANTINE' && input.recoverySessionId !== (state.before.recoverySession?.id ?? null))
    blockers.push('Bind the exact current recovery session, or the original sessionless quarantine.');
  const preview = { requestId, requestHash: requestHash(actor, requestId, input, state.before), reviewBasis: state.reviewBasis,
    canonicalInput: input, before: state.before, canProceed: !blockers.length, blockers, summary: summaryFor(input, state.before) };
  if (JSON.stringify(preview).length > MAX_PREVIEW) throw refuse('operations.invalid', 'The retained preview exceeds its bound.');
  return preview;
}

function readRequest(raw: unknown) {
  const parsed = requestSchema.safeParse(raw);
  const input = parsed.success ? canonicalInput(parsed.data.input) : null;
  if (!parsed.success || !input || JSON.stringify(input).length > MAX_INPUT) return null;
  return { ...parsed.data, input };
}

export async function commandPreview(actor: Actor, raw: unknown) {
  const request = readRequest(raw);
  if (!request) throw refuse('operations.invalid', 'Provide one bounded exact operator action.');
  return transaction(tx => previewIn(tx, actor, request.requestId, request.input, request.reviewBasis, new Date()));
}

type ReceiptRow = Prisma.OperatorCommandReceiptGetPayload<object>;
async function receiptView(tx: Tx, receipt: ReceiptRow) {
  const event = await tx.operatorCommandEvent.findFirst({ where: { id: receipt.eventId, firmId: receipt.firmId, actorId: receipt.actorId } });
  if (!event || event.actorEpoch !== receipt.actorEpoch || event.requestId !== receipt.requestId || event.requestHash !== receipt.requestHash || event.action !== receipt.action)
    throw new Error('Operator receipt evidence is inconsistent');
  return {
    id: receipt.id, actorId: receipt.actorId, actorEpoch: receipt.actorEpoch.toString(), requestId: receipt.requestId, requestHash: receipt.requestHash,
    action: receipt.action, createdAt: receipt.createdAt.toISOString(), preview: JSON.parse(receipt.previewJson) as Awaited<ReturnType<typeof previewIn>>,
    commandEvent: { id: event.id, actorId: event.actorId, actorEpoch: event.actorEpoch.toString(), action: event.action, operationEventId: event.operationEventId, commercialMailRearmId: event.commercialMailRearmId,
      createdAt: event.createdAt.toISOString(), before: JSON.parse(event.beforeJson) as OperationSnapshot, after: JSON.parse(event.afterJson) as OperationSnapshot },
  };
}
export type OperationCommandReceipt = Awaited<ReturnType<typeof receiptView>>;

async function barrier(tx: Tx, actor: Actor, requestId: string, write: boolean) {
  const key = BigInt.asIntN(64, BigInt('0x' + sha256(JSON.stringify(['operator-command-v1', actor.firmId, actor.userId, requestId])).slice(0, 16)));
  if (write) await tx.$queryRaw`SELECT pg_advisory_xact_lock(${key}::bigint)::text`;
  else await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(${key}::bigint)::text`;
}

const lookupQuery = z.object({ requestHash: z.string().optional() }).strict();
export async function commandLookup(actor: Actor, requestIdRaw: string, query: unknown) {
  const id = guid.safeParse(requestIdRaw), parsed = lookupQuery.safeParse(query ?? {});
  if (!id.success || !parsed.success || !isHash(parsed.data.requestHash)) throw refuse('operations.invalid', 'Provide the exact request identity and hash.');
  const requestId = id.data, hash = parsed.data.requestHash;
  return transaction(async tx => {
    await lockAuthority(tx, actor, false);
    await barrier(tx, actor, requestId, false);
    const receipt = await tx.operatorCommandReceipt.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } } });
    if (receipt && receipt.actorEpoch !== epoch(actor)) throw refuse('generation.stale', 'This request belongs to a previous session lifetime.');
    if (receipt && receipt.requestHash !== hash) throw refuse('idempotency.conflict', 'Changed intent cannot reuse this request identity.');
    const view = receipt ? await receiptView(tx, receipt) : null;
    if (!await currentAdministrator(actor, tx)) throw denied();
    return { found: !!view, receipt: view };
  });
}

async function retryCore(tx: Tx, actor: Actor, operationId: string, eventId: string, now: Date) {
  const safety = await tx.firmOperationSafety.findUniqueOrThrow({ where: { firmId: actor.firmId } });
  if (safety.operatingMode !== 'LOCAL_ONLY') throw refuse('operations.quarantined', 'Recovery requires the firm to be in the local-only operating mode.');
  const op = await tx.backgroundOperation.findFirst({ where: { id: operationId, firmId: actor.firmId }, select: operationSelect });
  if (!op) throw denied();
  if (!(RETRYABLE_STATES as readonly string[]).includes(operationStatus(op)) || !REARMABLE.has(op.type))
    throw refuse('operations.state', 'Only blocked, dead-lettered, authorization-blocked or uncertain operations can be re-armed.');
  const changed = await tx.backgroundOperation.updateMany({
    where: { id: op.id, firmId: actor.firmId, state: op.state, attemptCount: op.attemptCount, operatorRevision: op.operatorRevision },
    data: { state: 'QUEUED', errorCode: null, unknownCode: null, failedAt: null, attemptCount: 0, rearmedAt: now,
      providerRetryAt: op.providerRetryAt && op.providerRetryAt > now ? op.providerRetryAt : null,
      operatorRevision: { increment: 1 }, updatedAt: now },
  });
  if (changed.count !== 1) throw refuse('operations.conflict', 'The operation changed while the recovery command ran.');
  await tx.backgroundOperationEvent.create({ data: { id: eventId, firmId: actor.firmId, operationId: op.id, kind: 'operation.recovery-retry.v1', executorUserId: actor.userId, occurredAt: now } });
}

/** Source RetryCoreAsync over a commercial mail operation: one retained re-arm of the exact refused attempt. */
async function commercialMailRetryCore(tx: Tx, actor: Actor, notificationId: string, rearmId: string, now: Date) {
  const safety = await tx.firmOperationSafety.findUniqueOrThrow({ where: { firmId: actor.firmId } });
  if (safety.operatingMode !== 'LOCAL_ONLY') throw refuse('operations.quarantined', 'Recovery requires the firm to be in the local-only operating mode.');
  const op = await commercialMailSnapshot(tx, actor.firmId, notificationId, true, now);
  if (!op) throw denied();
  if (!['AUTHORIZATION_BLOCKED', 'PROVIDER_BLOCKED'].includes(op.status) || op.hasLease)
    throw refuse('operations.state', 'Only a refused email can be re-armed; an uncertain outcome is reconciled, never sent again.');
  await tx.commercialMailRearm.create({ data: { id: rearmId, firmId: actor.firmId, notificationId, afterSequence: Number(op.attemptCount),
    requestedByUserId: actor.userId, createdAt: now } });
}

async function cancelCore(tx: Tx, actor: Actor, operationId: string, disposition: string, eventId: string, now: Date) {
  const op = await tx.backgroundOperation.findFirst({ where: { id: operationId, firmId: actor.firmId }, select: operationSelect });
  if (!op) throw denied();
  if (op.state !== 'QUEUED' || (PROVIDER_KINDS.has(op.type) && op.attemptCount > 0) || !CANCELLABLE.has(op.type))
    throw refuse('operations.state', 'Only queued work without an active lease can be cancelled safely.');
  const changed = await tx.backgroundOperation.updateMany({
    where: { id: op.id, firmId: actor.firmId, state: 'QUEUED', attemptCount: op.attemptCount, operatorRevision: op.operatorRevision },
    data: { state: 'CANCELLED', cancelledAt: now, cancellationDisposition: disposition, operatorRevision: { increment: 1 }, updatedAt: now },
  });
  if (changed.count !== 1) throw refuse('operations.conflict', 'The operation changed while cancellation was requested.');
  await tx.outboxEvent.updateMany({ where: { operationId: op.id, completedAt: null, failedAt: null }, data: { failedAt: now, lastDispatchErrorCode: 'OPERATION_CANCELLED' } });
  await tx.backgroundOperationEvent.create({ data: { id: eventId, firmId: actor.firmId, operationId: op.id, kind: 'operation.cancelled.v1', executorUserId: actor.userId, occurredAt: now } });
}

async function approveRestartCore(tx: Tx, actor: Actor, sessionId: string, findings: string, now: Date) {
  const safety = await tx.firmOperationSafety.findUniqueOrThrow({ where: { firmId: actor.firmId } });
  const latest = await currentSession(tx, actor.firmId);
  if (!latest || latest.id !== sessionId || latest.externalEpoch !== safety.recoveryEpoch)
    throw refuse('operations.conflict', 'Approve only the current recovery session and exact recovery epoch.');
  await tx.$queryRaw`SELECT id FROM "OperationRecoverySession" WHERE "firmId" = ${actor.firmId}::uuid AND id = ${sessionId}::uuid FOR UPDATE`;
  const session = await tx.operationRecoverySession.findFirst({ where: { firmId: actor.firmId, id: sessionId } });
  if (!session) throw denied();
  if (session.approvedRestartAt) throw refuse('operations.conflict', 'The recovery approval or operating mode changed.');
  await tx.operationRecoverySession.update({ where: { id: session.id }, data: { findings, approvedRestartAt: now, approvedByUserId: actor.userId } });
  const count = await tx.$executeRaw`
    UPDATE "FirmOperationSafety" SET "operatingMode" = 'LOCAL_ONLY', "deploymentEpoch" = "deploymentEpoch" + 1, "updatedAt" = ${now}
    WHERE "firmId" = ${actor.firmId}::uuid AND "operatingMode" = 'RECOVERY_QUARANTINE' AND "recoveryEpoch" = ${session.externalEpoch}`;
  if (count !== 1) throw refuse('operations.conflict', 'The firm is not awaiting recovery restart approval.');
}

async function liftQuarantineCore(tx: Tx, actor: Actor, now: Date) {
  const safety = await tx.firmOperationSafety.findUniqueOrThrow({ where: { firmId: actor.firmId } });
  if (safety.operatingMode === 'LOCAL_ONLY') throw refuse('operations.conflict', 'The firm is not awaiting recovery restart.');
  const session = await currentSession(tx, actor.firmId);
  // Legacy quarantine without a recorded session may be lifted; once an epoch exists, its approval is required.
  if (!session && safety.recoveryEpoch !== 0n || session && (session.externalEpoch !== safety.recoveryEpoch || !session.approvedRestartAt ||
      !session.approvedByUserId || !session.findings.trim()))
    throw refuse('recovery.invalid', 'Approve the current recovery session and findings before lifting quarantine.');
  const count = await tx.$executeRaw`
    UPDATE "FirmOperationSafety" SET "operatingMode" = 'LOCAL_ONLY', "deploymentEpoch" = "deploymentEpoch" + 1, "updatedAt" = ${now}
    WHERE "firmId" = ${actor.firmId}::uuid AND "operatingMode" = 'RECOVERY_QUARANTINE' AND "recoveryEpoch" = ${safety.recoveryEpoch}`;
  if (count !== 1) throw refuse('operations.conflict', 'Firm safety state changed while lifting quarantine.');
}

function concurrent(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) return true;
  const text = String((error as { message?: unknown })?.message ?? '');
  return /\b(23505|40001|40P01)\b|could not serialize|deadlock detected|duplicate key/.test(text);
}

export async function commandExecute(actor: Actor, raw: unknown): Promise<OperationCommandReceipt> {
  const request = readRequest(raw);
  if (!request || request.reviewed !== true || !isHash(request.reviewBasis) || !isHash(request.expectedRequestHash))
    throw refuse('operations.invalid', 'Review the exact bounded operator intent before executing.');
  const { requestId, input } = request, expected = request.expectedRequestHash, basis = request.reviewBasis;
  try {
    return await transaction(async tx => {
      const now = new Date();
      await lockAuthority(tx, actor, input.action === 'LIFT_QUARANTINE' || input.action === 'APPROVE_RECOVERY_RESTART');
      await barrier(tx, actor, requestId, true);
      const old = await tx.operatorCommandReceipt.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } } });
      if (old) {
        if (old.actorEpoch !== epoch(actor)) throw refuse('generation.stale', 'This request belongs to a previous session lifetime.');
        const original = JSON.parse(old.previewJson) as { reviewBasis: string; before: OperationSnapshot };
        if (old.action !== input.action || old.requestHash !== requestHash(actor, requestId, input, original.before) || old.requestHash !== expected ||
            original.reviewBasis !== basis || JSON.stringify(input) !== old.inputJson)
          throw refuse('idempotency.conflict', 'Changed intent cannot reuse this request identity.');
        const view = await receiptView(tx, old);
        if (!await currentAdministrator(actor, tx)) throw denied();
        return view;
      }
      if (!await snapshot(tx, actor, input.operationId, true, now)) throw denied();
      const preview = await previewIn(tx, actor, requestId, input, basis, now);
      if (!preview.canProceed) throw refuse('operations.state', preview.blockers[0]!);
      // Recompute the canonical state and hash under the source lock; syntax alone is never a review fence.
      if (preview.requestHash !== expected) throw refuse('revision.stale', 'The reviewed operator state changed.');
      const sourceId = input.operationId ? randomUUID() : null;
      const mailRetry = input.action === 'RETRY' && preview.before.operation?.kind === COMMERCIAL_MAIL_DELIVERY;
      switch (input.action) {
        case 'RETRY':
          if (mailRetry) await commercialMailRetryCore(tx, actor, input.operationId!, sourceId!, now);
          else await retryCore(tx, actor, input.operationId!, sourceId!, now);
          break;
        case 'CANCEL': await cancelCore(tx, actor, input.operationId!, input.disposition!, sourceId!, now); break;
        case 'APPROVE_RECOVERY_RESTART': await approveRestartCore(tx, actor, input.recoverySessionId!, input.findings!, now); break;
        case 'LIFT_QUARANTINE': await liftQuarantineCore(tx, actor, now); break;
      }
      const after = await snapshot(tx, actor, input.operationId, false, now);
      if (!after) throw denied();
      const beforeJson = JSON.stringify(preview.before), afterJson = JSON.stringify(after);
      if (beforeJson.length > MAX_SNAPSHOT || afterJson.length > MAX_SNAPSHOT) throw refuse('operations.invalid', 'The retained snapshot exceeds its bound.');
      const event = await tx.operatorCommandEvent.create({ data: {
        id: randomUUID(), firmId: actor.firmId, actorId: actor.userId, actorEpoch: epoch(actor), requestId, requestHash: preview.requestHash,
        action: input.action, operationId: mailRetry ? null : input.operationId, operationEventId: mailRetry ? null : sourceId,
        commercialMailRearmId: mailRetry ? sourceId : null,
        recoverySessionId: input.action === 'APPROVE_RECOVERY_RESTART' ? input.recoverySessionId
          : input.action === 'LIFT_QUARANTINE' ? after.recoverySession?.id ?? null : null,
        beforeJson, afterJson, createdAt: now } });
      const receipt = await tx.operatorCommandReceipt.create({ data: {
        id: randomUUID(), firmId: actor.firmId, actorId: actor.userId, actorEpoch: event.actorEpoch, requestId, requestHash: event.requestHash,
        action: event.action, eventId: event.id, inputJson: JSON.stringify(input), previewJson: JSON.stringify(preview), createdAt: now } });
      const view = await receiptView(tx, receipt);
      if (!await currentAdministrator(actor, tx)) throw denied();
      return view;
    });
  } catch (error) {
    if (!(error instanceof UiError) && concurrent(error))
      throw refuse('idempotency.conflict', 'Concurrent publication changed the outcome. Recover the retained request before retrying.');
    throw error;
  }
}

/** Source ExecuteReviewedAliasAsync: the legacy URLs never bypass the preview, fresh assent and receipt. */
export async function reviewedAlias(actor: Actor, raw: unknown, expectedAction: Action, pathOperationId: string | null) {
  if (pathOperationId !== null && !guid.safeParse(pathOperationId).success) throw refuse('operations.invalid', 'Provide exact nonempty identifiers.');
  const operationId = pathOperationId?.toLowerCase() ?? null;
  await transaction(tx => stateIn(tx, actor, operationId, null, new Date()));
  const body = raw && typeof raw === 'object' ? raw as { input?: { action?: unknown; operationId?: unknown } } : null;
  const input = body?.input && typeof body.input === 'object' ? body.input : null;
  const bodyOperation = typeof input?.operationId === 'string' ? input.operationId.toLowerCase() : input?.operationId ?? null;
  if (!input || input.action !== expectedAction || bodyOperation !== operationId) throw refuse('revision.stale', REVIEW_REQUIRED);
  return commandExecute(actor, raw);
}

/**
 * Source OperationRecoveryService.BeginRecoverySessionAsync: places a restored firm in quarantine and records the
 * reconciliation scope. As in the source it has no HTTP route; a restore runbook calls it with an Administrator.
 */
export async function beginRecoverySession(actor: Actor, input: { restorePoint: string; externalEpoch: bigint; reconciliationScope: string; findings: string }) {
  if (!text(input.restorePoint, 500) || input.externalEpoch < 1n || !text(input.reconciliationScope, 2000) || !text(input.findings, 10_000))
    throw refuse('recovery.invalid', 'Restore point, epoch, scope and findings are required.');
  return transaction(async tx => {
    const safety = await lockAuthority(tx, actor, true);
    if (input.externalEpoch <= safety.recoveryEpoch) throw refuse('operations.conflict', 'A recovery session requires a newer external recovery epoch.');
    const now = new Date(), id = randomUUID();
    await tx.operationRecoverySession.create({ data: { id, firmId: actor.firmId, restorePoint: input.restorePoint.trim(), externalEpoch: input.externalEpoch,
      reconciliationScope: input.reconciliationScope.trim(), findings: input.findings.trim(), createdAt: now } });
    await tx.firmOperationSafety.update({ where: { firmId: actor.firmId }, data: { operatingMode: 'RECOVERY_QUARANTINE', recoveryEpoch: input.externalEpoch, updatedAt: now } });
    if (!await currentAdministrator(actor, tx)) throw denied();
    return id;
  });
}

/** The firm's persisted safety state, or null when none is recorded. */
export function firmSafety(firmId: string) {
  return db.firmOperationSafety.findUnique({ where: { firmId }, select: { operatingMode: true, deploymentEpoch: true } });
}
