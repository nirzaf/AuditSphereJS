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

test('an accepted proposal is converted once, after review, to the prospect the Partner evaluated, with a receipt and a pending portal intent', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_conversion').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-conversion-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Conversion firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    for (const userId of [fixtureUser, colleague])
      await db.roleGrant.create({ data: { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    app = await NestFactory.create((() => {
      class ConversionModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(ConversionModule);
      return ConversionModule;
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


    const base = (proposalId: string) => `proposals/${proposalId}/client-conversion`;
    const fields = (overrides: Record<string, unknown> = {}) => ({
      legalName: ' gulf trading wll ', commercialName: ' Gulf ', registrationNumber: null, jurisdiction: ' ', restrictedProfile: null, ...overrides,
    });
    const normalized = { legalName: 'gulf trading wll', commercialName: 'Gulf', registrationNumber: null, jurisdiction: null, restrictedProfile: null };

    // An accepted proposal: reviewed, rendered, sent to the prospect's primary contact and accepted by that contact.
    const gulf = await pricedProposal('Gulf Trading WLL', { contactName: 'Noor Haddad', contactEmail: 'noor@gulf.example' });
    await server.reviewProposal(actor(colleague), gulf.proposalId);
    await render(gulf.proposalId, gulf.quotationId);
    await ok(await post(`proposals/${gulf.proposalId}/sent`), 204);
    let state = await ok(await get(base(gulf.proposalId)));
    assert.deepEqual([state.proposalStatus, state.canConvert, state.convertedClientId], ['SENT', false, null]);
    const requestId = randomUUID();
    await failure(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields() }), 400, 'gate.blocked');
    const offer = (await db.commercialNotification.findFirstOrThrow({ where: { proposalId: gulf.proposalId } })).offerSha256!;
    await ok(await post(`proposals/${gulf.proposalId}/response`, {
      decision: 'ACCEPTED', channel: 'EMAIL', offerSha256: offer, respondentName: 'Noor Haddad', respondentEmail: 'noor@gulf.example', evidenceReference: 'Signed email',
    }), 204);

    state = await ok(await get(base(gulf.proposalId)));
    assert.deepEqual({ ...state, reviewBasis: undefined }, {
      proposalId: gulf.proposalId, proposalRevision: '1', proposalStatus: 'ACCEPTED', canConvert: true, convertedClientId: null,
      suggestedLegalName: 'Gulf Trading WLL', reviewBasis: undefined,
    });
    assert.match(state.reviewBasis, /^[0-9a-f]{64}$/);
    await failure(await get(base(randomUUID())), 403, 'scope.denied');
    assert.equal((await get(base('not-a-guid'))).status, 404);

    // The acceptance must still be the immutable response to the exact dispatched offer: a diverging projection blocks conversion.
    await db.$executeRawUnsafe('ALTER TABLE "OpportunityProposal" DISABLE TRIGGER USER');
    await db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { respondentName: 'Someone Else' } });
    assert.equal((await ok(await get(base(gulf.proposalId)))).canConvert, false);
    await failure(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields() }), 400, 'gate.blocked');
    await db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { respondentName: 'Noor Haddad' } });
    await db.$executeRawUnsafe('ALTER TABLE "OpportunityProposal" ENABLE TRIGGER USER');
    assert.equal((await ok(await get(base(gulf.proposalId)))).canConvert, true);

    // Preview: bounded identity fields, then the canonical prospect the Partner evaluated.
    for (const invalid of [{ fields: fields() }, { requestId: '00000000-0000-0000-0000-000000000000', fields: fields() }, { requestId, fields: fields({ legalName: ' ' }) },
      { requestId, fields: fields({ legalName: 'x'.repeat(201) }) }, { requestId, fields: fields({ commercialName: 'a\u0007b' }) },
      { requestId, fields: fields({ jurisdiction: 'x'.repeat(101) }) }, { requestId, fields: fields({ restrictedProfile: 5 }) }, { requestId }, []])
      await failure(await post(`${base(gulf.proposalId)}/preview`, invalid), 400, 'request.invalid');
    await failure(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields() }, false), 403, 'csrf.invalid');
    const preview = (await ok(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields() }))).value;
    assert.deepEqual({ ...preview, requestHash: undefined, reviewBasis: undefined }, {
      proposalId: gulf.proposalId, requestId, requestHash: undefined, reviewBasis: undefined, fields: normalized, proposalRevision: '1',
      serviceRoute: 'FinancialStatementAudit', existingClientId: gulf.clientId, existingClientName: 'Gulf Trading WLL', existingClientStatus: 'PROSPECT',
      contactName: 'Noor Haddad', contactEmail: 'noor@gulf.example',
      portalEffect: 'Records primary contact and pending portal intent only. No invitation or portal access is granted.',
      professionalEffect: 'Links the already evaluated canonical prospect after commercial acceptance. No new client or engagement is created, and no work is activated.',
    });

    // A second client sharing the identity, or a conflicting identity, needs reviewed resolution.
    await db.client.create({ data: { id: randomUUID(), firmId, name: 'Other Holding', legalName: 'Other Holding', registrationNumber: 'CR-77', jurisdiction: 'QA', commercialStatus: 'PROSPECT' } });
    await failure(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields({ registrationNumber: 'cr-77', jurisdiction: 'qa' }) }), 400, 'crm.duplicate');
    const unknown = (await ok(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields({ legalName: 'Unknown Trading' }) }))).value;
    assert.equal(unknown.existingClientId, null);

    // Execution needs the exact reviewed request.
    const execute = (body: Record<string, unknown>) => post(base(gulf.proposalId), body);
    const confirm = (p: typeof preview, overrides: Record<string, unknown> = {}) =>
      ({ requestId: p.requestId, fields: p.fields, reviewBasis: p.reviewBasis, requestHash: p.requestHash, reviewed: true, ...overrides });
    await failure(await execute(confirm(preview, { reviewed: false })), 400, 'request.invalid');
    await failure(await execute(confirm(preview, { requestHash: 'f'.repeat(64) })), 400, 'request.invalid');
    await failure(await execute(confirm(preview, { reviewBasis: 'F'.repeat(64) })), 400, 'request.invalid');
    await failure(await execute(confirm(preview, { fields: fields({ commercialName: 'Changed' }) })), 400, 'request.invalid');
    await failure(await execute(confirm(preview, { reviewBasis: 'e'.repeat(64) })), 409, 'revision.stale');
    await failure(await execute(confirm(unknown)), 400, 'crm.duplicate');
    // The prospect has no active primary contact yet.
    await failure(await execute(confirm(preview)), 400, 'gate.blocked');
    assert.equal(await db.clientConversion.count(), 0);
    const primary = await db.clientContact.create({ data: { firmId, clientId: gulf.clientId, name: 'Noor Haddad', email: 'noor.haddad@gulf.example', contactRole: 'Finance Director', clientPrimary: true, createdBy: fixtureUser } });

    const current = (await ok(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields() }))).value;
    const changed = (await ok(await post(`${base(gulf.proposalId)}/preview`, { requestId, fields: fields({ commercialName: 'Gulf Group' }) }))).value;
    // The portal record needs an address; without that record the engagement could never open (migration 202612240002).
    await db.clientContact.update({ where: { id: primary.id }, data: { email: 'n@g' } });
    await failure(await execute(confirm(current)), 400, 'gate.blocked');
    assert.deepEqual([await db.clientConversion.count(), await db.clientPortalIntent.count()], [0, 0]);
    await db.clientContact.update({ where: { id: primary.id }, data: { email: primary.email } });
    const receipt = (await ok(await execute(confirm(current)))).value;
    const row = await db.clientConversion.findFirstOrThrow({ where: { proposalId: gulf.proposalId } });
    assert.deepEqual(receipt, {
      id: row.id, proposalId: gulf.proposalId, clientId: gulf.clientId, actorId: fixtureUser, requestId, requestHash: current.requestHash,
      reviewBasis: current.reviewBasis, preview: current, createdAt: row.createdAt.toISOString(),
    });
    assert.equal((await db.opportunityProposal.findUniqueOrThrow({ where: { id: gulf.proposalId } })).practiceClientId, gulf.clientId);
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: gulf.opportunityId } })).practiceClientId, gulf.clientId);
    const linked = await db.leadActivity.findFirstOrThrow({ where: { leadId: gulf.leadId, action: 'CLIENT_CONVERSION_LINKED' } });
    assert.deepEqual([linked.fromState, linked.toState, linked.clientId, linked.opportunityId, linked.proposalId, linked.proposalRevision, linked.serviceRoute, linked.actorUserId],
      ['ACCEPTED', 'PROSPECT', gulf.clientId, gulf.opportunityId, gulf.proposalId, 1n, 'FinancialStatementAudit', fixtureUser]);
    const intent = await db.clientPortalIntent.findFirstOrThrow({ where: { clientId: gulf.clientId } });
    assert.deepEqual([intent.clientContactId, intent.recipientEmail, intent.sourceProposalId, intent.state, intent.activatedEngagementId],
      [primary.id, 'noor.haddad@gulf.example', gulf.proposalId, 'AWAITING_ACCEPTANCE', null]);

    // A retry recovers the same receipt; a changed request under the same reference is refused.
    assert.deepEqual((await ok(await execute(confirm(current)))).value, receipt);
    await failure(await execute(confirm(changed)), 409, 'idempotency.conflict');
    assert.equal(await db.clientConversion.count(), 1);
    assert.equal(await db.leadActivity.count({ where: { action: 'CLIENT_CONVERSION_LINKED' } }), 1);

    // Receipt recovery.
    const receipts = (id: string, reference: string, hash: string) => get(`${base(id)}/receipts/${reference}?requestHash=${hash}`);
    assert.deepEqual(await ok(await receipts(gulf.proposalId, requestId, current.requestHash)), { found: true, receipt });
    assert.deepEqual(await ok(await receipts(gulf.proposalId, randomUUID(), current.requestHash)), { found: false, receipt: null });
    await failure(await receipts(gulf.proposalId, requestId, 'a'.repeat(64)), 409, 'idempotency.conflict');
    await failure(await receipts(gulf.proposalId, requestId, 'not-a-hash'), 403, 'scope.denied');
    await failure(await receipts(randomUUID(), requestId, current.requestHash), 403, 'scope.denied');

    // Converted: nothing left to convert, and the evidence is fixed.
    state = await ok(await get(base(gulf.proposalId)));
    assert.deepEqual([state.canConvert, state.convertedClientId], [false, gulf.clientId]);
    await failure(await post(`${base(gulf.proposalId)}/preview`, { requestId: randomUUID(), fields: fields() }), 400, 'gate.blocked');
    await assert.rejects(db.clientConversion.update({ where: { id: row.id }, data: { reviewBasis: 'b'.repeat(64) } }));
    await assert.rejects(db.clientConversion.delete({ where: { id: row.id } }));
    await assert.rejects(db.clientPortalIntent.delete({ where: { id: intent.id } }));
    await assert.rejects(db.clientPortalIntent.update({ where: { id: intent.id }, data: { recipientEmail: 'other@gulf.example' } }));

    // Without firm-wide commercial authority the workspace is unavailable.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: colleague } });
    await failure(await get(base(gulf.proposalId)), 403, 'scope.denied');
    await failure(await receipts(gulf.proposalId, requestId, current.requestHash), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
