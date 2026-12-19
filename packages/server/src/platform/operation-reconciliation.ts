import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { db } from './db.js';
import { recordAuditEvent } from './audit.js';
import { requireCapability } from './authorization.js';

/**
 * Evidence-based reconciliation for operations whose external outcome is UNKNOWN.
 *
 * A command operation (OperationRequest) or queued background operation (BackgroundOperation) is held
 * UNKNOWN when a provider call may or may not have happened, so it is never replayed automatically.
 * This service is the only path out of that state: the caller must currently hold the scoped
 * EXTERNAL_COMMUNICATION_RECONCILE authority, the operation must still be at its expected revision
 * or unknown code, and a durable evidence reference and reason are required. The outcome is written
 * to the operation and an append-only AuditEvent in the same transaction. Nothing is resent.
 *
 * OperationRequest has a database CHECK constraint allowing only IN_PROGRESS, COMPLETED and UNKNOWN,
 * so both confirmed outcomes record a COMPLETED reconciliation receipt (with `reconciled: true` and the
 * decisive `outcome`); the caller and any replay see that receipt instead of the original response.
 */
export type ReconciledOperationOutcome = 'APPLIED' | 'NOT_APPLIED';

export type OperationReconciliationReceipt = {
  operationId: string;
  kind: 'COMMAND' | 'BACKGROUND';
  reconciled: true;
  outcome: ReconciledOperationOutcome;
  state: 'COMPLETED' | 'FAILED';
  evidenceReference: string;
  reason: string;
  reconciledBy: string;
  reconciledAt: string;
  previousUnknownCode: string;
};

export type ReconcileCommandOperationInput = {
  actorId: string; operationId: string; expectedUnknownCode: string;
  outcome: ReconciledOperationOutcome; evidenceReference: string; reason: string;
};

export type ReconcileBackgroundOperationInput = {
  actorId: string; operationId: string; expectedRevision: number | bigint | string;
  outcome: ReconciledOperationOutcome; evidenceReference: string; reason: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bounded = (value: string, max: number, label: string): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed))
    throw new BadRequestException(`A bounded ${label} is required`);
  return trimmed;
};

function assertOutcome(outcome: string): asserts outcome is ReconciledOperationOutcome {
  if (outcome !== 'APPLIED' && outcome !== 'NOT_APPLIED') throw new BadRequestException('Reconciliation outcome must be APPLIED or NOT_APPLIED');
}

function assertEvidence(input: { outcome: string; evidenceReference: string; reason: string }) {
  assertOutcome(input.outcome);
  return {
    evidenceReference: bounded(input.evidenceReference, 1000, 'evidence reference'),
    reason: bounded(input.reason, 1000, 'reconciliation reason'),
  };
}

