import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { settingRevision } from '../../../tests/factories/firm-settings.js';
import { png, jpeg, docx, docxType, alteredDocument } from './question-file-fixture.js';
import { mixedSessionLoad, sustainedLoad } from './mixed-session-load.js';
import { questionUpload, prerequisiteEvidence } from './question-evidence-fixture.js';
import { legacyWord } from '../../../packages/server/tests/word-binary-fixture.js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { assertQuestionnaireHttpContract } from '../../../packages/server/tests/acceptance-dotnet-contract.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('[AC-18] [AC-19] [AC-48] client acceptance answers, specialist reviews and continuance follow the source rules', { timeout: (process.platform === 'win32' ? 480_000 : 180_000) + (sustainedLoad ? 270_000 : 0) }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000).withDatabase('auditsphere_ui_client_acceptance').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-client-acceptance-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { PortalAuthController, PortalBrandingController, db, fixtureUser, acceptanceQuestionBanks, isCurrentUnconditionalAcceptance, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, PERIOD_UI_CONTROLLERS, createStaffSession, staffXsrfToken, closeNativePeriod } = await import('@auditsphere/server');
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

    const startFixture = async (mixed = false) => {
      const server = await NestFactory.create((() => {
        class AcceptanceModule {}
        Module({ controllers: [...(mixed ? [PortalAuthController, PortalBrandingController] : []), StaffSessionController, StaffSignInController, WorkspaceUiController, ...PERIOD_UI_CONTROLLERS], providers: [StaffSessionGuard] })(AcceptanceModule);
        return AcceptanceModule;
      })(), createFastifyAdapter(), { logger: false });
      await configureHttpSecurity(server as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
      server.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
      await server.listen(0, '127.0.0.1');
      const address = server.getHttpServer().address();
      assert.ok(address && typeof address === 'object');
      return { server, origin: `http://127.0.0.1:${address.port}` };
    };
    const fixture = await startFixture();
    app = fixture.server;
    const { origin } = fixture;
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
    {
      // R23-D08: a right covering the whole firm opens a client's acceptance file until the client has a team. From then on
      // only that team opens it, or a person whose right names the client.
      const staffed = (await db.client.create({ data: { firmId, name: 'Staffed Client' } })).id;
      const engagementId = (await db.engagement.create({ data: { firmId, clientId: staffed, name: 'Staffed engagement' } })).id;
      const wide = [await grant('ENGAGEMENT_READ', null), await grant('FIELDWORK_WRITE', null)];
      const read = () => get(`clients/${staffed}/acceptance`);
      const write = (revision: string) => post(`clients/${staffed}/acceptance/answers/CE-031`, { answer: 'yes', evidence: 'PEP-SCREEN-1', generation: '1', revision });
      assert.equal((await read()).status, 200);
      assert.equal((await write('0')).status, 204);
      await db.membership.create({ data: { firmId, clientId: staffed, engagementId, userId: colleague, role: 'PREPARER' } });
      await failure(await read(), 403, 'scope.denied');
      await failure(await write('1'), 403, 'scope.denied');
      const named = await grant('ENGAGEMENT_READ', staffed);
      assert.equal((await read()).status, 200);
      await db.roleGrant.update({ where: { id: named.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await failure(await read(), 403, 'scope.denied');
      const seat = { userId_engagementId: { userId: fixtureUser, engagementId } };
      // The place on the team is the ceiling, as it is for the engagement itself.
      await db.membership.create({ data: { firmId, clientId: staffed, engagementId, userId: fixtureUser, role: 'BILLING' } });
      await failure(await write('1'), 403, 'scope.denied');
      await db.membership.update({ where: seat, data: { role: 'APPROVER' } });
      assert.equal((await read()).status, 200);
      assert.equal((await write('1')).status, 204);
      await db.membership.delete({ where: seat });
      await failure(await read(), 403, 'scope.denied');
      await db.roleGrant.updateMany({ where: { id: { in: wide.map(row => row.id) } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    }
    const first = await sheet();
    assert.deepEqual([first.clientId, first.generation, first.path, first.currentDecision, first.priorDecision, first.ready],
      [client, '1', 'NEW_CLIENT', null, null, false]);
    assert.deepEqual([first.canEdit, first.canReview, first.canDecide, first.canStartContinuance, first.canManageScoring, first.canApproveScoring],
      [false, false, false, false, false, false]);
    assertQuestionnaireHttpContract('CE', first.questions);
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
    const skipAndSave = (requestId: string, revision = '0', evidenceRevision = '0') =>
      post(`clients/${client}/acceptance/answers/CE-001/evidence/skip`, { reason: 'Awaiting KYC', requestId,
        generation: '1', evidenceRevision, response: { answer: 'Yes', revision, evidence: 'Registration requested' } });
    await failure(await skipAndSave(randomUUID(), '1'), 400, 'revision.stale');
    assert.equal(await db.acceptanceQuestionEvidence.count({ where: { clientId: client } }), 0);
    await failure(await skipAndSave(randomUUID(), '0', '1'), 409, 'revision.stale');
    assert.equal(question(await sheet(), 'CE-001').revision, '0');
    const key = randomUUID();
    assert.equal((await skipAndSave(key)).status, 204);
    assert.equal((await skipAndSave(key)).status, 204);
    await failure(await defer('Other reason', key), 409, 'idempotency.conflict');
    await failure(await defer('Awaiting KYC', randomUUID()), 409, 'revision.stale');
    const deferred = await sheet();
    assert.match(deferred.blockers[0].message, /deferred/);
    assert.equal(question(deferred, 'CE-001').answer, 'Yes');
    assert.equal(question(deferred, 'CE-001').revision, '1');
    assert.ok(deferred.evaluation.missingEvidence.includes('CE-001'));
    await failure(await decide(acceptBody), 400, 'gate.blocked');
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
    const resumed = await sheet();
    assert.equal(question(resumed, 'CE-001').revision, '1');
    assert.equal(question(resumed, 'CE-001').answer, 'Yes');
    assert.equal(resumed.evaluation.missingEvidence.includes('CE-001'), false);
    const sibling = (await db.client.create({ data: { firmId, name: 'Synthetic second client' } })).id;
    await grant('ENGAGEMENT_READ', sibling);
    await failure(await get(`clients/${sibling}/acceptance/evidence/${id}`), 403, 'scope.denied');
    await failure(await questionUpload(origin, sibling, cookie, jar.get('XSRF-TOKEN')!)('CE-001'), 403, 'scope.denied');
    for (const [bytes, filename, media] of [
      [png, 'photo.jpg', 'image/jpeg'], [jpeg, 'file.png', 'image/jpeg'], [png, 'photo.png', 'application/pdf'],
      [alteredDocument('word/vbaProject.bin', 'macro'), 'hidden.docx', docxType],
      [alteredDocument('word/document.xml', '<invalid/>'), 'wrong.docx', docxType],
      [docx, 'old.doc', 'application/msword'], [Buffer.from('<svg/>'), 'icon.svg', 'image/svg+xml'],
    ] as const) await failure(await upload('CE-005', '0', randomUUID(), bytes, filename, media), 400, 'acceptance.evidence.invalid');
    assert.equal(await db.acceptanceQuestionEvidence.count({ where: { clientId: client, questionCode: 'CE-005' } }), 0);
    let optionalRevision = 0;
    for (const [bytes, filename, media] of [[docx, 'certificate.docx', docxType], [jpeg, 'copy.JPEG', 'image/jpeg'],
      [png, 'copy.png', 'image/png'], [legacyWord(), 'legacy.DOC', 'application/msword']] as const) {
      const saved = await upload('CE-005', String(optionalRevision++), randomUUID(), bytes, filename, media);
      assert.equal(saved.status, 200, await saved.clone().text());
      const file = (await saved.json()).id;
      const response = await get(`clients/${client}/acceptance/evidence/${file}`);
      assert.equal(response.headers.get('content-type'), media);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.match(response.headers.get('content-disposition') ?? '', /^attachment;/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
      const row = await db.acceptanceQuestionEvidence.findUniqueOrThrow({ where: { id: file } });
      assert.equal(row.contentSha256, createHash('sha256').update(bytes).digest('hex'));
      await failure(await get(`clients/${sibling}/acceptance/evidence/${file}`), 403, 'scope.denied');
    }
    // Source 10018fb: a question without a required attachment still accepts an optional upload.
    const unrequested = await upload('CE-093', '0', randomUUID(), png, 'optional.png', 'image/png');
    assert.equal(unrequested.status, 200, await unrequested.clone().text());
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
    // A firm that asks for two people refuses the Partner who answered the questions. Back to one, the same decision counts.
    const people = (version: number, acceptancePeople: string) => db.firmSettingRevision.create({ data: settingRevision(firmId, 'QUALITY', version, fixtureUser, { acceptancePeople }) });
    await people(1, '2');
    assert.match(await (await decide(acceptBody)).text(), /asks for two people here/);
    assert.equal(await db.clientAcceptanceDecision.count({ where: { clientId: client } }), 0);
    await people(2, '1');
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
    await failure(await upload('CE-005', '3', randomUUID(), docx, 'new.docx', docxType), 400, 'protected-state.denied');
    assert.equal((await db.clientAcceptanceDecision.findUniqueOrThrow({ where: { id: accepted } })).evaluationSnapshotDigest, made!.evaluationSnapshotDigest);
    await failure(await upload('CE-001', '2'), 400, 'protected-state.denied');
    await failure(await answer('CE-001', { answer: 'Yes', evidence: 'REG-1', generation: '1', revision: '0' }), 400, 'protected-state.denied');
    await failure(await review({ area: 'Independence', specialist: 'Sam Specialist', generation: '1' }), 400, 'protected-state.denied');
    await failure(await continuance('2'), 400, 'generation.stale');
    assert.equal((await continuance('1')).status, 204);
    const renewal = await sheet();
    assert.deepEqual([renewal.generation, renewal.path, renewal.priorDecision, renewal.currentDecision, renewal.canEdit, renewal.canStartContinuance, renewal.questions.length],
      ['2', 'CONTINUANCE', 'Accepted', null, true, false, 32]);
    assertQuestionnaireHttpContract('RV', renewal.questions);
    const opened = await db.clientAcceptanceDecision.findFirst({ where: { clientId: client, decision: 'Pending' } });
    // Only the evaluation is new. The facts about the client are not, so the first acceptance still stands.
    assert.deepEqual([opened?.evaluationRound, opened?.generation, opened?.path, opened?.priorDecisionId, opened?.serviceRoute],
      [2n, 1n, 'CONTINUANCE', accepted, 'FinancialStatementAudit']);
    assert.deepEqual(await db.client.findUnique({ where: { id: client }, select: { inputGeneration: true, evaluationRound: true } }), { inputGeneration: 1n, evaluationRound: 2n });
    await failure(await continuance('2'), 400, 'protected-state.denied');
    assert.equal((await answer('RV-020', { answer: 'Yes', evidence: 'FRAUD-NOTE', generation: '2', revision: '0' })).status, 204);
    const change = await sheet();
    assert.ok(change.blockers.some((b: { message: string }) => b.message === 'RV-020 reports a change that needs a cleared Continuance review with evidence.'));
    await failure(await upload('CE-001', '2'), 409, 'generation.stale');
    await failure(await answer('CE-001', { answer: 'Yes', evidence: 'REG-1', generation: '2', revision: '0' }), 403, 'scope.denied');

    // A Partner can resolve the workbook hold only after other blockers are addressed.
    const renewalDecision = { ...acceptBody, generation: '2', rationale: 'Reviewed the continuance and RV-016.' };
    const otherQuestions = acceptanceQuestionBanks.RV.filter(q => q.code !== 'RV-020');
    await db.clientAcceptanceResponse.createMany({ data: otherQuestions.map(q => ({
      firmId, clientId: client, bank: 'RV', generation: 2n, revision: 1n, id: randomUUID(), questionCode: q.code,
      answer: q.adverseAnswer === 'YES' ? 'No' : 'Yes', evidenceReference: `PRIOR-${q.code}`,
      answerState: 'ANSWERED', answeredByUserId: fixtureUser, answeredAt: new Date(),
    })) });
    await failure(await decide(renewalDecision), 400, 'gate.blocked');
    await db.acceptanceQuestionEvidence.createMany({ data: ['RV-023', 'RV-024', 'RV-026'].map(code => ({
      ...prerequisiteEvidence(firmId, client, fixtureUser, code), bank: 'RV', generation: 2n,
    })) });
    await failure(await decide(renewalDecision), 400, 'gate.blocked');
    assert.equal((await answer('RV-020', { answer: 'No', evidence: 'Corrected note', generation: '2', revision: '1' })).status, 204);
    const prepared = await sheet();
    assert.deepEqual([prepared.ready, prepared.evaluation.status, prepared.blockers.length,
      prepared.blockers[0]?.kind, prepared.blockers[0]?.questionCode], [false, 'AMBER', 1, 'question-policy-pending', 'RV-016']);
    const renewed = await decide(renewalDecision);
    assert.equal(renewed.status, 204, await renewed.text());
    assert.equal((await continuance('2')).status, 204);
    const next = await sheet();
    assert.deepEqual([next.generation, next.path, next.questions.length], ['3', 'CONTINUANCE', 32]);
    const prior = question(next, 'RV-001');
    assert.deepEqual([prior.priorAnswer, prior.priorEvidence], ['No', 'PRIOR-RV-001']);
    for (const q of next.questions) {
      assert.deepEqual([q.answerState, q.answer, q.evidence, q.attachment], ['UNANSWERED', null, null, null]);
    }

    // Firm-wide grants show scoring authority; losing the read grant closes the workspace.
    await grant('RISK_MANAGE', null);
    assert.equal((await sheet()).canManageScoring, true);
    // Reuse the synthetic approved scoring example from acceptance-scoring-ui.integration.ts.
    await grant('RISK_PARTNER_CLEAR', null);
    await grant('FIELDWORK_WRITE', sibling);
    const rulesJson = JSON.stringify({ schemaVersion: 1,
      questions: acceptanceQuestionBanks.CE.map(q => ({ questionCode: q.code, yes: 1, no: 0.5, notApplicable: 0, answered: 0 })),
      bands: [{ minimum: 0, maximum: 5, status: 'RED' }, { minimum: 6, maximum: 39, status: 'AMBER' },
        { minimum: 40, maximum: 1000, status: 'GREEN' }] });
    const revision = await db.acceptanceScoringRuleSetRevision.create({ data: {
      id: randomUUID(), bank: 'CE', templateVersion: '1.1', revision: 1, firmId, rulesJson,
      rulesSha256: createHash('sha256').update(rulesJson).digest('hex'), requestId: randomUUID(),
      createdByUserId: colleague, createdAt: new Date(),
    } });
    const approval = await post(`acceptance/scoring/revisions/${revision.id}/decision`, {
      requestId: randomUUID(), decision: 'APPROVE', rationale: 'Synthetic acceptance test',
    });
    assert.equal(approval.status, 200, await approval.clone().text());
    const rest = acceptanceQuestionBanks.CE.filter(q => q.code !== 'CE-001');
    await db.clientAcceptanceResponse.createMany({ data: rest.map(q => ({
      firmId, clientId: sibling, bank: 'CE', generation: 1n, revision: 1n, id: randomUUID(), questionCode: q.code,
      answer: q.answerType === 'TEXT' ? 'Documented' : q.adverseAnswer === 'YES' || q.code === 'CE-093' ? 'No' : 'Yes',
      answerState: 'ANSWERED', answeredByUserId: fixtureUser, answeredAt: new Date(),
    })) });
    await db.acceptanceQuestionEvidence.createMany({ data: rest.filter(q => q.requiresEvidence)
      .map(q => prerequisiteEvidence(firmId, sibling, fixtureUser, q.code)) });
    const path = `clients/${sibling}/acceptance`;
    const evaluation = async () => (await (await get(path)).json()).evaluation;
    assert.deepEqual((await evaluation()).missingEvidence, ['CE-001']);
    assert.equal((await evaluation()).status, 'AMBER');
    if (process.env['RUN_EVIDENCE_BROWSER'] === '1') {
      // The browser and the protocol matrix are independent test clients on one
      // loopback IP. Give each its own fully secured HTTP listener; share only
      // the disposable database so the API can verify the browser's saved state.
      const browserFixture = await startFixture();
      try {
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
            env: { ...process.env, EVIDENCE_FIXTURE_ID: sibling, EVIDENCE_FIXTURE_ORIGIN: browserFixture.origin }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', status => status === 0 ? done() : reject(new Error('Evidence browser failed')));
        });
      } finally {
        await browserFixture.server.close();
      }
    } else {
      assert.equal((await post(path + '/answers/CE-001/evidence/skip', { generation: '1', evidenceRevision: '0',
        requestId: randomUUID(), reason: 'Registration pending', response: { answer: 'Yes', revision: '0' } })).status, 204);
      assert.equal((await evaluation()).status, 'AMBER');
      const submit = questionUpload(origin, sibling, cookie, jar.get('XSRF-TOKEN')!);
      assert.equal((await submit('CE-001', '1', randomUUID(), docx, 'registration.docx', docxType)).status, 200);
    }
    const green = await evaluation();
    assert.deepEqual([green.status, green.ruleSetVersion, green.missingEvidence], ['GREEN', 'CE:1.1:r1', []]);
    assert.equal(green.score, 49);
    const update = (code: string, value: string, rev = process.env['RUN_EVIDENCE_BROWSER'] === '1' ? '3' : '1') =>
      post(path + '/answers/' + code, { generation: '1', revision: rev, answer: value });
    assert.equal((await update('CE-005', 'No')).status, 204);
    assert.equal((await evaluation()).status, 'AMBER');
    assert.equal((await update('CE-071', 'Yes')).status, 204);
    assert.equal((await evaluation()).status, 'RED');
    await failure(await post(path + '/decision', acceptBody), 400, 'gate.blocked');
    assert.equal(await db.clientAcceptanceDecision.count({ where: { clientId: sibling } }), 0);
    assert.equal((await db.clientAcceptanceDecision.findUniqueOrThrow({ where: { id: accepted } })).evaluationSnapshotDigest, made!.evaluationSnapshotDigest);
    const beforeRetirement = await evaluation();
    const decline = await post(path + '/decision', { ...acceptBody, decision: 'Declined', rationale: 'Synthetic independence issue' });
    assert.equal(decline.status, 204, await decline.clone().text());
    // An opportunity has a separate approval scope but shares client-generation answers.
    const leadId = randomUUID(), opportunityId = randomUUID();
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Synthetic second client',
      contactName: 'Test Contact', contactEmail: 'contact@example.test', status: 'QUALIFIED', createdBy: fixtureUser } });
    await db.opportunity.create({ data: {
      id: opportunityId, firmId, leadId, acceptanceClientId: sibling, serviceRoute: acceptBody.serviceRoute,
      discoveryIdentitySha256: 'a'.repeat(64), entityScope: 'Synthetic second client', ownerUserId: fixtureUser,
      periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), entityScopeConfirmedByUserId: fixtureUser,
      entityScopeConfirmedAt: new Date(), stage: 'DISCOVERY',
    } });
    await failure(await post(path + '/answers/CE-001', { generation: '1', revision: '1', answer: 'No',
      opportunityId, serviceRoute: acceptBody.serviceRoute }), 400, 'protected-state.denied');
    const finalDecision = await db.clientAcceptanceDecision.findFirstOrThrow({ where: { clientId: sibling } });
    assert.equal(finalDecision.scoringRuleSetRevisionId, revision.id);
    const retire = await post(`acceptance/scoring/revisions/${revision.id}/decision`, {
      requestId: randomUUID(), decision: 'RETIRE', rationale: 'End of synthetic rule-set exercise',
    });
    assert.equal(retire.status, 200, await retire.clone().text());
    assert.deepEqual(await evaluation(), beforeRetirement);
    assert.equal((await db.clientAcceptanceDecision.findUniqueOrThrow({ where: { id: finalDecision.id } })).evaluationSnapshotDigest,
      finalDecision.evaluationSnapshotDigest);
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get(`clients/${client}/acceptance`), 403, 'scope.denied');

    // Separate real client-wide BOOKKEEPING acceptance and first native profile; no preloaded mandate or periods.
    const invoicePostingBefore = process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'];
    delete process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'];
    const postingBefore = process.env['AUDITSPHERE_NATIVE_MANUAL_POSTING_ENABLED'];
    process.env['AUDITSPHERE_NATIVE_MANUAL_POSTING_ENABLED'] = 'true';
    const nativeBefore = process.env.AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED;
    process.env.AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED = 'true';
    const nativeServers: Awaited<ReturnType<typeof startFixture>>[] = [];
    const nativeListener = async () => {
      const next = await startFixture();
      nativeServers.push(next);
      return next.origin;
    };
    try {
      const nativeClientName = 'Synthetic Native Bookkeeping Profile Client';
      const nativeClient = (await db.client.create({ data: { firmId, name: nativeClientName, legalName: nativeClientName, commercialStatus: 'PROSPECT' } })).id;
      const nativeSeat = (await db.engagement.create({ data: { firmId, clientId: nativeClient,
        name: 'Synthetic scoped membership only', state: 'PORTAL_ACTIVE_PLANNING' } })).id;
      await db.membership.create({ data: { firmId, clientId: nativeClient, engagementId: nativeSeat, userId: fixtureUser, role: 'APPROVER' } });
      for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'RISK_PARTNER_CLEAR']) await grant(capability, nativeClient);
      const acceptanceOrigin = await nativeListener();
      const profileOrigin = await nativeListener();
      const nativePath = 'clients/' + nativeClient + '/acceptance';
      const accountingPath = 'accounting/clients/' + nativeClient;
      const token = jar.get('XSRF-TOKEN')!;
      const nativeCall = (endpoint: string, path: string, body?: object) => fetch(endpoint + '/api/ui/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-xsrf-token': token }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const nativeOkay = async (response: Response) => {
        assert.equal(response.status, 200, await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
      };
      const nativeProfile = () => nativeCall(profileOrigin, accountingPath).then(nativeOkay);
      const createProfile = (extra: object = {}) => nativeCall(profileOrigin, accountingPath + '/profile', {
        profileId: null, revision: '0', reviewed: true, jurisdiction: 'Qatar', currency: 'QAR',
        fiscalMonth: 12, fiscalDay: 31, sourceSystem: 'Synthetic native ledger', sourceIdentifier: 'BOOKKEEPING-FIXTURE',
        sourceMode: 'NATIVE_BOOKKEEPING', ...extra,
      });
      const profileGrant = await grant('NATIVE_BOOKKEEPING_PROFILE', nativeClient);
      const inactivePartyGrant = await grant('COUNTERPARTY_MANAGE', nativeClient);
      const inactiveParty = await nativeOkay(await nativeCall(profileOrigin, accountingPath + '/counterparties'));
      assert.deepEqual([inactiveParty.bookkeepingActive, inactiveParty.canManage, inactiveParty.canReview], [false, false, false]);
      await failure(await nativeCall(profileOrigin, accountingPath + '/counterparties', { reviewed: true, party: {
        legalName: 'Inactive fixture', displayName: 'Inactive fixture', role: 'CUSTOMER', country: 'QA', address: '',
        taxIdentifier: '', contactDetails: '', paymentTerms: '', defaultCurrency: '', externalSystem: '', externalReference: '',
      } }), 400, 'gate.blocked');
      await db.roleGrant.update({ where: { id: inactivePartyGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });

      assert.deepEqual((await nativeProfile()).nativeBookkeepingSetup, { canCreate: false, acceptanceDecisionId: null, active: false });
      await failure(await createProfile({ acceptanceDecisionId: randomUUID() }), 400, 'gate.blocked');
      const nativeDecision = { serviceRoute: 'BOOKKEEPING', decision: 'Accepted', generation: '1',
        rationale: 'Independently reviewed the synthetic bookkeeping acceptance and its evidence.' };
      await failure(await nativeCall(acceptanceOrigin, nativePath + '/decision', nativeDecision), 400, 'gate.blocked');
      assert.equal(await db.clientAcceptanceDecision.count({ where: { clientId: nativeClient } }), 0);
      let upload: ReturnType<typeof questionUpload> | undefined;
      let uploads = 0;
      for (const q of acceptanceQuestionBanks.CE) {
        const answer = q.answerType === 'TEXT' ? 'Synthetic evidence reviewed.' : q.adverseAnswer === 'YES' ? 'No' : 'Yes';
        const saved = await nativeCall(acceptanceOrigin, nativePath + '/answers/' + q.code, {
          answer, evidence: 'Synthetic reference ' + q.code, generation: '1', revision: '0',
        });
        assert.equal(saved.status, 204, q.code + ': ' + await saved.clone().text());
        if (q.requiresEvidence) {
          if (!upload || uploads % 15 === 0) upload = questionUpload(await nativeListener(), nativeClient, cookie, token);
          const evidence = await upload(q.code);
          assert.equal(evidence.status, 200, q.code + ': ' + await evidence.clone().text());
          uploads++;
        }
      }
      const readyNative = await nativeCall(acceptanceOrigin, nativePath).then(nativeOkay);
      assert.equal(readyNative.ready, true, JSON.stringify(readyNative.blockers));
      assert.equal(readyNative.canDecide, true);
      assert.notEqual(readyNative.evaluation.status, 'RED');
      const decisionResponse = await nativeCall(acceptanceOrigin, nativePath + '/decision', nativeDecision);
      assert.equal(decisionResponse.status, 204, await decisionResponse.clone().text());
      const mandate = await db.clientAcceptanceDecision.findFirstOrThrow({ where: { firmId, clientId: nativeClient } });
      assert.deepEqual([mandate.serviceRoute, mandate.decision, mandate.conditions, mandate.engagementId, mandate.opportunityId,
        mandate.decidedByUserId, mandate.generation], ['BOOKKEEPING', 'Accepted', null, null, null, fixtureUser, 1n]);
      assert.match(mandate.evaluationSnapshotDigest, /^[a-f0-9]{64}$/);
      assert.deepEqual((await nativeProfile()).nativeBookkeepingSetup,
        { canCreate: true, acceptanceDecisionId: mandate.id, active: true });
      await failure(await createProfile(), 400, 'request.invalid');
      await failure(await createProfile({ acceptanceDecisionId: randomUUID() }), 400, 'revision.stale');
      await db.roleGrant.update({ where: { id: profileGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await failure(await createProfile({ acceptanceDecisionId: mandate.id }), 403, 'scope.denied');
      assert.equal((await nativeProfile()).nativeBookkeepingSetup.canCreate, false);
      await grant('NATIVE_BOOKKEEPING_PROFILE', nativeClient);
      let profileId: string;
      if (process.env['RUN_BOOKKEEPING_PROFILE_BROWSER'] === '1' || process.env['RUN_NATIVE_BOOKKEEPING_PROFILE_BROWSER'] === '1') {
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
            env: { ...process.env, RUN_NATIVE_BOOKKEEPING_PROFILE_BROWSER: '1', RUN_BOOKKEEPING_PROFILE_BROWSER: '1',
              BOOKKEEPING_PROFILE_ORIGIN: profileOrigin, BOOKKEEPING_PROFILE_STAFF_COOKIE: cookie.split(';')[0],
              BOOKKEEPING_PROFILE_CLIENT_ID: nativeClient, BOOKKEEPING_PROFILE_CLIENT_NAME: nativeClientName,
              BOOKKEEPING_PROFILE_DECISION_ID: mandate.id }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? done() : reject(new Error('Native bookkeeping profile browser verification failed.')));
        });
        profileId = (await db.accountingProfileRevision.findFirstOrThrow({ where: { firmId, clientId: nativeClient } })).profileId;
      } else {
        profileId = (await nativeOkay(await createProfile({ acceptanceDecisionId: mandate.id }))).id;
      }
      assert.match(profileId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      const activatedProfile = await nativeProfile();
      assert.deepEqual(activatedProfile.nativeBookkeepingSetup, { canCreate: false, acceptanceDecisionId: null, active: true });
      assert.deepEqual([activatedProfile.profile.id, activatedProfile.profile.revision, activatedProfile.profile.sourceMode],
        [profileId, '1', 'NATIVE_BOOKKEEPING']);
      const row = await db.accountingProfileRevision.findFirstOrThrow({ where: { firmId, clientId: nativeClient } });
      assert.deepEqual([row.profileId, row.actorId, row.sourceMode, row.revision], [profileId, fixtureUser, 'NATIVE_BOOKKEEPING', 1n]);
      await failure(await createProfile({ acceptanceDecisionId: mandate.id }), 400, 'idempotency.conflict');
      await failure(await createProfile({ profileId, revision: '1',
        sourceMode: 'EXTERNAL_SOURCE', reason: 'Unsafe synthetic cutover exercise' }), 400, 'gate.blocked');
      await failure(await nativeCall(profileOrigin, accountingPath + '/periods', {
        code: '2027', start: '2027-01-01', end: '2027-12-31', basis: 'IFRS', currency: 'QAR', reviewed: true,
      }), 400, 'gate.blocked');
      assert.equal(await db.accountingProfileRevision.count({ where: { firmId, clientId: nativeClient } }), 1);
      assert.equal(await db.clientReportingPeriod.count({ where: { firmId, clientId: nativeClient } }), 0);
      assert.equal(await db.clientAcceptanceDecision.count({ where: { firmId, clientId: nativeClient } }), 1);
      // 127: independent counterparty actors on the genuine accepted native BOOKKEEPING client.
      const partyOrigin = await nativeListener();
      const partyUrl = partyOrigin + '/api/ui/' + accountingPath + '/counterparties';
      const partyReviewer = randomUUID();
      await db.user.create({ data: { id: partyReviewer, email: partyReviewer + '@example.test', role: 'REVIEWER' } });
      await db.roleGrant.create({ data: { userId: partyReviewer, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser } });
      const reviewerToken = (await createStaffSession(partyReviewer)).sessionToken;
      const reviewerCookie = 'auditsphere_session=' + reviewerToken;
      const reviewerXsrf = staffXsrfToken(reviewerToken);
      await db.membership.create({ data: { firmId, clientId: nativeClient, engagementId: nativeSeat, userId: partyReviewer, role: 'REVIEWER' } });
      const partyGrant = (userId: string, capability: string, grantedClient = nativeClient) =>
        db.roleGrant.create({ data: { userId, capability, firmId, clientId: grantedClient, grantedBy: fixtureUser, reason: 'Synthetic native counterparties' } });
      await partyGrant(partyReviewer, 'ENGAGEMENT_READ');
      await partyGrant(partyReviewer, 'FIELDWORK_WRITE');
      const writerHeaders = { cookie, 'x-xsrf-token': token };
      const reviewerHeaders = { cookie: reviewerCookie + '; XSRF-TOKEN=' + reviewerXsrf, 'x-xsrf-token': reviewerXsrf };
      const partyRequest = (suffix = '', body?: object, auth = writerHeaders, base = partyUrl) =>
        fetch(base + suffix, { method: body === undefined ? 'GET' : 'POST',
          headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const partyFields = { legalName: 'Fixture Bookkeeping Supplies LLC', displayName: 'Fixture supplier', role: 'SUPPLIER',
        address: 'Synthetic accounting address', country: 'QA', taxIdentifier: '', contactDetails: 'synthetic@example.test',
        paymentTerms: '30 days', defaultCurrency: 'QAR', externalSystem: 'Fixture ERP', externalReference: 'SUP-01' };
      const addParty = (overrides: object = {}, auth = writerHeaders) =>
        partyRequest('', { reviewed: true, party: { ...partyFields, ...overrides } }, auth);
      await failure(await partyRequest(), 403, 'scope.denied');
      const managing = await partyGrant(fixtureUser, 'COUNTERPARTY_MANAGE');
      const reviewing = await partyGrant(partyReviewer, 'COUNTERPARTY_REVIEW');
      const initial = await nativeOkay(await partyRequest());
      assert.deepEqual([initial.bookkeepingActive, initial.canManage, initial.canReview, initial.total], [true, true, false, 0]);
      const independent = await nativeOkay(await partyRequest('', undefined, reviewerHeaders));
      assert.deepEqual([independent.bookkeepingActive, independent.canManage, independent.canReview], [true, false, true]);
      assert.deepEqual((await nativeProfile()).nativeBookkeepingSetup.counterparties, { canManage: true, canReview: false });
      await failure(await addParty({}, reviewerHeaders), 403, 'scope.denied');
      await failure(await addParty({}, { ...writerHeaders, 'x-xsrf-token': '' }), 403, 'csrf.invalid');
      await failure(await addParty({ externalReference: '' }), 400, 'mapping.invalid');
      await failure(await addParty({ defaultCurrency: 'USD' }), 400, 'gate.blocked');
      const supplierId = (await nativeOkay(await addParty())).id;
      await failure(await addParty({ legalName: '  Ｆixture Bookkeeping Supplies LLC  ', externalSystem: '', externalReference: '' }),
        400, 'counterparty.possible-duplicate');
      await failure(await addParty({ legalName: 'Another legal party', externalSystem: ' fixture erp ', externalReference: ' sup-01 ' }),
        400, 'idempotency.conflict');
      const customerId = (await nativeOkay(await addParty({ legalName: 'Fixture Customer LLC', displayName: 'Fixture customer',
        role: 'CUSTOMER', externalSystem: '', externalReference: '' }))).id;
      const bothId = (await nativeOkay(await addParty({ legalName: 'Fixture Both Roles LLC', displayName: 'Fixture both',
        role: 'BOTH', externalSystem: '', externalReference: '' }))).id;
      for (const [role, ids] of [['SUPPLIER', [supplierId, bothId]], ['CUSTOMER', [customerId, bothId]], ['BOTH', [bothId]]] as const) {
        const list = await nativeOkay(await partyRequest('?role=' + role));
        assert.deepEqual(new Set(list.counterparties.map((r: { id: string }) => r.id)), new Set(ids));
        assert.equal(list.total, ids.length);
      }
      await failure(await partyRequest('/' + randomUUID()), 403, 'scope.denied');
      await failure(await partyRequest('/' + supplierId, undefined, writerHeaders, partyUrl.replace(nativeClient, foreign)), 403, 'scope.denied');
      const detail = () => partyRequest('/' + supplierId).then(nativeOkay);
      const originalParty = (await detail()).current;
      assert.equal(originalParty.revision, '1');
      assert.equal(originalParty.effectiveAmendmentId, null);
      const amendments = '/' + supplierId + '/amendments';
      const propose = { expectedRevision: '1', displayName: 'Approved fixture display', address: 'Revised synthetic street',
        taxIdentifier: 'FIC-1', contactDetails: 'amended@example.test', paymentTerms: '45 days',
        reason: 'Update contact details from fixture evidence', reviewed: true };
      const firstId = (await nativeOkay(await partyRequest(amendments, propose))).id;
      const alternateId = (await nativeOkay(await partyRequest(amendments, { ...propose, displayName: 'Competing fixture display' }))).id;
      assert.notEqual(firstId, alternateId);
      assert.deepEqual((await detail()).current, originalParty);
      const review = { expectedRevision: '2', decision: 'APPROVE', reason: 'Independent contact confirmation', reviewed: true };
      const action = (id: string) => amendments + '/' + id + '/review';
      await failure(await partyRequest(action(firstId), review), 403, 'scope.denied');
      const separation = await partyGrant(fixtureUser, 'COUNTERPARTY_REVIEW');
      try { await failure(await partyRequest(action(firstId), review), 403, 'scope.denied'); }
      finally { await db.roleGrant.update({ where: { id: separation.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } }); }
      assert.deepEqual(await nativeOkay(await partyRequest(action(firstId), review, reviewerHeaders)), { decided: true });
      await failure(await partyRequest(action(alternateId), review, reviewerHeaders), 400, 'revision.stale');
      assert.deepEqual(await nativeOkay(await partyRequest(action(alternateId), { ...review, decision: 'REJECT', reason: 'Superseded by effective revision' },
        reviewerHeaders)), { decided: true });
      await failure(await partyRequest(amendments, propose), 400, 'revision.stale');
      const amended = await detail();
      assert.deepEqual(amended.current, { ...originalParty, revision: '2', effectiveAmendmentId: firstId, displayName: propose.displayName,
        address: propose.address, taxIdentifier: propose.taxIdentifier, contactDetails: propose.contactDetails, paymentTerms: propose.paymentTerms });
      assert.deepEqual([amended.effectiveAmendment.id, amended.effectiveAmendment.reviewedByUserId], [firstId, partyReviewer]);
      assert.deepEqual(new Set(amended.amendments.map((x: { decision: string }) => x.decision)), new Set(['APPROVE', 'REJECT']));
      await failure(await partyRequest(action(firstId), { ...review, reason: 'Changed previously decided evidence' }, reviewerHeaders), 400, 'revision.stale');
      if (process.env['RUN_BOOKKEEPING_PARTIES_BROWSER'] === '1') {
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
            env: { ...process.env, BOOKKEEPING_PARTIES_ORIGIN: partyOrigin, BOOKKEEPING_PARTIES_CLIENT_ID: nativeClient,
              BOOKKEEPING_PARTIES_CLIENT_NAME: nativeClientName, BOOKKEEPING_PARTIES_MANAGER_COOKIE: cookie.split(';')[0],
              BOOKKEEPING_PARTIES_REVIEWER_COOKIE: reviewerCookie }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? done() : reject(new Error('Bookkeeping counterparty browser verification failed.')));
        });
      }
      await db.roleGrant.update({ where: { id: reviewing.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await failure(await partyRequest('/' + supplierId, undefined, reviewerHeaders), 403, 'scope.denied');
      await db.roleGrant.update({ where: { id: managing.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await failure(await addParty({ legalName: 'Revoked writer cannot register' }), 403, 'scope.denied');
      assert.equal(await db.clientReportingPeriod.count({ where: { firmId, clientId: nativeClient } }), 0);
      // A role proposal must never mutate the earlier independent party history.
      await assert.rejects(db.nativeBookkeepingCounterparty.update({ where: { id: supplierId }, data: { displayName: 'Overwritten' } }));
      await assert.rejects(db.nativeCounterpartyAmendment.delete({ where: { id: firstId } }));
      await assert.rejects(db.nativeCounterpartyAmendmentDecision.deleteMany({ where: { amendmentId: firstId } }));
      assert.equal(await db.nativeCounterpartyAmendmentDecision.count({ where: { amendmentId: firstId } }), 1);
      {

        // 128: create and independently publish the real scoped chart without any reporting period.
        const rolesOrigin = await nativeListener();
        const rolesBase = rolesOrigin + '/api/ui/' + accountingPath;
        const roleReviewer = randomUUID();
        await db.user.create({ data: { id: roleReviewer, email: roleReviewer + '@example.test', role: 'REVIEWER' } });
        await db.roleGrant.create({ data: { userId: roleReviewer, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser } });
        await db.membership.create({ data: { firmId, clientId: nativeClient, engagementId: nativeSeat, userId: roleReviewer, role: 'REVIEWER' } });
        const roleGrant = (userId: string, capability: string) =>
          db.roleGrant.create({ data: { userId, capability, firmId, clientId: nativeClient, grantedBy: fixtureUser, reason: 'Synthetic posting-account roles' } });
        for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'FIELDWORK_FINALIZE']) await roleGrant(roleReviewer, capability);
        const reviewerSession = (await createStaffSession(roleReviewer)).sessionToken;
        const roleReviewerToken = staffXsrfToken(reviewerSession);
        const roleReviewerCookie = 'auditsphere_session=' + reviewerSession;
        const roleReader = { cookie: roleReviewerCookie + '; XSRF-TOKEN=' + roleReviewerToken, 'x-xsrf-token': roleReviewerToken };
        const roleWriter = { cookie, 'x-xsrf-token': token };
        const roleCall = (suffix: string, body?: object, auth: Record<string, string> = roleWriter, base = rolesBase) =>
          fetch(base + suffix, { method: body === undefined ? 'GET' : 'POST',
            headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const noContent = async (response: Response) => assert.equal(response.status, 204, await response.clone().text());
        const chartId = (await nativeOkay(await roleCall('/charts', {
          latestVersion: '0', sourceScope: 'Synthetic native posting chart', effectiveFrom: '2026-01-01', reviewed: true,
        }))).id;
        const chartPath = '/charts/' + chartId;
        await noContent(await roleCall(chartPath + '/accounts', { version: '1', reviewed: true, accounts: [
          { stableIdentity: 'role-fixture-parent', accountCode: '400', accountName: 'Income subtotal', accountType: 'INCOME', isPosting: false, normalBalance: 'CREDIT' },
          { stableIdentity: 'role-fixture-revenue', parentStableIdentity: 'role-fixture-parent', accountCode: '410', accountName: 'Synthetic consulting income', accountType: 'INCOME', isPosting: true, normalBalance: 'CREDIT' },
          { stableIdentity: 'role-fixture-trade-ar', accountCode: '111', accountName: 'Trade receivables control', accountType: 'ASSET', isPosting: true, normalBalance: 'DEBIT' },
          { stableIdentity: 'role-fixture-trade-ap', accountCode: '211', accountName: 'Trade payables control', accountType: 'LIABILITY', isPosting: true, normalBalance: 'CREDIT' },
          { stableIdentity: 'role-fixture-balance-cash', accountCode: '101', accountName: 'Balance cash', accountType: 'ASSET', isPosting: true, normalBalance: 'DEBIT' },
          { stableIdentity: 'role-fixture-balance-equity', accountCode: '301', accountName: 'Balance equity', accountType: 'EQUITY', isPosting: true, normalBalance: 'CREDIT' },
          { stableIdentity: 'role-fixture-expense', accountCode: '510', accountName: 'Synthetic supplies expense', accountType: 'EXPENSE', isPosting: true, normalBalance: 'DEBIT' },
          { stableIdentity: 'role-fixture-second-expense', accountCode: '520', accountName: 'Synthetic advisory expense', accountType: 'EXPENSE', isPosting: true, normalBalance: 'DEBIT' },
        ] }));
        assert.equal((await nativeOkay(await roleCall(chartPath + '/publication'))).canPublish, false);
        const chartReview = await nativeOkay(await roleCall(chartPath + '/publication', undefined, roleReader));
        assert.equal(chartReview.canPublish, true);
        await noContent(await roleCall(chartPath + '/publish', { version: '1', digest: chartReview.digest, reviewed: true }, roleReader));
        const published = await db.clientLedgerChart.findUniqueOrThrow({ where: { id: chartId } });
        assert.deepEqual([published.status, published.createdByUserId, published.publishedByUserId, published.publicationDigest],
          ['APPROVED', fixtureUser, roleReviewer, chartReview.digest]);
        const chartAccounts = (await nativeOkay(await roleCall(chartPath + '/accounts'))).items as { id: string; accountCode: string }[];
        const accountId = (code: string) => {
          const result = chartAccounts.find(x => x.accountCode === code);
          assert.ok(result, 'Expected retained chart account ' + code);
          return result.id;
        };
        const rolesPath = '/account-roles';
        const listRoles = (auth = roleWriter, query = '?page=0') => roleCall(rolesPath + query, undefined, auth).then(nativeOkay);
        const proposal = {
          chartVersionId: chartId, accountId: accountId('510'), role: 'PURCHASE_EXPENSE',
          effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30', reason: 'Reviewed synthetic purchasing account',
        };
        const proposeRole = (extra: object = {}, auth = roleWriter, reviewed = true) =>
          roleCall(rolesPath, { reviewed, proposal: { ...proposal, ...extra } }, auth);
        const reviewRole = (id: string, decision: 'APPROVE' | 'REJECT', reason: string, auth = roleReader) =>
          roleCall(rolesPath + '/' + id + '/review', { reviewed: true, decision, reason }, auth);
        await failure(await roleCall(rolesPath), 403, 'scope.denied');
        const proposeCapability = await roleGrant(fixtureUser, 'NATIVE_ACCOUNT_ROLE_MANAGE');
        const reviewCapability = await roleGrant(roleReviewer, 'NATIVE_ACCOUNT_ROLE_REVIEW');
        const initial = await listRoles();
        assert.equal(initial.clientId, nativeClient);
        assert.deepEqual([initial.bookkeepingActive, initial.canPropose, initial.canReview], [true, true, false]);
        assert.equal(initial.nativeControlRoles, true);
        assert.deepEqual(new Set(initial.supportedRoles), new Set([
          'AR', 'AP',
          'TAX_RECOVERABLE', 'TAX_PAYABLE', 'REVENUE', 'PURCHASE_EXPENSE', 'PURCHASE_ASSET', 'RETAINED_EARNINGS', 'ROUNDING', 'FX',
        ]));
        assert.deepEqual(initial.configurations, []);
        assert.deepEqual((await nativeProfile()).nativeBookkeepingSetup.accountRoles, { nativeControlRoles: true, canPropose: true, canReview: false });
        const independent = await listRoles(roleReader, '?page=0&accountSearch=consulting');
        assert.deepEqual([independent.canPropose, independent.canReview], [false, true]);
        assert.deepEqual(independent.accounts.map((x: { id: string }) => x.id), [accountId('410')]);
        await failure(await roleCall(rolesPath, undefined, roleWriter, rolesBase.replace(nativeClient, randomUUID())), 403, 'scope.denied');
        await failure(await proposeRole({}, roleReader), 403, 'scope.denied');
        await failure(await proposeRole({}, roleWriter, false), 400, 'request.invalid');
        await failure(await proposeRole({ effectiveTo: '2025-12-31' }), 400, 'mapping.invalid');
        await failure(await proposeRole({ accountId: accountId('410') }), 400, 'mapping.invalid');
        await failure(await proposeRole({ role: 'AR', accountId: accountId('211') }), 400, 'mapping.invalid');
        await failure(await proposeRole({ role: 'AP', accountId: accountId('111') }), 400, 'mapping.invalid');
        const ar = { role: 'AR', accountId: accountId('111'), effectiveTo: null, reason: 'Fixture trade receivables control' };
        const arRole = (await nativeOkay(await proposeRole(ar))).id;
        assert.deepEqual(await nativeOkay(await reviewRole(arRole,'APPROVE','Independent AR control review')), { saved:true });
        const arCompeting = await proposeRole({...ar,reason:'Conflicting same account and interval'});
        if (arCompeting.ok) {
          const competingId = (await arCompeting.json()).id;
          await failure(await reviewRole(competingId,'APPROVE','Independently detect AR conflict'),400,'gate.blocked');
        } else await failure(arCompeting,400,'gate.blocked');
        if (process.env['RUN_NATIVE_CONTROL_ROLES_BROWSER'] === '1') {
          await new Promise<void>((done,reject)=>{
            const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
              env:{...process.env,RUN_BOOKKEEPING_ROLES_BROWSER:'1',RUN_NATIVE_CONTROL_ROLES_BROWSER:'1',
                BOOKKEEPING_ROLES_ORIGIN:rolesOrigin,BOOKKEEPING_ROLES_CLIENT_ID:nativeClient,BOOKKEEPING_ROLES_CLIENT_NAME:nativeClientName,
                BOOKKEEPING_ROLES_ACCOUNT_ID:accountId('211'),BOOKKEEPING_ROLES_CHART_VERSION_ID:chartId,
                BOOKKEEPING_ROLES_PROPOSER_COOKIE:cookie.split(';')[0],BOOKKEEPING_ROLES_REVIEWER_COOKIE:roleReviewerCookie},
              stdio:'inherit',
            });
            child.once('error',reject);
            child.once('exit',code=>code===0?done():reject(new Error('Native control accounts browser verification failed.')));
          });
        } else {
          const apRole = (await nativeOkay(await proposeRole({role:'AP',accountId:accountId('211'),effectiveTo:null,
            reason:'Fixture trade payables control'}))).id;
          assert.deepEqual(await nativeOkay(await reviewRole(apRole,'APPROVE','Independent AP control review')), { saved:true });
        }
        const approvedControls = (await listRoles()).configurations.filter((x:{ role:string; decision:string })=>
          ['AR','AP'].includes(x.role)&&x.decision==='APPROVE');
        assert.deepEqual(new Map(approvedControls.map((x:{ role:string; accountId:string })=>[x.role,x.accountId])),
          new Map([['AR',accountId('111')],['AP',accountId('211')]]));
        const id = (await nativeOkay(await proposeRole())).id;
        // Source proposals have no replay key. A separate identical proposal is still
        // pending until independent review, and may not double-approve the interval.
        const sameProposalId = (await nativeOkay(await proposeRole())).id;
        assert.notEqual(sameProposalId, id);
        const decisionReason = 'Independent synthetic purchasing classification';
        const selfReview = await roleGrant(fixtureUser, 'NATIVE_ACCOUNT_ROLE_REVIEW');
        await failure(await reviewRole(id, 'APPROVE', decisionReason, roleWriter), 403, 'scope.denied');
        await db.roleGrant.update({ where: { id: selfReview.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        const approval = await nativeOkay(await reviewRole(id, 'APPROVE', decisionReason));
        assert.deepEqual(approval, { saved: true });
        await failure(await reviewRole(sameProposalId, 'APPROVE', decisionReason), 400, 'gate.blocked');
        assert.deepEqual(await nativeOkay(await reviewRole(sameProposalId, 'REJECT', 'Duplicate proposal')), { saved: true });
        const persisted = (await listRoles()).configurations.find((x: { id: string }) => x.id === id);
        assert.deepEqual(persisted, { id, ...proposal, proposedByUserId: fixtureUser, decision: 'APPROVE',
          decisionReason, reviewedByUserId: roleReviewer });
        assert.deepEqual(await nativeOkay(await reviewRole(id, 'APPROVE', decisionReason)), approval);
        await failure(await reviewRole(id, 'REJECT', 'Changed replay of immutable review'), 400, 'idempotency.conflict');
        // Effective interval touches the approved assignment; the date after it is independent.
        const overlap = await proposeRole({ accountId: accountId('520'), effectiveFrom: '2026-06-30', effectiveTo: null, reason: 'Overlapping proposal' });
        if (overlap.ok) {
          const overlappingId = (await overlap.json()).id;
          await failure(await reviewRole(overlappingId, 'APPROVE', 'Overlapping review'), 400, 'gate.blocked');
          const rejection = await reviewRole(overlappingId, 'REJECT', 'Conflicts with already approved interval');
          assert.deepEqual(await nativeOkay(rejection), { saved: true });
        } else {
          await failure(overlap, 400, 'gate.blocked');
        }
        const next = await nativeOkay(await proposeRole({
          accountId: accountId('520'), effectiveFrom: '2026-07-01', effectiveTo: null, reason: 'Adjacent effective date',
        }));
        const nextDecision = await reviewRole(next.id, 'APPROVE', 'Independent adjacent interval review');
        assert.deepEqual(await nativeOkay(nextDecision), approval);
        if (process.env['RUN_BOOKKEEPING_ROLES_BROWSER'] === '1') {
          await new Promise<void>((done, reject) => {
            const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
              env: { ...process.env, RUN_NATIVE_CONTROL_ROLES_BROWSER:'0', BOOKKEEPING_ROLES_ORIGIN: rolesOrigin, BOOKKEEPING_ROLES_CLIENT_ID: nativeClient,
                BOOKKEEPING_ROLES_CLIENT_NAME: nativeClientName, BOOKKEEPING_ROLES_ACCOUNT_ID: accountId('410'),
                BOOKKEEPING_ROLES_CHART_VERSION_ID: chartId, BOOKKEEPING_ROLES_PROPOSER_COOKIE: cookie.split(';')[0],
                BOOKKEEPING_ROLES_REVIEWER_COOKIE: roleReviewerCookie }, stdio: 'inherit',
            });
            child.once('error', reject);
            child.once('exit', code => code === 0 ? done() : reject(new Error('Native account roles browser verification failed.')));
          });
          assert.ok((await listRoles()).configurations.some((x: { role: string; decision: string }) => x.role === 'REVENUE' && x.decision === 'APPROVE'));
        }
        {
          // 129: isolated draft period + standard draft against the independently published 128 chart.
          const ledgerOrigin = await nativeListener();
          const ledgerBase = ledgerOrigin + '/api/ui/' + accountingPath;
          const nativeLedger = (path = '', body?: object, auth = roleWriter, base = ledgerBase) => roleCall(path, body, auth, base);
          const ledgerWorkspace = () => nativeLedger().then(nativeOkay);
          const periodPath = '/periods';
          const journalPath = '/operational-journals';
          const firstNativePeriod = {
            nativeProfileId: profileId, acceptanceDecisionId: mandate.id, code: 'NATIVE-2026',
            start: '2026-01-01', end: '2026-12-31', basis: 'STATUTORY', currency: 'QAR', reviewed: true,
          };
          const createNativePeriod = (extra: object = {}, auth = roleWriter) => nativeLedger(periodPath, { ...firstNativePeriod, ...extra }, auth);
          await failure(await createNativePeriod(), 403, 'scope.denied');
          const periodPower = await roleGrant(fixtureUser, 'NATIVE_PERIOD_MANAGE');
          const initialPeriodView = (await ledgerWorkspace()).nativeBookkeepingSetup.periodSetup;
          assert.deepEqual(initialPeriodView, { nativePosting: true, canReadLedger: false, canCreate: true, profileId, acceptanceDecisionId: mandate.id, periods: [], canDraft: false, canReview: false });
          await failure(await createNativePeriod({ reviewed: false }), 400, 'request.invalid');
          await failure(await createNativePeriod({ nativeProfileId: randomUUID() }), 400, 'revision.stale');
          await failure(await createNativePeriod({ acceptanceDecisionId: randomUUID() }), 400, 'revision.stale');
          const journalPower = await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_JOURNAL_DRAFT');
          assert.equal((await ledgerWorkspace()).nativeBookkeepingSetup.periodSetup.canDraft, false);
          const journalReviewPower = await roleGrant(roleReviewer, 'NATIVE_OPERATIONAL_JOURNAL_REVIEW');
          const browserNativeJournalPostPower = process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_POST_BROWSER'] === '1'
            ? await roleGrant(roleReviewer, 'NATIVE_OPERATIONAL_JOURNAL_POST') : null;
          const browserReversal = process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_REVERSAL_BROWSER'] === '1'
            ? await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_JOURNAL_REVERSE') : null;
          let browserDraftAlreadySaved = false;
          let nativePeriodId: string;
          if (process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_BROWSER'] === '1') {
            // Keep the full browser exercise independent from the direct HTTP suite. Both use the normal secured server.
            const journalBrowserOrigin = await nativeListener();
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
                env: { ...process.env, NATIVE_BOOKKEEPING_JOURNAL_ORIGIN: journalBrowserOrigin,
                  NATIVE_BOOKKEEPING_JOURNAL_REVIEWER_COOKIE: roleReviewerCookie,
                  NATIVE_BOOKKEEPING_JOURNAL_STAFF_COOKIE: cookie.split(';')[0], NATIVE_BOOKKEEPING_JOURNAL_CLIENT_ID: nativeClient,
                  NATIVE_BOOKKEEPING_JOURNAL_CLIENT_NAME: nativeClientName, NATIVE_BOOKKEEPING_JOURNAL_PROFILE_ID: profileId,
                  NATIVE_BOOKKEEPING_JOURNAL_DECISION_ID: mandate.id, NATIVE_BOOKKEEPING_JOURNAL_DEBIT_ACCOUNT_CODE: '510',
                  NATIVE_BOOKKEEPING_JOURNAL_CREDIT_ACCOUNT_CODE: '410' }, stdio: 'inherit',
              });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Native period and draft browser verification failed.')));
            });
            nativePeriodId = (await ledgerWorkspace()).nativeBookkeepingSetup.periodSetup.periods[0].id;
            browserDraftAlreadySaved = true;
          } else {
            nativePeriodId = (await nativeOkay(await createNativePeriod())).id;
          }
          if (browserNativeJournalPostPower) await db.roleGrant.update({
            where: { id: browserNativeJournalPostPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser },
          });
          const browserPosted = browserDraftAlreadySaved && !!browserNativeJournalPostPower;
          if (browserReversal) await db.roleGrant.update({
            where: { id: browserReversal.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser },
          });
          const reversalSaved = browserPosted && !!browserReversal;
          const reversalPosted = reversalSaved && process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_POST_REVERSAL_BROWSER'] === '1';
          const retainedPeriod = (await ledgerWorkspace()).nativeBookkeepingSetup.periodSetup.periods;
          assert.deepEqual(retainedPeriod, [{ id: nativePeriodId, code: firstNativePeriod.code, start: firstNativePeriod.start,
            end: firstNativePeriod.end, basis: firstNativePeriod.basis, currency: firstNativePeriod.currency, status: 'DRAFT', revision: '1' }]);
          const nativePeriodRow = await db.nativeBookkeepingPeriod.findUniqueOrThrow({ where: { id: nativePeriodId } });
          assert.deepEqual([nativePeriodRow.id, nativePeriodRow.firmId, nativePeriodRow.clientId], [nativePeriodId, firmId, nativeClient]);
          assert.equal((await ledgerWorkspace()).nativeBookkeepingSetup.periodSetup.canDraft, true);
          assert.deepEqual((await ledgerWorkspace()).periods, []);
          assert.equal(await db.clientReportingPeriod.count({ where: { firmId, clientId: nativeClient } }), 0);
          await failure(await nativeLedger('/periods/' + nativePeriodId + '/evidence/trial-balances', undefined, roleWriter, ledgerOrigin + '/api/ui/accounting'), 403, 'scope.denied');
          await failure(await createNativePeriod(), 400, 'idempotency.conflict');
          // 134: real first-period opening, independent approval and ledger provenance.
          const openingOrigin = await nativeListener();
          const openingCall = (path = '', body?: object, auth = roleWriter) =>
            roleCall(path, body, auth, openingOrigin + '/api/ui/' + accountingPath);
          const openingPath = '/operational-opening-balances';
          const openingDetail = openingPath + '/' + nativePeriodId;
          const openingLedger = '/operational-ledger?periodId=' + nativePeriodId + '&page=0&pageSize=100&includeZeroAccounts=false';
          const openingInput = { periodId: nativePeriodId, periodRevision: '1', asOfDate: firstNativePeriod.start, currency: 'QAR',
            evidenceReference: 'Reviewed synthetic opening worksheet', evidenceSha256: 'b'.repeat(64), reviewed: true, openItems: [],
            lines: [{ accountCode: '101', debit: '10.000001', credit: '0.000000' },
              { accountCode: '301', debit: '0.000000', credit: '10.000001' }] };
          const prepareOpening = (extra: object = {}, auth = roleWriter) => openingCall(openingPath, { ...openingInput, ...extra }, auth);
          await failure(await prepareOpening(), 403, 'scope.denied');
          const openPrepare = await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_OPENING_PREPARE');
          const openApprove = await roleGrant(roleReviewer, 'NATIVE_OPERATIONAL_OPENING_APPROVE');
          const openSetup = (await nativeOkay(await openingCall())).nativeBookkeepingSetup.openingSetup;
          assert.deepEqual([openSetup.period.id, openSetup.canPrepare, openSetup.canApprove], [nativePeriodId, !browserPosted, false]);
          const openMissing = await openingCall(openingDetail);
          assert.equal(openMissing.status, 200);
          assert.equal(await openMissing.text(), '');
          await failure(await openingCall(openingPath + '/' + randomUUID()), 403, 'scope.denied');
          if (!browserPosted) {
            await failure(await prepareOpening({lines:[{...openingInput.lines[0],accountCode:'111'},openingInput.lines[1]]}),400,'gate.blocked');
            await failure(await prepareOpening({lines:[openingInput.lines[0],{...openingInput.lines[1],accountCode:'211'}]}),400,'gate.blocked');
            // AC-18: an unbalanced opening is refused before anything is saved.
            await failure(await prepareOpening({lines:[openingInput.lines[0],{...openingInput.lines[1],credit:'10.000000'}]}),400,'mapping.invalid');
            assert.equal(await db.nativeOperationalOpeningBalance.count({ where: { firmId, clientId: nativeClient } }), 0);
          }
          let openingApprovedForLedger = false;
          if (browserPosted) {
            await failure(await prepareOpening(), 400, 'gate.blocked');
          } else {
            if (process.env['RUN_NATIVE_OPENING_BALANCES_BROWSER'] === '1') {
              await new Promise<void>((done, reject) => {
                const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
                  env: { ...process.env, NATIVE_OPENING_BALANCES_ORIGIN: openingOrigin, NATIVE_OPENING_BALANCES_CLIENT_ID: nativeClient,
                    NATIVE_OPENING_BALANCES_CLIENT_NAME: nativeClientName, NATIVE_OPENING_BALANCES_PERIOD_ID: nativePeriodId,
                    NATIVE_OPENING_BALANCES_STAFF_COOKIE: cookie.split(';')[0], NATIVE_OPENING_BALANCES_REVIEWER_COOKIE: roleReviewerCookie },
                  stdio: 'inherit',
                });
                child.once('error', reject);
                child.once('exit', code => code === 0 ? done() : reject(new Error('Native opening balance browser verification failed.')));
              });
            } else {
              await failure(await prepareOpening({ asOfDate: '2026-01-02' }), 400, 'revision.stale');
              await failure(await prepareOpening({ currency: 'USD' }), 400, 'revision.stale');
              await failure(await prepareOpening({ periodRevision: '2' }), 400, 'revision.stale');
              for (const [lines, openItems] of [
                [[{ ...openingInput.lines[0], debit: '10.0000001' }, openingInput.lines[1]], []],
                [[{ ...openingInput.lines[0], debit: '10.000002' }, openingInput.lines[1]], []],
                [[openingInput.lines[0], { ...openingInput.lines[1], accountCode: '101' }], []],
                [[{ ...openingInput.lines[0], accountCode: '510' }, openingInput.lines[1]], []],
                [openingInput.lines, [{ role: 'AR' }]],
              ]) await failure(await prepareOpening({ lines, openItems }), 400, 'mapping.invalid');
              const prepared = await nativeOkay(await prepareOpening());
              const pendingOpening = await nativeOkay(await openingCall(openingDetail));
              assert.deepEqual([pendingOpening.id, pendingOpening.periodId, pendingOpening.createdByUserId, pendingOpening.approvedByUserId],
                [prepared.id, nativePeriodId, fixtureUser, null]);
              await failure(await openingCall(openingLedger), 400, 'gate.blocked');
              const approvePath = openingPath + '/' + prepared.id + '/approve';
              const approveBody = { periodRevision: '1', manifestSha256: pendingOpening.manifestSha256, reviewed: true };
              const ownOpeningApproval = await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_OPENING_APPROVE');
              await failure(await openingCall(approvePath, approveBody), 403, 'scope.denied');
              await db.roleGrant.update({ where: { id: ownOpeningApproval.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
              await failure(await openingCall(approvePath, { ...approveBody, manifestSha256: '0'.repeat(64) }, roleReader), 400, 'revision.stale');
              await noContent(await openingCall(approvePath, approveBody, roleReader));
              await failure(await openingCall(approvePath, approveBody, roleReader), 403, 'scope.denied');
            }
            const approvedOpening = await nativeOkay(await openingCall(openingDetail));
            assert.equal(approvedOpening.approvedByUserId, roleReviewer);
            assert.deepEqual(approvedOpening.lines.map((line: { accountCode: string; debit: string; credit: string }) =>
              [line.accountCode, line.debit, line.credit]), [['101', '10.000001', '0.000000'], ['301', '0.000000', '10.000001']]);
            const withOpening = await nativeOkay(await openingCall(openingLedger));
            assert.deepEqual([withOpening.postingSnapshotThrough, withOpening.periodTotalEntries, withOpening.trialBalance.source,
              withOpening.trialBalance.openingDebit, withOpening.trialBalance.openingCredit],
            ['1', 0, 'NATIVE_POSTED_ACTIVITY_WITH_REVIEWED_OPENING', '10.000001', '10.000001']);
            const priorToken = await nativeOkay(await openingCall(openingLedger + '&postingSnapshotThrough=0'));
            assert.deepEqual([priorToken.postingSnapshotThrough, priorToken.entries, priorToken.trialBalance.rows], ['0', [], []]);
            openingApprovedForLedger = true;
          }
          await db.roleGrant.update({ where: { id: openPrepare.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await db.roleGrant.update({ where: { id: openApprove.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          const journal = { periodId: nativePeriodId, acceptanceDecisionId: mandate.id,
            journalNumber: 'NATIVE-HTTP-001', description: 'Synthetic accounting draft', postingDate: '2026-06-30', reviewed: true, lines: [
              { accountCode: '510', description: 'Reviewed debit', debit: '12.345678', credit: '0.000000' },
              { accountCode: '410', description: 'Reviewed credit', debit: '0.000000', credit: '12.345678' },
            ] };
          const writeNativeJournal = (extra: object = {}, auth = roleWriter, base = ledgerBase) => nativeLedger(journalPath, { ...journal, ...extra }, auth, base);
          await failure(await writeNativeJournal({}, roleReader), 403, 'scope.denied');
          await failure(await writeNativeJournal({ reviewed: false }), 400, 'request.invalid');
          await failure(await writeNativeJournal({ periodId: randomUUID() }), 403, 'scope.denied');
          await failure(await writeNativeJournal({ acceptanceDecisionId: randomUUID() }), 400, 'revision.stale');
          await failure(await writeNativeJournal({ postingDate: '2027-01-01' }), 400, 'gate.blocked');
          await failure(await writeNativeJournal({ lines: [{ ...journal.lines[0], credit: '1.000000' }, journal.lines[1]] }), 400, 'mapping.invalid');
          await failure(await writeNativeJournal({ lines: [{ ...journal.lines[0], debit: '12.3456789' }, journal.lines[1]] }), 400, 'mapping.invalid');
          await failure(await writeNativeJournal({ lines: [{ ...journal.lines[0], accountCode: '400' }, journal.lines[1]] }), 400, 'mapping.invalid');
          await failure(await writeNativeJournal({lines:[{...journal.lines[0],accountCode:'111'},journal.lines[1]]}),400,'gate.blocked');
          await failure(await writeNativeJournal({lines:[journal.lines[0],{...journal.lines[1],accountCode:'211'}]}),400,'gate.blocked');
          const created = await nativeOkay(await writeNativeJournal());
          assert.match(created.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
          await failure(await writeNativeJournal(), 400, 'idempotency.conflict');
          const journalDetailPath = journalPath + '/' + created.id;
          await failure(await nativeLedger(journalDetailPath, undefined, roleWriter, ledgerBase.replace(nativeClient, randomUUID())), 403, 'scope.denied');
          const nativeDetail = await nativeOkay(await nativeLedger(journalDetailPath));
          assert.deepEqual([nativeDetail.nativeDraftOnly, nativeDetail.nativeJournalReview, nativeDetail.canDraft], [false, true, true]);
          const journalRow = await db.nativeOperationalJournalDraft.findUniqueOrThrow({ where: { id: created.id } });
          assert.deepEqual([journalRow.id, journalRow.firmId, journalRow.clientId], [created.id, firmId, nativeClient]);
          assert.equal(await db.nativeOperationalJournalDraftLine.count({ where: { firmId, clientId: nativeClient } }), reversalSaved ? 6 : browserDraftAlreadySaved ? 4 : 2);
          assert.deepEqual([nativeDetail.id, nativeDetail.clientId, nativeDetail.periodId, nativeDetail.journalNumber, nativeDetail.postingDate, nativeDetail.currency,
            nativeDetail.status, nativeDetail.revision, nativeDetail.createdByUserId, nativeDetail.postedAt, nativeDetail.postedByUserId, nativeDetail.decisions],
          [created.id, nativeClient, nativePeriodId, journal.journalNumber, journal.postingDate, 'QAR', 'DRAFT', '1', fixtureUser, null, null, []]);
          assert.deepEqual(nativeDetail.lines.map((x: { lineNumber: number; accountCode: string; accountId: string; debit: string; credit: string }) =>
            [x.lineNumber, x.accountId, x.accountCode, x.debit, x.credit]), [
            [1, accountId('510'), '510', '12.345678', '0.000000'], [2, accountId('410'), '410', '0.000000', '12.345678'],
          ]);
          const list = await nativeOkay(await nativeLedger(journalPath + '?periodId=' + nativePeriodId + '&status=DRAFT&page=0&pageSize=25'));
          assert.deepEqual([list.clientId, list.periodId, list.status, list.page, list.pageSize, list.bookkeepingActive, list.totalJournals],
            [nativeClient, nativePeriodId, 'DRAFT', 0, 25, true, (reversalSaved && !reversalPosted) || browserDraftAlreadySaved && !browserPosted && (process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_REVIEW_BROWSER'] !== '1' || process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_REWORK_BROWSER'] === '1') ? 2 : 1]);
          assert.deepEqual([list.nativeDraftOnly, list.nativeJournalReview, list.canDraft], [false, true, true]);
          assert.ok(list.journals.some((x: { id: string; revision: string }) => x.id === created.id && x.revision === '1'));
          const posted = await nativeOkay(await nativeLedger(journalPath + '?periodId=' + nativePeriodId + '&status=POSTED&page=0&pageSize=25'));
          assert.deepEqual([posted.totalJournals, posted.journals.length], reversalPosted ? [2, 2] : browserPosted ? [1, 1] : [0, 0]);

          // 130: original submit/return routes retain exact rev2 evidence, without posting to any ledger.
          const journalPreview = (auth = roleWriter, base = ledgerBase) =>
            nativeLedger(journalDetailPath + '/preview', undefined, auth, base);
          const journalSnapshots = () => nativeLedger(journalDetailPath + '/snapshots').then(nativeOkay);
          const explicitlyReviewed = { reviewed: true };
          const submitDraft = (revision: string, previewDigest: string, auth = roleWriter, reviewed = true) =>
            nativeLedger(journalDetailPath + '/submit', { revision, previewDigest, reviewed }, auth);
          const returnDraft = (revision: string, reason: string, auth = roleReader) =>
            nativeLedger(journalDetailPath + '/return', { ...explicitlyReviewed, revision, reason }, auth);
          const authorViewBefore = await nativeOkay(await nativeLedger(journalDetailPath));
          assert.deepEqual([authorViewBefore.nativeDraftOnly, authorViewBefore.nativeJournalReview, authorViewBefore.canDraft,
            authorViewBefore.canReview, authorViewBefore.canSubmit, authorViewBefore.canReturn], [false, true, true, false, true, false]);
          assert.deepEqual(await journalSnapshots(), []);
          await failure(await journalPreview(roleWriter, ledgerBase.replace(nativeClient, randomUUID())), 403, 'scope.denied');
          const preview = await nativeOkay(await journalPreview());
          assert.deepEqual([preview.journalId, preview.clientId, preview.periodId, preview.currency, preview.status, preview.revision,
            preview.totalDebit, preview.totalCredit], [created.id, nativeClient, nativePeriodId, 'QAR', 'DRAFT', '1', '12.345678', '12.345678']);
          assert.deepEqual(preview.lines, authorViewBefore.lines);
          assert.match(preview.digest, /^[a-f0-9]{64}$/);
          assert.equal((await nativeOkay(await journalPreview())).digest, preview.digest);
          await failure(await submitDraft('1', preview.digest, roleReader), 403, 'scope.denied');
          await failure(await submitDraft('1', preview.digest, roleWriter, false), 400, 'request.invalid');
          await failure(await submitDraft('1', '0'.repeat(64)), 400, 'revision.stale');
          await failure(await submitDraft('2', preview.digest), 400, 'revision.stale');
          assert.equal(await db.nativeOperationalJournalTransition.count({ where: { journalId: created.id } }), 0);
          const attempts = await Promise.all([submitDraft('1', preview.digest), submitDraft('1', preview.digest)]);
          const won = attempts.find(x => x.ok)!;
          assert.equal(attempts.filter(x => x.ok).length, 1);
          assert.deepEqual(await nativeOkay(won), { accepted: true });
          await failure(attempts.find(x => !x.ok)!, 400, 'revision.stale');
          const submitted = await nativeOkay(await nativeLedger(journalDetailPath, undefined, roleReader));
          assert.deepEqual([submitted.status, submitted.revision, submitted.nativeJournalReview, submitted.canDraft,
            submitted.canReview, submitted.canSubmit, submitted.canReturn], ['SUBMITTED', '2', true, false, true, false, true]);
          const submittedList = await nativeOkay(await nativeLedger(journalPath + '?periodId=' + nativePeriodId + '&status=SUBMITTED&page=0&pageSize=25'));
          assert.deepEqual(submittedList.journals.map((x: { id: string; revision: string }) => [x.id, x.revision]), [[created.id, '2']]);
          const snapshots = await journalSnapshots();
          assert.equal(snapshots.length, 1);
          assert.deepEqual([snapshots[0].journalId, snapshots[0].clientId, snapshots[0].revision, snapshots[0].currency,
            snapshots[0].journalNumber, snapshots[0].lines], [created.id, nativeClient, '2', 'QAR', journal.journalNumber, preview.lines]);
          assert.match(snapshots[0].capturedAt, /^\d{4}-\d\d-\d\dT/);
          const reason = 'Return for independent synthetic supporting evidence';
          const ownReviewPower = await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_JOURNAL_REVIEW');
          await failure(await returnDraft('2', reason, roleWriter), 403, 'scope.denied');
          await db.roleGrant.update({ where: { id: ownReviewPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await failure(await returnDraft('1', reason), 400, 'revision.stale');
          assert.deepEqual(await nativeOkay(await returnDraft('2', reason)), { returned: true });
          const returned = await nativeOkay(await nativeLedger(journalDetailPath));
          assert.deepEqual([returned.status, returned.revision, returned.canSubmit, returned.canReturn, returned.postedAt, returned.postedByUserId],
            ['RETURNED', '3', true, false, null, null]);
          assert.equal(returned.decisions.length, 1);
          assert.deepEqual([returned.decisions[0].decision, returned.decisions[0].revision, returned.decisions[0].reason,
            returned.decisions[0].actorUserId], ['RETURN', '2', reason, roleReviewer]);
          assert.deepEqual(await journalSnapshots(), snapshots);
          const transitions = await db.nativeOperationalJournalTransition.findMany({ where: { journalId: created.id }, orderBy: { resultRevision: 'asc' } });
          assert.deepEqual(transitions.map(x => [x.action, x.actorId, x.sourceStatus, x.sourceRevision, x.status, x.resultRevision,
            x.previewDigest, x.reason]), [
            ['SUBMIT', fixtureUser, 'DRAFT', 1n, 'SUBMITTED', 2n, preview.digest, null],
            ['RETURN', roleReviewer, 'SUBMITTED', 2n, 'RETURNED', 3n, null, reason],
          ]);
          assert.ok(transitions[0]!.snapshot);
          assert.equal(transitions[1]!.snapshot, null);
          assert.deepEqual(await db.nativeOperationalJournalDraft.findUniqueOrThrow({ where: { id: created.id } }), journalRow);

          // 131: edit and rework retain immutable origin / prior submitted evidence.
          const reworkDraft = (action: 'edit' | 'rework', body: object, auth = roleWriter) =>
            nativeLedger(journalDetailPath + '/' + action, body, auth);
          const corrections = {
            revision: '3', description: 'Corrected synthetic supporting evidence', postingDate: '2026-06-29', reviewed: true,
            lines: [{ ...journal.lines[0], debit: '22.345678' }, { ...journal.lines[1], credit: '22.345678' }],
          };
          const beforeRework = await nativeOkay(await nativeLedger(journalDetailPath));
          assert.deepEqual([beforeRework.canEdit, beforeRework.canRework], [false, true]);
          await failure(await reworkDraft('rework', corrections, roleReader), 403, 'scope.denied');
          await failure(await reworkDraft('edit', corrections), 400, 'revision.stale');
          await failure(await reworkDraft('rework', { ...corrections, revision: '2' }), 400, 'revision.stale');
          await failure(await reworkDraft('rework', { ...corrections, reviewed: false }), 400, 'request.invalid');
          await failure(await reworkDraft('rework', { ...corrections, postingDate: '2027-01-01' }), 400, 'gate.blocked');
          assert.deepEqual(await nativeOkay(await reworkDraft('rework', corrections)), { id: created.id });
          await failure(await reworkDraft('rework', corrections), 400, 'revision.stale');
          const reworked = await nativeOkay(await nativeLedger(journalDetailPath));
          assert.deepEqual([reworked.status, reworked.revision, reworked.journalNumber, reworked.periodId, reworked.createdByUserId,
            reworked.postingDate, reworked.description, reworked.canEdit, reworked.canRework],
          ['DRAFT', '4', journal.journalNumber, nativePeriodId, fixtureUser, corrections.postingDate, corrections.description, true, false]);
          assert.deepEqual(reworked.lines.map((x: { debit: string; credit: string }) => [x.debit, x.credit]),
            [['22.345678', '0.000000'], ['0.000000', '22.345678']]);
          assert.deepEqual(await journalSnapshots(), snapshots);
          const previewAfterRework = await nativeOkay(await journalPreview());
          assert.equal(previewAfterRework.revision, '4');
          assert.notEqual(previewAfterRework.digest, preview.digest);
          const edits = { ...corrections, revision: '4', description: 'Corrected and finalized synthetic draft', postingDate: '2026-06-28',
            lines: [{ ...journal.lines[0], debit: '32.345678' }, { ...journal.lines[1], credit: '32.345678' }] };
          await failure(await reworkDraft('edit', { ...edits, lines: [{ ...edits.lines[0], accountCode: '400' }, edits.lines[1]] }), 400, 'mapping.invalid');
          const editsRace = await Promise.all([reworkDraft('edit', edits), reworkDraft('edit', edits)]);
          assert.equal(editsRace.filter(x => x.ok).length, 1);
          assert.deepEqual(await nativeOkay(editsRace.find(x => x.ok)!), { id: created.id });
          await failure(editsRace.find(x => !x.ok)!, 400, 'revision.stale');
          const previewAfterEdit = await nativeOkay(await journalPreview());
          assert.deepEqual([previewAfterEdit.status, previewAfterEdit.revision, previewAfterEdit.totalDebit, previewAfterEdit.totalCredit],
            ['DRAFT', '5', '32.345678', '32.345678']);
          assert.notEqual(previewAfterEdit.digest, previewAfterRework.digest);
          await failure(await submitDraft('5', previewAfterRework.digest), 400, 'revision.stale');
          assert.deepEqual(await journalSnapshots(), snapshots);
          assert.deepEqual(await nativeOkay(await submitDraft('5', previewAfterEdit.digest)), { accepted: true });
          const resubmitted = await nativeOkay(await nativeLedger(journalDetailPath));
          assert.deepEqual([resubmitted.status, resubmitted.revision, resubmitted.postingDate, resubmitted.description,
            resubmitted.canEdit, resubmitted.canRework, resubmitted.postedAt],
          ['SUBMITTED', '6', edits.postingDate, edits.description, false, false, null]);
          const history = await journalSnapshots();
          assert.deepEqual(history[0], snapshots[0]);
          assert.equal(history.length, 2);
          assert.deepEqual([history[1].revision, history[1].postingDate, history[1].description, history[1].lines],
            ['6', edits.postingDate, edits.description, previewAfterEdit.lines]);
          const reworks = await db.nativeOperationalJournalTransition.findMany({ where: { journalId: created.id }, orderBy: { resultRevision: 'asc' } });
          assert.deepEqual(reworks.map(x => [x.action, x.resultRevision, !!x.snapshot, !!x.content]),
            [['SUBMIT', 2n, true, false], ['RETURN', 3n, false, false], ['REWORK', 4n, false, true], ['EDIT', 5n, false, true], ['SUBMIT', 6n, true, false]]);
          assert.deepEqual(await db.nativeOperationalJournalDraft.findUniqueOrThrow({ where: { id: created.id } }), journalRow);

          // 132: independent real post, actor-private receipt and exact manual-only native ledger.
          const postDraft = (body: object, auth = roleReader, base = ledgerBase) =>
            nativeLedger(journalDetailPath + '/post', body, auth, base);
          const postingReceipt = (commandId: string, auth = roleReader, base = ledgerBase) =>
            nativeLedger('/operational-posting-receipts/' + commandId, undefined, auth, base);
          const nativeManualLedger = (auth = roleWriter, extra = '', targetPeriod = nativePeriodId) => nativeLedger(
            '/operational-ledger?periodId=' + targetPeriod + '&page=0&pageSize=100&includeZeroAccounts=false' + extra,
            undefined, auth);
          const postReason = 'Independently approved synthetic manual operational journal';
          const pendingPost = { revision: '6', reason: postReason, reviewed: true, previewDigest: '0'.repeat(64), commandId: randomUUID() };
          const reviewerPreview = await nativeOkay(await journalPreview(roleReader));
          const authorPreviewBeforePost = await nativeOkay(await journalPreview(roleWriter));
          assert.deepEqual([reviewerPreview.status, reviewerPreview.revision, reviewerPreview.totalDebit, reviewerPreview.totalCredit],
            ['SUBMITTED', '6', '32.345678', '32.345678']);
          assert.notEqual(reviewerPreview.digest, authorPreviewBeforePost.digest);
          assert.deepEqual(reviewerPreview.lines, history[1].lines);
          assert.equal((await nativeOkay(await nativeLedger(journalDetailPath, undefined, roleReader))).canPost, false);
          await failure(await postDraft({ ...pendingPost, previewDigest: reviewerPreview.digest }), 403, 'scope.denied');
          const nativePostingPower = await roleGrant(roleReviewer, 'NATIVE_OPERATIONAL_JOURNAL_POST');
          const readyToPost = await nativeOkay(await nativeLedger(journalDetailPath, undefined, roleReader));
          assert.deepEqual([readyToPost.nativePosting, readyToPost.canPost], [true, true]);
          assert.deepEqual([(await ledgerWorkspace()).nativeBookkeepingSetup.periodSetup.nativePosting,
            (await ledgerWorkspace()).nativeBookkeepingSetup.periodSetup.canReadLedger], [true, true]);
          await failure(await postingReceipt(randomUUID()), 404, 'command.receipt-not-found');
          await failure(await postDraft({ ...pendingPost, previewDigest: reviewerPreview.digest, reviewed: false }), 400, 'request.invalid');
          await failure(await postDraft({ ...pendingPost, previewDigest: authorPreviewBeforePost.digest }), 400, 'revision.stale');
          await failure(await postDraft({ ...pendingPost, previewDigest: reviewerPreview.digest, revision: '5' }), 400, 'revision.stale');
          const ownNativeReviewPower = await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_JOURNAL_REVIEW');
          const ownNativePostPower = await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_JOURNAL_POST');
          await failure(await postDraft({ ...pendingPost, previewDigest: authorPreviewBeforePost.digest }, roleWriter), 403, 'scope.denied');
          const ledgerBeforePost = await nativeOkay(await nativeManualLedger());
          assert.equal(ledgerBeforePost.nativeManualLedger, true);
          assert.ok(!ledgerBeforePost.entries.some((entry: { journalId: string }) => entry.journalId === created.id));
          const nonNativeBefore = await Promise.all([
            db.clientReportingPeriod.count({ where: { firmId, clientId: nativeClient } }),
            db.periodDataset.count({ where: { firmId, clientId: nativeClient } }),
            db.clientLedgerBatch.count({ where: { firmId, clientId: nativeClient } }),
            db.practiceJournal.count({ where: { firmId } }),
          ]);
          const exactPost = { ...pendingPost, previewDigest: reviewerPreview.digest };
          const competingPost = { ...exactPost, commandId: randomUUID() };
          const postingAttempts = await Promise.all([postDraft(exactPost), postDraft(competingPost)]);
          assert.equal(postingAttempts.filter(x => x.ok).length, 1);
          const postingWinner = postingAttempts[0]!.ok ? exactPost : competingPost;
          const lost = postingAttempts[0]!.ok ? competingPost : exactPost;
          const committedNativePost = await nativeOkay(postingAttempts.find(x => x.ok)!);
          await failure(postingAttempts.find(x => !x.ok)!, 400, 'idempotency.conflict');
          assert.deepEqual([committedNativePost.commandId, committedNativePost.clientId, committedNativePost.journalId,
            committedNativePost.actorUserId, committedNativePost.submittedRevision, committedNativePost.postedRevision,
            committedNativePost.previewDigest, committedNativePost.status, committedNativePost.invoiceOrigin],
          [postingWinner.commandId, nativeClient, created.id, roleReviewer, '6', '7', postingWinner.previewDigest, 'POSTED', null]);
          assert.match(committedNativePost.intentHash, /^[a-f0-9]{64}$/);
          assert.match(committedNativePost.recordedAt, /^\d{4}-\d\d-\d\dT/);
          assert.deepEqual(await nativeOkay(await postDraft(postingWinner)), committedNativePost);
          assert.deepEqual(await nativeOkay(await postingReceipt(postingWinner.commandId)), committedNativePost);
          await failure(await postingReceipt(lost.commandId), 404, 'command.receipt-not-found');
          await failure(await postingReceipt(postingWinner.commandId, roleWriter), 404, 'command.receipt-not-found');
          await failure(await postingReceipt(postingWinner.commandId, roleReader, ledgerBase.replace(nativeClient, randomUUID())), 403, 'scope.denied');
          await failure(await postDraft({ ...postingWinner, reason: postReason + ' changed' }), 400, 'idempotency.conflict');
          await db.roleGrant.update({ where: { id: ownNativePostPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await db.roleGrant.update({ where: { id: ownNativeReviewPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          const postedDetail = await nativeOkay(await nativeLedger(journalDetailPath, undefined, roleReader));
          assert.deepEqual([postedDetail.status, postedDetail.revision, postedDetail.postedByUserId, postedDetail.postedAt,
            postedDetail.canPost, postedDetail.canReturn, postedDetail.canEdit, postedDetail.canRework],
          ['POSTED', '7', roleReviewer, committedNativePost.recordedAt, false, false, false, false]);
          assert.deepEqual(postedDetail.lines, history[1].lines);
          const lastDecision = postedDetail.decisions.at(-1);
          assert.deepEqual([lastDecision.decision, lastDecision.revision, lastDecision.reason, lastDecision.actorUserId],
            ['APPROVE', '6', postingWinner.reason, roleReviewer]);
          assert.deepEqual(await journalSnapshots(), history);
          const postedList = await nativeOkay(await nativeLedger(journalPath + '?periodId=' + nativePeriodId + '&status=POSTED&page=0&pageSize=25'));
          assert.equal(postedList.nativePosting, true);
          assert.equal(postedList.journals.filter((j: { id: string; revision: string }) => j.id === created.id && j.revision === '7').length, 1);
          const ledgerAfterPost = await nativeOkay(await nativeManualLedger(roleReader));
          assert.deepEqual([ledgerAfterPost.nativeManualLedger, ledgerAfterPost.clientId, ledgerAfterPost.periodId, ledgerAfterPost.currency],
            [true, nativeClient, nativePeriodId, 'QAR']);
          const postingHighWater = (BigInt(ledgerBeforePost.postingSnapshotThrough) + 1n).toString();
          assert.equal(ledgerAfterPost.postingSnapshotThrough, postingHighWater);
          const rawPostingSequence = (BigInt(postingHighWater) - (openingApprovedForLedger ? 1n : 0n)).toString();
          assert.equal(ledgerAfterPost.periodTotalEntries, ledgerBeforePost.periodTotalEntries + 2);
          assert.deepEqual(ledgerAfterPost.entries.filter((x: { journalId: string }) => x.journalId === created.id)
            .map((x: { lineNumber: number; postingDate: string; debit: string; credit: string }) => [x.lineNumber, x.postingDate, x.debit, x.credit]),
          [[1, edits.postingDate, '32.345678', '0.000000'], [2, edits.postingDate, '0.000000', '32.345678']]);
          const pinnedEarlier = await nativeOkay(await nativeManualLedger(roleReader, '&postingSnapshotThrough=' + ledgerBeforePost.postingSnapshotThrough));
          assert.ok(!pinnedEarlier.entries.some((entry: { journalId: string }) => entry.journalId === created.id));
          await failure(await nativeManualLedger(roleReader, '', randomUUID()), 403, 'scope.denied');
          const persistedSigned = await db.$queryRaw<{ lineNumber: number; debit: string; credit: string; signed: string; sequence: string }[]>`
            SELECT "lineNumber", debit::text, credit::text, "signedAmount"::text AS signed, "postingSequence"::text AS sequence
            FROM "NativeOperationalPostedLedgerLine" WHERE "firmId"=${firmId}::uuid AND "clientId"=${nativeClient}::uuid
              AND "periodId"=${nativePeriodId}::uuid AND "journalId"=${created.id}::uuid ORDER BY "lineNumber"`;
          assert.deepEqual(persistedSigned, [
            { lineNumber: 1, debit: '32.345678', credit: '0.000000', signed: '32.345678', sequence: rawPostingSequence },
            { lineNumber: 2, debit: '0.000000', credit: '32.345678', signed: '-32.345678', sequence: rawPostingSequence },
          ]);
          const retainedPostingRows = await db.nativeOperationalJournalTransition.findMany({ where: { journalId: created.id, action: 'POST' } });
          assert.equal(retainedPostingRows.length, 1);
          const retainedPost = retainedPostingRows[0]!;
          assert.deepEqual([retainedPost.commandId, retainedPost.intentHash, retainedPost.sourceRevision, retainedPost.resultRevision, retainedPost.postingSequence],
            [postingWinner.commandId, committedNativePost.intentHash, 6n, 7n, BigInt(rawPostingSequence)]);
          assert.ok(retainedPost.ledgerSnapshot);
          assert.equal(retainedPost.snapshot, null);
          await assert.rejects(db.nativeOperationalJournalTransition.update({ where: { id: retainedPost.id }, data: { ledgerSnapshot: { forged: true } } }));
          await assert.rejects(db.nativeOperationalJournalTransition.update({ where: { id: reworks[4]!.id }, data: { snapshot: { forged: true } } }));
          await assert.rejects(db.nativeOperationalJournalTransition.delete({ where: { id: retainedPost.id } }));
          await assert.rejects(db.nativeOperationalJournalDraft.delete({ where: { id: created.id } }));
          assert.deepEqual(await db.nativeOperationalJournalDraft.findUniqueOrThrow({ where: { id: created.id } }), journalRow);
          assert.deepEqual(await journalSnapshots(), history);
          assert.deepEqual(await Promise.all([
            db.clientReportingPeriod.count({ where: { firmId, clientId: nativeClient } }),
            db.periodDataset.count({ where: { firmId, clientId: nativeClient } }),
            db.clientLedgerBatch.count({ where: { firmId, clientId: nativeClient } }),
            db.practiceJournal.count({ where: { firmId } }),
          ]), nonNativeBefore);
          // 133: exact opposite source moves only on independent reversal posting.
          const currentOriginal = await nativeOkay(await nativeLedger(journalDetailPath));
          assert.equal(currentOriginal.status, 'POSTED');
          const originalLineAmounts = currentOriginal.lines.map((x: { accountId:string; debit:string; credit:string }) =>
            [x.accountId, x.debit, x.credit]);
          const reversalInput = { revision: currentOriginal.revision, periodId: nativePeriodId, journalNumber: 'NATIVE-HTTP-REV-001',
            postingDate: '2026-07-01', reason: 'Independent synthetic correction', evidenceReference: 'SYNTHETIC-REV-1', reviewed: true };
          const requestReversal = (opts: object = {}, auth = roleWriter, originalPath = journalDetailPath) =>
            nativeLedger(originalPath + '/reversal', { ...reversalInput, ...opts }, auth);
          const signedLedgerPath = '/operational-ledger?periodId=' + nativePeriodId + '&page=0&pageSize=100';
          const historicalLedger = await nativeOkay(await nativeLedger(signedLedgerPath));
          const historicalQuery = signedLedgerPath + '&postingSnapshotThrough=' + historicalLedger.postingSnapshotThrough;
          await failure(await requestReversal(), 403, 'scope.denied');
          const reversalPower = await roleGrant(fixtureUser, 'NATIVE_OPERATIONAL_JOURNAL_REVERSE');
          await failure(await requestReversal({ revision: '1' }), 400, 'revision.stale');
          await failure(await requestReversal({ periodId: randomUUID() }), 403, 'scope.denied');
          await failure(await requestReversal({ postingDate: '2027-01-01' }), 400, 'gate.blocked');
          const reversal = await nativeOkay(await requestReversal());
          assert.notEqual(reversal.id, created.id);
          assert.deepEqual(await nativeOkay(await requestReversal()), reversal);
          await failure(await requestReversal({ evidenceReference: 'SYNTHETIC-REV-DIFFERENT' }), 400, 'idempotency.conflict');
          const reversalPath = journalPath + '/' + reversal.id;
          const reversalDraft = await nativeOkay(await nativeLedger(reversalPath));
          assert.deepEqual([reversalDraft.status, reversalDraft.revision, reversalDraft.reversalOf.originalJournalId], ['DRAFT','1',created.id]);
          assert.deepEqual(reversalDraft.lines.map((x: { accountId:string; debit:string; credit:string }) => [x.accountId,x.debit,x.credit]),
            originalLineAmounts.map(([accountId,debit,credit]: string[]) => [accountId,credit,debit]));
          assert.equal((await nativeOkay(await nativeLedger(journalDetailPath))).reversedBy.reversalJournalId, reversal.id);
          assert.deepEqual(await nativeOkay(await nativeLedger(historicalQuery)), historicalLedger);
          assert.deepEqual((await nativeOkay(await nativeLedger(signedLedgerPath + '&sourceType=REVERSAL'))).entries,
            historicalLedger.entries.filter((row: { reversesJournalId: string | null }) => !!row.reversesJournalId));
          assert.deepEqual([reversalDraft.canEdit, reversalDraft.canRework, reversalDraft.canSubmit], [false, false, true]);
          await failure(await nativeLedger(reversalPath + '/edit', { ...edits, revision: '1' }), 400, 'gate.blocked');
          const reversalPreview = await nativeOkay(await nativeLedger(reversalPath + '/preview'));
          assert.deepEqual(await nativeOkay(await nativeLedger(reversalPath + '/submit',
            { revision: '1', previewDigest: reversalPreview.digest, reviewed: true })), { accepted: true });
          const reversalApprovalPreview = await nativeOkay(await nativeLedger(reversalPath + '/preview', undefined, roleReader));
          const reversePostBody = { commandId: randomUUID(), revision: '2', reviewed: true, previewDigest: reversalApprovalPreview.digest,
            reason: 'Independently verified exact opposite posting' };
          await failure(await nativeLedger(reversalPath + '/post', reversePostBody), 403, 'scope.denied');
          await nativeOkay(await nativeLedger(reversalPath + '/post', reversePostBody, roleReader));
          const postedReversal = await nativeOkay(await nativeLedger(reversalPath));
          assert.deepEqual([postedReversal.status, postedReversal.revision], ['POSTED','3']);
          await failure(await requestReversal({ revision: '3', journalNumber: 'NESTED-REVERSAL' }, roleWriter, reversalPath), 400, 'gate.blocked');
          const sameSnapshot = await nativeOkay(await nativeLedger(historicalQuery));
          assert.deepEqual(sameSnapshot, historicalLedger);
          const currentLedger = await nativeOkay(await nativeLedger(signedLedgerPath));
          const originalPostedLines = currentLedger.entries.filter((x: { journalId:string }) => x.journalId === created.id);
          const reversalPostedLines = currentLedger.entries.filter((x: { journalId:string }) => x.journalId === reversal.id);
          assert.equal(originalPostedLines.length, originalLineAmounts.length);
          assert.equal(reversalPostedLines.length, originalLineAmounts.length);
          assert.ok(originalPostedLines.every((x: { reversedByJournalId:string; reversedByStatus:string }) =>
            x.reversedByJournalId === reversal.id && x.reversedByStatus === 'POSTED'));
          assert.ok(reversalPostedLines.every((x: { reversesJournalId:string }) => x.reversesJournalId === created.id));
          const onlyReversals = await nativeOkay(await nativeLedger(signedLedgerPath + '&sourceType=REVERSAL'));
          assert.deepEqual(onlyReversals.entries, currentLedger.entries.filter((row: { reversesJournalId: string | null }) => !!row.reversesJournalId));
          assert.ok(onlyReversals.entries.some((row: { journalId: string }) => row.journalId === reversal.id));
          assert.equal(onlyReversals.periodTotalEntries, currentLedger.periodTotalEntries);
          assert.deepEqual(onlyReversals.trialBalance, currentLedger.trialBalance);
          const onlyOriginals = await nativeOkay(await nativeLedger(signedLedgerPath + '&sourceType=NATIVE_JOURNAL'));
          assert.ok(onlyOriginals.entries.some((x: { journalId:string }) => x.journalId === created.id));
          assert.ok(!onlyOriginals.entries.some((x: { journalId:string }) => x.journalId === reversal.id));
          await db.roleGrant.update({ where: { id: reversalPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await failure(await requestReversal(), 403, 'scope.denied');

          // 135: exact manual invoice drafts are not postings or financial artifacts.
          const invoiceOrigin = await nativeListener();
          const invoiceBase = invoiceOrigin + '/api/ui/' + accountingPath;
          const invoiceCall = (suffix: string, body?: object, auth = roleWriter, base = invoiceBase) =>
            roleCall(suffix, body, auth, base);
          const partyPower = await roleGrant(fixtureUser, 'COUNTERPARTY_MANAGE');
          const invoiceCustomerName = 'Browser Native Customer', invoiceSupplierName = 'Browser Native Supplier';
          const invoiceParty = async (name: string, role: 'CUSTOMER' | 'SUPPLIER') => (await nativeOkay(await invoiceCall('/counterparties', {
            reviewed: true, party: { ...partyFields, legalName: name, displayName: name, role, externalSystem: '', externalReference: '' },
          }))).id;
          const invoiceCustomer = await invoiceParty(invoiceCustomerName,'CUSTOMER'), invoiceSupplier = await invoiceParty(invoiceSupplierName,'SUPPLIER');
          const salePath = '/sales-invoice-drafts', purchasePath = '/purchase-invoice-drafts';
          const invoiceBaseInput = { invoiceId: null, periodId: nativePeriodId, documentDate: '2026-01-01', accountingDate: '2026-01-01',
            supplyDate: '2026-01-01', dueDate: '2026-01-05', currency: 'QAR', reviewed: true,
            policy: { currency: 'QAR', decimalPlaces: 2, midpointRule: 'TO_EVEN', residualTreatment: 'REJECT',
              maximumResidualMinorUnits: 0, roundingAccountCode: '' } };
          const invoiceLine = { accountCode: '410', description: 'Synthetic deferred invoice', quantity: '1', unitPrice: '12.50', discount: '0' };
          const salesInput = { ...invoiceBaseInput, commandId: randomUUID(), expectedRevision: '0', draftReference: 'SYN-NATIVE-SALE-001',
            sourceReference: 'Fixture sales reference', customerId: invoiceCustomer, evidenceReference: '', lines: [invoiceLine] };
          const purchaseInput = { ...invoiceBaseInput, commandId: randomUUID(), expectedRevision: 0, voucherReference: 'SYN-NATIVE-PURCHASE-001',
            supplierInvoiceReference: 'Fixture supplier ref 001', supplierId: invoiceSupplier, receiptDate: '2026-01-02',
            evidenceReference: 'Synthetic reviewed voucher reference', sourceReceiptId: null, statedNet: '12.50', statedTax: '0', statedGross: '12.50',
            lines: [{ ...invoiceLine, accountCode: '510', taxTreatment: 'NONE', taxes: [] }] };
          const ledgerBeforeInvoices = await nativeOkay(await nativeLedger(signedLedgerPath));
          await failure(await invoiceCall(salePath, salesInput), 403, 'scope.denied');
          const invoicePower = await roleGrant(fixtureUser, 'NATIVE_INVOICE_DRAFT');
          await failure(await invoiceCall(salePath, salesInput, roleReader), 403, 'scope.denied');
          await failure(await invoiceCall(salePath, { ...salesInput, reviewed: false }), 400, 'request.invalid');
          await failure(await invoiceCall(purchasePath, { ...purchaseInput, statedGross: 12.5 }), 400, 'request.invalid');
          await failure(await invoiceCall(salePath, { ...salesInput, customerId: invoiceSupplier }), 403, 'scope.denied');
          await failure(await invoiceCall(purchasePath, { ...purchaseInput, supplierId: invoiceCustomer }), 403, 'scope.denied');
          await failure(await invoiceCall(salePath, { ...salesInput, lines: [{ ...invoiceLine, accountCode: '510' }] }), 400, 'mapping.invalid');
          await failure(await invoiceCall(purchasePath, { ...purchaseInput, statedNet: '12.49' }), 400, 'mapping.invalid');
          const savedSale = await nativeOkay(await invoiceCall(salePath, salesInput));
          assert.deepEqual([savedSale.nativeDraftOnly,savedSale.status,savedSale.revision,savedSale.posted,savedSale.issued,
            savedSale.snapshot.seller.legalName,savedSale.snapshot.customer.id,savedSale.snapshot.net,savedSale.snapshot.possibleDuplicateSourceReference],
          [true,'DRAFT','1',false,false,nativeClientName,invoiceCustomer,'12.50',false]);
          assert.equal(savedSale.snapshot.lines[0].accountId,accountId('410'));
          const saleDetail = salePath + '/' + savedSale.invoiceId;
          assert.deepEqual(await nativeOkay(await invoiceCall(saleDetail + '?revision=1')), savedSale);
          const saleAck = '/sales-invoice-draft-requests/' + salesInput.commandId;
          assert.deepEqual(await nativeOkay(await invoiceCall(saleAck)), savedSale);
          await failure(await invoiceCall(saleAck, undefined, roleReader), 403, 'scope.denied');
          assert.deepEqual(await nativeOkay(await invoiceCall(salePath, salesInput)), savedSale);
          await failure(await invoiceCall(salePath, { ...salesInput, evidenceReference:'Altered replay' }), 400, 'idempotency.conflict');
          const savedPurchase = await nativeOkay(await invoiceCall(purchasePath, purchaseInput));
          assert.deepEqual([savedPurchase.nativeDraftOnly,savedPurchase.state,savedPurchase.revision,savedPurchase.commandId,savedPurchase.supplierId],
            [true,'DRAFT','1',purchaseInput.commandId,invoiceSupplier]);
          assert.equal(savedPurchase.snapshot.lines[0].accountId,accountId('510'));
          const purchaseDetail = purchasePath + '/' + savedPurchase.invoiceId;
          assert.deepEqual(await nativeOkay(await invoiceCall(purchaseDetail)), savedPurchase);
          assert.deepEqual(await nativeOkay(await invoiceCall(purchasePath,purchaseInput)), savedPurchase);
          await failure(await invoiceCall(purchasePath,{...purchaseInput,evidenceReference:'Another canceled intent'}),400,'idempotency.conflict');
          const duplicate = await nativeOkay(await invoiceCall(purchasePath, { ...purchaseInput, commandId:randomUUID(),
            voucherReference:'SYN-NATIVE-PURCHASE-002' }));
          assert.equal(duplicate.snapshot.possibleDuplicateCount,1);
          const purchaseList = await nativeOkay(await invoiceCall(purchasePath + '?page=0&pageSize=25'));
          assert.deepEqual([purchaseList.nativeDraftOnly,purchaseList.clientId,purchaseList.page,purchaseList.pageSize,purchaseList.hasMore],
            [true,nativeClient,0,25,false]);
          assert.deepEqual(new Set(purchaseList.rows.map((x:{ commandId:string })=>x.commandId)),
            new Set([purchaseInput.commandId,duplicate.commandId]));
          await failure(await invoiceCall(purchaseDetail, undefined, roleWriter, invoiceBase.replace(nativeClient, randomUUID())),403,'scope.denied');
          // 136: append-only original-maker manual invoice revisions.
          const revisionsBefore = await db.nativeOperationalInvoiceDraft.findMany({
            where:{ firmId,clientId:nativeClient }, orderBy:{ id:'asc' },
          });
          const rivalPartyPower = await roleGrant(roleReviewer,'COUNTERPARTY_MANAGE');
          const rivalInvoicePower = await roleGrant(roleReviewer,'NATIVE_INVOICE_DRAFT');
          await failure(await invoiceCall(saleAck,undefined,roleReader),404,'command.receipt-not-found');
          await failure(await invoiceCall(saleDetail + '?revision=2'),403,'scope.denied');
          const salesEdit = { ...salesInput, commandId:randomUUID(), invoiceId:savedSale.invoiceId, expectedRevision:'1',
            lines:[{...invoiceLine,description:'Revised sales fixture line',unitPrice:'22.50'}] };
          const purchaseEdit = { ...purchaseInput, commandId:randomUUID(), invoiceId:savedPurchase.invoiceId, expectedRevision:1,
            statedNet:'22.50',statedGross:'22.50',
            lines:[{...purchaseInput.lines[0],description:'Revised purchasing fixture line',unitPrice:'22.50'}] };
          await failure(await invoiceCall(salePath,salesEdit,roleReader),403,'scope.denied');
          await failure(await invoiceCall(purchasePath,purchaseEdit,roleReader),403,'scope.denied');
          await failure(await invoiceCall(salePath,{...salesEdit,draftReference:'CHANGED-SALES-IDENTITY'}),400,'mapping.invalid');
          await failure(await invoiceCall(purchasePath,{...purchaseEdit,voucherReference:'CHANGED-PURCHASE-IDENTITY'}),400,'mapping.invalid');
          const editedSale = await nativeOkay(await invoiceCall(salePath,salesEdit));
          assert.deepEqual([editedSale.invoiceId,editedSale.revision,editedSale.commandId,editedSale.canRevise,
            editedSale.snapshot.draftReference,editedSale.snapshot.lines[0].description,editedSale.snapshot.net],
          [savedSale.invoiceId,'2',salesEdit.commandId,true,salesInput.draftReference,salesEdit.lines[0].description,'22.50']);
          assert.deepEqual(await nativeOkay(await invoiceCall(saleDetail)),editedSale);
          const historicalSale = await nativeOkay(await invoiceCall(saleDetail+'?revision=1'));
          assert.deepEqual(historicalSale,{...savedSale,canRevise:false});
          assert.deepEqual(await nativeOkay(await invoiceCall(saleAck)),historicalSale);
          assert.deepEqual(await nativeOkay(await invoiceCall(salePath,salesInput)),historicalSale);
          await failure(await invoiceCall(salePath,{...salesEdit,commandId:randomUUID()}),400,'revision.stale');
          await failure(await invoiceCall(salePath,{...salesEdit,evidenceReference:'Changed replay'}),400,'idempotency.conflict');
          const editedPurchase = await nativeOkay(await invoiceCall(purchasePath,purchaseEdit));
          assert.deepEqual([editedPurchase.invoiceId,editedPurchase.revision,editedPurchase.commandId,editedPurchase.canRevise,
            editedPurchase.voucherReference,editedPurchase.snapshot.lines[0].description],
          [savedPurchase.invoiceId,'2',purchaseEdit.commandId,true,purchaseInput.voucherReference,purchaseEdit.lines[0].description]);
          assert.deepEqual(await nativeOkay(await invoiceCall(purchaseDetail)),editedPurchase);
          const historicalPurchase = await nativeOkay(await invoiceCall(purchasePath,purchaseInput));
          assert.deepEqual(historicalPurchase,{...savedPurchase,canRevise:false});
          assert.equal(editedPurchase.snapshot.possibleDuplicateCount,1);
          await failure(await invoiceCall(purchasePath,{...purchaseEdit,commandId:randomUUID()}),400,'revision.stale');
          await failure(await invoiceCall(purchasePath,{...purchaseEdit,evidenceReference:'Changed replay'}),400,'idempotency.conflict');
          const revisedList = await nativeOkay(await invoiceCall(purchasePath+'?page=0&pageSize=25'));
          assert.deepEqual(new Set(revisedList.rows.map((x:{ commandId:string })=>x.commandId)),
            new Set([purchaseEdit.commandId,duplicate.commandId]));
          const revisionsAfter = await db.nativeOperationalInvoiceDraft.findMany({
            where:{ firmId,clientId:nativeClient },orderBy:{ id:'asc' },
          });
          assert.equal(revisionsAfter.length,revisionsBefore.length+2);
          for (const prior of revisionsBefore) assert.deepEqual(revisionsAfter.find(row=>row.id===prior.id),prior);
          assert.deepEqual(revisionsAfter.filter(row=>!revisionsBefore.some(prior=>prior.id===row.id)).map(row=>row.revision),[2n,2n]);
          // Owner role may inspect physical proof but cannot rewrite an older acknowledged row or inject a repeated revision.
          await assert.rejects(db.nativeOperationalInvoiceDraft.update({where:{id:savedSale.id},data:{evidenceReference:'forbidden rewrite'}}));
          const initialSaleRow = revisionsBefore.find(row=>row.id===savedSale.id)!;
          await assert.rejects(db.$executeRaw`
            INSERT INTO "NativeOperationalInvoiceDraft"
            SELECT (jsonb_populate_record(null::"NativeOperationalInvoiceDraft",to_jsonb(x) ||
              jsonb_build_object('id',${randomUUID()}::uuid,'commandId',${randomUUID()}::uuid))).*
            FROM "NativeOperationalInvoiceDraft" x WHERE id=${initialSaleRow.id}::uuid
          `);
          assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)),ledgerBeforeInvoices);
          await db.roleGrant.update({where:{id:rivalInvoicePower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await db.roleGrant.update({where:{id:rivalPartyPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          // 138: real AR/AP-backed submit and independently reviewed RETURN; no invoice posting.
          const invoiceLifecycleOrigin = await nativeListener();
          const invoiceLifecycleBase = invoiceLifecycleOrigin + '/api/ui/' + accountingPath;
          const invoiceLifecycle = (suffix:string, body?:object, auth=roleWriter, base=invoiceLifecycleBase) => roleCall(suffix,body,auth,base);
          const invoiceSubmitPower = await roleGrant(fixtureUser,'NATIVE_INVOICE_SUBMIT');
          const invoiceReviewPower = await roleGrant(roleReviewer,'NATIVE_INVOICE_REVIEW');
          const retainedControl = (await listRoles()).configurations as { id:string; role:string; decision:string }[];
          const arRoleId = retainedControl.find(x=>x.role==='AR'&&x.decision==='APPROVE')?.id;
          const apRoleId = retainedControl.find(x=>x.role==='AP'&&x.decision==='APPROVE')?.id;
          assert.ok(arRoleId&&apRoleId);
          const saleFirst = {...salesInput,commandId:randomUUID(),draftReference:'SYN-NATIVE-SUBMIT-SALE',sourceReference:'Invoice submit unique source'};
          const purchaseFirst = {...purchaseInput,commandId:randomUUID(),voucherReference:'SYN-NATIVE-SUBMIT-PURCHASE',
            supplierInvoiceReference:'SYN Unique Reviewed Supplier 002'};
          const saleSubmitDraft = await nativeOkay(await invoiceLifecycle(salePath,saleFirst));
          const purchaseSubmitDraft = await nativeOkay(await invoiceLifecycle(purchasePath,purchaseFirst));
          const beforeNativeInvoiceLedger = await nativeOkay(await nativeLedger(signedLedgerPath));

          const invoicePurchaseHistory = (auth=roleWriter) => invoiceLifecycle('/purchase-invoices',undefined,auth).then(nativeOkay);
          assert.deepEqual(await invoicePurchaseHistory(),[]);
          await failure(await invoiceLifecycle('/purchase-invoices',undefined,roleWriter,
            invoiceLifecycleBase.replace(nativeClient,randomUUID())),403,'scope.denied');
          for (const fixture of [
            {isSale:true,slug:'sales',kind:'SALES',draft:saleSubmitDraft,draftPath:salePath,controlId:arRoleId,controlCode:'111',ordinaryCode:'410'},
            {isSale:false,slug:'purchase',kind:'PURCHASE',draft:purchaseSubmitDraft,draftPath:purchasePath,controlId:apRoleId,controlCode:'211',ordinaryCode:'510'},
          ] as const) {
            const invoiceId=fixture.draft.invoiceId;
            const workflowPath='/' + fixture.slug + '-invoices/' + invoiceId;

            const lifecyclePath=workflowPath+'/lifecycle';
            const currentSaleLifecycle=(auth=roleWriter)=>invoiceLifecycle(lifecyclePath,undefined,auth).then(nativeOkay);
            if(fixture.isSale){
              const initial=await currentSaleLifecycle();
              assert.deepEqual([initial.nativeReturnOnly,initial.clientId,initial.invoiceId,initial.draftRevision,initial.state,initial.canRevise,
                initial.canSubmit,initial.canReview,initial.posted,initial.issued,initial.issueStatus,initial.submissionId,initial.journalId],
              [true,nativeClient,invoiceId,'1','DRAFT',true,true,false,false,false,'NOT_REQUESTED',null,null]);
              await failure(await invoiceLifecycle(lifecyclePath,undefined,roleReader),403,'scope.denied');
              await failure(await invoiceLifecycle(lifecyclePath,undefined,roleWriter,
                invoiceLifecycleBase.replace(nativeClient,randomUUID())),403,'scope.denied');
            }
            const submitShape=fixture.isSale
              ? {receivableRoleId:fixture.controlId,noTaxReason:'Synthetic untaxed non-issued draft',sourceReceiptId:null,
                sourceBasis:'Synthetic manually reviewed source document'}
              : {payableRoleId:fixture.controlId};
            const command = {...submitShape,commandId:randomUUID(),expectedDraftRevision:'1',previewDigest:'',reviewed:false};
            await failure(await invoiceLifecycle(workflowPath+'/preview',command,roleReader),403,'scope.denied');
            await failure(await invoiceLifecycle(workflowPath+'/preview',{...command,expectedDraftRevision:'2'}),400,'revision.stale');
            const pre=await nativeOkay(await invoiceLifecycle(workflowPath+'/preview',command));
            assert.deepEqual([pre.nativeReturnOnly,pre.makerId,pre.clientId,pre.periodId,pre.invoiceId],
              [true,fixtureUser,nativeClient,nativePeriodId,invoiceId]);
            assert.match(pre.digest,/^[a-f0-9]{64}$/);
            await failure(await invoiceLifecycle(workflowPath+'/submit',{...command,reviewed:true,previewDigest:'0'.repeat(64)}),400,'revision.stale');
            const admitted={...command,reviewed:true,previewDigest:pre.digest};
            const submittedReceipt=await nativeOkay(await invoiceLifecycle(workflowPath+'/submit',admitted));
            assert.deepEqual([submittedReceipt.commandId,submittedReceipt.invoiceId,submittedReceipt.actorUserId,submittedReceipt.kind,
              submittedReceipt.outcome,submittedReceipt.decisionId],[command.commandId,invoiceId,fixtureUser,'SUBMIT','SUBMITTED',null]);
            assert.deepEqual(await nativeOkay(await invoiceLifecycle(workflowPath+'/submit',admitted)),submittedReceipt);
            const submitRequest='/' + fixture.slug + '-invoice-requests/' + command.commandId + '?kind=SUBMIT';
            const recovery=await nativeOkay(await invoiceLifecycle(submitRequest));
            assert.deepEqual(fixture.isSale?recovery:recovery.receipt,submittedReceipt);
            const draftEdit=fixture.isSale ? {...saleFirst,commandId:randomUUID(),invoiceId,expectedRevision:'1',evidenceReference:'Revised source',lines:[{...saleFirst.lines[0]!,description:'New unsubmitted private revision'}]}
              : {...purchaseFirst,commandId:randomUUID(),invoiceId,expectedRevision:1,evidenceReference:'Revised purchase evidence'};
            const frozen=await invoiceLifecycle(fixture.draftPath,draftEdit);
            assert.ok(!frozen.ok,await frozen.clone().text());
            const reviewPath='/' + fixture.slug + '-invoice-submissions/' + submittedReceipt.submissionId + '/preview';
            const review=await nativeOkay(await invoiceLifecycle(reviewPath,undefined,roleReader));
            assert.deepEqual([review.nativeReturnOnly,review.canReturn,review.canPost,review.makerId,review.clientId,review.periodId,
              review.submissionId,review.journalRevision],[true,true,false,fixtureUser,nativeClient,nativePeriodId,submittedReceipt.submissionId,'2']);
            const stored = await db.nativeOperationalInvoiceSubmission.findUniqueOrThrow({where:{id:review.submissionId}});

            if(fixture.isSale){
              const maker=await currentSaleLifecycle(), reviewer=await currentSaleLifecycle(roleReader);
              assert.deepEqual([maker.state,maker.canRevise,maker.canSubmit,maker.canReview,maker.submissionId,maker.journalId,
                maker.journalRevision,maker.decision],['SUBMITTED',false,false,false,stored.id,stored.journalId,'2',null]);
              assert.deepEqual([reviewer.state,reviewer.canRevise,reviewer.canSubmit,reviewer.canReview],['SUBMITTED',false,false,true]);
            } else {
              const history=await invoicePurchaseHistory(roleReader);
              assert.equal(history.length,1);
              assert.deepEqual([history[0].invoiceId,history[0].state,history[0].submissionId,history[0].journalId,
                history[0].decision,history[0].hasOpenItem],[invoiceId,'SUBMITTED',stored.id,stored.journalId,null,false]);
            }
            assert.deepEqual([stored.actorId,stored.invoiceId,stored.journalId,stored.draftRevision],
              [fixtureUser,invoiceId,review.journalId,1n]);
            const lines=await db.nativeOperationalInvoiceSubmissionLine.findMany({where:{firmId,clientId:nativeClient,submissionId:stored.id},
              orderBy:{lineNumber:'asc'}});
            assert.equal(lines.length,2);
            const control = lines.find(x=>x.accountCode===fixture.controlCode), ordinary=lines.find(x=>x.accountCode===fixture.ordinaryCode);
            assert.ok(control&&ordinary);
            assert.deepEqual([control.debit.toFixed(6),control.credit.toFixed(6),ordinary.debit.toFixed(6),ordinary.credit.toFixed(6)],
              fixture.isSale?['12.500000','0.000000','0.000000','12.500000']:['0.000000','12.500000','12.500000','0.000000']);
            assert.equal(await db.nativeOperationalJournalDraft.count({where:{id:stored.journalId}}),0);
            const reviewBody={commandId:randomUUID(),submissionId:review.submissionId,decision:'RETURN',
              reason:'Independent native invoice correction requested',reviewed:true,previewDigest:review.digest,
              ...(fixture.isSale?{}:{duplicateResolutionReason:''})};
            const reviews='/' + fixture.slug + '-invoice-reviews';
            await failure(await invoiceLifecycle(reviews,reviewBody),403,'scope.denied');
            await failure(await invoiceLifecycle(reviews,{...reviewBody,decision:'APPROVE'},roleReader),400,'gate.blocked');
            await failure(await invoiceLifecycle(reviews,{...reviewBody,previewDigest:'0'.repeat(64)},roleReader),400,'revision.stale');
            const reviewed=await nativeOkay(await invoiceLifecycle(reviews,reviewBody,roleReader));
            assert.deepEqual([reviewed.commandId,reviewed.invoiceId,reviewed.submissionId,reviewed.actorUserId,reviewed.kind,reviewed.outcome],
              [reviewBody.commandId,invoiceId,review.submissionId,roleReviewer,'REVIEW','RETURNED']);
            assert.deepEqual(await nativeOkay(await invoiceLifecycle(reviews,reviewBody,roleReader)),reviewed);
            await failure(await invoiceLifecycle(reviews,{...reviewBody,reason:'Altered review replay'},roleReader),400,'idempotency.conflict');
            const reviewRequest='/' + fixture.slug + '-invoice-requests/' + reviewBody.commandId + '?kind=REVIEW';
            const readReview=await nativeOkay(await invoiceLifecycle(reviewRequest,undefined,roleReader));
            assert.deepEqual(fixture.isSale?readReview:readReview.receipt,reviewed);
            const storedReturn=await db.nativeOperationalInvoiceReturn.findUniqueOrThrow({where:{id:reviewed.decisionId}});
            assert.deepEqual([storedReturn.submissionId,storedReturn.actorId,storedReturn.journalRevision],
              [stored.id,roleReviewer,3n]);

            if(fixture.isSale){
              const returnedLifecycle=await currentSaleLifecycle();
              assert.deepEqual([returnedLifecycle.state,returnedLifecycle.canRevise,returnedLifecycle.canSubmit,returnedLifecycle.canReview,
                returnedLifecycle.journalRevision,returnedLifecycle.decision,returnedLifecycle.decisionReason],
              ['RETURNED',true,false,false,'3','RETURN',reviewBody.reason]);
              assert.equal((await currentSaleLifecycle(roleReader)).canReview,false);
            } else {
              const history=await invoicePurchaseHistory();
              assert.deepEqual(history.map((x:{state:string;decision:string;hasOpenItem:boolean})=>[x.state,x.decision,x.hasOpenItem]),
                [['RETURNED','RETURN',false]]);
            }
            const amended=await nativeOkay(await invoiceLifecycle(fixture.draftPath,draftEdit));
            assert.equal(amended.revision,'2');

            if(fixture.isSale){
              const maker=await currentSaleLifecycle();
              assert.deepEqual([maker.state,maker.draftRevision,maker.canRevise,maker.canSubmit,maker.canReview,
                maker.sourceLines[0].description],['DRAFT','2',true,true,false,saleFirst.lines[0]!.description]);
              await failure(await invoiceLifecycle(lifecyclePath,undefined,roleReader),403,'scope.denied');
            }
            const second={...command,commandId:randomUUID(),expectedDraftRevision:'2'};
            const secondPreview=await nativeOkay(await invoiceLifecycle(workflowPath+'/preview',second));
            const secondReceipt=await nativeOkay(await invoiceLifecycle(workflowPath+'/submit',
              {...second,reviewed:true,previewDigest:secondPreview.digest}));
            const later=await db.nativeOperationalInvoiceSubmission.findUniqueOrThrow({where:{id:secondReceipt.submissionId}});
            assert.deepEqual([later.journalId,later.journalSubmittedRevision,later.draftRevision],[stored.journalId,5n,2n]);
            assert.deepEqual(await db.nativeOperationalInvoiceSubmission.findUniqueOrThrow({where:{id:stored.id}}),stored);

            if(fixture.isSale){
              const reviewer=await currentSaleLifecycle(roleReader);
              assert.deepEqual([reviewer.state,reviewer.journalRevision,reviewer.draftRevision,reviewer.canReview,reviewer.posted,reviewer.issued,
                reviewer.sourceLines[0].description],['SUBMITTED','5','2',true,false,false,'New unsubmitted private revision']);
            } else {
              const history=await invoicePurchaseHistory(roleReader);
              assert.deepEqual(history.map((x:{invoiceId:string;state:string;submissionId:string;hasOpenItem:boolean})=>
                [x.invoiceId,x.state,x.submissionId,x.hasOpenItem]),[[invoiceId,'SUBMITTED',later.id,false],[invoiceId,'RETURNED',stored.id,false]]);
            }
          }
          assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)),beforeNativeInvoiceLedger);
          // 140: independently post the two genuine, still-submitted 139 resubmissions.
          const invoiceApprovalOrigin = await nativeListener();
          const invoiceApprovalBase = invoiceApprovalOrigin + '/api/ui/' + accountingPath;
          const invoiceApprovalCall = (suffix:string,body?:object,auth=roleReader,base=invoiceApprovalBase) =>
            roleCall(suffix,body,auth,base);
          const oldInvoiceLedgerToken = beforeNativeInvoiceLedger.postingSnapshotThrough as string;
          const heldInvoiceLedgerPath = signedLedgerPath + '&postingSnapshotThrough=' + oldInvoiceLedgerToken;
          const [physicalLedgerBeforeInvoices] = await db.$queryRaw<{max:bigint}[]>`
            SELECT coalesce(max("postingSequence"),0)::bigint AS max FROM "NativeOperationalPostedLedgerLine"
            WHERE ("firmId","clientId","periodId")=(
             ${firmId}::uuid,${nativeClient}::uuid,${nativePeriodId}::uuid)
          `;
          assert.ok(physicalLedgerBeforeInvoices);
          const salePostingCandidate = await db.nativeOperationalInvoiceSubmission.findFirstOrThrow({
            where:{firmId,clientId:nativeClient,kind:'SALES',invoiceId:saleSubmitDraft.invoiceId},orderBy:{draftRevision:'desc'},
          });
          const purchasePostingCandidate = await db.nativeOperationalInvoiceSubmission.findFirstOrThrow({
            where:{firmId,clientId:nativeClient,kind:'PURCHASE',invoiceId:purchaseSubmitDraft.invoiceId},orderBy:{draftRevision:'desc'},
          });
          assert.deepEqual([salePostingCandidate.journalSubmittedRevision,purchasePostingCandidate.journalSubmittedRevision],[5n,5n]);
          const noPostReviewPath = '/sales-invoice-submissions/' + salePostingCandidate.id + '/preview';
          const reviewBeforeInvoiceApprovalGrant = await nativeOkay(await invoiceApprovalCall(noPostReviewPath));
          assert.deepEqual([reviewBeforeInvoiceApprovalGrant.canReturn,reviewBeforeInvoiceApprovalGrant.canPost],[true,false]);
          const cannotApprove = await invoiceApprovalCall('/sales-invoice-reviews',{
            commandId:randomUUID(),submissionId:salePostingCandidate.id,decision:'APPROVE',
            reason:'Independently reviewed synthetic invoice',previewDigest:reviewBeforeInvoiceApprovalGrant.digest,reviewed:true,
          });
          assert.ok([400,403].includes(cannotApprove.status));
          assert.ok(['gate.blocked','scope.denied'].includes((await cannotApprove.json()).code));
          assert.equal(await db.nativeOperationalInvoiceApproval.count({where:{firmId,clientId:nativeClient}}),0);
          const invoiceApprovePower = await roleGrant(roleReviewer,'NATIVE_INVOICE_APPROVE');
          const disabledReview = await nativeOkay(await invoiceApprovalCall(noPostReviewPath));
          assert.equal(disabledReview.canPost,false);
          await failure(await invoiceApprovalCall('/sales-invoice-reviews',{
            commandId:randomUUID(),submissionId:salePostingCandidate.id,decision:'APPROVE',
            reason:'Invoice posting disabled',previewDigest:disabledReview.digest,reviewed:true,
          }),400,'gate.blocked');
          process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'] = 'true';
          const duplicateInvoiceReviewRow = await nativeOkay(await invoiceApprovalCall(purchasePath,{
            ...purchaseFirst,commandId:randomUUID(),voucherReference:'SYN-NATIVE-PURCHASE-APPROVAL-DUPLICATE',
          },roleWriter));
          assert.notEqual(duplicateInvoiceReviewRow.invoiceId,purchasePostingCandidate.invoiceId);

          for (const [ordinal,expected] of [
            {slug:'sales',sourceType:'SALES_INVOICE',candidate:salePostingCandidate,controlCode:'111',ordinaryCode:'410',side:['12.500000','-12.500000']},
            {slug:'purchase',sourceType:'PURCHASE_INVOICE',candidate:purchasePostingCandidate,controlCode:'211',ordinaryCode:'510',side:['-12.500000','12.500000']},
          ].entries()) {
            const {candidate,slug}=expected;
            const reviewPath='/' + slug + '-invoice-submissions/' + candidate.id + '/preview';
            const reviewAction='/' + slug + '-invoice-reviews';
            const review=await nativeOkay(await invoiceApprovalCall(reviewPath));
            assert.deepEqual([review.submissionId,review.journalId,review.journalRevision,review.canPost,review.postingBlock],
              [candidate.id,candidate.journalId,'5',true,null]);
            if(slug==='sales') assert.notEqual(review.digest,reviewBeforeInvoiceApprovalGrant.digest);
            else assert.equal(review.duplicateWarning,true);
            const exactApproval={
              commandId:randomUUID(),submissionId:candidate.id,decision:'APPROVE',
              reason:'Independently reviewed synthetic invoice posting',previewDigest:review.digest,reviewed:true,
              ...(slug==='purchase'?{duplicateResolutionReason:'Distinct synthetic buyer obligation reviewed despite same supplier reference'}:{}),
            };
            await failure(await invoiceApprovalCall(reviewAction,exactApproval,roleWriter),403,'scope.denied');
            await failure(await invoiceApprovalCall(reviewAction,exactApproval,roleReader,
              invoiceApprovalBase.replace(nativeClient,randomUUID())),403,'scope.denied');
            await failure(await invoiceApprovalCall(reviewAction,{...exactApproval,previewDigest:'0'.repeat(64)}),400,'revision.stale');
            if(slug==='purchase') {
              const withoutRationale=await invoiceApprovalCall(reviewAction,{...exactApproval,duplicateResolutionReason:''});
              assert.equal(withoutRationale.status,400);
              assert.ok(['mapping.invalid','revision.stale'].includes((await withoutRationale.json()).code));
            }
            const invoiceApprovalReceipt=await nativeOkay(await invoiceApprovalCall(reviewAction,exactApproval));
            assert.deepEqual([invoiceApprovalReceipt.commandId,invoiceApprovalReceipt.invoiceId,invoiceApprovalReceipt.submissionId,
              invoiceApprovalReceipt.actorUserId,invoiceApprovalReceipt.kind,invoiceApprovalReceipt.outcome],
            [exactApproval.commandId,candidate.invoiceId,candidate.id,roleReviewer,'REVIEW','POSTED']);
            assert.match(invoiceApprovalReceipt.intentHash,/^[a-f0-9]{64}$/);
            assert.deepEqual(await nativeOkay(await invoiceApprovalCall(reviewAction,exactApproval)),invoiceApprovalReceipt);
            await failure(await invoiceApprovalCall(reviewAction,{...exactApproval,reason:'Changed retained approval intent'}),400,'idempotency.conflict');
            const competingReturn=await invoiceApprovalCall(reviewAction,{
              ...exactApproval,commandId:randomUUID(),decision:'RETURN',reason:'Competing decision must not change a posted invoice',
            });
            assert.equal(competingReturn.status,400);
            assert.ok(['idempotency.conflict','revision.stale','gate.blocked'].includes((await competingReturn.json()).code));

            const restoredInvoiceReceipt=await nativeOkay(await invoiceApprovalCall('/' + slug + '-invoice-requests/' + exactApproval.commandId + '?kind=REVIEW'));
            assert.deepEqual(slug==='sales'?restoredInvoiceReceipt:restoredInvoiceReceipt.receipt,invoiceApprovalReceipt);
            const posting=await nativeOkay(await invoiceApprovalCall('/operational-posting-receipts/' + exactApproval.commandId));
            assert.deepEqual([posting.commandId,posting.clientId,posting.journalId,posting.actorUserId,
              posting.submittedRevision,posting.postedRevision,posting.intentHash,posting.status],
            [exactApproval.commandId,nativeClient,candidate.journalId,roleReviewer,'5','6',invoiceApprovalReceipt.intentHash,'POSTED']);
            if(slug==='sales') assert.deepEqual(posting.invoiceOrigin,
              {clientId:nativeClient,journalId:candidate.journalId,invoiceId:candidate.invoiceId,submissionId:candidate.id,
                draftRevision:'2',journalSubmittedRevision:'5'});
            else {
              assert.equal(posting.invoiceOrigin,null);
              assert.deepEqual(restoredInvoiceReceipt.postingReceipt,posting);
            }

            const approved=await db.nativeOperationalInvoiceApproval.findUniqueOrThrow({where:{id:invoiceApprovalReceipt.decisionId}});
            assert.deepEqual([approved.actorId,approved.submissionId,approved.journalRevision,approved.postingSequence],
              [roleReviewer,candidate.id,6n,physicalLedgerBeforeInvoices.max+BigInt(ordinal)+1n]);
            const draftProof=await db.nativeOperationalInvoiceDraft.findUniqueOrThrow({where:{id:candidate.draftId}});
            const openItem=await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{submissionId:candidate.id}});
            assert.deepEqual([openItem.firmId,openItem.clientId,openItem.periodId,openItem.kind,openItem.approvalId,openItem.invoiceId,
              openItem.journalId,openItem.partyId,openItem.controlRoleId,openItem.currency,openItem.originalAmount.toFixed(6),
              openItem.dueDate,openItem.postedAt],
            [firmId,nativeClient,nativePeriodId,candidate.kind,approved.id,candidate.invoiceId,candidate.journalId,draftProof.partyId,
              candidate.controlRoleId,draftProof.currency,'12.500000',draftProof.dueDate,approved.createdAt]);
            assert.equal(await db.nativeOperationalInvoiceReturn.count({where:{submissionId:candidate.id}}),0);
            assert.equal(await db.nativeOperationalJournalDraft.count({where:{id:candidate.journalId}}),0);
            await assert.rejects(db.nativeOperationalInvoiceApproval.update({where:{id:approved.id},data:{reason:'Forbidden overwrite'}}));
            await assert.rejects(db.nativeOperationalInvoiceOpenItem.delete({where:{id:openItem.id}}));

            const invoiceRows=await db.$queryRaw<{code:string;signed:string;sequence:bigint;origin:string;submission:string}[]>`
              SELECT "accountCode" AS code,"signedAmount"::text AS signed,"postingSequence" AS sequence,
                "invoiceId"::text AS origin,"invoiceSubmissionId"::text AS submission
              FROM "NativeOperationalPostedLedgerLine"
              WHERE ("firmId","clientId","periodId","journalId","sourceType")=(
               ${firmId}::uuid,${nativeClient}::uuid,${nativePeriodId}::uuid,${candidate.journalId}::uuid,${expected.sourceType})
            `;
            assert.equal(invoiceRows.length,2);
            assert.equal(invoiceRows.find(x=>x.code===expected.controlCode)?.signed,expected.side[0]);
            assert.equal(invoiceRows.find(x=>x.code===expected.ordinaryCode)?.signed,expected.side[1]);
            assert.ok(invoiceRows.every(row=>row.sequence===approved.postingSequence&&row.origin===candidate.invoiceId&&row.submission===candidate.id));
            const routeInvoiceRows=await nativeOkay(await nativeLedger(signedLedgerPath + '&sourceType=' + expected.sourceType));
            assert.deepEqual(routeInvoiceRows.entries.map((x:{journalId:string})=>x.journalId),[candidate.journalId,candidate.journalId]);
          }
          const afterNativeInvoiceApprovalLedger = await nativeOkay(await nativeLedger(signedLedgerPath));
          assert.equal(BigInt(afterNativeInvoiceApprovalLedger.postingSnapshotThrough),BigInt(oldInvoiceLedgerToken)+2n);
          assert.equal(afterNativeInvoiceApprovalLedger.entries.length,beforeNativeInvoiceLedger.entries.length+4);
          assert.deepEqual(await nativeOkay(await nativeLedger(heldInvoiceLedgerPath)),beforeNativeInvoiceLedger);
          // Keep invoiceApprovePower through the opt-in dedicated invoice approval browser.
          // Optional reverse-direction proof of one allocator: a later manual journal must follow the
          // two invoice posts and must not reuse either invoice's client-wide posting command key.
          const mixedPostingManual = await nativeOkay(await invoiceApprovalCall(journalPath,{
            ...journal,journalNumber:'NATIVE-HTTP-POST-AFTER-INVOICES',
          },roleWriter));
          const mixedPostingPath = journalPath + '/' + mixedPostingManual.id;
          const mixedPostingDraft = await nativeOkay(await invoiceApprovalCall(mixedPostingPath+'/preview',undefined,roleWriter));
          assert.deepEqual(await nativeOkay(await invoiceApprovalCall(mixedPostingPath+'/submit',{
            revision:'1',previewDigest:mixedPostingDraft.digest,reviewed:true,
          },roleWriter)),{accepted:true});
          const mixedPostingReview = await nativeOkay(await invoiceApprovalCall(mixedPostingPath+'/preview'));
          const approvedPurchaseForKeyCollision = await db.nativeOperationalInvoiceApproval.findUniqueOrThrow({
            where:{submissionId:purchasePostingCandidate.id},
          });
          const mixedPostCommand={
            commandId:randomUUID(),revision:'2',previewDigest:mixedPostingReview.digest,reviewed:true,
            reason:'Independently post manual journal after the two typed synthetic invoices',
          };
          await failure(await invoiceApprovalCall(mixedPostingPath+'/post',{
            ...mixedPostCommand,commandId:approvedPurchaseForKeyCollision.commandId,
          }),400,'idempotency.conflict');
          const mixedReceipt=await nativeOkay(await invoiceApprovalCall(mixedPostingPath+'/post',mixedPostCommand));
          assert.deepEqual([mixedReceipt.journalId,mixedReceipt.status],[mixedPostingManual.id,'POSTED']);
          const mixedPostPhysical=await db.nativeOperationalJournalTransition.findFirstOrThrow({
            where:{firmId,clientId:nativeClient,journalId:mixedPostingManual.id,action:'POST'},
          });
          assert.equal(mixedPostPhysical.postingSequence,physicalLedgerBeforeInvoices.max+3n);
          const pinnedAfterTwoInvoicePosts=await nativeOkay(await nativeLedger(
            signedLedgerPath+'&postingSnapshotThrough='+afterNativeInvoiceApprovalLedger.postingSnapshotThrough));
          assert.deepEqual(pinnedAfterTwoInvoicePosts,afterNativeInvoiceApprovalLedger);
          if (process.env['RUN_NATIVE_INVOICE_APPROVAL_BROWSER'] !== '1') {
            delete process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'];
          }
          // 141: there are exactly two allowed outstanding invoice principals from the genuine 140 postings.
          const invoiceAssuranceOrigin = await nativeListener();
          const invoiceAssuranceBase = invoiceAssuranceOrigin + '/api/ui/' + accountingPath;
          const invoiceAssurance = (suffix:string,auth=roleReader,base=invoiceAssuranceBase) =>
            roleCall(suffix,undefined,auth,base);
          const balancesPath = '/open-item-balances?asOf=2026-01-01&periodId='+nativePeriodId;
          const reconcilePath = '/open-item-control-reconciliation?periodId='+nativePeriodId+'&asOf=2026-01-01';
          await failure(await invoiceAssurance(balancesPath),403,'scope.denied');
          await failure(await invoiceAssurance(reconcilePath),403,'scope.denied');
          const openItemReadPower = await roleGrant(roleReviewer,'NATIVE_OPEN_ITEM_READ');
          await failure(await invoiceAssurance(balancesPath,roleWriter),403,'scope.denied');
          await failure(await invoiceAssurance(reconcilePath,roleWriter),403,'scope.denied');
          const foreignAssuranceBase=invoiceAssuranceBase.replace(nativeClient,randomUUID());
          await failure(await invoiceAssurance(balancesPath,roleReader,foreignAssuranceBase),403,'scope.denied');
          await failure(await invoiceAssurance(reconcilePath,roleReader,foreignAssuranceBase),403,'scope.denied');
          await failure(await invoiceAssurance('/open-item-balances?asOf=2026-02-30&periodId='+nativePeriodId),400,'request.invalid');
          await failure(await invoiceAssurance('/open-item-control-reconciliation?periodId='+nativePeriodId+'&asOf=2025-12-31'),400,'gate.blocked');

          const outstanding = await nativeOkay(await invoiceAssurance(balancesPath));
          assert.equal(outstanding.length,2);
          const byKind=new Map<string,{kind:string;openItemId:string;sourceDocumentId:string;counterpartyId:string;counterpartyName:string;
            currency:string;originalAmount:string;appliedAmount:string;openAmount:string;dueDate:string;asOfDate:string;status:string}>(
              outstanding.map((x:{kind:string})=>[x.kind,x]));
          for (const [kind,candidate,name] of [
            ['SALES_INVOICE',salePostingCandidate,invoiceCustomerName],
            ['PURCHASE_INVOICE',purchasePostingCandidate,invoiceSupplierName],
          ] as const) {
            const retainedOpen=await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{submissionId:candidate.id}});
            const row=byKind.get(kind);
            assert.ok(row);
            assert.deepEqual([row.openItemId,row.sourceDocumentId,row.counterpartyId,row.counterpartyName,row.currency,
              row.originalAmount,row.appliedAmount,row.openAmount,row.dueDate,row.asOfDate,row.status],
            [retainedOpen.id,candidate.invoiceId,retainedOpen.partyId,name,'QAR','12.500000','0.000000','12.500000','2026-01-05','2026-01-01','OUTSTANDING']);
          }
          assert.deepEqual(await nativeOkay(await invoiceAssurance('/open-item-balances?asOf=2026-01-01')),outstanding);
          const overdue=await nativeOkay(await invoiceAssurance(balancesPath.replace('2026-01-01','2026-01-06')));
          assert.deepEqual(overdue,outstanding.map((x:object)=>({...x,asOfDate:'2026-01-06',status:'OVERDUE'})));

          const controlReconciliation = await nativeOkay(await invoiceAssurance(reconcilePath));
          assert.deepEqual([controlReconciliation.nativeInvoiceOnly,controlReconciliation.clientId,controlReconciliation.periodId,
            controlReconciliation.currency,controlReconciliation.asOfDate,controlReconciliation.ledgerBasis,controlReconciliation.allocationBasis,
            controlReconciliation.unlinkedOpenItemCount,controlReconciliation.reconciled],
          [true,nativeClient,nativePeriodId,'QAR','2026-01-01','POSTED_NATIVE_CLIENT_JOURNALS_TO_AS_OF_DATE','NO_SETTLEMENTS_SUPPORTED',0,true]);
          assert.equal(controlReconciliation.openingDetailStatus,openingApprovedForLedger?
            'AGGREGATE_OPENING_DETAIL_NOT_INCLUDED':'NO_APPROVED_OPENING');
          assert.deepEqual(controlReconciliation.accounts.map((row:{role:string;accountId:string;accountCode:string;ledgerBalance:string;
            openItemBalance:string;difference:string;openItemCount:number;status:string})=>[
            row.role,row.accountId,row.accountCode,row.ledgerBalance,row.openItemBalance,row.difference,row.openItemCount,row.status,
          ]),[
            ['AP',accountId('211'),'211','12.500000','12.500000','0.000000',1,'RECONCILED'],
            ['AR',accountId('111'),'111','12.500000','12.500000','0.000000',1,'RECONCILED'],
          ]);
          assert.deepEqual(await nativeOkay(await nativeLedger(heldInvoiceLedgerPath)),beforeNativeInvoiceLedger);
          // 147–148: examined, submitted and independently returned credit commands, never posted.
          const creditOrigin = await nativeListener();
          const creditBase = creditOrigin + '/api/ui/' + accountingPath;
          const creditCall = (suffix:string, body?:object, auth=roleWriter, base=creditBase) =>
            roleCall(suffix,body,auth,base);
          const creditLedgerBefore=await nativeOkay(await nativeLedger(signedLedgerPath));
          const saleCreditList='/sales-invoices/'+salePostingCandidate.invoiceId+'/credit-notes';
          const purchaseCreditList='/purchase-credit-notes';
          await failure(await creditCall(saleCreditList),403,'scope.denied');
          await failure(await creditCall(purchaseCreditList,undefined,roleReader),403,'scope.denied');
          const creditSubmitPower=await roleGrant(fixtureUser,'NATIVE_CREDIT_SUBMIT');
          const creditReviewPower=await roleGrant(roleReviewer,'NATIVE_CREDIT_REVIEW');
          let creditPurchasePartyId='';
          for (const [slug,sourcePrincipal,list,controlCode,ordinaryCode] of [
            ['sales',salePostingCandidate,saleCreditList,'111','410'],
            ['purchase',purchasePostingCandidate,purchaseCreditList,'211','510'],
          ] as const) {
            const principal=await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({
              where:{submissionId:sourcePrincipal.id},
            });
            if (slug==='purchase') creditPurchasePartyId=principal.partyId;
            const creditNoteId=randomUUID();
            const commonCredit={
              creditNoteId,creditNoteReference:'SYN-NATIVE-CREDIT-'+slug.toUpperCase(),periodId:nativePeriodId,
              postingDate:'2026-01-02',reason:'Correct one synthetic source line',
              sourceReceiptId:null,sourceBasis:'Manually reviewed synthetic correction basis',
            };
            const creditAmount='1.250001';
            const previewBody=slug==='sales' ? {
              ...commonCredit,lines:[{originalLineNumber:1,amount:creditAmount}],previewDigest:'',reviewed:false,
            } : {
              ...commonCredit,originalInvoiceId:sourcePrincipal.invoiceId,supplierId:principal.partyId,
              payableRoleId:principal.controlRoleId,unlinkedExceptionRationale:'',
              lines:[{originalLineNumber:1,accountCode:ordinaryCode,amount:creditAmount}],
            };
            const previewPath=list+'/preview';
            const otherClient=creditBase.replace(nativeClient,randomUUID());
            await failure(await creditCall(previewPath,previewBody,roleWriter,otherClient),403,'scope.denied');
            await failure(await creditCall(previewPath,previewBody,roleReader),403,'scope.denied');
            await failure(await creditCall(previewPath,{...previewBody,lines:[{
              ...previewBody.lines[0],amount:1.250001,
            }]}),400,'request.invalid');
            await failure(await creditCall(previewPath,{...previewBody,sourceReceiptId:randomUUID()}),400,'request.invalid');
            await failure(await creditCall(previewPath,{...previewBody,lines:[...previewBody.lines,...previewBody.lines]}),400,'request.invalid');
            await failure(await creditCall(previewPath,{...previewBody,lines:[{...previewBody.lines[0],amount:'12.500001'}]}),400,'gate.blocked');
            await failure(await creditCall(previewPath,{...previewBody,postingDate:'2025-12-31'}),400,'gate.blocked');
            const preview=await nativeOkay(await creditCall(previewPath,previewBody));
            assert.equal(await db.nativeOperationalCreditSubmission.count({where:{creditNoteId}}),0);
            assert.deepEqual([preview.creditNoteId,preview.currency,preview.totalCredit,preview.originalAmount,
              preview.previouslyCredited,preview.remainingCreditLimit,preview.nativeCreditReturnOnly],
            [creditNoteId,'QAR',creditAmount,'12.500000','0.000000','12.500000',true]);
            assert.match(preview.digest,/^[a-f0-9]{64}$/);
            const commandId=randomUUID();
            const submitBody=slug==='sales'
              ? {...previewBody,commandId,previewDigest:preview.digest,reviewed:true}
              : {commandId,credit:previewBody,previewDigest:preview.digest,reviewed:true};
            await failure(await creditCall(list,{...submitBody,previewDigest:'0'.repeat(64)}),400,'revision.stale');
            await failure(await creditCall(list,{...submitBody,reviewed:false}),400,'request.invalid');
            const [one,two]=await Promise.all([creditCall(list,submitBody),creditCall(list,submitBody)]);
            const receipt=await nativeOkay(one);
            assert.deepEqual(await nativeOkay(two),receipt);
            await failure(await creditCall(previewPath,{...previewBody,creditNoteId:randomUUID(),
              creditNoteReference:commonCredit.creditNoteReference+'-RIVAL'}),400,'gate.blocked');
            assert.deepEqual([receipt.commandId,receipt.creditNoteId,receipt.kind,receipt.actorUserId,receipt.outcome,receipt.decisionId],
              [commandId,creditNoteId,'SUBMIT',fixtureUser,'SUBMITTED',null]);
            assert.match(receipt.intentHash,/^[a-f0-9]{64}$/);
            if (slug==='sales') assert.equal(receipt.invoiceId,sourcePrincipal.invoiceId);
            const creditScope={firmId,clientId:nativeClient};
            const submission=await db.nativeOperationalCreditSubmission.findUniqueOrThrow({
              where:{id:receipt.submissionId},include:{lines:true},
            });
            assert.deepEqual([submission.firmId,submission.clientId,submission.originalSubmissionId,submission.originalApprovalId,
              submission.originalOpenItemId],[firmId,nativeClient,sourcePrincipal.id,principal.approvalId,principal.id]);
            assert.equal(submission.lines.length,2);
            const creditSides=new Map(submission.lines.map(line=>[line.originalLineNumber,
              [line.accountCode,line.debit.toFixed(6),line.credit.toFixed(6)]]));
            const zeroCredit='0.000000';
            assert.deepEqual(creditSides.get(1),[ordinaryCode,slug==='sales'?creditAmount:zeroCredit,slug==='sales'?zeroCredit:creditAmount]);
            assert.deepEqual(creditSides.get(null),[controlCode,slug==='sales'?zeroCredit:creditAmount,slug==='sales'?creditAmount:zeroCredit]);
            assert.deepEqual(await nativeOkay(await creditCall(list,submitBody)),receipt);
            await failure(await creditCall(list,slug==='sales'
              ? {...submitBody,reason:'Changed retained synthetic request'}
              : {...submitBody,credit:{...previewBody,reason:'Changed retained synthetic request'}}),400,'idempotency.conflict');
            if (slug==='purchase') {
              await failure(await creditCall(list,{...submitBody,credit:{...previewBody,supplierId:randomUUID()}}),400,'idempotency.conflict');
            }
            const submitRecovery='/'+slug+'-credit-note-requests/'+commandId+'?kind=SUBMIT';
            assert.deepEqual(await nativeOkay(await creditCall(submitRecovery)),receipt);
            const reviewPreviewPath='/'+slug+'-credit-note-submissions/'+receipt.submissionId+'/preview';
            const reviewPath='/'+slug+'-credit-note-reviews';
            await failure(await creditCall(reviewPreviewPath),403,'scope.denied');
            await failure(await creditCall(reviewPreviewPath,undefined,roleReader,otherClient),403,'scope.denied');
            const reviewPreview=await nativeOkay(await creditCall(reviewPreviewPath,undefined,roleReader));
            assert.deepEqual([reviewPreview.submissionId,reviewPreview.canPost,reviewPreview.canReturn,reviewPreview.nativeCreditReturnOnly],
              [receipt.submissionId,false,true,true]);
            const independentlyReturn={
              commandId:randomUUID(),submissionId:receipt.submissionId,decision:'RETURN',
              reason:'Independently returned synthetic credit for correction',previewDigest:reviewPreview.digest,reviewed:true,
              ...(slug==='purchase'?{duplicateResolutionReason:''}:{}),
            };
            await failure(await creditCall(reviewPath,independentlyReturn),403,'scope.denied');
            await failure(await creditCall(reviewPath,{...independentlyReturn,decision:'APPROVE'},roleReader),400,'request.invalid');
            await failure(await creditCall(reviewPath,{...independentlyReturn,previewDigest:'0'.repeat(64)},roleReader),400,'revision.stale');
            const returned=await nativeOkay(await creditCall(reviewPath,independentlyReturn,roleReader));
            assert.deepEqual([returned.commandId,returned.creditNoteId,returned.submissionId,returned.actorUserId,returned.kind,returned.outcome],
              [independentlyReturn.commandId,creditNoteId,receipt.submissionId,roleReviewer,'REVIEW','RETURNED']);
            assert.ok(returned.decisionId);
            assert.deepEqual(await nativeOkay(await creditCall(reviewPath,independentlyReturn,roleReader)),returned);
            await failure(await creditCall(reviewPath,{...independentlyReturn,reason:'Changed retained review'},roleReader),400,'idempotency.conflict');
            const reviewRecovery='/'+slug+'-credit-note-requests/'+independentlyReturn.commandId+'?kind=REVIEW';
            assert.deepEqual(await nativeOkay(await creditCall(reviewRecovery,undefined,roleReader)),returned);
            const randomRecovery='/'+slug+'-credit-note-requests/'+randomUUID()+'?kind=REVIEW';
            await failure(await creditCall(randomRecovery,undefined,roleReader),404,'command.receipt-not-found');
            const listed=await nativeOkay(await creditCall(list));
            const row=listed.find((entry:{creditNoteId:string})=>entry.creditNoteId===creditNoteId);
            assert.ok(row);
            assert.deepEqual([row.submissionId,row.state,row.currency,row.amount,row.decision,row.nativeCreditReturnOnly],
              [receipt.submissionId,'RETURNED','QAR',creditAmount,'RETURN',true]);
            assert.equal(await db.nativeOperationalCreditSubmission.count({where:{...creditScope,id:receipt.submissionId}}),1);
            assert.equal(await db.nativeOperationalCreditReturn.count({where:{...creditScope,submissionId:receipt.submissionId}}),1);
            await assert.rejects(db.nativeOperationalCreditJournalLine.updateMany({
              where:{submissionId:receipt.submissionId},data:{description:'Blocked change to signed candidate lines'},
            }));
            assert.equal(await db.nativeOperationalJournalDraft.count({where:{id:reviewPreview.journalId}}),0);
            assert.deepEqual(await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{id:principal.id}}),principal);
          }
          if (process.env['RUN_NATIVE_CREDIT_BROWSER']==='1' && process.env['RUN_NATIVE_CREDIT_APPROVAL_BROWSER']!=='1') {
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                env:{...process.env,NATIVE_CREDIT_ORIGIN:creditOrigin,NATIVE_CREDIT_CLIENT_ID:nativeClient,
                  NATIVE_CREDIT_CLIENT_NAME:nativeClientName,NATIVE_CREDIT_PERIOD_ID:nativePeriodId,
                  NATIVE_CREDIT_SALES_INVOICE_ID:salePostingCandidate.invoiceId,
                  NATIVE_CREDIT_PURCHASE_INVOICE_ID:purchasePostingCandidate.invoiceId,
                  NATIVE_CREDIT_SUPPLIER_ID:creditPurchasePartyId,NATIVE_CREDIT_AP_ROLE_ID:apRoleId,
                  NATIVE_CREDIT_MAKER_COOKIE:cookie.split(';')[0],NATIVE_CREDIT_REVIEWER_COOKIE:roleReviewerCookie,
                  NATIVE_CREDIT_EXPENSE_CODE:'510'},stdio:'inherit',
              });
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native credit browser verification failed.')));
            });
          }
          assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)),creditLedgerBefore);
          assert.deepEqual(await nativeOkay(await invoiceAssurance(balancesPath)),outstanding);
          assert.deepEqual(await nativeOkay(await invoiceAssurance(reconcilePath)),controlReconciliation);
          // 149: approve separate exact credits; held read snapshots still represent prior posted state.
          const heldCreditLedger=await nativeOkay(await nativeLedger(signedLedgerPath));
          assert.deepEqual(heldCreditLedger,creditLedgerBefore);
          const heldCreditToken=heldCreditLedger.postingSnapshotThrough;
          const earlyCreditBalances=await nativeOkay(await invoiceAssurance(balancesPath));
          const earlyCreditControl=await nativeOkay(await invoiceAssurance(reconcilePath));
          const savedCreditPostingFlag=process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED'];
          process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED']='true';
          const approveCreditOrigin=await nativeListener();
          const approveCreditBase=approveCreditOrigin+'/api/ui/'+accountingPath;
          const approveCreditCall=(suffix:string,body?:object,auth=roleWriter,base=approveCreditBase)=>
            roleCall(suffix,body,auth,base);
          let approveCreditPower:Awaited<ReturnType<typeof roleGrant>>|undefined;
          try {
            for (const [ordinal,expected] of [
              {slug:'sales',principal:salePostingCandidate,list:saleCreditList,code:'410',control:'111',type:'SALES_CREDIT_NOTE',balanceKind:'SALES_CREDIT'},
              {slug:'purchase',principal:purchasePostingCandidate,list:purchaseCreditList,code:'510',control:'211',type:'PURCHASE_CREDIT_NOTE',balanceKind:'PURCHASE_CREDIT'},
            ].entries()) {
              const orig=await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{submissionId:expected.principal.id}});
              const creditNoteId=randomUUID();
              const amount='1.250001';
              const common={
                creditNoteId,creditNoteReference:'SYN-APPROVED-CREDIT-'+expected.slug.toUpperCase(),periodId:nativePeriodId,
                postingDate:'2026-01-02',reason:'Correct independently reviewed source invoice',
                sourceReceiptId:null,sourceBasis:'Manually retained synthetic correction basis',
              };
              const sales=expected.slug==='sales';
              const body=sales ? {
                ...common,lines:[{originalLineNumber:1,amount}],previewDigest:'',reviewed:false,
              } : {
                ...common,originalInvoiceId:expected.principal.invoiceId,supplierId:orig.partyId,
                payableRoleId:orig.controlRoleId,unlinkedExceptionRationale:'',
                lines:[{originalLineNumber:1,accountCode:expected.code,amount}],
              };
              const preview=await nativeOkay(await approveCreditCall(expected.list+'/preview',body));
              const submitId=randomUUID();
              const command=sales
                ? {...body,commandId:submitId,previewDigest:preview.digest,reviewed:true}
                : {commandId:submitId,credit:body,previewDigest:preview.digest,reviewed:true};
              const receipt=await nativeOkay(await approveCreditCall(expected.list,command));
              const reviewPath='/'+expected.slug+'-credit-note-submissions/'+receipt.submissionId+'/preview';
              const reviewAction='/'+expected.slug+'-credit-note-reviews';
              const beforeApproval=await nativeOkay(await approveCreditCall(reviewPath,undefined,roleReader));
              const approvalCommand={
                commandId:randomUUID(),submissionId:receipt.submissionId,decision:'APPROVE',
                reason:'Independent synthetic credit posting',reviewed:true,previewDigest:beforeApproval.digest,
                ...(sales?{}:{duplicateResolutionReason:''}),
              };
              if (!approveCreditPower) {
                assert.equal(beforeApproval.canPost,false);
                await failure(await approveCreditCall(reviewAction,approvalCommand,roleReader),403,'scope.denied');
                approveCreditPower=await roleGrant(roleReviewer,'NATIVE_CREDIT_APPROVE');
              }
              const ready=await nativeOkay(await approveCreditCall(reviewPath,undefined,roleReader));
              assert.equal(ready.canPost,true);
              const exact={...approvalCommand,previewDigest:ready.digest};
              await failure(await approveCreditCall(reviewAction,exact),403,'scope.denied');
              await failure(await approveCreditCall(reviewAction,exact,roleReader,
                approveCreditBase.replace(nativeClient,randomUUID())),403,'scope.denied');
              await failure(await approveCreditCall(reviewAction,{...exact,previewDigest:'0'.repeat(64)},roleReader),400,'revision.stale');
              const result=await nativeOkay(await approveCreditCall(reviewAction,exact,roleReader));
              assert.deepEqual([result.creditNoteId,result.submissionId,result.actorUserId,result.outcome],
                [creditNoteId,receipt.submissionId,roleReviewer,'POSTED']);
              assert.deepEqual(await nativeOkay(await approveCreditCall(reviewAction,exact,roleReader)),result);
              await failure(await approveCreditCall(reviewAction,{...exact,reason:'Changed approved request'},roleReader),400,'idempotency.conflict');
              const recovery='/'+expected.slug+'-credit-note-requests/'+exact.commandId+'?kind=REVIEW';
              assert.deepEqual(await nativeOkay(await approveCreditCall(recovery,undefined,roleReader)),result);
              const decision=await db.nativeOperationalCreditApproval.findUniqueOrThrow({where:{id:result.decisionId}});
              const creditItem=await db.nativeOperationalCreditOpenItem.findUniqueOrThrow({where:{submissionId:receipt.submissionId}});
              assert.deepEqual([creditItem.originalOpenItemId,creditItem.approvalId,creditItem.originalInvoiceId,
                creditItem.originalAmount.toFixed(6),creditItem.direction,creditItem.controlAccountId],
                [orig.id,decision.id,expected.principal.invoiceId,amount,sales?'CREDIT':'DEBIT',orig.controlAccountId]);
              assert.equal(await db.nativeOperationalCreditReturn.count({where:{submissionId:receipt.submissionId}}),0);
              const posted=await nativeOkay(await nativeLedger(signedLedgerPath+'&sourceType='+expected.type));
              assert.equal(BigInt(posted.postingSnapshotThrough),BigInt(heldCreditToken)+1n+BigInt(ordinal));
              assert.equal(posted.entries.length,2);
              for(const row of posted.entries) {
                assert.deepEqual([row.creditNoteId,row.creditSubmissionId,row.journalId,row.sourceType],
                  [creditNoteId,receipt.submissionId,creditItem.journalId,expected.type]);
                assert.equal(row.invoiceId,undefined);
              }
              const controlLeg=posted.entries.find((row:{accountCode:string})=>row.accountCode===expected.control);
              assert.deepEqual([controlLeg?.debit,controlLeg?.credit],sales?['0.000000',amount]:[amount,'0.000000']);
              assert.deepEqual(await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{id:orig.id}}),orig);
            }
            assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath+'&postingSnapshotThrough='+heldCreditToken)),heldCreditLedger);
            assert.deepEqual(await nativeOkay(await invoiceAssurance(balancesPath)),earlyCreditBalances);
            assert.deepEqual(await nativeOkay(await invoiceAssurance(reconcilePath)),earlyCreditControl);
            const cutoffBalances=await nativeOkay(await invoiceAssurance(balancesPath.replace('2026-01-01','2026-01-02')));
            assert.equal(cutoffBalances.length,4);
            for(const creditKind of ['SALES_CREDIT','PURCHASE_CREDIT']) {
              const row=cutoffBalances.find((x:{kind:string})=>x.kind===creditKind);
              assert.deepEqual([row.nativeInvoiceOnly,row.nativeInvoiceAndCreditOnly,row.originalAmount,row.appliedAmount,row.openAmount,row.dueDate,row.status],
                [false,true,'1.250001','0.000000','1.250001',null,'OUTSTANDING']);
            }
            for(const principalKind of ['SALES_INVOICE','PURCHASE_INVOICE']) {
              const row=cutoffBalances.find((x:{kind:string})=>x.kind===principalKind);
              assert.deepEqual([row.originalAmount,row.appliedAmount,row.openAmount],['12.500000','0.000000','12.500000']);
            }
            const combined=await nativeOkay(await invoiceAssurance(reconcilePath.replace('2026-01-01','2026-01-02')));
            assert.deepEqual([combined.nativeInvoiceOnly,combined.nativeInvoiceAndCreditOnly,combined.reconciled,combined.allocationBasis,
              combined.unlinkedOpenItemCount],[false,true,true,'NO_SETTLEMENTS_SUPPORTED',0]);
            assert.deepEqual(combined.accounts.map((r:{role:string;ledgerBalance:string;openItemBalance:string;difference:string;openItemCount:number})=>
              [r.role,r.ledgerBalance,r.openItemBalance,r.difference,r.openItemCount]),[
              ['AP','11.249999','11.249999','0.000000',2],['AR','11.249999','11.249999','0.000000',2],
            ]);
            // 150: same posted principals, separately approved linked movements; no ledger mutation.
            const allocationOrigin=await nativeListener();
            const allocationBase=allocationOrigin+'/api/ui/'+accountingPath;
            const allocationCall=(suffix:string,body?:object,auth=roleWriter,base=allocationBase)=>
              roleCall(suffix,body,auth,base);
            const allocationHistory='/open-item-allocations/history?page=0&pageSize=25';
            const allocationPending='/open-item-allocation-submissions';
            const allocationPreview='/open-item-allocations/preview';
            const allocationSubmit='/open-item-allocations/submit';
            const allocationReview='/open-item-allocation-reviews';
            const allocationDate='2026-01-02';
            const beforeAllocationLedger=await nativeOkay(await nativeLedger(signedLedgerPath));
            const saleInvoiceOpen=await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{submissionId:salePostingCandidate.id}});
            const purchaseInvoiceOpen=await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{submissionId:purchasePostingCandidate.id}});
            const saleCreditOpen=await db.nativeOperationalCreditOpenItem.findFirstOrThrow({where:{
              firmId,clientId:nativeClient,originalOpenItemId:saleInvoiceOpen.id,
            }});
            const purchaseCreditOpen=await db.nativeOperationalCreditOpenItem.findFirstOrThrow({where:{
              firmId,clientId:nativeClient,originalOpenItemId:purchaseInvoiceOpen.id,
            }});
            await failure(await allocationCall(allocationHistory),403,'scope.denied');
            await failure(await allocationCall(allocationPending,undefined,roleReader),403,'scope.denied');
            const allocationWriterRead=await roleGrant(fixtureUser,'NATIVE_OPEN_ITEM_READ');
            const allocationMakerPower=await roleGrant(fixtureUser,'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE');
            const allocationReviewPower=await roleGrant(roleReviewer,'NATIVE_OPEN_ITEM_ALLOCATE_REVIEW');
            try {
              const fixtureAction={
                sourceKind:'SALES_CREDIT',sourceItemId:saleCreditOpen.id,disposition:'ALLOCATE',
                reference:'SYN-LINKED-ALLOC-150',reason:'Synthetic paired allocation',
                lines:[{lineNumber:1,targetKind:'SALES_INVOICE',targetOpenItemId:saleInvoiceOpen.id,amount:'0.750001',
                  reversesAllocationLineId:null as string|null}],
              };
              const foreignAllocationBase=allocationBase.replace(nativeClient,randomUUID());
              const previewAllocation=(action:typeof fixtureAction,commandId=randomUUID(),auth=roleWriter,base=allocationBase)=>
                allocationCall(allocationPreview,{...action,commandId,previewDigest:'',reviewed:false},auth,base);
              await failure(await previewAllocation(fixtureAction,randomUUID(),roleWriter,foreignAllocationBase),403,'scope.denied');
              await failure(await previewAllocation(fixtureAction,randomUUID(),roleReader),403,'scope.denied');
              await failure(await previewAllocation({...fixtureAction,lines:[{...fixtureAction.lines[0]!,
                targetKind:'PURCHASE_INVOICE',targetOpenItemId:purchaseInvoiceOpen.id}]}),400,'mapping.invalid');
              // AC-19: a credit cannot settle more than it, or the invoice, still has open.
              await failure(await previewAllocation({...fixtureAction,lines:[{...fixtureAction.lines[0]!,amount:'9999.000000'}]}),400,'gate.blocked');
              const assertDateScope=async(expectedSaleApplied:string,creditOpen:string,invoiceOpen:string,hasAllocation:boolean)=>{
                assert.deepEqual(await nativeOkay(await invoiceAssurance(balancesPath)),earlyCreditBalances);
                assert.deepEqual(await nativeOkay(await invoiceAssurance(reconcilePath)),earlyCreditControl);
                const now=await nativeOkay(await invoiceAssurance(balancesPath.replace('2026-01-01',allocationDate)));
                const sCredit=now.find((x:{openItemId:string})=>x.openItemId===saleCreditOpen.id);
                const sInvoice=now.find((x:{openItemId:string})=>x.openItemId===saleInvoiceOpen.id);
                assert.deepEqual([sCredit.appliedAmount,sInvoice.appliedAmount,sCredit.openAmount,sInvoice.openAmount],
                  [expectedSaleApplied,expectedSaleApplied,creditOpen,invoiceOpen]);
                assert.equal(sCredit.status,hasAllocation?'PARTIAL':'OUTSTANDING');
                assert.equal(sInvoice.status,hasAllocation?'PARTIAL':'OUTSTANDING');
                const nowControl=await nativeOkay(await invoiceAssurance(reconcilePath.replace('2026-01-01',allocationDate)));
                assert.equal(nowControl.allocationBasis,hasAllocation
                  ? 'CURRENT_APPROVED_NATIVE_LINKED_ALLOCATIONS_ON_VISIBLE_PRINCIPALS' : 'NO_SETTLEMENTS_SUPPORTED');
                assert.equal(nowControl.reconciled,true);
                assert.deepEqual(nowControl.accounts,combined.accounts);
                assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)),beforeAllocationLedger);
              };
              const executePair=async(action:typeof fixtureAction,oldAvailable:string)=>{
                const commandId=randomUUID();
                const preview=await nativeOkay(await previewAllocation(action,commandId));
                assert.deepEqual([preview.sourceItemId,preview.disposition,preview.currency,preview.sourceOriginalAmount,preview.sourceAvailableAmount],
                  [saleCreditOpen.id,action.disposition,'QAR','1.250001',oldAvailable]);
                assert.match(preview.digest,/^[a-f0-9]{64}$/);
                const command={...action,commandId,previewDigest:preview.digest,reviewed:true};
                await failure(await allocationCall(allocationSubmit,{...command,previewDigest:'0'.repeat(64)}),400,'revision.stale');
                const submitted=await nativeOkay(await allocationCall(allocationSubmit,command));
                assert.deepEqual([submitted.commandId,submitted.outcome,submitted.decisionId],[commandId,'SUBMITTED',null]);
                assert.deepEqual(await nativeOkay(await allocationCall(allocationSubmit,command)),submitted);
                await failure(await allocationCall(allocationSubmit,{...command,reason:'Changed exact retained command'}),400,'idempotency.conflict');
                const recovery='/open-item-allocation-requests/'+commandId+'?kind=SUBMIT';
                const found=await nativeOkay(await allocationCall(recovery));
                assert.deepEqual([found.found,found.receipt.commandId,found.receipt.actorUserId,found.receipt.submissionId],
                  [true,commandId,fixtureUser,submitted.submissionId]);
                const pending=await nativeOkay(await allocationCall(allocationPending,undefined,roleReader));
                assert.ok(pending.some((entry:{submissionId:string;nativeLinkedAllocationOnly:boolean})=>
                  entry.submissionId===submitted.submissionId&&entry.nativeLinkedAllocationOnly));
                const reviewPreviewPath=allocationPending+'/'+submitted.submissionId+'/preview';
                await failure(await allocationCall(reviewPreviewPath),403,'scope.denied');
                const review=await nativeOkay(await allocationCall(reviewPreviewPath,undefined,roleReader));
                assert.deepEqual([review.submissionId,review.canApprove,review.canReturn],[submitted.submissionId,true,true]);
                const approve={commandId:randomUUID(),submissionId:submitted.submissionId,decision:'APPROVE',
                  reason:'Independent synthetic linked action review',previewDigest:review.digest,reviewed:true};
                await failure(await allocationCall(allocationReview,approve),403,'scope.denied');
                await failure(await allocationCall(allocationReview,{...approve,previewDigest:'0'.repeat(64)},roleReader),400,'revision.stale');
                const approved=await nativeOkay(await allocationCall(allocationReview,approve,roleReader));
                assert.deepEqual([approved.commandId,approved.submissionId,approved.outcome],[approve.commandId,submitted.submissionId,'APPROVED']);
                assert.ok(approved.decisionId);
                assert.deepEqual(await nativeOkay(await allocationCall(allocationReview,approve,roleReader)),approved);
                const recovered=await nativeOkay(await allocationCall('/open-item-allocation-requests/'+approve.commandId+'?kind=REVIEW',undefined,roleReader));
                assert.deepEqual([recovered.found,recovered.receipt.decisionId,recovered.receipt.actorUserId],[true,approved.decisionId,roleReviewer]);
                return approved;
              };
              await assertDateScope('0.000000','1.250001','12.500000',false);
              // Competing instructions do not reserve or silently consume a principal.
              const rivalInput={...fixtureAction,reference:'SYN-COMPETING-150'};
              const rivalCommand=randomUUID();
              const rivalBasis=await nativeOkay(await previewAllocation(rivalInput,rivalCommand));
              const rival=await nativeOkay(await allocationCall(allocationSubmit,{...rivalInput,commandId:rivalCommand,
                reviewed:true,previewDigest:rivalBasis.digest}));
              const rivalPath=allocationPending+'/'+rival.submissionId+'/preview';
              const firstReview=await nativeOkay(await allocationCall(rivalPath,undefined,roleReader));
              assert.equal(firstReview.canApprove,true);
              assert.notEqual(firstReview.digest,rivalBasis.digest);
              const missing=await nativeOkay(await allocationCall('/open-item-allocation-requests/'+randomUUID()+'?kind=SUBMIT'));
              assert.deepEqual(missing,{found:false,receipt:null});
              const allocated=await executePair(fixtureAction,'1.250001');
              const staleReview={commandId:randomUUID(),decision:'APPROVE',reason:'Competing instruction',
                submissionId:rival.submissionId,previewDigest:firstReview.digest,reviewed:true};
              await failure(await allocationCall(allocationReview,staleReview,roleReader),400,'revision.stale');
              const movedReview=await nativeOkay(await allocationCall(rivalPath,undefined,roleReader));
              assert.deepEqual([movedReview.canApprove,movedReview.canReturn],[false,true]);
              await failure(await allocationCall(allocationReview,{...staleReview,previewDigest:movedReview.digest},roleReader),400,'gate.blocked');
              const returnCommand={...staleReview,commandId:randomUUID(),decision:'RETURN',previewDigest:movedReview.digest};
              const returned=await nativeOkay(await allocationCall(allocationReview,returnCommand,roleReader));
              assert.equal(returned.outcome,'RETURNED');
              assert.deepEqual(await nativeOkay(await allocationCall(allocationReview,returnCommand,roleReader)),returned);
              assert.deepEqual(await nativeOkay(await allocationCall(allocationPending,undefined,roleReader)),[]);
              await assertDateScope('0.750001','0.500000','11.749999',true);
              const history=await nativeOkay(await allocationCall(allocationHistory,undefined,roleReader));
              assert.equal(history.nativeLinkedAllocationOnly,true);
              const line=history.lines.find((row:{submissionId:string})=>row.submissionId===allocated.submissionId);
              assert.deepEqual([line.sourceItemId,line.targetOpenItemId,line.originalAmount,line.reversedAmount,line.reversibleAmount],
                [saleCreditOpen.id,saleInvoiceOpen.id,'0.750001','0.000000','0.750001']);
              const partialReversal={...fixtureAction,disposition:'UNALLOCATE',reference:'SYN-LINKED-UNALLOC-150',
                lines:[{...fixtureAction.lines[0]!,amount:'0.250000',reversesAllocationLineId:line.allocationLineId}]};
              const unallocated=await executePair(partialReversal,'0.500000');
              await assertDateScope('0.500001','0.750000','11.999999',true);
              const historyAfter=await nativeOkay(await allocationCall(allocationHistory,undefined,roleReader));
              const lineAfter=historyAfter.lines.find((row:{allocationLineId:string})=>row.allocationLineId===line.allocationLineId);
              assert.deepEqual([lineAfter.originalAmount,lineAfter.reversedAmount,lineAfter.reversibleAmount],['0.750001','0.250000','0.500001']);
              const effects=await db.$queryRaw<{submissionId:string;signed:string}[]>`
                SELECT "submissionId"::text,"signedAmount"::text AS signed FROM "NativeOpenItemAllocationEffect"
                WHERE ("firmId","clientId","periodId","sourceItemId","targetOpenItemId")=(
                  ${firmId}::uuid,${nativeClient}::uuid,${nativePeriodId}::uuid,${saleCreditOpen.id}::uuid,${saleInvoiceOpen.id}::uuid)
              `;
              assert.deepEqual(new Map(effects.map(x=>[x.submissionId,x.signed])),
                new Map([[allocated.submissionId,'0.750001'],[unallocated.submissionId,'-0.250000']]));
              assert.deepEqual(await db.nativeOperationalCreditOpenItem.findUniqueOrThrow({where:{id:saleCreditOpen.id}}),saleCreditOpen);
              assert.deepEqual(await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({where:{id:saleInvoiceOpen.id}}),saleInvoiceOpen);
              if (process.env['RUN_NATIVE_ALLOCATION_BROWSER']==='1') {
                await new Promise<void>((done,reject)=>{
                  const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                    env:{...process.env,NATIVE_ALLOCATION_ORIGIN:allocationOrigin,NATIVE_ALLOCATION_CLIENT_ID:nativeClient,
                      NATIVE_ALLOCATION_CLIENT_NAME:nativeClientName,NATIVE_ALLOCATION_PERIOD_ID:nativePeriodId,
                      NATIVE_ALLOCATION_MAKER_COOKIE:cookie.split(';')[0],NATIVE_ALLOCATION_REVIEWER_COOKIE:roleReviewerCookie,
                      NATIVE_ALLOCATION_CREDIT_OPEN_ITEM_ID:purchaseCreditOpen.id,NATIVE_ALLOCATION_INVOICE_OPEN_ITEM_ID:purchaseInvoiceOpen.id,
                      NATIVE_ALLOCATION_AS_OF:allocationDate,NATIVE_ALLOCATION_AMOUNT:'0.600001'},stdio:'inherit',
                  });
                  child.once('error',reject);
                  child.once('exit',code=>code===0?done():reject(new Error('Native allocation browser verification failed.')));
                });
              }
            } finally {
              for(const grant of [allocationWriterRead,allocationMakerPower,allocationReviewPower]) {
                await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
            }
            await failure(await allocationCall(allocationHistory),403,'scope.denied');
            await failure(await allocationCall(allocationPending,undefined,roleReader),403,'scope.denied');
            if (process.env['RUN_NATIVE_CREDIT_BROWSER']==='1' && process.env['RUN_NATIVE_CREDIT_APPROVAL_BROWSER']==='1') {
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_CREDIT_ORIGIN:approveCreditOrigin,NATIVE_CREDIT_CLIENT_ID:nativeClient,
                    NATIVE_CREDIT_CLIENT_NAME:nativeClientName,NATIVE_CREDIT_PERIOD_ID:nativePeriodId,
                    NATIVE_CREDIT_SALES_INVOICE_ID:salePostingCandidate.invoiceId,
                    NATIVE_CREDIT_PURCHASE_INVOICE_ID:purchasePostingCandidate.invoiceId,
                    NATIVE_CREDIT_SUPPLIER_ID:creditPurchasePartyId,NATIVE_CREDIT_AP_ROLE_ID:apRoleId,
                    NATIVE_CREDIT_MAKER_COOKIE:cookie.split(';')[0],NATIVE_CREDIT_REVIEWER_COOKIE:roleReviewerCookie,
                    NATIVE_CREDIT_EXPENSE_CODE:'510'},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native credit browser verification failed.')));
              });
            }
          } finally {
            if (approveCreditPower) await db.roleGrant.update({where:{id:approveCreditPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            if (savedCreditPostingFlag===undefined) delete process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED'];
            else process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED']=savedCreditPostingFlag;
          }
          for (const grant of [creditSubmitPower,creditReviewPower]) {
            await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await failure(await creditCall(saleCreditList),403,'scope.denied');
          await failure(await creditCall(purchaseCreditList,undefined,roleReader),403,'scope.denied');
          // 151: retain existing real native principals; record completed external settlements as drafts only.
          const settlementOrigin=await nativeListener();
          const settlementBase=settlementOrigin+'/api/ui/'+accountingPath;
          const settlement=(suffix:string,body?:object,auth=roleWriter,base=settlementBase)=>roleCall(suffix,body,auth,base);
          const optionsPath='/manual-settlement-options?postingDate=2026-01-02&sourceKind=';
          const draftPath='/manual-settlements';
          const savedSettlementLedger=await nativeOkay(await nativeLedger(signedLedgerPath));
          const savedSettlementBalances=await nativeOkay(await invoiceAssurance(balancesPath.replace('2026-01-01','2026-01-02')));
          await failure(await settlement(optionsPath+'SALES_RECEIPT'),403,'scope.denied');
          const manualSettlementPower=await roleGrant(fixtureUser,'NATIVE_MANUAL_SETTLEMENT_DRAFT');
          try {
            for (const [kind,party,wrongParty,cashDebit,controlDebit,control] of [
              ['SALES_RECEIPT',invoiceCustomer,invoiceSupplier,true,false,'111'],
              ['SUPPLIER_PAYMENT',invoiceSupplier,invoiceCustomer,false,true,'211'],
            ] as const) {
              const opts=await nativeOkay(await settlement(optionsPath+kind));
              assert.ok(opts.periods.some((x:{id:string;currency:string})=>x.id===nativePeriodId&&x.currency==='QAR'));
              assert.ok(opts.counterparties.some((x:{id:string})=>x.id===party));
              assert.ok(!opts.counterparties.some((x:{id:string})=>x.id===wrongParty));
              assert.ok(opts.cashAccounts.some((x:{accountCode:string})=>x.accountCode==='101'));
              assert.ok(!opts.cashAccounts.some((x:{accountCode:string})=>['111','211'].includes(x.accountCode)));
              await failure(await settlement(optionsPath+kind,undefined,roleReader),403,'scope.denied');
              await failure(await settlement(optionsPath+kind,undefined,roleWriter,settlementBase.replace(nativeClient,randomUUID())),403,'scope.denied');
              const amount='1.250001';
              const request={commandId:randomUUID(),periodId:nativePeriodId,counterpartyId:party,sourceKind:kind,
                journalNumber:'SYN-MANUAL-SETTLEMENT-'+kind,description:'Synthetic externally completed event, drafted only',
                postingDate:'2026-01-02',cashAccountCode:'101',amount,reference:'SYN-EXT-SETTLEMENT-'+kind,
                evidenceReference:'Synthetic external evidence reference',previewDigest:'',reviewed:false};
              const recover='/manual-settlement-requests/'+request.commandId;
              assert.deepEqual(await nativeOkay(await settlement(recover)),{found:false,clientId:nativeClient,
                actorUserId:fixtureUser,commandId:request.commandId,intentHash:null,receipt:null,draft:null,nativeSettlementDraftOnly:true});
              await failure(await settlement(draftPath+'/preview',{...request,counterpartyId:wrongParty}),400,'mapping.invalid');
              await failure(await settlement(draftPath+'/preview',{...request,cashAccountCode:control}),400,'mapping.invalid');
              const previewHttp=await settlement(draftPath+'/preview',request);
              const intent=previewHttp.headers.get('X-AuditSphere-Intent-Hash');
              assert.match(intent??'',/^[a-f0-9]{64}$/);
              const preview=await nativeOkay(previewHttp);
              assert.deepEqual([preview.clientId,preview.periodId,preview.counterpartyId,preview.sourceKind,preview.currency,
                preview.amount,preview.controlAccountCode,preview.cashAccountCode],
                [nativeClient,nativePeriodId,party,kind,'QAR',amount,control,'101']);
              assert.match(preview.digest,/^[a-f0-9]{64}$/);
              const save={...request,previewDigest:preview.digest,reviewed:true};
              await failure(await settlement(draftPath,{...save,reviewed:false}),400,'request.invalid');
              await failure(await settlement(draftPath,{...save,previewDigest:'0'.repeat(64)}),400,'revision.stale');
              const receipt=await nativeOkay(await settlement(draftPath,save));
              assert.deepEqual([receipt.commandId,receipt.outcome],[request.commandId,'DRAFT']);
              assert.deepEqual(await nativeOkay(await settlement(draftPath,save)),receipt);
              await failure(await settlement(draftPath,{...save,evidenceReference:'Changed retained evidence'}),400,'idempotency.conflict');
              const recovery=await nativeOkay(await settlement(recover));
              const {draft,...confirmation}=recovery;
              assert.deepEqual(confirmation,{found:true,clientId:nativeClient,actorUserId:fixtureUser,commandId:request.commandId,
                intentHash:intent,receipt,nativeSettlementDraftOnly:true});
              assert.deepEqual([draft.journalId,draft.journalNumber,draft.description,draft.postingDate,draft.status,draft.revision],
                [receipt.journalId,request.journalNumber,request.description,request.postingDate,'DRAFT','1']);
              assert.deepEqual(draft.lines.map((entry:{lineNumber:number;accountCode:string;debit:string;credit:string})=>
                [entry.lineNumber,entry.accountCode,entry.debit,entry.credit]),[
                [1,cashDebit?'101':control,amount,'0.000000'],[2,cashDebit?control:'101','0.000000',amount]]);
              await failure(await settlement(draftPath+'/preview',{...request,commandId:randomUUID(),
                journalNumber:'SYN-OTHER-'+kind,reference:request.reference.toLowerCase()}),400,'idempotency.conflict');
              const reviewerSettlementPower=await roleGrant(roleReviewer,'NATIVE_MANUAL_SETTLEMENT_DRAFT');
              try {
                assert.deepEqual(await nativeOkay(await settlement(recover,undefined,roleReader)),{found:false,clientId:nativeClient,
                  actorUserId:roleReviewer,commandId:request.commandId,intentHash:null,receipt:null,draft:null,nativeSettlementDraftOnly:true});
              } finally {
                await db.roleGrant.update({where:{id:reviewerSettlementPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
              const stored=await db.nativeManualSettlementDraft.findUniqueOrThrow({where:{journalId:receipt.journalId},include:{lines:true}});
              assert.deepEqual([stored.actorId,stored.periodId,stored.counterpartyId,stored.status,stored.revision,stored.amount.toFixed(6)],
                [fixtureUser,nativePeriodId,party,'DRAFT',1n,amount]);
              assert.equal(stored.lines.length,2);
              for(const [code,debitSide] of [['101',cashDebit],[control,controlDebit]] as const) {
                const line=stored.lines.find(l=>l.accountId===accountId(code));
                assert.deepEqual([line?.debit.toFixed(6),line?.credit.toFixed(6)],debitSide?[amount,'0.000000']:['0.000000',amount]);
              }
              assert.equal(await db.nativeOperationalJournalDraft.count({where:{id:stored.journalId}}),0);
            }
            if(process.env['RUN_NATIVE_MANUAL_SETTLEMENT_BROWSER']==='1') {
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_MANUAL_SETTLEMENT_ORIGIN:settlementOrigin,NATIVE_MANUAL_SETTLEMENT_CLIENT_ID:nativeClient,
                    NATIVE_MANUAL_SETTLEMENT_CLIENT_NAME:nativeClientName,NATIVE_MANUAL_SETTLEMENT_STAFF_COOKIE:cookie.split(';')[0],
                    NATIVE_MANUAL_SETTLEMENT_PERIOD_ID:nativePeriodId,NATIVE_MANUAL_SETTLEMENT_CUSTOMER_ID:invoiceCustomer,
                    NATIVE_MANUAL_SETTLEMENT_CUSTOMER_NAME:invoiceCustomerName,NATIVE_MANUAL_SETTLEMENT_SUPPLIER_ID:invoiceSupplier,
                    NATIVE_MANUAL_SETTLEMENT_SUPPLIER_NAME:invoiceSupplierName,NATIVE_MANUAL_SETTLEMENT_CASH_ACCOUNT_CODE:'101',
                    NATIVE_MANUAL_SETTLEMENT_POSTING_DATE:'2026-01-02',NATIVE_MANUAL_SETTLEMENT_AMOUNT:'1.250001'},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native manual settlement browser verification failed.')));
              });
            }
            assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)),savedSettlementLedger);
            assert.deepEqual(await nativeOkay(await invoiceAssurance(balancesPath.replace('2026-01-01','2026-01-02'))),savedSettlementBalances);
          } finally {
            await db.roleGrant.update({where:{id:manualSettlementPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await failure(await settlement(optionsPath+'SALES_RECEIPT'),403,'scope.denied');
          // 152–153 exact source capture, actual scoped native books and immutable artifact bytes.
          const captureOrigin=await nativeListener();
          const captureBase=captureOrigin+'/api/ui/'+accountingPath;
          const captureCall=(suffix:string,body?:object,auth:Record<string,string>=roleWriter,base=captureBase)=>roleCall(suffix,body,auth,base);
          const captureTb='/native-tb-sources',captureGl='/native-gl-sources';
          const captureAsOf='2026-12-31';
          const captureCommon={clientId:nativeClient,engagementId:nativeSeat,periodLedgerReviewed:true};
          const captureTbBody={...captureCommon,requestId:randomUUID(),periodId:nativePeriodId,expectedPeriodRevision:'1',
            asOfDate:captureAsOf,legalEntityKey:'SYNTHETIC-NATIVE-BOOKS-152',evidenceReference:'SYNTHETIC-DIRECT-NATIVE-TB-152',
            reviewed:false,allowActivityOnly:!openingApprovedForLedger};
          const captureLedgerBaseline=await nativeOkay(await nativeLedger(signedLedgerPath));
          await failure(await captureCall(captureTb+'/preview',captureTbBody),403,'scope.denied');
          const capturePower=await roleGrant(fixtureUser,'NATIVE_LEDGER_CAPTURE');
          try {
            await failure(await captureCall(captureTb+'/preview',captureTbBody,roleReader),403,'scope.denied');
            await failure(await captureCall(captureTb+'/preview',captureTbBody,roleWriter,captureBase.replace(nativeClient,randomUUID())),403,'scope.denied');
            if (!openingApprovedForLedger)
              await failure(await captureCall(captureTb+'/preview',{...captureTbBody,allowActivityOnly:false}),400,'gate.blocked');
            const tbPreview=(await nativeOkay(await captureCall(captureTb+'/preview',captureTbBody))).value;
            assert.deepEqual([tbPreview.activityOnly,tbPreview.currency],[!openingApprovedForLedger,'QAR']);
            assert.ok(tbPreview.rowCount>0);
            const tbSave={...captureTbBody,reviewBasis:tbPreview.reviewBasis,reviewed:true};
            const captureLookup=(id:string,kind:'TB'|'GL',auth:Record<string,string>=roleWriter)=>
              captureCall('/native-ledger-capture-requests/'+id+'?kind='+kind,undefined,auth);
            assert.deepEqual(await nativeOkay(await captureLookup(captureTbBody.requestId,'TB')),{found:false,receipt:null});
            const captureHold=await db.engagementHold.create({data:{id:randomUUID(),firmId,clientId:nativeClient,
              engagementId:nativeSeat,kind:'PROFESSIONAL',reason:'Synthetic exact capture hold',createdAt:new Date()}});
            try {
              const refused=await captureCall(captureTb+'/seal',tbSave);
              assert.ok([400,409].includes(refused.status),await refused.clone().text());
              assert.equal((await refused.json()).code,'gate.blocked');
            } finally {await db.engagementHold.update({where:{id:captureHold.id},data:{releasedAt:new Date()}});}
            const refreshedTb=(await nativeOkay(await captureCall(captureTb+'/preview',captureTbBody))).value;
            const tbExact={...tbSave,reviewBasis:refreshedTb.reviewBasis};
            const tbWrap=await nativeOkay(await captureCall(captureTb+'/seal',tbExact));
            const tb=tbWrap.value;
            assert.deepEqual([tb.clientId,tb.engagementId,tb.periodId,tb.asOfDate,tb.activityOnly,tb.isCurrent],
              [nativeClient,nativeSeat,nativePeriodId,captureAsOf,!openingApprovedForLedger,true]);
            assert.deepEqual(await nativeOkay(await captureCall(captureTb+'/seal',tbExact)),tbWrap);
            assert.deepEqual(await nativeOkay(await captureLookup(captureTbBody.requestId,'TB')),{found:true,receipt:tbWrap});
            assert.deepEqual(await nativeOkay(await captureCall(captureTb+'/'+tb.datasetId)),tb);
            const assertCaptureArtifact=(artifact:{manifestJson:string;generatedRowsJson:string;manifestHash:string;generatedRowsHash:string;isCurrent:boolean},view:{manifestHash:string;generatedRowsHash:string})=>{
              const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
              assert.deepEqual([digest(artifact.manifestJson),digest(artifact.generatedRowsJson),artifact.isCurrent],
                [view.manifestHash,view.generatedRowsHash,true]);
              assert.deepEqual([artifact.manifestHash,artifact.generatedRowsHash],[view.manifestHash,view.generatedRowsHash]);
            };
            assertCaptureArtifact(await nativeOkay(await captureCall(captureTb+'/'+tb.datasetId+'/artifact')),tb);
            const glRequest={...captureCommon,requestId:randomUUID(),trialBalanceDatasetId:tb.datasetId,
              expectedTrialBalanceSourceHash:tb.sourceIdentityHash,evidenceReference:'SYNTHETIC-DIRECT-NATIVE-GL-153',reviewed:false};
            if(!openingApprovedForLedger) {
              await failure(await captureCall(captureGl+'/preview',glRequest),400,'gate.blocked');
            } else {
              const glPreview=(await nativeOkay(await captureCall(captureGl+'/preview',glRequest))).value;
              assert.equal(glPreview.trialBalanceDatasetId,tb.datasetId);
              assert.ok(glPreview.lineCount>=2&&glPreview.transactionCount>0);
              assert.equal(glPreview.totalDebit,glPreview.totalCredit);
              assert.ok(glPreview.nativeOpening.openingId);
              const glSave={...glRequest,reviewBasis:glPreview.reviewBasis,reviewed:true};
              const glWrap=await nativeOkay(await captureCall(captureGl+'/seal',glSave));
              const gl=glWrap.value;
              assert.deepEqual([gl.trialBalanceDatasetId,gl.periodId,gl.isCurrent],[tb.datasetId,nativePeriodId,true]);
              assert.deepEqual(await nativeOkay(await captureCall(captureGl+'/seal',glSave)),glWrap);
              assert.deepEqual(await nativeOkay(await captureLookup(glRequest.requestId,'GL')),{found:true,receipt:glWrap});
              assert.deepEqual(await nativeOkay(await captureCall(captureGl+'/'+gl.importBatchId)),gl);
              assertCaptureArtifact(await nativeOkay(await captureCall(captureGl+'/'+gl.importBatchId+'/artifact')),gl);
            }
            const otherCapturePower=await roleGrant(roleReviewer,'NATIVE_LEDGER_CAPTURE');
            try {assert.deepEqual(await nativeOkay(await captureLookup(captureTbBody.requestId,'TB',roleReader)),{found:false,receipt:null});}
            finally {await db.roleGrant.update({where:{id:otherCapturePower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});}
            if(process.env['RUN_NATIVE_LEDGER_CAPTURE_BROWSER']==='1') {
              assert.ok(openingApprovedForLedger,'Native capture browser needs an independently approved opening');
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_LEDGER_CAPTURE_ORIGIN:captureOrigin,NATIVE_LEDGER_CAPTURE_CLIENT_ID:nativeClient,
                    NATIVE_LEDGER_CAPTURE_CLIENT_NAME:nativeClientName,NATIVE_LEDGER_CAPTURE_ENGAGEMENT_ID:nativeSeat,
                    NATIVE_LEDGER_CAPTURE_PERIOD_ID:nativePeriodId,NATIVE_LEDGER_CAPTURE_STAFF_COOKIE:cookie.split(';')[0],
                    NATIVE_LEDGER_CAPTURE_AS_OF:captureAsOf},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native ledger capture browser verification failed.')));
              });
            }
            assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)),captureLedgerBaseline);
            // Advance only the synthetic ledger after both seals. A retained source is historical,
            // not a live query: preserve its original bytes but never claim it is still current.
            const afterSeal=await nativeOkay(await captureCall(journalPath,{
              ...journal,journalNumber:'NATIVE-HTTP-POST-AFTER-CAPTURE',
            }));
            const afterSealPath=journalPath+'/'+afterSeal.id;
            const writerPreview=await nativeOkay(await captureCall(afterSealPath+'/preview'));
            await nativeOkay(await captureCall(afterSealPath+'/submit',{
              revision:'1',previewDigest:writerPreview.digest,reviewed:true,
            }));
            const afterSealReview=await nativeOkay(await captureCall(afterSealPath+'/preview',undefined,roleReader));
            const afterSealPosted=await nativeOkay(await captureCall(afterSealPath+'/post',{
              commandId:randomUUID(),revision:'2',previewDigest:afterSealReview.digest,reviewed:true,
              reason:'Independent retained ledger freshness test after source capture',
            },roleReader));
            assert.equal(afterSealPosted.status,'POSTED');
            const historical=await nativeOkay(await captureCall(captureTb+'/'+tb.datasetId+'/artifact'));
            assert.equal(historical.isCurrent,false);
            assert.ok(historical.currentnessBlocker);
            assert.deepEqual([historical.generatedRowsHash,historical.manifestHash],[tb.generatedRowsHash,tb.manifestHash]);
            assert.equal(createHash('sha256').update(historical.generatedRowsJson).digest('hex'),tb.generatedRowsHash);
            await failure(await captureCall(captureGl+'/preview',{...glRequest,requestId:randomUUID()}),400,'gate.blocked');
            if(openingApprovedForLedger) {
              const retained=await nativeOkay(await captureLookup(glRequest.requestId,'GL'));
              assert.equal(retained.found,true);
              const glHistory=await nativeOkay(await captureCall(captureGl+'/'+retained.receipt.value.importBatchId+'/artifact'));
              assert.equal(glHistory.isCurrent,false);
              assert.ok(glHistory.currentnessBlocker);
              assert.equal(createHash('sha256').update(glHistory.generatedRowsJson).digest('hex'),glHistory.generatedRowsHash);
            }
            assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath+'&postingSnapshotThrough='+
              captureLedgerBaseline.postingSnapshotThrough)),captureLedgerBaseline);
          } finally {
            await db.roleGrant.update({where:{id:capturePower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await failure(await captureCall(captureTb+'/preview',captureTbBody),403,'scope.denied');
          // 158: checked native blockers only. No package or full period-close assertion.
          const readyOrigin=await nativeListener();
          const readyBase=readyOrigin+'/api/ui/'+accountingPath;
          const readyPath='/periods/'+nativePeriodId+'/readiness';
          const readiness=(auth=roleWriter,suffix=readyPath,base=readyBase)=>roleCall(suffix,undefined,auth,base);
          await failure(await readiness(),403,'scope.denied');
          const readinessPower=await roleGrant(fixtureUser,'NATIVE_PERIOD_READINESS');
          try {
            await failure(await readiness(roleReader),403,'scope.denied');
            await failure(await readiness(roleWriter,'/periods/'+randomUUID()+'/readiness'),403,'scope.denied');
            await failure(await readiness(roleWriter,readyPath,readyBase.replace(nativeClient,randomUUID())),403,'scope.denied');
            const scoped={firmId,clientId:nativeClient,periodId:nativePeriodId};
            const before=await db.nativeBookkeepingPeriod.findUniqueOrThrow({where:{id:nativePeriodId}});
            const signedBefore=await nativeOkay(await nativeLedger(signedLedgerPath));
            const draftSettlements=await db.nativeManualSettlementDraft.count({where:{...scoped,status:'DRAFT'}});
            assert.ok(draftSettlements>=2);
            const view=await nativeOkay(await readiness());
            assert.deepEqual([view.nativePeriodReadinessOnly,view.clientId,view.periodId,view.periodCode,view.periodStatus,
              view.canClose,view.canDecideClose,view.canReopen,view.packageCount],
              [true,nativeClient,nativePeriodId,before.periodCode,'DRAFT',false,false,false,null]);
            const checked=new Set<string>(view.blockers.map((row:{code:string;detail:string})=>{
              assert.ok(row.detail.trim());
              return row.code;
            }));
            assert.equal(checked.size,view.blockers.length);
            assert.ok(checked.has('native-journals.unposted'));
            assert.equal(view.unposted.settlements,draftSettlements);
            for(const family of ['manual','reversals','invoices','creditNotes']) {
              assert.ok(Number.isSafeInteger(view.unposted[family])&&view.unposted[family]>=0,family);
            }
            assert.equal(checked.has('native-invoices.unposted'),view.unposted.invoices>0);
            assert.ok(checked.has('period.additional-checks-unavailable'));
            assert.ok([...checked].every(code=>['native-journals.unposted','native-invoices.unposted',
              'native-credit-notes.unposted','native-opening.pending-approval','period.additional-checks-unavailable'].includes(code)));
            const openingAtRead=await db.nativeOperationalOpeningBalance.findFirst({where:scoped,include:{approval:true}});
            assert.equal(checked.has('native-opening.pending-approval'),!!openingAtRead&&!openingAtRead.approval);
            const currentPendingCredit=await db.$queryRaw<{count:bigint}[]>`
              SELECT count(*) AS count FROM "NativeOperationalCreditSubmission" s
              WHERE (s."firmId",s."clientId",s."periodId")=(${firmId}::uuid,${nativeClient}::uuid,${nativePeriodId}::uuid)
                AND NOT EXISTS(SELECT FROM "NativeOperationalCreditReturn" r
                  WHERE (r."firmId",r."clientId",r.kind,r."submissionId")=(s."firmId",s."clientId",s.kind,s.id))
                AND NOT EXISTS(SELECT FROM "NativeOperationalCreditApproval" a
                  WHERE (a."firmId",a."clientId",a.kind,a."submissionId")=(s."firmId",s."clientId",s.kind,s.id))
            `;
            assert.equal(view.unposted.creditNotes,Number(currentPendingCredit[0]?.count??0n));
            assert.equal(checked.has('native-credit-notes.unposted'),view.unposted.creditNotes>0);
            assert.deepEqual(await nativeOkay(await readiness()),view);
            if(process.env['RUN_NATIVE_PERIOD_READINESS_BROWSER']==='1') {
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_PERIOD_READINESS_ORIGIN:readyOrigin,NATIVE_PERIOD_READINESS_CLIENT_ID:nativeClient,
                    NATIVE_PERIOD_READINESS_CLIENT_NAME:nativeClientName,NATIVE_PERIOD_READINESS_PERIOD_ID:nativePeriodId,
                    NATIVE_PERIOD_READINESS_STAFF_COOKIE:cookie.split(';')[0],
                    NATIVE_PERIOD_READINESS_DENIED_COOKIE:roleReviewerCookie,
                    NATIVE_PERIOD_READINESS_BLOCKER_CODES:[...checked].join(',')},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native period readiness browser verification failed.')));
              });
            }
            assert.deepEqual(await db.nativeBookkeepingPeriod.findUniqueOrThrow({where:{id:nativePeriodId}}),before);
            assert.equal(await db.nativeManualSettlementDraft.count({where:{...scoped,status:'DRAFT'}}),draftSettlements);
            assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)),signedBefore);
          } finally {
            await db.roleGrant.update({where:{id:readinessPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await failure(await readiness(),403,'scope.denied');

          // [AC-19] closed client period control and immutable full-credit reversal.
          // A native bookkeeping profile cannot hold a ClientReportingPeriod (AccountingProfileModeClaim),
          // so the closed state is the append-only NativeClientPeriodClose record written through the
          // closeNativePeriod service; native invoice and credit posting then fail closed in SQL.
          const ac19Env = {
            invoice: process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'],
            credit: process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED'],
          };
          process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'] = 'true';
          process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED'] = 'true';
          const ac19Grants: { id: string }[] = [];
          const ac19Grant = async (userId: string, capability: string) => {
            const created = await roleGrant(userId, capability);
            ac19Grants.push(created);
            return created;
          };
          try {
            await ac19Grant(fixtureUser, 'NATIVE_CREDIT_SUBMIT');
            await ac19Grant(roleReviewer, 'NATIVE_CREDIT_REVIEW');
            await ac19Grant(roleReviewer, 'NATIVE_CREDIT_APPROVE');
            await ac19Grant(fixtureUser, 'NATIVE_OPEN_ITEM_READ');
            await ac19Grant(fixtureUser, 'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE');
            await ac19Grant(roleReviewer, 'NATIVE_OPEN_ITEM_ALLOCATE_REVIEW');

            // Post one fresh client invoice, then reverse it with one independently approved full credit note
            // and a full independent allocation. Original invoice approval, open item and ledger rows stay kept.
            const ac19Sale = await nativeOkay(await invoiceCall(salePath, {
              ...salesInput, commandId: randomUUID(), expectedRevision: '0',
              draftReference: 'SYN-AC19-REVERSAL-SALE', sourceReference: 'AC-19 reversal invoice source',
              lines: [{ ...invoiceLine, description: 'AC-19 reversal invoice line', unitPrice: '12.50' }],
            }));
            const ac19SaleWorkflow = '/sales-invoices/' + ac19Sale.invoiceId;
            const ac19SaleSubmitBase = { commandId: randomUUID(), expectedDraftRevision: '1', previewDigest: '', reviewed: false,
              receivableRoleId: arRoleId, noTaxReason: 'AC-19 reversal invoice has no tax',
              sourceReceiptId: null, sourceBasis: 'AC-19 synthetic reviewed reversal invoice source' };
            const ac19SalePreview = await nativeOkay(await invoiceCall(ac19SaleWorkflow + '/preview', ac19SaleSubmitBase));
            const ac19SaleSubmit = await nativeOkay(await invoiceCall(ac19SaleWorkflow + '/submit',
              { ...ac19SaleSubmitBase, reviewed: true, previewDigest: ac19SalePreview.digest }));
            const ac19SaleReviewPath = '/sales-invoice-submissions/' + ac19SaleSubmit.submissionId + '/preview';
            const ac19SaleReview = await nativeOkay(await invoiceApprovalCall(ac19SaleReviewPath, undefined, roleReader));
            assert.equal(ac19SaleReview.canPost, true);
            const ac19SaleApproval = await nativeOkay(await invoiceApprovalCall('/sales-invoice-reviews', {
              commandId: randomUUID(), submissionId: ac19SaleSubmit.submissionId, decision: 'APPROVE',
              reason: 'AC-19 independently approve the invoice later reversed by a full credit',
              previewDigest: ac19SaleReview.digest, reviewed: true,
            }, roleReader));
            assert.equal(ac19SaleApproval.outcome, 'POSTED');
            const ac19InvoiceApproval = await db.nativeOperationalInvoiceApproval.findUniqueOrThrow({ where: { id: ac19SaleApproval.decisionId } });
            const ac19InvoiceOpen = await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({ where: { submissionId: ac19SaleSubmit.submissionId } });
            const ac19LedgerLines = (journalId: string) =>
              db.$queryRaw<{ accountCode: string; signed: string; sourceType: string }[]>`SELECT "accountCode", "signedAmount"::text AS signed, "sourceType"
                FROM "NativeOperationalPostedLedgerLine"
                WHERE ("firmId","clientId","journalId")=(${firmId}::uuid,${nativeClient}::uuid,${journalId}::uuid)
                ORDER BY "lineNumber"`;
            const ac19InvoiceLines = await ac19LedgerLines(ac19InvoiceOpen.journalId);
            assert.deepEqual(new Map(ac19InvoiceLines.map(x => [x.accountCode, x.signed])),
              new Map([['111', '12.500000'], ['410', '-12.500000']]));
            assert.ok(ac19InvoiceLines.every(x => x.sourceType === 'SALES_INVOICE'));

            const ac19CreditNoteId = randomUUID();
            const ac19CreditList = '/sales-invoices/' + ac19Sale.invoiceId + '/credit-notes';
            const ac19CreditBase = {
              creditNoteId: ac19CreditNoteId, creditNoteReference: 'SYN-AC19-FULL-REVERSAL-CREDIT',
              periodId: nativePeriodId, postingDate: '2026-01-02',
              reason: 'AC-19 full credit note reversing the posted client invoice',
              sourceReceiptId: null, sourceBasis: 'AC-19 independently reviewed full reversal basis',
              lines: [{ originalLineNumber: 1, amount: '12.500000' }], previewDigest: '', reviewed: false,
            };
            const ac19CreditPreview = await nativeOkay(await invoiceCall(ac19CreditList + '/preview', ac19CreditBase));
            assert.deepEqual([ac19CreditPreview.totalCredit, ac19CreditPreview.originalAmount, ac19CreditPreview.remainingCreditLimit],
              ['12.500000', '12.500000', '12.500000']);
            const ac19CreditSubmit = await nativeOkay(await invoiceCall(ac19CreditList,
              { ...ac19CreditBase, commandId: randomUUID(), previewDigest: ac19CreditPreview.digest, reviewed: true }));
            const ac19CreditReviewPath = '/sales-credit-note-submissions/' + ac19CreditSubmit.submissionId + '/preview';
            const ac19CreditReview = await nativeOkay(await invoiceCall(ac19CreditReviewPath, undefined, roleReader));
            assert.equal(ac19CreditReview.canPost, true);
            const ac19CreditApproval = await nativeOkay(await invoiceCall('/sales-credit-note-reviews', {
              commandId: randomUUID(), submissionId: ac19CreditSubmit.submissionId, decision: 'APPROVE',
              reason: 'AC-19 independently approve the full credit reversal',
              previewDigest: ac19CreditReview.digest, reviewed: true,
            }, roleReader));
            assert.equal(ac19CreditApproval.outcome, 'POSTED');
            const ac19CreditOpen = await db.nativeOperationalCreditOpenItem.findUniqueOrThrow({ where: { submissionId: ac19CreditSubmit.submissionId } });
            assert.deepEqual([ac19CreditOpen.originalInvoiceId, ac19CreditOpen.direction, ac19CreditOpen.originalAmount.toFixed(6), ac19CreditOpen.originalOpenItemId],
              [ac19Sale.invoiceId, 'CREDIT', '12.500000', ac19InvoiceOpen.id]);

            const ac19AllocationBase = {
              sourceKind: 'SALES_CREDIT', sourceItemId: ac19CreditOpen.id, disposition: 'ALLOCATE',
              reference: 'SYN-AC19-FULL-REVERSAL-ALLOCATION', reason: 'AC-19 wholly apply the full credit to the invoice',
              lines: [{ lineNumber: 1, targetKind: 'SALES_INVOICE', targetOpenItemId: ac19InvoiceOpen.id,
                amount: '12.500000', reversesAllocationLineId: null }],
              commandId: randomUUID(), previewDigest: '', reviewed: false,
            };
            const ac19AllocationPreview = await nativeOkay(await invoiceCall('/open-item-allocations/preview', ac19AllocationBase));
            assert.equal(ac19AllocationPreview.sourceAvailableAmount, '12.500000');
            const ac19AllocationSubmit = await nativeOkay(await invoiceCall('/open-item-allocations/submit',
              { ...ac19AllocationBase, previewDigest: ac19AllocationPreview.digest, reviewed: true }));
            assert.equal(ac19AllocationSubmit.outcome, 'SUBMITTED');
            const ac19AllocationReviewPath = '/open-item-allocation-submissions/' + ac19AllocationSubmit.submissionId + '/preview';
            const ac19AllocationReview = await nativeOkay(await invoiceCall(ac19AllocationReviewPath, undefined, roleReader));
            assert.equal(ac19AllocationReview.canApprove, true);
            const ac19AllocationApproval = await nativeOkay(await invoiceCall('/open-item-allocation-reviews', {
              commandId: randomUUID(), submissionId: ac19AllocationSubmit.submissionId, decision: 'APPROVE',
              reason: 'AC-19 independently approve the full-credit allocation reversal',
              previewDigest: ac19AllocationReview.digest, reviewed: true,
            }, roleReader));
            assert.equal(ac19AllocationApproval.outcome, 'APPROVED');
            const ac19ReversedBalances = await nativeOkay(await invoiceAssurance(balancesPath.replace('2026-01-01', '2026-01-02')));
            const ac19ReversedInvoice = ac19ReversedBalances.find((row: { openItemId: string }) => row.openItemId === ac19InvoiceOpen.id);
            const ac19ReversedCredit = ac19ReversedBalances.find((row: { openItemId: string }) => row.openItemId === ac19CreditOpen.id);
            assert.ok(ac19ReversedInvoice && ac19ReversedCredit);
            assert.deepEqual([ac19ReversedInvoice.openAmount, ac19ReversedInvoice.appliedAmount, ac19ReversedInvoice.status],
              ['0.000000', '12.500000', 'CREDITED']);
            assert.deepEqual([ac19ReversedCredit.openAmount, ac19ReversedCredit.appliedAmount], ['0.000000', '12.500000']);
            assert.deepEqual(await db.nativeOperationalInvoiceApproval.findUniqueOrThrow({ where: { id: ac19SaleApproval.decisionId } }), ac19InvoiceApproval);
            assert.deepEqual(await db.nativeOperationalInvoiceOpenItem.findUniqueOrThrow({ where: { id: ac19InvoiceOpen.id } }), ac19InvoiceOpen);
            assert.deepEqual(await ac19LedgerLines(ac19InvoiceOpen.journalId), ac19InvoiceLines);
            const ac19CreditLines = await ac19LedgerLines(ac19CreditOpen.journalId);
            assert.deepEqual(new Map(ac19CreditLines.map(x => [x.accountCode, x.signed])),
              new Map([['111', '-12.500000'], ['410', '12.500000']]));
            assert.ok(ac19CreditLines.every(x => x.sourceType === 'SALES_CREDIT_NOTE'));
            await assert.rejects(db.nativeOperationalInvoiceApproval.update({ where: { id: ac19SaleApproval.decisionId }, data: { reason: 'AC-19 forbidden rewrite' } }));
            await assert.rejects(db.nativeOperationalCreditApproval.update({ where: { id: ac19CreditApproval.decisionId }, data: { reason: 'AC-19 forbidden rewrite' } }));
            await assert.rejects(db.nativeOperationalCreditOpenItem.delete({ where: { id: ac19CreditOpen.id } }));

            // Pending invoice and credit submissions were postable before close; after close both must fail.
            const ac19PendingSale = await nativeOkay(await invoiceCall(salePath, {
              ...salesInput, commandId: randomUUID(), expectedRevision: '0',
              draftReference: 'SYN-AC19-PENDING-SALE', sourceReference: 'AC-19 pending sale before close',
              lines: [{ ...invoiceLine, description: 'AC-19 pending sale line', unitPrice: '10.00' }],
            }));
            const ac19PendingSaleWorkflow = '/sales-invoices/' + ac19PendingSale.invoiceId;
            const ac19PendingSaleSubmitBase = { commandId: randomUUID(), expectedDraftRevision: '1', previewDigest: '', reviewed: false,
              receivableRoleId: arRoleId, noTaxReason: 'AC-19 pending sale has no tax',
              sourceReceiptId: null, sourceBasis: 'AC-19 pending sale source basis' };
            const ac19PendingSalePreview = await nativeOkay(await invoiceCall(ac19PendingSaleWorkflow + '/preview', ac19PendingSaleSubmitBase));
            const ac19PendingSaleSubmit = await nativeOkay(await invoiceCall(ac19PendingSaleWorkflow + '/submit',
              { ...ac19PendingSaleSubmitBase, reviewed: true, previewDigest: ac19PendingSalePreview.digest }));
            const ac19PendingSaleReviewPath = '/sales-invoice-submissions/' + ac19PendingSaleSubmit.submissionId + '/preview';
            const ac19PendingSaleReviewBefore = await nativeOkay(await invoiceApprovalCall(ac19PendingSaleReviewPath, undefined, roleReader));
            assert.equal(ac19PendingSaleReviewBefore.canPost, true);
            const ac19BlockedSale = await nativeOkay(await invoiceCall(salePath, {
              ...salesInput, commandId: randomUUID(), expectedRevision: '0',
              draftReference: 'SYN-AC19-CLOSED-SALE', sourceReference: 'AC-19 sale refused in closed period',
              lines: [{ ...invoiceLine, description: 'AC-19 closed-period sale line', unitPrice: '7.00' }],
            }));
            const ac19BlockedSaleWorkflow = '/sales-invoices/' + ac19BlockedSale.invoiceId;
            const ac19PendingCreditId = randomUUID();
            const ac19PendingCreditList = '/sales-invoices/' + salePostingCandidate.invoiceId + '/credit-notes';
            const ac19PendingCreditBase = {
              creditNoteId: ac19PendingCreditId, creditNoteReference: 'SYN-AC19-PENDING-CREDIT',
              periodId: nativePeriodId, postingDate: '2026-01-02',
              reason: 'AC-19 credit note pending before the period closed',
              sourceReceiptId: null, sourceBasis: 'AC-19 pending credit basis',
              lines: [{ originalLineNumber: 1, amount: '1.000000' }], previewDigest: '', reviewed: false,
            };
            const ac19PendingCreditPreview = await nativeOkay(await invoiceCall(ac19PendingCreditList + '/preview', ac19PendingCreditBase));
            const ac19PendingCreditSubmit = await nativeOkay(await invoiceCall(ac19PendingCreditList,
              { ...ac19PendingCreditBase, commandId: randomUUID(), previewDigest: ac19PendingCreditPreview.digest, reviewed: true }));
            const ac19PendingCreditReviewPath = '/sales-credit-note-submissions/' + ac19PendingCreditSubmit.submissionId + '/preview';
            const ac19PendingCreditReviewBefore = await nativeOkay(await invoiceCall(ac19PendingCreditReviewPath, undefined, roleReader));
            assert.equal(ac19PendingCreditReviewBefore.canPost, true);

            // Close the client period for posting through the service (the HTTP parity matrix is unchanged).
            const ac19Actor = async (userId: string) => {
              const [user, session, revocation] = await Promise.all([
                db.user.findUniqueOrThrow({ where: { id: userId }, select: { displayName: true, email: true } }),
                db.staffSession.findFirst({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
                  orderBy: { createdAt: 'desc' }, select: { id: true } }),
                db.identitySessionRevocation.findFirst({ where: { userId }, orderBy: { revokedBefore: 'desc' },
                  select: { revokedBefore: true } }),
              ]);
              assert.ok(session);
              return { sessionId: session.id, userId, firmId, generation: String(revocation?.revokedBefore.getTime() ?? 0),
                staff: true, displayName: user.displayName, email: user.email };
            };
            const ac19UiCode = (error: unknown) => {
              const getResponse = (error as { getResponse?: () => unknown }).getResponse;
              const response = typeof getResponse === 'function' ? getResponse.call(error) : undefined;
              return response && typeof response === 'object' ? (response as { code?: string }).code : undefined;
            };
            const ac19Rejects = async (promise: Promise<unknown>, code: string) => {
              await assert.rejects(promise, (error: unknown) => ac19UiCode(error) === code);
            };
            const ac19CloseActor = await ac19Actor(fixtureUser);
            const ac19ReviewerActor = await ac19Actor(roleReviewer);
            const ac19CloseCommandId = randomUUID();
            const ac19CloseReason = 'AC-19 close the native client period for invoice and credit posting';
            await ac19Rejects(closeNativePeriod(ac19ReviewerActor, nativeClient, nativePeriodId,
              { commandId: randomUUID(), reason: ac19CloseReason, reviewed: true }), 'scope.denied');
            await ac19Rejects(closeNativePeriod(ac19CloseActor, randomUUID(), nativePeriodId,
              { commandId: randomUUID(), reason: ac19CloseReason, reviewed: true }), 'scope.denied');
            const ac19CloseReceipt = await closeNativePeriod(ac19CloseActor, nativeClient, nativePeriodId,
              { commandId: ac19CloseCommandId, reason: ac19CloseReason, reviewed: true });
            assert.deepEqual([ac19CloseReceipt.clientId, ac19CloseReceipt.periodId, ac19CloseReceipt.status,
              ac19CloseReceipt.actorUserId, ac19CloseReceipt.reason],
              [nativeClient, nativePeriodId, 'CLOSED', fixtureUser, ac19CloseReason]);
            assert.deepEqual(await closeNativePeriod(ac19CloseActor, nativeClient, nativePeriodId,
              { commandId: ac19CloseCommandId, reason: ac19CloseReason, reviewed: true }), ac19CloseReceipt);
            await ac19Rejects(closeNativePeriod(ac19CloseActor, nativeClient, nativePeriodId,
              { commandId: ac19CloseCommandId, reason: ac19CloseReason + ' changed', reviewed: true }), 'idempotency.conflict');
            await ac19Rejects(closeNativePeriod(ac19CloseActor, nativeClient, nativePeriodId,
              { commandId: randomUUID(), reason: ac19CloseReason, reviewed: true }), 'gate.blocked');
            const ac19Closure = await db.nativeClientPeriodClose.findFirstOrThrow({
              where: { firmId, clientId: nativeClient, periodId: nativePeriodId } });
            assert.deepEqual([ac19Closure.commandId, ac19Closure.actorId, ac19Closure.reason, ac19Closure.periodRevision],
              [ac19CloseCommandId, fixtureUser, ac19CloseReason, 1n]);
            await assert.rejects(db.nativeClientPeriodClose.update({ where: { id: ac19Closure.id }, data: { reason: 'AC-19 rewrite' } }));
            await assert.rejects(db.nativeClientPeriodClose.delete({ where: { id: ac19Closure.id } }));

            const ac19LedgerBeforeClose = await nativeOkay(await nativeLedger(signedLedgerPath));
            const ac19BalancesBeforeClose = await nativeOkay(await invoiceAssurance(balancesPath));
            const ac19InvoiceApprovalCount = await db.nativeOperationalInvoiceApproval.count({ where: { firmId, clientId: nativeClient } });
            const ac19CreditApprovalCount = await db.nativeOperationalCreditApproval.count({ where: { firmId, clientId: nativeClient } });

            // [AC-19] a new client invoice or credit note cannot be posted into the closed client period.
            const ac19ClosedSaleSubmitBase = { commandId: randomUUID(), expectedDraftRevision: '1', previewDigest: '', reviewed: false,
              receivableRoleId: arRoleId, noTaxReason: 'AC-19 closed period sale',
              sourceReceiptId: null, sourceBasis: 'AC-19 closed period sale source' };
            await failure(await invoiceCall(ac19BlockedSaleWorkflow + '/preview', ac19ClosedSaleSubmitBase), 400, 'gate.blocked');
            await failure(await invoiceCall(ac19BlockedSaleWorkflow + '/submit',
              { ...ac19ClosedSaleSubmitBase, commandId: randomUUID(), previewDigest: '0'.repeat(64), reviewed: true }), 400, 'gate.blocked');
            assert.equal(await db.nativeOperationalInvoiceSubmission.count({ where: { invoiceId: ac19BlockedSale.invoiceId } }), 0);
            const ac19PendingSaleReviewAfter = await nativeOkay(await invoiceApprovalCall(ac19PendingSaleReviewPath, undefined, roleReader));
            assert.equal(ac19PendingSaleReviewAfter.canPost, false);
            assert.equal(ac19PendingSaleReviewAfter.postingBlock, 'gate.blocked');
            assert.notEqual(ac19PendingSaleReviewAfter.digest, ac19PendingSaleReviewBefore.digest);
            await failure(await invoiceApprovalCall('/sales-invoice-reviews', {
              commandId: randomUUID(), submissionId: ac19PendingSaleSubmit.submissionId, decision: 'APPROVE',
              reason: 'AC-19 must not approve a client invoice after period close',
              previewDigest: ac19PendingSaleReviewAfter.digest, reviewed: true,
            }, roleReader), 400, 'gate.blocked');
            assert.equal(await db.nativeOperationalInvoiceApproval.count({
              where: { firmId, clientId: nativeClient, submissionId: ac19PendingSaleSubmit.submissionId } }), 0);
            const ac19ClosedCreditBase = {
              creditNoteId: randomUUID(), creditNoteReference: 'SYN-AC19-CLOSED-CREDIT',
              periodId: nativePeriodId, postingDate: '2026-01-02', reason: 'AC-19 credit refused in closed period',
              sourceReceiptId: null, sourceBasis: 'AC-19 closed period credit source',
              lines: [{ originalLineNumber: 1, amount: '0.500000' }], previewDigest: '', reviewed: false,
            };
            await failure(await invoiceCall(ac19PendingCreditList + '/preview', ac19ClosedCreditBase), 400, 'gate.blocked');
            const ac19PendingCreditReviewAfter = await nativeOkay(await invoiceCall(ac19PendingCreditReviewPath, undefined, roleReader));
            assert.equal(ac19PendingCreditReviewAfter.canPost, false);
            assert.ok(ac19PendingCreditReviewAfter.postingBlock && ac19PendingCreditReviewAfter.postingBlock !== '');
            await failure(await invoiceCall('/sales-credit-note-reviews', {
              commandId: randomUUID(), submissionId: ac19PendingCreditSubmit.submissionId, decision: 'APPROVE',
              reason: 'AC-19 must not approve a credit note after period close',
              previewDigest: ac19PendingCreditReviewAfter.digest, reviewed: true,
            }, roleReader), 400, 'gate.blocked');
            assert.equal(await db.nativeOperationalCreditApproval.count({
              where: { firmId, clientId: nativeClient, submissionId: ac19PendingCreditSubmit.submissionId } }), 0);

            // Reads and posted history remain; no refused attempt added a posting.
            assert.deepEqual(await nativeOkay(await nativeLedger(signedLedgerPath)), ac19LedgerBeforeClose);
            assert.deepEqual(await nativeOkay(await invoiceAssurance(balancesPath)), ac19BalancesBeforeClose);
            assert.equal(await db.nativeOperationalInvoiceApproval.count({ where: { firmId, clientId: nativeClient } }), ac19InvoiceApprovalCount);
            assert.equal(await db.nativeOperationalCreditApproval.count({ where: { firmId, clientId: nativeClient } }), ac19CreditApprovalCount);

            // Defensive branch: a same-client CLOSED ClientReportingPeriod covering the posting date also closes.
            // This cannot coexist with a native profile (AC-18 isolation); the native path above is the exercised one.
            const ac19ExternalClient = (await db.client.create({ data: { firmId, name: 'AC-19 closed reporting period probe',
              commercialStatus: 'PROSPECT' } })).id;
            await db.clientReportingPeriod.create({ data: { id: randomUUID(), firmId, clientId: ac19ExternalClient,
              periodCode: 'AC19-CLOSED-2026', startDate: new Date('2026-01-01'), endDate: new Date('2026-12-31'),
              currency: 'QAR', basis: 'STATUTORY', status: 'CLOSED', revision: 1n, createdByUserId: fixtureUser,
              createdAt: new Date() } });
            const [ac19ProbeInside] = await db.$queryRaw<{ closed: boolean }[]>`SELECT public.native_client_period_closed(${firmId}::uuid, ${ac19ExternalClient}::uuid, ${randomUUID()}::uuid, '2026-06-30'::date) AS closed`;
            const [ac19ProbeOutside] = await db.$queryRaw<{ closed: boolean }[]>`SELECT public.native_client_period_closed(${firmId}::uuid, ${ac19ExternalClient}::uuid, ${randomUUID()}::uuid, '2027-06-30'::date) AS closed`;
            assert.deepEqual([ac19ProbeInside?.closed, ac19ProbeOutside?.closed], [true, false]);
          } finally {
            for (const grant of ac19Grants) {
              await db.roleGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
            }
            if (ac19Env.invoice === undefined) delete process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'];
            else process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'] = ac19Env.invoice;
            if (ac19Env.credit === undefined) delete process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED'];
            else process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED'] = ac19Env.credit;
          }

          // Retain openItemReadPower through the 141 opt-in read-only reviewer browser, then revoke it.
          // Retain grants through the opt-in 135/136/138 browser invocation; revoke afterward.
          if (process.env['RUN_NATIVE_INVOICE_BROWSER'] === '1') {
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'], {
                env: { ...process.env, NATIVE_INVOICE_ORIGIN: invoiceOrigin,
                  NATIVE_INVOICE_REVIEWER_COOKIE:roleReviewerCookie, NATIVE_INVOICE_AR_ROLE_ID:arRoleId,
                  NATIVE_INVOICE_AP_ROLE_ID:apRoleId, NATIVE_INVOICE_CLIENT_ID:nativeClient,
                  NATIVE_INVOICE_CLIENT_NAME:nativeClientName,NATIVE_INVOICE_STAFF_COOKIE:cookie.split(';')[0],
                  NATIVE_INVOICE_INCOME_CODE:'410',NATIVE_INVOICE_EXPENSE_CODE:'510',
                  NATIVE_INVOICE_CUSTOMER_NAME:invoiceCustomerName,NATIVE_INVOICE_SUPPLIER_NAME:invoiceSupplierName },stdio:'inherit',
              });
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native manual invoice browser verification failed.')));
            });
          }
          await db.roleGrant.update({where:{id:openItemReadPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await failure(await invoiceAssurance(balancesPath),403,'scope.denied');
          await failure(await invoiceAssurance(reconcilePath),403,'scope.denied');
          // Current may include optional independently posted browser fixtures; the earlier token must not.
          assert.deepEqual(await nativeOkay(await nativeLedger(heldInvoiceLedgerPath)),beforeNativeInvoiceLedger);
          await db.roleGrant.update({where:{id:invoiceApprovePower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          for (const capability of [invoiceSubmitPower,invoiceReviewPower]) {
            await db.roleGrant.update({where:{id:capability.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await db.roleGrant.update({where:{id:invoicePower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await failure(await invoiceCall(saleAck),403,'scope.denied');
          await failure(await invoiceCall(purchasePath,{...purchaseInput,commandId:randomUUID()}),403,'scope.denied');
          await db.roleGrant.update({where:{id:partyPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});

          await db.roleGrant.update({ where: { id: nativePostingPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await db.roleGrant.update({ where: { id: journalReviewPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await failure(await returnDraft('3', reason), 403, 'scope.denied');
          assert.deepEqual(await journalSnapshots(), history);
          await db.roleGrant.update({ where: { id: journalPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await failure(await writeNativeJournal({ journalNumber: 'NATIVE-DENIED' }), 403, 'scope.denied');
          await db.roleGrant.update({ where: { id: periodPower.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await failure(await createNativePeriod({ code: 'NATIVE-DENIED' }), 403, 'scope.denied');
        }
        await db.roleGrant.update({ where: { id: reviewCapability.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        await failure(await roleCall(rolesPath, undefined, roleReader), 403, 'scope.denied');
        await db.roleGrant.update({ where: { id: proposeCapability.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
        await failure(await proposeRole(), 403, 'scope.denied');
        assert.equal(await db.clientReportingPeriod.count({ where: { firmId, clientId: nativeClient } }), 0);
      }
    } finally {
      await Promise.all(nativeServers.map(f => f.server.close()));
      if (invoicePostingBefore === undefined) delete process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'];
      else process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'] = invoicePostingBefore;
      if (postingBefore === undefined) delete process.env['AUDITSPHERE_NATIVE_MANUAL_POSTING_ENABLED'];
      else process.env['AUDITSPHERE_NATIVE_MANUAL_POSTING_ENABLED'] = postingBefore;
      if (nativeBefore === undefined) delete process.env.AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED;
      else process.env.AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED = nativeBefore;
    }
    // A fresh listener keeps the 45-session sample independent of the earlier per-IP request counts.
    const load = await startFixture(true);
    try { await mixedSessionLoad(load.origin, firmId); } finally { await load.server.close(); }
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
