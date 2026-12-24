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

type Relationship = {
  id: string; primaryClientId: string; primaryClientName: string; relatedClientId: string; relatedClientName: string; relationshipKind: string;
  ownershipPercentage: number | null; effectiveFrom: string | null; effectiveTo: string | null; notes: string | null; createdAt: string;
  isActive: boolean; effectiveStatus: string;
};
type Page = { items: Relationship[]; total: number; page: number; pageSize: number };
type Pages = { clientId: string; legalName: string; taxRegistrationNumber: string | null; entityType: string | null; parents: Page; subsidiaries: Page; affiliates: Page };

test('[AC-07] client organization relationships page, create, revoke and hide unauthorized counterparts', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_relationships').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-relationship-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Relationship firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const other = (await db.user.create({ data: { email: 'other@example.test', role: 'APPROVER' } })).id;
    const client = async (name: string, data: Record<string, unknown> = {}, userId = fixtureUser) => {
      const id = (await db.client.create({ data: { firmId, name, ...data } })).id;
      const engagement = (await db.engagement.create({ data: { firmId, clientId: id, name: 'Audit', serviceRoute: 'StatutoryAudit', serviceProfileId: 'standard', periodStart: new Date('2025-01-01T00:00:00Z'), periodEnd: new Date('2025-12-31T00:00:00Z') } })).id;
      await db.membership.create({ data: { userId, firmId, clientId: id, engagementId: engagement, role: 'APPROVER' } });
      return id;
    };
    const alpha = await client('Alpha', { legalName: 'Alpha Holdings WLL', taxId: 'TRN-1', legalForm: 'WLL' });
    const beta = await client('Beta');
    const gamma = await client('Gamma Trading', { commercialName: 'Gamma Brand' });
    const hidden = await client('Hidden', {}, other);
    // Firm-wide commercial authority. A client with a team is reached by that team alone.
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });

    app = await NestFactory.create((() => {
      class RelationshipModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(RelationshipModule);
      return RelationshipModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const ui = (clientId: string, path: string) => `${origin}/api/ui/clients/${clientId}/${path}`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const send = (method: string, url: string, body: unknown, xsrf = true) => fetch(url, {
      method, body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const pages = async (clientId: string, query = 'parentsPage=0&subsidiariesPage=0&affiliatesPage=0&pageSize=50'): Promise<Pages> => {
      const response = await get(`${ui(clientId, 'hierarchy-pages')}?${query}`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json() as Promise<Pages>;
    };
    const failure = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal((await response.json()).code, code);
    };
    const create = async (clientId: string, body: Record<string, unknown>) => {
      const response = await send('POST', ui(clientId, 'relationships'), body);
      assert.equal(response.status, 200, await response.clone().text());
      const value = await response.json();
      assert.deepEqual(Object.keys(value), ['id']);
      return value.id as string;
    };

    // An empty hierarchy, in the wire shape the UI decodes.
    const empty = await pages(alpha);
    assert.deepEqual(empty, {
      clientId: alpha, legalName: 'Alpha Holdings WLL', taxRegistrationNumber: 'TRN-1', entityType: 'WLL',
      parents: { items: [], total: 0, page: 0, pageSize: 50 }, subsidiaries: { items: [], total: 0, page: 0, pageSize: 50 }, affiliates: { items: [], total: 0, page: 0, pageSize: 50 },
    });
    assert.equal((await pages(alpha, '')).parents.pageSize, 50, 'page size defaults to 50');
    await failure(await get(`${ui(alpha, 'hierarchy-pages')}?pageSize=7`), 400, 'request.invalid');
    await failure(await get(`${ui(alpha, 'hierarchy-pages')}?parentsPage=-1`), 400, 'request.invalid');
    await failure(await get(`${ui(alpha, 'hierarchy-pages')}?parentsPage=x`), 400, 'request.invalid');
    await failure(await get(ui(hidden, 'hierarchy-pages')), 403, 'scope.denied');
    assert.equal((await get(`${origin}/api/ui/clients/not-a-guid/hierarchy-pages`)).status, 404);

    // Candidates are the other clients the actor can prepare, by legal name, never the client itself or an unauthorized one.
    const candidates = async (query: string) => {
      const response = await get(`${ui(alpha, 'relationship-candidates')}?${query}`);
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    assert.deepEqual(await candidates(''), { items: [{ id: beta, name: 'Beta' }, { id: gamma, name: 'Gamma Trading' }], total: 2, page: 0, pageSize: 25 });
    assert.deepEqual((await candidates('search=BRAND')).items, [{ id: gamma, name: 'Gamma Trading' }], 'commercial name matches too');
    assert.deepEqual(await candidates('search=hidden'), { items: [], total: 0, page: 0, pageSize: 25 });
    assert.deepEqual(await candidates('page=1&pageSize=10'), { items: [], total: 2, page: 1, pageSize: 10 });
    await failure(await get(`${ui(alpha, 'relationship-candidates')}?pageSize=30`), 400, 'request.invalid');
    await failure(await get(`${ui(alpha, 'relationship-candidates')}?search=${'x'.repeat(101)}`), 400, 'request.invalid');
    await failure(await get(ui(hidden, 'relationship-candidates')), 403, 'scope.denied');

    // Validation, in the source's order and codes.
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'PARENT' }, false), 403, 'csrf.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: '00000000-0000-0000-0000-000000000000', relationshipKind: 'PARENT' }), 400, 'request.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: ' ' }), 400, 'request.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'PARENT', effectiveFrom: '2026-02-30' }), 400, 'request.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: alpha, relationshipKind: 'PARENT' }), 400, 'crm.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'COUSIN' }), 400, 'crm.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'PARENT', ownershipPercentage: 100.5 }), 400, 'crm.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'PARENT', ownershipPercentage: 1.1234567 }), 400, 'crm.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'PARENT', effectiveFrom: '2026-06-01', effectiveTo: '2026-01-01' }), 400, 'crm.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'PARENT', notes: 'n'.repeat(2001) }), 400, 'crm.invalid');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: hidden, relationshipKind: 'AFFILIATE' }), 403, 'scope.denied');

    // Alpha owns a quarter of Beta, from the start of 2026.
    const generationOf = async (id: string) => (await db.client.findUniqueOrThrow({ where: { id }, select: { inputGeneration: true } })).inputGeneration;
    const beforeOwnership = { alpha: await generationOf(alpha), beta: await generationOf(beta), gamma: await generationOf(gamma) };
    const alphaBeta = await create(alpha, { relatedClientId: beta, relationshipKind: 'parent', ownershipPercentage: 25.5, effectiveFrom: '2026-01-01', effectiveTo: null, notes: '  Group holding  ' });
    assert.deepEqual(
      [await generationOf(alpha), await generationOf(beta), await generationOf(gamma)],
      [beforeOwnership.alpha + 1n, beforeOwnership.beta + 1n, beforeOwnership.gamma],
      'recording an ownership relationship advances both clients\' input generation, so current risk evidence is stale',
    );
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: beta, relationshipKind: 'PARENT' }), 400, 'crm.duplicate');
    const fromAlpha = await pages(alpha);
    assert.equal(fromAlpha.subsidiaries.total, 1);
    const [subsidiary] = fromAlpha.subsidiaries.items;
    assert.deepEqual({ ...subsidiary, createdAt: undefined }, {
      id: alphaBeta, primaryClientId: alpha, primaryClientName: 'Alpha Holdings WLL', relatedClientId: beta, relatedClientName: 'Beta', relationshipKind: 'PARENT',
      ownershipPercentage: 25.5, effectiveFrom: '2026-01-01', effectiveTo: null, notes: 'Group holding', createdAt: undefined, isActive: true, effectiveStatus: 'ACTIVE',
    });
    assert.ok(!Number.isNaN(Date.parse(subsidiary.createdAt)));
    const fromBeta = await pages(beta);
    assert.deepEqual(fromBeta.parents.items.map(x => x.id), [alphaBeta], 'the same row is Beta\'s parent');
    assert.equal(fromBeta.subsidiaries.total, 0);

    // Beta owns Gamma; Gamma cannot then own Alpha, nor can Alpha be Gamma's subsidiary.
    await create(beta, { relatedClientId: gamma, relationshipKind: 'PARENT' });
    await failure(await send('POST', ui(gamma, 'relationships'), { relatedClientId: alpha, relationshipKind: 'PARENT' }), 400, 'crm.relationship-cycle');
    await failure(await send('POST', ui(alpha, 'relationships'), { relatedClientId: gamma, relationshipKind: 'SUBSIDIARY' }), 400, 'crm.relationship-cycle');
    // An affiliate link never forms a cycle, and a future one shows as FUTURE.
    const affiliate = await create(gamma, { relatedClientId: alpha, relationshipKind: 'AFFILIATE', effectiveFrom: '2099-01-01' });
    const alphaNow = await pages(alpha);
    assert.deepEqual(alphaNow.affiliates.items.map(x => [x.id, x.effectiveStatus, x.primaryClientName]), [[affiliate, 'FUTURE', 'Gamma Trading']]);

    // A relationship with a client the actor cannot open is not disclosed, not even in the totals.
    await db.clientRelationship.create({ data: { firmId, primaryClientId: hidden, relatedClientId: alpha, relationshipKind: 'PARENT', createdBy: fixtureUser } });
    const guarded = await pages(alpha);
    assert.equal(guarded.parents.total, 0);
    const full = await get(ui(alpha, 'hierarchy'));
    assert.equal(full.status, 200);
    const hierarchy = await full.json();
    assert.deepEqual([hierarchy.parents.length, hierarchy.subsidiaries.length, hierarchy.affiliates.length], [0, 1, 1]);
    assert.equal(hierarchy.legalName, 'Alpha Holdings WLL');

    // Paging keeps the complete total.
    const paged = await pages(alpha, 'subsidiariesPage=1&pageSize=10');
    assert.deepEqual(paged.subsidiaries, { items: [], total: 1, page: 1, pageSize: 10 });

    // Revocation needs a reason, keeps the row as REVOKED history, and repeats safely, from either side.
    await failure(await send('DELETE', ui(beta, `relationships/${alphaBeta}`), { reason: '  ' }), 400, 'request.invalid');
    await failure(await send('DELETE', ui(beta, `relationships/${alphaBeta}`), { reason: 'r'.repeat(2001) }), 400, 'crm.invalid');
    await failure(await send('DELETE', ui(gamma, `relationships/${alphaBeta}`), { reason: 'Sold' }), 403, 'scope.denied');
    await failure(await send('DELETE', ui(alpha, `relationships/${randomUUID()}`), { reason: 'Sold' }), 403, 'scope.denied');
    const beforeRevoke = { alpha: await generationOf(alpha), beta: await generationOf(beta) };
    const revoked = await send('DELETE', ui(beta, `relationships/${alphaBeta}`), { reason: ' Shares sold ' });
    assert.equal(revoked.status, 200, await revoked.clone().text());
    assert.deepEqual(await revoked.json(), { success: true });
    assert.deepEqual([await generationOf(alpha), await generationOf(beta)], [beforeRevoke.alpha + 1n, beforeRevoke.beta + 1n],
      'revoking an ownership relationship advances both clients\' input generation');
    const afterRevoke = { alpha: await generationOf(alpha), beta: await generationOf(beta) };
    assert.deepEqual(await (await send('DELETE', ui(alpha, `relationships/${alphaBeta}`), { reason: 'Again' })).json(), { success: true });
    assert.deepEqual([await generationOf(alpha), await generationOf(beta)], [afterRevoke.alpha, afterRevoke.beta],
      'revoking an already revoked relationship changes no client fact');
    const row = await db.clientRelationship.findUniqueOrThrow({ where: { id: alphaBeta } });
    assert.equal(row.revocationReason, 'Shares sold');
    assert.equal(row.revokedBy, fixtureUser);
    const after = (await pages(alpha)).subsidiaries.items[0];
    assert.deepEqual([after.isActive, after.effectiveStatus], [false, 'REVOKED']);
    // A revoked link no longer blocks a new one of the same kind.
    await create(alpha, { relatedClientId: beta, relationshipKind: 'PARENT' });

    // The database keeps the history: no edit, no delete, no second revocation, no self link, no cross-firm link.
    await assert.rejects(db.clientRelationship.update({ where: { id: affiliate }, data: { notes: 'edited' } }));
    await assert.rejects(db.clientRelationship.delete({ where: { id: affiliate } }));
    await assert.rejects(db.clientRelationship.update({ where: { id: alphaBeta }, data: { revocationReason: 'changed' } }));
    await assert.rejects(db.clientRelationship.create({ data: { firmId, primaryClientId: alpha, relatedClientId: alpha, relationshipKind: 'AFFILIATE', createdBy: fixtureUser } }));
    const otherFirm = randomUUID();
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    const outsider = (await db.client.create({ data: { firmId: otherFirm, name: 'Outsider' } })).id;
    await assert.rejects(db.clientRelationship.create({ data: { firmId, primaryClientId: alpha, relatedClientId: outsider, relationshipKind: 'AFFILIATE', createdBy: fixtureUser } }));

    // The ISO string round-trips without Date.UTC's special 1900-based years.
    const historical = await create(alpha, { relatedClientId: beta, relationshipKind: 'AFFILIATE',
      effectiveFrom: '0001-01-01', effectiveTo: '0099-12-31' });
    const item = (await pages(alpha)).affiliates.items.find(row => row.id === historical);
    assert.deepEqual([item?.effectiveFrom, item?.effectiveTo, item?.effectiveStatus], ['0001-01-01', '0099-12-31', 'EXPIRED']);
    const persisted = await db.clientRelationship.findUniqueOrThrow({ where: { id: historical } });
    assert.equal(persisted.effectiveFrom?.toISOString(), '0001-01-01T00:00:00.000Z');
    assert.equal(persisted.effectiveTo?.toISOString(), '0099-12-31T00:00:00.000Z');

    // Revoking the firm-wide grant closes the hierarchy.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get(ui(alpha, 'hierarchy-pages')), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
