import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('client contact creation is reviewed, replaces only the client primary and keeps immutable receipts', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_contacts').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-contacts-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Contact firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha Trading' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta Engagement Only' } })).id;
    const foreign = (await db.client.create({ data: { firmId: otherFirm, name: 'Foreign client' } })).id;
    const existing = async (clientId: string) => {
      const id = (await db.engagement.create({ data: { firmId, clientId, name: 'Audit', serviceRoute: 'StatutoryAudit', serviceProfileId: 'standard', periodStart: new Date('2025-01-01T00:00:00Z'), periodEnd: new Date('2025-12-31T00:00:00Z') } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: id, role: 'APPROVER' } });
      return id;
    };
    await existing(alpha);
    const betaAudit = await existing(beta);
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client read' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: beta, engagementId: betaAudit, grantedBy: fixtureUser, reason: 'one engagement' } });
    // A document-dispatch routing primary that the client-level primary must never touch.
    const dispatch = (await db.clientContact.create({ data: { firmId, clientId: alpha, name: 'Dispatch CFO', email: 'cfo@alpha.example', role: 'CFO_FD', isPrimary: true, createdBy: fixtureUser } })).id;

    app = await NestFactory.create((() => {
      class ContactModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(ContactModule);
      return ContactModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const base = (clientId: string) => `${origin}/api/ui/clients/${clientId}/contact-creation`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const post = (url: string, body: unknown, xsrf = true) => fetch(url, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const denied = { code: 'scope.denied', message: 'This client contact workspace is unavailable.' };
    const readState = async () => {
      const response = await get(base(alpha));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json() as Promise<{ clientId: string; clientName: string; safetyGeneration: string; reviewBasis: string; currentPrimary: { id: string; name: string }[] }>;
    };

    // The client page now advertises contact maintenance under the same preparation authority.
    const page = await (await get(`${origin}/api/ui/clients/${alpha}`)).json();
    assert.equal(page.canManageContacts, true);
    assert.deepEqual(page.contacts.map((c: { name: string; primary: boolean }) => [c.name, c.primary]), [['Dispatch CFO', false]]);

    // State: client generation and the client-level primary set (empty; the dispatch primary does not count).
    const state = await readState();
    assert.deepEqual(Object.keys(state), ['clientId', 'clientName', 'safetyGeneration', 'reviewBasis', 'currentPrimary']);
    assert.deepEqual({ ...state, reviewBasis: 'x' }, { clientId: alpha, clientName: 'Alpha Trading', safetyGeneration: '1', reviewBasis: 'x', currentPrimary: [] });
    assert.match(state.reviewBasis, /^[0-9a-f]{64}$/);
    for (const clientId of [beta, foreign, randomUUID()]) {
      const response = await get(base(clientId));
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), denied);
    }

    // Preview validation follows the source: trimmed text, one '@' with no whitespace, no control characters.
    const fields = { name: '  Mariam Haddad ', email: ' mariam@alpha.example ', role: ' Finance Director ', primary: true };
    const invalidPreview = { code: 'request.invalid', message: 'Enter a valid contact name, email and role before review.' };
    for (const bad of [
      { ...fields, email: 'mariam@@alpha.example' }, { ...fields, email: 'mari am@alpha.example' }, { ...fields, email: '@alpha.example' },
      { ...fields, email: 'mariam@' }, { ...fields, name: '   ' }, { ...fields, role: 'Finance\u0007' }, { ...fields, name: 'x'.repeat(201) },
      { ...fields, primary: 'yes' }, { ...fields, phone: '1' },
    ]) {
      const response = await post(`${base(alpha)}/preview`, { requestId: randomUUID(), reviewBasis: state.reviewBasis, fields: bad });
      assert.equal(response.status, 400, JSON.stringify(bad));
      assert.deepEqual(await response.json(), invalidPreview);
    }
    const noXsrf = await post(`${base(alpha)}/preview`, { requestId: randomUUID(), reviewBasis: state.reviewBasis, fields }, false);
    assert.equal(noXsrf.status, 403);
    const stalePreview = await post(`${base(alpha)}/preview`, { requestId: randomUUID(), reviewBasis: 'a'.repeat(64), fields });
    assert.equal(stalePreview.status, 409);
    assert.deepEqual(await stalePreview.json(), { code: 'generation.stale', message: 'Client context changed. Refresh and review again.' });

    // Preview and execute the first primary contact.
    const firstRequest = randomUUID();
    const previewResponse = await post(`${base(alpha)}/preview`, { requestId: firstRequest, reviewBasis: state.reviewBasis, fields });
    assert.equal(previewResponse.status, 200);
    const preview = (await previewResponse.json()).value;
    assert.deepEqual({ ...preview, requestHash: 'x' }, {
      clientId: alpha, requestId: firstRequest, reviewBasis: state.reviewBasis, requestHash: 'x',
      fields: { name: 'Mariam Haddad', email: 'mariam@alpha.example', role: 'Finance Director', primary: true }, replacedPrimary: [],
    });
    const confirm = { code: 'request.invalid', message: 'Preview and explicitly confirm the exact contact intent.' };
    for (const body of [
      { requestId: firstRequest, reviewBasis: state.reviewBasis, fields, expectedRequestHash: preview.requestHash },
      { requestId: firstRequest, reviewBasis: state.reviewBasis, fields, reviewed: true, expectedRequestHash: 'b'.repeat(64) },
      { requestId: firstRequest, reviewBasis: state.reviewBasis, fields: { ...fields, role: 'Owner' }, reviewed: true, expectedRequestHash: preview.requestHash },
    ]) {
      const response = await post(base(alpha), body);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), confirm);
    }
    const executeBody = { requestId: firstRequest, reviewBasis: state.reviewBasis, fields, reviewed: true, expectedRequestHash: preview.requestHash };
    const executed = await post(base(alpha), executeBody);
    assert.equal(executed.status, 200);
    const receipt = (await executed.json()).value;
    assert.deepEqual(Object.keys(receipt), ['id', 'clientId', 'contactId', 'actorId', 'requestId', 'requestHash', 'reviewBasis', 'resultGeneration', 'createdAt']);
    assert.equal(receipt.clientId, alpha);
    assert.equal(receipt.actorId, fixtureUser);
    assert.equal(receipt.requestHash, preview.requestHash);
    assert.equal(receipt.resultGeneration, '2');
    const first = await db.clientContact.findUniqueOrThrow({ where: { id: receipt.contactId } });
    assert.deepEqual({ name: first.name, email: first.email, role: first.role, contactRole: first.contactRole, clientPrimary: first.clientPrimary, isPrimary: first.isPrimary },
      { name: 'Mariam Haddad', email: 'mariam@alpha.example', role: null, contactRole: 'Finance Director', clientPrimary: true, isPrimary: false });
    assert.equal((await db.client.findUniqueOrThrow({ where: { id: alpha } })).inputGeneration, 2n);

    // A retry of the same request returns the same receipt, even though the basis has moved on.
    const retried = await post(base(alpha), executeBody);
    assert.equal(retried.status, 200);
    assert.deepEqual((await retried.json()).value, receipt);
    assert.equal(await db.clientContact.count({ where: { clientId: alpha } }), 2);

    // The executed basis is stale for a new request, even with a correctly reviewed intent.
    const fresh = await readState();
    const lateRequest = randomUUID();
    const latePreview = (await (await post(`${base(alpha)}/preview`, { requestId: lateRequest, reviewBasis: fresh.reviewBasis, fields })).json()).value;
    const staleExecute = await post(base(alpha), { ...executeBody, requestId: lateRequest, expectedRequestHash: latePreview.requestHash });
    assert.equal(staleExecute.status, 409);
    assert.deepEqual(await staleExecute.json(), { code: 'generation.stale', message: 'Client context changed. Refresh and review again.' });

    // A second primary replaces the first; the dispatch routing primary is untouched.
    const second = await readState();
    assert.equal(second.safetyGeneration, '2');
    assert.deepEqual(second.currentPrimary, [{ id: receipt.contactId, name: 'Mariam Haddad' }]);
    const secondRequest = randomUUID();
    const secondFields = { name: 'Omar Saleh', email: 'omar@alpha.example', role: 'Managing Director', primary: true };
    const secondPreview = (await (await post(`${base(alpha)}/preview`, { requestId: secondRequest, reviewBasis: second.reviewBasis, fields: secondFields })).json()).value;
    assert.deepEqual(secondPreview.replacedPrimary, [{ id: receipt.contactId, name: 'Mariam Haddad' }]);
    const secondReceipt = (await (await post(base(alpha), { requestId: secondRequest, reviewBasis: second.reviewBasis, fields: secondFields, reviewed: true, expectedRequestHash: secondPreview.requestHash })).json()).value;
    assert.equal(secondReceipt.resultGeneration, '3');
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: receipt.contactId } })).clientPrimary, false);
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: secondReceipt.contactId } })).clientPrimary, true);
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: dispatch } })).isPrimary, true);
    const stored = await db.clientContactCreation.findUniqueOrThrow({ where: { id: secondReceipt.id } });
    assert.deepEqual(stored.previousPrimary, [{ id: receipt.contactId, name: 'Mariam Haddad' }]);
    assert.equal(stored.previousGeneration, 2n);

    // A non-primary contact replaces nothing.
    const third = await readState();
    const plain = { name: 'Lina Accounts', email: 'lina@alpha.example', role: 'Accountant', primary: false };
    const thirdRequest = randomUUID();
    const thirdPreview = (await (await post(`${base(alpha)}/preview`, { requestId: thirdRequest, reviewBasis: third.reviewBasis, fields: plain })).json()).value;
    assert.deepEqual(thirdPreview.replacedPrimary, []);
    const thirdReceipt = (await (await post(base(alpha), { requestId: thirdRequest, reviewBasis: third.reviewBasis, fields: plain, reviewed: true, expectedRequestHash: thirdPreview.requestHash })).json()).value;
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: secondReceipt.contactId } })).clientPrimary, true);

    // As in the source, a one-letter name and an address without a dotted domain are accepted for a contact that routes nothing.
    const short = await readState();
    const shortFields = { name: 'Q', email: 'q@intranet', role: 'Clerk', primary: false };
    const shortRequest = randomUUID();
    const shortPreview = (await (await post(`${base(alpha)}/preview`, { requestId: shortRequest, reviewBasis: short.reviewBasis, fields: shortFields })).json()).value;
    const shortCreated = await post(base(alpha), { requestId: shortRequest, reviewBasis: short.reviewBasis, fields: shortFields, reviewed: true, expectedRequestHash: shortPreview.requestHash });
    assert.equal(shortCreated.status, 200);
    // Dispatch routing contacts keep their stricter rules.
    await assert.rejects(db.clientContact.create({ data: { firmId, clientId: alpha, name: 'Q', email: 'q@intranet.example', role: 'AUDIT_LIAISON', createdBy: fixtureUser } }));
    await assert.rejects(db.clientContact.create({ data: { firmId, clientId: alpha, name: 'Quinn', email: 'q@intranet', role: 'AUDIT_LIAISON', createdBy: fixtureUser } }));

    // Reusing a request identity for changed fields is refused.
    const changed = { ...plain, role: 'Senior Accountant' };
    const fourth = await readState();
    const changedPreview = (await (await post(`${base(alpha)}/preview`, { requestId: thirdRequest, reviewBasis: fourth.reviewBasis, fields: changed })).json()).value;
    const conflict = await post(base(alpha), { requestId: thirdRequest, reviewBasis: fourth.reviewBasis, fields: changed, reviewed: true, expectedRequestHash: changedPreview.requestHash });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { code: 'idempotency.conflict', message: 'A changed contact intent cannot reuse this request identity.' });

    // Receipt lookup recovers the outcome; a mismatched hash conflicts; an unknown request is absent.
    const lookup = await get(`${base(alpha)}/receipts/${thirdRequest}?requestHash=${thirdPreview.requestHash}`);
    assert.equal(lookup.status, 200);
    assert.deepEqual(await lookup.json(), { found: true, receipt: thirdReceipt });
    const mismatch = await get(`${base(alpha)}/receipts/${thirdRequest}?requestHash=${'c'.repeat(64)}`);
    assert.equal(mismatch.status, 409);
    assert.deepEqual(await mismatch.json(), { code: 'idempotency.conflict', message: 'This reference belongs to a different exact contact intent.' });
    assert.deepEqual(await (await get(`${base(alpha)}/receipts/${randomUUID()}?requestHash=${'c'.repeat(64)}`)).json(), { found: false, receipt: null });
    const badHash = await get(`${base(alpha)}/receipts/${thirdRequest}?requestHash=nope`);
    assert.equal(badHash.status, 403);
    assert.deepEqual(await badHash.json(), { code: 'scope.denied', message: 'The retained contact request is unavailable.' });

    // Receipts are append-only, and at most one client primary can exist.
    await assert.rejects(db.clientContactCreation.update({ where: { id: receipt.id }, data: { reviewBasis: 'd'.repeat(64) } }));
    await assert.rejects(db.clientContactCreation.delete({ where: { id: receipt.id } }));
    await assert.rejects(db.clientContact.update({ where: { id: receipt.contactId }, data: { clientPrimary: true } }));

    // The client page lists the client primary first.
    const after = await (await get(`${origin}/api/ui/clients/${alpha}`)).json();
    assert.equal(after.safetyGeneration, '5');
    assert.deepEqual(after.contacts.map((c: { name: string; role: string; primary: boolean }) => [c.name, c.role, c.primary]), [
      ['Omar Saleh', 'Managing Director', true], ['Dispatch CFO', 'CFO_FD', false], ['Lina Accounts', 'Accountant', false],
      ['Mariam Haddad', 'Finance Director', false], ['Q', 'Clerk', false],
    ]);

    // Revoking the client-wide grant closes the workspace and the advertisement.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const revoked = await get(base(alpha));
    assert.equal(revoked.status, 403);
    assert.deepEqual(await revoked.json(), denied);
    assert.equal((await (await get(`${origin}/api/ui/clients/${alpha}`)).json()).canManageContacts, false);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
