import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { alteredDocument, docx, docxType, jpeg, png } from './question-file-fixture.js';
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

test('reviewed client assessment actions publish receipts and the assessment workspace follows the source', { timeout: process.platform === 'win32' ? 420_000 : 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_client_assessment').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-client-assessment-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, acceptanceQuestionBanks, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Assessment firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });

    app = await NestFactory.create((() => {
      class AssessmentModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(AssessmentModule);
      return AssessmentModule;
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
      const body = await response.json();
      assert.equal(body.code, code);
      return body as { code: string; message?: string };
    };
    const grant = (capability: string, clientId: string | null) =>
      db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, clientId, grantedBy: fixtureUser, reason: 'assessment' } });
    const client = (await db.client.create({ data: { firmId, name: 'Doha Marine WLL', commercialStatus: 'PROSPECT' } })).id;

    const fields = (kind: string, extra: Record<string, unknown> = {}) => ({
      kind, generation: '1', revision: null, questionCode: null, answer: null, answerState: 'ANSWERED', applicabilityReason: null, evidence: null,
      area: null, specialist: null, reviewId: null, status: null, expectedStatus: null, conditions: null, serviceRoute: null, decision: null,
      rationale: null, engagementId: null, opportunityId: null, ...extra,
    });
    const preview = (body: Record<string, unknown>) => post(`clients/${client}/assessment/preview`, body);
    const command = (body: Record<string, unknown>) => post(`clients/${client}/assessment/commands`, body);
    const reviewed = async (f: Record<string, unknown>, requestId = randomUUID()) => {
      const previewed = await preview({ requestId, fields: f });
      assert.equal(previewed.status, 200, await previewed.clone().text());
      const value = (await previewed.json()).value;
      const executed = await command({ requestId, fields: f, reviewBasis: value.reviewBasis, requestHash: value.requestHash, reviewed: true });
      assert.equal(executed.status, 200, await executed.clone().text());
      return { requestId, preview: value, receipt: (await executed.json()).value };
    };
    const workspace = async (query = '') => {
      const response = await get(`clients/${client}/assessment${query}`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };

    // Route resolution and the workspace read need a client grant; the decision link needs Partner authority.
    await failure(await get(`assessments/${client}`), 403, 'scope.denied');
    await failure(await get(`clients/${client}/assessment`), 403, 'scope.denied');
    await grant('ENGAGEMENT_READ', client);
    assert.deepEqual(await (await get(`assessments/${client}`)).json(), { clientId: client, decisionId: null });
    await failure(await get(`assessments/${randomUUID()}`), 403, 'scope.denied');
    assert.equal((await get('assessments/not-a-guid')).status, 404);
    await failure(await get(`clients/${client}/assessment?decisionId=${randomUUID()}`), 403, 'scope.denied');
    await failure(await get(`clients/${client}/assessment?engagementId=${randomUUID()}&opportunityId=${randomUUID()}`), 403, 'scope.denied');
    const first = await workspace();
    assert.deepEqual([first.client, first.selectedDecision, first.historical, first.repository, first.answered, first.total, first.clearedReviews, first.totalReviews,
      first.specialistTimeline, first.targetEngagement, first.targetOpportunity],
      [{ id: client, legalName: 'Doha Marine WLL', registrationNumber: null, status: 'PROSPECT' }, null, false, null, 0, 62, 0, 0, [], null, null]);
    assert.deepEqual(first.sections[0], { section: 'A.1', answered: 0, total: 6 });
    assert.equal(first.checklist.questions.length, 62);

    // Preview: bounded, shaped fields; authority by action; locked generation and revision bases.
    const answer = fields('ANSWER', { questionCode: 'ce-001', revision: '0', answer: ' Yes ', evidence: 'REG-1' });
    await failure(await preview({ requestId: randomUUID(), fields: answer }), 403, 'scope.denied');
    await grant('FIELDWORK_WRITE', client);
    for (const bad of [
      { requestId: randomUUID(), fields: { ...answer, area: 'AML' } },
      { requestId: randomUUID(), fields: { ...answer, generation: '01' } },
      { requestId: randomUUID(), fields: { ...answer, revision: null } },
      { requestId: '00000000-0000-0000-0000-000000000000', fields: answer },
      { requestId: randomUUID(), fields: { ...answer, answerState: 'NOT_APPLICABLE' } },
      { requestId: randomUUID(), fields: fields('DECISION', { serviceRoute: 'Audit', decision: 'accepted', rationale: 'ok' }) },
      { requestId: randomUUID(), fields: fields('PURGE') },
    ]) await failure(await preview(bad), 400, 'request.invalid');
    await failure(await preview({ requestId: randomUUID(), fields: { ...answer, generation: '2' } }), 409, 'generation.stale');
    await failure(await preview({ requestId: randomUUID(), fields: { ...answer, revision: '1' } }), 409, 'revision.stale');
    await failure(await preview({ requestId: randomUUID(), fields: { ...answer, answer: 'maybe' } }), 400, 'request.invalid');
    await failure(await preview({ requestId: randomUUID(), fields: fields('RECORD_REVIEW', { reviewId: randomUUID(), status: 'HOLD', expectedStatus: 'PENDING' }) }), 403, 'scope.denied');
    const requestId = randomUUID();
    const previewed = await preview({ requestId, fields: answer });
    assert.equal(previewed.status, 200, await previewed.clone().text());
    const shown = (await previewed.json()).value;
    assert.deepEqual([shown.clientId, shown.requestId, shown.fields.questionCode, shown.fields.answer, 'engagementId' in shown.fields, shown.before],
      [client, requestId, 'CE-001', 'Yes', false, { generation: '1', path: 'NEW_CLIENT', decision: null, ready: false, answer: null, evidence: null,
        revision: '0', reviewStatus: null, reviewConditions: null, answerState: null, applicabilityReason: null }]);
    assert.match(shown.reviewBasis, /^[0-9a-f]{64}$/);
    assert.equal(shown.effect, 'Appends an answer revision to this client evaluation. It makes no professional acceptance decision.');

    // Execute: only a reviewed request on its exact basis; one immutable receipt per request identity.
    const confirm = { requestId, fields: answer, reviewBasis: shown.reviewBasis, requestHash: shown.requestHash, reviewed: true };
    await failure(await command({ ...confirm, reviewed: false }), 400, 'request.invalid');
    await failure(await command({ ...confirm, requestHash: 'a'.repeat(64) }), 400, 'request.invalid');
    const executed = await command(confirm);
    assert.equal(executed.status, 200, await executed.clone().text());
    const lookup = (id: string, hash: string) => get(`clients/${client}/assessment/receipts/${id}?requestHash=${hash}`);
    const found = await (await lookup(requestId, shown.requestHash)).json();
    assert.equal(found.found, true);
    const receipt = found.receipt;
    assert.deepEqual([receipt.kind, receipt.generation, receipt.resultGeneration, receipt.actorId, receipt.requestHash, receipt.preview],
      ['ANSWER', '1', '1', fixtureUser, shown.requestHash, shown]);
    const repeat = await command(confirm);
    assert.equal(repeat.status, 200);
    assert.equal((await repeat.json()).value.id, receipt.id);
    assert.equal(await db.clientAcceptanceResponse.count({ where: { clientId: client } }), 1);
    assert.equal((await db.clientAcceptanceResponse.findFirst({ where: { clientId: client } }))?.id, receipt.resourceId);
    const changed = fields('ANSWER', { questionCode: 'CE-002', revision: '0', answer: 'Yes', evidence: 'ADDR-1' });
    const other = await (await preview({ requestId, fields: changed })).json();
    await failure(await command({ requestId, fields: changed, reviewBasis: other.value.reviewBasis, requestHash: other.value.requestHash, reviewed: true }), 409, 'idempotency.conflict');
    assert.deepEqual(await (await lookup(randomUUID(), shown.requestHash)).json(), { found: false, receipt: null });
    await failure(await lookup(requestId, 'b'.repeat(64)), 409, 'idempotency.conflict');
    await failure(await lookup(requestId, 'nothex'), 403, 'scope.denied');
    await assert.rejects(db.assessmentCommandReceipt.deleteMany({ where: { clientId: client } }));

    // A changed context invalidates an earlier preview's basis.
    const staleId = randomUUID();
    const stalePreview = (await (await preview({ requestId: staleId, fields: changed })).json()).value;
    await reviewed(fields('ANSWER', { questionCode: 'CE-005', revision: '0', answer: 'Yes' }));
    await failure(await command({ requestId: staleId, fields: changed, reviewBasis: stalePreview.reviewBasis, requestHash: stalePreview.requestHash, reviewed: true }),
      409, 'revision.stale');

    // Specialist reviews through reviewed actions build the timeline from receipts.
    const requested = await reviewed(fields('REQUEST_REVIEW', { area: ' AML ', specialist: 'Sam Specialist' }));
    assert.equal(requested.preview.effect, 'Requests specialist review or returns the existing open review. It grants no clearance or acceptance.');
    const reviewId = requested.receipt.resourceId;
    const result = fields('RECORD_REVIEW', { reviewId, status: 'CLEARED', expectedStatus: 'PENDING', evidence: 'MEMO-1' });
    await failure(await preview({ requestId: randomUUID(), fields: result }), 403, 'scope.denied');
    await grant('RISK_MANAGE', client);
    await failure(await preview({ requestId: randomUUID(), fields: { ...result, expectedStatus: 'HOLD' } }), 409, 'revision.stale');
    const recorded = await reviewed(result);
    assert.equal(recorded.preview.before.reviewStatus, 'PENDING');
    const history = await workspace();
    assert.deepEqual(history.specialistTimeline.map((e: Record<string, unknown>) => [e.reviewId, e.action, e.area, e.specialist, e.status, e.evidence, e.actor]),
      [[reviewId, 'Review requested', 'AML', 'Sam Specialist', 'PENDING', null, 'Pat Partner'], [reviewId, 'Result recorded', 'AML', 'Sam Specialist', 'CLEARED', 'MEMO-1', 'Pat Partner']]);
    assert.deepEqual([history.clearedReviews, history.totalReviews, history.answered], [1, 1, 2]);

    // The Partner's decision through a reviewed action: readiness first, then the accepted side effects.
    const decision = fields('DECISION', { serviceRoute: 'FinancialStatementAudit', decision: 'Accepted', rationale: 'All checks complete.' });
    await failure(await preview({ requestId: randomUUID(), fields: decision }), 403, 'scope.denied');
    await grant('RISK_PARTNER_CLEAR', client);
    const blocked = await failure(await preview({ requestId: randomUUID(), fields: decision }), 400, 'gate.blocked');
    assert.equal(blocked.message, 'Resolve required evidence and specialist blockers before acceptance.');
    const upload = questionUpload(origin, client, cookie, jar.get('XSRF-TOKEN')!);
    const attachment = await upload('CE-001');
    assert.equal(attachment.status, 200, await attachment.clone().text());
    const requestedPdf = await get(`clients/${client}/acceptance/evidence/${(await attachment.json()).id}?preview=true`);
    assert.equal(requestedPdf.status, 200);
    assert.match(requestedPdf.headers.get('content-disposition') ?? '', /^attachment;/);
    await db.acceptanceQuestionEvidence.createMany({
      data: acceptanceQuestionBanks.CE.filter(q => q.requiresEvidence && q.code !== 'CE-001')
        .map(q => prerequisiteEvidence(firmId, client, fixtureUser, q.code)),
    });
    for (const q of acceptanceQuestionBanks.CE.filter(x => x.requiresEvidence && x.code !== 'CE-001')) {
      const reply = q.answerType === 'TEXT' ? 'Documented' : q.adverseAnswer === 'YES' ? 'No' : 'Yes';
      const saved = await post(`clients/${client}/acceptance/answers/${q.code}`, { answer: reply, evidence: `EV-${q.code}`, generation: '1', revision: '0' });
      assert.equal(saved.status, 204, `${q.code}: ${await saved.text()}`);
    }
    const decided = await reviewed(decision);
    assert.equal(decided.receipt.kind, 'DECISION');
    const accepted = decided.receipt.resourceId;
    const after = await workspace();
    assert.deepEqual([after.client.status, after.selectedDecision.id, after.selectedDecision.decision, after.selectedDecision.decidedBy, after.historical,
      after.repository.logicalKey, after.repository.state, after.checklist.currentDecision, after.checklist.canDecide],
      ['ACCEPTED', accepted, 'Accepted', 'Pat Partner', false, `client-workspace/${firmId}/${client}`, 'WAITING_FOR_INTEGRATION', 'Accepted', false]);
    await failure(await preview({ requestId: randomUUID(), fields: answer }), 400, 'protected-state.denied');
    assert.deepEqual(await (await get(`assessments/${accepted}/decision`)).json(), { clientId: client, decisionId: accepted });

    // Continuance opens the next generation; the earlier decision then reads as historical and read-only.
    const continued = await reviewed(fields('CONTINUANCE'));
    assert.deepEqual([continued.receipt.generation, continued.receipt.resultGeneration], ['1', '2']);
    const renewal = await workspace();
    assert.deepEqual([renewal.checklist.generation, renewal.checklist.path, renewal.selectedDecision], ['2', 'CONTINUANCE', null]);
    const earlier = await workspace(`?decisionId=${accepted}`);
    assert.deepEqual([earlier.historical, earlier.selectedDecision.id, earlier.checklist.canEdit, earlier.checklist.canStartContinuance], [true, accepted, false, false]);

    // RV-016 alone can go to the Partner. Missing evidence must still stop preview.
    const annual = { ...decision, generation: '2', rationale: 'Partner reviewed the outstanding RV-016 policy.' };
    await failure(await preview({ requestId: randomUUID(), fields: annual }), 400, 'gate.blocked');
    await db.acceptanceQuestionEvidence.createMany({
      data: acceptanceQuestionBanks.RV.filter(q => q.requiresEvidence)
        .map(q => ({ ...prerequisiteEvidence(firmId, client, fixtureUser, q.code), bank: 'RV', generation: 2n })),
    });
    const amber = (await workspace()).checklist;
    assert.equal(amber.ready, false);
    assert.equal(amber.evaluation.status, 'AMBER');
    assert.match(amber.evaluation.reasons.join(' '), /RV-016 still needs a firm questionnaire-policy decision/);
    assert.deepEqual(amber.blockers.map((b: { kind: string }) => b.kind), ['question-policy-pending']);
    const acceptance = await reviewed(annual);
    assert.equal(acceptance.preview.before.ready, false);
    assert.equal(acceptance.receipt.generation, '2');
    const retained = await workspace();
    assert.equal(retained.selectedDecision.id, acceptance.receipt.resourceId);
    assert.equal(retained.selectedDecision.decision, 'Accepted');
    assert.equal(retained.checklist.canDecide, false);

    // New files undergo stricter checks. Exact historical receipts remain readable
    // and replayable, but their bytes do not become valid for a new revision.
    const legacy = (await db.client.create({ data: { firmId, name: 'Historical files fixture', commercialStatus: 'PROSPECT' } })).id;
    await grant('ENGAGEMENT_READ', legacy);
    await grant('FIELDWORK_WRITE', legacy);
    const legacyUpload = questionUpload(origin, legacy, cookie, jar.get('XSRF-TOKEN')!);
    const forbidden = alteredDocument('word/_rels/document.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" ' +
      'Target="https://example.invalid/" TargetMode="External"/></Relationships>');
    const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
    const fileName = 'retained.docx';
    const contentSha256 = digest(forbidden);
    const historical = await db.acceptanceQuestionEvidence.create({ data: {
      ...prerequisiteEvidence(firmId, legacy, fixtureUser, 'CE-005'),
      fileName, contentSha256, content: new Uint8Array(forbidden), byteCount: forbidden.length,
      requestSha256: digest(JSON.stringify([fixtureUser, legacy, 'CE-005', '1', '0', 'ATTACHED', fileName, contentSha256, null, null, null, null])),
    } });
    const retainedDownload = await get(`clients/${legacy}/acceptance/evidence/${historical.id}?preview=true`);
    assert.equal(retainedDownload.status, 200);
    assert.match(retainedDownload.headers.get('content-disposition') ?? '', /^attachment;/);
    assert.deepEqual(Buffer.from(await retainedDownload.arrayBuffer()), forbidden);
    const replay = await legacyUpload('CE-005', '0', historical.requestId, forbidden, fileName, docxType);
    assert.equal(replay.status, 200, await replay.clone().text());
    assert.deepEqual(await replay.json(), { id: historical.id });
    await failure(await legacyUpload('CE-005', '0', historical.requestId, forbidden, fileName, 'image/png'), 400, 'acceptance.evidence.invalid');
    await failure(await legacyUpload('CE-005', '1', randomUUID(), forbidden, fileName, docxType), 400, 'acceptance.evidence.invalid');
    assert.equal(await db.acceptanceQuestionEvidence.count({ where: { clientId: legacy } }), 1);

    // Keep preview probes in the assessment fixture, separate from the live
    // browser journey. Both use the production request limits.
    const otherFirm = await db.firm.create({ data: { id: randomUUID(), name: 'Separate evidence firm' } });
    const foreign = (await db.client.create({ data: { firmId: otherFirm.id, name: 'Separate evidence client' } })).id;
    let evidenceRevision = 1, previewImage = '';
    for (const [bytes, filename, media] of [[docx, 'certificate.docx', docxType], [jpeg, 'copy.JPEG', 'image/jpeg'],
      [png, 'copy.png', 'image/png']] as const) {
      const saved = await legacyUpload('CE-005', String(evidenceRevision++), randomUUID(), bytes, filename, media);
      assert.equal(saved.status, 200, await saved.clone().text());
      const file = (await saved.json()).id;
      const path = `clients/${legacy}/acceptance/evidence/${file}`;
      const preview = await get(path + '?preview=true');
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get('content-type'), media);
      assert.equal(preview.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(preview.headers.get('cache-control'), 'no-store');
      assert.equal(preview.headers.get('content-security-policy'), 'sandbox');
      if (media.startsWith('image/')) {
        previewImage = path + '?preview=true';
        assert.equal(preview.headers.get('content-disposition'), 'inline');
        for (const opt of ['?preview=TRUE', '?preview=true&preview=false']) {
          const wrongQuery = await get(path + opt);
          assert.equal(wrongQuery.status, 200);
          assert.match(wrongQuery.headers.get('content-disposition') ?? '', /^attachment;/);
        }
      } else assert.match(preview.headers.get('content-disposition') ?? '', /^attachment;/);
      assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes);
      await failure(await get(`clients/${client}/acceptance/evidence/${file}?preview=true`), 403, 'scope.denied');
      await failure(await get(`clients/${foreign}/acceptance/evidence/${file}?preview=true`), 403, 'scope.denied');
    }

    // Losing the read grant closes the workspace and the route.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'ENGAGEMENT_READ' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await get(`clients/${client}/assessment`), 403, 'scope.denied');
    assert.ok(previewImage);
    await failure(await get(previewImage), 403, 'scope.denied');
    await failure(await get(`assessments/${client}`), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
