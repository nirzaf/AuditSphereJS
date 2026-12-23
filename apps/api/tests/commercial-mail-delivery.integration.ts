import { assertUncertainOutcomes } from '../../../packages/server/tests/uncertain-outcomes.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { commercialWorker } from './commercial-mail-fixture.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);


test('[AC-32] [AC-44] [AC-45] [AC-50] queued commercial emails are sent once, only to a recipient whose authority still holds, with the exact retained artifact, and a refused one again only after a reviewed operator re-arm', { timeout: process.platform === 'win32' ? 360_000 : 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'commercial-mail-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Dispatch firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    for (const userId of [fixtureUser, colleague])
      await db.roleGrant.create({ data: { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    app = await NestFactory.create((() => {
      class MailModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(MailModule);
      return MailModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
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
    const ok = async (response: Response, status = 200) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return status === 204 ? null : response.json();
    };
    const send = (proposalId: string) => post(`proposals/${proposalId}/sent`);

    const manager = randomUUID();
    await db.rateCardVersion.create({ data: { id: manager, firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR', ratePerHour: '750', status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });
    await db.firmCommercialProfile.create({ data: {
      id: randomUUID(), firmId, version: 1n, legalName: 'Pat & Partners', address: 'West Bay, Doha', contactEmail: 'office@pat.example', contactPhone: '+974 4000 0000',
      accentColorHex: '#0F4C81', closingText: 'We look forward to working with you.', firmHistoryAndRegistrations: 'Founded 2001.', industryCredentials: 'Trading sector.',
      auditMethodology: 'Risk-based.', createdByUserId: fixtureUser, createdAt: new Date(),
    } });

    /** An accepted opportunity whose first proposal is priced by an approved quotation and drafted by the session user. */
    async function pricedProposal(name: string, contact: { contactName: string | null; contactEmail: string | null }) {
      const leadId = randomUUID(), clientId = randomUUID(), opportunityId = randomUUID();
      await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: name, ...contact, status: 'QUALIFIED', createdBy: fixtureUser } });
      await db.client.create({ data: { id: clientId, firmId, name, legalName: name, commercialStatus: 'PROSPECT' } });
      await db.opportunity.create({ data: {
        id: opportunityId, firmId, leadId, acceptanceClientId: clientId, discoveryIdentitySha256: 'a'.repeat(64), serviceRoute: 'FinancialStatementAudit',
        entityScope: `Audit of ${name}.`, periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), entityScopeConfirmedByUserId: fixtureUser,
        entityScopeConfirmedAt: new Date(), ownerUserId: fixtureUser, stage: 'DISCOVERY',
      } });
      const client = await db.client.findUniqueOrThrow({ where: { id: clientId } });
      await db.clientAcceptanceDecision.create({ data: {
        id: randomUUID(), firmId, clientId, opportunityId, path: 'NEW_CLIENT', generation: client.inputGeneration, serviceRoute: 'FinancialStatementAudit',
        decision: 'Accepted', decidedByUserId: colleague, decidedAt: new Date(),
        opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } }), client),
      } as never });
      const { id: proposalId } = await ok(await post(`opportunities/${opportunityId}/proposals`, {
        expectedRevision: '0', serviceProfile: 'IFRS audit', scope: `Audit of ${name}.`, exclusions: 'Tax filings', deliverables: 'Audit report', dependencies: '',
        fee: '15000', currency: 'QAR', periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Fieldwork in February',
      }));
      const { id: quotationId } = await ok(await post(`proposals/${proposalId}/quotation`, {
        proposalRevision: '1', revision: '0', complexity: '1.1', risk: '5', discount: '0', nonStandardTerms: false, note: null,
        lines: [{ role: 'Audit Manager', activity: 'General', hours: '10.5', rateCardId: manager }],
      }));
      await ok(await post(`quotations/${quotationId}/submit`), 204);
      return { leadId, clientId, opportunityId, proposalId, quotationId };
    }
    const render = async (proposalId: string, quotationId: string) =>
      (await ok(await post(`proposals/${proposalId}/documents/quotation`, { quotationId, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null }))).id as string;

    const { CommercialMailDeliveryService, SystemClock, COMMERCIAL_MAIL_LEASE_MS, revokeClientRouting } = server;
    const delivery = (now?: () => Date) => new CommercialMailDeliveryService(server.db, now ? { now } : new SystemClock());
    const deliverPendingCommercialMail = (provider: Parameters<InstanceType<typeof CommercialMailDeliveryService>['deliver']>[0], options: { now?: () => Date } = {}) =>
      delivery(options.now).deliver(provider);
    const expireStaleCommercialMail = (now: Date, batchSize?: number) => delivery().expireStale(now, batchSize);
    type Sent = { recipients: readonly { email: string }[]; subject: string; textBody: string; attachments?: readonly { name: string; contentType: string; bytes: Uint8Array }[] };
    const sent: Sent[] = [];
    let preflights = 0;
    const provider = (send: (message: Sent) => Promise<{ accepted: true; status: number; receipt: string | null }>, preflight = async () => { preflights++; }) =>
      ({ preflight, send: async (message: Sent) => { sent.push(message); return send(message); } });
    const accepting = provider(async () => ({ accepted: true, status: 202, receipt: 'graph-request-1' }));
    const attempts = (notificationId: string) => db.commercialMailDeliveryAttempt.findMany({ where: { notificationId }, orderBy: { sequence: 'asc' } });
    const queue = async (name: string, email: string) => {
      const p = await pricedProposal(name, { contactName: 'Contact ' + name, contactEmail: email });
      await server.reviewProposal(actor(colleague), p.proposalId);
      const documentId = await render(p.proposalId, p.quotationId);
      assert.equal(await ok(await send(p.proposalId), 204), null);
      const notification = await db.commercialNotification.findFirstOrThrow({ where: { proposalId: p.proposalId } });
      return { ...p, documentId, notification };
    };

    // [AC-50] [AC-32] A queued prospect proposal is sent once with its exact rendered quotation attached.
    assert.deepEqual(await deliverPendingCommercialMail(null), { claimed: 0, accepted: 0, rejected: 0, unknown: 0, blocked: 0, deferred: 0, disabled: true });
    const { run, rearm: review } = commercialWorker(uri);
    const recover = () => run('disabled');
    assert.equal((await recover()).unknown, 0);
    const gulf = await queue('Gulf Trading WLL', ' Noor@Gulf.example ');
    assert.equal((await run('preflight')).deferred, 1);
    const quotation = await db.commercialDocument.findUniqueOrThrow({ where: { id: gulf.documentId } });
    // A local token failure proves nothing was sent: nothing is written and the email stays queued.
    const refusedToken = provider(async () => { throw new Error('unreachable'); }, async () => { throw Object.assign(new Error('token'), { code: 'GRAPH_MAIL_TENANT_WIDE', definite: true }); });
    assert.equal((await deliverPendingCommercialMail(refusedToken)).deferred, 1);
    assert.equal(sent.length, 0);
    assert.equal((await db.commercialNotification.findUniqueOrThrow({ where: { id: gulf.notification.id } })).deliveryState, 'QUEUED');
    assert.equal((await attempts(gulf.notification.id)).length, 0);

    let premature = -1;
    const first = await deliverPendingCommercialMail(provider(async () => {
      premature = await expireStaleCommercialMail(new Date(Date.now() + COMMERCIAL_MAIL_LEASE_MS + 1000));
      return { accepted: true, status: 202, receipt: 'graph-request-1' };
    }));
    assert.equal(premature, 0);
    assert.deepEqual([first.claimed, first.accepted, preflights], [1, 1, 1]);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.recipients, [{ email: 'Noor@Gulf.example' }]);
    assert.equal(sent[0]!.subject, gulf.notification.subject);
    assert.equal(sent[0]!.textBody, gulf.notification.body);
    assert.deepEqual(sent[0]!.attachments!.map(a => [a.name, a.contentType, Buffer.from(a.bytes).equals(Buffer.from(quotation.bytes))]),
      [[quotation.fileName, quotation.contentType, true]]);
    const delivered = await db.commercialNotification.findUniqueOrThrow({ where: { id: gulf.notification.id } });
    assert.equal(delivered.deliveryState, 'PROVIDER_ACCEPTED');
    assert.ok(delivered.deliveredAt instanceof Date);
    const [accepted] = await attempts(gulf.notification.id);
    assert.deepEqual([accepted!.sequence, accepted!.state, accepted!.code, accepted!.providerReceipt], [1, 'ACCEPTED', null, 'graph-request-1']);
    // A provider receipt is terminal: later passes never send it again.
    assert.equal((await deliverPendingCommercialMail(accepting)).claimed, 0);
    assert.equal(sent.length, 1);
    assert.equal((await ok(await get(`proposals/${gulf.proposalId}`))).dispatchState, 'PROVIDER_ACCEPTED');

    // Attempts are retained evidence and only record an outcome once.
    await assert.rejects(db.commercialMailDeliveryAttempt.delete({ where: { id: accepted!.id } }), /retained/);
    await assert.rejects(db.commercialMailDeliveryAttempt.update({ where: { id: accepted!.id }, data: { state: 'UNKNOWN', code: 'X' } }), /immutable/);
    await assert.rejects(db.commercialMailDeliveryAttempt.create({ data: { id: randomUUID(), firmId, notificationId: gulf.notification.id, sequence: 2,
      state: 'STARTED', startedAt: new Date(), leaseExpiresAt: new Date(Date.now() + 1000) } }), /DISPATCHED/);
    await assert.rejects(db.commercialMailDeliveryAttempt.create({ data: { id: randomUUID(), firmId, notificationId: gulf.notification.id, sequence: 3,
      state: 'BLOCKED', code: 'X', startedAt: new Date(), leaseExpiresAt: new Date(Date.now() + 1000), completedAt: new Date() } }), /in order/);

    // A client's COMMERCIAL recipient revoked after the proposal was queued blocks delivery before any provider call.
    const doha = await pricedProposal('Doha Retail WLL', { contactName: 'Lead Contact', contactEmail: 'lead@doha.example' });
    await server.reviewProposal(actor(colleague), doha.proposalId);
    await db.opportunityProposal.update({ where: { id: doha.proposalId }, data: { practiceClientId: doha.clientId } });
    await render(doha.proposalId, doha.quotationId);
    const engagement = (await db.engagement.create({ data: { firmId, clientId: doha.clientId, name: 'Audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: doha.clientId, engagementId: engagement, role: 'APPROVER' } });
    const mona = (await db.clientContact.create({ data: { firmId, clientId: doha.clientId, name: 'Mona Saleh', email: 'mona@doha.example', contactRole: 'Finance Director', createdBy: fixtureUser } })).id;
    const routing = (await db.clientContactRouting.create({ data: { firmId, clientId: doha.clientId, clientContactId: mona, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: fixtureUser } })).id;
    assert.equal(await ok(await send(doha.proposalId), 204), null);
    const routed = await db.commercialNotification.findFirstOrThrow({ where: { proposalId: doha.proposalId } });
    assert.deepEqual([routed.recipientRoutingId, routed.recipient], [routing, 'mona@doha.example']);
    const [current] = await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL ROLE auditsphere_worker');
      const closed = await tx.$queryRaw<unknown[]>`SELECT 1 FROM public.lock_commercial_mail(${gulf.notification.id}::uuid)`;
      assert.equal(closed.length, 0);
      return tx.$queryRaw<{ id: string }[]>`SELECT mail->>'id' AS id FROM public.lock_commercial_mail(${routed.id}::uuid)`;
    });
    assert.equal(current?.id, routed.id);
    await revokeClientRouting(actor(fixtureUser), doha.clientId, routing, { reason: 'Mona left before the proposal went out' });
    const blocked = await deliverPendingCommercialMail(accepting);
    assert.deepEqual([blocked.claimed, blocked.blocked, sent.length], [1, 1, 1]);
    const [refusal] = await attempts(routed.id);
    assert.deepEqual([refusal!.state, refusal!.code], ['BLOCKED', 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED']);
    assert.equal((await db.commercialNotification.findUniqueOrThrow({ where: { id: routed.id } })).deliveryState, 'QUEUED');
    // A new recipient designated afterwards does not retarget the frozen email, and it is not attempted again.
    const tariq = (await db.clientContact.create({ data: { firmId, clientId: doha.clientId, name: 'Tariq Mansoor', email: 'tariq@doha.example', contactRole: 'Managing Director', createdBy: fixtureUser } })).id;
    await db.clientContactRouting.create({ data: { firmId, clientId: doha.clientId, clientContactId: tariq, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: fixtureUser } });
    assert.equal((await deliverPendingCommercialMail(accepting)).claimed, 0);
    assert.equal(sent.length, 1);

    // A retained quotation whose bytes no longer match the frozen offer is never sent.
    const qatar = await queue('Qatar Foods WLL', 'buyer@qatarfoods.example');
    await db.$executeRawUnsafe('ALTER TABLE "CommercialDocument" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe(`ALTER TABLE "CommercialDocument" DROP CONSTRAINT "CommercialDocument_digest_check"`);
    const original = (await db.commercialDocument.findUniqueOrThrow({ where: { id: qatar.documentId } })).bytes;
    const tampered = Buffer.from(original); tampered[tampered.length - 30] ^= 0xff;
    await db.commercialDocument.update({ where: { id: qatar.documentId }, data: { bytes: tampered } });
    assert.equal((await deliverPendingCommercialMail(accepting)).blocked, 1);
    await db.commercialDocument.update({ where: { id: qatar.documentId }, data: { bytes: original } });
    await db.$executeRawUnsafe(`ALTER TABLE "CommercialDocument" ADD CONSTRAINT "CommercialDocument_digest_check" CHECK ("sha256Hex" = encode(sha256("bytes"), 'hex'))`);
    await db.$executeRawUnsafe('ALTER TABLE "CommercialDocument" ENABLE TRIGGER USER');
    assert.deepEqual((await attempts(qatar.notification.id)).map(a => [a.state, a.code]), [['BLOCKED', 'COMMERCIAL_MAIL_ARTIFACT_MISMATCH']]);
    assert.equal(sent.length, 1);

    // [AC-45] A definite provider refusal is REJECTED; an ambiguous outcome is UNKNOWN; neither is resent.
    const lusail = await queue('Lusail Marine WLL', 'ops@lusail.example');
    const rejecting = provider(async () => { throw Object.assign(new Error('refused'), { code: 'GRAPH_HTTP_400', definite: true }); });
    assert.equal((await deliverPendingCommercialMail(rejecting)).rejected, 1);
    await assertUncertainOutcomes(db, { operations: 0, engagement: 0, commercial: 0 });
    assert.equal((await db.commercialNotification.findUniqueOrThrow({ where: { id: lusail.notification.id } })).deliveryState, 'REJECTED');
    assert.deepEqual((await attempts(lusail.notification.id)).map(a => [a.state, a.code]), [['REJECTED', 'GRAPH_HTTP_400']]);
    const wakra = await queue('Wakra Supplies WLL', 'accounts@wakra.example');
    const ambiguous = provider(async () => { throw Object.assign(new Error('gateway'), { code: 'GRAPH_HTTP_503', definite: false }); });
    assert.equal((await deliverPendingCommercialMail(ambiguous)).unknown, 1);
    await assertUncertainOutcomes(db, { operations: 0, engagement: 0, commercial: 1 });
    assert.equal((await db.commercialNotification.findUniqueOrThrow({ where: { id: wakra.notification.id } })).deliveryState, 'UNKNOWN');
    assert.deepEqual((await attempts(wakra.notification.id)).map(a => [a.state, a.code]), [['UNKNOWN', 'GRAPH_HTTP_503']]);
    const before = sent.length;
    assert.equal((await deliverPendingCommercialMail(accepting)).claimed, 0);
    assert.equal(sent.length, before);

    // A send that outlives its lease (a crashed worker looks the same) ends UNKNOWN; a late provider receipt does not overwrite it.
    const khor = await queue('Khor Holdings WLL', 'cfo@khor.example');
    const startedAt = new Date(Date.now() - COMMERCIAL_MAIL_LEASE_MS - 1000);
    let recovered: number[] = [];
    const slow = provider(async () => {
      assert.equal(await expireStaleCommercialMail(new Date(startedAt.getTime() + COMMERCIAL_MAIL_LEASE_MS - 1)), 0);
      assert.equal(await expireStaleCommercialMail(new Date(), 0), 0);
      const passes = await Promise.all([recover(), recover()]);
      recovered = passes.map(pass => pass.unknown).sort();
      return { accepted: true, status: 202, receipt: 'late' };
    });
    const late = await deliverPendingCommercialMail(slow, { now: () => startedAt });
    assert.deepEqual(recovered, [0, 1]);
    assert.deepEqual([late.claimed, late.accepted, late.unknown], [1, 0, 0]);
    assert.deepEqual((await attempts(khor.notification.id)).map(a => [a.state, a.code, a.providerReceipt]), [['UNKNOWN', 'COMMERCIAL_MAIL_OUTCOME_UNKNOWN', null]]);
    const khorMail = await db.commercialNotification.findUniqueOrThrow({ where: { id: khor.notification.id } });
    assert.deepEqual([khorMail.deliveryState, khorMail.deliveredAt], ['UNKNOWN', null]);
    await assertUncertainOutcomes(db, { operations: 0, engagement: 0, commercial: 2 });

    // Source OperationCommandWorkspace Retry: a firm Administrator re-arms a refused email once, through a reviewed
    // preview and a retained receipt; the worker attempts it again under a fresh authority check.
    const admin = randomUUID();
    await db.user.create({ data: { id: admin, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.roleGrant.create({ data: { userId: admin, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'firm administrator' } });
    const operator = { userId: admin, firmId, generation: '1' };
    const refusedWith = (code: string) => (error: { getResponse?: () => unknown }) => (error.getResponse?.() as { code?: string } | undefined)?.code === code;
    const rearm = async (notificationId: string) => {
      const requestId = randomUUID(), input = { action: 'RETRY', operationId: notificationId };
      const preview = await server.operatorCommandPreview(operator, { requestId, input });
      return { preview, execute: () => server.operatorCommandExecute(operator, { requestId, input, reviewBasis: preview.reviewBasis,
        expectedRequestHash: preview.requestHash, reviewed: true }) };
    };
    // Colleagues without administration cannot inspect commercial mail as operations.
    await assert.rejects(server.operatorCommandPreview({ userId: colleague, firmId, generation: '1' }, { requestId: randomUUID(), input: { action: 'RETRY', operationId: lusail.notification.id } }),
      refusedWith('scope.denied'));
    const lusailRetry = await rearm(lusail.notification.id);
    assert.deepEqual([lusailRetry.preview.canProceed, lusailRetry.preview.before.operation?.kind, lusailRetry.preview.before.operation?.status, lusailRetry.preview.before.operation?.errorCode],
      [true, server.COMMERCIAL_MAIL_DELIVERY, 'PROVIDER_BLOCKED', 'GRAPH_HTTP_400']);
    // The preview alone changes nothing.
    assert.equal((await deliverPendingCommercialMail(accepting)).claimed, 0);
    const lusailReceipt = await lusailRetry.execute();
    assert.equal(lusailReceipt.commandEvent.operationEventId, null);
    const lusailRearm = await db.commercialMailRearm.findUniqueOrThrow({ where: { id: lusailReceipt.commandEvent.commercialMailRearmId! } });
    assert.deepEqual([lusailRearm.notificationId, lusailRearm.afterSequence, lusailRearm.requestedByUserId], [lusail.notification.id, 1, admin]);
    assert.equal(lusailReceipt.commandEvent.after.operation?.status, 'RETRY_WAIT');
    // Repeating the same reviewed request returns the same receipt and records no second re-arm.
    assert.equal((await lusailRetry.execute()).id, lusailReceipt.id);
    assert.equal(await db.commercialMailRearm.count({ where: { notificationId: lusail.notification.id } }), 1);
    const resent = await deliverPendingCommercialMail(accepting);
    assert.deepEqual([resent.claimed, resent.accepted], [1, 1]);
    assert.deepEqual((await attempts(lusail.notification.id)).map(a => [a.sequence, a.state, a.code]), [[1, 'REJECTED', 'GRAPH_HTTP_400'], [2, 'ACCEPTED', null]]);
    assert.equal((await db.commercialNotification.findUniqueOrThrow({ where: { id: lusail.notification.id } })).deliveryState, 'PROVIDER_ACCEPTED');
    // Two provider requests in all: the refused one and the re-armed one.
    assert.equal(sent.filter(m => m.recipients[0]!.email === 'ops@lusail.example').length, 2);
    // An accepted email is never re-armed.
    assert.deepEqual((await rearm(lusail.notification.id)).preview.canProceed, false);

    // A re-armed email whose recipient authority is still revoked is refused again; the frozen recipient never changes.
    const dohaRetry = await rearm(routed.id);
    assert.deepEqual([dohaRetry.preview.canProceed, dohaRetry.preview.before.operation?.status], [true, 'AUTHORIZATION_BLOCKED']);
    await dohaRetry.execute();
    const denied = await run('accept');
    assert.deepEqual([denied.blocked, denied.sent], [1, []]);
    assert.deepEqual((await attempts(routed.id)).map(a => [a.sequence, a.state, a.code]),
      [[1, 'BLOCKED', 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED'], [2, 'BLOCKED', 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED']]);

    // An uncertain outcome is reconciled, never resent: the re-arm is refused and nothing is recorded.
    const wakraRetry = await rearm(wakra.notification.id);
    assert.equal(wakraRetry.preview.canProceed, false);
    assert.match(wakraRetry.preview.blockers.join(' '), /uncertain/);
    await assert.rejects(wakraRetry.execute(), refusedWith('operations.state'));
    assert.equal(await db.commercialMailRearm.count({ where: { notificationId: wakra.notification.id } }), 0);
    const historical = await queue('Historical Example WLL', 'ops@historical.example');
    const legacyProvider = provider(async () => {
      throw Object.assign(new Error('Historical classification'), { code: 'GRAPH_HTTP_307', definite: true });
    });
    assert.equal((await deliverPendingCommercialMail(legacyProvider)).rejected, 1);
    const historicalRetry = await rearm(historical.notification.id);
    assert.equal(historicalRetry.preview.before.operation?.status, 'RESULT_UNCERTAIN');
    assert.equal(historicalRetry.preview.canProceed, false);
    await assert.rejects(historicalRetry.execute(), refusedWith('operations.state'));
    await assert.rejects(db.commercialMailRearm.create({ data: { id: randomUUID(), firmId, notificationId: historical.notification.id,
      afterSequence: 1, requestedByUserId: admin, createdAt: new Date() } }), /refused/);
    assert.equal((await deliverPendingCommercialMail(accepting)).claimed, 0);
    assert.deepEqual((await attempts(historical.notification.id)).map(a => [a.state, a.code]), [['REJECTED', 'GRAPH_HTTP_307']]);

    // The two UNKNOWN messages and the legacy redirect need review. Definite refusals do not.
    await assertUncertainOutcomes(db, { operations: 0, engagement: 0, commercial: 3 });

    // The database holds the same line: no re-arm of an uncertain attempt, no repeat without a re-arm, no second re-arm.
    await assert.rejects(db.commercialMailRearm.create({ data: { id: randomUUID(), firmId, notificationId: wakra.notification.id, afterSequence: 1, requestedByUserId: admin, createdAt: new Date() } }), /refused/);
    await assert.rejects(db.commercialMailDeliveryAttempt.create({ data: { id: randomUUID(), firmId, notificationId: khor.notification.id, sequence: 2,
      state: 'BLOCKED', code: 'X', startedAt: new Date(), leaseExpiresAt: new Date(Date.now() + 1000), completedAt: new Date() } }), /re-arm/);
    await assert.rejects(db.commercialMailRearm.create({ data: { id: randomUUID(), firmId, notificationId: lusail.notification.id, afterSequence: 1, requestedByUserId: admin, createdAt: new Date() } }));
    await assert.rejects(db.commercialMailRearm.deleteMany({ where: { id: lusailRearm.id } }), /retained/);

    // Two workers racing the same queued email send it once.
    const dukhan = await queue('Dukhan Energy WLL', 'finance@dukhan.example');
    const racing = await Promise.all([run('accept'), run('accept')]);
    assert.equal(racing.reduce((n, r) => n + r.accepted, 0), 1);
    const document = await db.commercialDocument.findUniqueOrThrow({ where: { id: dukhan.documentId } });
    const digest = createHash('sha256').update(JSON.stringify([[{ email: 'finance@dukhan.example' }], dukhan.notification.subject, dukhan.notification.body]))
      .update(document.bytes).digest('hex');
    assert.deepEqual(racing.flatMap(result => result.sent), [digest]);
    assert.equal((await run('accept')).claimed, 0);
    const dukhanAttempts = await attempts(dukhan.notification.id);
    assert.equal(dukhanAttempts.length, 1);
    assert.equal(dukhanAttempts[0]!.leaseExpiresAt.getTime() - dukhanAttempts[0]!.startedAt.getTime(), COMMERCIAL_MAIL_LEASE_MS);
    for (const action of ['reject', 'unknown'] as const) {
      const refused = await queue('Worker ' + action, action + '@worker.example');
      assert.equal((await run(action)).sent.length, 1);
      assert.equal((await attempts(refused.notification.id))[0]!.state, action === 'reject' ? 'REJECTED' : 'UNKNOWN');
      assert.equal((await run('accept')).claimed, 0);
      assert.equal(await review(firmId, admin, refused.notification.id), action === 'reject');
      const retried = await run('accept');
      assert.equal(retried.accepted, action === 'reject' ? 1 : 0);
      assert.equal((await run('accept')).claimed, 0);
      assert.equal(await db.commercialMailRearm.count({ where: { notificationId: refused.notification.id } }), action === 'reject' ? 1 : 0);
    }
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
