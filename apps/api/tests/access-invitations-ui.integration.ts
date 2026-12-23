import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('manual identity binding and reviewed access with invitation keep exact identities, copyable links, copies, first access and oversight access evidence', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-invitation-token', AUTH_PROVIDER: 'development', WEB_ORIGIN: 'http://localhost:4200' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, AdministrationController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      createStaffSession, resolveStaffSession, recordOversightAccess } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    // The signed-in Ada is the firm-wide Administrator. Sam is a PREPARER with client access only.
    const firmId = randomUUID(), clientId = randomUUID(), sam = randomUUID(), other = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Invitation firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: sam, email: ' Sam@Example.test ', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: other, email: 'olly@example.test', displayName: 'Olly Other', role: 'ADMIN' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, grantedBy: other, reason: 'firm administrator' } });
    await db.roleGrant.create({ data: { userId: other, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'second administrator' } });
    await db.roleGrant.create({ data: { userId: sam, capability: 'ENGAGEMENT_READ', firmId, clientId, grantedBy: fixtureUser, reason: 'client work' } as never });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class InvitationModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, AdministrationController], providers: [StaffSessionGuard] })(InvitationModule);
      return InvitationModule;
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
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const get = (path: string) => fetch(`${origin}/api/ui/administration/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown, withXsrf = true) => fetch(`${origin}/api/ui/administration/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(withXsrf ? xsrf : {}) },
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

    const request = { userId: sam, role: 'Staff', scopeKind: 'FIRM_WIDE', clientId: null, engagementId: null, groupId: null,
      replacesGrantId: null, effectiveFrom: null, expiresAt: null, reason: 'Joining the firm audit team', confirmScopeExpansion: false };
    const preview = (await ok(await post('access/preview', request))).value;
    assert.deepEqual(preview.review.blockingReasons, []);
    const body = { request: { ...request, confirmScopeExpansion: true }, reviewDigest: preview.digest, reviewed: true };

    // Group scopes, unreviewed bodies and a missing XSRF header are refused before anything is written.
    await failure(await post('access/assign-invitation', { ...body, request: { ...body.request, scopeKind: 'GROUP' } }), 400, 'review.required',
      'Review and confirm the complete non-group invitation assignment.');
    await failure(await post('access/assign-invitation', { ...body, reviewed: false }), 400, 'review.required');
    assert.equal((await post('access/assign-invitation', body, false)).status, 403);
    assert.equal(await db.userAccessInvitation.count(), 0);

    // The recipient can change between review and publication.
    const changeRecipient = (email: string, active = true) => db.user.update({ where: { id: sam }, data: { email, active } });
    await changeRecipient('replacement@example.test');
    await failure(await post('access/assign-invitation', body), 409, 'revision.stale');
    assert.equal(await db.userAccessInvitation.count(), 0);
    assert.equal(await db.roleGrant.count({ where: { userId: sam } }), 1);
    await changeRecipient(' Sam@Example.test ');

    // The grant and its invitation intent are saved together; the address is the identity's, trimmed.
    const assigned = (await ok(await post('access/assign-invitation', body))).value;
    assert.equal(assigned.userId, sam);
    assert.equal(assigned.destinationPath, '/auth/landing');
    assert.equal(assigned.deliveryState, 'NOT_SENT');
    const grant = await db.roleGrant.findUniqueOrThrow({ where: { id: assigned.roleGrantId } });
    assert.deepEqual([grant.userId, grant.firmId, grant.clientId, grant.capability, grant.revokedAt], [sam, firmId, null, 'ENGAGEMENT_READ', null]);
    const stored = await db.userAccessInvitation.findUniqueOrThrow({ where: { id: assigned.invitationId } });
    assert.deepEqual([stored.firmId, stored.userId, stored.roleGrantId, stored.recipientEmail, stored.attemptCount, stored.firstAccessAt],
      [firmId, sam, grant.id, 'Sam@Example.test', 0, null]);

    // Replaying the reviewed request returns the same grant and the same invitation.
    const replay = (await ok(await post('access/assign-invitation', body))).value;
    assert.deepEqual(replay, assigned);
    assert.equal(await db.userAccessInvitation.count(), 1);
    assert.equal(await db.roleGrant.count({ where: { userId: sam, revokedAt: null } }), 2);

    // The copyable link is the landing path on this deployment's browser origin; it carries no token.
    const copyable = await ok(await get(`access/invitations/${assigned.invitationId}`));
    assert.deepEqual(copyable, { id: assigned.invitationId, recipientEmail: 'Sam@Example.test', destinationPath: '/auth/landing',
      deliveryState: 'NOT_SENT', link: 'http://localhost:4200/auth/landing' });
    await failure(await get(`access/invitations/${randomUUID()}`), 403, 'scope.denied');
    await failure(await get('access/invitations/not-a-guid'), 403, 'scope.denied');
    let workspace = await ok(await get('access'));
    let row = workspace.users.find((u: { userId: string }) => u.userId === sam);
    assert.deepEqual([row.invitationId, row.invitationStatus], [assigned.invitationId, 'NOT_SENT']);
    assert.equal(workspace.users.find((u: { userId: string }) => u.userId === other).invitationStatus, 'NONE');

    // A retry must not redirect an invitation or restore copying for a disabled account.
    for (const active of [true, false]) {
      await changeRecipient(active ? 'replacement@example.test' : ' Sam@Example.test ', active);
      await failure(await post('access/assign-invitation', body), 409, 'revision.stale');
      await failure(await get(`access/invitations/${assigned.invitationId}`), 403, 'scope.denied');
      await failure(await post(`access/invitations/${assigned.invitationId}/copied`), 403, 'scope.denied');
      const access = await ok(await get('access'));
      const unavailable = (active ? access.users : access.disabledOrRevoked).find((u: { userId: string }) => u.userId === sam);
      assert.deepEqual([unavailable.invitationId, unavailable.invitationStatus], [null, 'REVIEW_REQUIRED']);
      assert.deepEqual(await db.userAccessInvitation.findUniqueOrThrow({ where: { id: assigned.invitationId } }), stored);
      assert.equal(await db.securityEvent.count({ where: { action: 'ROLE_INVITATION_COPIED' } }), 0);
    }
    await changeRecipient('sam@example.test');
    assert.deepEqual((await ok(await post('access/assign-invitation', body))).value, assigned);
    await changeRecipient(' Sam@Example.test ');

    // Copying is recorded on the invitation and as security evidence; nothing is sent.
    await failure(await post('access/invitations/not-a-guid/copied'), 400, 'invitation.invalid');
    await failure(await post(`access/invitations/${randomUUID()}/copied`), 403, 'scope.denied');
    assert.deepEqual(await ok(await post(`access/invitations/${assigned.invitationId}/copied`)), { value: true });
    assert.deepEqual(await ok(await post(`access/invitations/${assigned.invitationId}/copied`)), { value: true });
    const copied = await db.userAccessInvitation.findUniqueOrThrow({ where: { id: assigned.invitationId } });
    assert.deepEqual([copied.deliveryState, copied.attemptCount], ['COPIED', 2]);
    assert.ok(copied.lastAttemptAt && copied.updatedAt >= copied.createdAt);
    const events = await db.securityEvent.findMany({ where: { action: 'ROLE_INVITATION_COPIED' } });
    assert.equal(events.length, 2);
    assert.deepEqual(events[0]!.detail, { firmId, invitationId: assigned.invitationId, grantId: grant.id, targetUserId: sam });

    // A later invitation with a future grant cannot displace the current invitation.
    const starts = new Date(Date.now() + 3_600_000);
    const scheduled = await db.roleGrant.create({ data: { firmId, userId: sam, clientId, capability: 'FIELDWORK_WRITE',
      grantedAt: starts, grantedBy: fixtureUser } });
    const future = await db.userAccessInvitation.create({ data: { id: randomUUID(), firmId, roleGrantId: scheduled.id,
      userId: sam, recipientEmail: stored.recipientEmail, destinationPath: stored.destinationPath, deliveryState: 'NOT_SENT',
      createdAt: new Date(stored.createdAt.getTime() + 1), updatedAt: new Date(stored.createdAt.getTime() + 1) } });
    await failure(await get(`access/invitations/${future.id}`), 403, 'scope.denied');
    await failure(await post(`access/invitations/${future.id}/copied`), 403, 'scope.denied');
    assert.equal(await db.securityEvent.count({ where: { action: 'ROLE_INVITATION_COPIED' } }), 2);

    // Queue both real updates on the same invitation. PostgreSQL can block the second
    // writer on the first writer's tuple lock, so follow the whole lock chain.
    const raceCopy = async (id: string, token: string, first: 'accept' | 'copy') => {
      const queued = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "UserAccessInvitation" WHERE id = ${id}::uuid FOR UPDATE`;
        const waitFor = async (count: number) => {
          for (let attempt = 0; attempt < 200; attempt++) {
            const [row] = await tx.$queryRaw<{ waiting: number }[]>`
              WITH RECURSIVE waiting(pid) AS (
                SELECT pg_backend_pid()
                UNION
                SELECT l.pid FROM pg_locks l JOIN waiting w ON w.pid = ANY(pg_blocking_pids(l.pid))
                WHERE NOT l.granted
              ) SELECT count(*)::int - 1 AS waiting FROM waiting`;
            if (row?.waiting === count) return;
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          throw new Error(`Expected ${count} invitation writers, ${first} first`);
        };
        const copy = () => post(`access/invitations/${id}/copied`);
        const acceptance = first === 'accept' ? resolveStaffSession(token) : null;
        const copying = first === 'copy' ? copy() : null;
        await waitFor(1);
        const pair = { acceptance: acceptance ?? resolveStaffSession(token), copying: copying ?? copy() };
        await waitFor(2);
        return pair;
      });
      return Promise.all([queued.acceptance, queued.copying]);
    };

    // Sam's first signed-in request accepts the invitation once; later requests leave the stamp alone.
    const { sessionToken } = await createStaffSession(sam);
    const [resolved, lateCopy] = await raceCopy(assigned.invitationId, sessionToken, 'accept');
    await failure(lateCopy, 409, 'revision.stale');
    assert.equal(resolved?.userId, sam);
    const accepted = await db.userAccessInvitation.findUniqueOrThrow({ where: { id: assigned.invitationId } });
    assert.ok(accepted.firstAccessAt);
    assert.equal(accepted.attemptCount, copied.attemptCount);
    assert.deepEqual(accepted.lastAttemptAt, copied.lastAttemptAt);
    await failure(await get(`access/invitations/${assigned.invitationId}`), 403, 'scope.denied');
    await failure(await post(`access/invitations/${assigned.invitationId}/copied`), 403, 'scope.denied');
    assert.equal(await db.securityEvent.count({ where: { action: 'ROLE_INVITATION_COPIED' } }), 2);
    await resolveStaffSession(sessionToken);
    assert.equal((await db.userAccessInvitation.findUniqueOrThrow({ where: { id: assigned.invitationId } })).firstAccessAt?.getTime(), accepted.firstAccessAt.getTime());
    workspace = await ok(await get('access'));
    row = workspace.users.find((u: { userId: string }) => u.userId === sam);
    assert.deepEqual([row.auditSphereStatus, row.invitationId, row.invitationStatus], ['ACTIVE', null, 'SCHEDULED']);
    const scheduledState = () => db.userAccessInvitation.findUniqueOrThrow({ where: { id: future.id } });
    await resolveStaffSession(sessionToken, new Date(starts.getTime() - 1));
    assert.equal((await scheduledState()).firstAccessAt, null);
    assert.equal((await scheduledState()).attemptCount, 0);
    await resolveStaffSession(sessionToken, starts);
    assert.equal((await scheduledState()).firstAccessAt?.getTime(), starts.getTime());
    workspace = await ok(await get('access'));
    row = workspace.users.find((u: { userId: string }) => u.userId === sam);
    assert.deepEqual([row.invitationId, row.invitationStatus], [null, 'ACCEPTED']);

    // Once the grant is revoked the invitation can no longer be copied.
    assert.deepEqual(await ok(await post('access/revoke', { grantId: grant.id, reviewed: true, groupGrant: false, reason: 'Left the audit team' })), { value: true });
    await failure(await get(`access/invitations/${assigned.invitationId}`), 403, 'scope.denied');
    await failure(await post(`access/invitations/${assigned.invitationId}/copied`), 403, 'scope.denied', 'The invitation no longer has an active access grant.');

    const revocations = (await ok(await get('access'))).history.filter((entry: { operation: string }) =>
      entry.operation === 'ROLE_REVOKED');
    assert.ok(revocations.some((entry: { target: string; actor: string; change: string; reason: string }) =>
      entry.target === 'Sam Staff' && entry.actor === 'Ada Admin' &&
      entry.change === 'ENGAGEMENT_READ → None' && entry.reason === 'Left the audit team'));

    // A non-administrator cannot read or copy invitations.
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'REVIEWER' } });
    await failure(await get(`access/invitations/${assigned.invitationId}`), 403, 'scope.denied');
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'ADMIN' } });

    // The table keeps every invitation and refuses changing what it belongs to.
    const retained = /access invitations are retained/;
    await assert.rejects(db.$executeRaw`DELETE FROM "UserAccessInvitation"`, retained);
    await assert.rejects(db.$executeRaw`TRUNCATE TABLE "UserAccessInvitation"`, retained);
    const fixed = /only delivery, recipient and first access details/;
    await assert.rejects(db.userAccessInvitation.update({ where: { id: assigned.invitationId }, data: { roleGrantId: randomUUID() } }));
    await assert.rejects(db.userAccessInvitation.update({ where: { id: assigned.invitationId }, data: { attemptCount: 0 } }), fixed);
    await assert.rejects(db.userAccessInvitation.update({ where: { id: assigned.invitationId }, data: { firstAccessAt: null } }), fixed);
    await assert.rejects(db.userAccessInvitation.create({ data: { id: randomUUID(), firmId, userId: other, roleGrantId: grant.id,
      recipientEmail: 'olly@example.test', destinationPath: '/auth/landing', deliveryState: 'NOT_SENT', createdAt: new Date(), updatedAt: new Date() } }),
      /must belong to its grant/);
    await assert.rejects(db.userAccessInvitation.create({ data: { id: randomUUID(), firmId, userId: sam, roleGrantId: grant.id,
      recipientEmail: 'x@example.test', destinationPath: 'https://elsewhere.example/', deliveryState: 'NOT_SENT', createdAt: new Date(), updatedAt: new Date() } }));

    // Manual binding records one exact staff identity from an approved roster; it grants nothing.
    const tenantId = randomUUID(), objectId = randomUUID();
    const roster = { tenantId, subject: objectId, email: 'nina@example.test', displayName: 'Nina New', userKind: 'Staff', source: 'APPROVED_ROSTER' };
    const nil = '00000000-0000-0000-0000-000000000000';
    for (const invalid of [{ tenantId: nil }, { subject: nil }]) {
      await failure(await post('access/bind-manual', { ...roster, ...invalid }), 400, 'roles.invalid');
    }
    await failure(await post('access/bind-manual', { ...roster, source: 'SPREADSHEET' }), 400, 'roles.invalid',
      'Record whether this exact identity came from an approved roster or a verified sign-in.');
    await failure(await post('access/bind-manual', { ...roster, subject: 'not-an-object-id' }), 400, 'roles.invalid');
    await failure(await post('access/bind-manual', { ...roster, email: 'Nina <nina@example.test>' }), 400, 'roles.invalid', 'The staff email is invalid.');
    await failure(await post('access/bind-manual', { ...roster, userKind: 'Client' }), 400, 'roles.invalid');
    await failure(await post('access/bind-manual', { ...roster, email: 'OLLY@example.TEST' }), 409, 'roles.identity-conflict');
    assert.equal((await post('access/bind-manual', roster, false)).status, 403);
    const bound = (await ok(await post('access/bind-manual', roster))).value;
    const nina = await db.user.findUniqueOrThrow({ where: { id: bound.userId } });
    assert.deepEqual([nina.email, nina.displayName, nina.role, nina.tenantId, nina.entraObjectId, nina.active],
      ['nina@example.test', 'Nina New', 'PREPARER', tenantId, objectId, true]);
    assert.equal(await db.roleGrant.count({ where: { userId: nina.id } }), 0);
    // Binding the same identity again from a verified sign-in refreshes its details and keeps one identity.
    const again = (await ok(await post('access/bind-manual', { ...roster, displayName: 'Nina Newton', source: 'VERIFIED_SIGN_IN' }))).value;
    assert.equal(again.userId, nina.id);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: nina.id } })).displayName, 'Nina Newton');
    const bindings = await db.firmIdentityBinding.findMany({ where: { userId: nina.id }, orderBy: { boundAt: 'asc' } });
    assert.deepEqual(bindings.map(b => [b.firmId, b.source, b.created, b.boundByUserId]),
      [[firmId, 'APPROVED_ROSTER', true, fixtureUser], [firmId, 'VERIFIED_SIGN_IN', false, fixtureUser]]);
    assert.equal(await db.securityEvent.count({ where: { action: 'IDENTITY_BOUND' } }), 2);
    // The unassigned identity is listed for review in both views, and the reviewed assignment can now give it access.
    workspace = await ok(await get('access'));
    row = workspace.users.find((u: { userId: string }) => u.userId === nina.id);
    assert.deepEqual([row.auditSphereStatus, row.access, row.createdBy, row.invitationStatus], ['NO_ACCESS', [], 'Ada Admin', 'NONE']);
    assert.ok(workspace.disabledOrRevoked.some((u: { userId: string }) => u.userId === nina.id));
    assert.ok(workspace.disabledOrRevoked.some((u: { userId: string }) => u.userId === sam));
    assert.equal(await resolveStaffSession((await createStaffSession(nina.id)).sessionToken), null);
    const ninaRequest = { ...request, userId: nina.id, reason: 'Roster staff joining the firm' };
    const ninaPreview = (await ok(await post('access/preview', ninaRequest))).value;
    assert.deepEqual(ninaPreview.review.blockingReasons, []);
    const ninaGrant = (await ok(await post('access/assign', { request: { ...ninaRequest, confirmScopeExpansion: true }, reviewDigest: ninaPreview.digest, reviewed: true }))).value;
    assert.equal((await db.roleGrant.findUniqueOrThrow({ where: { id: ninaGrant.grantId } })).userId, nina.id);
    // In the opposite order the successful copy and subsequent acceptance must both survive.
    const ninaInvite = await db.userAccessInvitation.create({ data: { id: randomUUID(), firmId, roleGrantId: ninaGrant.grantId,
      userId: nina.id, recipientEmail: nina.email, destinationPath: '/auth/landing', deliveryState: 'NOT_SENT',
      createdAt: new Date(), updatedAt: new Date() } });
    const [signedIn, earlyCopy] = await raceCopy(ninaInvite.id, (await createStaffSession(nina.id)).sessionToken, 'copy');
    assert.equal(signedIn?.userId, nina.id);
    assert.deepEqual(await ok(earlyCopy), { value: true });
    const finished = await db.userAccessInvitation.findUniqueOrThrow({ where: { id: ninaInvite.id } });
    assert.ok(finished.firstAccessAt && finished.lastAttemptAt);
    assert.deepEqual([finished.deliveryState, finished.attemptCount], ['COPIED', 1]);
    assert.equal(await db.securityEvent.count({ where: { action: 'ROLE_INVITATION_COPIED',
      detail: { path: ['invitationId'], equals: ninaInvite.id } } }), 1);
    await failure(await post(`access/invitations/${ninaInvite.id}/copied`), 403, 'scope.denied');

    // A second firm must attest the address that invitations will actually use.
    const remote = await db.firm.create({ data: { id: randomUUID(), name: 'Separate firm' } });
    for (const source of ['APPROVED_ROSTER', 'VERIFIED_SIGN_IN']) {
      const shared = await db.user.create({ data: { id: randomUUID(), role: 'PREPARER', tenantId, entraObjectId: randomUUID(),
        email: source.toLowerCase() + '@example.test', displayName: 'Shared staff' } });
      if (source === 'APPROVED_ROSTER') {
        await db.roleGrant.create({ data: { userId: shared.id, firmId: remote.id, capability: 'ENGAGEMENT_READ', grantedBy: other } });
      } else {
        await db.firmIdentityBinding.create({ data: { id: randomUUID(), firmId: remote.id, userId: shared.id, tenantId,
          objectId: shared.entraObjectId!, email: shared.email, displayName: 'Shared staff', source, created: true,
          boundByUserId: other, boundAt: new Date() } });
      }
      const record = { ...roster, subject: shared.entraObjectId, source };
      const eventsBefore = await db.securityEvent.count({ where: { action: 'IDENTITY_BOUND' } });
      await failure(await post('access/bind-manual', { ...record, email: 'different@example.test' }), 409, 'roles.identity-conflict');
      assert.equal(await db.securityEvent.count({ where: { action: 'IDENTITY_BOUND' } }), eventsBefore);
      assert.equal(await db.firmIdentityBinding.count({ where: { firmId, userId: shared.id } }), 0);
      await failure(await post('access/preview', { ...request, userId: shared.id }), 403, 'scope.denied');
      const matched = (await ok(await post('access/bind-manual', { ...record, email: shared.email.toUpperCase() }))).value;
      assert.equal(matched.userId, shared.id);
      assert.deepEqual(await db.user.findUniqueOrThrow({ where: { id: shared.id } }), shared);
      assert.equal(await db.roleGrant.count({ where: { firmId, userId: shared.id } }), 0);
    }
    // Nobody binds their own identity, and a non-administrator cannot bind.
    const ada = await db.user.update({ where: { id: fixtureUser }, data: { tenantId: randomUUID(), entraObjectId: randomUUID() } });
    await failure(await post('access/bind-manual', { ...roster, tenantId: ada.tenantId, subject: ada.entraObjectId, email: 'ada@example.test' }), 400, 'roles.self-admin-change');
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'REVIEWER' } });
    await failure(await post('access/bind-manual', { ...roster, tenantId: randomUUID(), subject: randomUUID(), email: 'zed@example.test' }), 403, 'scope.denied');
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'ADMIN' } });
    await assert.rejects(db.$executeRaw`DELETE FROM "FirmIdentityBinding"`, /append-only/);
    await assert.rejects(db.$executeRaw`UPDATE "FirmIdentityBinding" SET source = 'VERIFIED_SIGN_IN'`, /append-only/);
    await assert.rejects(db.firmIdentityBinding.create({ data: { id: randomUUID(), firmId, userId: nina.id, tenantId: randomUUID(), objectId,
      email: 'nina@example.test', displayName: 'Nina', source: 'APPROVED_ROSTER', created: false, boundByUserId: fixtureUser, boundAt: new Date() } }), /exact Microsoft identity/);

    // Oversight access evidence: one immutable row per request, idempotent on retry, paged newest first for administrators.
    const adaActor = (await resolveStaffSession((await createStaffSession(fixtureUser)).sessionToken))!;
    assert.deepEqual(await ok(await get('oversight-access')), { items: [], hasMore: false, before: null, beforeId: null });
    const invoiceId = randomUUID(), firstRequest = randomUUID();
    const firstEvent = await recordOversightAccess(adaActor, { operation: 'invoice.oversight', resourceKind: 'INVOICE', resourceId: invoiceId }, firstRequest);
    assert.equal(await recordOversightAccess(adaActor, { operation: 'invoice.oversight', resourceKind: 'INVOICE', resourceId: invoiceId }, firstRequest), firstEvent);
    await assert.rejects(recordOversightAccess(adaActor, { operation: 'invoice.oversight', resourceKind: 'INVOICE', resourceId: randomUUID() }, firstRequest),
      (error: { getResponse?: () => { code?: string } }) => error.getResponse?.().code === 'idempotency.conflict');
    await assert.rejects(recordOversightAccess(adaActor, { operation: 'firm.oversight', resourceKind: 'FIRM', resourceId: invoiceId }),
      (error: { getResponse?: () => { code?: string } }) => error.getResponse?.().code === 'oversight.audit-unavailable');
    for (let i = 0; i < 26; i++) await recordOversightAccess(adaActor, { operation: 'firm.oversight', resourceKind: 'FIRM', resourceId: null });
    const page1 = await ok(await get('oversight-access'));
    assert.equal(page1.items.length, 25);
    assert.equal(page1.hasMore, true);
    assert.deepEqual([page1.items[0].sessionEpoch, page1.items[0].outcome, page1.items[0].resourceId], ['1', 'DISCLOSURE_AUTHORIZED', null]);
    assert.equal(page1.beforeId, page1.items[24].id);
    const page2 = await ok(await get(`oversight-access?before=${encodeURIComponent(page1.before)}&beforeId=${page1.beforeId}`));
    assert.deepEqual([page2.items.length, page2.hasMore], [2, false]);
    assert.deepEqual([page2.items[1].id, page2.items[1].resourceKind, page2.items[1].resourceId], [firstEvent, 'INVOICE', invoiceId]);
    await failure(await get(`oversight-access?beforeId=${page1.beforeId}`), 400, 'request.invalid', 'Invalid access-history cursor.');
    await failure(await get(`oversight-access?before=${encodeURIComponent(page1.before)}&beforeId=nope`), 400, 'request.invalid', 'Invalid access-history cursor.');
    await assert.rejects(db.$executeRaw`UPDATE "AdministratorOversightAccessEvent" SET operation = 'changed'`, /immutable/);
    await assert.rejects(db.$executeRaw`DELETE FROM "AdministratorOversightAccessEvent"`, /immutable/);
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'REVIEWER' } });
    await failure(await get('oversight-access'), 403, 'scope.denied');
    await assert.rejects(recordOversightAccess(adaActor, { operation: 'firm.oversight', resourceKind: 'FIRM', resourceId: null }),
      (error: { getResponse?: () => { code?: string } }) => error.getResponse?.().code === 'scope.denied');
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'ADMIN' } });

    // The same operations must work under the provisioned API login, not only as the owner.
    const roleDir = mkdtempSync(resolve(tmpdir(), 'access-roles-'));
    try {
      const api = new URL(uri);
      api.username = 'auditsphere_api';
      api.password = randomBytes(24).toString('hex');
      writeFileSync(resolve(roleDir, '.env'), '', { mode: 0o600 });
      execFileSync(process.execPath, ['--no-env-file', resolve('packages/server/scripts/provision-local-roles.ts')], {
        cwd: roleDir, timeout: 45_000, stdio: 'ignore',
        env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: uri, DATABASE_URL: api.href },
      });
      const { stdout } = await promisify(execFile)(process.execPath,
        ['--no-env-file', resolve('apps/api/tests/access-administration-role.ts'), firmId, fixtureUser],
        { timeout: 45_000, env: { PATH: process.env.PATH, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: api.href } });
      assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)!), { ok: true });
    } finally {
      rmSync(roleDir, { recursive: true, force: true });
    }
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
