import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { questionUpload, prerequisiteEvidence } from './question-evidence-fixture.js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('client acceptance answers, specialist reviews and continuance follow the source rules', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_client_acceptance').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-client-acceptance-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, acceptanceQuestionBanks, isCurrentUnconditionalAcceptance, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Acceptance firm' } });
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
      class AcceptanceModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(AcceptanceModule);
      return AcceptanceModule;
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
    const post = (path: string, body?: unknown, xsrf = true) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const failure = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal((await response.json()).code, code);
    };

    const grant = (capability: string, clientId: string | null) =>
      db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, clientId, grantedBy: fixtureUser, reason: 'acceptance' } });
    const client = (await db.client.create({ data: { firmId, name: 'Gulf Trading WLL', commercialStatus: 'PROSPECT' } })).id;
    const foreign = (await db.client.create({ data: { firmId: otherFirm, name: 'Other Client' } })).id;
    const sheet = async () => {
      const response = await get(`clients/${client}/acceptance`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const answer = (code: string, body: Record<string, unknown>, xsrf = true) => post(`clients/${client}/acceptance/answers/${code}`, body, xsrf);
    const question = (view: { questions: { code: string }[] }, code: string) => view.questions.find(q => q.code === code) as Record<string, unknown>;

    // Reading needs a grant naming this client or the firm, and no single engagement.
    await failure(await get(`clients/${client}/acceptance`), 403, 'scope.denied');
    await grant('ENGAGEMENT_READ', client);
    await failure(await get(`clients/${foreign}/acceptance`), 403, 'scope.denied');
    assert.equal((await get('clients/not-a-guid/acceptance')).status, 404);
    const first = await sheet();
    assert.deepEqual([first.clientId, first.generation, first.path, first.currentDecision, first.priorDecision, first.ready],
      [client, '1', 'NEW_CLIENT', null, null, false]);
    assert.deepEqual([first.canEdit, first.canReview, first.canDecide, first.canStartContinuance, first.canManageScoring, first.canApproveScoring],
      [false, false, false, false, false, false]);
    assert.equal(first.questions.length, 62);
    assert.deepEqual(question(first, 'CE-001'), {
      code: 'CE-001', section: 'A.1', prompt: "Has the client's legal existence been verified?", category: 'Identity', answerType: 'BOOLEAN',
      questionRequirement: 'REQUIRED', attachmentRequirement: 'REQUIRED', answerRiskTreatment: 'MANDATORY_FAVORABLE_RED',
      evidenceRevision: '0', attachment: null, templateVersion: '1.1', requiresEvidence: true, escalatesOnChange: false, adverse: false, answer: null, evidence: null, revision: '0',
      priorAnswer: null, priorEvidence: null, answeredBy: null, answerState: 'UNANSWERED', applicabilityReason: null,
    });
    assert.deepEqual(first.blockers[0], { kind: 'evidence-missing', message: 'CE-001 needs its required supporting document before progression.', questionCode: 'CE-001' });
    assert.deepEqual([first.evaluation.status, first.evaluation.score, first.evaluation.ruleSetVersion], ['AMBER', null, null]);
    assert.equal(first.evaluation.reasons[0], 'No approved scoring rule set covers this questionnaire version; no score was calculated and Partner review is required.');

    // Answers: the source request shape, generation and revision bases, and answer states.
    await failure(await answer('CE-031', { answer: 'yes', evidence: 'PEP-SCREEN-1', generation: '1', revision: '0' }), 403, 'scope.denied');
    await grant('FIELDWORK_WRITE', client);
    assert.equal((await sheet()).canEdit, true);
    await failure(await answer('CE-031', { answer: 'yes', generation: '1', revision: '0' }, false), 403, 'csrf.invalid');
    for (const bad of [{ generation: '0', revision: '0' }, { generation: '-1', revision: '0' }, { generation: '1', revision: ' 0' }, { generation: 1, revision: '0' }, { generation: '1', revision: '0', answer: 5 }]) {
      await failure(await answer('CE-031', bad), 400, 'request.invalid');
    }
    await failure(await answer('CE-031', { answer: 'yes', generation: '2', revision: '0' }), 400, 'generation.stale');
    await failure(await answer('CE-031', { answer: 'maybe', generation: '1', revision: '0' }), 400, 'acceptance.invalid');
    await failure(await answer('CE-031', { answerState: 'NOT_APPLICABLE', generation: '1', revision: '0' }), 400, 'acceptance.invalid');
    await failure(await answer('CE-031', { answer: 'yes', evidence: 'e'.repeat(501), generation: '1', revision: '0' }), 400, 'acceptance.invalid');
    await failure(await answer('RV-001', { answer: 'yes', generation: '1', revision: '0' }), 403, 'scope.denied');
    const saved = await answer('ce-031', { answer: ' y ', evidence: ' PEP-SCREEN-1 ', generation: '1', revision: '0' });
    assert.equal(saved.status, 204, await saved.clone().text());
    assert.equal((await answer('CE-031', { answer: 'YES', evidence: 'PEP-SCREEN-1', generation: '1', revision: '1' })).status, 204);
    await failure(await answer('CE-031', { answer: 'No', evidence: 'PEP-SCREEN-1', generation: '1', revision: '0' }), 400, 'revision.stale');
    assert.equal(await db.clientAcceptanceResponse.count({ where: { clientId: client } }), 1);
    const answered = await sheet();
    assert.deepEqual([question(answered, 'CE-031').answer, question(answered, 'CE-031').revision, question(answered, 'CE-031').adverse, question(answered, 'CE-031').answeredBy],
      ['Yes', '1', true, 'Pat Partner']);
    assert.ok(answered.blockers.some((b: { kind: string; questionCode: string }) => b.kind === 'adverse-uncleared' && b.questionCode === 'CE-031'));
    assert.deepEqual(answered.evaluation.risks, ['CE-031: Are any owners/controllers/directors PEPs or close associates?']);
    assert.equal((await answer('CE-002', { answerState: 'not_applicable', applicabilityReason: 'Registered office is the parent company.', generation: '1', revision: '0' })).status, 204);
    const skipped = question(await sheet(), 'CE-002');
    assert.deepEqual([skipped.answer, skipped.answerState, skipped.applicabilityReason], [null, 'NOT_APPLICABLE', 'Registered office is the parent company.']);
    await assert.rejects(db.clientAcceptanceResponse.deleteMany({ where: { clientId: client } }));

    // Specialist reviews: requested by preparers, decided by managers, final once cleared.
    const review = (body: Record<string, unknown>) => post(`clients/${client}/acceptance/reviews`, body);
    await failure(await review({ area: 'A', specialist: 'Sam Specialist', generation: '1' }), 400, 'acceptance.invalid');
    await failure(await review({ area: 'AML', specialist: 'Sam Specialist', generation: 'x' }), 400, 'request.invalid');
    assert.equal((await review({ area: 'AML', specialist: 'Sam Specialist', generation: '1' })).status, 204);
    assert.equal((await review({ area: 'AML', specialist: 'Someone Else', generation: '1' })).status, 204);
    const pending = await sheet();
    assert.equal(pending.clearances.length, 1);
    const [aml] = pending.clearances;
    assert.deepEqual([aml.area, aml.specialist, aml.status, aml.evidence, aml.clearedAt], ['AML', 'Sam Specialist', 'PENDING', null, null]);
    assert.ok(pending.blockers.some((b: { kind: string; message: string }) => b.kind === 'clearance-open' && b.message === 'The AML specialist review is PENDING.'));
    const result = (body: Record<string, unknown>, id = aml.id) => post(`clients/${client}/acceptance/reviews/${id}`, body);
    await failure(await result({ status: 'CLEARED', evidence: 'MEMO-7', expectedStatus: 'PENDING', generation: '1' }), 403, 'scope.denied');
    await grant('RISK_MANAGE', client);
    assert.equal((await sheet()).canReview, true);
    await failure(await result({ status: 'CLEARED', expectedStatus: 'PENDING', generation: '1' }), 400, 'acceptance.invalid');
    await failure(await result({ status: 'CONDITIONS', expectedStatus: 'PENDING', generation: '1' }), 400, 'acceptance.invalid');
    await failure(await result({ status: 'DONE', evidence: 'MEMO-7', expectedStatus: 'PENDING', generation: '1' }), 400, 'acceptance.invalid');
    await failure(await result({ status: 'CLEARED', evidence: 'MEMO-7', expectedStatus: 'HOLD', generation: '1' }), 400, 'revision.stale');
    await failure(await result({ status: 'CLEARED', evidence: 'MEMO-7', expectedStatus: 'PENDING', generation: '1' }, randomUUID()), 403, 'scope.denied');
    assert.equal((await result({ status: 'cleared', evidence: 'MEMO-7', expectedStatus: 'PENDING', generation: '1' })).status, 204);
    await failure(await result({ status: 'HOLD', expectedStatus: 'CLEARED', generation: '1' }), 400, 'protected-state.denied');
    await assert.rejects(db.clientAcceptanceClearance.update({ where: { id: aml.id }, data: { status: 'HOLD' } }));
    const cleared = await sheet();
    assert.deepEqual([cleared.clearances[0].status, cleared.clearances[0].evidence], ['CLEARED', 'MEMO-7']);
    assert.ok(!cleared.blockers.some((b: { kind: string }) => b.kind === 'adverse-uncleared' || b.kind === 'clearance-open'));

    // Continuance needs retained accepted evidence; it opens the next generation on the RV bank.
    const continuance = (generation: string) => post(`clients/${client}/acceptance/continuance`, { generation });
    await failure(await continuance('1'), 400, 'gate.blocked');

    // The Partner's decision: authority, request shape, the readiness gate, idempotency and what acceptance sets up.
    const decide = (body: Record<string, unknown>) => post(`clients/${client}/acceptance/decision`, body);
    const acceptBody = { serviceRoute: 'FinancialStatementAudit', decision: 'Accepted', rationale: 'Accepted after AML clearance.', generation: '1' };
    await failure(await decide(acceptBody), 403, 'scope.denied');
    await grant('RISK_PARTNER_CLEAR', client);
    const refused = await decide(acceptBody);
    assert.equal(refused.status, 400);
    const blocked = await refused.json();
    assert.equal(blocked.code, 'gate.blocked');
    assert.match(blocked.message, /^Acceptance is blocked by \d+ outstanding item\(s\) on the new-client checklist\. CE-001 needs its required supporting document before progression\. .* \(\+\d+ more\)$/);
    await failure(await decide({ ...acceptBody, generation: 'one' }), 400, 'request.invalid');
    await failure(await decide({ ...acceptBody, rationale: 5 }), 400, 'request.invalid');
    await failure(await decide({ ...acceptBody, decision: 'Maybe' }), 400, 'acceptance.invalid');
    await failure(await decide({ ...acceptBody, rationale: '  ' }), 400, 'acceptance.invalid');
    await failure(await decide({ ...acceptBody, conditions: 'Quarterly KYC refresh.' }), 400, 'acceptance.invalid');
    await failure(await decide({ ...acceptBody, decision: 'ACCEPTED_WITH_CONDITIONS' }), 400, 'acceptance.invalid');
    await failure(await decide({ ...acceptBody, generation: '2' }), 400, 'revision.stale');
    const upload = questionUpload(origin, client, cookie, jar.get('XSRF-TOKEN')!);
    const defer = (reason: string, requestId: string, evidenceRevision = '0') =>
      post(`clients/${client}/acceptance/answers/CE-001/evidence/skip`, { reason, requestId, generation: '1', evidenceRevision });
    const key = randomUUID();
    assert.equal((await defer('Awaiting KYC', key)).status, 204);
    assert.equal((await defer('Awaiting KYC', key)).status, 204);
    await failure(await defer('Other reason', key), 409, 'idempotency.conflict');
    await failure(await defer('Awaiting KYC', randomUUID()), 409, 'revision.stale');
    assert.match((await sheet()).blockers[0].message, /deferred/);
    await failure(await upload('CE-001', '1', randomUUID(), Buffer.from('%PDF-fake')), 400, 'acceptance.evidence.invalid');
    const uploadId = randomUUID();
    const attached = await upload('CE-001', '1', uploadId);
    assert.equal(attached.status, 200, await attached.clone().text());
    const { id } = await attached.json();
    assert.deepEqual(await (await upload('CE-001', '1', uploadId)).json(), { id });
    await failure(await defer('Too late', randomUUID(), '2'), 400, 'protected-state.denied');
    const downloaded = await get(`clients/${client}/acceptance/evidence/${id}`);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get('content-type'), 'application/pdf');
    const retained = await db.acceptanceQuestionEvidence.findUniqueOrThrow({ where: { id } });
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), Buffer.from(retained.content!));
    await failure(await get(`clients/${foreign}/acceptance/evidence/${id}`), 403, 'scope.denied');
    await assert.rejects(db.acceptanceQuestionEvidence.delete({ where: { id } }));
    for (const q of acceptanceQuestionBanks.CE.filter(x => x.requiresEvidence && x.code !== 'CE-031')) {
      const reply = q.answerType === 'TEXT' ? 'Documented' : q.adverseAnswer === 'YES' ? 'No' : 'Yes';
      const revision = String(question(await sheet(), q.code).revision);
      const saved = await answer(q.code, { answer: reply, evidence: `EV-${q.code}`, generation: '1', revision });
      assert.equal(saved.status, 204, `${q.code}: ${await saved.text()}`);
    }
    await failure(await decide(acceptBody), 400, 'gate.blocked');
    await db.acceptanceQuestionEvidence.createMany({
      data: acceptanceQuestionBanks.CE.filter(q => q.requiresEvidence && q.code !== 'CE-001')
        .map(q => prerequisiteEvidence(firmId, client, fixtureUser, q.code)),
    });
    const ready = await sheet();
    assert.deepEqual([ready.ready, ready.canDecide, ready.evaluation.status], [true, true, 'AMBER']);
    assert.equal((await decide(acceptBody)).status, 204);
    assert.equal((await decide({ ...acceptBody, decision: 'accepted', rationale: ' Accepted after AML clearance. ' })).status, 204);
    await failure(await decide({ ...acceptBody, rationale: 'Another view.' }), 400, 'protected-state.denied');
    const recorded = await db.clientAcceptanceDecision.findMany({ where: { clientId: client } });
    assert.equal(recorded.length, 1);
    const [made] = recorded;
    const accepted = made!.id;
    assert.deepEqual([made!.decision, made!.path, made!.generation, made!.conditions, made!.priorDecisionId, made!.decidedByUserId, made!.evaluationTemplateVersion, made!.opportunityId],
      ['Accepted', 'NEW_CLIENT', 1n, null, null, fixtureUser, 'CE:1.1|NEW_CLIENT', null]);
    assert.match(made!.evaluationSnapshotDigest, /^[0-9a-f]{64}$/);
    assert.equal((await db.client.findUnique({ where: { id: client } }))?.commercialStatus, 'ACCEPTED');
    const workspaces = await db.clientWorkspace.findMany({ where: { clientId: client } });
    assert.deepEqual(workspaces.map(w => [w.purpose, w.state, w.logicalKey, w.acceptanceDecisionId]),
      [['PRIMARY', 'WAITING_FOR_INTEGRATION', `client-workspace/${firmId}/${client}`, accepted]]);
    assert.equal(await isCurrentUnconditionalAcceptance(db, firmId, randomUUID()), false);
    const decided = await sheet();
    assert.deepEqual([decided.currentDecision, decided.canEdit, decided.canReview, decided.canDecide, decided.canStartContinuance], ['Accepted', false, false, false, true]);
    await failure(await upload('CE-001', '2'), 400, 'protected-state.denied');
    await failure(await answer('CE-001', { answer: 'Yes', evidence: 'REG-1', generation: '1', revision: '0' }), 400, 'protected-state.denied');
    await failure(await review({ area: 'Independence', specialist: 'Sam Specialist', generation: '1' }), 400, 'protected-state.denied');
    await failure(await continuance('2'), 400, 'generation.stale');
    assert.equal((await continuance('1')).status, 204);
    const renewal = await sheet();
    assert.deepEqual([renewal.generation, renewal.path, renewal.priorDecision, renewal.currentDecision, renewal.canEdit, renewal.canStartContinuance, renewal.questions.length],
      ['2', 'CONTINUANCE', 'Accepted', null, true, false, 32]);
    const opened = await db.clientAcceptanceDecision.findFirst({ where: { clientId: client, decision: 'Pending' } });
    assert.deepEqual([opened?.generation, opened?.path, opened?.priorDecisionId, opened?.serviceRoute], [2n, 'CONTINUANCE', accepted, 'FinancialStatementAudit']);
    await failure(await continuance('2'), 400, 'protected-state.denied');
    assert.equal((await answer('RV-020', { answer: 'Yes', evidence: 'FRAUD-NOTE', generation: '2', revision: '0' })).status, 204);
    const change = await sheet();
    assert.ok(change.blockers.some((b: { message: string }) => b.message === 'RV-020 reports a change that needs a cleared Continuance review with evidence.'));
    await failure(await upload('CE-001', '2'), 409, 'generation.stale');
    await failure(await answer('CE-001', { answer: 'Yes', evidence: 'REG-1', generation: '2', revision: '0' }), 403, 'scope.denied');

    // Firm-wide grants show scoring authority; losing the read grant closes the workspace.
    await grant('RISK_MANAGE', null);
    assert.equal((await sheet()).canManageScoring, true);
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get(`clients/${client}/acceptance`), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
