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

type Routing = {
  id: string; clientContactId: string; contactName: string; contactEmail: string; contactPhone: string | null; contactRole: string | null;
  contactTitle: string | null; signatoryAuthority: string | null; purpose: string; effectiveFrom: string | null; effectiveTo: string | null;
  isPrimaryForPurpose: boolean; createdAt: string; isActive: boolean;
};

test('client correspondence routing assigns, revokes and resolves recipients by purpose', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_routing').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-routing-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Routing firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta' } })).id;
    const engagement = (await db.engagement.create({ data: { firmId, clientId: alpha, name: 'Audit', serviceRoute: 'StatutoryAudit', serviceProfileId: 'standard', periodStart: new Date('2025-01-01T00:00:00Z'), periodEnd: new Date('2025-12-31T00:00:00Z') } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: alpha, engagementId: engagement, role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });
    const contact = (data: Record<string, unknown>, clientId = alpha) =>
      db.clientContact.create({ data: { firmId, clientId, createdBy: fixtureUser, ...data } as never }).then(c => c.id);
    const mona = await contact({ name: 'Mona Saleh', email: 'mona@alpha.example', contactRole: 'Finance Director', phone: '+974 4000 0000', title: 'CFO', signatoryAuthority: 'Up to QAR 50,000' });
    const omar = await contact({ name: 'Omar Haddad', email: 'omar@alpha.example', contactRole: 'Owner' });
    const retired = await contact({ name: 'Retired Person', email: 'retired@alpha.example', contactRole: 'Former owner', isActive: false });
    const future = await contact({ name: 'Future Person', email: 'future@alpha.example', contactRole: 'Incoming CFO', validFrom: new Date('2099-01-01T00:00:00Z') });
    const betaContact = await contact({ name: 'Beta contact', email: 'b@beta.example', contactRole: 'Owner' }, beta);

    app = await NestFactory.create((() => {
      class RoutingModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(RoutingModule);
      return RoutingModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const base = (clientId = alpha) => `${origin}/api/ui/clients/${clientId}/routings`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const send = (method: string, url: string, body: unknown, xsrf = true) => fetch(url, {
      method, body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const list = async (): Promise<Routing[]> => {
      const response = await get(base());
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json() as Promise<Routing[]>;
    };
    const resolveFor = async (purpose: string, extra: Record<string, string> = {}) => {
      const response = await get(`${base()}/resolve?${new URLSearchParams({ purpose, asOfDate: '2026-06-01', ...extra })}`);
      assert.equal(response.status, 200);
      return response.json();
    };
    const assign = async (body: Record<string, unknown>) => {
      const response = await send('POST', base(), body);
      assert.equal(response.status, 200, await response.clone().text());
      const value = await response.json();
      assert.deepEqual(Object.keys(value), ['id']);
      return value.id as string;
    };

    assert.deepEqual(await list(), []);
    const denied = await get(base(beta));
    assert.equal(denied.status, 403, 'a client outside the preparation scope is unavailable');
    assert.equal((await denied.json()).code, 'scope.denied');
    assert.deepEqual(await resolveFor('FINANCE'), {
      status: 'NoRecipient', clientContactId: null, fullName: null, email: null, role: null, title: null, purpose: 'FINANCE',
      message: 'No active recipient is designated for FINANCE. Actionable contact assignment required.', wasOverridden: false,
      overriddenByUserId: null, overrideReason: null, routingId: null,
    });

    // Validation as the source endpoint and service.
    for (const [body, code] of [
      [{ clientContactId: '00000000-0000-0000-0000-000000000000', purpose: 'FINANCE' }, 'request.invalid'],
      [{ clientContactId: mona, purpose: '  ' }, 'request.invalid'],
      [{ clientContactId: mona, purpose: 'FINANCE', effectiveFrom: '01/02/2026' }, 'request.invalid'],
      [{ clientContactId: mona, purpose: 'FINANCE', effectiveFrom: '2026-02-30' }, 'request.invalid'],
      [{ clientContactId: mona, purpose: 'MARKETING' }, 'crm.invalid'],
      [{ clientContactId: mona, purpose: 'FINANCE', effectiveFrom: '2026-12-31', effectiveTo: '2026-01-01' }, 'crm.invalid'],
      [{ clientContactId: retired, purpose: 'FINANCE' }, 'gate.blocked'],
    ] as const) {
      const response = await send('POST', base(), body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal((await response.json()).code, code);
    }
    for (const [clientId, contactId] of [[alpha, betaContact], [alpha, randomUUID()], [beta, betaContact]]) {
      const response = await send('POST', base(clientId), { clientContactId: contactId, purpose: 'FINANCE' });
      assert.equal(response.status, 403, 'another client\'s contact or an unscoped client is refused');
    }
    assert.equal((await send('POST', base(), { clientContactId: mona, purpose: 'FINANCE' }, false)).status, 403, 'unsafe methods need the XSRF token');

    // Assign: purpose normalized; a single route resolves; a new primary demotes the old one.
    const first = await assign({ clientContactId: mona, purpose: ' finance ', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31' });
    const [listed] = await list();
    assert.deepEqual({ ...listed, createdAt: 'x' }, {
      id: first, clientContactId: mona, contactName: 'Mona Saleh', contactEmail: 'mona@alpha.example', contactPhone: '+974 4000 0000',
      contactRole: 'Finance Director', contactTitle: 'CFO', signatoryAuthority: 'Up to QAR 50,000', purpose: 'FINANCE',
      effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', isPrimaryForPurpose: true, createdAt: 'x', isActive: true,
    });
    const resolved = await resolveFor('finance');
    assert.equal(resolved.status, 'Resolved');
    assert.equal(resolved.clientContactId, mona);
    assert.equal(resolved.routingId, first);
    assert.equal(resolved.role, 'Finance Director');
    assert.equal((await resolveFor('FINANCE', { asOfDate: '2027-01-01' })).status, 'NoRecipient', 'outside the routing dates');

    const second = await assign({ clientContactId: omar, purpose: 'FINANCE', isPrimaryForPurpose: true });
    const afterSecond = await list();
    assert.deepEqual(afterSecond.map(r => [r.id, r.isPrimaryForPurpose]), [[second, true], [first, false]], 'primary first');
    assert.equal((await resolveFor('FINANCE')).clientContactId, omar, 'the unique primary wins');
    const third = await assign({ clientContactId: mona, purpose: 'COMMERCIAL', isPrimaryForPurpose: false });
    await assign({ clientContactId: omar, purpose: 'COMMERCIAL', isPrimaryForPurpose: false });
    const ambiguous = await resolveFor('COMMERCIAL');
    assert.equal(ambiguous.status, 'Ambiguous');
    assert.equal(ambiguous.message, 'Multiple (at least 2) active contacts configured for COMMERCIAL without a unique primary recipient. Explicit selection required.');
    await assign({ clientContactId: future, purpose: 'COMPLETION' });
    assert.equal((await resolveFor('COMPLETION')).status, 'NoRecipient', 'a contact not yet effective receives nothing');

    // Override: needs a reason, a contact of this client, active and effective on the day.
    assert.equal((await resolveFor('COMPLETION', { overrideContactId: mona })).message, 'A documented reason is mandatory when performing an authorized recipient override.');
    const overridden = await resolveFor('COMPLETION', { overrideContactId: mona, overrideReason: '  Signing partner asked for the CFO  ' });
    assert.equal(overridden.status, 'Overridden');
    assert.equal(overridden.wasOverridden, true);
    assert.equal(overridden.overriddenByUserId, fixtureUser);
    assert.equal(overridden.overrideReason, 'Signing partner asked for the CFO');
    assert.equal((await resolveFor('COMPLETION', { overrideContactId: betaContact, overrideReason: 'x' })).message, 'The override recipient contact does not belong to the authorized client.');
    assert.equal((await resolveFor('COMPLETION', { overrideContactId: retired, overrideReason: 'x' })).message, 'The designated override recipient is inactive or outside its effective dates.');
    assert.equal((await get(`${base()}/resolve?purpose=%20`)).status, 400);
    assert.equal((await get(`${base()}/resolve?purpose=FINANCE&overrideContactId=nope`)).status, 400);
    const deniedResolve = await get(`${base(beta)}/resolve?purpose=FINANCE`);
    assert.equal(deniedResolve.status, 403);
    assert.deepEqual(await deniedResolve.json(), { code: 'scope.denied', message: 'Recipient resolution requires current commercial access to this client.' });

    // Revoke: a reason is required; the row is kept; repeating succeeds; resolution moves on.
    assert.equal((await send('DELETE', `${base()}/${second}`, { reason: ' ' })).status, 400);
    assert.equal((await send('DELETE', `${base()}/${second}`, { reason: 'x' }, false)).status, 403);
    assert.equal((await send('DELETE', `${base()}/${randomUUID()}`, { reason: 'x' })).status, 403);
    const revoked = await send('DELETE', `${base()}/${second}`, { reason: ' Omar left the company ' });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await revoked.json(), { success: true });
    assert.equal((await send('DELETE', `${base()}/${second}`, { reason: 'again' })).status, 200, 'revoking again is accepted unchanged');
    const row = await db.clientContactRouting.findUniqueOrThrow({ where: { id: second } });
    assert.equal(row.revocationReason, 'Omar left the company');
    assert.equal(row.revokedBy, fixtureUser);
    assert.ok(!(await list()).some(r => r.id === second), 'revoked routings leave the current list');
    assert.equal((await resolveFor('FINANCE')).clientContactId, mona, 'the remaining route resolves');

    // History is enforced by the database.
    await assert.rejects(db.clientContactRouting.delete({ where: { id: first } }));
    await assert.rejects(db.clientContactRouting.update({ where: { id: second }, data: { revocationReason: 'changed' } }));
    await assert.rejects(db.clientContactRouting.update({ where: { id: third }, data: { isPrimaryForPurpose: true } }), 'a routing is never promoted in place');
    await assert.rejects(db.clientContactRouting.update({ where: { id: third }, data: { purpose: 'FINANCE' } }));
    await assert.rejects(db.clientContactRouting.create({ data: { firmId, clientId: alpha, clientContactId: betaContact, purpose: 'FINANCE', isPrimaryForPurpose: false, createdBy: fixtureUser } }), 'another client\'s contact');

    // A valid retained civil date must not fall back to today's recipient.
    const historical = await db.clientContactRouting.create({ data: {
      firmId, clientId: alpha, clientContactId: mona, createdBy: fixtureUser, purpose: 'AUDIT_FIELDWORK',
      effectiveFrom: new Date('0001-01-01T00:00:00Z'), effectiveTo: new Date('0099-12-31T00:00:00Z'),
      isPrimaryForPurpose: false,
    } });
    const modern = await assign({ clientContactId: omar, purpose: 'AUDIT_FIELDWORK', effectiveFrom: '2026-01-01' });
    for (const asOfDate of ['0001-01-01', '0099-12-31']) {
      const asOf = await resolveFor('AUDIT_FIELDWORK', { asOfDate });
      assert.deepEqual([asOf.status, asOf.routingId, asOf.clientContactId], ['Resolved', historical.id, mona]);
    }
    assert.equal((await resolveFor('AUDIT_FIELDWORK', { asOfDate: '0100-01-01' })).status, 'NoRecipient');
    assert.equal((await resolveFor('AUDIT_FIELDWORK', { asOfDate: 'not-a-date' })).routingId, modern,
      'the established default for malformed as-of dates still uses today');

    const bounded = await assign({ clientContactId: mona, purpose: 'FINANCE',
      effectiveFrom: '0096-02-29', effectiveTo: '0099-12-31', isPrimaryForPurpose: false });
    const boundedRow = (await list()).find(r => r.id === bounded);
    assert.deepEqual([boundedRow?.effectiveFrom, boundedRow?.effectiveTo], ['0096-02-29', '0099-12-31']);
    for (const effectiveFrom of ['0000-01-01', '0099-02-29']) {
      const response = await send('POST', base(), { clientContactId: mona, purpose: 'FINANCE', effectiveFrom });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'request.invalid');
    }

    // Revoking the client-wide grant closes routing.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await get(base())).status, 403);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