/** Reconcile one UNKNOWN command operation against its expected unknown code. */
export async function reconcileUnknownCommandOperation(input: ReconcileCommandOperationInput): Promise<OperationReconciliationReceipt> {
  const evidence = assertEvidence(input);
  if (typeof input.actorId !== 'string' || !input.actorId || typeof input.operationId !== 'string' || !UUID.test(input.operationId))
    throw new BadRequestException('An exact actor and operation identity are required');
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM operation_requests WHERE id = ${input.operationId}::uuid FOR UPDATE`;
    const row = await tx.operationRequest.findUnique({ where: { id: input.operationId } });
    if (!row) throw new NotFoundException('Operation request not found');
    await requireCapability(tx, input.actorId, 'EXTERNAL_COMMUNICATION_RECONCILE', { firmId: row.firmId, clientId: row.clientId, engagementId: row.engagementId });
    if (row.state !== 'UNKNOWN' || row.unknownCode === null) throw new ConflictException('Only an unknown command operation can be reconciled');
    if (row.unknownCode !== input.expectedUnknownCode) throw new ConflictException('The command operation unknown code changed; reload before reconciling');
    const now = new Date();
    const receipt: OperationReconciliationReceipt = {
      operationId: row.id, kind: 'COMMAND', reconciled: true, outcome: input.outcome, state: 'COMPLETED',
      evidenceReference: evidence.evidenceReference, reason: evidence.reason, reconciledBy: input.actorId,
      reconciledAt: now.toISOString(), previousUnknownCode: row.unknownCode,
    };
    await tx.operationRequest.update({ where: { id: row.id }, data: {
      state: 'COMPLETED', result: receipt as unknown as Prisma.InputJsonValue, unknownCode: null, completedAt: now,
    } });
    await recordAuditEvent(tx, {
      engagementId: row.engagementId, action: 'OPERATION_RECONCILED', actorId: input.actorId,
      payload: { kind: 'COMMAND', operationId: row.id, operationAction: row.action, callerKey: row.callerKey,
        outcome: input.outcome, evidenceReference: evidence.evidenceReference, reason: evidence.reason, previousUnknownCode: row.unknownCode },
      resource: { type: 'OperationRequest', id: row.id },
    });
    return receipt;
  });
}

/** Reconcile one UNKNOWN background operation against its expected operator revision. */
export async function reconcileUnknownBackgroundOperation(input: ReconcileBackgroundOperationInput): Promise<OperationReconciliationReceipt> {
  const evidence = assertEvidence(input);
  if (typeof input.actorId !== 'string' || !input.actorId || typeof input.operationId !== 'string' || !UUID.test(input.operationId))
    throw new BadRequestException('An exact actor and operation identity are required');
  let expectedRevision: bigint;
  try { expectedRevision = BigInt(input.expectedRevision); } catch { throw new BadRequestException('An exact operator revision is required'); }
  if (expectedRevision < 1n) throw new BadRequestException('An exact operator revision is required');
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM background_operations WHERE id = ${input.operationId}::uuid FOR UPDATE`;
    const row = await tx.backgroundOperation.findUnique({ where: { id: input.operationId } });
    if (!row) throw new NotFoundException('Background operation not found');
    await requireCapability(tx, input.actorId, 'EXTERNAL_COMMUNICATION_RECONCILE', { firmId: row.firmId, clientId: row.clientId, engagementId: row.engagementId });
    if (row.state !== 'UNKNOWN' || row.unknownCode === null) throw new ConflictException('Only an unknown background operation can be reconciled');
    if (row.operatorRevision !== expectedRevision) throw new ConflictException('The background operation revision changed; reload before reconciling');
    const now = new Date();
    const state = input.outcome === 'APPLIED' ? 'COMPLETED' : 'FAILED';
    const receipt: OperationReconciliationReceipt = {
      operationId: row.id, kind: 'BACKGROUND', reconciled: true, outcome: input.outcome, state,
      evidenceReference: evidence.evidenceReference, reason: evidence.reason, reconciledBy: input.actorId,
      reconciledAt: now.toISOString(), previousUnknownCode: row.unknownCode,
    };
    if (state === 'COMPLETED') {
      await tx.backgroundOperation.update({ where: { id: row.id }, data: {
        state: 'COMPLETED', result: receipt as unknown as Prisma.InputJsonValue, unknownCode: null, completedAt: now,
        operatorRevision: { increment: 1 },
      } });
      await tx.outboxEvent.updateMany({ where: { operationId: row.id, completedAt: null, failedAt: null }, data: {
        completedAt: now, dispatchClaimToken: null, dispatchClaimExpiresAt: null,
      } });
    } else {
      await tx.backgroundOperation.update({ where: { id: row.id }, data: {
        state: 'FAILED', errorCode: 'RECONCILED_NOT_APPLIED', unknownCode: null, failedAt: now,
        operatorRevision: { increment: 1 },
      } });
      await tx.outboxEvent.updateMany({ where: { operationId: row.id, completedAt: null, failedAt: null }, data: {
        failedAt: now, dispatchClaimToken: null, dispatchClaimExpiresAt: null, lastDispatchErrorCode: 'RECONCILED_NOT_APPLIED',
      } });
    }
    await recordAuditEvent(tx, {
      engagementId: row.engagementId, action: 'OPERATION_RECONCILED', actorId: input.actorId,
      payload: { kind: 'BACKGROUND', operationId: row.id, operationType: row.type, outcome: input.outcome,
        evidenceReference: evidence.evidenceReference, reason: evidence.reason, previousUnknownCode: row.unknownCode },
      resource: { type: 'BackgroundOperation', id: row.id },
    });
    return receipt;
  });
}
