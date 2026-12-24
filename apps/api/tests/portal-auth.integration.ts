import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Phone } from './portal-sign-in.js';
import { png } from './question-file-fixture.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('[AC-06] client portal invitation, first reset, session isolation and payment gate use real PostgreSQL and Fastify', { timeout: process.platform === 'win32' ? 360_000 : 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_portal_auth').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'portal-staff-token' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const {
      db, InternalIdentityController, InternalIdentityGuard, PortalAuthController, PortalBrandingController, authorizeRealtimeJoin, resolvePortalSession,
      assertPortalUploadAllowed, completePortalPasswordReset, issuePortalInvitation, issuePortalPasswordReset, redeemPortalInvitation,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const portalUserId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Portal fixture firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Portal fixture client' } });
    await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Portal fixture engagement' } });
    await db.portalUser.create({ data: { id: portalUserId, email: 'client@example.test' } });
    const membership = await db.portalMembership.create({ data: { portalUserId, firmId, clientId, engagementId } });
    await assert.rejects(issuePortalInvitation(membership.id), /invalid or expired/, 'an unpaid engagement cannot receive an active invitation');
    await assert.rejects(assertPortalUploadAllowed(portalUserId, engagementId), /not available/);
    const clearance = new Date(Date.now() + 60_000);
    const beforeClearance = new Date(clearance.getTime() - 1);
    await db.portalMembership.update({ where: { id: membership.id }, data: { advanceClearedAt: clearance } });
    await assert.rejects(issuePortalInvitation(membership.id, beforeClearance), /invalid or expired/);
    const scheduled = await issuePortalInvitation(membership.id, clearance);
    await assert.rejects(redeemPortalInvitation(scheduled.token, beforeClearance), /invalid or expired/);
    assert.equal(await db.portalCredentialToken.count({ where: { portalMembershipId: membership.id, consumedAt: null } }), 1);
    assert.equal(await db.portalSession.count({ where: { portalUserId } }), 0);
    await db.portalMembership.update({ where: { id: membership.id }, data: { advanceClearedAt: new Date() } });
    const invite = await issuePortalInvitation(membership.id);
    const invitationRow = await db.portalCredentialToken.findUniqueOrThrow({ where: { tokenHash: await (async () => {
      const { createHash } = await import('node:crypto');
      return createHash('sha256').update(invite.token).digest('hex');
    })() } });
    assert.equal(invitationRow.tokenHash, invitationRow.tokenHash.toLowerCase());
    assert.notEqual(invitationRow.tokenHash, invite.token, 'only the token digest is stored');

    class PortalBoundaryModule {}
    Module({ controllers: [PortalAuthController, PortalBrandingController, InternalIdentityController], providers: [InternalIdentityGuard] })(PortalBoundaryModule);
    app = await NestFactory.create(PortalBoundaryModule, new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['api/ui/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    process.env.WEB_ORIGIN = origin;

    const invalidRedeem = await fetch(`${origin}/api/v1/portal/auth/invitations/redeem`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: 'malformed' }) });
    assert.equal(invalidRedeem.status, 400, 'the shared request contract rejects malformed credential payloads at the HTTP boundary');
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let redeem: Response;
    try {
      redeem = await fetch(`${origin}/api/v1/portal/auth/invitations/redeem`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: invite.token, passwordHash: 'untrusted-persistence-field' }) });
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
    assert.equal(redeem.status, 201);
    assert.deepEqual(await redeem.json(), { mustChangePassword: true });
    const cookieHeaders = redeem.headers.getSetCookie();
    const sessionCookie = cookieHeaders.find((value) => value.startsWith('auditsphere_portal_session='));
    const socketSessionCookie = cookieHeaders.find((value) => value.startsWith('auditsphere_portal_socket='));
    const csrfCookie = cookieHeaders.find((value) => value.startsWith('auditsphere_portal_csrf='));
    for (const path of ['/api/ui/portal', '/api/commercial/documents']) {
      const scoped = cookieHeaders.find(value => value.startsWith('auditsphere_portal_session=') && value.includes('Path=' + path + ';'));
      assert.ok(scoped, 'missing session cookie for ' + path);
      assert.ok(scoped.includes('HttpOnly; SameSite=Strict') && scoped.includes('Secure'));
      assert.equal(scoped.split(';')[0], sessionCookie?.split(';')[0]);
    }
    assert.ok(sessionCookie?.includes('HttpOnly'));
    assert.ok(sessionCookie?.includes('Secure'), 'the session cookie is Secure under the production setting');
    assert.ok(socketSessionCookie, 'login issues a dedicated Socket.IO session cookie');
    assert.ok(socketSessionCookie.includes('HttpOnly') && socketSessionCookie.includes('Path=/socket.io') && socketSessionCookie.includes('SameSite=Strict'));
    assert.ok(socketSessionCookie.includes('Secure'), 'the scoped Socket.IO session cookie is Secure in production');
    assert.ok(csrfCookie && !csrfCookie.includes('HttpOnly'));
    assert.ok(csrfCookie.includes('Secure'), 'the CSRF cookie is Secure under the production setting');
    const session = `auditsphere_portal_session=${sessionCookie?.split(';', 1)[0].split('=', 2)[1]}`;
    const csrf = csrfCookie?.split(';', 1)[0].split('=', 2)[1] ?? '';
    const replay = await fetch(`${origin}/api/v1/portal/auth/invitations/redeem`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: invite.token }) });
    assert.equal(replay.status, 401, 'a consumed invitation cannot be replayed');
    const firstIdentity = await fetch(`${origin}/api/v1/portal/auth/me`, { headers: { cookie: session } });
    assert.equal(firstIdentity.status, 200);
    assert.deepEqual(await firstIdentity.json(), { id: portalUserId, email: 'client@example.test', mustChangePassword: true });
    await assert.rejects(assertPortalUploadAllowed(portalUserId, engagementId), /not available/, 'first login blocks uploads until a password is established');
    const wrongOrigin = await fetch(`${origin}/api/v1/portal/auth/first-password`, { method: 'POST', headers: { origin: 'https://attacker.invalid', cookie: `${session}; ${csrfCookie?.split(';', 1)[0]}`, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'LongEnoughPass123', code: '012345' }) });
    assert.equal(wrongOrigin.status, 401);
    const missingCsrf = await fetch(`${origin}/api/v1/portal/auth/first-password`, { method: 'POST', headers: { origin, cookie: session, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'LongEnoughPass123', code: '012345' }) });
    assert.equal(missingCsrf.status, 401);
    const phone = new Phone();
    const started = await fetch(`${origin}/api/v1/portal/auth/second-step`, { method: 'POST', headers: { origin, cookie: `${session}; ${csrfCookie?.split(';', 1)[0]}`, 'x-csrf-token': csrf } });
    assert.equal(started.status, 201);
    phone.scan((await started.json()).key);
    const reset = await fetch(`${origin}/api/v1/portal/auth/first-password`, { method: 'POST', headers: { origin, cookie: `${session}; ${csrfCookie?.split(';', 1)[0]}`, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'LongEnoughPass123', code: await phone.code() }) });
    assert.equal(reset.status, 201);
    const passwordRecord = await db.portalUser.findUniqueOrThrow({ where: { id: portalUserId }, select: { passwordHash: true, mustChangePassword: true } });
    assert.match(passwordRecord.passwordHash ?? '', /^[a-f0-9]{32}:[a-f0-9]{128}$/, 'only salted scrypt output is persisted');
    assert.notEqual(passwordRecord.passwordHash, 'LongEnoughPass123');
    assert.equal(passwordRecord.mustChangePassword, false);
    const newCookies = reset.headers.getSetCookie();
    const newSessionCookie = newCookies.find((value) => value.startsWith('auditsphere_portal_session='));
    assert.ok(newSessionCookie?.includes('HttpOnly'));
    const newSession = `auditsphere_portal_session=${newSessionCookie?.split(';', 1)[0].split('=', 2)[1]}`;
    assert.equal((await fetch(`${origin}/api/v1/portal/auth/me`, { headers: { cookie: session } })).status, 401, 'first-password changes rotate and revoke the old session');
    const brandingUrl = origin + '/api/ui/portal/branding';
    const branding = (suffix = '', cookie = newSession) => fetch(brandingUrl + suffix, { headers: { cookie } });
    assert.equal((await branding('', '')).status, 401);
    assert.equal((await branding('', session)).status, 401);
    const fallback = await branding();
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await fallback.json(), { profileId: null, version: '0', legalName: 'AuditSphere', accentColorHex: '#2B6CB0',
      hasLogo: false, logoSha256Hex: null });
    assert.equal(await db.firmCommercialProfile.count(), 0);

    const author = await db.user.create({ data: { id: randomUUID(), email: 'branding-author@example.test', role: 'PREPARER' } });
    const hash = createHash('sha256').update(png).digest('hex');
    const profile = (profileFirm: string, version: bigint, logo: Uint8Array | null, digest: string | null) =>
      db.firmCommercialProfile.create({ data: {
        id: randomUUID(), firmId: profileFirm, version, legalName: 'Synthetic branding firm', address: 'Private fixture street',
        contactEmail: 'private-fixture@example.test', contactPhone: 'Private fixture phone', accentColorHex: '#145FA3', closingText: '',
        firmHistoryAndRegistrations: '', industryCredentials: '', auditMethodology: '', createdByUserId: author.id, createdAt: new Date(),
        logoPngBytes: logo ? Uint8Array.from(logo) : null, logoSha256Hex: digest,
      } });
    const firstProfile = await profile(firmId, 1n, png, hash);
    const metadata = await branding();
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), { profileId: firstProfile.id, version: '1', legalName: 'Synthetic branding firm',
      accentColorHex: '#145FA3', hasLogo: true, logoSha256Hex: hash });
    const imagePath = (id: string) => `/${id}/logo`;
    const image = await branding(imagePath(firstProfile.id));
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal(image.headers.get('cache-control'), 'no-store');
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(image.headers.get('x-logo-sha256'), hash);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    assert.equal((await branding(imagePath('00000000-0000-0000-0000-000000000000'))).status, 403);

    const foreignFirm = await db.firm.create({ data: { id: randomUUID(), name: 'Separate branding firm' } });
    const foreignProfile = await profile(foreignFirm.id, 1n, png, hash);
    const foreignLogo = await branding(imagePath(foreignProfile.id)), unknownLogo = await branding(imagePath(randomUUID()));
    assert.equal(foreignLogo.status, 409);
    assert.equal(unknownLogo.status, 409);
    assert.deepEqual(await foreignLogo.json(), await unknownLogo.json());
    const foreignClient = await db.client.create({ data: { id: randomUUID(), firmId: foreignFirm.id, name: 'Separate branding client' } });
    const foreignEngagement = await db.engagement.create({ data: { id: randomUUID(), firmId: foreignFirm.id, clientId: foreignClient.id, name: 'Separate period' } });
    const foreignMembership = await db.portalMembership.create({ data: {
      firmId: foreignFirm.id, clientId: foreignClient.id, portalUserId, engagementId: foreignEngagement.id,
    } });

    const termsVersion = 'PORTAL-SECURITY-2026-1';
    const receiptScope = { firmId, clientId, engagementId, portalUserId, membershipId: membership.id };
    const receiptData = { ...receiptScope, termsVersion, identityPath: 'PROVISIONED_MEMBER' as const, observedSignInAt: new Date(Date.now() - 60_000) };
    await assert.rejects(db.portalFirstSignInReceipt.create({ data: { ...receiptData, observedSignInAt: null } }), /observation_check/);
    await assert.rejects(db.portalFirstSignInReceipt.create({ data: { ...receiptData, observedSignInAt: new Date(Date.now() + 60_000) } }), /observation_check/);
    await assert.rejects(db.portalFirstSignInReceipt.create({ data: { ...receiptData, identityPath: 'EXTERNAL_IDENTITY' } }), /observation_check/);
    for (const termsVersion of ['', ' ', '\t\n']) {
      await assert.rejects(db.portalFirstSignInReceipt.create({ data: { ...receiptData, termsVersion } }), /terms_check/);
    }
    await assert.rejects(db.portalFirstSignInReceipt.create({ data: {
      ...receiptData, membershipId: foreignMembership.id,
    } }), /scope_fkey/);
    const unrelated = await db.portalUser.create({ data: { email: 'unrelated-first-signin@example.test' } });
    await assert.rejects(db.portalFirstSignInReceipt.create({ data: { ...receiptData, portalUserId: unrelated.id } }), /user_fkey/);

    const competingWrites = await Promise.all([0, 1].map(() => db.portalFirstSignInReceipt.createMany({
      data: [receiptData], skipDuplicates: true,
    })));
    assert.deepEqual(competingWrites.map(({ count }) => count).sort(), [0, 1]);
    const receipt = await db.portalFirstSignInReceipt.findFirstOrThrow({ where: { firmId, portalUserId } });
    assert.deepEqual({
      firmId: receipt.firmId, clientId: receipt.clientId, engagementId: receipt.engagementId,
      portalUserId: receipt.portalUserId, membershipId: receipt.membershipId, termsVersion: receipt.termsVersion,
      identityPath: receipt.identityPath, observedSignInAt: receipt.observedSignInAt,
    }, receiptData);
    await assert.rejects(db.portalFirstSignInReceipt.update({ where: { id: receipt.id }, data: { termsVersion: 'mutated' } }), /immutable/);
    await assert.rejects(db.portalFirstSignInReceipt.delete({ where: { id: receipt.id } }), /immutable/);
    // A single-table attempt is rejected by the foreign key before a statement
    // trigger runs. Include downstream journal and PBC dependants in the
    // disposable database to exercise each original trigger, not just the FK.
    await assert.rejects(db.$executeRaw`TRUNCATE TABLE "PortalFirstSignInReceipt"`, /foreign key constraint/);
    await assert.rejects(db.$executeRaw`TRUNCATE TABLE "NativePortalTermsConsent"`, /foreign key constraint/);
    const immutable = /Portal first-sign-in receipts are immutable/;
    await assert.rejects(db.$executeRaw`TRUNCATE TABLE "PortalFirstSignInReceipt" CASCADE`, immutable);
    await assert.rejects(db.$executeRaw`TRUNCATE TABLE "NativePortalTermsConsent" CASCADE`, immutable);
    await assert.rejects(db.$executeRaw`TRUNCATE TABLE "NativePortalPasswordRotation" CASCADE`, immutable);
    assert.equal(await db.portalFirstSignInReceipt.count({ where: { firmId, portalUserId } }), 1);
    assert.equal((await branding()).status, 403, 'an ambiguous firm must not fall back to either profile');
    await db.portalMembership.update({ where: { id: foreignMembership.id }, data: { revokedAt: new Date() } });
    const removed = await profile(firmId, 2n, null, null);
    assert.equal((await branding(imagePath(firstProfile.id))).status, 409, 'previous logo is not publicly retained');
    const removedMetadata = await branding();
    assert.equal(removedMetadata.status, 200);
    assert.deepEqual(await removedMetadata.json(), { profileId: removed.id, version: '2', legalName: 'Synthetic branding firm',
      accentColorHex: '#145FA3', hasLogo: false, logoSha256Hex: null });
    const corrupt = await profile(firmId, 3n, png, '0'.repeat(64));
    const badLogo = await branding(imagePath(corrupt.id));
    assert.equal(badLogo.status, 400);
    assert.equal((await badLogo.json()).code, 'gate.blocked');
    assert.equal(await db.firmCommercialProfile.count(), 4);
    const staffRouteWithPortalCookie = await fetch(`${origin}/api/v1/me`, { headers: { cookie: newSession } });
    assert.equal(staffRouteWithPortalCookie.status, 401, 'portal cookies cannot authenticate internal identity routes');
    await assert.doesNotReject(assertPortalUploadAllowed(portalUserId, engagementId), 'uploads unlock only after the paid advance and first reset');

    // A closed engagement cannot be reopened by a lagging membership projection.
    for (const state of ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY']) {
      const closed = await db.engagement.create({ data: { firmId, clientId, state, name: state } });
      const lagging = await db.portalMembership.create({ data: {
        portalUserId, firmId, clientId, engagementId: closed.id, advanceClearedAt: new Date(),
      } });
      await assert.rejects(assertPortalUploadAllowed(portalUserId, closed.id), /not available/);
      await assert.rejects(issuePortalInvitation(lagging.id), /invalid or expired/);
    }

    const resetToken = await issuePortalPasswordReset('CLIENT@example.test');
    assert.ok(resetToken);
    const resetHash = (await import('node:crypto')).createHash('sha256').update(resetToken.token).digest('hex');
    await db.portalCredentialToken.update({ where: { tokenHash: resetHash }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await assert.rejects(completePortalPasswordReset(resetToken.token, 'AnotherLongPassword123'), /invalid or expired/, 'an expired reset token fails');
    const expiredHttp = await fetch(`${origin}/api/v1/portal/auth/password-reset/complete`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: resetToken.token, password: 'AnotherLongPassword123' }) });
    assert.equal(expiredHttp.status, 401, 'expired reset tokens are rejected through the HTTP boundary');
    const validReset = await issuePortalPasswordReset('client@example.test');
    assert.ok(validReset);
    const validResetHttp = await fetch(`${origin}/api/v1/portal/auth/password-reset/complete`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: validReset.token, password: 'AnotherLongPassword123' }) });
    assert.equal(validResetHttp.status, 201);
    assert.deepEqual(await validResetHttp.json(), { passwordReset: true, signedOut: true });
    const replayHttp = await fetch(`${origin}/api/v1/portal/auth/password-reset/complete`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: validReset.token, password: 'ThirdLongPassword123' }) });
    assert.equal(replayHttp.status, 401, 'a consumed reset token cannot be replayed through HTTP');
    await db.portalMembership.update({ where: { id: membership.id }, data: { releasedAt: new Date(), version: { increment: 1 } } });
    await assert.rejects(assertPortalUploadAllowed(portalUserId, engagementId), /not available/, 'release freezes uploads');
    await assert.rejects(issuePortalInvitation(membership.id), /invalid or expired/, 'released engagements cannot issue new portal invitations');
    await db.portalMembership.update({ where: { id: membership.id }, data: { archivedAt: new Date(), version: { increment: 1 } } });
    const staleReset = await issuePortalPasswordReset('client@example.test');
    assert.ok(staleReset);
    await completePortalPasswordReset(staleReset.token, 'FourthLongPassword123');
    const login = await fetch(`${origin}/api/v1/portal/auth/login`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'CLIENT@example.test', password: 'FourthLongPassword123', code: await phone.code() }) });
    assert.equal(login.status, 201, 'email matching is case-normalized');
    const loginSession = login.headers.getSetCookie().find((value) => value.startsWith('auditsphere_portal_session='));
    assert.ok(loginSession && loginSession.includes('HttpOnly'));
    // Signing in establishes an identity. A new, unpaid engagement still has no workspace access.
    const identity = await resolvePortalSession(loginSession.split(';', 1)[0].split('=', 2)[1]);
    const unpaid = await db.engagement.create({ data: { firmId, clientId, name: 'Unactivated client period' } });
    await db.portalMembership.create({ data: { firmId, clientId, portalUserId, engagementId: unpaid.id } });
    await assert.rejects(assertPortalUploadAllowed(identity.identity.id, unpaid.id), /not available/);
    await assert.rejects(authorizeRealtimeJoin({ kind: 'portal', userId: identity.identity.id },
      { engagementId: unpaid.id, resource: { type: 'engagement' } }), /Realtime room access denied/);
    await db.portalMembership.updateMany({ where: { portalUserId, engagementId: unpaid.id },
      data: { advanceClearedAt: new Date(Date.now() + 60_000) } });
    await assert.rejects(assertPortalUploadAllowed(identity.identity.id, unpaid.id), /not available/);
    await assert.rejects(authorizeRealtimeJoin({ kind: 'portal', userId: identity.identity.id },
      { engagementId: unpaid.id, resource: { type: 'engagement' } }), /Realtime room access denied/);
    const loginCsrf = login.headers.getSetCookie().find(value => value.startsWith('auditsphere_portal_csrf='));
    assert.ok(loginCsrf);
    const logout = await fetch(`${origin}/api/v1/portal/auth/logout`, { method: 'POST', headers: {
      origin, cookie: loginSession.split(';')[0] + '; ' + loginCsrf.split(';')[0], 'x-csrf-token': loginCsrf.split(';')[0]!.split('=')[1]!,
    } });
    assert.equal(logout.status, 201);
    assert.equal((await branding('', loginSession.split(';')[0])).status, 401, 'logout must revoke branding reads');
    for (const path of ['/api/v1/portal', '/api/ui/portal', '/api/commercial/documents']) {
      assert.ok(logout.headers.getSetCookie().some(v => v.startsWith('auditsphere_portal_session=;') &&
        v.includes('Path=' + path + ';') && v.includes('Max-Age=0')));
    }
    await assert.rejects(resolvePortalSession(loginSession.split(';')[0]!.split('=')[1]!), /invalid or expired/);
    const unknownAccountLogin = await fetch(`${origin}/api/v1/portal/auth/login`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'unknown@example.test', password: 'FourthLongPassword123', code: '012345' }) });
    const wrongPasswordLogin = await fetch(`${origin}/api/v1/portal/auth/login`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'client@example.test', password: 'WrongPassword123', code: await phone.code(false) }) });
    assert.equal(unknownAccountLogin.status, 401);
    assert.equal(wrongPasswordLogin.status, 401);
    const unknownBody = await unknownAccountLogin.json();
    const wrongPasswordBody = await wrongPasswordLogin.json();
    assert.deepEqual(unknownBody, wrongPasswordBody, 'login errors do not disclose whether the portal account exists');
    assert.equal(JSON.stringify(unknownBody).includes('FourthLongPassword123'), false, 'password values are not echoed in auth failures');
    assert.equal(JSON.stringify(wrongPasswordBody).includes('client@example.test'), false, 'account identifiers are not echoed in auth failures');

    await db.portalMembership.update({ where: { id: membership.id }, data: { releasedAt: null, archivedAt: null, revokedAt: new Date(), version: { increment: 1 } } });
    await assert.rejects(assertPortalUploadAllowed(portalUserId, engagementId), /not available/, 'revoked portal memberships cannot upload');
    await assert.rejects(issuePortalInvitation(membership.id), /invalid or expired/, 'revoked memberships cannot receive replacement invitations');
    await db.portalMembership.update({ where: { id: membership.id }, data: { revokedAt: null, version: { increment: 1 } } });
    await db.portalUser.update({ where: { id: portalUserId }, data: { active: false } });
    await assert.rejects(assertPortalUploadAllowed(portalUserId, engagementId), /not available/, 'inactive portal users cannot upload');
    await assert.rejects(issuePortalInvitation(membership.id), /invalid or expired/, 'inactive portal users cannot receive invitations');
    console.log('Portal auth enforces single-use tokens, first-password rotation, CSRF/origin, payment and release gates, and staff/client session isolation');
  } finally {
    if (app) await app.close();
    await disconnect?.();
    await container.stop();
  }
});
