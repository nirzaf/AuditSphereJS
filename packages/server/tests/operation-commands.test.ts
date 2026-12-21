import { test, expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { canonicalInput, eligibility, nextAttemptAt, operationSchedule, operationStatus, type OperationSnapshot } from '../src/modules/microsoft365/operation-commands.js';
import { runtime } from '../src/modules/microsoft365/administration.js';
import { PROVISION_WORKSPACE } from '../src/modules/microsoft365/workspace-provisioning.js';
import { SelectedSiteThrottled } from '../src/modules/microsoft365/selected-site-probe.js';

const op = randomUUID(), session = randomUUID();

test('operator intent is canonical: one action, its own fields only, trimmed bounded text', () => {
  expect(canonicalInput({ action: 'RETRY', operationId: op.toUpperCase() })).toEqual(
    { action: 'RETRY', operationId: op, recoverySessionId: null, disposition: null, findings: null });
  expect(canonicalInput({ action: 'CANCEL', operationId: op, disposition: '  Withdrawn  ' })?.disposition).toBe('Withdrawn');
  expect(canonicalInput({ action: 'APPROVE_RECOVERY_RESTART', recoverySessionId: session, findings: ' Reconciled ' })?.findings).toBe('Reconciled');
  expect(canonicalInput({ action: 'LIFT_QUARANTINE', recoverySessionId: session })?.recoverySessionId).toBe(session);
  for (const raw of [
    { action: 'RETRY' }, { action: 'RETRY', operationId: op, disposition: 'x' }, { action: 'RETRY', operationId: op, recoverySessionId: session },
    { action: 'RETRY', operationId: '00000000-0000-0000-0000-000000000000' }, { action: 'CANCEL', operationId: op },
    { action: 'CANCEL', operationId: op, disposition: '   ' }, { action: 'CANCEL', operationId: op, disposition: 'bad\u0007' },
    { action: 'CANCEL', operationId: op, disposition: 'x'.repeat(2001) }, { action: 'LIFT_QUARANTINE', operationId: op },
    { action: 'APPROVE_RECOVERY_RESTART', recoverySessionId: session }, { action: 'APPROVE_RECOVERY_RESTART', findings: 'x' },
    { action: 'DELETE', operationId: op }, { action: 'RETRY', operationId: op, extra: true }, null, 'RETRY',
  ]) expect(canonicalInput(raw)).toBeNull();
});

test('operation states map to the source operator vocabulary', () => {
  const base = { type: PROVISION_WORKSPACE, errorCode: null, attemptCount: 0 };
  expect(operationStatus({ ...base, state: 'FAILED', errorCode: 'AUTHORIZATION_REVOKED' })).toBe('AUTHORIZATION_BLOCKED');
  expect(operationStatus({ ...base, state: 'FAILED', errorCode: 'PROVIDER_BLOCKED' })).toBe('PROVIDER_BLOCKED');
  expect(operationStatus({ ...base, state: 'FAILED', errorCode: 'GRAPH_REFUSED' })).toBe('DEAD_LETTER');
  expect(operationStatus({ ...base, state: 'UNKNOWN' })).toBe('RESULT_UNCERTAIN');
  expect(operationStatus({ ...base, state: 'RUNNING' })).toBe('CLAIMED');
  expect(operationStatus({ ...base, state: 'QUEUED' })).toBe('PENDING');
  expect(operationStatus({ ...base, state: 'QUEUED', attemptCount: 2 })).toBe('RETRY_WAIT');
  expect(operationStatus({ ...base, type: 'ValidateTrialBalance.v1', state: 'QUEUED', attemptCount: 2 })).toBe('PENDING');
  expect(operationStatus({ ...base, state: 'QUEUED', rearmedAt: new Date() })).toBe('RETRY_WAIT');
  expect(operationStatus({ ...base, state: 'CANCELLED' })).toBe('CANCELLED');
  expect(operationStatus({ ...base, state: 'CANCELLED', cancellationDisposition: 'Withdrawn' })).toBe('CANCELLED_WITH_DISPOSITION');
  expect(operationStatus({ ...base, state: 'COMPLETED' })).toBe('COMPLETED');
});

const snapshot = (operation: Partial<NonNullable<OperationSnapshot['operation']>> | null, extra: Partial<OperationSnapshot> = {}): OperationSnapshot => ({
  operatingMode: 'LOCAL_ONLY', deploymentEpoch: '1', recoveryEpoch: '0', policyGeneration: '1', recoverySession: null, ...extra,
  operation: operation && { id: op, clientId: randomUUID(), engagementId: randomUUID(), targetId: randomUUID(), correlationId: op, kind: PROVISION_WORKSPACE,
    requestDigest: 'a'.repeat(64), expectedRevision: '1', attemptToken: '0', attemptCount: '0', status: 'PENDING', isReconciliation: false,
    hasLease: false, errorCode: null, cancellationDisposition: null, nextAttemptAt: null, completedAt: null, hasResultEvidence: false, ...operation },
});

test('eligibility refuses unsafe re-arm and cancellation, and kinds owned by their own workspace', () => {
  expect(eligibility(snapshot({ status: 'PROVIDER_BLOCKED' }), 'RETRY')).toEqual([]);
  expect(eligibility(snapshot({ status: 'PENDING' }), 'CANCEL')).toEqual([]);
  expect(eligibility(snapshot(null), 'RETRY')).toEqual(['Select an exact firm-owned operation.']);
  expect(eligibility(snapshot({ status: 'PENDING' }), 'RETRY')).toEqual(['The current operation is not retryable.']);
  expect(eligibility(snapshot({ status: 'DEAD_LETTER', hasLease: true }, { operatingMode: 'RECOVERY_QUARANTINE' }), 'RETRY'))
    .toEqual(['The operation holds a lease.', 'Re-arm requires local-only operating mode.']);
  expect(eligibility(snapshot({ status: 'DEAD_LETTER', kind: 'ValidateTrialBalance.v1' }), 'RETRY'))
    .toEqual(['This kind of operation is re-run from its own workspace, not re-armed here.']);
  expect(eligibility(snapshot({ status: 'RETRY_WAIT', isReconciliation: true }), 'CANCEL')).toEqual(['Only queued work without an unknown effect can be cancelled.']);
  expect(eligibility(snapshot({ status: 'PENDING', kind: 'ValidateTrialBalance.v1' }), 'CANCEL'))
    .toEqual(['This kind of operation is managed from its own workspace, not cancelled here.']);
});

test('quarantine lift needs the approved current session, or a sessionless legacy quarantine', () => {
  const quarantine = { operatingMode: 'RECOVERY_QUARANTINE', recoveryEpoch: '4' };
  const pending = { id: session, externalEpoch: '4', restorePoint: 'nightly', reconciliationScope: 'all', findings: 'open',
    createdAt: new Date().toISOString(), approvedRestartAt: null, approvedByUserId: null };
  expect(eligibility(snapshot(null), 'LIFT_QUARANTINE')).toEqual(['The firm is not awaiting recovery restart.']);
  expect(eligibility(snapshot(null, { operatingMode: 'RECOVERY_QUARANTINE' }), 'LIFT_QUARANTINE')).toEqual([]);
  expect(eligibility(snapshot(null, quarantine), 'LIFT_QUARANTINE')).toEqual(['Approve the exact current recovery session and findings before lifting quarantine.']);
  expect(eligibility(snapshot(null, { ...quarantine, recoverySession: pending }), 'APPROVE_RECOVERY_RESTART')).toEqual([]);
  expect(eligibility(snapshot(null, { ...quarantine, recoverySession: { ...pending, externalEpoch: '3' } }), 'APPROVE_RECOVERY_RESTART'))
    .toEqual(['Only the current unapproved recovery session can receive a restart approval.']);
  expect(eligibility(snapshot(null, { ...quarantine, recoverySession: { ...pending, approvedRestartAt: new Date().toISOString(), approvedByUserId: randomUUID() } }), 'LIFT_QUARANTINE')).toEqual([]);
  expect(eligibility(snapshot(null, { ...quarantine, deploymentEpoch: '9223372036854775807' }), 'LIFT_QUARANTINE'))
    .toContain('The deployment epoch limit has been reached.');
});

test('runtime reports persisted firm safety state as exact counters', () => {
  const firmId = randomUUID();
  const view = runtime(firmId, { NODE_ENV: 'test' }, { operatingMode: 'RECOVERY_QUARANTINE', deploymentEpoch: 9007199254740993n });
  expect([view.safetyStateRecorded, view.operatingMode, view.deploymentEpoch]).toEqual([true, 'RECOVERY_QUARANTINE', '9007199254740993']);
});

test('workspace retry accepts only bounded integer seconds or an exact HTTP date and keeps the lease floor', () => {
  const now = new Date('2026-12-16T09:00:00Z');
  const deadline = (value: string | null) => new SelectedSiteThrottled(new Response(null, {
    status: 429, headers: value === null ? {} : { 'retry-after': value },
  })).retryAt(now, 300_000);
  for (const value of [null, '0', '10', '-9999', '1.5', '1e8', '9999999999999999999', 'bad', 'Wed, 16 Dec 2026 08:01:00 GMT'])
    expect(deadline(value).getTime()).toBe(now.getTime() + 300_000);
  expect(deadline('900')).toEqual(deadline('Wed, 16 Dec 2026 09:15:00 GMT'));
  const rearmed = { type: PROVISION_WORKSPACE, state: 'QUEUED', attemptCount: 0, updatedAt: now, providerRetryAt: deadline('900') };
  expect(nextAttemptAt(rearmed)?.toISOString()).toBe('2026-12-16T09:15:00.000Z');
  expect(nextAttemptAt({ ...rearmed, state: 'FAILED' })).toBeNull();
  expect(nextAttemptAt({ ...rearmed, attemptCount: 2, providerRetryAt: null })).toEqual(deadline(null));
});

test('manual waits are scoped to queued provisioning and cannot shorten an active claim', () => {
  const updatedAt = new Date('2026-12-21T09:00:00Z');
  const row = { clientId: randomUUID(), type: PROVISION_WORKSPACE, state: 'QUEUED', updatedAt,
    rearmedAt: null, providerRetryAt: null, errorCode: null, attemptCount: 0 };
  const until = new Date('2026-12-21T09:02:00Z');
  const waits = new Map([[row.clientId, until]]);
  expect(operationSchedule(row, waits)).toEqual({ status: 'RETRY_WAIT', nextAttemptAt: until });
  expect(operationSchedule({ ...row, attemptCount: 1 }, waits).nextAttemptAt?.toISOString()).toBe('2026-12-21T09:05:00.000Z');
  expect(operationSchedule({ ...row, clientId: randomUUID() }, waits)).toEqual({ status: 'PENDING', nextAttemptAt: null });
  expect(operationSchedule({ ...row, type: 'ValidateTrialBalance.v1' }, waits)).toEqual({ status: 'PENDING', nextAttemptAt: null });
  expect(operationSchedule({ ...row, state: 'COMPLETED' }, waits)).toEqual({ status: 'COMPLETED', nextAttemptAt: null });
});
