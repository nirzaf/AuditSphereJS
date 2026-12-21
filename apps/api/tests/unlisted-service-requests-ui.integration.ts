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

type Lead = {
  id: string; name: string; source: string; primaryContactName: string | null; primaryContactEmail: string | null; status: string; createdAt: string;
  lifecycleStage: string | null; ownerUserId: string | null; ownerName: string | null; ownerState: string | null;
};

test('unlisted service requests are recorded from a qualified lead and reviewed once by someone else', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_unlisted').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-unlisted-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Lead firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const colleague = randomUUID(), retired = randomUUID(), outsider = randomUUID();
    await db.user.create({ data: { id: colleague, email: 'colleague@example.test', displayName: 'Casey Colleague', role: 'PREPARER' } });
    await db.user.create({ data: { id: retired, email: 'retired@example.test', role: 'PREPARER', active: false } });
    await db.user.create({ data: { id: outsider, email: 'outsider@example.test', displayName: 'Other Firm Staff', role: 'PREPARER' } });
    for (const [userId, firm] of [[colleague, firmId], [retired, firmId], [outsider, otherFirm]] as const) {
      await db.roleGrant.create({ data: { userId, capability: 'PRACTICE_READ', firmId: firm, grantedBy: fixtureUser, reason: 'staff' } });
    }

    app = await NestFactory.create((() => {
      class UnlistedModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(UnlistedModule);
      return UnlistedModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown, xsrf = true) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const failure = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal((await response.json()).code, code);
    };

    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const lead = async (legalName: string, status: string) => (await db.lead.create({ data: { firmId, legalName, source: 'EMAIL', status, createdBy: fixtureUser } })).id;
    const qualified = await lead('Qualified LLC', 'QUALIFIED'), fresh = await lead('Fresh LLC', 'NEW'), inProposal = await lead('Proposal LLC', 'PROPOSAL_ENTRY');
    const valid = (overrides: Record<string, unknown> = {}) => ({
      requestId: randomUUID(), requestedServiceName: 'Tax due diligence', serviceSummary: 'Buy-side tax review of the target.',
      prospectiveLegalName: 'Target Holdings WLL', prospectiveRegistrationNumber: 'CR-77', prospectiveJurisdiction: 'Qatar',
      entityScope: 'Target Holdings WLL only.', periodStart: '2026-01-01', periodEnd: '2026-12-31', ...overrides,
    });
    const submit = (leadId: string, body: unknown, xsrf = true) => post(`leads/${leadId}/unlisted-service-requests`, body, xsrf);

    await failure(await submit(qualified, valid(), false), 403, 'csrf.invalid');
    for (const bad of [{ requestId: '00000000-0000-0000-0000-000000000000' }, { requestedServiceName: null }, { requestedServiceName: 'x'.repeat(101) },
      { serviceSummary: 's'.repeat(4001) }, { prospectiveLegalName: 'n'.repeat(301) }, { prospectiveRegistrationNumber: 'r'.repeat(65) },
      { prospectiveJurisdiction: 'j'.repeat(101) }, { entityScope: null }, { periodStart: '2026-1-1' }, { periodEnd: null }]) {
      await failure(await submit(qualified, valid(bad)), 400, 'request.invalid');
    }
    for (const bad of [{ requestedServiceName: '  ' }, { requestedServiceName: 'internalaudit' }, { requestedServiceName: 'EL-AUP-ISRS4400-v1' },
      { requestedServiceName: 'Statutory audit engagement — ISA 210' }, { serviceSummary: 'line\u0007bell' }, { periodStart: '2026-02-30' },
      { periodStart: '2027-01-01', periodEnd: '2026-12-31' }, { entityScope: '   ' }]) {
      await failure(await submit(qualified, valid(bad)), 400, 'crm.service-request-invalid');
    }
    await failure(await submit(fresh, valid()), 403, 'scope.denied');
    await failure(await submit(randomUUID(), valid()), 403, 'scope.denied');
    assert.equal((await submit('not-a-guid', valid())).status, 404);

    const invalidPeriod = valid({ periodStart: '0000-01-01', periodEnd: '0000-12-31' });
    await failure(await submit(qualified, invalidPeriod), 400, 'crm.service-request-invalid');
    assert.equal(await db.unlistedServiceRouteRequest.count({ where: { firmId, requestId: invalidPeriod.requestId } }), 0);

    const body = valid({ requestedServiceName: '  Tax due diligence  ', prospectiveJurisdiction: '  ' });
    const first = await submit(qualified, body);
    assert.equal(first.status, 200, await first.clone().text());
    const { id } = await first.json();
    assert.deepEqual(Object.keys(await (await submit(qualified, body)).json()), ['id']);
    assert.equal((await (await submit(qualified, body)).json()).id, id, 'a retry returns the same request');
    await failure(await submit(qualified, { ...body, serviceSummary: 'Something else.' }), 409, 'idempotency.conflict');
    const stored = await db.unlistedServiceRouteRequest.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([stored.requestedServiceName, stored.prospectiveJurisdiction, stored.periodStart.toISOString().slice(0, 10), stored.submittedByUserId],
      ['Tax due diligence', null, '2026-01-01', fixtureUser]);
    assert.equal((await submit(inProposal, valid())).status, 200, 'a lead in proposal entry counts as qualified (D-P7)');

    // The DateOnly minimum is a real calendar date, not an unsupported draft sentinel.
    const minimum = valid({ periodStart: '0001-01-01', periodEnd: '0001-01-01' });
    const recordedMinimum = await submit(qualified, minimum);
    assert.equal(recordedMinimum.status, 200, await recordedMinimum.clone().text());
    const retainedMinimum = await db.unlistedServiceRouteRequest.findUniqueOrThrow({ where: { id: (await recordedMinimum.json()).id } });
    assert.deepEqual([retainedMinimum.periodStart.toISOString().slice(0, 10), retainedMinimum.periodEnd.toISOString().slice(0, 10)],
      ['0001-01-01', '0001-01-01']);

    // Review: never by the requester, once only, and the records cannot change.
    const decide = (requestRow: string, payload: unknown) => post(`unlisted-service-requests/${requestRow}/decision`, payload);
    await failure(await decide(id, { requestId: randomUUID(), decision: 'APPROVE_FOR_PROFILE', rationale: 'Within competence.' }), 409, 'gate.blocked');
    const theirs = randomUUID();
    await db.unlistedServiceRouteRequest.create({ data: {
      id: theirs, firmId, leadId: qualified, requestId: randomUUID(), requestSha256: 'a'.repeat(64), requestedServiceName: 'Valuation', serviceSummary: 'Share valuation.',
      prospectiveLegalName: 'Target Holdings WLL', entityScope: 'Target only.', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), submittedByUserId: colleague,
    } });
    await failure(await decide(theirs, { requestId: '00000000-0000-0000-0000-000000000000', decision: 'REJECT', rationale: 'r' }), 400, 'request.invalid');
    await failure(await decide(theirs, { requestId: randomUUID(), decision: 'r'.repeat(31), rationale: 'r' }), 400, 'request.invalid');
    await failure(await decide(theirs, { requestId: randomUUID(), decision: 'APPROVE', rationale: 'r' }), 400, 'crm.service-review-invalid');
    await failure(await decide(theirs, { requestId: randomUUID(), decision: 'REJECT', rationale: '   ' }), 400, 'crm.service-review-invalid');
    await failure(await decide(randomUUID(), { requestId: randomUUID(), decision: 'REJECT', rationale: 'r' }), 403, 'scope.denied');
    const review = { requestId: randomUUID(), decision: ' approve_for_profile ', rationale: ' Within our competence. ' };
    const decided = await decide(theirs, review);
    assert.equal(decided.status, 200, await decided.clone().text());
    const decisionId = (await decided.json()).id;
    assert.equal((await (await decide(theirs, review)).json()).id, decisionId, 'a retried review returns the same decision');
    await failure(await decide(theirs, { ...review, rationale: 'Changed my mind.' }), 409, 'idempotency.conflict');
    await failure(await decide(theirs, { requestId: randomUUID(), decision: 'REJECT', rationale: 'Second opinion.' }), 409, 'protected-state.denied');
    const final = await db.unlistedServiceRouteDecision.findUniqueOrThrow({ where: { id: decisionId } });
    assert.deepEqual([final.decision, final.rationale, final.decidedByUserId], ['APPROVE_FOR_PROFILE', 'Within our competence.', fixtureUser]);
    await assert.rejects(db.unlistedServiceRouteRequest.update({ where: { id: theirs }, data: { serviceSummary: 'edited' } }));
    await assert.rejects(db.unlistedServiceRouteDecision.delete({ where: { id: decisionId } }));
    await assert.rejects(db.unlistedServiceRouteDecision.create({ data: { id: randomUUID(), firmId, serviceRouteRequestId: theirs, requestId: randomUUID(), requestSha256: 'b'.repeat(64), decision: 'REJECT', rationale: 'again', decidedByUserId: fixtureUser } }), 'one final disposition per request');

    // Without firm-wide commercial authority neither command runs.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await submit(qualified, valid()), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
