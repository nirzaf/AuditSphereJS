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

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('firm acceptance scoring rules need an independent Partner before they count', { timeout: process.platform === 'win32' ? 420_000 : 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000).withDatabase('auditsphere_ui_acceptance_scoring').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-acceptance-scoring-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, acceptanceQuestionBanks, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), manager = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Scoring firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: manager, email: 'manager@example.test', displayName: 'Morgan Manager', role: 'REVIEWER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    await db.roleGrant.create({ data: { userId: manager, capability: 'RISK_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });

    app = await NestFactory.create((() => {
      class ScoringModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(ScoringModule);
      return ScoringModule;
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
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.equal(body.code, code);
      if (code !== 'csrf.invalid') assert.equal(typeof body.message, 'string');
      if (message) assert.equal(body.message, message);
    };
    const grant = (capability: string, clientId: string | null = null) =>
      db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, clientId, grantedBy: fixtureUser, reason: 'scoring' } });

    // Rules cover every question of the active CE version; bands are Red, Amber and Green without overlap.
    const codes = acceptanceQuestionBanks.CE.map(q => q.code);
    const document = (overrides: Record<string, unknown> = {}) => ({
      schemaVersion: 1,
      questions: [...codes].reverse().map((code, i) => ({ questionCode: i === 0 ? ` ${code.toLowerCase()} ` : code, yes: 1, no: '0.50', notApplicable: 0, answered: 0 })),
      bands: [{ minimum: 40, maximum: 1000, status: 'green' }, { minimum: 0, maximum: 9.5, status: 'RED' }, { minimum: 10, maximum: 39, status: 'AMBER' }],
      ...overrides,
    });
    const create = (body: Record<string, unknown>, bank = 'CE') => post(`acceptance/scoring/${bank}/revisions`, body);
    const decide = (revisionId: string, body: Record<string, unknown>) => post(`acceptance/scoring/revisions/${revisionId}/decision`, body);
    const workspace = async (bank = 'CE') => {
      const response = await get(`acceptance/scoring/${bank}`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };

    // Reading and drafting need firm-wide risk management; a client grant is not enough.
    await failure(await get('acceptance/scoring/CE'), 403, 'scope.denied', 'Scoring rules unavailable.');
    const client = (await db.client.create({ data: { firmId, name: 'Doha Marine WLL', commercialStatus: 'PROSPECT' } })).id;
    await grant('RISK_MANAGE', client);
    await failure(await get('acceptance/scoring/CE'), 403, 'scope.denied');
    await failure(await create({ requestId: randomUUID(), templateVersion: '1.1', rules: document() }), 403, 'scope.denied');
    await grant('RISK_MANAGE');
    await failure(await get('acceptance/scoring/XX'), 400, 'acceptance.scoring.invalid', 'Select CE or RV.');
    assert.deepEqual(await workspace(' ce '), { revisions: [], active: null });

    // Request shape and document validity.
    const shape = 'Provide a questionnaire bank, active version, scoring rules and request identity.';
    const coverage = 'Rules must cover every question and define non-overlapping Red, Amber and Green score bands.';
    for (const [body, bank, message] of [
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document() }, 'ce', shape],
      [{ requestId: '00000000-0000-0000-0000-000000000000', templateVersion: '1.1', rules: document() }, 'CE', shape],
      [{ requestId: randomUUID(), templateVersion: '', rules: document() }, 'CE', shape],
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document({ bands: [] }) }, 'CE', shape],
      [{ requestId: randomUUID(), templateVersion: '1.1' }, 'CE', shape],
      [{ requestId: randomUUID(), templateVersion: '2.0', rules: document() }, 'CE', coverage],
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document({ questions: document().questions.slice(1) }) }, 'CE', coverage],
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document({ schemaVersion: 2 }) }, 'CE', coverage],
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document({ bands: [{ minimum: 0, maximum: 10, status: 'RED' }, { minimum: 10, maximum: 20, status: 'AMBER' }, { minimum: 21, maximum: 30, status: 'GREEN' }] }) }, 'CE', coverage],
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document({ bands: [{ minimum: 0, maximum: 10, status: 'RED' }, { minimum: 11, maximum: 20, status: 'RED' }, { minimum: 21, maximum: 30, status: 'GREEN' }] }) }, 'CE', coverage],
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document({ bands: [{ minimum: 0, maximum: 10, status: 'RED' }, { minimum: 11, maximum: 20, status: 'AMBER' }, { minimum: 21, maximum: 2_000_000, status: 'GREEN' }] }) }, 'CE', coverage],
      [{ requestId: randomUUID(), templateVersion: '1.1', rules: document() }, 'RV', coverage],
    ] as const) await failure(await create(body as Record<string, unknown>, bank), 400, 'acceptance.scoring.invalid', message);

    // A saved revision is canonical, immutable and repeat-safe for the same author and rules.
    const firstRequest = randomUUID();
    const saved = await create({ requestId: firstRequest, templateVersion: '1.1', rules: document() });
    assert.equal(saved.status, 200, await saved.clone().text());
    const first = (await saved.json()).value;
    const repeat = await create({ requestId: firstRequest, templateVersion: '1.1', rules: document() });
    assert.deepEqual(await repeat.json(), { value: first });
    await failure(await create({ requestId: firstRequest, templateVersion: '1.1', rules: document({ bands: [{ minimum: 0, maximum: 5, status: 'RED' }, { minimum: 6, maximum: 39, status: 'AMBER' }, { minimum: 40, maximum: 1000, status: 'GREEN' }] }) }),
      409, 'idempotency.conflict');
    const row = await db.acceptanceScoringRuleSetRevision.findUniqueOrThrow({ where: { id: first } });
    const stored = JSON.parse(row.rulesJson);
    assert.deepEqual([row.bank, row.templateVersion, row.revision, row.createdByUserId, stored.questions.length, stored.questions[0], stored.bands.map((b: { status: string }) => b.status)],
      ['CE', '1.1', 1, fixtureUser, 62, { questionCode: 'CE-001', yes: 1, no: 0.5, notApplicable: 0, answered: 0 }, ['RED', 'AMBER', 'GREEN']]);
    assert.equal(stored.bands[0].maximum, 9.5);
    assert.match(row.rulesSha256, /^[0-9a-f]{64}$/);
    await assert.rejects(db.acceptanceScoringRuleSetRevision.update({ where: { id: first }, data: { rulesJson: '{}' } }));

    // Partner decisions: independent, on the latest unreviewed revision, and repeat-safe.
    const reason = { decision: 'approve', rationale: '  Agreed at the risk committee.  ' };
    await failure(await decide(first, { requestId: randomUUID(), ...reason }), 403, 'scope.denied');
    await grant('RISK_PARTNER_CLEAR');
    await failure(await decide(first, { requestId: randomUUID(), decision: 'PAUSE', rationale: 'x' }), 400, 'acceptance.scoring.invalid',
      'Provide a valid rule revision, Partner decision, rationale and request identity.');
    await failure(await decide(first, { requestId: randomUUID(), decision: 'APPROVE', rationale: '   ' }), 400, 'acceptance.scoring.invalid');
    assert.equal((await decide('not-a-guid', { requestId: randomUUID(), ...reason })).status, 404);
    await failure(await decide(randomUUID(), { requestId: randomUUID(), ...reason }), 403, 'scope.denied', 'Scoring revision unavailable.');
    await failure(await decide(first, { requestId: randomUUID(), ...reason }), 400, 'gate.blocked', 'A Partner cannot approve scoring rules they authored.');
    const authored = (revision: number, rules: Record<string, unknown> = document()) => db.acceptanceScoringRuleSetRevision.create({
      data: { id: randomUUID(), firmId, bank: 'CE', templateVersion: '1.1', revision, rulesJson: JSON.stringify(rules), rulesSha256: 'c'.repeat(64), requestId: randomUUID(), createdByUserId: manager, createdAt: new Date() },
    });
    const stale = await authored(2);
    const second = await create({ requestId: randomUUID(), templateVersion: '1.1', rules: document() });
    assert.equal((await db.acceptanceScoringRuleSetRevision.findUniqueOrThrow({ where: { id: (await second.json()).value } })).revision, 3);
    await failure(await decide(stale.id, { requestId: randomUUID(), ...reason }), 400, 'gate.blocked',
      'Only the latest unreviewed scoring revision can be approved; create a replacement revision first.');
    await failure(await decide(stale.id, { requestId: randomUUID(), decision: 'RETIRE', rationale: 'x' }), 400, 'gate.blocked',
      'Only the currently approved scoring revision can be retired.');

    // Morgan's latest revision, with a stored digest that matches, is approved by Pat.
    const managerRules = document({ bands: [{ minimum: 0, maximum: 5, status: 'RED' }, { minimum: 6, maximum: 39, status: 'AMBER' }, { minimum: 40, maximum: 1000, status: 'GREEN' }] });
    const managerJson = JSON.stringify({ ...managerRules, questions: [...codes].map(code => ({ questionCode: code, yes: 1, no: 0.5, notApplicable: 0, answered: 0 })),
      bands: managerRules.bands.map(b => ({ ...b, status: String(b.status).toUpperCase() })) });
    const latest = await db.acceptanceScoringRuleSetRevision.create({
      data: { id: randomUUID(), firmId, bank: 'CE', templateVersion: '1.1', revision: 4, rulesJson: managerJson,
        rulesSha256: createHash('sha256').update(managerJson, 'utf8').digest('hex'), requestId: randomUUID(), createdByUserId: manager, createdAt: new Date() },
    });
    const decisionRequest = randomUUID();
    const approved = await decide(latest.id, { requestId: decisionRequest, ...reason });
    assert.equal(approved.status, 200, await approved.clone().text());
    const decisionId = (await approved.json()).value;
    assert.deepEqual(await (await decide(latest.id, { requestId: decisionRequest, ...reason })).json(), { value: decisionId });
    await failure(await decide(latest.id, { requestId: decisionRequest, decision: 'RETIRE', rationale: 'Agreed at the risk committee.' }), 409, 'idempotency.conflict');
    await failure(await decide(latest.id, { requestId: randomUUID(), ...reason }), 400, 'gate.blocked',
      'Only the latest unreviewed scoring revision can be approved; create a replacement revision first.');
    const decisionRow = await db.acceptanceScoringRuleSetDecision.findUniqueOrThrow({ where: { id: decisionId } });
    assert.deepEqual([decisionRow.decision, decisionRow.rationale, decisionRow.decidedByUserId], ['APPROVE', 'Agreed at the risk committee.', fixtureUser]);

    const after = await workspace();
    assert.deepEqual(after.revisions.map((r: { revision: number; status: string; createdBy: string }) => [r.revision, r.status, r.createdBy]),
      [[4, 'APPROVE', 'Morgan Manager'], [3, 'DRAFT', 'Pat Partner'], [2, 'DRAFT', 'Morgan Manager'], [1, 'DRAFT', 'Pat Partner']]);
    assert.deepEqual([after.active.id, after.active.status, after.active.decisionRationale, after.active.decisionRequestId, after.active.decidedBy, typeof after.active.decidedAt],
      [latest.id, 'APPROVE', 'Agreed at the risk committee.', decisionRequest, 'Pat Partner', 'string']);
    assert.deepEqual(await workspace('RV'), { revisions: [], active: null });

    // Approved rules now score this firm's CE evaluations; retiring them stops that.
    await grant('ENGAGEMENT_READ', client);
    const scored = await (await get(`clients/${client}/acceptance`)).json();
    assert.equal(scored.evaluation.ruleSetVersion, 'CE:1.1:r4');
    assert.equal(scored.evaluation.ruleSetRevisionId, latest.id);
    const retired = await decide(latest.id, { requestId: randomUUID(), decision: 'retire', rationale: 'Replaced by the 2027 rules.' });
    assert.equal(retired.status, 200, await retired.clone().text());
    assert.equal((await workspace()).active, null);
    assert.equal((await (await get(`clients/${client}/acceptance`)).json()).evaluation.ruleSetVersion, null);
    await failure(await decide(latest.id, { requestId: randomUUID(), decision: 'RETIRE', rationale: 'Again.' }), 400, 'gate.blocked');

    // Writes need the anti-forgery token, and losing firm-wide authority closes the page.
    await failure(await post('acceptance/scoring/CE/revisions', { requestId: randomUUID(), templateVersion: '1.1', rules: document() }, false), 403, 'csrf.invalid');
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'RISK_MANAGE', clientId: null }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get('acceptance/scoring/CE'), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
