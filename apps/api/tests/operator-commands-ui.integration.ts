import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('operator commands re-arm, cancel, lift quarantine and approve restart only through a reviewed preview and an immutable receipt', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_operator_commands').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'operator-command-token', AUTH_PROVIDER: 'development', WEB_ORIGIN: 'http://localhost:4200' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, AdministrationController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      PROVISION_WORKSPACE, beginRecoverySession } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), clientId = randomUUID(), other = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Operator firm' } });
    // Every firm has persisted safety state from creation; nothing is inferred later.
    const safety = await db.firmOperationSafety.findUniqueOrThrow({ where: { firmId } });
    assert.deepEqual([safety.operatingMode, safety.deploymentEpoch, safety.recoveryEpoch, safety.policyGeneration], ['LOCAL_ONLY', 1n, 0n, 1n]);
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: other, email: 'olly@example.test', displayName: 'Olly Other', role: 'ADMIN' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, grantedBy: other, reason: 'firm administrator' } });
    const engagement = async (name: string) => (await db.engagement.create({ data: { firmId, clientId, name } })).id;
    const [e1, e2, e3] = [await engagement('Provision blocked'), await engagement('Provision queued'), await engagement('Trial balance')];
    const failedAt = new Date(Date.now() - 60_000);
    const providerRetryAt = new Date(Date.now() + 900_000);
    const blocked = randomUUID(), queued = randomUUID(), local = randomUUID();
    await db.backgroundOperation.create({ data: { id: blocked, firmId, clientId, engagementId: e1, type: PROVISION_WORKSPACE, state: 'FAILED',
      errorCode: 'PROVIDER_BLOCKED', failedAt, attemptCount: 3, providerRetryAt } });
    await db.backgroundOperation.create({ data: { id: queued, firmId, clientId, engagementId: e2, type: PROVISION_WORKSPACE, state: 'QUEUED' } });
    await db.backgroundOperation.create({ data: { id: local, firmId, clientId, engagementId: e3, type: 'ValidateTrialBalance.v1', state: 'FAILED',
      errorCode: 'VALIDATION_FAILED', failedAt } });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class OperatorModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, AdministrationController], providers: [StaffSessionGuard] })(OperatorModule);
      return OperatorModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown, withXsrf = true) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(withXsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const runtime = await ok(await get('administration/runtime'));
    assert.deepEqual([runtime.safetyStateRecorded, runtime.operatingMode, runtime.deploymentEpoch], [true, 'LOCAL_ONLY', '1']);

    // The overview uses the source status vocabulary and offers re-arm only for the unresolved states.
    const overview = await ok(await get('operations'));
    assert.equal(overview.operatingMode, 'LOCAL_ONLY');
    assert.deepEqual(overview.retryableStates, ['PROVIDER_BLOCKED', 'DEAD_LETTER', 'AUTHORIZATION_BLOCKED', 'RESULT_UNCERTAIN']);
    const statusOf = (id: string) => overview.operations.find((o: { id: string }) => o.id === id).status;
    assert.deepEqual([statusOf(blocked), statusOf(queued), statusOf(local)], ['PROVIDER_BLOCKED', 'PENDING', 'DEAD_LETTER']);

    // State is a redacted, exact snapshot. Only workspace provisioning is re-armed here; other kinds are re-run in their workspace.
    const state = await ok(await get(`operations/commands/state?operationId=${blocked}`));
    assert.equal(state.canRetry, true);
    assert.equal(state.canCancel, false);
    assert.deepEqual(state.cancelBlockers, ['Only queued work without an unknown effect can be cancelled.']);
    assert.deepEqual([state.before.operation.kind, state.before.operation.status, state.before.operation.attemptCount, state.before.operation.expectedRevision],
      [PROVISION_WORKSPACE, 'PROVIDER_BLOCKED', '3', '1']);
    assert.match(state.reviewBasis, /^[0-9a-f]{64}$/);
    const localState = await ok(await get(`operations/commands/state?operationId=${local}`));
    assert.deepEqual(localState.retryBlockers, ['This kind of operation is re-run from its own workspace, not re-armed here.']);
    await failure(await get(`operations/commands/state?operationId=${randomUUID()}`), 403, 'scope.denied');
    await failure(await get('operations/commands/state?operationId=00000000-0000-0000-0000-000000000000'), 400, 'operations.invalid');

    // Preview binds the exact input and snapshot. Executing needs the review assent, its basis and the previewed hash.
    const retryInput = { action: 'RETRY', operationId: blocked, recoverySessionId: null, disposition: null, findings: null };
    const requestId = randomUUID();
    const preview = (await ok(await post('operations/commands/preview', { requestId, input: retryInput, reviewBasis: state.reviewBasis, expectedRequestHash: null, reviewed: false }))).value;
    assert.deepEqual([preview.canProceed, preview.blockers, preview.summary], [true, [], `Re-arm ${PROVISION_WORKSPACE}; unknown effects remain reconciliation-only.`]);
    assert.deepEqual(preview.canonicalInput, retryInput);
    await failure(await post('operations/commands/preview', { requestId, input: { ...retryInput, disposition: 'x' }, reviewed: false }), 400, 'operations.invalid');
    const reviewed = { requestId, input: retryInput, reviewBasis: preview.reviewBasis, expectedRequestHash: preview.requestHash, reviewed: true };
    await failure(await post('operations/commands/actions', { ...reviewed, reviewed: false }), 400, 'operations.invalid');
    assert.equal((await post('operations/commands/actions', reviewed, false)).status, 403);
    await failure(await post('operations/commands/actions', { ...reviewed, expectedRequestHash: 'a'.repeat(64) }), 409, 'revision.stale', 'The reviewed operator state changed.');
    // The legacy alias never bypasses review.
    await failure(await post(`operations/${blocked}/retry`, {}), 409, 'revision.stale');
    assert.equal(await db.operatorCommandReceipt.count(), 0);

    const receipt = (await ok(await post('operations/commands/actions', reviewed))).value;
    assert.deepEqual([receipt.requestId, receipt.requestHash, receipt.action, receipt.actorId], [requestId, preview.requestHash, 'RETRY', fixtureUser]);
    assert.match(receipt.actorEpoch, /^\d+$/);
    // The receipt epoch is the session generation counted from 1.
    const generation = String(BigInt(receipt.actorEpoch) - 1n);
    assert.deepEqual(receipt.preview, preview);
    assert.deepEqual(receipt.commandEvent.before, preview.before);
    assert.deepEqual([receipt.commandEvent.after.operation.status, receipt.commandEvent.after.operation.attemptCount, receipt.commandEvent.after.operation.expectedRevision],
      ['RETRY_WAIT', '0', '2']);
    const rearmed = await db.backgroundOperation.findUniqueOrThrow({ where: { id: blocked } });
    assert.deepEqual([rearmed.state, rearmed.errorCode, rearmed.failedAt, rearmed.attemptCount, rearmed.operatorRevision], ['QUEUED', null, null, 0, 2n]);
    assert.equal(rearmed.providerRetryAt?.getTime(), providerRetryAt.getTime());
    assert.equal(receipt.commandEvent.after.operation.nextAttemptAt, providerRetryAt.toISOString());
    assert.equal(receipt.commandEvent.after.operation.hasLease, false);
    const sourceEvent = await db.backgroundOperationEvent.findUniqueOrThrow({ where: { id: receipt.commandEvent.operationEventId } });
    assert.deepEqual([sourceEvent.operationId, sourceEvent.kind, sourceEvent.executorUserId], [blocked, 'operation.recovery-retry.v1', fixtureUser]);

    // The same reviewed request replays the original receipt; changed intent cannot reuse its identity.
    assert.deepEqual((await ok(await post('operations/commands/actions', reviewed))).value, receipt);
    await failure(await post('operations/commands/actions', { ...reviewed, input: { ...retryInput, operationId: local } }), 409, 'idempotency.conflict');
    assert.equal(await db.operatorCommandReceipt.count(), 1);
    assert.deepEqual(await ok(await get(`operations/commands/receipts/${requestId}?requestHash=${preview.requestHash}`)), { found: true, receipt });
    await failure(await get(`operations/commands/receipts/${requestId}?requestHash=${'b'.repeat(64)}`), 409, 'idempotency.conflict');
    assert.deepEqual(await ok(await get(`operations/commands/receipts/${randomUUID()}?requestHash=${'b'.repeat(64)}`)), { found: false, receipt: null });
    await failure(await get(`operations/commands/receipts/${requestId}`), 400, 'operations.invalid');

    // A re-armed operation is no longer retryable; queued work that never reached the provider can be cancelled with a disposition.
    const after = await ok(await get(`operations/commands/state?operationId=${blocked}`));
    assert.deepEqual([after.canRetry, after.before.operation.status], [false, 'RETRY_WAIT']);

    // A manual wait can begin after discovery or re-arm. All operator views
    // must agree with the worker without rewriting an existing receipt.
    const prior = await ok(await get(`operations/commands/state?operationId=${queued}`));
    const decisionId = randomUUID(), workspaceId = randomUUID();
    const manualRetryAt = new Date(providerRetryAt.getTime() + 300_000);
    await db.clientAcceptanceDecision.create({ data: { id: decisionId, firmId, clientId, decision: 'Accepted', serviceRoute: 'Statutory audit',
      generation: 1n, path: 'NEW_CLIENT', decidedByUserId: other, decidedAt: failedAt } });
    await db.clientWorkspace.create({ data: { id: workspaceId, firmId, clientId, acceptanceDecisionId: decisionId, purpose: 'PRIMARY',
      logicalKey: `client-workspace/${firmId}/${clientId}`, createdAt: failedAt, manualRetryAt } });
    const heldOverview = await ok(await get('operations'));
    for (const id of [queued, blocked]) {
      const listed = heldOverview.operations.find((o: { id: string }) => o.id === id);
      const exact = (await ok(await get(`operations/discovery?operationId=${id}`))).operations[0];
      const snapshot = (await ok(await get(`operations/commands/state?operationId=${id}`))).before.operation;
      for (const view of [listed, exact, snapshot])
        assert.deepEqual([view.status, view.nextAttemptAt], ['RETRY_WAIT', manualRetryAt.toISOString()]);
      assert.equal(snapshot.hasLease, false);
      assert.equal(Object.hasOwn(listed, 'clientId'), false);
    }
    assert.deepEqual((await ok(await get(`operations/commands/receipts/${requestId}?requestHash=${preview.requestHash}`))).receipt, receipt);
    const staleCancel = { action: 'CANCEL', operationId: queued, recoverySessionId: null, disposition: 'Cancel queued provisioning' };
    await failure(await post('operations/commands/preview', { requestId: randomUUID(), input: staleCancel,
      reviewBasis: prior.reviewBasis, reviewed: false }), 409, 'revision.stale');
    await db.clientWorkspace.update({ where: { id: workspaceId }, data: { manualRetryAt: new Date(providerRetryAt.getTime() - 300_000) } });
    const laterProvider = await ok(await get(`operations/commands/state?operationId=${blocked}`));
    assert.equal(laterProvider.before.operation.nextAttemptAt, providerRetryAt.toISOString());
    await db.clientWorkspace.update({ where: { id: workspaceId }, data: { manualRetryAt: failedAt } });
    const expired = (await ok(await get(`operations/discovery?operationId=${queued}`))).operations[0];
    assert.deepEqual([expired.status, expired.nextAttemptAt], ['PENDING', null]);

    await db.backgroundOperation.update({ where: { id: queued }, data: { rearmedAt: failedAt, providerRetryAt } });
    const cancelState = await ok(await get(`operations/commands/state?operationId=${queued}`));
    assert.equal(cancelState.canCancel, true);
    const cancelInput = { action: 'CANCEL', operationId: queued, recoverySessionId: null, disposition: '  Engagement withdrawn before provisioning.  ', findings: null };
    const cancelRequest = randomUUID();
    const cancelPreview = (await ok(await post('operations/commands/preview', { requestId: cancelRequest, input: cancelInput, reviewBasis: cancelState.reviewBasis, reviewed: false }))).value;
    assert.equal(cancelPreview.canonicalInput.disposition, 'Engagement withdrawn before provisioning.');
    await failure(await post(`operations/${blocked}/cancel`, { requestId: cancelRequest, input: cancelInput, reviewBasis: cancelPreview.reviewBasis,
      expectedRequestHash: cancelPreview.requestHash, reviewed: true }), 409, 'revision.stale');
    const cancelled = (await ok(await post(`operations/${queued}/cancel`, { requestId: cancelRequest, input: cancelInput, reviewBasis: cancelPreview.reviewBasis,
      expectedRequestHash: cancelPreview.requestHash, reviewed: true }))).value;
    assert.deepEqual([cancelled.commandEvent.after.operation.status, cancelled.commandEvent.after.operation.cancellationDisposition],
      ['CANCELLED_WITH_DISPOSITION', 'Engagement withdrawn before provisioning.']);
    const stopped = await db.backgroundOperation.findUniqueOrThrow({ where: { id: queued } });
    assert.equal(stopped.providerRetryAt?.getTime(), providerRetryAt.getTime(), 'cancellation retains the provider deadline for manual provisioning');
    assert.equal(cancelled.commandEvent.after.operation.nextAttemptAt, null);
    assert.deepEqual([stopped.state, stopped.cancellationDisposition, stopped.cancelledAt !== null], ['CANCELLED', 'Engagement withdrawn before provisioning.', true]);

    // Evidence is append-only.
    const immutable = /immutable/;
    await assert.rejects(db.$executeRaw`UPDATE "OperatorCommandReceipt" SET "action" = 'CANCEL'`, immutable);
    await assert.rejects(db.$executeRaw`DELETE FROM "OperatorCommandEvent"`, immutable);
    await assert.rejects(db.$executeRaw`DELETE FROM "BackgroundOperationEvent"`, immutable);
    await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE "OperatorCommandReceipt"'), immutable);

    // A sessionless legacy quarantine is lifted once, through the same review, and the deployment epoch moves.
    await db.firmOperationSafety.update({ where: { firmId }, data: { operatingMode: 'RECOVERY_QUARANTINE' } });
    const quarantined = await ok(await get('operations/commands/state'));
    assert.deepEqual([quarantined.canLiftQuarantine, quarantined.canApproveRecoveryRestart, quarantined.before.recoverySession], [true, false, null]);
    const retryBlocked = await ok(await get(`operations/commands/state?operationId=${local}`));
    assert.ok(retryBlocked.retryBlockers.includes('Re-arm requires local-only operating mode.'));
    const liftInput = { action: 'LIFT_QUARANTINE', operationId: null, recoverySessionId: null, disposition: null, findings: null };
    const liftRequest = randomUUID();
    const liftPreview = (await ok(await post('operations/commands/preview', { requestId: liftRequest, input: liftInput, reviewBasis: quarantined.reviewBasis, reviewed: false }))).value;
    assert.equal(liftPreview.canProceed, true);
    const lifted = (await ok(await post('operations/lift-quarantine', { requestId: liftRequest, input: liftInput, reviewBasis: liftPreview.reviewBasis,
      expectedRequestHash: liftPreview.requestHash, reviewed: true }))).value;
    assert.deepEqual([lifted.commandEvent.after.operatingMode, lifted.commandEvent.after.deploymentEpoch], ['LOCAL_ONLY', '2']);

    // A recorded restore quarantines the firm; restart is approved once, for the exact current session and findings.
    const actor = { firmId, userId: fixtureUser, generation };
    await assert.rejects(beginRecoverySession(actor, { restorePoint: 'nightly-2026-12-16', externalEpoch: 0n, reconciliationScope: 'All provider work', findings: 'Pending' }));
    const sessionId = await beginRecoverySession(actor, { restorePoint: 'nightly-2026-12-16', externalEpoch: 7n,
      reconciliationScope: 'Provider work after the restore point', findings: 'Reconciliation in progress' });
    await assert.rejects(beginRecoverySession(actor, { restorePoint: 'older', externalEpoch: 7n, reconciliationScope: 'x', findings: 'y' }), /newer external recovery epoch/);
    const recovering = await ok(await get(`operations/commands/state?recoverySessionId=${sessionId}`));
    assert.deepEqual([recovering.before.operatingMode, recovering.before.recoveryEpoch, recovering.canLiftQuarantine, recovering.canApproveRecoveryRestart],
      ['RECOVERY_QUARANTINE', '7', false, true]);
    assert.deepEqual(recovering.liftQuarantineBlockers, ['Approve the exact current recovery session and findings before lifting quarantine.']);
    await failure(await get(`operations/commands/state?recoverySessionId=${randomUUID()}`), 409, 'revision.stale');
    const approveInput = { action: 'APPROVE_RECOVERY_RESTART', operationId: null, recoverySessionId: sessionId, disposition: null, findings: ' Two workspaces reconciled; none duplicated. ' };
    const approveRequest = randomUUID();
    const approvePreview = (await ok(await post('operations/commands/preview', { requestId: approveRequest, input: approveInput, reviewBasis: recovering.reviewBasis, reviewed: false }))).value;
    const approved = (await ok(await post('operations/commands/actions', { requestId: approveRequest, input: approveInput, reviewBasis: approvePreview.reviewBasis,
      expectedRequestHash: approvePreview.requestHash, reviewed: true }))).value;
    const afterSession = approved.commandEvent.after.recoverySession;
    assert.deepEqual([approved.commandEvent.after.operatingMode, approved.commandEvent.after.deploymentEpoch, afterSession.findings, afterSession.approvedByUserId],
      ['LOCAL_ONLY', '3', 'Two workspaces reconciled; none duplicated.', fixtureUser]);
    await assert.rejects(db.operationRecoverySession.update({ where: { id: sessionId }, data: { findings: 'rewritten' } }), /one restart approval/);
    const done = await ok(await get('operations/commands/state'));
    assert.deepEqual([done.canApproveRecoveryRestart, done.canLiftQuarantine], [false, false]);

    // Losing firm-wide administration, while still signed in with client access, refuses every command read and write.
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId, grantedBy: other, reason: 'client work' } as never });
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, clientId: null }, data: { revokedAt: new Date(), revokedBy: other } });
    await failure(await get(`operations/commands/state?operationId=${blocked}`), 403, 'scope.denied');
    await failure(await post('operations/commands/preview', { requestId: randomUUID(), input: retryInput, reviewed: false }), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
