import { overdueArchive } from '../../../tests/integration/overdue-archive.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { runAsApiLogin } from './restricted-api-login.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('the communication register appends internal notes with follow-ups under the author\'s request key', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', WORKFLOW_EXPERIENCE_ENABLED: 'true', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-communications-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, CommunicationRegisterUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      communicationRegister, recordCommunication, communicationReceipt,
    } = server;
    disconnect = () => db.$disconnect();

    // Mia (signed in) is a firm-wide REVIEWER with review authority, the source Manager. Cal is an APPROVER on client one.
    // Sam is a PREPARER, Ada the operational ADMIN (D-P10) and Oli a REVIEWER on the other client: none of them may use
    // this register. Rae (client one) and Fay (whole firm) are follow-up choices; Bob's grant covers only the other
    // engagement and Ina is inactive, so neither is offered (D-P53). Uma has Mia's firm-wide rights and is on no team:
    // the register is closed to her and she is no choice (R23-D08).
    const firmId = randomUUID(), clientId = randomUUID(), otherClient = randomUUID(), otherFirm = randomUUID();
    const cal = randomUUID(), sam = randomUUID(), ada = randomUUID(), oli = randomUUID(), rae = randomUUID(), fay = randomUUID(), bob = randomUUID(), ina = randomUUID(), uma = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Register firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    await db.client.create({ data: { id: otherClient, firmId, name: 'Client two' } as never });
    for (const [id, email, displayName, role, active] of [
      [fixtureUser, 'mia@example.test', 'Mia Manager', 'REVIEWER', true], [cal, 'cal@example.test', 'Cal Partner', 'APPROVER', true],
      [sam, 'sam@example.test', 'Sam Staff', 'PREPARER', true], [ada, 'ada@example.test', 'Ada Admin', 'ADMIN', true],
      [oli, 'oli@example.test', 'Oli Other', 'REVIEWER', true], [rae, 'rae@example.test', null, 'PREPARER', true],
      [fay, 'fay@example.test', 'Fay Finance', 'BILLING', true], [bob, 'bob@example.test', 'Bob Elsewhere', 'PREPARER', true],
      [ina, 'ina@example.test', 'Ina Inactive', 'PREPARER', false], [uma, 'uma@example.test', 'Uma Unassigned', 'REVIEWER', true],
    ] as const) await db.user.create({ data: { id, email, displayName, role, active } });
    const grant = (userId: string, capability: string, scope: Record<string, unknown> = {}, firm = firmId) =>
      db.roleGrant.create({ data: { userId, capability, firmId: firm, grantedBy: fixtureUser, reason: 'staffing', ...scope } as never });
    const engagement = (client: string, name: string) => db.engagement.create({ data: {
      firmId, clientId: client, name, serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'),
    } }).then(row => row.id);
    const engagementId = await engagement(clientId, 'FY audit');
    const sibling = await engagement(clientId, 'Sibling audit');
    const elsewhere = await engagement(otherClient, 'Other audit');
    for (const user of [fixtureUser, uma]) for (const capability of ['REVIEW_RESOLVE', 'ENGAGEMENT_READ']) await grant(user, capability);
    await grant(cal, 'REVIEW_RESOLVE', { clientId });
    await grant(sam, 'FIELDWORK_WRITE', { clientId });
    await grant(ada, 'REVIEW_RESOLVE');
    await grant(oli, 'REVIEW_RESOLVE', { clientId: otherClient });
    await grant(rae, 'ENGAGEMENT_READ', { clientId });
    await grant(fay, 'ENGAGEMENT_READ');
    await grant(bob, 'ENGAGEMENT_READ', { clientId, engagementId: sibling });
    await grant(ina, 'ENGAGEMENT_READ');
    await grant(oli, 'REVIEW_RESOLVE', {}, otherFirm);
    const join = (userId: string, id: string, role: string) => db.membership.create({ data: { userId, firmId,
      clientId: id === elsewhere ? otherClient : clientId, engagementId: id, role } });
    for (const [user, role] of [[fixtureUser, 'REVIEWER'], [cal, 'APPROVER'], [sam, 'PREPARER'], [ada, 'ADMIN'],
      [rae, 'PREPARER'], [fay, 'BILLING'], [ina, 'PREPARER']] as const) await join(user, engagementId, role);
    for (const [user, role] of [[fixtureUser, 'REVIEWER'], [cal, 'APPROVER'], [bob, 'PREPARER']] as const) await join(user, sibling, role);
    for (const user of [fixtureUser, oli]) await join(user, elsewhere, 'REVIEWER');
    const actor = (userId: string, firm = firmId) => ({ userId, firmId: firm });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class RegisterModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, CommunicationRegisterUiController,
        server.WorkspaceUiController, server.PortfolioUiController, server.PlanningUiController, server.BudgetUiController,
        server.StatutoryMilestonesUiController, server.WorkflowTasksUiController, server.EngagementWorkflowPlanUiController], providers: [StaffSessionGuard] })(RegisterModule);
      return RegisterModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const base = (id: string) => `${origin}/api/ui/engagements/${id}/communication-register`;
    const get = (path: string, id = engagementId) => fetch(`${base(id)}${path}`, { headers: { cookie } });
    const post = (body: unknown, withXsrf = true, id = engagementId) => fetch(base(id), {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...(withXsrf ? xsrf : {}) },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
      return body;
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const invalidMessage = 'Choose a type and past or current date, then provide a subject and notes. A correspondence needs a reference. A follow-up needs a commitment, date and responsible staff member.';
    const meeting = (overrides: Record<string, unknown> = {}) => ({
      requestId: randomUUID(), kind: 'MEETING', occurredOn: day(-3), subject: '  Planning meeting  ', notes: ' Agreed the timetable. ',
      correspondenceReference: '   ', commitment: null, followUpOn: null, responsibleUserId: null, ...overrides,
    });

    // The empty register: Mia may record, and the follow-up choices are current staff covering this engagement, by name.
    const empty = await ok(await get(''));
    assert.deepEqual({ ...empty, eligibleStaff: undefined }, { engagementId, canRecord: true, page: 0, hasMore: false, entries: [], eligibleStaff: undefined });
    assert.deepEqual(empty.eligibleStaff.map((s: { name: string }) => s.name), ['Ada Admin', 'Cal Partner', 'Fay Finance', 'Mia Manager', 'Sam Staff', 'rae@example.test']);
    for (const who of [sam, ada, oli, uma]) await assert.rejects(communicationRegister(actor(who), engagementId, 0),
      refused('scope.denied', 'The communication register is unavailable in your current engagement scope.'));
    await assert.rejects(communicationRegister(actor(oli, otherFirm), engagementId, 0), refused('scope.denied'));
    await assert.rejects(communicationRegister(actor(cal), elsewhere, 0), refused('scope.denied'));
    assert.equal((await communicationRegister(actor(cal), engagementId, 0)).canRecord, true);
    for (const page of ['-1', '1001', 'two', '2147483648'])
      await failure(await get(`?page=${page}`), 400, 'request.invalid', 'Choose a valid register page.');
    await failure(await get('', 'not-a-guid'), 404, 'not.found');
    await failure(await get('', randomUUID()), 403, 'scope.denied');

    // Recording: CSRF first, then the request shape, the canonical note, and authority.
    await failure(await post(meeting(), false), 403, 'csrf.invalid');
    for (const bad of [{ requestId: 'nope' }, { requestId: null }, { occurredOn: null }, { occurredOn: '2026-02-30' }, { subject: 7 }, { followUpOn: 'soon' }, { responsibleUserId: 'x' }])
      await failure(await post(meeting(bad)), 400, 'request.invalid');
    await failure(await post([meeting()]), 400, 'request.invalid');
    const withoutKey = meeting();
    delete (withoutKey as Record<string, unknown>).requestId;
    for (const bad of [
      { requestId: '00000000-0000-0000-0000-000000000000' }, { kind: 'meeting' }, { kind: 'EMAIL' }, { occurredOn: day(1) },
      { occurredOn: '0001-01-01' }, { subject: '   ' }, { subject: 'x'.repeat(201) }, { subject: 'Line\tbreak' }, { notes: '' },
      { notes: 'x'.repeat(6001) }, { notes: 'nul\u0000byte' }, { kind: 'CORRESPONDENCE' }, { kind: 'CORRESPONDENCE', correspondenceReference: 'r'.repeat(251) },
      { kind: 'CORRESPONDENCE', correspondenceReference: 'Ref\u0007' }, { commitment: 'c'.repeat(2001) },
      { followUpOn: day(0) }, { responsibleUserId: rae }, { followUpOn: day(-4), responsibleUserId: rae, commitment: 'Send the list' },
      { followUpOn: day(2), responsibleUserId: rae }, { followUpOn: day(2), responsibleUserId: '00000000-0000-0000-0000-000000000000', commitment: 'x' },
    ]) await failure(await post(meeting(bad)), 400, 'communication.invalid', invalidMessage);
    await failure(await post(withoutKey), 400, 'communication.invalid', invalidMessage);
    assert.equal(await db.engagementCommunicationNote.count(), 0);
    await failure(await post(meeting(), true, randomUUID()), 403, 'scope.denied');
    await assert.rejects(recordCommunication(actor(sam), engagementId, { ...meeting(), occurredOn: null } as never), refused('communication.invalid'));
    await assert.rejects(recordCommunication(actor(uma), engagementId, meeting() as never), refused('scope.denied'));
    for (const who of [sam, ada]) await assert.rejects(recordCommunication(actor(who), engagementId, {
      requestId: randomUUID(), kind: 'MEETING', occurredOn: 20_000, subject: 'S', notes: 'N', correspondenceReference: null, commitment: null, followUpOn: null, responsibleUserId: null,
    }), refused('scope.denied'));
    for (const unavailable of [bob, ina, oli, uma, randomUUID()])
      await failure(await post(meeting({ followUpOn: day(2), responsibleUserId: unavailable, commitment: 'Send the list' })), 400,
        'communication.staff-unavailable', 'Choose a current staff member for this engagement.');

    // A note is trimmed and recorded once per request key; the same request answers its receipt, a changed one conflicts.
    const first = meeting({ followUpOn: day(5), responsibleUserId: rae.toUpperCase(), commitment: ' Send the timetable ' });
    const receipt = (await ok(await post(first))).value;
    assert.deepEqual(Object.keys(receipt).sort(), ['engagementId', 'noteId', 'requestId']);
    assert.equal(receipt.engagementId, engagementId);
    assert.equal(receipt.requestId, first.requestId);
    assert.deepEqual((await ok(await post(first))).value, receipt);
    await failure(await post({ ...first, notes: 'Different notes' }), 409, 'idempotency.conflict', 'This request key is already bound to different notes.');
    assert.deepEqual(await ok(await get(`/receipts/${first.requestId}`)), receipt);
    await failure(await get(`/receipts/${randomUUID()}`), 404, 'communication.receipt-not-found', 'No matching register receipt has been observed.');
    await failure(await get('/receipts/zzz'), 404, 'not.found');
    await assert.rejects(communicationReceipt(actor(cal), engagementId, first.requestId), refused('communication.receipt-not-found'));
    await assert.rejects(communicationReceipt(actor(sam), engagementId, first.requestId), refused('scope.denied'));
    const call = meeting({ subject: 'Call with the CFO', notes: 'Discussed confirmations.' });
    const cal1 = await recordCommunication(actor(cal), engagementId, {
      requestId: call.requestId, kind: 'PHONE_CALL', occurredOn: Math.floor(Date.now() / 86_400_000) - 1, subject: call.subject, notes: call.notes,
      correspondenceReference: null, commitment: null, followUpOn: null, responsibleUserId: null,
    });
    await ok(await post(meeting({ kind: 'CORRESPONDENCE', occurredOn: day(-3), subject: 'Letter', notes: 'Sent the request.', correspondenceReference: ' REF-12 ' })));
    await ok(await post(meeting({ subject: 'Elsewhere', notes: 'Other client.' }), true, elsewhere));

    // The page shows the newest first with names; the database keeps every note unchanged.
    const page = await ok(await get('?page=0'));
    assert.equal(page.hasMore, false);
    assert.deepEqual(page.entries.map((e: { subject: string }) => e.subject), ['Call with the CFO', 'Letter', 'Planning meeting']);
    const planning = page.entries[2];
    assert.deepEqual({ ...planning, id: undefined, recordedAtUtc: undefined }, {
      id: undefined, kind: 'MEETING', occurredOn: day(-3), subject: 'Planning meeting', notes: 'Agreed the timetable.',
      correspondenceReference: null, commitment: 'Send the timetable', followUpOn: day(5), responsibleName: 'rae@example.test',
      recordedByName: 'Mia Manager', recordedAtUtc: undefined,
    });
    assert.equal(page.entries[0].recordedByName, 'Cal Partner');
    assert.equal(page.entries[0].id, cal1.noteId);
    assert.equal(page.entries[1].correspondenceReference, 'REF-12');
    assert.deepEqual((await ok(await get('?page=1'))).entries, []);
    for (let i = 0; i < 20; i++) await recordCommunication(actor(fixtureUser), engagementId, {
      requestId: randomUUID(), kind: 'MEETING', occurredOn: Math.floor(Date.now() / 86_400_000) - 10, subject: `Old ${i}`, notes: 'Old note',
      correspondenceReference: null, commitment: null, followUpOn: null, responsibleUserId: null,
    });
    const full = await ok(await get(''));
    assert.equal(full.entries.length, 20);
    assert.equal(full.hasMore, true);
    assert.equal((await ok(await get('?page=1'))).entries.length, 3);
    assert.equal((await communicationRegister(actor(fixtureUser), sibling, 0)).entries.length, 0);

    const rejects = (work: Promise<unknown>) => assert.rejects(work, (error: unknown) => /retained unchanged/.test(String((error as Error).message)) || (console.error(error), false));
    await rejects(db.engagementCommunicationNote.update({ where: { id: receipt.noteId }, data: { notes: 'Rewritten' } }));
    await rejects(db.engagementCommunicationNote.delete({ where: { id: receipt.noteId } }));
    const row = (overrides: Record<string, unknown>) => db.engagementCommunicationNote.create({ data: {
      id: randomUUID(), firmId, clientId, engagementId, authorUserId: fixtureUser, requestId: randomUUID(), requestDigest: 'a'.repeat(64),
      kind: 'MEETING', occurredOn: new Date(), subject: 'Direct', notes: 'Direct', recordedAt: new Date(), ...overrides,
    } as never });
    for (const bad of [{ kind: 'EMAIL' }, { requestDigest: 'A'.repeat(64) }, { subject: ' padded' }, { kind: 'CORRESPONDENCE' },
      { followUpOn: new Date() }, { responsibleUserId: rae, followUpOn: new Date(), commitment: null },
      { occurredOn: new Date(Date.now() + 3 * 86_400_000) }, { clientId: otherClient }])
      await assert.rejects(row(bad));
    await assert.rejects(row({ requestId: first.requestId }));

    const scope = { firmId, clientId, engagementId };
    const dueAt = await overdueArchive(db, scope);
    const { archiveContentState } = await import('../../../packages/server/src/modules/governance/compliance-archive-deadline.js');
    const at = (offset: number) => archiveContentState(db, scope, new Date(dueAt.getTime() + offset));
    assert.deepEqual(await Promise.all([-1, 0, 1].map(at)), ['WRITABLE', 'OVERDUE', 'OVERDUE']);
    await db.scheduledDeadline.create({ data: { ...scope, eventType: 'compliance.archive_lock_60d',
      classification: 'ENFORCEMENT', dueAt: new Date(Date.now() + 86_400_000), idempotencyKey: randomUUID(), payload: {} } });
    const overdue = await ok(await get(''));
    assert.equal(overdue.canRecord, false);
    assert.deepEqual(overdue.eligibleStaff, []);
    assert.deepEqual((await ok(await post(first))).value, receipt);
    await failure(await post({ ...first, notes: 'Changed replay' }), 409, 'idempotency.conflict');
    await failure(await post(meeting({ notes: 'Private overdue content' })), 400, 'protected-state.denied');
    assert.equal(await db.engagementCommunicationNote.count({ where: { engagementId } }), 23);
    const refusal = await db.auditEvent.findFirstOrThrow({ where: { engagementId, action: 'OVERDUE_ENGAGEMENT_WRITE_REFUSED' } });
    assert.deepEqual(refusal.payload, { writeType: 'ENGAGEMENT_COMMUNICATION_NOTE' });
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: engagementId } })).state, 'COMPLIANCE_COUNTDOWN');
    assert.equal((await ok(await get('', sibling))).canRecord, true);

    if (process.env.RUN_OVERDUE_REGISTER_BROWSER === '1') {
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
          stdio: 'inherit', env: { ...process.env, RUN_COMMUNICATIONS_BROWSER: '1', COMMUNICATIONS_ORIGIN: origin,
            COMMUNICATIONS_ENGAGEMENT_ID: engagementId, COMMUNICATIONS_MANAGER_COOKIE: cookie.split(';')[0] },
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Overdue register Chromium check failed.')));
      });
    }

    // An archived column without the retained lock is inconsistent, not an approved freeze or permission to append.
    await db.engagement.update({ where: { id: sibling }, data: { state: 'ARCHIVED_READ_ONLY' } });
    const inconsistentArchive = await ok(await get('', sibling));
    assert.equal(inconsistentArchive.canRecord, false);
    assert.deepEqual(inconsistentArchive.eligibleStaff, []);
    await failure(await post(meeting(), true, sibling), 400, 'gate.blocked');
    assert.equal(await db.engagementCommunicationNote.count({ where: { engagementId: sibling } }), 0);
    assert.equal(await db.auditEvent.count({ where: { engagementId: sibling, action: 'FROZEN_ENGAGEMENT_WRITE_REFUSED' } }), 0);

    // The same work must succeed under the provisioned API login, not only as the owner.
    const restricted = await engagement(clientId, 'Restricted login audit');
    await join(fixtureUser, restricted, 'REVIEWER');
    assert.deepEqual(await runAsApiLogin(uri, 'apps/api/tests/practice-records-role.ts', ['communications', firmId, fixtureUser, restricted]), { ok: true });
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
