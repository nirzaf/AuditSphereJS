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

test('a reviewed proposal is dispatched once with a frozen recipient and the exact rendered quotation', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_dispatch').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-dispatch-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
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
      class DispatchModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(DispatchModule);
      return DispatchModule;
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

    // A prospect: only an internally reviewed proposal with a current rendered quotation is sent.
    const gulf = await pricedProposal('Gulf Trading WLL', { contactName: 'Noor Haddad', contactEmail: ' Noor@Gulf.example ' });
    await failure(await send(gulf.proposalId), 400, 'protected-state.denied');
    await server.reviewProposal(actor(colleague), gulf.proposalId);
    let proposal = await ok(await get(`proposals/${gulf.proposalId}`));
    assert.deepEqual([proposal.dispatchPreview.resolutionStatus, proposal.dispatchPreview.artifactStatus, proposal.dispatchPreview.canQueue], ['RESOLVED', 'NOT_GENERATED', false]);
    await failure(await send(gulf.proposalId), 400, 'gate.blocked');
    const documentId = await render(gulf.proposalId, gulf.quotationId);
    const document = await db.commercialDocument.findUniqueOrThrow({ where: { id: documentId } });
    proposal = await ok(await get(`proposals/${gulf.proposalId}`));
    assert.deepEqual([proposal.dispatchPreview.canQueue, proposal.dispatchPreview.offerSha256, proposal.dispatchPreview.message],
      [true, document.sha256Hex, 'Preview only. The server rechecks recipient, quotation and artifact before dispatch.']);
    await failure(await post(`proposals/${gulf.proposalId}/sent`, undefined, false), 403, 'csrf.invalid');
    await failure(await send(randomUUID()), 403, 'scope.denied');
    assert.equal((await send('not-a-guid')).status, 404);

    assert.equal(await ok(await send(gulf.proposalId), 204), null);
    const sent = await db.opportunityProposal.findUniqueOrThrow({ where: { id: gulf.proposalId } });
    assert.deepEqual([sent.status, sent.sentOfferSha256], ['SENT', document.sha256Hex]);
    assert.ok(sent.sentAt instanceof Date);
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: gulf.opportunityId } })).stage, 'NEGOTIATION');
    const notification = await db.commercialNotification.findFirstOrThrow({ where: { proposalId: gulf.proposalId } });
    assert.deepEqual({ ...notification, id: undefined, createdAt: undefined }, {
      id: undefined, firmId, kind: 'PROPOSAL', proposalId: gulf.proposalId, practiceClientId: null, quotationVersionId: gulf.quotationId, documentId,
      offerSha256: document.sha256Hex, recipientContactId: null, recipientRoutingId: null, recipientAuthorityBasis: 'PROSPECT_PRIMARY_CONTACT',
      recipient: 'Noor@Gulf.example', subject: 'Proposal revision 1 — Gulf Trading WLL (FinancialStatementAudit)',
      body: 'Dear Noor Haddad,\n\nPlease find our proposal revision 1 for FinancialStatementAudit covering 2026-01-01 to 2026-12-31, fee 9,095.62 QAR.\n\n' +
        `Offer identity: ${document.sha256Hex}\n\nGulf Trading WLL`,
      deliveryState: 'QUEUED', createdAt: undefined, deliveredAt: null,
    });
    const activity = await db.leadActivity.findFirstOrThrow({ where: { leadId: gulf.leadId, action: 'PROPOSAL_MARKED_SENT' } });
    assert.deepEqual([activity.fromState, activity.toState, activity.proposalId, activity.actorUserId], ['INTERNAL_REVIEW', 'SENT', gulf.proposalId, fixtureUser]);

    // Sending again is accepted while the dispatch still resolves to its exact artifact, and records nothing new.
    assert.equal(await ok(await send(gulf.proposalId), 204), null);
    assert.equal(await db.commercialNotification.count(), 1);
    proposal = await ok(await get(`proposals/${gulf.proposalId}`));
    assert.deepEqual([proposal.status, proposal.sentAt, proposal.sentOfferSha256, proposal.dispatchState, proposal.dispatchedAt, proposal.dispatchRecipient, proposal.versions[0].sentAt],
      ['SENT', sent.sentAt!.toISOString(), document.sha256Hex, 'QUEUED', null, 'Noor@Gulf.example', sent.sentAt!.toISOString()]);
    assert.equal(proposal.dispatchPreview.canQueue, false);
    assert.ok(proposal.dispatchPreview.message.endsWith('A prior dispatch exists; reconcile it or create a new proposal revision.'));

    // The dispatch and the offer it carried are fixed evidence.
    await assert.rejects(db.commercialNotification.update({ where: { id: notification.id }, data: { recipient: 'other@gulf.example' } }));
    await assert.rejects(db.commercialNotification.delete({ where: { id: notification.id } }));
    await db.commercialNotification.update({ where: { id: notification.id }, data: { deliveryState: 'DISPATCHED' } });
    await assert.rejects(db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { sentOfferSha256: 'b'.repeat(64) } }));
    await assert.rejects(db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { sentAt: null, sentOfferSha256: null } }));
    await assert.rejects(db.commercialNotification.create({ data: { ...notification, id: randomUUID(), proposalId: gulf.proposalId } }), 'one dispatch per proposal');

    // A recorded dispatch that no longer matches its artifact is reported, never repaired.
    await db.$executeRawUnsafe('ALTER TABLE "CommercialDocument" DISABLE TRIGGER USER');
    const tampered = Buffer.from(document.bytes); tampered[tampered.length - 30] ^= 0xff;
    await db.$executeRawUnsafe(`ALTER TABLE "CommercialDocument" DROP CONSTRAINT "CommercialDocument_digest_check"`);
    await db.commercialDocument.update({ where: { id: documentId }, data: { bytes: tampered } });
    await failure(await send(gulf.proposalId), 400, 'generation.stale');
    await db.commercialDocument.update({ where: { id: documentId }, data: { bytes: document.bytes } });
    await db.$executeRawUnsafe(`ALTER TABLE "CommercialDocument" ADD CONSTRAINT "CommercialDocument_digest_check" CHECK ("sha256Hex" = encode(sha256("bytes"), 'hex'))`);
    await db.$executeRawUnsafe('ALTER TABLE "CommercialDocument" ENABLE TRIGGER USER');
    assert.equal(await ok(await send(gulf.proposalId), 204), null);

    // A prospect without a usable primary contact cannot be sent.
    const silent = await pricedProposal('Silent Trading WLL', { contactName: null, contactEmail: ' ' });
    await server.reviewProposal(actor(colleague), silent.proposalId);
    await render(silent.proposalId, silent.quotationId);
    await failure(await send(silent.proposalId), 400, 'gate.blocked');
    const invalid = await pricedProposal('Invalid Trading WLL', { contactName: 'Ivy', contactEmail: 'ivy at invalid' });
    await server.reviewProposal(actor(colleague), invalid.proposalId);
    await render(invalid.proposalId, invalid.quotationId);
    await failure(await send(invalid.proposalId), 400, 'gate.blocked');
    assert.equal((await db.opportunityProposal.findUniqueOrThrow({ where: { id: invalid.proposalId } })).status, 'INTERNAL_REVIEW');

    // A linked client is sent to its designated COMMERCIAL contact, once the session user may prepare for that client.
    const doha = await pricedProposal('Doha Retail WLL', { contactName: 'Lead Contact', contactEmail: 'lead@doha.example' });
    await server.reviewProposal(actor(colleague), doha.proposalId);
    await db.opportunityProposal.update({ where: { id: doha.proposalId }, data: { practiceClientId: doha.clientId } });
    const quotationDocument = await render(doha.proposalId, doha.quotationId);
    await failure(await send(doha.proposalId), 403, 'scope.denied');
    const engagement = (await db.engagement.create({ data: { firmId, clientId: doha.clientId, name: 'Audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: doha.clientId, engagementId: engagement, role: 'APPROVER' } });
    await failure(await send(doha.proposalId), 400, 'gate.blocked');
    const mona = (await db.clientContact.create({ data: { firmId, clientId: doha.clientId, name: 'Mona Saleh', email: 'mona@doha.example', contactRole: 'Finance Director', createdBy: fixtureUser } })).id;
    const routing = (await db.clientContactRouting.create({ data: { firmId, clientId: doha.clientId, clientContactId: mona, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: fixtureUser } })).id;
    assert.equal((await ok(await get(`proposals/${doha.proposalId}`))).dispatchPreview.canQueue, true);
    assert.equal(await ok(await send(doha.proposalId), 204), null);
    const routed = await db.commercialNotification.findFirstOrThrow({ where: { proposalId: doha.proposalId } });
    assert.deepEqual([routed.practiceClientId, routed.recipientContactId, routed.recipientRoutingId, routed.recipientAuthorityBasis, routed.recipient, routed.documentId],
      [doha.clientId, mona, routing, 'CLIENT_COMMERCIAL_ROUTING', 'mona@doha.example', quotationDocument]);
    assert.ok(routed.body.startsWith('Dear Mona Saleh,\n\n'));
    assert.equal(routed.offerSha256, createHash('sha256').update((await db.commercialDocument.findUniqueOrThrow({ where: { id: quotationDocument } })).bytes).digest('hex'));
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
