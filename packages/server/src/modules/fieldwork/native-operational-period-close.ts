import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeClientPeriodClose, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockNativeClient, nativePeriodAccess } from './native-bookkeeping.js';

type Tx = Prisma.TransactionClient;

const deny = () => new UiError(403, 'scope.denied');
const blocked = () => new UiError(400, 'gate.blocked');
const invalid = () => new UiError(400, 'request.invalid');
const conflict = () => new UiError(400, 'idempotency.conflict');
const id = z.guid().refine(v => v !== '00000000-0000-0000-0000-000000000000').transform(v => v.toLowerCase());
const closeInput = z.strictObject({ commandId: id, reason: z.string().trim().min(1).max(2000).refine(v => !v.includes('\0')), reviewed: z.literal(true) });

function receipt(row: NativeClientPeriodClose) {
  return { commandId: row.commandId, clientId: row.clientId, periodId: row.periodId, status: 'CLOSED' as const,
    actorUserId: row.actorId, reason: row.reason, closedAt: row.closedAt.toISOString() };
}

async function authority(tx: Tx, actor: Actor, clientId: string, periodId: string) {
  await requireStaffSession(tx, actor);
  const access = await nativePeriodAccess(tx, actor, clientId);
  if (!access?.manager || !access.period || access.period.id !== periodId) throw deny();
  if (!access.mandateId) throw blocked();
  return access;
}

// AC-19 closed-period control for the single native bookkeeping client period. The native
// profile is isolated from ClientReportingPeriod lifecycles (AccountingProfileModeClaim), so
// this append-only closure record is the authoritative closed-for-posting state. There is no
// HTTP route: the HTTP parity matrix is unchanged and the service is the supported fixture.
// Once present, every invoice/credit submit preview, submission, review preview and approval
// is refused by native_client_period_closed() in SQL. Posted ledger rows stay untouched.
export async function closeNativePeriod(actor: Actor, clientId: string, periodId: string, input: unknown) {
  const parsed = closeInput.safeParse(input);
  const target = id.safeParse(periodId);
  if (!parsed.success || !target.success) throw invalid();
  const { commandId, reason } = parsed.data;
  const targetPeriodId = target.data;
  const scope = { firmId: actor.firmId, clientId };
  const initial = await authority(db, actor, clientId, targetPeriodId);
  return db.$transaction(async tx => {
    // Serialize against invoice and credit posting writers on the same client row.
    await lockNativeClient(tx, actor, clientId);
    const current = await authority(tx, actor, clientId, targetPeriodId);
    if (!isDeepStrictEqual(initial, current)) throw deny();
    const replay = await tx.nativeClientPeriodClose.findFirst({ where: { ...scope, commandId } });
    if (replay) {
      if (replay.actorId !== actor.userId || replay.periodId !== targetPeriodId || replay.reason !== reason) throw conflict();
      return receipt(replay);
    }
    if (await tx.nativeClientPeriodClose.findFirst({ where: { ...scope, periodId: targetPeriodId }, select: { id: true } })) {
      throw blocked();
    }
    const row = await tx.nativeClientPeriodClose.create({ data: { ...scope, id: randomUUID(), periodId: targetPeriodId,
      periodRevision: current.period!.revision, commandId, actorId: actor.userId, actorEpoch: BigInt(actor.generation),
      authorityEngagementId: current.manager!, mandateId: current.mandateId!, reason } });
    await recordSecurityEvent(tx, { action: 'accounting.native-period.closed', actorId: actor.userId,
      engagementId: current.manager, detail: { firmId: actor.firmId, clientId, periodId: targetPeriodId, commandId, reason } });
    if (!isDeepStrictEqual(current, await authority(tx, actor, clientId, targetPeriodId))) throw deny();
    return receipt(row);
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 });
}
