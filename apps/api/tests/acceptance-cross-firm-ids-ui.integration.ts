import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
/**
 * Revision 2.3 AC-43 (SEC-01, ARCH-04): a signed-in Partner of one firm swaps in another firm's client, engagement and
 * lead identifiers on detail, preview, list, count, search and relationship paths. Every request is refused or returns
 * only the caller's own firm, with nothing of the other firm in the response, and a technical administrator with an
 * engagement assignment still cannot act as a Partner.
 */
test('[AC-43] swapped firm, client and engagement identifiers are refused without leaking data', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_acceptance_ac43')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-ac43-token', AUTH_PROVIDER: 'development', NATIVE_PBC_PDF_STAGING_ENABLED: 'true' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, WorkspaceUiController, PortfolioUiController, ManualConfirmationsUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      applyLifecycleCommand, CommercialDocumentDownloadController, DeliverableBundlesDownloadController, NativePbcPdfTransferController,
      NativeManagementLetterArtifactController, NativeRepresentationStaffUiController, NativeRepresentationScanDownloadController,
      NATIVE_REPRESENTATION_TEST_POLICY, NATIVE_REPRESENTATION_SCAN_TEST_POLICY,
      createStaffSession, staffXsrfToken, STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE, opportunityBasisSha256 } = server;
    disconnect = () => db.$disconnect();

    // Firm Alpha is the caller's firm. Firm Bravo holds the same kinds of records under a marker that must never appear.
    const SECRET = 'Bravozulu';
    const alpha = randomUUID(), bravo = randomUUID(), admin = randomUUID(), bravoPartner = randomUUID();
    await db.firm.createMany({ data: [{ id: alpha, name: 'Alpha audit firm' }, { id: bravo, name: `${SECRET} audit firm` }] });
    await db.user.createMany({ data: [
      { id: fixtureUser, email: 'pia@alpha.test', displayName: 'Pia Partner', role: 'APPROVER' },
      { id: admin, email: 'tom@alpha.test', displayName: 'Tom Technical', role: 'ADMIN' },
      { id: bravoPartner, email: 'bea@bravo.test', displayName: `${SECRET} Partner`, role: 'APPROVER' },
    ] });
    const records = async (firmId: string, label: string, owner: string) => {
      const client = await db.client.create({ data: { firmId, name: `${label} Trading WLL` } as never });
      const engagement = await db.engagement.create({ data: {
        firmId, clientId: client.id, name: `${label} FY2026 audit`, serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
        periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'),
      } });
      const lead = await db.lead.create({ data: { firmId, source: 'EMAIL', legalName: `${label} Prospect WLL`, status: 'QUALIFIED', createdBy: owner } });
      await db.membership.create({ data: { firmId, clientId: client.id, engagementId: engagement.id, userId: owner, role: 'APPROVER' } });
      for (const capability of ['COMMERCIAL_MANAGE', 'ENGAGEMENT_READ', 'PRACTICE_READ', 'LIFECYCLE_COMMAND'])
        await db.roleGrant.create({ data: { userId: owner, capability, firmId, grantedBy: owner, reason: 'AC-43 firm-wide' } as never });
      return { client: client.id, engagement: engagement.id, version: engagement.version, lead: lead.id };
    };
    const a = await records(alpha, 'Alpha', fixtureUser);
    const b = await records(bravo, SECRET, bravoPartner);
    // The technical administrator is assigned to Alpha's engagement as if a Partner, with a lifecycle grant.
    await db.membership.create({ data: { firmId: alpha, clientId: a.client, engagementId: a.engagement, userId: admin, role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: admin, capability: 'LIFECYCLE_COMMAND', firmId: alpha, clientId: a.client, engagementId: a.engagement,
      grantedBy: fixtureUser, reason: 'AC-43 attempted elevation' } as never });

    const representationPolicyId = randomUUID(), representationScanPolicyId = randomUUID();
    class AcceptanceModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, PortfolioUiController, ManualConfirmationsUiController, CommercialDocumentDownloadController,
      DeliverableBundlesDownloadController, NativePbcPdfTransferController, NativeManagementLetterArtifactController,
      NativeRepresentationStaffUiController, NativeRepresentationScanDownloadController],
    providers: [StaffSessionGuard,
      { provide: NATIVE_REPRESENTATION_TEST_POLICY, useValue: { policyId: representationPolicyId } },
      { provide: NATIVE_REPRESENTATION_SCAN_TEST_POLICY, useValue: { policyId: representationScanPolicyId } }] })(AcceptanceModule);
    app = await NestFactory.create<NestFastifyApplication>(AcceptanceModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}',
      'api/deliverable-bundles/{*splat}', 'api/pbc/uploads/{*splat}', 'api/deliverables/{*splat}', 'api/representation-scans/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, ...xsrf, 'content-type': 'application/json' },
    });
    const clean = (text: string, path: string) => {
      assert.ok(!text.includes(SECRET), `${path} leaked the other firm`);
      for (const id of [bravo, b.client, b.engagement, b.lead, bravoPartner]) assert.ok(!text.includes(id) || path.includes(id), `${path} echoed ${id}`);
    };
    const refusedQuietly = async (path: string, response: Response) => {
      const text = await response.text();
      assert.ok([400, 403, 404].includes(response.status), `${path} answered ${response.status}: ${text}`);
      assert.ok(!text.includes(SECRET), `${path} leaked the other firm`);
      const body = JSON.parse(text);
      assert.ok(!('items' in body) && !('total' in body) && !('summary' in body), `${path} disclosed counts`);
    };
    const visible = async (path: string) => {
      const response = await get(path);
      const text = await response.text();
      assert.equal(response.status, 200, `${path}: ${text}`);
      clean(text, path);
      return JSON.parse(text);
    };
    const refusedDownload = async (path: string, label: string, markers: readonly string[], status: number) => {
      const response = await fetch(`${origin}${path}`, { headers: { cookie } });
      const buffer = Buffer.from(await response.arrayBuffer());
      const text = buffer.toString('utf8');
      assert.equal(response.status, status, `${label} answered ${response.status}: ${text}`);
      assert.equal(response.headers.get('content-disposition'), null, `${label} exposed a download disposition`);
      assert.equal(response.headers.get('x-content-sha256'), null, `${label} exposed a content digest`);
      assert.ok(!/^(?:application\/(?:zip|pdf|octet-stream)|application\/vnd\.)/i.test(response.headers.get('content-type') ?? ''),
        `${label} answered with a downloadable content type`);
      assert.ok(!text.includes(SECRET), `${label} leaked the other firm`);
      for (const marker of markers) assert.ok(!buffer.includes(Buffer.from(marker)), `${label} leaked other-firm bytes`);
    };

    // The caller's own records are readable, so a refusal below is about the swapped identifier, not a broken session.
    assert.ok(JSON.stringify(await visible(`clients/${a.client}`)).includes('Alpha Trading WLL'));
    assert.ok(JSON.stringify(await visible(`engagements/${a.engagement}`)).includes(a.engagement));

    // Detail and preview paths with the other firm's identifiers.
    for (const path of [
      `clients/${b.client}`, `clients/${b.client}/progress`, `clients/${b.client}/hierarchy`, `clients/${b.client}/hierarchy-pages`,
      `clients/${b.client}/routings`, `clients/${b.client}/engagement-creation`, `clients/${b.client}/profile-maintenance`,
      `clients/${b.client}/relationship-candidates`, `portfolio/client-progress/${b.client}/engagements`,
      `engagements/${b.engagement}`, `engagements/${b.engagement}/progress`, `engagements/${b.engagement}/lifecycle`,
      `engagements/${b.engagement}/activity`, `engagements/${b.engagement}/communications`, `engagements/${b.engagement}/onboarding-readiness`,
      `engagements/${b.engagement}/activation-review`, `leads/${b.lead}`,
    ]) await refusedQuietly(path, await get(path));
    // Previews and commands with the other firm's identifiers.
    await refusedQuietly('engagement-creation/preview', await post(`clients/${b.client}/engagement-creation/preview`, {}));
    await refusedQuietly('activation-review/preview', await post(`engagements/${b.engagement}/activation-review/preview`, {}));
    await refusedQuietly('leads/qualify', await post(`leads/${b.lead}/qualify`, { requestId: randomUUID() }));

    // A relationship between the caller's client and the other firm's client is refused and never stored.
    await refusedQuietly('relationships', await post(`clients/${a.client}/relationships`, { relatedClientId: b.client, relationshipKind: 'PARENT' }));
    assert.equal(await db.clientRelationship.count(), 0);

    // Lists, counts and searches only ever see the caller's firm.
    const leads = await visible('leads');
    assert.deepEqual([leads.total, leads.items.length, leads.summary.matching], [1, 1, 1]);
    const searched = await visible(`leads?search=${SECRET}`);
    assert.deepEqual([searched.total, searched.items.length, searched.summary.matching], [0, 0, 0]);
    const candidates = await visible(`clients/${a.client}/relationship-candidates?search=${SECRET}`);
    assert.equal(JSON.stringify(candidates).includes(b.client), false);
    for (const path of ['pipeline', 'portfolio/renewals', 'portfolio/client-progress', 'portfolio/progress']) {
      const response = await get(path);
      const text = await response.text();
      assert.ok([200, 403, 409].includes(response.status), `${path}: ${text}`);
      clean(text, path);
    }

    // Exports carry only the caller's firm, also when asked to search for the other firm.
    for (const search of ['', SECRET]) {
      const response = await post('portfolio/export', { search });
      const text = await response.text();
      assert.equal(response.status, 200, `portfolio/export: ${text}`);
      clean(text, 'portfolio/export');
      if (search === SECRET) assert.equal(response.headers.get('x-portfolio-clients'), '0');
      if (search === '') assert.match(text, /Alpha Trading WLL/);
    }
    // A bulk confirmation request against the other firm's engagement is refused and stores nothing.
    const batch = { areaCode: 'RECEIVABLES', currency: 'QAR', confirmationDate: '2026-12-31', reviewToken: 'a'.repeat(64), reviewed: true,
      cases: [{ sourceRecordId: 'C-001', respondent: 'Customer One', contactValidationSource: 'Signed customer master', bookedAmount: '1000.00' },
        { sourceRecordId: 'C-002', respondent: 'Customer Two', contactValidationSource: 'Signed customer master', bookedAmount: '2000.00' }] };
    await refusedQuietly('confirmations/batch', await post(`engagements/${b.engagement}/confirmations/batch`, batch));
    await refusedQuietly('confirmations', await get(`engagements/${b.engagement}/confirmations`));
    assert.equal(await db.nativeManualConfirmationCase.count(), 0);

    // Download paths: Bravo renders a real quotation through its own session; Alpha asking for that document's
    // download by identifier is refused and receives none of its bytes, while Bravo downloads it.
    const bravoReviewer = randomUUID();
    await db.user.create({ data: { id: bravoReviewer, email: 'ben@bravo.test', displayName: `${SECRET} Reviewer`, role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: bravoReviewer, capability: 'COMMERCIAL_MANAGE', firmId: bravo, grantedBy: bravoPartner, reason: 'AC-43 firm-wide' } as never });
    const bravoSession = await createStaffSession(bravoPartner);
    const bravoCall = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
      const token = staffXsrfToken(bravoSession.sessionToken);
      return fetch(`${origin}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: {
        cookie: `${STAFF_SESSION_COOKIE}=${bravoSession.sessionToken}; ${STAFF_XSRF_COOKIE}=${token}`, origin, 'x-xsrf-token': token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }) } });
    };
    const bravoOk = async (response: Response) => { const text = await response.text(); assert.ok(response.status < 300, text); return text ? JSON.parse(text) : null; };
    const rateCard = randomUUID();
    await db.rateCardVersion.create({ data: { id: rateCard, firmId: bravo, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR', ratePerHour: '700',
      status: 'APPROVED', createdByUserId: bravoReviewer, createdAt: new Date(), approvedByUserId: bravoPartner, approvedAt: new Date() } as never });
    await db.firmCommercialProfile.create({ data: { id: randomUUID(), firmId: bravo, version: 1n, legalName: `${SECRET} & Partners`, address: 'Lusail', contactEmail: 'office@bravo.test',
      contactPhone: '+974 4000 1111', accentColorHex: '#0F4C81', closingText: 'Regards.', firmHistoryAndRegistrations: 'Founded 2010.', industryCredentials: 'Audit',
      auditMethodology: 'ISA', createdByUserId: bravoPartner, createdAt: new Date() } });
    const offerLead = randomUUID(), offerClient = randomUUID(), offerOpportunity = randomUUID();
    await db.lead.create({ data: { id: offerLead, firmId: bravo, source: 'EMAIL', legalName: `${SECRET} Offer WLL`, contactName: 'Offer Contact', contactEmail: 'offer@bravo.test', status: 'QUALIFIED', createdBy: bravoPartner } });
    await db.client.create({ data: { id: offerClient, firmId: bravo, name: `${SECRET} Offer WLL`, legalName: `${SECRET} Offer WLL`, commercialStatus: 'PROSPECT' } as never });
    await db.opportunity.create({ data: { id: offerOpportunity, firmId: bravo, leadId: offerLead, acceptanceClientId: offerClient, discoveryIdentitySha256: 'a'.repeat(64),
      serviceRoute: 'FinancialStatementAudit', entityScope: 'Audit of the offer client.', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
      entityScopeConfirmedByUserId: bravoPartner, entityScopeConfirmedAt: new Date(), ownerUserId: bravoPartner, stage: 'DISCOVERY' } as never });
    const offerClientRow = await db.client.findUniqueOrThrow({ where: { id: offerClient } });
    await db.clientAcceptanceDecision.create({ data: { id: randomUUID(), firmId: bravo, clientId: offerClient, opportunityId: offerOpportunity, path: 'NEW_CLIENT',
      generation: offerClientRow.inputGeneration, serviceRoute: 'FinancialStatementAudit', decision: 'Accepted', decidedByUserId: bravoReviewer, decidedAt: new Date(),
      opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: offerOpportunity } }), offerClientRow) } as never });
    const { id: offerProposal } = await bravoOk(await bravoCall('POST', `/api/ui/opportunities/${offerOpportunity}/proposals`, {
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: 'Audit of the offer client.', exclusions: 'Tax filings', deliverables: 'Audit report', dependencies: '',
      fee: '15000', currency: 'QAR', periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'February' }));
    const { id: offerQuotation } = await bravoOk(await bravoCall('POST', `/api/ui/proposals/${offerProposal}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1.0', risk: '0', discount: '0', nonStandardTerms: false, note: null,
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '10', rateCardId: rateCard }] }));
    await bravoOk(await bravoCall('POST', `/api/ui/quotations/${offerQuotation}/submit`));
    const { id: bravoDocument } = await bravoOk(await bravoCall('POST', `/api/ui/proposals/${offerProposal}/documents/quotation`, {
      quotationId: offerQuotation, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null }));
    const bravoBytes = (await db.commercialDocument.findUniqueOrThrow({ where: { id: bravoDocument } })).bytes;
    const ownDownload = await bravoCall('GET', `/api/commercial/documents/${bravoDocument}/download`);
    assert.equal(ownDownload.status, 200);
    assert.ok(Buffer.from(await ownDownload.arrayBuffer()).equals(Buffer.from(bravoBytes)));
    const swapped = await fetch(`${origin}/api/commercial/documents/${bravoDocument}/download`, { headers: { cookie } });
    const swappedBytes = Buffer.from(await swapped.arrayBuffer());
    assert.ok([403, 404].includes(swapped.status), `cross-firm download answered ${swapped.status}`);
    assert.equal(swapped.headers.get('content-disposition'), null);
    assert.ok(!swappedBytes.includes(Buffer.from(bravoBytes).subarray(0, 64)) && !swappedBytes.toString('utf8').includes(SECRET), 'cross-firm download leaked the document');

    // Seed a real Firm B AuditDeliverableRelease bundle carrying SECRET bytes in its signed report:
    // Bravo downloads 200 with exact bytes/SHA-256 while Alpha receives 403 with zero leaked headers/bytes.
    const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
    const bravoReportBytes = Buffer.from(`%PDF-1.4\n% ${SECRET} confidential signed audit report\n%%EOF\n`, 'utf8');
    const bravoSigId = randomUUID();
    const bravoSealId = randomUUID();
    const bravoOpinionId = randomUUID();
    const bravoApprovalId = randomUUID();
    const bravoBundleId = randomUUID();
    await db.signatureSpecimen.create({
      data: {
        id: bravoSigId, firmId: bravo, userId: bravoPartner, pngContent: Buffer.from('sig-png'),
        sha256: sha256('sig-png'), widthPixels: 100, heightPixels: 40, registeredAt: new Date(),
      },
    });
    await db.firmSealSpecimen.create({
      data: {
        id: bravoSealId, firmId: bravo, version: 1n, pngContent: Buffer.from('seal-png'),
        sha256: sha256('seal-png'), registeredByUserId: bravoPartner, registeredAt: new Date(),
      },
    });
    await db.auditOpinionRecord.create({
      data: {
        id: bravoOpinionId, firmId: bravo, clientId: b.client, engagementId: b.engagement,
        serviceRoute: 'FinancialStatementAudit', opinionType: 'UNMODIFIED',
        basisOfOpinion: `${SECRET} clean opinion`, materialityAssessmentId: randomUUID(),
        reportDigest: sha256(bravoReportBytes), reportBytes: bravoReportBytes,
        recordedByUserId: bravoPartner, recordedAt: new Date(), version: 1,
      },
    });
    await db.auditReportSignatureApproval.create({
      data: {
        id: bravoApprovalId, firmId: bravo, clientId: b.client, engagementId: b.engagement,
        opinionRecordId: bravoOpinionId, reportSha256: sha256(bravoReportBytes),
        partnerUserId: bravoPartner, partnerStaffAssignmentId: randomUUID(),
        signatureSpecimenId: bravoSigId, signatureSpecimenSha256: sha256('sig-png'),
        firmSealSpecimenId: bravoSealId, firmSealSha256: sha256('seal-png'),
        signedReportBytes: bravoReportBytes, signedReportSha256: sha256(bravoReportBytes),
        approvedAt: new Date(), requestKey: randomUUID(),
      },
    });
    await db.auditDeliverableRelease.create({
      data: {
        id: bravoBundleId, firmId: bravo, clientId: b.client, engagementId: b.engagement,
        signatureApprovalId: bravoApprovalId, representationScanVerificationId: randomUUID(),
        finalInvoiceId: randomUUID(), bundleManifestJson: { secret: SECRET },
        bundleManifestSha256: sha256(SECRET), portalUploadsFrozenAt: new Date(),
        issuedByUserId: bravoPartner, issuedAt: new Date(), requestKey: randomUUID(),
      },
    });
    const bravoBundleOwn = await bravoCall('GET', `/api/deliverable-bundles/${bravoBundleId}/download`);
    assert.equal(bravoBundleOwn.status, 200, `bravo own bundle download answered ${bravoBundleOwn.status}`);
    assert.ok(bravoBundleOwn.headers.get('x-content-sha256'));
    const bravoBundleBytes = Buffer.from(await bravoBundleOwn.arrayBuffer());
    assert.equal(sha256(bravoBundleBytes), bravoBundleOwn.headers.get('x-content-sha256'));
    assert.ok(bravoBundleBytes.byteLength > 0);
    await refusedDownload(`/api/deliverable-bundles/${bravoBundleId}/download`, 'real Firm B deliverable bundle', [SECRET, bravoReportBytes.toString('utf8')], 403);

    // The remaining engagement-scoped download routes with another firm's identifiers in the artifact-id
    // position: the caller's firm owns no such upload, draft, representation or scan.
    for (const download of [
      { label: 'deliverable bundle', path: `/api/deliverable-bundles/${b.engagement}/download`, status: 404 },
      { label: 'PBC PDF', path: `/api/pbc/uploads/${b.client}/download`, status: 403 },
      { label: 'management letter', path: `/api/deliverables/${b.lead}/download`, status: 403 },
      { label: 'representation letter', path: `/api/ui/deliverables/${b.engagement}/native-representation/download`, status: 403 },
      { label: 'representation scan', path: `/api/representation-scans/${b.client}/download`, status: 403 },
    ]) await refusedDownload(download.path, download.label, [SECRET], download.status);

    // The other firm's records are unchanged by any of this.
    assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: b.engagement }, select: { state: true, version: true } }),
      { state: 'LEAD_INGESTION', version: b.version });
    assert.equal((await db.lead.findUniqueOrThrow({ where: { id: b.lead } })).status, 'QUALIFIED');

    // A technical administrator, even assigned as a Partner with a lifecycle grant, has no Partner authority.
    const command = () => ({ command: 'OPEN_PROPOSAL', expectedVersion: a.version, idempotencyKey: randomUUID() });
    await assert.rejects(applyLifecycleCommand(a.engagement, admin, command()), /LIFECYCLE_COMMAND is not granted for this engagement/);
    // The real Partner of the same engagement is judged on the professional gate, not refused as unauthorised.
    await assert.rejects(applyLifecycleCommand(a.engagement, fixtureUser, command()), /PROPOSAL_NOT_DRAFTED/);
    // A Partner of one firm cannot command the other firm's engagement either.
    await assert.rejects(applyLifecycleCommand(b.engagement, fixtureUser, { command: 'OPEN_PROPOSAL', expectedVersion: b.version, idempotencyKey: randomUUID() }),
      /LIFECYCLE_COMMAND is not granted for this engagement/);
    assert.equal(await db.engagementTransition.count(), 0);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
