import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

/** A minimal valid RGBA PNG; `corrupt` breaks the image data checksum; `shade` changes the pixels. */
function png(width: number, height: number, { corrupt = false, shade = 0x7f } = {}): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii');
    const sum = Buffer.alloc(4); sum.writeUInt32BE((crc(Buffer.concat([head.subarray(4), body])) ^ (corrupt && type === 'IDAT' ? 1 : 0)) >>> 0, 0);
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4), shade); for (let r = 0; r < height; r++) raw[r * (1 + width * 4)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('an accepted, converted proposal gets one reviewed fee agreement with its advance and balance, and links its client\'s engagement once', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_fee_agreements').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-fee-agreement-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Fee agreement firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    for (const userId of [fixtureUser, colleague])
      await db.roleGrant.create({ data: { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    app = await NestFactory.create((() => {
      class FeeAgreementModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(FeeAgreementModule);
      return FeeAgreementModule;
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



    const fees = (proposalId: string) => `proposals/${proposalId}/fee-agreement`;
    const create = (proposalId: string, body: unknown = { reviewed: true }, xsrf = true) => post(fees(proposalId), body, xsrf);
    const link = (agreementId: string, body: unknown, xsrf = true) => post(`fee-agreements/${agreementId}/engagement`, body, xsrf);

    // An accepted, sent proposal that has not been converted to the client yet.
    const gulf = await pricedProposal('Gulf Trading WLL', { contactName: 'Noor Haddad', contactEmail: 'noor@gulf.example' });
    await server.reviewProposal(actor(colleague), gulf.proposalId);
    await render(gulf.proposalId, gulf.quotationId);
    let workspace = await ok(await get(fees(gulf.proposalId)));
    assert.deepEqual([workspace.canCreate, workspace.clientId], [false, null]);
    await ok(await post(`proposals/${gulf.proposalId}/sent`), 204);
    const offer = (await db.commercialNotification.findFirstOrThrow({ where: { proposalId: gulf.proposalId } })).offerSha256!;
    await ok(await post(`proposals/${gulf.proposalId}/response`, {
      decision: 'ACCEPTED', channel: 'EMAIL', offerSha256: offer, respondentName: 'Noor Haddad', respondentEmail: 'noor@gulf.example', evidenceReference: 'Signed email',
    }), 204);
    workspace = await ok(await get(fees(gulf.proposalId)));
    assert.deepEqual(workspace, {
      proposalId: gulf.proposalId, agreementId: null, clientId: null, engagementId: null, fee: '9095.620000', currency: 'QAR', advancePercent: '50',
      canCreate: false, canFinance: false, releaseRecorded: false,
      creationBlockers: ['Record commercial acceptance and convert the proposal to a client before creating an agreement.'],
      milestones: [], engagements: [],
      advancePreparation: { state: 'NOT_APPLICABLE', message: 'Create the fee agreement to establish the 50% advance milestone.', reconciliationRequired: false },
      balanceDraftBlocker: null, balanceTrigger: null, clientName: null,
    });
    await failure(await create(gulf.proposalId), 400, 'gate.blocked');

    // Convert it to the prospect the Partner evaluated.
    await db.clientContact.create({ data: { firmId, clientId: gulf.clientId, name: 'Noor Haddad', email: 'noor@gulf.example', contactRole: 'Finance Director', clientPrimary: true, createdBy: fixtureUser } });
    const conversion = `proposals/${gulf.proposalId}/client-conversion`;
    const preview = (await ok(await post(`${conversion}/preview`, { requestId: randomUUID(), fields: { legalName: 'Gulf Trading WLL', commercialName: null, registrationNumber: null, jurisdiction: null, restrictedProfile: null } }))).value;
    await ok(await post(conversion, { requestId: preview.requestId, fields: preview.fields, reviewBasis: preview.reviewBasis, requestHash: preview.requestHash, reviewed: true }));

    const older = randomUUID(), newer = randomUUID(), otherClient = randomUUID(), foreign = randomUUID();
    await db.engagement.create({ data: { id: older, firmId, clientId: gulf.clientId, name: 'FY2025 audit', serviceRoute: 'FinancialStatementAudit', periodStart: new Date('2025-01-01'), periodEnd: new Date('2025-12-31'), createdAt: new Date('2026-01-01T00:00:00Z') } });
    await db.engagement.create({ data: { id: newer, firmId, clientId: gulf.clientId, name: 'FY2026 audit', createdAt: new Date('2026-02-01T00:00:00Z') } });
    await db.client.create({ data: { id: otherClient, firmId, name: 'Other Holding', commercialStatus: 'ACCEPTED' } });
    await db.engagement.create({ data: { id: foreign, firmId, clientId: otherClient, name: 'Other audit' } });

    workspace = await ok(await get(fees(gulf.proposalId)));
    assert.deepEqual({ ...workspace, engagements: undefined }, {
      proposalId: gulf.proposalId, agreementId: null, clientId: gulf.clientId, engagementId: null, fee: '9095.620000', currency: 'QAR', advancePercent: '50',
      canCreate: true, canFinance: false, releaseRecorded: false, creationBlockers: [], milestones: [], engagements: undefined,
      advancePreparation: { state: 'NOT_APPLICABLE', message: 'Create the fee agreement to establish the 50% advance milestone.', reconciliationRequired: false },
      balanceDraftBlocker: null, balanceTrigger: null, clientName: 'Gulf Trading WLL',
    });
    assert.deepEqual(workspace.engagements, [
      { id: newer, serviceRoute: 'FY2026 audit', periodStart: '', periodEnd: '' },
      { id: older, serviceRoute: 'FinancialStatementAudit', periodStart: '2025-01-01', periodEnd: '2025-12-31' },
    ]);
    await failure(await get(fees(randomUUID())), 403, 'scope.denied');
    assert.equal((await get(fees('not-a-guid'))).status, 404);

    // The acceptance must still be the immutable response to the exact dispatched offer.
    await db.$executeRawUnsafe('ALTER TABLE "OpportunityProposal" DISABLE TRIGGER USER');
    await db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { respondentName: 'Someone Else' } });
    workspace = await ok(await get(fees(gulf.proposalId)));
    assert.deepEqual([workspace.canCreate, workspace.creationBlockers],
      [false, ['A current immutable response record and rendered offer are required before creating the fee agreement.']]);
    await failure(await create(gulf.proposalId), 400, 'generation.stale');
    await db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { respondentName: 'Noor Haddad' } });
    await db.$executeRawUnsafe('ALTER TABLE "OpportunityProposal" ENABLE TRIGGER USER');
    assert.equal(await db.engagementFeeAgreement.count(), 0);

    // Creation needs the review and the request token.
    for (const invalid of [{ reviewed: false }, {}, { reviewed: 'true' }, []]) await failure(await create(gulf.proposalId, invalid), 400, 'request.invalid');
    await failure(await create(gulf.proposalId, { reviewed: true }, false), 403, 'csrf.invalid');
    await failure(await create(randomUUID()), 403, 'scope.denied');

    const created = await ok(await create(gulf.proposalId));
    const agreement = await db.engagementFeeAgreement.findFirstOrThrow({ where: { proposalId: gulf.proposalId }, include: { milestones: { orderBy: { kind: 'asc' } } } });
    assert.deepEqual(created, { id: agreement.id });
    assert.deepEqual([agreement.practiceClientId, agreement.quotationVersionId, agreement.currency, agreement.agreedFee.toFixed(6), agreement.advancePercent.toFixed(4), agreement.createdByUserId, agreement.engagementId],
      [gulf.clientId, gulf.quotationId, 'QAR', '9095.620000', '50.0000', fixtureUser, null]);
    assert.deepEqual(agreement.milestones.map(m => [m.kind, m.amount.toFixed(6), m.state, m.invoiceId, m.receiptId, m.paidAt]),
      [['ADVANCE', '4547.810000', 'PLANNED', null, null, null], ['BALANCE', '4547.810000', 'PLANNED', null, null, null]]);
    // A repeated request returns the same agreement.
    assert.deepEqual(await ok(await create(gulf.proposalId)), { id: agreement.id });
    assert.equal(await db.engagementFeeAgreement.count(), 1);
    assert.equal(await db.feeMilestone.count(), 2);

    workspace = await ok(await get(fees(gulf.proposalId)));
    const [advance, balance] = agreement.milestones;
    assert.deepEqual({ ...workspace, engagements: undefined }, {
      proposalId: gulf.proposalId, agreementId: agreement.id, clientId: gulf.clientId, engagementId: null, fee: '9095.620000', currency: 'QAR', advancePercent: '50.0000',
      canCreate: false, canFinance: false, releaseRecorded: false, creationBlockers: [], engagements: undefined,
      milestones: [
        { id: advance.id, kind: 'ADVANCE', amount: '4547.810000', tax: '0.000000', state: 'PLANNED', invoiceId: null, invoiceNumber: null, invoiceStatus: null, allocated: '0.000000', outstanding: '4547.810000', paidAt: null },
        { id: balance.id, kind: 'BALANCE', amount: '4547.810000', tax: '0.000000', state: 'PLANNED', invoiceId: null, invoiceNumber: null, invoiceStatus: null, allocated: '0.000000', outstanding: '4547.810000', paidAt: null },
      ],
      advancePreparation: { state: 'AWAITING_ENGAGEMENT_LETTER', message: 'Generate the Engagement Letter for this fee agreement\'s approved quotation before the advance invoice can be prepared.', reconciliationRequired: false },
      balanceDraftBlocker: 'LINK_ENGAGEMENT', balanceTrigger: null, clientName: 'Gulf Trading WLL',
    });
    assert.equal(workspace.engagements.length, 2);

    // Linking needs the review, a real engagement ID, and one of the agreement's own client's engagements.
    for (const invalid of [{ engagementId: older, reviewed: false }, { engagementId: 'nope', reviewed: true }, { engagementId: '00000000-0000-0000-0000-000000000000', reviewed: true }, { reviewed: true }])
      await failure(await link(agreement.id, invalid), 400, 'request.invalid');
    await failure(await link(agreement.id, { engagementId: older, reviewed: true }, false), 403, 'csrf.invalid');
    await failure(await link(agreement.id, { engagementId: foreign, reviewed: true }), 403, 'scope.denied');
    await failure(await link(agreement.id, { engagementId: randomUUID(), reviewed: true }), 403, 'scope.denied');
    await failure(await link(randomUUID(), { engagementId: older, reviewed: true }), 403, 'scope.denied');
    await ok(await link(agreement.id, { engagementId: older, reviewed: true }), 204);
    await ok(await link(agreement.id, { engagementId: older.toUpperCase(), reviewed: true }), 204);
    await failure(await link(agreement.id, { engagementId: newer, reviewed: true }), 400, 'protected-state.denied');
    workspace = await ok(await get(fees(gulf.proposalId)));
    assert.deepEqual([workspace.engagementId, workspace.engagements, workspace.balanceDraftBlocker], [older, [], 'ACCEPT_ENGAGEMENT_TERMS']);

    // The agreed terms, milestones and link are fixed.
    await assert.rejects(db.engagementFeeAgreement.update({ where: { id: agreement.id }, data: { agreedFee: '16000' } }));
    await assert.rejects(db.engagementFeeAgreement.update({ where: { id: agreement.id }, data: { engagementId: newer } }));
    await assert.rejects(db.engagementFeeAgreement.delete({ where: { id: agreement.id } }));
    await assert.rejects(db.feeMilestone.update({ where: { id: advance.id }, data: { amount: '7000' } }));
    await assert.rejects(db.feeMilestone.delete({ where: { id: balance.id } }));
    await assert.rejects(db.feeMilestone.update({ where: { id: advance.id }, data: { state: 'INVOICED' } }));

    // An Engagement Letter for the agreement's quotation moves the advance to the terms acceptance, which no record yet shows.
    // The database admits a letter only with its acceptance, signature and seal evidence.
    const signatureId = (await server.registerSignature(actor(fixtureUser), png(240, 80))).value;
    const sealId = (await server.registerFirmSeal(actor(fixtureUser), png(120, 120, { shade: 0x30 }))).value;
    const accepted = await db.opportunityProposal.findUniqueOrThrow({ where: { id: gulf.proposalId } });
    const clearance = await db.clientAcceptanceDecision.findFirstOrThrow({ where: { clientId: gulf.clientId } });
    const letter = Buffer.from('engagement letter');
    await db.commercialDocument.create({ data: {
      id: randomUUID(), firmId, proposalId: gulf.proposalId, quotationVersionId: gulf.quotationId, kind: 'ENGAGEMENT_LETTER', templateVersion: 'test', profileVersion: 1n,
      fileName: 'letter.pdf', contentType: 'application/pdf', bytes: letter, sha256Hex: createHash('sha256').update(letter).digest('hex'), createdByUserId: fixtureUser, createdAt: new Date(),
      acceptanceDecisionId: clearance.id, commercialAcceptedAt: accepted.responseAt, signatureSpecimenId: signatureId, firmSealSpecimenId: sealId,
    } });
    assert.equal((await ok(await get(fees(gulf.proposalId)))).advancePreparation.state, 'AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE');

    // Without firm-wide commercial authority nothing is available.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: colleague } });
    await failure(await get(fees(gulf.proposalId)), 403, 'scope.denied');
    await failure(await create(gulf.proposalId), 403, 'scope.denied');
    await failure(await link(agreement.id, { engagementId: older, reviewed: true }), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
