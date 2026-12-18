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
    } = server;
    disconnect = () => db.$disconnect();

    @Module({
      controllers: [
        StaffSessionController,
        StaffSignInController,
        WorkspaceUiController,
        ResourcePlanningUiController,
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
    await db.clientAcceptanceDecision.create({
      data: {
        id: randomUUID(), firmId, clientId: ac2ClientId, opportunityId: ac50OppId, path: 'CONTINUANCE',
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
    // [AC-07]: Prior-year client rollover with changed ownership/profile fact
    // increments inputGeneration -> prior acceptance decision is stale; renewal
    // requires fresh annual engagement & current acceptance/continuance.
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
    // Simulate ownership/independence change advancing client inputGeneration
    await db.client.update({ where: { id: ac2ClientId }, data: { inputGeneration: { increment: 1 } } });
    const readinessAfterChange = await call(p1Session, 'GET', `/api/ui/engagements/${ac2Eng.id}/onboarding-readiness`);
    assert.equal(readinessAfterChange.status, 200);
    assert.notEqual(readinessAfterChange.json.partnerRisk.status, 'CURRENT');
    const renewals = await call(p1Session, 'GET', '/api/ui/portfolio/renewals');
    assert.equal(renewals.status, 200);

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
  } finally {
    if (app) await app.close();
    if (disconnect) await disconnect();
    await container.stop();
  }
});
