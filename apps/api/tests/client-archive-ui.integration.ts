import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('client archive state is fenced by revision, reversible and recorded as append-only history', { timeout: process.platform === 'win32' ? 360_000 : 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_archive').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  const tempDirs: string[] = [];
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-archive-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, PortfolioUiController, updateClientProfile, exportClientArchiveSnapshot, verifyAndRestoreClientArchiveSnapshot } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Creation firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha Trading' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta Engagement Only' } })).id;
    const foreign = (await db.client.create({ data: { firmId: otherFirm, name: 'Foreign client' } })).id;
    const existing = async (clientId: string, route: string, start: string, end: string) => {
      const id = (await db.engagement.create({ data: { firmId, clientId, name: route, serviceRoute: route, serviceProfileId: 'standard', periodStart: new Date(`${start}T00:00:00Z`), periodEnd: new Date(`${end}T00:00:00Z`) } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: id, role: 'APPROVER' } });
      return id;
    };
    const alpha2025 = await existing(alpha, 'StatutoryAudit', '2025-01-01', '2025-12-31');
    const betaAudit = await existing(beta, 'StatutoryAudit', '2025-01-01', '2025-12-31');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: beta, engagementId: betaAudit, grantedBy: fixtureUser, reason: 'one engagement' } });

    app = await NestFactory.create((() => {
      class ArchiveModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, PortfolioUiController], providers: [StaffSessionGuard] })(ArchiveModule);
      return ArchiveModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const base = (clientId: string) => `${origin}/api/ui/clients/${clientId}/engagement-creation`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const post = (url: string, body: unknown, xsrf = true) => fetch(url, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client read' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: beta, grantedBy: fixtureUser, reason: 'client read' } });
    const page = async (clientId: string) => (await get(`${origin}/api/ui/clients/${clientId}`)).json();
    const put = (clientId: string, body: unknown, xsrf = true) => fetch(`${origin}/api/ui/clients/${clientId}/archive-state`, {
      method: 'PUT', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });

    const before = await page(alpha);
    assert.equal(before.canManageArchive, true);
    assert.equal(before.isArchived, false);
    assert.equal(before.lifecycleRevision, '0');
    assert.equal(before.lastArchivedAt, null);
    assert.equal((await page(beta)).canManageArchive, false, 'an engagement-scoped preparation grant cannot archive the client');

    const readiness = (id: string) => get(`${origin}/api/ui/clients/${id}/offboarding-readiness`);
    const endpoint = (id: string) => `${origin}/api/ui/clients/${id}/offboarding-closeout`;
    assert.equal((await readiness(beta)).status, 403);
    assert.equal((await readiness(foreign)).status, 403);
    const workItems = async () => (await (await readiness(alpha)).json()).sections[0].items;
    assert.equal((await workItems())[1].state, 'UNKNOWN');
    const narrow = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'FIELDWORK_WRITE',
      firmId, clientId: alpha, engagementId: alpha2025, grantedBy: fixtureUser, reason: 'one engagement only' } });
    await db.workTask.create({ data: { id: randomUUID(), firmId, clientId: alpha, engagementId: null,
      title: 'Client-only internal item', status: 'IN_PROGRESS', createdAt: new Date() } });
    assert.equal((await workItems())[1].state, 'UNKNOWN');
    await db.roleGrant.update({ where: { id: narrow.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const taskGrant = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'FIELDWORK_WRITE',
      firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'offboarding task coverage' } });
    const task = { firmId, clientId: alpha, engagementId: alpha2025, title: 'Internal task', createdAt: new Date() };
    const openTask = randomUUID();
    await db.workTask.createMany({ data: [
      { ...task, id: openTask, status: 'OPEN' }, { ...task, id: randomUUID(), status: 'CANCELLED' },
      { ...task, id: randomUUID(), status: 'COMPLETED', completedAt: new Date() },
      { ...task, id: randomUUID(), clientId: beta, engagementId: betaAudit, status: 'OPEN' },
    ] });
    const pbc = { firmId, clientId: alpha, engagementId: alpha2025, objective: 'Internal request', area: 'BANK',
      periodStart: new Date('2025-01-01'), periodEnd: new Date('2025-12-31'), clientOwnerUserId: randomUUID(),
      firmOwnerUserId: fixtureUser, reviewerUserId: fixtureUser, dueDate: '2026-01-10', revision: 1n, updatedAt: new Date() };
    await db.retainedPbcRequest.createMany({ data: [
      { ...pbc, id: randomUUID(), state: 'SENT' }, { ...pbc, id: randomUUID(), state: 'CLOSED' },
      { ...pbc, id: randomUUID(), clientId: beta, engagementId: betaAudit, state: 'SENT' },
    ] });
    const initial = await (await readiness(alpha)).json();
    assert.deepEqual(initial.sections[0].items.slice(1).map((i: { count: number }) => i.count), [2, 1]);
    assert.doesNotMatch(JSON.stringify(initial), /Internal request|Internal task|Client-only internal item/);
    await db.workTask.update({ where: { id: openTask }, data: { status: 'IN_PROGRESS' } });
    const beforePhase = await (await readiness(alpha)).json();
    assert.notEqual(beforePhase.readinessDigest, initial.readinessDigest);
    // Both stages are shown as Draft. A prior closeout must still be reviewed again.
    await db.engagement.update({ where: { id: alpha2025 }, data: { state: 'PROPOSAL_GENERATION', version: { increment: 1 } } });
    const response = await readiness(alpha);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const view = await response.json();
    assert.deepEqual(view.sections, beforePhase.sections);
    assert.doesNotMatch(JSON.stringify(view), /PROPOSAL_GENERATION/);
    assert.notEqual(view.readinessDigest, beforePhase.readinessDigest);
    assert.equal(view.archiveRevision, '0');
    assert.equal(view.overallState, 'ACTION_REQUIRED');
    assert.match(view.readinessDigest, /^[a-f0-9]{64}$/);
    assert.equal((await (await readiness(alpha)).json()).readinessDigest, view.readinessDigest);
    assert.deepEqual(view.sections[0].items[0], {
      key: 'OPEN_ENGAGEMENTS', state: 'ACTION_REQUIRED', label: 'Engagements not closed', count: 1, detail: 'Draft 1',
    });
    for (const section of view.sections.slice(1)) {
      assert.equal(section.ownerRoute, null);
      for (const item of section.items) assert.deepEqual([item.state, item.count], ['UNKNOWN', null]);
    }
    const request = { requestKey: randomUUID(), dispositionNotes: '  Needs finance review.  ', expectedRevision: '0',
      expectedReadinessDigest: view.readinessDigest, acknowledgedActionItems: ['OPEN_ENGAGEMENTS', 'OPEN_TASKS', 'OPEN_PBC_REQUESTS'], archiveClientOnCloseout: false };
    const review = (body: unknown) => post(endpoint(alpha), body);
    const recover = (body: unknown) => post(endpoint(alpha) + '/recovery', body);
    assert.equal((await post(endpoint(alpha), request, false)).status, 403);
    assert.equal((await post(endpoint(beta), request)).status, 403);
    assert.equal((await post(endpoint(foreign), request)).status, 403);
    assert.equal((await recover(request)).status, 409, 'absence alone is not proof');
    const stalePhase = await review({ ...request, expectedReadinessDigest: beforePhase.readinessDigest });
    assert.equal(stalePhase.status, 409);
    assert.equal((await stalePhase.json()).code, 'generation.stale');
    assert.equal((await review({ ...request, archiveClientOnCloseout: true })).status, 409);
    assert.equal((await review({ ...request, expectedReadinessDigest: '0'.repeat(64) })).status, 409);
    for (const patch of [{ dispositionNotes: '  ' }, { requestKey: 'no' }, { acknowledgedActionItems: ['UNRELEASED_LEGAL_HOLDS'] },
      { acknowledgedActionItems: ['OPEN_ENGAGEMENTS', 'OPEN_ENGAGEMENTS'] }])
      assert.equal((await review({ ...request, ...patch })).status, 400);
    assert.equal(await db.clientOffboardingRecord.count(), 0);

    const reviews = await Promise.all([review(request), review(request)]);
    assert.deepEqual(reviews.map(r => r.status), [200, 200]);
    const receipt = await reviews[0]!.json();
    assert.deepEqual(await reviews[1]!.json(), receipt);
    assert.equal(receipt.status, 'BLOCKED_DECISION');
    assert.equal(receipt.dispositionNotes, 'Needs finance review.');
    assert.equal(receipt.decidedByUserId, fixtureUser);
    assert.equal(receipt.readinessDigest, view.readinessDigest);
    await db.engagement.update({ where: { id: alpha2025 }, data: { state: 'DUAL_KEY_PENDING', version: { increment: 1 } } });
    assert.equal((await review({ ...request, requestKey: randomUUID() })).status, 409);
    assert.deepEqual(await (await review(request)).json(), receipt);
    assert.deepEqual((await (await recover(request)).json()).receipt, receipt);
    assert.equal(await db.clientOffboardingRecord.count(), 1);
    assert.equal(await db.clientLifecycleEvent.count(), 0);
    assert.deepEqual(await page(alpha), before);
    assert.equal((await review({ ...request, dispositionNotes: 'Different' })).status, 409);
    assert.equal((await recover({ ...request, acknowledgedActionItems: [] })).status, 409);
    await assert.rejects(db.clientOffboardingRecord.update({ where: { id: receipt.recordId }, data: { dispositionNotes: 'Edited' } }));
    await assert.rejects(db.clientOffboardingRecord.delete({ where: { id: receipt.recordId } }));
    const rejectStale = async (expectedReadinessDigest: string) => {
      const result = await review({ ...request, requestKey: randomUUID(), expectedReadinessDigest });
      assert.equal(result.status, 409);
      assert.equal((await result.json()).code, 'generation.stale');
    };
    await db.$executeRaw`INSERT INTO "WorkTask" (id, "firmId", "clientId", "engagementId", title, status, "createdAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${alpha}::uuid, ${alpha2025}::uuid, 'Private bulk task', 'OPEN', now()
      FROM generate_series(1, 9998)`;
    assert.equal((await workItems())[1].count, 10000);
    await db.workTask.createMany({ data: [randomUUID(), randomUUID()].map(id => ({ ...task, id, status: 'OPEN' })) });
    const manyTasks = await (await readiness(alpha)).json();
    assert.equal(manyTasks.sections[0].items[1].count, 10002);
    assert.equal((await (await readiness(alpha)).json()).readinessDigest, manyTasks.readinessDigest);
    const lastTask = await db.workTask.findFirstOrThrow({ where: { firmId, clientId: alpha, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      orderBy: { id: 'desc' } });
    assert.ok(!JSON.stringify(manyTasks).includes(lastTask.id));
    assert.doesNotMatch(JSON.stringify(manyTasks), /Private bulk task/);
    await db.workTask.update({ where: { id: lastTask.id }, data: { status: lastTask.status === 'OPEN' ? 'IN_PROGRESS' : 'OPEN' } });
    await rejectStale(manyTasks.readinessDigest);
    assert.equal((await workItems())[1].count, 10002);
    await db.roleGrant.update({ where: { id: taskGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await workItems())[1].count, null);
    const beforeRequests = await (await readiness(alpha)).json();
    await db.$executeRaw`INSERT INTO "RetainedPbcRequest" (id, "firmId", "clientId", "engagementId", objective,
      "periodStart", "periodEnd", area, "clientOwnerUserId", "firmOwnerUserId", "reviewerUserId", "dueDate", state, revision, "updatedAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${alpha}::uuid, ${alpha2025}::uuid, 'Private bulk request',
        DATE '2025-01-01', DATE '2025-12-31', 'BANK', ${pbc.clientOwnerUserId}::uuid, ${fixtureUser}::uuid,
        ${fixtureUser}::uuid, '2026-01-10', 'SENT', 1, now() FROM generate_series(1, 10000)`;
    const manyRequests = await (await readiness(alpha)).json();
    assert.equal(manyRequests.sections[0].items[2].count, 10001);
    assert.doesNotMatch(JSON.stringify(manyRequests), /Private bulk request/);
    await rejectStale(beforeRequests.readinessDigest);
    await db.retainedPbcRequest.create({ data: { ...pbc, id: randomUUID(), state: 'ACCEPTED' } });
    assert.equal((await (await readiness(alpha)).json()).readinessDigest, manyRequests.readinessDigest);
    const fullRead = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ',
      firmId, grantedBy: fixtureUser, reason: 'firm-wide management visibility' } });
    const hold = { firmId, clientId: alpha, engagementId: alpha2025, reason: 'Confidential legal reason', createdAt: new Date() };
    await db.engagementHold.createMany({ data: [
      { ...hold, id: randomUUID(), kind: 'LEGAL' },
      { ...hold, id: randomUUID(), kind: 'LEGAL', releasedAt: new Date() },
      { ...hold, id: randomUUID(), kind: 'PROFESSIONAL' },
    ] });
    const legalView = await (await readiness(alpha)).json();
    assert.equal(legalView.sections[4].items[1].count, 1);
    assert.doesNotMatch(JSON.stringify(legalView), /Confidential legal reason/);
    await db.$executeRaw`INSERT INTO "EngagementHold" (id, "firmId", "clientId", "engagementId", kind, reason, "createdAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${alpha}::uuid, ${alpha2025}::uuid, 'LEGAL', 'Private bulk reason', now()
      FROM generate_series(1, 10001)`;
    const manyHolds = await (await readiness(alpha)).json();
    assert.equal(manyHolds.sections[4].items[1].count, 10002);
    const lastHold = await db.engagementHold.findFirstOrThrow({ where: { firmId, clientId: alpha, kind: 'LEGAL', releasedAt: null },
      orderBy: { id: 'desc' } });
    assert.ok(!JSON.stringify(manyHolds).includes(lastHold.id));
    assert.doesNotMatch(JSON.stringify(manyHolds), /Private bulk reason/);
    await db.engagementHold.update({ where: { id: lastHold.id }, data: { releasedAt: new Date() } });
    // Keep the replacement beyond the first page so the earlier facts are unchanged.
    await db.engagementHold.create({ data: { ...hold, id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', kind: 'LEGAL' } });
    await rejectStale(manyHolds.readinessDigest);
    assert.equal((await (await readiness(alpha)).json()).sections[4].items[1].count, 10002);
    await db.roleGrant.update({ where: { id: fullRead.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await (await readiness(alpha)).json()).sections[4].items[1].count, null);
    const obsolete = { ...request, requestKey: randomUUID() };

    assert.equal((await put(alpha, { isArchived: true, expectedRevision: '0' }, false)).status, 403, 'archiving needs the XSRF token');
    for (const bad of [{ isArchived: 'yes', expectedRevision: '0' }, { isArchived: true, expectedRevision: 0 }, { isArchived: true, expectedRevision: '-1' }, { isArchived: true }]) {
      const response = await put(alpha, bad);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'request.invalid');
    }
    const forbidden = await put(beta, { isArchived: true, expectedRevision: '0' });
    assert.equal(forbidden.status, 403);
    assert.equal((await forbidden.json()).code, 'scope.denied');
    assert.equal((await put(foreign, { isArchived: true, expectedRevision: '0' })).status, 403);

    // A profile edit cannot change archive state under a single engagement grant.
    const betaProfile = (status: string) => updateClientProfile(fixtureUser, betaAudit, beta, {
      idempotencyKey: randomUUID(), status, legalName: 'Should not change',
    });
    await assert.rejects(betaProfile('ARCHIVED'), { status: 403 });
    assert.equal((await db.client.findUniqueOrThrow({ where: { id: beta } })).legalName, null);
    assert.equal(await db.clientLifecycleEvent.count({ where: { clientId: beta } }), 0);
    // A client archived before event recording may begin its history with a restore.
    await db.client.update({ where: { id: beta }, data: { status: 'ARCHIVED' } });
    for (const status of ['ACTIVE', 'SUSPENDED']) await assert.rejects(betaProfile(status), { status: 403 });
    assert.equal(await db.clientLifecycleEvent.count({ where: { clientId: beta } }), 0);

    const archived = await put(alpha, { isArchived: true, expectedRevision: '0' });
    assert.equal(archived.status, 200);
    assert.equal(archived.headers.get('cache-control'), 'no-store');
    const state = await archived.json();
    assert.deepEqual(Object.keys(state), ['isArchived', 'lastArchivedAt', 'revision']);
    assert.equal(state.isArchived, true);
    assert.equal(state.revision, '1');
    assert.ok(Number.isFinite(Date.parse(state.lastArchivedAt)));
    assert.equal((await review(obsolete)).status, 409);
    assert.deepEqual(await (await review(request)).json(), receipt);
    const committed = await (await recover(request)).json();
    assert.equal(committed.outcome, 'COMMITTED_RECEIPT');
    assert.equal(committed.currentArchiveRevision, '1');
    assert.deepEqual(committed.receipt, receipt);
    const absent = await (await recover(obsolete)).json();
    assert.equal(absent.outcome, 'SUPERSEDED_WITHOUT_COMMIT');
    assert.equal(absent.receipt, null);
    assert.equal(absent.currentArchiveRevision, '1');
    assert.equal(await db.clientOffboardingRecord.count(), 1);
    const after = await page(alpha);
    assert.equal(after.isArchived, true);
    assert.equal(after.status, 'ARCHIVED');
    assert.equal(after.lifecycleRevision, '1');
    assert.equal(after.lastArchivedAt, state.lastArchivedAt);
    assert.equal(after.metrics.engagements, 1, 'archiving keeps the engagement history readable');

    const stale = await put(alpha, { isArchived: false, expectedRevision: '0' });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'generation.stale');
    const unchanged = await (await put(alpha, { isArchived: true, expectedRevision: '1' })).json();
    assert.deepEqual(unchanged, state, 'repeating the current state records nothing');

    const restored = await (await put(alpha, { isArchived: false, expectedRevision: '1' })).json();
    assert.deepEqual(restored, { isArchived: false, lastArchivedAt: state.lastArchivedAt, revision: '2' });
    assert.equal((await page(alpha)).status, 'ACTIVE');
    assert.deepEqual((await db.clientLifecycleEvent.findMany({ where: { clientId: alpha }, orderBy: { revision: 'asc' } })).map(e => [e.revision, e.eventKind, e.actorId]),
      [[1n, 'ARCHIVED', fixtureUser], [2n, 'RESTORED', fixtureUser]]);
    await assert.rejects(db.clientLifecycleEvent.deleteMany({ where: { clientId: alpha } }), 'lifecycle history is append-only');

    // Archiving through the client profile keeps the same history and revision.
    await updateClientProfile(fixtureUser, alpha2025, alpha, { idempotencyKey: randomUUID(), status: 'ARCHIVED' });
    const viaProfile = await page(alpha);
    assert.equal(viaProfile.isArchived, true);
    assert.equal(viaProfile.lifecycleRevision, '3');

    // Client archive retention export & isolated restore (Step X).
    const staffActor = {
      sessionId: randomUUID(),
      userId: fixtureUser,
      firmId,
      generation: '0',
      staff: true,
      displayName: 'Partner',
      email: 'partner@example.test',
    };
    await assert.rejects(exportClientArchiveSnapshot(staffActor, beta), /Access denied/);
    await assert.rejects(exportClientArchiveSnapshot(staffActor, foreign), /Access denied/);
    const exportedClient = await exportClientArchiveSnapshot(staffActor, alpha);
    assert.equal(exportedClient.sha256, createHash('sha256').update(exportedClient.bytes).digest('hex'));
    const okDir = mkdtempSync(join(tmpdir(), 'auditsphere-client-restore-ok-'));
    tempDirs.push(okDir);
    const restoredClient = verifyAndRestoreClientArchiveSnapshot(exportedClient.bytes, {
      firmId, clientId: alpha, expectedSha256: exportedClient.sha256,
    }, okDir);
    assert.equal(restoredClient.archiveRevision, '3');
    assert.equal(restoredClient.lifecycleEventCount, 3);
    assert.equal(restoredClient.offboardingRecordCount, 1);
    assert.equal(createHash('sha256').update(readFileSync(join(okDir, 'client-archive-snapshot.json'))).digest('hex'), exportedClient.sha256);
    assert.deepEqual(verifyAndRestoreClientArchiveSnapshot(exportedClient.bytes, {
      firmId, clientId: alpha, expectedSha256: exportedClient.sha256,
    }, okDir), restoredClient);

    const badDir = mkdtempSync(join(tmpdir(), 'auditsphere-client-restore-bad-'));
    tempDirs.push(badDir);
    assert.throws(() => verifyAndRestoreClientArchiveSnapshot(exportedClient.bytes, {
      firmId: otherFirm, clientId: alpha, expectedSha256: exportedClient.sha256,
    }, badDir), /identity mismatch/);
    assert.throws(() => verifyAndRestoreClientArchiveSnapshot(Buffer.from(exportedClient.bytes.toString() + ' '), {
      firmId, clientId: alpha, expectedSha256: exportedClient.sha256,
    }, badDir), /SHA-256 verification failed/);
    assert.equal(readdirSync(badDir).length, 0);

    assert.equal((await put(alpha, { isArchived: false, expectedRevision: '3' })).status, 200);
    await assert.rejects(exportClientArchiveSnapshot(staffActor, alpha), /archived client is required/i);
    assert.equal((await put(alpha, { isArchived: true, expectedRevision: '4' })).status, 200);
    const later = await exportClientArchiveSnapshot(staffActor, alpha);
    assert.notEqual(later.sha256, exportedClient.sha256);
    const laterIdentity = { firmId, clientId: alpha, expectedSha256: later.sha256 };
    assert.throws(() => verifyAndRestoreClientArchiveSnapshot(later.bytes, laterIdentity, okDir), /destination already contains a different snapshot/i);
    assert.deepEqual(readFileSync(join(okDir, 'client-archive-snapshot.json')), exportedClient.bytes);
    assert.deepEqual(readdirSync(okDir), ['client-archive-snapshot.json']);
    const laterDir = mkdtempSync(join(tmpdir(), 'auditsphere-client-restore-later-'));
    tempDirs.push(laterDir);
    const laterReceipt = verifyAndRestoreClientArchiveSnapshot(later.bytes, laterIdentity, laterDir);
    assert.equal(laterReceipt.archiveRevision, '5');
    assert.equal(laterReceipt.lifecycleEventCount, 5);
    assert.equal(laterReceipt.offboardingRecordCount, restoredClient.offboardingRecordCount);
    assert.deepEqual(readFileSync(join(laterDir, 'client-archive-snapshot.json')), later.bytes);

    // Hold a restore uncommitted until the profile writer waits on this client.
    let profileWrite: ReturnType<typeof updateClientProfile> | undefined;
    await db.$transaction(async tx => {
      await tx.client.update({ where: { id: alpha }, data: { status: 'ACTIVE' } });
      await tx.clientLifecycleEvent.create({ data: { firmId, clientId: alpha, actorId: fixtureUser,
        revision: 6n, eventKind: 'RESTORED', occurredAt: new Date() } });
      profileWrite = updateClientProfile(fixtureUser, alpha2025, alpha, { idempotencyKey: randomUUID(), status: 'ARCHIVED' });
      for (let attempt = 0; attempt < 200; attempt++) {
        const [waiting] = await tx.$queryRaw<{ pid: number }[]>`SELECT pid FROM pg_locks
          WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
        if (waiting) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Client profile writer did not wait for the restore');
    }, { timeout: 10000 });
    assert.equal((await profileWrite)?.status, 'ARCHIVED');
    const afterRace = await db.clientLifecycleEvent.findMany({ where: { firmId, clientId: alpha },
      orderBy: { revision: 'desc' }, take: 2, select: { revision: true, eventKind: true } });
    assert.deepEqual(afterRace, [{ revision: 7n, eventKind: 'ARCHIVED' }, { revision: 6n, eventKind: 'RESTORED' }]);
    assert.match((await exportClientArchiveSnapshot(staffActor, alpha)).fileName, /rev-7\.json$/);

    // The supplied digest may match an internally incomplete export.
    const snapshot = JSON.parse(exportedClient.bytes.toString('utf8'));
    const [first, second, third] = snapshot.lifecycleEvents;
    const [decision] = snapshot.offboardingRecords;
    const refused = (bytes: Buffer) => {
      assert.throws(() => verifyAndRestoreClientArchiveSnapshot(bytes, {
        firmId, clientId: alpha, expectedSha256: createHash('sha256').update(bytes).digest('hex'),
      }, badDir), /Client archive/);
      assert.deepEqual(readdirSync(badDir), []);
    };
    for (const lifecycleEvents of [[first, third], [third], [first, { ...second, eventKind: 'ARCHIVED' }, third],
      [first, { ...second, revision: '02' }, third], [first, second, { ...third, occurredAt: 'unknown' }]])
      refused(Buffer.from(JSON.stringify({ ...snapshot, lifecycleEvents })));
    for (const offboardingRecords of [[decision, { ...decision, id: randomUUID() }],
      [decision, { ...decision, requestKey: randomUUID() }], [{ ...decision, status: 'APPROVED' }],
      [{ ...decision, decidedAt: 'invalid' }], [{ ...decision, acknowledgedActionItems: ['OPEN_TASKS', 'OPEN_TASKS'] }]])
      refused(Buffer.from(JSON.stringify({ ...snapshot, offboardingRecords })));
    const invalidText = Buffer.from(exportedClient.bytes);
    invalidText[invalidText.indexOf('Needs finance review.')] = 0xff;
    refused(invalidText);

    if (process.env.RUN_CLIENT_ARCHIVE_BROWSER === '1') {
      // The separate progress panel requires exact work access. Keep commercial grants unchanged.
      for (const clientId of [alpha, beta]) {
        const engagementId = await existing(clientId, 'FinancialStatementAudit', '2028-01-01', '2028-12-31');
        await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'FIELDWORK_WRITE',
          firmId, clientId, engagementId, grantedBy: fixtureUser, reason: 'Client progress panel' } });
      }
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'],
          { env: { ...process.env, CLIENT_ARCHIVE_ORIGIN: origin, ARCHIVE_CLIENT: alpha, LIMITED_CLIENT: beta }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Client archive browser verification failed')));
      });
      assert.match((await exportClientArchiveSnapshot(staffActor, alpha)).fileName, /rev-9\.json$/);
    }

    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: beta,
      grantedBy: fixtureUser, reason: 'Restore historical archive' } });
    await betaProfile('ACTIVE');
    await betaProfile('ARCHIVED');
    const legacy = await exportClientArchiveSnapshot(staffActor, beta);
    const legacyDir = mkdtempSync(join(tmpdir(), 'auditsphere-client-legacy-'));
    tempDirs.push(legacyDir);
    assert.equal(verifyAndRestoreClientArchiveSnapshot(legacy.bytes, {
      firmId, clientId: beta, expectedSha256: legacy.sha256,
    }, legacyDir).archiveRevision, '2');
    // This review claims the client was active at revision one, an archive.
    const wrongRevision = { ...request, requestKey: randomUUID(), expectedRevision: '1' };
    await db.clientOffboardingRecord.create({ data: {
      firmId, clientId: alpha, requestKey: wrongRevision.requestKey, decidedByUserId: fixtureUser,
      decidedAt: new Date(), readinessDigest: view.readinessDigest, readinessSnapshot: { ...view, archiveRevision: '1' },
      dispositionNotes: receipt.dispositionNotes, acknowledgedActionItems: [...request.acknowledgedActionItems].sort(),
    } });
    for (const result of [await review(wrongRevision), await recover(wrongRevision)]) {
      assert.equal(result.status, 409);
      assert.equal((await result.json()).code, 'gate.blocked');
    }
    await assert.rejects(exportClientArchiveSnapshot(staffActor, alpha), /does not match the client history/);

    // Commercial review cannot establish external access disposition, even in a retained snapshot.
    const missingAccess = { ...request, requestKey: randomUUID() };
    await db.clientOffboardingRecord.create({ data: {
      firmId, clientId: alpha, requestKey: missingAccess.requestKey, decidedByUserId: fixtureUser,
      // Sort ahead of the invalid revision above to isolate the export failure.
      decidedAt: new Date(receipt.decidedAt), readinessDigest: view.readinessDigest,
      readinessSnapshot: { ...view, sections: view.sections.filter((section: { key: string }) => section.key !== 'ACCESS') },
      dispositionNotes: receipt.dispositionNotes, acknowledgedActionItems: [...request.acknowledgedActionItems].sort(),
    } });
    for (const result of [await review(missingAccess), await recover(missingAccess)]) {
      assert.equal(result.status, 409);
      assert.equal((await result.json()).code, 'gate.blocked');
    }
    await assert.rejects(exportClientArchiveSnapshot(staffActor, alpha), /receipt is inconsistent/);

    // A retained acknowledgement must describe an action in its own review.
    // PostgreSQL enforces the envelope but cannot infer this from the digest.
    const invalidReview = { ...request, requestKey: randomUUID(), acknowledgedActionItems: ['EXTERNAL_ACCESS'] };
    await db.clientOffboardingRecord.create({ data: {
      firmId, clientId: alpha, requestKey: invalidReview.requestKey, decidedByUserId: fixtureUser,
      decidedAt: new Date(), readinessDigest: view.readinessDigest, readinessSnapshot: view,
      dispositionNotes: receipt.dispositionNotes, acknowledgedActionItems: invalidReview.acknowledgedActionItems,
    } });
    const replay = await review(invalidReview);
    const recovery = await recover(invalidReview);
    assert.deepEqual([replay.status, recovery.status], [409, 409]);
    for (const result of [replay, recovery]) assert.equal((await result.json()).code, 'gate.blocked');
    for (const key of ['ACTIVE_GRANTS', 'EXTERNAL_ACCESS', 'UNRECOGNIZED'])
      refused(Buffer.from(JSON.stringify({ ...snapshot, offboardingRecords: [{ ...decision, acknowledgedActionItems: [key] }] })));
    for (const inputGeneration of ['0', '01', '9223372036854775808'])
      refused(Buffer.from(JSON.stringify({ ...snapshot, inputGeneration })));

    // Even an archived client with a terminal ARCHIVED row cannot export a gap.
    await db.clientLifecycleEvent.create({ data: { firmId, clientId: beta, actorId: fixtureUser,
      revision: 5n, eventKind: 'ARCHIVED', occurredAt: new Date() } });
    await assert.rejects(exportClientArchiveSnapshot(staffActor, beta), /inconsistent/);
  } finally {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
