import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('consolidation grants isolate effective membership history and serialize competing submissions', async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_groups').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-pricing-policy-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, PeriodIntakeController,
      createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();
    const firmId = randomUUID(), other = randomUUID(), clientId = randomUUID();
    await db.firm.createMany({ data: [firmId, other].map(id => ({ id, name: 'Group fixture' })) });
    await db.client.create({ data: { id: clientId, firmId, name: 'Restricted client' } });
    class TestModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, PeriodIntakeController], providers: [StaffSessionGuard] })(TestModule);
    app = await NestFactory.create<NestFastifyApplication>(TestModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    await app.listen(0, '127.0.0.1');
    const origin = await app.getUrl();
    async function member(role: string, firm = firmId, restricted = false, id: string = randomUUID()) {
      await db.user.create({ data: { id, email: id + '@example.test', role } });
      const grant = { userId: id, firmId: firm, grantedBy: id, reason: 'Group tests' };
      await db.roleGrant.create({ data: { ...grant, capability: 'ENGAGEMENT_READ' } });
      const permission = await db.roleGrant.create({ data: { ...grant, capability: 'CONSOLIDATION_CREATE',
        clientId: restricted ? clientId : null } });
      const { sessionToken } = await createStaffSession(id);
      const xsrf = staffXsrfToken(sessionToken);
      const request = (path: string, body?: object, valid = true) => fetch(origin + '/api/ui/consolidation' + path, {
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
        headers: { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + xsrf,
          ...(body && { 'content-type': 'application/json', 'x-xsrf-token': valid ? xsrf : 'wrong' }) },
      });
      const ok = async (path: string, body?: object) => {
        const response = await request(path, body);
        assert.equal(response.status, 200, path + ' ' + await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
      };
      return { id, request, ok, permission };
    }
    const maker = await member('REVIEWER'), peer = await member('APPROVER'), foreign = await member('REVIEWER', other);
    const group = { code: ' SYN ', name: ' Synthetic group ' };
    for (const denied of [await member('REVIEWER', firmId, true), await member('PREPARER'), await member('ADMIN')])
      assert.equal((await denied.request('/groups', group)).status, 403);
    assert.equal((await maker.request('/groups', group, false)).status, 403);
    assert.equal((await maker.request('/groups', { ...group, code: ' ' })).status, 400);
    const race = await Promise.all([maker.request('/groups', group), maker.request('/groups', group)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    const groupId: string = (await race.find(r => r.ok)!.json()).value;
    assert.deepEqual(await maker.ok(''), { canCreateGroup: true, groups: [
      { id: groupId, code: 'SYN', name: 'Synthetic group', scopes: [], accessMode: 'OPERATIONAL' },
    ] });
    const path = '/groups/' + groupId + '/members';
    for (const user of [peer, foreign]) {
      assert.deepEqual((await user.ok('')).groups, []);
      assert.equal((await user.request(path)).status, 403);
    }
    await foreign.ok('/groups', group);
    const outside = await db.client.create({ data: { firmId: other, name: 'Other client' } });
    assert.deepEqual((await maker.ok(path)).eligibleClients, [{ id: clientId, legalName: 'Restricted client' }]);
    const grant = await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id,
      grantedByUserId: maker.id, role: 'READ' } });
    const input = { clientId, effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30', controlMethod: ' controlled ',
      ownershipPercent: '75.123456', economicInterestPercent: 90, evidenceReference: ' Signed terms ' };
    assert.equal((await peer.request(path, input)).status, 403);
    assert.equal((await maker.request(path, { ...input, clientId: outside.id })).status, 403);
    for (const patch of [{ effectiveFrom: '2026-02-29' }, { effectiveTo: '2025-12-31' }, { ownershipPercent: '100.000001' },
      { economicInterestPercent: '-1' }, { ownershipPercent: '0.1234567' }, { evidenceReference: ' ' }, { controlMethod: '' }])
      assert.equal((await maker.request(path, { ...input, ...patch })).status, 400);
    const attempts = await Promise.all([maker.request(path, input), maker.request(path, input)]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400]);
    assert.equal((await maker.request(path, { ...input, effectiveFrom: '2026-06-30', effectiveTo: null })).status, 400);
    assert.deepEqual(await maker.ok(path, { ...input, effectiveFrom: '2026-07-01', effectiveTo: null }), { value: true });
    const view = await peer.ok(path + '?page=1&pageSize=1');
    assert.equal(view.groupRevision, 3);
    assert.equal(view.total, 2);
    assert.equal(view.canAddMember, false);
    assert.deepEqual(view.eligibleClients, []);
    assert.deepEqual(view.members, [{ ...input, id: view.members[0].id, clientName: 'Restricted client', status: 'APPROVED',
      controlMethod: 'CONTROLLED', evidenceReference: 'Signed terms', economicInterestPercent: '90', revision: 1 }]);
    const exact = await maker.ok(path + '?clientId=' + clientId + '&effectiveFrom=2026-01-01');
    assert.equal(exact.total, 1);
    assert.equal(exact.groupRevision, 3);
    assert.deepEqual(exact.members, view.members);
    for (const query of ['pageSize=101', 'page=-1', 'page=2147483647', 'clientId=' + clientId, 'effectiveFrom=2026-01-01'])
      assert.equal((await maker.request(path + '?' + query)).status, 400);
    const row = await db.consolidationMember.findUniqueOrThrow({ where: { id: view.members[0].id } });
    await assert.rejects(db.consolidationMember.create({ data: { ...row, id: randomUUID() } }), /member_interval_exclusive|exclusion constraint/i);
    await assert.rejects(db.consolidationMember.create({ data: { ...row, id: randomUUID(), clientId: outside.id } }), /foreign key/i);
    await assert.rejects(db.consolidationMember.delete({ where: { id: row.id } }));
    await db.consolidationRevocation.create({ data: { grantId: grant.id, revokedByUserId: maker.id } });
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, grantedByUserId: maker.id, role: 'MANAGE',
      grantedAt: new Date(0), expiresAt: new Date(1) } });
    assert.equal((await peer.request(path)).status, 403);
    assert.deepEqual((await peer.ok('')).groups, []);
    await db.roleGrant.update({ where: { id: maker.permission.id }, data: { revokedAt: new Date(), revokedBy: peer.id } });
    assert.equal((await maker.ok('')).canCreateGroup, false);
    assert.equal((await maker.ok(path)).canAddMember, true);
    assert.equal(await db.securityEvent.count({ where: { actorId: maker.id, action: 'consolidation.member.added' } }), 2);
    if (process.env['RUN_GROUP_BROWSER'] === '1') {
      await member('APPROVER', firmId, false, fixtureUser);
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
          '--grep', 'Compare consolidation membership', '--output', 'dist/parity-groups'], {
          env: { ...process.env, INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: groupId }, stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Group browser verification failed')));
      });
    }
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
}, 180_000);
