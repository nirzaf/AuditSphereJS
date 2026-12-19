import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const firmId = 'ac450000-0000-4000-8000-000000000001';
const clientId = 'ac450000-0000-4000-8000-000000000002';
const engagementId = 'ac450000-0000-4000-8000-000000000003';
const actorId = 'ac450000-0000-4000-8000-000000000004';
const status = (code: number) => (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === code;

test('[AC-45] a crash before the provider effect leaves nothing to reconcile, a crash after it is held as unknown, and a key replays one outcome or conflicts', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_idempotency_outcomes').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri });
    const { db, startOperation, completeOperation, recordUnknownOperation, normalizedRequestHash, reconcileUnknownCommandOperation, reconcileUnknownBackgroundOperation } = await import('@auditsphere/server');
    try {
      await db.firm.create({ data: { id: firmId, name: 'Outcome firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Outcome client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Outcome engagement', state: 'FIELDWORK_EXECUTION' } });
      await db.user.create({ data: { id: actorId, email: 'operator@example.test', role: 'PREPARER' } });
      // AC-45: only a current reconcile authority can resolve an UNKNOWN outcome.
      const reconcilerId = randomUUID();
      await db.user.create({ data: { id: reconcilerId, email: 'reconciler@example.test', role: 'APPROVER' } });
      await db.membership.create({ data: { userId: reconcilerId, firmId, clientId, engagementId, role: 'APPROVER' } });
      await db.roleGrant.create({ data: { userId: reconcilerId, capability: 'EXTERNAL_COMMUNICATION_RECONCILE', firmId, clientId, engagementId, grantedBy: actorId } });
      const key = (callerKey: string, request: unknown, action = 'TEST.EXTERNAL.DISPATCH') =>
        ({ firmId, clientId, engagementId, actorId, action, callerKey, requestHash: normalizedRequestHash(request) });
      const operations = (callerKey: string) => db.operationRequest.findMany({ where: { callerKey }, select: { state: true, unknownCode: true, result: true } });
      let providerCalls = 0;
      const calls = () => providerCalls;

      // The command records its operation, local writes and result in one transaction. A crash
      // before the provider is called rolls the operation back, so a retry simply runs once.
      const command = (callerKey: string, request: unknown, crashBeforeProvider = false) => db.$transaction(async tx => {
        const start = await startOperation(tx, key(callerKey, request));
        if (start.kind === 'replay') return { replayed: true, result: start.result };
        if (crashBeforeProvider) throw new Error('worker stopped before the provider call');
        providerCalls += 1;
        const result = { dispatchId: 'dispatch-' + providerCalls, recipient: (request as { recipient: string }).recipient };
        await completeOperation(tx, start.operationId, result);
        return { replayed: false, result };
      });

      const before = randomUUID();
      const letter = { recipient: 'finance@client.example', document: 'engagement-letter-v2' };
      await assert.rejects(command(before, letter, true), /worker stopped before the provider call/);
      assert.deepEqual(await operations(before), [], 'nothing is left in progress or unknown after a crash before the provider call');
      assert.equal(calls(), 0);
      const executed = await command(before, letter);
      assert.deepEqual(executed, { replayed: false, result: { dispatchId: 'dispatch-1', recipient: 'finance@client.example' } });

      // Same key and same payload returns the stored outcome without calling the provider again.
      assert.deepEqual(await command(before, { document: 'engagement-letter-v2', recipient: 'finance@client.example' }), { replayed: true, result: executed.result },
        'the request hash ignores key order, so an identical payload replays');
      // Same key with a different payload conflicts and changes nothing.
      await assert.rejects(command(before, { ...letter, recipient: 'other@client.example' }), status(409));
      assert.equal(calls(), 1);
      assert.deepEqual(await operations(before), [{ state: 'COMPLETED', unknownCode: null, result: executed.result }]);

      // Identical retries racing each other produce one provider call and one stored outcome.
      const raced = randomUUID();
      const [left, right] = await Promise.all([command(raced, letter), command(raced, letter)]);
      assert.deepEqual([left.replayed, right.replayed].sort(), [false, true]);
      assert.deepEqual(left.result, right.result);
      assert.equal(calls(), 2);
      assert.equal((await operations(raced)).length, 1);

      // A crash after the provider may have acted: the operation is committed before the call and
      // marked unknown with a stable code, so it is never silently resent or reported as done.
      const after = randomUUID();
      const started = await db.$transaction(tx => startOperation(tx, key(after, letter)));
      assert.equal(started.kind, 'execute');
      if (started.kind !== 'execute') return;
      await assert.rejects(db.$transaction(tx => startOperation(tx, key(after, letter))), status(409), 'an in-progress operation is not started twice');
      providerCalls += 1;
      await recordUnknownOperation(started.operationId, 'PROVIDER_TIMEOUT');
      await recordUnknownOperation(started.operationId, 'PROVIDER_TIMEOUT');
      await assert.rejects(recordUnknownOperation(started.operationId, 'PROVIDER_REJECTED'), status(409), 'the recorded reason cannot be rewritten');
      await assert.rejects(recordUnknownOperation(started.operationId, 'provider said: timeout'), /stable reconciliation code/);
      await assert.rejects(command(after, letter), status(409), 'an unknown outcome is not blindly resent');
      await assert.rejects(db.$transaction(tx => completeOperation(tx, started.operationId, { dispatchId: 'guessed' })), status(409),
        'an unknown outcome cannot be completed as if the provider had confirmed it');
      assert.deepEqual(await operations(after), [{ state: 'UNKNOWN', unknownCode: 'PROVIDER_TIMEOUT', result: null }]);
      assert.equal(calls(), 3);

      // AC-45: an UNKNOWN outcome has an authorized, evidence-based reconciliation path and is never
      // replayed by it. The recorded reconciliation receipt is what a same-key retry now receives.
      const outbox = await import('../packages/server/src/platform/outbox.js');
      const unknownCommand = await db.operationRequest.findFirstOrThrow({ where: { callerKey: after } });
      await assert.rejects(reconcileUnknownCommandOperation({ actorId, operationId: unknownCommand.id, expectedUnknownCode: 'PROVIDER_TIMEOUT', outcome: 'APPLIED', evidenceReference: 'ticket:ac45-001', reason: 'Provider trace confirms the send' }), /not granted/);
      await assert.rejects(reconcileUnknownCommandOperation({ actorId: reconcilerId, operationId: unknownCommand.id, expectedUnknownCode: 'WRONG_CODE', outcome: 'APPLIED', evidenceReference: 'ticket:ac45-001', reason: 'Provider trace confirms the send' }), /unknown code changed/);
      await assert.rejects(reconcileUnknownCommandOperation({ actorId: reconcilerId, operationId: unknownCommand.id, expectedUnknownCode: 'PROVIDER_TIMEOUT', outcome: 'APPLIED', evidenceReference: '   ', reason: 'Provider trace confirms the send' }), /evidence reference/);
      const commandReconciliation = await reconcileUnknownCommandOperation({ actorId: reconcilerId, operationId: unknownCommand.id, expectedUnknownCode: 'PROVIDER_TIMEOUT', outcome: 'APPLIED', evidenceReference: ' ticket:ac45-001 ', reason: ' Provider trace confirms the send ' });
      assert.deepEqual([commandReconciliation.kind, commandReconciliation.outcome, commandReconciliation.state, commandReconciliation.reconciled], ['COMMAND', 'APPLIED', 'COMPLETED', true]);
      assert.equal(calls(), 3, 'reconciliation never calls the provider again');
      const reconciledRow = await db.operationRequest.findUniqueOrThrow({ where: { id: unknownCommand.id } });
      assert.equal(reconciledRow.state, 'COMPLETED');
      assert.equal((reconciledRow.result as { outcome?: string }).outcome, 'APPLIED');
      const replayedReconciliation = await command(after, letter);
      assert.equal(replayedReconciliation.replayed, true);
      assert.equal((replayedReconciliation.result as { outcome?: string } | null)?.outcome, 'APPLIED');
      assert.equal(calls(), 3, 'same-key retry replays the reconciliation receipt, not the provider effect');
      await assert.rejects(command(after, { ...letter, recipient: 'changed@client.example' }), status(409), 'reconciled key still refuses a different payload');
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'OPERATION_RECONCILED', resourceType: 'OperationRequest', resourceId: unknownCommand.id } }), 1, 'the reconciliation actor, evidence and reason are retained append-only');
      await assert.rejects(reconcileUnknownCommandOperation({ actorId: reconcilerId, operationId: unknownCommand.id, expectedUnknownCode: 'PROVIDER_TIMEOUT', outcome: 'NOT_APPLIED', evidenceReference: 'ticket:ac45-002', reason: 'Second attempt' }), /Only an unknown command operation/);

      const notAppliedKey = randomUUID();
      const notAppliedStart = await db.$transaction(tx => startOperation(tx, key(notAppliedKey, letter)));
      assert.equal(notAppliedStart.kind, 'execute');
      if (notAppliedStart.kind !== 'execute') return;
      await recordUnknownOperation(notAppliedStart.operationId, 'PROVIDER_TIMEOUT');
      const notApplied = await reconcileUnknownCommandOperation({ actorId: reconcilerId, operationId: notAppliedStart.operationId, expectedUnknownCode: 'PROVIDER_TIMEOUT', outcome: 'NOT_APPLIED', evidenceReference: 'ticket:ac45-002', reason: 'Provider confirmed no send occurred' });
      assert.deepEqual([notApplied.outcome, notApplied.state], ['NOT_APPLIED', 'COMPLETED']);
      const notAppliedReplay = await command(notAppliedKey, letter);
      assert.equal(notAppliedReplay.replayed, true);
      assert.equal((notAppliedReplay.result as { outcome?: string } | null)?.outcome, 'NOT_APPLIED');
      assert.equal(calls(), 3);

      // AC-45: an UNKNOWN queued background operation is reconciled the same way; APPLIED completes it,
      // NOT_APPLIED fails it explicitly, and neither path can be claimed or dispatched again.
      const appliedBg = randomUUID();
      await db.backgroundOperation.create({ data: { id: appliedBg, firmId, clientId, engagementId, type: 'TEST.EXTERNAL.DISPATCH', state: 'UNKNOWN', unknownCode: 'PROVIDER_TIMEOUT', attemptCount: 1 } });
      await db.outboxEvent.create({ data: { id: appliedBg, operationId: appliedBg, firmId, clientId, engagementId, type: 'TEST.EXTERNAL.DISPATCH', payloadVersion: 1, payload: {} } });
      await assert.rejects(reconcileUnknownBackgroundOperation({ actorId, operationId: appliedBg, expectedRevision: 1, outcome: 'APPLIED', evidenceReference: 'ticket:ac45-003', reason: 'Provider trace confirms completion' }), /not granted/);
      await assert.rejects(reconcileUnknownBackgroundOperation({ actorId: reconcilerId, operationId: appliedBg, expectedRevision: 2, outcome: 'APPLIED', evidenceReference: 'ticket:ac45-003', reason: 'Provider trace confirms completion' }), /revision changed/);
      const appliedReceipt = await reconcileUnknownBackgroundOperation({ actorId: reconcilerId, operationId: appliedBg, expectedRevision: 1, outcome: 'APPLIED', evidenceReference: 'ticket:ac45-003', reason: 'Provider trace confirms completion' });
      assert.deepEqual([appliedReceipt.kind, appliedReceipt.outcome, appliedReceipt.state], ['BACKGROUND', 'APPLIED', 'COMPLETED']);
      const appliedRow = await db.backgroundOperation.findUniqueOrThrow({ where: { id: appliedBg } });
      assert.deepEqual([appliedRow.state, appliedRow.unknownCode, appliedRow.operatorRevision, (appliedRow.result as { evidenceReference?: string }).evidenceReference], ['COMPLETED', null, 2n, 'ticket:ac45-003']);
      assert.ok((await db.outboxEvent.findUniqueOrThrow({ where: { id: appliedBg } })).completedAt);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'OPERATION_RECONCILED', resourceType: 'BackgroundOperation', resourceId: appliedBg, actorId: reconcilerId } }), 1);
      assert.equal(await outbox.claimBackgroundOperation(appliedBg), false, 'a reconciled operation is never replayed');

      const rejectedBg = randomUUID();
      await db.backgroundOperation.create({ data: { id: rejectedBg, firmId, clientId, engagementId, type: 'TEST.EXTERNAL.DISPATCH', state: 'UNKNOWN', unknownCode: 'PROVIDER_TIMEOUT', attemptCount: 1 } });
      const rejectedReceipt = await reconcileUnknownBackgroundOperation({ actorId: reconcilerId, operationId: rejectedBg, expectedRevision: 1, outcome: 'NOT_APPLIED', evidenceReference: 'ticket:ac45-004', reason: 'Provider confirmed no send occurred' });
      assert.deepEqual([rejectedReceipt.outcome, rejectedReceipt.state], ['NOT_APPLIED', 'FAILED']);
      const rejectedRow = await db.backgroundOperation.findUniqueOrThrow({ where: { id: rejectedBg } });
      assert.deepEqual([rejectedRow.state, rejectedRow.errorCode, rejectedRow.unknownCode], ['FAILED', 'RECONCILED_NOT_APPLIED', null]);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'OPERATION_RECONCILED', resourceType: 'BackgroundOperation', resourceId: rejectedBg, actorId: reconcilerId } }), 1);
      assert.equal(await outbox.claimBackgroundOperation(rejectedBg), false, 'a reconciled-not-applied operation is not replayed');

      // A completed operation cannot later be relabelled as unknown.
      await assert.rejects(recordUnknownOperation((await db.operationRequest.findFirstOrThrow({ where: { callerKey: before } })).id, 'PROVIDER_TIMEOUT'), status(409));
      console.log('AC-45 outcomes: crash before the call left nothing; replay, conflict, race and unknown outcomes held');
    } finally {
      await db.$disconnect();
    }
  } finally {
    await container.stop();
  }
});
