import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { acceptPresentedProposalFixture } from '../../../tests/factories/proposal-client.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

function png(width: number, height: number, shade = 0x7f): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'ascii');
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4), shade);
  for (let r = 0; r < height; r++) raw[r * (1 + width * 4)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('[AC-01] [AC-02] [AC-03] [AC-06] [AC-07] [AC-11] [AC-50] commercial dual-key, offer revision invalidation, letter terms, unactivated portal, continuance rollover, Qatar calendar and revoked recipient routing', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_ac_commercial_planning')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;

  try {
    const uri = container.getConnectionUri();
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      SERVICE_NAME: 'integration',
      DATABASE_URL: uri,
      MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true',
      DEV_AUTH_TOKEN: 'ac-commercial-planning-token',
      AUTH_PROVIDER: 'development',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const server = await import('@auditsphere/server');
    const {
      db,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      WorkspaceUiController,
      ResourcePlanningUiController,
      StatutoryMilestonesUiController,
      isCurrentUnconditionalAcceptance,
      opportunityBasisSha256,
      createProposal,
      presentProposal,
      createAcceptanceCase,
      recordAcceptanceAnswer,
      completeAcceptanceReview,
      clearAcceptanceCase,
      dualKeyStatus,
      applyLifecycleCommand,
      issuePortalInvitation,
      assertPortalUploadAllowed,
      detectDuplicateClients,
      proposeClientMerge,
      decideClientMerge,
      getClientMergeLineage,
    } = server;
    disconnect = () => db.$disconnect();

    @Module({
      controllers: [
        StaffSessionController,
        StaffSignInController,
        WorkspaceUiController,
        ResourcePlanningUiController,
        StatutoryMilestonesUiController,
      ],
      providers: [StaffSessionGuard],
    })
    class AcCommercialPlanningModule {}

    app = await NestFactory.create<NestFastifyApplication>(AcCommercialPlanningModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    process.env.WEB_ORIGIN = origin;

    const firmId = randomUUID();
    const partnerId = randomUUID();
    const partner2Id = randomUUID();
    const preparerId = randomUUID();
    const billingId = randomUUID();
    const now = new Date();
    const past = new Date(now.getTime() - 120_000);

    await db.firm.create({ data: { id: firmId, name: 'Doha Audit Partners LLP' } });
    await db.user.createMany({
      data: [
        { id: partnerId, email: 'partner1@doha.test', displayName: 'Pat Partner', role: 'APPROVER', active: true },
        { id: partner2Id, email: 'partner2@doha.test', displayName: 'Casey Partner', role: 'APPROVER', active: true },
        { id: preparerId, email: 'sam.prep@doha.test', displayName: 'Sam Preparer', role: 'PREPARER', active: true },
        { id: billingId, email: 'bill@doha.test', displayName: 'Bina Billing', role: 'BILLING', active: true },
      ],
    });
    await db.roleGrant.createMany({
      data: [
        { userId: partnerId, firmId, capability: 'PRACTICE_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partnerId, firmId, capability: 'COMMERCIAL_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partnerId, firmId, capability: 'LIFECYCLE_COMMAND', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partnerId, firmId, capability: 'ENGAGEMENT_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partner2Id, firmId, capability: 'PRACTICE_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partner2Id, firmId, capability: 'COMMERCIAL_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partner2Id, firmId, capability: 'RISK_PARTNER_CLEAR', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partner2Id, firmId, capability: 'LIFECYCLE_COMMAND', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partner2Id, firmId, capability: 'ENGAGEMENT_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: preparerId, firmId, capability: 'ENGAGEMENT_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: billingId, firmId, capability: 'PRACTICE_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: billingId, firmId, capability: 'PRACTICE_POST', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: billingId, firmId, capability: 'LIFECYCLE_COMMAND', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
      ],
    });

    const p1Session = await createStaffSession(partnerId, now);
    const p2Session = await createStaffSession(partner2Id, now);
    const call = async (
      session: { sessionToken: string },
      method: 'GET' | 'POST' | 'DELETE',
      path: string,
      body?: unknown,
    ) => {
      const xsrf = staffXsrfToken(session.sessionToken);
      const headers: Record<string, string> = {
        cookie: `${STAFF_SESSION_COOKIE}=${session.sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
        origin,
        'x-xsrf-token': xsrf,
      };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${origin}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      return { status: response.status, json: text ? JSON.parse(text) : null };
    };

    // =========================================================================
    // [AC-01] Dual-key acceptance: no key, one key, conditional/stale risk,
    // both current valid keys -> letter eligible; payment stays separate gate.
    // =========================================================================
    const ac1ClientId = randomUUID();
    const ac1EngId = randomUUID();
    await db.client.create({ data: { id: ac1ClientId, firmId, name: 'AC01 Trading WLL', status: 'ACTIVE' } });
    await db.engagement.create({
      data: { id: ac1EngId, firmId, clientId: ac1ClientId, name: 'AC01 FY2026 Audit', serviceRoute: 'FinancialStatementAudit' },
    });
    await db.membership.createMany({
      data: [
        { userId: partnerId, firmId, clientId: ac1ClientId, engagementId: ac1EngId, role: 'APPROVER' },
        { userId: partner2Id, firmId, clientId: ac1ClientId, engagementId: ac1EngId, role: 'APPROVER' },
        { userId: billingId, firmId, clientId: ac1ClientId, engagementId: ac1EngId, role: 'BILLING' },
      ],
    });
    const advance = async (command: string, actorId = partnerId) => {
      const e = await db.engagement.findUniqueOrThrow({ where: { id: ac1EngId }, select: { version: true } });
      return applyLifecycleCommand(ac1EngId, actorId, { command, expectedVersion: e.version, idempotencyKey: randomUUID() });
    };
    const ac1Prop = (await createProposal(partnerId, ac1EngId, {
      idempotencyKey: randomUUID(),
      service: 'FinancialStatementAudit',
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      totalAmount: '80000.00',
    })) as { id: string };
    await advance('OPEN_PROPOSAL');
    await presentProposal(partnerId, ac1EngId, ac1Prop.id, { idempotencyKey: randomUUID(), expectedVersion: 1 });
    await advance('DISPATCH_PROPOSAL');

    // No keys -> refused
    let dk = await dualKeyStatus(ac1EngId);
    assert.deepEqual([dk.key1Status, dk.key2Status, dk.letterIssued], ['PENDING', 'PENDING', false]);
    await assert.rejects(advance('ISSUE_ENGAGEMENT_LETTER', partner2Id), /Key 1 is missing/);

    // Key 1 only -> still refused
    await acceptPresentedProposalFixture(partnerId, ac1EngId, ac1Prop.id);
    dk = await dualKeyStatus(ac1EngId);
    assert.deepEqual([dk.key1Status, dk.key2Status], ['RECORDED', 'PENDING']);
    await assert.rejects(advance('ISSUE_ENGAGEMENT_LETTER', partnerId), /Key 2 is missing/);

    // Conditional/unreviewed acceptance case cannot satisfy Key 2
    await createAcceptanceCase(partnerId, ac1EngId, { idempotencyKey: randomUUID(), track: 'NEW_CLIENT' });
    await recordAcceptanceAnswer(partnerId, ac1EngId, { idempotencyKey: randomUUID(), questionId: 'ubo', answer: 'Verified', evidenceRef: 'ubo-register.pdf' });
    await recordAcceptanceAnswer(partnerId, ac1EngId, { idempotencyKey: randomUUID(), questionId: 'aml', answer: 'Clear', evidenceRef: 'aml-check.pdf' });
    await recordAcceptanceAnswer(partnerId, ac1EngId, { idempotencyKey: randomUUID(), questionId: 'integrity', answer: 'Clear' });
    await recordAcceptanceAnswer(partnerId, ac1EngId, { idempotencyKey: randomUUID(), questionId: 'independence', answer: 'Confirmed', evidenceRef: 'independence.pdf' });
    await assert.rejects(
      clearAcceptanceCase(partner2Id, ac1EngId, { idempotencyKey: randomUUID(), reason: 'Premature before review' }),
      /review/i,
    );
    await completeAcceptanceReview(partnerId, ac1EngId);
    await clearAcceptanceCase(partner2Id, ac1EngId, { idempotencyKey: randomUUID(), reason: 'Independent partner clearance' });

    // Both valid keys -> letter succeeds, yet ACTIVATE_PORTAL remains blocked by separate payment gate
    dk = await dualKeyStatus(ac1EngId);
    assert.deepEqual([dk.key1Status, dk.key2Status], ['RECORDED', 'RECORDED']);
    await advance('ISSUE_ENGAGEMENT_LETTER', partner2Id);
    await assert.rejects(advance('ACTIVATE_PORTAL', billingId), /ADVANCE_INVOICE_MISSING|advance/i);

    // =========================================================================
    // [AC-02], [AC-03], [AC-50]: Offer v1 accepted -> revised v2 invalidates
    // v1 acceptance for letter/activation; letter terms altered without new
    // agreement block execution; revoked COMMERCIAL routing blocks dispatch.
    // =========================================================================
    const rateCardId = randomUUID();
    await db.rateCardVersion.create({
      data: {
        id: rateCardId, firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR',
        ratePerHour: '750', status: 'APPROVED', createdByUserId: partner2Id, createdAt: past,
        approvedByUserId: partnerId, approvedAt: past,
      },
    });
    await db.clientDataPlace.create({ data: { firmId, version: 1, outsideQatar: false, place: 'Doha, Qatar', provider: 'Own server room', approvedBy: partnerId, approvedAt: new Date() } });
    await db.firmCommercialProfile.create({
      data: {
        id: randomUUID(), firmId, version: 1n, legalName: 'Doha Audit Partners LLP', address: 'West Bay, Doha',
        contactEmail: 'office@doha.test', contactPhone: '+974 4000 0000', accentColorHex: '#0F4C81',
        closingText: 'Regards.', firmHistoryAndRegistrations: 'Founded 2005.', industryCredentials: 'Audit',
        auditMethodology: 'ISA', createdByUserId: partnerId, createdAt: past,
      },
    });
    // Register signature & seal specimens for letter generation
    const uploadSpecimen = async (path: string, bytes: Buffer) => {
      const xsrf = staffXsrfToken(p1Session.sessionToken);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'specimen.png');
      const res = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: {
          cookie: `${STAFF_SESSION_COOKIE}=${p1Session.sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
          origin,
          'x-xsrf-token': xsrf,
        },
        body: form,
      });
      assert.equal(res.status, 200, await res.clone().text());
    };
    await uploadSpecimen('/api/ui/signatures', png(200, 64));
    await uploadSpecimen('/api/ui/firm-seal', png(120, 120));

    const ac2LeadId = randomUUID();
    const ac2ClientId = randomUUID();
    const ac2OppId = randomUUID();
    await db.lead.create({
      data: {
        id: ac2LeadId, firmId, source: 'EMAIL', legalName: 'Al Khor Logistics WLL',
        contactName: 'Noor Haddad', contactEmail: 'noor@alkhor.test', status: 'QUALIFIED', createdBy: partnerId,
      },
    });
    await db.client.create({
      data: { id: ac2ClientId, firmId, name: 'Al Khor Logistics WLL', legalName: 'Al Khor Logistics WLL', commercialStatus: 'PROSPECT' },
    });
    await db.opportunity.create({
      data: {
        id: ac2OppId, firmId, leadId: ac2LeadId, acceptanceClientId: ac2ClientId, discoveryIdentitySha256: 'a'.repeat(64),
        serviceRoute: 'FinancialStatementAudit', entityScope: 'Statutory audit of Al Khor Logistics WLL.',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        entityScopeConfirmedByUserId: partnerId, entityScopeConfirmedAt: past, ownerUserId: partnerId, stage: 'DISCOVERY',
      },
    });
    const ac2ClientRow = await db.client.findUniqueOrThrow({ where: { id: ac2ClientId } });
    await db.clientAcceptanceDecision.create({
      data: {
        id: randomUUID(), firmId, clientId: ac2ClientId, opportunityId: ac2OppId, path: 'NEW_CLIENT',
        generation: ac2ClientRow.inputGeneration, serviceRoute: 'FinancialStatementAudit', decision: 'Accepted',
        decidedByUserId: partner2Id, decidedAt: past,
        opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: ac2OppId } }), ac2ClientRow),
      } as never,
    });

    // Draft, price, review, render, dispatch, and accept Proposal v1
    const propV1Res = await call(p1Session, 'POST', `/api/ui/opportunities/${ac2OppId}/proposals`, {
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: 'Statutory audit of Al Khor Logistics WLL.', exclusions: 'Tax filings',
      deliverables: 'Audit Report v1', dependencies: '', fee: '15000', currency: 'QAR',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Feb 2027',
    });
    assert.equal(propV1Res.status, 200, JSON.stringify(propV1Res.json));
    const propV1Id = propV1Res.json.id as string;
    const quotV1Res = await call(p1Session, 'POST', `/api/ui/proposals/${propV1Id}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1.0', risk: '0', discount: '0', nonStandardTerms: false,
      note: null, lines: [{ role: 'Audit Manager', activity: 'General', hours: '20', rateCardId }],
    });
    assert.equal(quotV1Res.status, 200);
    const quotV1Id = quotV1Res.json.id as string;
    assert.equal((await call(p1Session, 'POST', `/api/ui/quotations/${quotV1Id}/submit`)).status, 204);
    assert.equal((await call(p2Session, 'POST', `/api/ui/proposals/${propV1Id}/review`)).status, 204);
    const qDocV1 = await call(p1Session, 'POST', `/api/ui/proposals/${propV1Id}/documents/quotation`, {
      quotationId: quotV1Id, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null,
    });
    assert.equal(qDocV1.status, 200);
    assert.equal((await call(p1Session, 'POST', `/api/ui/proposals/${propV1Id}/sent`)).status, 204);
    const v1Notif = await db.commercialNotification.findFirstOrThrow({ where: { proposalId: propV1Id } });
    assert.equal(
      (await call(p1Session, 'POST', `/api/ui/proposals/${propV1Id}/response`, {
        decision: 'ACCEPTED', channel: 'EMAIL', offerSha256: v1Notif.offerSha256,
        respondentName: 'Noor Haddad', respondentEmail: 'noor@alkhor.test', evidenceReference: 'Signed v1 email',
      })).status,
      204,
    );

    // Convert prospect to client so engagement letter can be generated on v1
    const ac2ContactId = (await db.clientContact.create({
      data: { firmId, clientId: ac2ClientId, name: 'Noor Haddad', email: 'noor@alkhor.test', contactRole: 'CFO', clientPrimary: true, createdBy: partnerId },
    })).id;
    const convPreview = await call(p1Session, 'POST', `/api/ui/proposals/${propV1Id}/client-conversion/preview`, {
      requestId: randomUUID(),
      fields: { legalName: 'Al Khor Logistics WLL', commercialName: null, registrationNumber: null, jurisdiction: null, restrictedProfile: null },
    });
    assert.equal(convPreview.status, 200, JSON.stringify(convPreview.json));
    const convExec = await call(p1Session, 'POST', `/api/ui/proposals/${propV1Id}/client-conversion`, {
      requestId: convPreview.json.value.requestId,
      fields: convPreview.json.value.fields,
      reviewBasis: convPreview.json.value.reviewBasis,
      requestHash: convPreview.json.value.requestHash,
      reviewed: true,
    });
    assert.equal(convExec.status, 200, JSON.stringify(convExec.json));

    // [AC-03] Generate engagement letter for v1
    const ac2Eng = await db.engagement.create({
      data: {
        firmId, clientId: ac2ClientId, name: 'Al Khor FY2026 Audit',
        serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
      },
    });
    await db.membership.create({ data: { userId: partnerId, firmId, clientId: ac2ClientId, engagementId: ac2Eng.id, role: 'APPROVER' } });
    const letterV1 = await call(p1Session, 'POST', `/api/ui/proposals/${propV1Id}/documents/letter`, {
      quotationId: quotV1Id, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null,
    });
    assert.equal(letterV1.status, 200);

    // [AC-02]: Before acceptance/conversion, revise dispatched v1 -> v2 on a second opportunity to prove v1
    // evidence remains intact while v1's offer hash cannot authorize v2 acceptance or letter generation!
    const ac2RevLeadId = randomUUID();
    const ac2RevClientId = randomUUID();
    const ac2RevOppId = randomUUID();
    await db.lead.create({
      data: {
        id: ac2RevLeadId, firmId, source: 'EMAIL', legalName: 'Al Wakrah Trading WLL',
        contactName: 'Layla Nasser', contactEmail: 'layla@alwakrah.test', status: 'QUALIFIED', createdBy: partnerId,
      },
    });
    await db.client.create({
      data: { id: ac2RevClientId, firmId, name: 'Al Wakrah Trading WLL', legalName: 'Al Wakrah Trading WLL', commercialStatus: 'PROSPECT' },
    });
    await db.opportunity.create({
      data: {
        id: ac2RevOppId, firmId, leadId: ac2RevLeadId, acceptanceClientId: ac2RevClientId, discoveryIdentitySha256: 'b'.repeat(64),
        serviceRoute: 'FinancialStatementAudit', entityScope: 'Statutory audit of Al Wakrah Trading WLL.',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        entityScopeConfirmedByUserId: partnerId, entityScopeConfirmedAt: past, ownerUserId: partnerId, stage: 'DISCOVERY',
      },
    });
    const ac2RevClientRow = await db.client.findUniqueOrThrow({ where: { id: ac2RevClientId } });
    await db.clientAcceptanceDecision.create({
      data: {
        id: randomUUID(), firmId, clientId: ac2RevClientId, opportunityId: ac2RevOppId, path: 'NEW_CLIENT',
        generation: ac2RevClientRow.inputGeneration, serviceRoute: 'FinancialStatementAudit', decision: 'Accepted',
        decidedByUserId: partner2Id, decidedAt: past,
        opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: ac2RevOppId } }), ac2RevClientRow),
      } as never,
    });
    const revV1 = await call(p1Session, 'POST', `/api/ui/opportunities/${ac2RevOppId}/proposals`, {
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: 'Statutory audit of Al Wakrah Trading WLL.', exclusions: 'Tax filings',
      deliverables: 'Audit Report v1', dependencies: '', fee: '15000', currency: 'QAR',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Feb 2027',
    });
    assert.equal(revV1.status, 200, JSON.stringify(revV1.json));
    const revV1Id = revV1.json.id as string;
    const revQ1 = await call(p1Session, 'POST', `/api/ui/proposals/${revV1Id}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1.0', risk: '0', discount: '0', nonStandardTerms: false,
      note: null, lines: [{ role: 'Audit Manager', activity: 'General', hours: '20', rateCardId }],
    });
    assert.equal(revQ1.status, 200);
    assert.equal((await call(p1Session, 'POST', `/api/ui/quotations/${revQ1.json.id}/submit`)).status, 204);
    assert.equal((await call(p2Session, 'POST', `/api/ui/proposals/${revV1Id}/review`)).status, 204);
    assert.equal(
      (await call(p1Session, 'POST', `/api/ui/proposals/${revV1Id}/documents/quotation`, {
        quotationId: revQ1.json.id, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null,
      })).status,
      200,
    );
    assert.equal((await call(p1Session, 'POST', `/api/ui/proposals/${revV1Id}/sent`)).status, 204);
    const revV1Notif = await db.commercialNotification.findFirstOrThrow({ where: { proposalId: revV1Id } });

    // Revise to v2 (fee changed 15,000 -> 24,000)
    const propV2Res = await call(p1Session, 'POST', `/api/ui/opportunities/${ac2RevOppId}/proposals`, {
      expectedRevision: '1', serviceProfile: 'IFRS audit', scope: 'Statutory audit of Al Wakrah Trading WLL.',
      exclusions: 'Tax filings', deliverables: 'Audit Report v2 — expanded inventory procedures', dependencies: '', fee: '24000', currency: 'QAR',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Mar 2027',
    });
    assert.equal(propV2Res.status, 200, JSON.stringify(propV2Res.json));
    const propV2Id = propV2Res.json.id as string;
    const quotV2Res = await call(p1Session, 'POST', `/api/ui/proposals/${propV2Id}/quotation`, {
      proposalRevision: '2', revision: '0', complexity: '1.0', risk: '0', discount: '0', nonStandardTerms: false,
      note: null, lines: [{ role: 'Audit Manager', activity: 'General', hours: '32', rateCardId }],
    });
    assert.equal(quotV2Res.status, 200, JSON.stringify(quotV2Res.json));
    const quotV2Id = quotV2Res.json.id as string;
    assert.equal((await call(p1Session, 'POST', `/api/ui/quotations/${quotV2Id}/submit`)).status, 204);
    assert.equal((await call(p2Session, 'POST', `/api/ui/proposals/${propV2Id}/review`)).status, 204);
    assert.equal(
      (await call(p1Session, 'POST', `/api/ui/proposals/${propV2Id}/documents/quotation`, {
        quotationId: quotV2Id, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null,
      })).status,
      200,
    );
    assert.equal((await call(p1Session, 'POST', `/api/ui/proposals/${propV2Id}/sent`)).status, 204);

    // v1 evidence remains intact and SUPERSEDED; v1's offer hash cannot accept v2; v2 letter blocked without v2 acceptance!
    const v1Superseded = await db.opportunityProposal.findUniqueOrThrow({ where: { id: revV1Id } });
    assert.equal(v1Superseded.status, 'SUPERSEDED');
    assert.equal(v1Superseded.sentOfferSha256, revV1Notif.offerSha256);
    const staleOfferAccept = await call(p1Session, 'POST', `/api/ui/proposals/${propV2Id}/response`, {
      decision: 'ACCEPTED', channel: 'EMAIL', offerSha256: revV1Notif.offerSha256,
      respondentName: 'Layla Nasser', respondentEmail: 'layla@alwakrah.test', evidenceReference: 'Old v1 hash',
    });
    assert.equal(staleOfferAccept.status, 400);
    const v2LetterBlocked = await call(p1Session, 'POST', `/api/ui/proposals/${propV2Id}/documents/letter`, {
      quotationId: quotV2Id, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null,
    });
    assert.equal(v2LetterBlocked.status, 400);
    assert.equal(v2LetterBlocked.json.code, 'gate.blocked');

    // [AC-03]: Already-accepted v1 on converted client refuses silent in-place proposal overwrite (gate.blocked),
    // and onboarding readiness confirms letterV1 is NOT executed/current without renewed client agreement.
    const inPlaceOverwrite = await call(p1Session, 'POST', `/api/ui/opportunities/${ac2OppId}/proposals`, {
      expectedRevision: '1', serviceProfile: 'IFRS audit', scope: 'Statutory audit of Al Khor Logistics WLL.',
      exclusions: 'Tax filings', deliverables: 'Altered terms without renewal', dependencies: '', fee: '99000', currency: 'QAR',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Mar 2027',
    });
    assert.equal(inPlaceOverwrite.status, 400);
    assert.equal(inPlaceOverwrite.json.code, 'gate.blocked');
    const readiness = await call(p1Session, 'GET', `/api/ui/engagements/${ac2Eng.id}/onboarding-readiness`);
    assert.equal(readiness.status, 200);
    assert.notEqual(readiness.json.engagementLetter.status, 'EXECUTED');

    // [AC-50]: Assign then revoke COMMERCIAL contact routing on converted client -> linked-client proposal dispatch MUST be blocked
    const ac50OppId = randomUUID();
    await db.opportunity.create({
      data: {
        id: ac50OppId, firmId, leadId: ac2LeadId, acceptanceClientId: ac2ClientId, discoveryIdentitySha256: 'c'.repeat(64),
        serviceRoute: 'FinancialStatementAudit', entityScope: 'FY2027 Renewal Audit of Al Khor Logistics WLL.',
        periodStart: new Date('2027-01-01'), periodEnd: new Date('2027-12-31'),
        entityScopeConfirmedByUserId: partnerId, entityScopeConfirmedAt: past, ownerUserId: partnerId, stage: 'DISCOVERY',
      },
    });
    const ac2CurrentClient = await db.client.findUniqueOrThrow({ where: { id: ac2ClientId } });
    const ac50DecisionId = randomUUID();
    await db.clientAcceptanceDecision.create({
      data: {
        id: ac50DecisionId, firmId, clientId: ac2ClientId, opportunityId: ac50OppId, path: 'CONTINUANCE',
        generation: ac2CurrentClient.inputGeneration, serviceRoute: 'FinancialStatementAudit', decision: 'Accepted',
        decidedByUserId: partner2Id, decidedAt: past,
        opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: ac50OppId } }), ac2CurrentClient),
      } as never,
    });
    const ac50Prop = await call(p1Session, 'POST', `/api/ui/opportunities/${ac50OppId}/proposals`, {
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: 'FY2027 Renewal Audit of Al Khor Logistics WLL.',
      exclusions: 'Tax filings', deliverables: 'Audit Report 2027', dependencies: '', fee: '18000', currency: 'QAR',
      periodStart: '2027-01-01', periodEnd: '2027-12-31', timeline: 'Feb 2028',
    });
    assert.equal(ac50Prop.status, 200, JSON.stringify(ac50Prop.json));
    const ac50PropId = ac50Prop.json.id as string;
    const ac50Quot = await call(p1Session, 'POST', `/api/ui/proposals/${ac50PropId}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1.0', risk: '0', discount: '0', nonStandardTerms: false,
      note: null, lines: [{ role: 'Audit Manager', activity: 'General', hours: '24', rateCardId }],
    });
    assert.equal(ac50Quot.status, 200);
    assert.equal((await call(p1Session, 'POST', `/api/ui/quotations/${ac50Quot.json.id}/submit`)).status, 204);
    assert.equal((await call(p2Session, 'POST', `/api/ui/proposals/${ac50PropId}/review`)).status, 204);
    await db.opportunityProposal.update({ where: { id: ac50PropId }, data: { practiceClientId: ac2ClientId } });
    assert.equal(
      (await call(p1Session, 'POST', `/api/ui/proposals/${ac50PropId}/documents/quotation`, {
        quotationId: ac50Quot.json.id, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null,
      })).status,
      200,
    );
    const routingRes = await call(p1Session, 'POST', `/api/ui/clients/${ac2ClientId}/routings`, {
      clientContactId: ac2ContactId, purpose: 'COMMERCIAL', isPrimaryForPurpose: true,
    });
    assert.equal(routingRes.status, 200);
    const routingId = routingRes.json.id as string;
    const revokeRouting = await call(p1Session, 'DELETE', `/api/ui/clients/${ac2ClientId}/routings/${routingId}`, {
      reason: 'Contact resigned before proposal dispatch',
    });
    assert.equal(revokeRouting.status, 200);
    const blockedDispatch = await call(p1Session, 'POST', `/api/ui/proposals/${ac50PropId}/sent`);
    assert.equal(blockedDispatch.status, 400);
    assert.equal(blockedDispatch.json.code, 'gate.blocked');

    // Designate a fresh active COMMERCIAL recipient -> linked-client proposal dispatches cleanly
    const newContactId = (await db.clientContact.create({
      data: { firmId, clientId: ac2ClientId, name: 'Tariq Mansoor', email: 'tariq@alkhor.test', contactRole: 'Managing Director', createdBy: partnerId },
    })).id;
    assert.equal(
      (await call(p1Session, 'POST', `/api/ui/clients/${ac2ClientId}/routings`, {
        clientContactId: newContactId, purpose: 'COMMERCIAL', isPrimaryForPurpose: true,
      })).status,
      200,
    );
    assert.equal((await call(p1Session, 'POST', `/api/ui/proposals/${ac50PropId}/sent`)).status, 204);

    // =========================================================================
    // [AC-06]: Unactivated client cannot receive portal invitation or upload;
    // after activation, retrying invitation reuses existing membership and
    // supersedes the prior unconsumed token without duplicate access.
    // =========================================================================
    const ac6ClientId = randomUUID();
    const ac6EngId = randomUUID();
    await db.client.create({ data: { id: ac6ClientId, firmId, name: 'AC06 Portal Client WLL', status: 'ACTIVE' } });
    await db.engagement.create({
      data: { id: ac6EngId, firmId, clientId: ac6ClientId, name: 'AC06 Operational Engagement', serviceRoute: 'FinancialStatementAudit' },
    });
    const portalUserId = randomUUID();
    await db.portalUser.create({ data: { id: portalUserId, email: 'unactivated@alkhor.test', active: true } });
    const portalMembership = await db.portalMembership.create({
      data: { portalUserId, firmId, clientId: ac6ClientId, engagementId: ac6EngId },
    });
    await assert.rejects(issuePortalInvitation(portalMembership.id), /invalid or expired/i);
    await assert.rejects(assertPortalUploadAllowed(portalUserId, ac6EngId), /not available/i);
    await db.portalMembership.update({ where: { id: portalMembership.id }, data: { advanceClearedAt: now } });
    const inv1 = await issuePortalInvitation(portalMembership.id);
    const inv2 = await issuePortalInvitation(portalMembership.id);
    assert.ok(inv1.token.length > 20 && inv2.token.length > 20 && inv1.token !== inv2.token);
    const activeTokens = await db.portalCredentialToken.count({
      where: { portalMembershipId: portalMembership.id, purpose: 'INVITATION', consumedAt: null },
    });
    assert.equal(activeTokens, 1, 'retrying invitation leaves exactly one active token and zero duplicate access');
    // Still cannot upload until first-password rotation completes
    await assert.rejects(assertPortalUploadAllowed(portalUserId, ac6EngId), /not available/i);

    // =========================================================================
    // [AC-07]: Prior-year client rollover with a changed ownership/independence
    // fact made through the real relationship command. The ownership change
    // advances inputGeneration -> the current Partner risk is stale; a fresh
    // consent/continuance and current-period plan are required, while prior-year
    // sign-offs remain historical evidence.
    // =========================================================================
    const priorEng = await db.engagement.create({
      data: {
        firmId, clientId: ac2ClientId, name: 'Al Khor FY2025 Audit',
        serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
        periodStart: new Date('2025-01-01'), periodEnd: new Date('2025-12-31'),
        state: 'ARCHIVED_READ_ONLY',
      },
    });
    await db.membership.create({ data: { userId: partnerId, firmId, clientId: ac2ClientId, engagementId: priorEng.id, role: 'APPROVER' } });
    const [ac2BeforeChange, ac1BeforeChange] = await Promise.all([
      db.client.findUniqueOrThrow({ where: { id: ac2ClientId }, select: { inputGeneration: true } }),
      db.client.findUniqueOrThrow({ where: { id: ac1ClientId }, select: { inputGeneration: true } }),
    ]);
    const generationBeforeChange = ac2BeforeChange.inputGeneration;
    // A sign-off recorded for the prior-year engagement remains that engagement's evidence only.
    const priorYearDecisionId = randomUUID();
    await db.clientAcceptanceDecision.create({
      data: {
        id: priorYearDecisionId, firmId, clientId: ac2ClientId, engagementId: priorEng.id, path: 'CONTINUANCE',
        generation: generationBeforeChange, serviceRoute: 'FinancialStatementAudit', decision: 'Accepted',
        decidedByUserId: partner2Id, decidedAt: new Date('2025-12-15T00:00:00Z'),
      } as never,
    });
    // The current-year accepted decision is what the ownership change must invalidate.
    const currentYearDecisionId = randomUUID();
    await db.clientAcceptanceDecision.create({
      data: {
        id: currentYearDecisionId, firmId, clientId: ac2ClientId, engagementId: ac2Eng.id, path: 'CONTINUANCE',
        generation: generationBeforeChange, serviceRoute: 'FinancialStatementAudit', decision: 'Accepted',
        decidedByUserId: partner2Id, decidedAt: new Date(now.getTime() - 1000),
      } as never,
    });
    const readinessBeforeChange = await call(p1Session, 'GET', `/api/ui/engagements/${ac2Eng.id}/onboarding-readiness`);
    assert.equal(readinessBeforeChange.status, 200, JSON.stringify(readinessBeforeChange.json));
    assert.equal(readinessBeforeChange.json.partnerRisk.status, 'CURRENT');
    assert.equal(await isCurrentUnconditionalAcceptance(db, firmId, ac50OppId), true);

    // The ownership fact changes through the real locked commercial command, not a DB bump.
    const ownership = await call(p1Session, 'POST', `/api/ui/clients/${ac2ClientId}/relationships`, {
      relatedClientId: ac1ClientId, relationshipKind: 'PARENT', ownershipPercentage: 60,
    });
    assert.equal(ownership.status, 200, JSON.stringify(ownership.json));
    assert.match(ownership.json.id, /^[0-9a-f-]{36}$/);
    const [ac2AfterChange, ac1AfterChange] = await Promise.all([
      db.client.findUniqueOrThrow({ where: { id: ac2ClientId }, select: { inputGeneration: true } }),
      db.client.findUniqueOrThrow({ where: { id: ac1ClientId }, select: { inputGeneration: true } }),
    ]);
    assert.deepEqual([ac2AfterChange.inputGeneration, ac1AfterChange.inputGeneration],
      [generationBeforeChange + 1n, ac1BeforeChange.inputGeneration + 1n],
      'the ownership change advances both clients\' input generation in the same command');

    const readinessAfterChange = await call(p1Session, 'GET', `/api/ui/engagements/${ac2Eng.id}/onboarding-readiness`);
    assert.equal(readinessAfterChange.status, 200);
    assert.equal(readinessAfterChange.json.partnerRisk.status, 'STALE');
    assert.ok(readinessAfterChange.json.blockers.some((b: { code: string }) => b.code === 'PARTNER_ACCEPTANCE_STALE'));
    assert.equal(await isCurrentUnconditionalAcceptance(db, firmId, ac50OppId), false,
      'the prior acceptance decision cannot count at the new generation');
    // The retained sign-offs are unchanged history, and the prior year's never becomes current.
    const priorYearDecision = await db.clientAcceptanceDecision.findUniqueOrThrow({ where: { id: priorYearDecisionId } });
    assert.deepEqual([priorYearDecision.engagementId, priorYearDecision.decision, priorYearDecision.generation],
      [priorEng.id, 'Accepted', generationBeforeChange]);
    const currentYearDecision = await db.clientAcceptanceDecision.findUniqueOrThrow({ where: { id: currentYearDecisionId } });
    assert.deepEqual([currentYearDecision.engagementId, currentYearDecision.decision, currentYearDecision.generation],
      [ac2Eng.id, 'Accepted', generationBeforeChange]);
    const ac50Decision = await db.clientAcceptanceDecision.findUniqueOrThrow({ where: { id: ac50DecisionId } });
    assert.deepEqual([ac50Decision.decision, ac50Decision.generation, ac50Decision.opportunityId],
      ['Accepted', generationBeforeChange, ac50OppId]);

    // The renewals page proposes the next annual period from the latest recorded source.
    const renewals = await call(p1Session, 'GET', '/api/ui/portfolio/renewals');
    assert.equal(renewals.status, 200);
    const renewal = renewals.json.items.find((item: { clientId: string }) => item.clientId === ac2ClientId);
    assert.ok(renewal, 'the rolled-over client appears in the renewal portfolio');
    assert.equal(renewal.clientName, 'Al Khor Logistics WLL');
    assert.equal(renewal.serviceRoute, 'FinancialStatementAudit');
    assert.deepEqual([renewal.sourceEngagementId, renewal.sourcePeriodStart, renewal.sourcePeriodEnd],
      [ac2Eng.id, '2026-01-01', '2026-12-31']);
    assert.deepEqual([renewal.nextPeriodStart, renewal.nextPeriodEnd, renewal.status], ['2027-01-01', '2027-12-31', 'UPCOMING']);
    assert.equal(renewals.json.canReadPriorFees, true);

    // A fresh continuance is needed: its pending decision opens the next evaluation on the changed facts.
    await db.roleGrant.create({ data: { userId: partnerId, firmId, capability: 'RISK_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'AC-07 continuance review' } });
    const acceptanceBefore = await call(p1Session, 'GET', `/api/ui/clients/${ac2ClientId}/acceptance`);
    assert.equal(acceptanceBefore.status, 200);
    assert.equal(acceptanceBefore.json.generation, String(ac2AfterChange.inputGeneration));
    assert.equal(acceptanceBefore.json.currentDecision, null);
    assert.equal(acceptanceBefore.json.canStartContinuance, true);
    const continuance = await call(p1Session, 'POST', `/api/ui/clients/${ac2ClientId}/acceptance/continuance`, {
      generation: String(ac2AfterChange.inputGeneration),
    });
    assert.equal(continuance.status, 204);
    const afterContinuance = await db.client.findUniqueOrThrow({ where: { id: ac2ClientId }, select: { inputGeneration: true, evaluationRound: true } });
    assert.deepEqual(afterContinuance, { inputGeneration: ac2AfterChange.inputGeneration, evaluationRound: ac2AfterChange.inputGeneration + 1n });
    const pendingDecision = await db.clientAcceptanceDecision.findFirst({
      where: { clientId: ac2ClientId, evaluationRound: afterContinuance.evaluationRound },
    });
    assert.ok(pendingDecision);
    assert.deepEqual([pendingDecision.decision, pendingDecision.path, pendingDecision.serviceRoute, pendingDecision.opportunityId, pendingDecision.engagementId, pendingDecision.generation],
      ['Pending', 'CONTINUANCE', 'FinancialStatementAudit', null, null, ac2AfterChange.inputGeneration]);
    const readinessDuringContinuance = await call(p1Session, 'GET', `/api/ui/engagements/${ac2Eng.id}/onboarding-readiness`);
    assert.equal(readinessDuringContinuance.json.partnerRisk.status, 'STALE', 'only the decision on the changed facts restores the clearance');

    // Next-year preparation requires a current-period plan and fresh consent/continuance; it copies references only.
    const annualPreparation = await call(p1Session, 'GET', `/api/ui/clients/${ac2ClientId}/annual-engagement/${ac2Eng.id}`);
    assert.equal(annualPreparation.status, 200, JSON.stringify(annualPreparation.json));
    assert.deepEqual(annualPreparation.json.requiresFreshWork, [
      'Reviewed task template and current-period schedule', 'Current-period mapping review', 'Client commercial consent',
      'Partner continuance', 'Materiality', 'Fieldwork', 'Independent review', 'Opinion', 'Signature', 'Fee agreement and advance',
    ]);
    assert.deepEqual([annualPreparation.json.fields.periodStart, annualPreparation.json.fields.periodEnd], ['2027-01-01', '2027-12-31']);
    assert.equal(annualPreparation.json.fields.annualSourceEngagementId, ac2Eng.id);

    // =========================================================================
    // [AC-11]: Sunday–Thursday Qatar calendar, recorded leave/holiday,
    // over-allocation conflict visibility, and preserved planning receipts.
    // =========================================================================
    const planEngId = randomUUID();
    await db.engagement.create({
      data: {
        id: planEngId, firmId, clientId: ac1ClientId, name: 'FY2026 Calendar Audit',
        serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        state: 'FIELDWORK_EXECUTION',
      },
    });
    await db.membership.create({ data: { userId: preparerId, firmId, clientId: ac1ClientId, engagementId: planEngId, role: 'PREPARER' } });
    assert.equal(
      (await call(p1Session, 'POST', '/api/ui/practice/resources/profiles', {
        userId: preparerId, department: 'Audit', skills: 'IFRS', weeklyCapacityMinutes: 2400, targetUtilizationPercent: '80',
      })).status,
      200,
    );
    // 2026-12-13 (Sunday) and 2026-12-14 (Monday) = 2 Qatar working days leave (960 mins unavailable -> 1440 capacity left)
    assert.equal(
      (await call(p1Session, 'POST', '/api/ui/practice/resources/availability', {
        userId: preparerId, startDate: '2026-12-13', endDate: '2026-12-14', kind: 'leave', minutesPerDay: 480,
      })).status,
      200,
    );
    // Allocate 1500 minutes in that week -> over-allocated (1500 / 1440 = 104.2%)
    assert.equal(
      (await call(p1Session, 'POST', '/api/ui/practice/resources/allocations', {
        engagementId: planEngId, userId: preparerId, weekStart: '2026-12-15', plannedMinutes: 1500, phase: 'fieldwork', riskArea: 'Revenue',
      })).status,
      200,
    );
    const gridRes = await call(p1Session, 'GET', '/api/ui/practice/resources?start=2026-12-16&weeks=1');
    assert.equal(gridRes.status, 200);
    assert.equal(gridRes.json.grid.firstWeek, '2026-12-13'); // Snapped to Sunday (Sun–Thu week)
    const samRow = gridRes.json.grid.rows.find((r: { userId: string }) => r.userId === preparerId);
    assert.equal(samRow.weeks[0].capacityMinutes, 1440);
    assert.equal(samRow.weeks[0].unavailableMinutes, 960);
    assert.equal(samRow.weeks[0].plannedMinutes, 1500);
    assert.equal(samRow.weeks[0].overAllocated, true);
    assert.equal(samRow.weeks[0].plannedUtilizationPercent, '104.2');

    // Reviewed planning command creates an immutable receipt preserved after subsequent changes
    const planReqId = randomUUID();
    const planFields = { kind: 'ALLOCATION', userId: preparerId, engagementId: planEngId, weekStart: '2026-12-13', plannedMinutes: 300, phase: 'PLANNING' };
    const planPreview = await call(p1Session, 'POST', '/api/ui/practice/resources/preview', { requestId: planReqId, fields: planFields });
    assert.equal(planPreview.status, 200);
    const planCmd = await call(p1Session, 'POST', '/api/ui/practice/resources/commands', {
      requestId: planReqId,
      fields: planFields,
      requestHash: planPreview.json.value.requestHash,
      reviewBasis: planPreview.json.value.reviewBasis,
      reviewed: true,
    });
    assert.equal(planCmd.status, 200);
    const receiptCheck = await call(
      p1Session,
      'GET',
      `/api/ui/practice/resources/receipts/${planReqId}?requestHash=${planPreview.json.value.requestHash}`,
    );
    assert.equal(receiptCheck.status, 200);
    assert.equal(receiptCheck.json.found, true);

    // [AC-11] A recorded public holiday reduces the capacity of the agreed working day (Wed 2026-12-16).
    const holiday = await call(p1Session, 'POST', '/api/ui/practice/resources/availability', {
      userId: preparerId, startDate: '2026-12-16', endDate: '2026-12-16', kind: 'public_holiday', minutesPerDay: 480,
    });
    assert.equal(holiday.status, 200, JSON.stringify(holiday.json));
    const afterHoliday = await call(p1Session, 'GET', '/api/ui/practice/resources?start=2026-12-13&weeks=1');
    assert.equal(afterHoliday.status, 200);
    const holidayRow = afterHoliday.json.grid.rows.find((r: { userId: string }) => r.userId === preparerId);
    assert.equal(holidayRow.weeks[0].capacityMinutes, 960);
    assert.equal(holidayRow.weeks[0].unavailableMinutes, 1440);
    assert.equal(holidayRow.weeks[0].plannedMinutes, 1800);
    assert.equal(holidayRow.weeks[0].plannedUtilizationPercent, '187.5');
    assert.equal(holidayRow.weeks[0].overAllocated, true);
    assert.ok(holidayRow.availability.some((a: { kind: string; startDate: string; endDate: string; minutesPerDay: number }) =>
      a.kind === 'PUBLIC_HOLIDAY' && a.startDate === '2026-12-16' && a.endDate === '2026-12-16' && a.minutesPerDay === 480));

    // [AC-11] Conflicting allocations across two engagements are visible against the same weekly capacity.
    const conflictEngId = randomUUID();
    await db.engagement.create({
      data: {
        id: conflictEngId, firmId, clientId: ac1ClientId, name: 'FY2026 Inventory Audit',
        serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        state: 'FIELDWORK_EXECUTION',
      },
    });
    await db.membership.create({ data: { userId: preparerId, firmId, clientId: ac1ClientId, engagementId: conflictEngId, role: 'PREPARER' } });
    assert.equal(
      (await call(p1Session, 'POST', '/api/ui/practice/resources/allocations', {
        engagementId: conflictEngId, userId: preparerId, weekStart: '2026-12-16', plannedMinutes: 120, phase: 'fieldwork', riskArea: 'Inventory',
      })).status,
      200,
    );
    const conflictGrid = await call(p1Session, 'GET', '/api/ui/practice/resources?start=2026-12-13&weeks=1');
    assert.equal(conflictGrid.status, 200);
    const conflictRow = conflictGrid.json.grid.rows.find((r: { userId: string }) => r.userId === preparerId);
    const conflicting = conflictRow.allocations.filter((a: { weekStart: string }) => a.weekStart === '2026-12-13');
    assert.deepEqual(
      [...new Set(conflicting.map((a: { engagementId: string }) => a.engagementId))].sort(),
      [planEngId, conflictEngId].sort(),
      'both engagements remain visible in the conflicting week',
    );
    assert.ok(conflicting.every((a: { engagementLabel: string }) => a.engagementLabel.includes('AC01 Trading WLL')));
    assert.equal(conflictRow.weeks[0].plannedMinutes, 1920);
    assert.equal(conflictRow.weeks[0].plannedUtilizationPercent, '200');
    assert.equal(conflictRow.weeks[0].overAllocated, true);

    // [AC-11] A changed statutory deadline recalculates proposed dates for review and keeps earlier revisions and receipts.
    await db.roleGrant.create({ data: { userId: partnerId, firmId, capability: 'REVIEW_RESOLVE', grantedBy: partnerId, grantedAt: past, reason: 'AC-11 milestone planning' } });
    const milestonesPath = `/api/ui/engagements/${planEngId}/milestones`;
    // R23-D08: the calendar belongs to the engagement's team, also for a firm partner.
    const notYetAssigned = await call(p1Session, 'POST', `${milestonesPath}/calculate`, { statutoryFilingCutoff: '2027-03-31' });
    assert.deepEqual([notYetAssigned.status, notYetAssigned.json.code], [403, 'scope.denied']);
    await db.membership.create({ data: { userId: partnerId, firmId, clientId: ac1ClientId, engagementId: planEngId, role: 'APPROVER' } });
    const firstMilestonePreview = await call(p1Session, 'POST', `${milestonesPath}/calculate`, { statutoryFilingCutoff: '2027-03-31' });
    assert.equal(firstMilestonePreview.status, 200, JSON.stringify(firstMilestonePreview.json));
    assert.equal(firstMilestonePreview.json.value.hasAdjustments, false);
    assert.deepEqual(firstMilestonePreview.json.value.warnings, []);
    const firstMilestonePlan = await call(p1Session, 'POST', milestonesPath, { statutoryFilingCutoff: '2027-03-31' });
    assert.equal(firstMilestonePlan.status, 200, JSON.stringify(firstMilestonePlan.json));
    assert.equal(firstMilestonePlan.json.value.revision, 1);
    assert.equal(firstMilestonePlan.json.value.statutoryFilingCutoff, '2027-03-31');
    const firstPlanId = firstMilestonePlan.json.value.id as string;
    assert.ok(firstPlanId);

    const changedMilestonePreview = await call(p1Session, 'POST', `${milestonesPath}/calculate`, { statutoryFilingCutoff: '2027-04-30' });
    assert.equal(changedMilestonePreview.status, 200, JSON.stringify(changedMilestonePreview.json));
    assert.equal(changedMilestonePreview.json.value.statutoryFilingCutoff, '2027-04-30');
    assert.ok(changedMilestonePreview.json.value.notes.some((note: string) =>
      note.includes('statutory filing cutoff changes from 2027-03-31 to 2027-04-30 (plan revision 1)')));
    const changedMilestonePlan = await call(p1Session, 'POST', milestonesPath, { statutoryFilingCutoff: '2027-04-30' });
    assert.equal(changedMilestonePlan.status, 200, JSON.stringify(changedMilestonePlan.json));
    assert.equal(changedMilestonePlan.json.value.revision, 2);
    assert.notEqual(changedMilestonePlan.json.value.id, firstPlanId);
    const milestoneHistory = await db.engagementMilestonePlan.findMany({ where: { engagementId: planEngId }, orderBy: { revision: 'asc' } });
    assert.deepEqual(
      milestoneHistory.map((plan) => [Number(plan.revision), plan.statutoryFilingCutoff.toISOString().slice(0, 10)]),
      [[1, '2027-03-31'], [2, '2027-04-30']],
      'the earlier plan revision is retained unchanged',
    );
    assert.equal(milestoneHistory[0]!.id, firstPlanId);
    const currentMilestones = await call(p1Session, 'GET', milestonesPath);
    assert.equal(currentMilestones.status, 200);
    assert.equal(currentMilestones.json.revision, 2);
    // The earlier reviewed planning decision is still recoverable after the deadline changed.
    const receiptAfterDeadline = await call(
      p1Session,
      'GET',
      `/api/ui/practice/resources/receipts/${planReqId}?requestHash=${planPreview.json.value.requestHash}`,
    );
    assert.equal(receiptAfterDeadline.status, 200);
    assert.equal(receiptAfterDeadline.json.found, true);
    assert.deepEqual(receiptAfterDeadline.json.receipt, receiptCheck.json.receipt);

    // [AC-50] Duplicate client detection + authorized history-preserving merge with NO group-membership access shortcut.
    // Run last so incrementing inputGeneration on ac2ClientId does not invalidate the [AC-07] fixture assertions above.
    const dupSourceClientId = randomUUID();
    const dupSourceEngId = randomUUID();
    const dupSourceContactId = randomUUID();
    const groupLinkedClientId = randomUUID();
    const targetOnlyUserId = randomUUID();
    const limitedReviewerId = randomUUID();
    await db.user.createMany({
      data: [
        { id: targetOnlyUserId, email: 'target.only@doha.test', displayName: 'Target Only Partner', role: 'APPROVER', active: true },
        { id: limitedReviewerId, email: 'rev.merge@doha.test', displayName: 'Merge Reviewer', role: 'REVIEWER', active: true },
      ],
    });
    await db.client.createMany({
      data: [
        {
          id: dupSourceClientId, firmId, name: 'Al Khor Logistics WLL (Dup)',
          legalName: ac2CurrentClient.legalName ?? ac2CurrentClient.name,
          taxId: 'CR-AC50-9911', status: 'ACTIVE',
        },
        { id: groupLinkedClientId, firmId, name: 'Al Khor Holding Group WLL', status: 'ACTIVE' },
      ],
    });
    await db.client.update({ where: { id: ac2ClientId }, data: { taxId: 'CR-AC50-9911' } });
    await db.engagement.create({
      data: { id: dupSourceEngId, firmId, clientId: dupSourceClientId, name: 'FY2024 Prior Audit (Dup Source)', serviceRoute: 'FinancialStatementAudit' },
    });
    await db.clientContact.create({
      data: { id: dupSourceContactId, firmId, clientId: dupSourceClientId, name: 'Dup Source Contact', email: 'dup@alkhor.test', contactRole: 'CFO', createdBy: partnerId },
    });
    // Group relationship link between target and dupSource must NOT grant targetOnlyUser access to dupSource.
    await db.clientRelationship.create({
      data: {
        firmId, primaryClientId: ac2ClientId, relatedClientId: dupSourceClientId,
        relationshipKind: 'SUBSIDIARY', ownershipPercentage: '100', createdBy: partnerId,
      },
    });
    await db.membership.createMany({
      data: [
        { userId: partnerId, firmId, clientId: dupSourceClientId, engagementId: dupSourceEngId, role: 'APPROVER' },
        { userId: partner2Id, firmId, clientId: dupSourceClientId, engagementId: dupSourceEngId, role: 'APPROVER' },
        { userId: partner2Id, firmId, clientId: ac2ClientId, engagementId: ac2Eng.id, role: 'APPROVER' },
        { userId: limitedReviewerId, firmId, clientId: ac2ClientId, engagementId: ac2Eng.id, role: 'REVIEWER' },
        { userId: limitedReviewerId, firmId, clientId: dupSourceClientId, engagementId: dupSourceEngId, role: 'REVIEWER' },
        { userId: targetOnlyUserId, firmId, clientId: ac2ClientId, engagementId: ac2Eng.id, role: 'APPROVER' },
      ],
      skipDuplicates: true,
    });
    await db.roleGrant.createMany({
      data: [
        { userId: partnerId, firmId, clientId: dupSourceClientId, capability: 'COMMERCIAL_MANAGE', grantedBy: partner2Id, grantedAt: past, reason: 'ac50 dup merge' },
        { userId: partner2Id, firmId, clientId: dupSourceClientId, capability: 'COMMERCIAL_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'ac50 dup merge' },
        { userId: partnerId, firmId, clientId: ac2ClientId, capability: 'COMMERCIAL_MANAGE', grantedBy: partner2Id, grantedAt: past, reason: 'ac50 dup merge' },
        { userId: partner2Id, firmId, clientId: ac2ClientId, capability: 'COMMERCIAL_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'ac50 dup merge' },
        { userId: limitedReviewerId, firmId, clientId: ac2ClientId, capability: 'COMMERCIAL_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'ac50 rev' },
        { userId: limitedReviewerId, firmId, clientId: dupSourceClientId, capability: 'COMMERCIAL_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'ac50 rev' },
        { userId: targetOnlyUserId, firmId, clientId: ac2ClientId, capability: 'COMMERCIAL_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'ac50 target only' },
      ],
    });

    const p1Actor = { userId: partnerId, firmId, sessionId: randomUUID(), generation: 1, staff: true, role: 'APPROVER' } as never;
    const p2Actor = { userId: partner2Id, firmId, sessionId: randomUUID(), generation: 1, staff: true, role: 'APPROVER' } as never;
    const targetOnlyActor = { userId: targetOnlyUserId, firmId, sessionId: randomUUID(), generation: 1, staff: true, role: 'APPROVER' } as never;
    const reviewerActor = { userId: limitedReviewerId, firmId, sessionId: randomUUID(), generation: 1, staff: true, role: 'REVIEWER' } as never;

    const detected = await detectDuplicateClients(p1Actor, ac2ClientId);
    assert.ok(detected.duplicates.some((d) => d.id === dupSourceClientId && d.matchReasons.includes('TAX_ID')));

    // Target-only Partner with a ClientRelationship link to source MUST be denied (no group-membership shortcut).
    await assert.rejects(
      proposeClientMerge(targetOnlyActor, { sourceClientId: dupSourceClientId, targetClientId: ac2ClientId, reason: 'Attempt via group link' }),
      /Explicit scoped authority/i,
    );

    // Authorized Partner 1 proposes merge; self-approval and non-APPROVER approval are refused.
    const targetBeforeMerge = await db.client.findUniqueOrThrow({ where: { id: ac2ClientId } });
    const sourceBeforeMerge = await db.client.findUniqueOrThrow({ where: { id: dupSourceClientId } });
    const proposal = await proposeClientMerge(p1Actor, {
      sourceClientId: dupSourceClientId,
      targetClientId: ac2ClientId,
      reason: 'Duplicate registration CR-AC50-9911 confirmed against commercial registry',
    });
    assert.equal(proposal.revision, 1);
    assert.equal(proposal.status, 'PROPOSED');

    await assert.rejects(
      decideClientMerge(p1Actor, proposal.mergeGroupId, { decision: 'APPROVE', rationale: 'Self-approval attempt' }),
      /proposer cannot approve/i,
    );
    await assert.rejects(
      decideClientMerge(reviewerActor, proposal.mergeGroupId, { decision: 'APPROVE', rationale: 'Non-partner reviewer attempt' }),
      /Partner \(APPROVER\)/i,
    );
    await assert.rejects(
      decideClientMerge(targetOnlyActor, proposal.mergeGroupId, { decision: 'APPROVE', rationale: 'Target-only Partner attempt' }),
      /Explicit scoped authority/i,
    );

    // Independent Partner 2 approves -> source marked ARCHIVED, both inputGenerations incremented, full history preserved.
    const approved = await decideClientMerge(p2Actor, proposal.mergeGroupId, {
      decision: 'APPROVE',
      rationale: 'Verified duplicate entity; retaining full historical source record and engagements.',
    });
    assert.equal(approved.revision, 2);
    assert.equal(approved.status, 'APPROVED_MERGED');

    const sourceAfterMerge = await db.client.findUniqueOrThrow({ where: { id: dupSourceClientId } });
    const targetAfterMerge = await db.client.findUniqueOrThrow({ where: { id: ac2ClientId } });
    assert.equal(sourceAfterMerge.status, 'ARCHIVED');
    assert.equal(sourceAfterMerge.inputGeneration, sourceBeforeMerge.inputGeneration + 1n);
    assert.equal(targetAfterMerge.inputGeneration, targetBeforeMerge.inputGeneration + 1n);
    assert.ok(await db.engagement.findUnique({ where: { id: dupSourceEngId } }), 'source engagement history preserved');
    assert.ok(await db.clientContact.findUnique({ where: { id: dupSourceContactId } }), 'source contact history preserved');

    const lineage = await getClientMergeLineage(p1Actor, ac2ClientId);
    assert.equal(lineage.mergedSources.length, 1);
    assert.equal(lineage.mergedSources[0]?.sourceClientId, dupSourceClientId);
    assert.deepEqual((lineage.mergedSources[0]?.sourceSnapshotJson as { engagementIds: string[] }).engagementIds, [dupSourceEngId]);

    // Second merge proposal for the same already-merged source is refused.
    await assert.rejects(
      proposeClientMerge(p1Actor, { sourceClientId: dupSourceClientId, targetClientId: ac2ClientId, reason: 'Duplicate merge attempt' }),
      /ACTIVE|already been merged/i,
    );

    // SQL append-only trigger protects ClientDuplicateMerge.
    await assert.rejects(
      db.$executeRaw`UPDATE "ClientDuplicateMerge" SET reason = 'tampered' WHERE "mergeGroupId" = ${proposal.mergeGroupId}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "ClientDuplicateMerge" WHERE "mergeGroupId" = ${proposal.mergeGroupId}::uuid`,
      /append-only/,
    );
  } finally {
    if (app) await app.close();
    if (disconnect) await disconnect();
    await container.stop();
  }
});
