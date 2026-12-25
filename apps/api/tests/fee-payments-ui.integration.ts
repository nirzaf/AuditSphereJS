import { virusScanner } from './evidence-storage-fixture.js';
import { commercialWorker } from './commercial-mail-fixture.js';
import { RequestMethod } from '@nestjs/common';
import { test } from 'node:test';
import { approveNativePlanningBasisFixture, verifyPeriodPlanApproval } from './native-planning-basis-fixture.js';
import { finishPortalSignIn } from './portal-sign-in.js';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';
import { changeClosedFile } from '../../../tests/factories/closed-file.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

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

/** A one-page PDF that opens unencrypted; `label` changes its bytes. */
function syntheticPdf(label: string, unsignedRepresentationHash?: string) {
  // Keep old fixtures byte-for-byte; the scan exercise uses a legible demonstration page.
  if (unsignedRepresentationHash !== undefined) assert.match(unsignedRepresentationHash, /^[a-f0-9]{64}$/);
  const scan = unsignedRepresentationHash === undefined ? null : [
    'BT /F1 16 Tf 50 740 Td (SYNTHETIC TRAINING COPY - NOT SIGNED) Tj',
    '/F1 11 Tf 0 -40 Td (Recorded name: Synthetic approved representative 193) Tj',
    '0 -25 Td (No identity check, signature or audit opinion.) Tj',
    '0 -35 Td (Original unsigned draft SHA-256:) Tj',
    '/F1 9 Tf 0 -18 Td (' + unsignedRepresentationHash + ') Tj ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${label.length + 2} >>\nstream\n% ${label}\nendstream`,
  ];
  if (scan) {
    objects[2] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>';
    objects[3] = '<< /Length ' + Buffer.byteLength(scan) + ' >>\nstream\n' + scan + '\nendstream';
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  }
  const parts = ['%PDF-1.7\n'];
  const offsets: number[] = [];
  let length = Buffer.byteLength(parts[0]);
  for (let index = 0; index < objects.length; index++) {
    offsets.push(length);
    const object = `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
    parts.push(object);
    length += Buffer.byteLength(object);
  }
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map(offset => `${offset.toString().padStart(10, '0')} 00000 n \n`)];
  parts.push(...xref, `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`);
  return Buffer.from(parts.join(''), 'ascii');
}

// Keep the existing isolated browser budget for explicitly requested Chromium witnesses.
// A local integration run keeps the ordinary Linux / Windows timeout.
const hostedJobWatchdog = process.env.AUDITSPHERE_FEE_HOSTED_JOB_WATCHDOG === '1';
const withFeeBrowser = [
  'RUN_ACTIVATION_BROWSER',
  'RUN_PERIOD_PLAN_BROWSER',
  'RUN_PBC_DRAFT_BROWSER',
  'RUN_DEFERRED_PBC_BROWSER',
  'RUN_COMMUNICATIONS_BROWSER',
  'RUN_SUBSEQUENT_EVENTS_BROWSER',
  'RUN_OPENING_BALANCES_BROWSER',
  'RUN_NATIVE_TB_SAMPLING_BROWSER',
  'RUN_NATIVE_TB_SELECTION_REVIEW_BROWSER',
  'RUN_NATIVE_TB_ITEM_LIMITATION_BROWSER',
  'RUN_NATIVE_MANAGEMENT_LETTER_BROWSER',
  'RUN_NATIVE_BANK_SCHEDULES_BROWSER',
  'RUN_NATIVE_BOOKED_SOURCE_BROWSER',
  'RUN_NATIVE_INDEPENDENT_CATALOGUE_BROWSER',
  'RUN_NATIVE_BANK_RECONCILIATION_BROWSER',
  'RUN_NATIVE_TASK_DUE_EXECUTIONS_BROWSER',
  'RUN_NATIVE_GL_CUTOFF_BROWSER',
].some(flag => process.env[flag] === '1');

test('[AC-04] [AC-05] [AC-21] [AC-32] [AC-50] finance records partial and full fee milestone payments with a voucher for each payment and one settlement receipt', hostedJobWatchdog && !withFeeBrowser ? {} : { timeout: withFeeBrowser ? 540_000 : process.platform === 'win32' ? 360_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  let scanner: Awaited<ReturnType<typeof virusScanner>> | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-billing-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    const { run: runMail } = commercialWorker(uri);
    Object.assign(process.env, env);
    // Staff open files that the client sent, so every one goes through a virus scan first.
    scanner = await virusScanner();
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, FinanceUiController, NativePbcDraftUiController, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID(), checker = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Billing firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.user.create({ data: { id: checker, email: 'rana@example.test', displayName: 'Rana Reviewer', role: 'BILLING' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    for (const userId of [fixtureUser, colleague])
      await db.roleGrant.create({ data: { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    await db.roleGrant.create({ data: { userId: checker, capability: 'PRACTICE_POST', firmId, grantedBy: fixtureUser, reason: 'finance reviewer' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    class BillingModule {}
    Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, FinanceUiController,
      server.PortalFinanceController, server.PortalPackageController, server.CommercialDocumentDownloadController, ...server.PERIOD_UI_CONTROLLERS], providers: [StaffSessionGuard] })(BillingModule);
    const listen = async () => {
      const application = await NestFactory.create<NestFastifyApplication>(BillingModule, createFastifyAdapter(), { logger: false });
      await configureHttpSecurity(application, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
      application.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
      await application.listen(0, '127.0.0.1');
      const address = application.getHttpServer().address();
      assert.ok(address && typeof address === 'object');
      const origin = `http://127.0.0.1:${address.port}`;
      return { application, origin };
    };
    const api = await listen();
    app = api.application;
    const { origin } = api;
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
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    const uiRefused = (code: string, message?: string) => (error: unknown) => {
      const body = (error as { getResponse(): { code: string; message?: string } }).getResponse();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
      return true;
    };

    // An accepted, signed engagement letter for a converted client, exactly as the engagement letter flow records it.
    const manager = randomUUID();
    await db.rateCardVersion.create({ data: { id: manager, firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR', ratePerHour: '1000', status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });
    await db.clientDataPlace.create({ data: { firmId, version: 1, outsideQatar: false, place: 'Doha, Qatar', provider: 'Own server room', approvedBy: fixtureUser, approvedAt: new Date() } });
    await db.firmCommercialProfile.create({ data: {
      id: randomUUID(), firmId, version: 1n, legalName: 'Pat & Partners', address: 'West Bay, Doha', contactEmail: 'office@pat.example', contactPhone: '+974 4000 0000',
      accentColorHex: '#0F4C81', closingText: 'We look forward to working with you.', firmHistoryAndRegistrations: 'Founded 2001.', industryCredentials: 'Trading sector.',
      auditMethodology: 'Risk-based.', createdByUserId: fixtureUser, createdAt: new Date(),
    } });
    const leadId = randomUUID(), clientId = randomUUID(), opportunityId = randomUUID();
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Gulf Trading WLL', contactName: 'Noor Haddad', contactEmail: 'noor@gulf.example', status: 'QUALIFIED', createdBy: fixtureUser } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Gulf Trading WLL', legalName: 'Gulf Trading WLL', commercialStatus: 'PROSPECT' } });
    await db.opportunity.create({ data: {
      id: opportunityId, firmId, leadId, acceptanceClientId: clientId, discoveryIdentitySha256: 'a'.repeat(64), serviceRoute: 'FinancialStatementAudit',
      entityScope: 'Audit of Gulf Trading WLL.', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), entityScopeConfirmedByUserId: fixtureUser,
      entityScopeConfirmedAt: new Date(), ownerUserId: fixtureUser, stage: 'DISCOVERY',
    } });
    const prospect = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    await db.clientAcceptanceDecision.create({ data: {
      id: randomUUID(), firmId, clientId, opportunityId, path: 'NEW_CLIENT', generation: prospect.inputGeneration, serviceRoute: 'FinancialStatementAudit',
      decision: 'Accepted', decidedByUserId: colleague, decidedAt: new Date(),
      opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } }), prospect),
    } as never });
    const { id: proposalId } = await ok(await post(`opportunities/${opportunityId}/proposals`, {
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: 'Audit of Gulf Trading WLL.', exclusions: 'Tax filings', deliverables: 'Audit report', dependencies: '',
      fee: '20000', currency: 'QAR', periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Fieldwork in February',
    }));
    const { id: quotationId } = await ok(await post(`proposals/${proposalId}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1', risk: '0', discount: '0', nonStandardTerms: false, note: null,
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '20', rateCardId: manager }],
    }));
    await ok(await post(`quotations/${quotationId}/submit`), 204);
    await server.reviewProposal(actor(colleague), proposalId);
    const documentInput = { quotationId, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null };
    await ok(await post(`proposals/${proposalId}/documents/quotation`, documentInput));
    await ok(await post(`proposals/${proposalId}/sent`), 204);
    const offer = (await db.commercialNotification.findFirstOrThrow({ where: { proposalId } })).offerSha256!;
    await ok(await post(`proposals/${proposalId}/response`, {
      decision: 'ACCEPTED', channel: 'EMAIL', offerSha256: offer, respondentName: 'Noor Haddad', respondentEmail: 'noor@gulf.example', evidenceReference: 'Signed email',
    }), 204);
    const { isCurrentAcceptedResponse } = await import('../../../packages/server/dist/modules/commercial/proposal-response-evidence.js');
    const accepted = await db.opportunityProposal.findUniqueOrThrow({ where: { id: proposalId } });
    assert.equal(await isCurrentAcceptedResponse(db, firmId, { ...accepted, currency: 'qar' }), true);
    assert.equal(await isCurrentAcceptedResponse(db, firmId, { ...accepted, currency: 'USD' }), false);
    await db.clientContact.create({ data: { firmId, clientId, name: 'Noor Haddad', email: 'noor@gulf.example', contactRole: 'Finance Director', clientPrimary: true, createdBy: fixtureUser } });
    const conversion = `proposals/${proposalId}/client-conversion`;
    const preview = (await ok(await post(`${conversion}/preview`, { requestId: randomUUID(), fields: { legalName: 'Gulf Trading WLL', commercialName: null, registrationNumber: null, jurisdiction: null, restrictedProfile: null } }))).value;
    await ok(await post(conversion, { requestId: preview.requestId, fields: preview.fields, reviewBasis: preview.reviewBasis, requestHash: preview.requestHash, reviewed: true }));
    await server.registerSignature(actor(fixtureUser), png(240, 80));
    await server.registerFirmSeal(actor(fixtureUser), png(120, 120, { shade: 0x30 }));
    const { id: letterId } = await ok(await post(`proposals/${proposalId}/documents/letter`, documentInput));
    const letterSha256 = (await db.commercialDocument.findFirstOrThrow({ where: { id: letterId } })).sha256Hex;
    const base = `proposals/${proposalId}/documents/${letterId}`;
    await ok(await post(`${base}/authorization`, { letterSha256, reviewed: true }));
    const engagement = (await db.engagement.create({ data: { firmId, clientId, name: 'Next year audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2027-01-01T00:00:00Z'), periodEnd: new Date('2027-12-31T00:00:00Z') } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: engagement, role: 'APPROVER' } });
    const mona = (await db.clientContact.create({ data: { firmId, clientId, name: 'Mona Saleh', email: 'mona@gulf.example', contactRole: 'Finance Director', signatoryAuthority: 'Board resolution 2026/04', createdBy: fixtureUser } })).id;
    await db.clientContactRouting.create({ data: { firmId, clientId, clientContactId: mona, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: fixtureUser } });
    const { id: dispatchId } = await ok(await post(`${base}/dispatch`, { letterSha256, channel: 'EMAIL', evidenceReference: 'Sent from the partner mailbox', reviewed: true }));
    const dispatchedAt = (await db.correspondenceDispatchRecord.findUniqueOrThrow({ where: { id: dispatchId } })).dispatchedAt;
    const acceptedAt = new Date(Math.max(Date.now(), dispatchedAt.getTime()) + 5).toISOString();
    await new Promise(done => setTimeout(done, 20));
    const { id: acceptanceId } = await ok(await post(`${base}/acceptance`, {
      dispatchRecordId: dispatchId, letterSha256, channel: 'SIGNED_LETTER', evidenceReference: 'Signed letter received by courier', acceptedAt, reviewed: true,
    }));
    const signed = syntheticPdf('signed by Mona Saleh');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(signed)], { type: 'application/pdf' }), 'signed-letter.pdf');
    form.append('letterSha256', letterSha256);
    const { id: pdfId } = await ok(await fetch(`${origin}/api/ui/${base}/acceptance/${acceptanceId}/signed-pdf`, { method: 'POST', body: form, headers: { cookie, 'x-xsrf-token': jar.get('XSRF-TOKEN')! } }));
    await ok(await post(`${base}/acceptance/${acceptanceId}/signed-pdfs/${pdfId}/verification`, {
      letterSha256, pdfSha256: sha256(signed), reason: 'Signature matches the board resolution on file.', reviewed: true,
    }));
    const agreement = await db.engagementFeeAgreement.findFirstOrThrow({ where: { proposalId }, include: { milestones: true } });
    assert.equal(await server.hasAcceptedTermsForFeeAgreement(db, agreement), true);
    const advanceMilestone = agreement.milestones.find(m => m.kind === 'ADVANCE')!;
    const workspace = () => server.feeAgreementWorkspace(actor(colleague), proposalId);
    assert.equal((await workspace()).advancePreparation.state, 'PENDING_AUTOMATION_DISABLED');

    // Issuing a fee invoice needs an explicit review and a finance identity for this client.
    const advanceInvoice = (body: unknown, xsrf = true) => post(`fee-agreements/${agreement.id}/advance-invoice`, body, xsrf);
    for (const invalid of [{ reviewed: false }, {}, []]) await failure(await advanceInvoice(invalid), 400, 'request.invalid');
    await failure(await advanceInvoice({ reviewed: true }, false), 403, 'csrf.invalid');
    await failure(await advanceInvoice({ reviewed: true }), 403, 'scope.denied');
    await failure(await get('finance/profile'), 403, 'scope.denied');
    assert.equal((await post(`fee-agreements/not-a-guid/advance-invoice`, { reviewed: true })).status, 404);

    // The session user becomes a firm-wide finance manager who can also review.
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'BILLING' } });
    for (const capability of ['PRACTICE_MANAGE', 'PRACTICE_POST'] as const)
      await db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, grantedBy: colleague, reason: 'finance manager' } });
    await failure(await post(`fee-agreements/${randomUUID()}/advance-invoice`, { reviewed: true }), 403, 'scope.denied');
    // A firm finance profile approved by a reviewer.
    const draft = (await ok(await post('finance/profile', { functionalCurrency: 'QAR', profileKind: 'TEST' }))).value;
    await server.approveFinanceProfile(actor(checker), draft.id, { expectedRevision: 1, expectedDraftBasisSha256: draft.draftBasisSha256 });

    // Automatic drafting (D-P16) is off by default and needs explicit, distinct firm, finance and approving Partner identities.
    assert.equal((await workspace()).advancePreparation.state, 'PENDING_AUTOMATION_DISABLED');
    const policyEnv = (approver: string) => ({
      AUTOMATIC_FEE_INVOICES_ENABLED: 'true', AUTOMATIC_FEE_INVOICES_FIRM_ID: firmId, AUTOMATIC_FEE_INVOICES_FINANCE_USER_ID: fixtureUser,
      AUTOMATIC_FEE_INVOICES_APPROVER_USER_ID: approver,
    });
    const policyFor = (approver: string) => server.feeInvoiceAutomationPolicy(policyEnv(approver));
    assert.deepEqual(server.feeInvoiceAutomationPolicy({}), { enabled: false });
    for (const env of [{ AUTOMATIC_FEE_INVOICES_ENABLED: 'yes' }, { AUTOMATIC_FEE_INVOICES_ENABLED: 'true' }, policyEnv(fixtureUser),
      { ...policyEnv(colleague), AUTOMATIC_FEE_INVOICES_FIRM_ID: 'not-a-firm' }])
      assert.throws(() => server.feeInvoiceAutomationPolicy(env));
    // A reviewer is no firm-wide Partner, so that standing authority queues nothing.
    const discovery = server.feeInvoiceDiscovery();
    assert.equal(await discovery.enqueue(policyFor(checker)), 0);
    assert.equal(await discovery.enqueue({ enabled: false }), 0);
    // A firm that switched it on or off in the application follows its own order, not the server.
    const orders = async () => (await server.standingPolicies(db)).map(({ financeUserId, approverUserId }) => [financeUserId, approverUserId]);
    Object.assign(process.env, policyEnv(colleague));
    assert.deepEqual(await orders(), [[fixtureUser, colleague]]);
    for (const key of Object.keys(policyEnv(colleague))) delete process.env[key];
    assert.deepEqual(await orders(), []);
    // Switched on for this firm, the advance is awaiting automation and is queued once; the balance waits for the advance and a release.
    Object.assign(process.env, policyEnv(colleague));
    assert.equal((await workspace()).advancePreparation.state, 'AWAITING_AUTOMATION');
    assert.equal(await discovery.enqueue(policyFor(colleague)), 1);
    assert.equal(await discovery.enqueue(policyFor(colleague)), 0);
    const queuedOp = await db.feeInvoiceDraftOperation.findFirstOrThrow();
    assert.deepEqual([queuedOp.kind, queuedOp.status, queuedOp.milestoneId, queuedOp.agreementId, queuedOp.clientId, queuedOp.engagementId, queuedOp.financeUserId, queuedOp.approverUserId, queuedOp.idempotencyKey],
      ['ADVANCE', 'QUEUED', advanceMilestone.id, agreement.id, clientId, null, fixtureUser, colleague, `auto-fee:${advanceMilestone.id}:${fixtureUser}:${colleague}`]);
    assert.deepEqual((await workspace()).advancePreparation, { state: 'QUEUED', reconciliationRequired: false, message: 'The advance invoice draft is queued. Queued is not yet a draft.' });
    // A changed standing authority blocks the queued operation instead of drafting under it.
    const omar = randomUUID();
    await db.user.create({ data: { id: omar, email: 'omar@example.test', displayName: 'Omar Partner', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: omar, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide partner' } });
    assert.deepEqual(await server.runFeeInvoiceDrafts(policyFor(omar)), { completed: 0, blocked: 1, retried: 0 });
    const blockedOp = await db.feeInvoiceDraftOperation.findUniqueOrThrow({ where: { id: queuedOp.id } });
    assert.deepEqual([blockedOp.status, blockedOp.blockedCode, blockedOp.attemptCount, blockedOp.invoiceId], ['AUTHORIZATION_BLOCKED', 'fee-invoice-standing-authority-revoked', 1, null]);
    assert.equal((await workspace()).advancePreparation.state, 'BLOCKED');
    assert.equal(await db.billingInvoice.count(), 0);
    // The new standing authority queues its own operation, which drafts the advance invoice exactly as Finance would.
    Object.assign(process.env, policyEnv(omar));
    assert.equal(await discovery.enqueue(policyFor(omar)), 1);
    assert.deepEqual(await server.runFeeInvoiceDrafts(policyFor(omar)), { completed: 1, blocked: 0, retried: 0 });
    const draftedOp = await db.feeInvoiceDraftOperation.findFirstOrThrow({ where: { approverUserId: omar } });
    assert.equal(draftedOp.status, 'COMPLETED');
    const autoInvoice = await db.billingInvoice.findUniqueOrThrow({ where: { id: draftedOp.invoiceId! } });
    assert.deepEqual([autoInvoice.status, autoInvoice.invoiceNumber, autoInvoice.total.toFixed(6), autoInvoice.createdByUserId],
      ['DRAFT', `AGR-${agreement.id.replaceAll('-', '').toUpperCase()}-ADV`, advanceMilestone.amount.toFixed(6), fixtureUser]);
    const draftedMilestone = await db.feeMilestone.findUniqueOrThrow({ where: { id: advanceMilestone.id } });
    assert.deepEqual([draftedMilestone.state, draftedMilestone.invoiceId], ['INVOICED', autoInvoice.id]);
    assert.equal((await workspace()).advancePreparation.state, 'DRAFT_CREATED');
    assert.equal(await discovery.enqueue(policyFor(omar)), 0);
    assert.deepEqual(await server.runFeeInvoiceDrafts(policyFor(omar)), { completed: 0, blocked: 0, retried: 0 });
    // Operations are retained, and a finished one never changes.
    await assert.rejects(db.feeInvoiceDraftOperation.update({ where: { id: draftedOp.id }, data: { status: 'QUEUED', invoiceId: null, completedAt: null } }));
    await assert.rejects(db.feeInvoiceDraftOperation.delete({ where: { id: blockedOp.id } }));
    for (const key of Object.keys(policyEnv(omar))) delete process.env[key];

    // A payment is recorded only against the milestone's posted invoice, after an explicit review.
    const pay = (kind: 'advance' | 'balance', body: unknown, xsrf = true) => post(`fee-agreements/${agreement.id}/${kind}-payment`, body, xsrf);
    const payment = (body: Record<string, unknown> = {}) => ({ amount: '9999.99', reference: ' TT-1001 ', reviewed: true, receivedAt: '2026-12-14T09:30:00.000Z', ...body });
    for (const invalid of [{ reviewed: false }, { amount: '1e3' }, { amount: '1,000' }, { amount: 1000 }, { amount: '' }, { amount: '-5' }, { reference: ' ' },
      { reference: 'x'.repeat(121) }, { reference: 5 }, { receivedAt: '2026-12-14T09:30:00Z' }, { receivedAt: '2026-02-30T09:30:00.000Z' }, { receivedAt: 5 }])
      await failure(await pay('advance', payment(invalid)), 400, 'request.invalid');
    await failure(await pay('advance', []), 400, 'request.invalid');
    await failure(await pay('advance', payment(), false), 403, 'csrf.invalid');
    await failure(await post(`fee-agreements/${randomUUID()}/advance-payment`, payment()), 403, 'scope.denied');
    assert.equal((await post('fee-agreements/not-a-guid/advance-payment', payment())).status, 404);
    await assert.rejects(server.recordFeePayment(actor(colleague), agreement.id, 'ADVANCE', payment()),
      (error: { getStatus(): number; getResponse(): unknown }) => error.getStatus() === 403 && (error.getResponse() as { code: string }).code === 'scope.denied');
    // The route counts the untrimmed reference; the service trims it and then needs 1 to 120 characters, as the source does.
    assert.equal((await pay('advance', payment({ reference: ` ${'x'.repeat(119)} ` }))).status, 400);
    await failure(await pay('advance', payment()), 400, 'gate.blocked');
    const { id: invoiceId } = await ok(await advanceInvoice({ reviewed: true }));
    await failure(await pay('advance', payment()), 400, 'gate.blocked');
    await ok(await post(`finance/invoices/${invoiceId}/submit`));
    await server.approveInvoice(actor(checker), invoiceId);
    await failure(await pay('advance', payment()), 400, 'gate.blocked');
    await ok(await post(`finance/invoices/${invoiceId}/post`));
    const invoice = await db.billingInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const total = advanceMilestone.amount;
    assert.equal(agreement.agreedFee.toFixed(6), '20000.000000');
    assert.equal(total.toFixed(6), '10000.000000');
    assert.equal(invoice.total.toFixed(6), total.toFixed(6));
    await failure(await pay('advance', payment({ amount: total.plus('0.01').toFixed(2) })), 400, 'fee.over-payment');
    for (const amount of ['0', '1.0000001'])
      await failure(await pay('advance', payment({ amount })), 400, 'fee.invalid');
    await failure(await pay('balance', payment()), 400, 'gate.blocked');
    assert.equal(await db.billingReceipt.count(), 0);

    // A partial payment becomes a receipt under a stable reference, is allocated to the invoice, and gets its own voucher and voucher email.
    const agreementN = agreement.id.replaceAll('-', '').toUpperCase();
    const first = await ok(await pay('advance', payment()));
    assert.deepEqual([first.paid, first.receiptDocumentId, first.emailQueued, first.voucherEmailQueued], [false, null, false, true]);
    const receipt = await db.billingReceipt.findUniqueOrThrow({ where: { id: first.id } });
    assert.deepEqual([receipt.reference, receipt.amount.toFixed(2), receipt.currency, receipt.receivedAt.toISOString(), receipt.recordedByUserId, receipt.status],
      [`ADV-${agreementN}-TT-1001`, '9999.99', 'QAR', '2026-12-14T09:30:00.000Z', fixtureUser, 'RECORDED']);
    const allocation = await db.billingReceiptAllocation.findFirstOrThrow({ where: { receiptId: receipt.id } });
    assert.deepEqual([allocation.invoiceId, allocation.amount.toFixed(2)], [invoiceId, '9999.99']);
    const voucher = await db.commercialDocument.findUniqueOrThrow({ where: { id: first.voucherDocumentId } });
    const voucherNumber = `PV-${receipt.id.replaceAll('-', '').toUpperCase()}`;
    assert.deepEqual([voucher.kind, voucher.fileName, voucher.templateVersion, voucher.feeMilestoneId, voucher.receiptId, voucher.proposalId, voucher.sha256Hex],
      ['PAYMENT_VOUCHER', `Voucher-${voucherNumber}.docx`, 'COMMERCIAL-PAYMENT-VOUCHER-v1', advanceMilestone.id, receipt.id, proposalId, sha256(voucher.bytes)]);
    const voucherEmail = await db.commercialNotification.findFirstOrThrow({ where: { receiptId: receipt.id } });
    assert.deepEqual([voucherEmail.kind, voucherEmail.recipient, voucherEmail.recipientAuthorityBasis, voucherEmail.recipientRoutingId, voucherEmail.documentId, voucherEmail.offerSha256, voucherEmail.practiceClientId],
      ['PAYMENT_VOUCHER', 'noor@gulf.example', 'CLIENT_PRIMARY_CONTACT', null, voucher.id, voucher.sha256Hex, clientId]);
    assert.equal(voucherEmail.subject, `Payment voucher ${voucherNumber} — Pat & Partners`);
    assert.equal(voucherEmail.body, `Dear Gulf Trading WLL,\n\nWe confirm receipt of your payment of 9,999.99 QAR (reference ADV-${agreementN}-TT-1001) against invoice ${invoice.invoiceNumber}.\n\n` +
      'Your official payment voucher is attached to this email and is retained on your engagement record.\n\nPat & Partners');
    assert.equal((await db.feeMilestone.findUniqueOrThrow({ where: { id: advanceMilestone.id } })).state, 'INVOICED');

    // The same reference never records a second receipt, voucher or email; different payment details under it conflict.
    assert.deepEqual(await ok(await pay('advance', payment())), first);
    assert.deepEqual(await ok(await pay('advance', payment({ amount: '9999.990', receivedAt: undefined }))), first);
    await failure(await pay('advance', payment({ amount: '9999.98' })), 400, 'fee.reference-conflict');
    await failure(await pay('advance', payment({ receivedAt: '2026-12-14T09:30:00.001Z' })), 400, 'fee.reference-conflict');
    assert.deepEqual([await db.billingReceipt.count(), await db.billingReceiptAllocation.count(), await db.commercialDocument.count({ where: { kind: 'PAYMENT_VOUCHER' } }),
      await db.commercialNotification.count({ where: { kind: 'PAYMENT_VOUCHER' } })], [1, 1, 1, 1]);

    // The paid agreement and signed terms must belong to the precise period reviewed by the Partner.
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'APPROVER' } });
    const creation = `clients/${clientId}/engagement-creation`;
    const createRequest = {
      requestId: randomUUID(), reviewBasis: (await ok(await get(creation))).reviewBasis,
      fields: { serviceRoute: 'FinancialStatementAudit', serviceProfile: 'standard', periodStart: '2026-01-01', periodEnd: '2026-12-31' },
    };
    const draftPreview = (await ok(await post(`${creation}/preview`, createRequest))).value;
    const engagementId: string = (await ok(await post(creation, {
      ...createRequest, reviewed: true, expectedRequestHash: draftPreview.requestHash,
    }))).value.engagementId;
    const review = `engagements/${engagementId}/activation-review`;
    const internalTree = await db.engagementDirectory.findUniqueOrThrow({ where: { engagementId }, include: { categories: true } });
    assert.equal(internalTree.categories.length, 5);
    assert.equal(internalTree.decisionId, (await db.clientAcceptanceDecision.findFirstOrThrow({ where: { clientId, opportunityId } })).id);
    assert.equal(await db.portalMembership.count({ where: { engagementId } }), 0);
    const lifecycle = `engagements/${engagementId}/lifecycle`;
    await failure(await get(lifecycle), 403, 'scope.denied');
    const readiness = `engagements/${engagementId}/onboarding-readiness`;
    await failure(await get(`engagements/${randomUUID()}/onboarding-readiness`), 403, 'scope.denied');
    const beforeAssignment = await ok(await get(readiness));
    assert.equal(beforeAssignment.canActivate, false);
    assert.equal(beforeAssignment.activation.status, 'BLOCKED');
    assert.equal(beforeAssignment.advancePayment.status, 'NOT_LINKED');
    assert.deepEqual(beforeAssignment.nextActions.map((action: { key: string }) => action.key), ['OPEN_FEE_AGREEMENT']);
    const recurring = await ok(await get(`engagements/${engagement}/onboarding-readiness`));
    assert.deepEqual([recurring.clientApproval.status, recurring.partnerRisk.status, recurring.advancePayment.status],
      ['NOT_DISPATCHED', 'MISSING', 'NO_AGREEMENT']);
    await failure(await get(review), 403, 'scope.denied');
    await db.membership.create({ data: { userId: colleague, firmId, clientId, engagementId: engagement, role: 'APPROVER' } });
    await server.assignEngagementStaff(colleague, engagementId, {
      userId: fixtureUser, idempotencyKey: randomUUID(), expectedVersion: 1, role: 'APPROVER',
      expiresAt: new Date(Date.now() + 86400000).toISOString(), reason: 'First engagement Partner assignment',
      capabilities: ['ENGAGEMENT_READ', 'RISK_PARTNER_CLEAR', 'LIFECYCLE_COMMAND'],
    });
    await failure(await get(`engagements/${engagement}/activation-review`), 403, 'scope.denied');
    const unlinked = await ok(await get(review));
    assert.deepEqual(unlinked.blockers.map((b: { code: string }) => b.code), ['advance.fee-agreement-missing', 'commercial.not-current']);
    await failure(await post(`engagements/${engagementId}/activate`), 400, 'gate.blocked');
    await ok(await post(`fee-agreements/${agreement.id}/engagement`, { engagementId, reviewed: true }), 204);
    // AC-04. Neither a posted invoice nor a short allocation clears the independent advance gate.
    const lifecycleShort = await ok(await get(lifecycle));
    assert.deepEqual([lifecycleShort.summary.canonicalStage, lifecycleShort.summary.stageIndex,
      lifecycleShort.summary.blockedReasons, lifecycleShort.summary.deepLink],
      ['ADVANCE_BILLING', 4, ['Some engagement readiness details are restricted to firm-wide management.'], '']);
    const detailGrant = await db.roleGrant.create({
      data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'lifecycle management read' },
    });
    const lifecycleDetailed = await ok(await get(lifecycle));
    assert.deepEqual(lifecycleDetailed.summary.blockedReasons, ['50% advance invoice payment allocation required to activate portal onboarding']);
    assert.equal(lifecycleDetailed.summary.deepLink, '/app/finance');
    const shortReport = await ok(await get(readiness));
    assert.deepEqual([shortReport.clientApproval.displayStatus, shortReport.partnerRisk.displayStatus,
      shortReport.engagementLetter.status, shortReport.engagementLetter.documentId], ['APPROVED', 'APPROVED', 'ISSUED', letterId]);
    assert.equal(shortReport.clientApproval.offerSha256Prefix, offer.slice(0, 12));
    assert.deepEqual([shortReport.advancePayment.status, shortReport.advancePayment.outstanding, shortReport.activation.status],
      ['PARTIALLY_ALLOCATED', '0.010000', 'BLOCKED']);
    assert.deepEqual(shortReport.nextActions.map((action: { key: string }) => action.key), ['OPEN_FINANCE']);
    const short = await ok(await get(review));
    assert.deepEqual(short.blockers.map((b: { code: string }) => b.code), ['advance.unpaid']);
    await failure(await post(`${review}/preview`, { requestId: randomUUID(), reviewBasis: short.reviewBasis }), 400, 'gate.blocked');
    await failure(await post(`engagements/${engagementId}/activate`), 400, 'gate.blocked');
    assert.equal(await db.engagementActivation.count({ where: { engagementId } }), 0);
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'BILLING' } });

    const partialSettlement = await ok(await get(`finance/fee-agreements/${agreement.id}`));
    assert.equal(partialSettlement.balanceDraftBlocker, 'CLEAR_ADVANCE');
    assert.equal((await workspace()).balanceDraftBlocker, 'CLEAR_ADVANCE');

    // The rest of the advance settles the milestone: its voucher goes to the finance routing, then one settlement receipt lists both payments.
    const routing = (await db.clientContactRouting.create({ data: { firmId, clientId, clientContactId: mona, purpose: 'FINANCE', isPrimaryForPurpose: true, createdBy: fixtureUser } })).id;
    const rest = total.minus('9999.99').toFixed(2);
    await failure(await pay('advance', payment({ reference: 'TT-1002', amount: total.minus('9999.98').toFixed(2) })), 400, 'fee.over-payment');
    const second = payment({ reference: 'TT-1002', amount: rest, receivedAt: '2026-12-15T08:00:00.000Z' });
    const [settled, concurrent] = await Promise.all([pay('advance', second), pay('advance', second)]);
    const paid = await ok(settled);
    assert.deepEqual(await ok(concurrent), paid);
    assert.deepEqual([paid.paid, paid.emailQueued, paid.voucherEmailQueued], [true, true, true]);
    const milestone = await db.feeMilestone.findUniqueOrThrow({ where: { id: advanceMilestone.id } });
    assert.deepEqual([milestone.state, milestone.receiptId, milestone.paidAt?.toISOString()], ['PAID', paid.id, '2026-12-15T08:00:00.000Z']);
    const secondVoucherEmail = await db.commercialNotification.findFirstOrThrow({ where: { receiptId: paid.id } });
    assert.deepEqual([secondVoucherEmail.recipient, secondVoucherEmail.recipientAuthorityBasis, secondVoucherEmail.recipientContactId, secondVoucherEmail.recipientRoutingId],
      ['mona@gulf.example', 'CLIENT_FINANCE_ROUTING', mona, routing]);
    const settlement = await db.commercialDocument.findUniqueOrThrow({ where: { id: paid.receiptDocumentId } });
    const receiptNumber = `RCT-${advanceMilestone.id.replaceAll('-', '').toUpperCase()}`;
    assert.deepEqual([settlement.kind, settlement.fileName, settlement.templateVersion, settlement.feeMilestoneId, settlement.receiptId],
      ['PAYMENT_RECEIPT', `Receipt-${receiptNumber}.docx`, 'COMMERCIAL-RECEIPT-v2', advanceMilestone.id, null]);
    const receiptEmail = await db.commercialNotification.findFirstOrThrow({ where: { feeMilestoneId: advanceMilestone.id } });
    const totalText = '10,000.00';
    assert.deepEqual([receiptEmail.kind, receiptEmail.recipient, receiptEmail.recipientAuthorityBasis, receiptEmail.documentId, receiptEmail.offerSha256],
      ['RECEIPT', 'mona@gulf.example', 'CLIENT_FINANCE_ROUTING', settlement.id, settlement.sha256Hex]);
    assert.equal(receiptEmail.subject, `Payment receipt ${receiptNumber} — Pat & Partners`);
    assert.equal(receiptEmail.body, `Dear Gulf Trading WLL,\n\nWe confirm that your advance of ${totalText} QAR against invoice ${invoice.invoiceNumber} is now paid in full. ` +
      'The remaining balance is invoiced on delivery of the final report.\n\n' +
      `Your official receipt voucher is available for authenticated download at /api/commercial/documents/${settlement.id}/download and is retained on your engagement record.\n\nPat & Partners`);

    // Replaying either reference returns the settled state without new rows; nothing is left for a further payment.
    assert.deepEqual(await ok(await pay('advance', second)), paid);
    assert.deepEqual(await ok(await pay('advance', payment())), { ...first, paid: true, receiptDocumentId: settlement.id, emailQueued: true });
    await failure(await pay('advance', payment({ reference: 'TT-1003', amount: '0.01' })), 400, 'fee.over-payment');
    assert.deepEqual([await db.billingReceipt.count(), await db.commercialDocument.count({ where: { kind: { in: ['PAYMENT_VOUCHER', 'PAYMENT_RECEIPT'] } } }),
      await db.commercialNotification.count({ where: { kind: { in: ['PAYMENT_VOUCHER', 'RECEIPT'] } } })], [2, 3, 3]);

    // [AC-32] [AC-50] At delivery the payment emails are rechecked against the fee agreement's current finance recipient
    // (source PaymentRecipientAuthorityIsCurrentAsync). Each probe runs in a transaction that is rolled back.
    const rollback = new Error('rollback');
    const mailProbe = async (notificationId: string, change?: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>) => {
      let decision: unknown;
      await db.$transaction(async tx => { await change?.(tx); decision = await server.commercialMailAuthority(tx, firmId, notificationId, new Date()); throw rollback; })
        .catch((error: unknown) => { if (error !== rollback) throw error; });
      return decision;
    };
    assert.deepEqual(await mailProbe(receiptEmail.id), { attachmentSha256: settlement.sha256Hex });
    assert.deepEqual(await mailProbe(secondVoucherEmail.id), { attachmentSha256: secondVoucherEmail.offerSha256 });
    // The first voucher was queued to the client's primary contact before the finance route existed: it is never retargeted.
    assert.deepEqual(await mailProbe(voucherEmail.id), { refused: 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED' });
    const revokeFinance = (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) =>
      tx.clientContactRouting.update({ where: { id: routing }, data: { revokedAt: new Date(), revokedBy: fixtureUser, revocationReason: 'Mona left' } });
    assert.deepEqual(await mailProbe(receiptEmail.id, revokeFinance), { refused: 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED' });
    const deactivateMona = (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => tx.clientContact.update({ where: { id: mona }, data: { isActive: false } });
    assert.deepEqual(await mailProbe(secondVoucherEmail.id, deactivateMona), { refused: 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED' });
    assert.equal((await db.clientContactRouting.findUniqueOrThrow({ where: { id: routing } })).revokedAt, null);
    const advanceItem = (await workspace()).milestones.find((m: { kind: string }) => m.kind === 'ADVANCE')!;
    assert.equal(advanceItem.state, 'PAID');

    // The finance fee-settlement queue and workspace open the agreement to a finance user of its client, without commercial authority.
    const queueRow = { agreementId: agreement.id, clientId, clientName: 'Gulf Trading WLL', fee: agreement.agreedFee.toFixed(6), currency: 'QAR', createdAt: agreement.createdAt.toISOString() };
    assert.deepEqual(await ok(await get('finance/fee-agreements')), { page: 0, hasMore: false, rows: [queueRow] });
    assert.deepEqual(await ok(await get('finance/fee-agreements?page=1')), { page: 1, hasMore: false, rows: [] });
    await failure(await get('finance/fee-agreements?page=abc'), 400, 'request.invalid');
    for (const page of ['-1', '10001', '1.5', '', ' ', '99999999999', ['0']])
      await assert.rejects(server.feeSettlementPage(actor(fixtureUser), page), uiRefused('request.invalid', 'Invalid fee agreement page.'));
    const settlementView = await ok(await get(`finance/fee-agreements/${agreement.id}`));
    assert.deepEqual(Object.keys(settlementView).sort(), ['advancePercent', 'advancePreparation', 'agreementId', 'balanceDraftBlocker', 'balanceTrigger', 'canCreate', 'canFinance', 'clientId', 'clientName',
      'creationBlockers', 'currency', 'engagementId', 'engagements', 'fee', 'milestones', 'proposalId', 'releaseRecorded']);
    const proposalView = await workspace();
    assert.deepEqual({ ...settlementView, milestones: undefined }, {
      proposalId, agreementId: agreement.id, clientId, engagementId, fee: agreement.agreedFee.toFixed(6), currency: 'QAR',
      advancePercent: agreement.advancePercent.toFixed(4), canCreate: false, canFinance: true, releaseRecorded: false, creationBlockers: [], milestones: undefined,
      engagements: [], clientName: 'Gulf Trading WLL', balanceDraftBlocker: 'VERIFY_INTERNAL_PACKAGE_PUBLICATION', balanceTrigger: null,
      advancePreparation: { state: 'OFFICIAL_INVOICE', reconciliationRequired: false, message: 'The advance invoice is POSTED. Delivery is recorded separately from posting.' },
    });
    assert.deepEqual(settlementView.milestones, proposalView.milestones);
    assert.equal(proposalView.balanceDraftBlocker, 'VERIFY_INTERNAL_PACKAGE_PUBLICATION');
    const pendingBalance = agreement.milestones.find(m => m.kind === 'BALANCE')!;
    await failure(await post(`fee-agreements/${agreement.id}/balance-invoice`, { reviewed: true }), 400, 'gate.blocked');
    assert.equal((await db.feeMilestone.findUniqueOrThrow({ where: { id: pendingBalance.id } })).invoiceId, null);
    assert.equal(await db.billingSourceAllocation.count({ where: { firmId, sourceId: pendingBalance.id } }), 0);

    assert.deepEqual(settlementView.milestones.map((m: { kind: string; state: string; invoiceId: string | null; outstanding: string }) => [m.kind, m.state, m.invoiceId, m.outstanding]),
      [['ADVANCE', 'PAID', invoiceId, '0.000000'], ['BALANCE', 'PLANNED', null, agreement.milestones.find(m => m.kind === 'BALANCE')!.amount.toFixed(6)]]);
    assert.equal((await get('finance/fee-agreements/not-a-guid')).status, 404);
    await failure(await get(`finance/fee-agreements/${randomUUID()}`), 403, 'scope.denied');
    // The reviewer reads through a firm-wide PRACTICE_POST grant; a commercial user with no finance grant is refused.
    assert.deepEqual((await server.feeSettlementPage(actor(checker), undefined)).rows, [queueRow]);
    await assert.rejects(server.feeSettlementPage(actor(colleague), undefined), uiRefused('scope.denied', 'Fee agreement unavailable.'));
    await assert.rejects(server.feeSettlementWorkspace(actor(colleague), agreement.id), uiRefused('scope.denied', 'Fee agreement unavailable.'));
    // A client-scoped finance manager sees only agreements of the clients their grants name.
    const scoped = randomUUID(), elsewhere = randomUUID(), otherClient = randomUUID();
    await db.client.create({ data: { id: otherClient, firmId, name: 'Other Client WLL' } });
    for (const [userId, email] of [[scoped, 'sami@example.test'], [elsewhere, 'lina@example.test']] as const)
      await db.user.create({ data: { id: userId, email, displayName: email, role: 'BILLING' } });
    await db.roleGrant.create({ data: { userId: scoped, capability: 'PRACTICE_MANAGE', firmId, clientId, grantedBy: fixtureUser, reason: 'client finance' } });
    await db.roleGrant.create({ data: { userId: elsewhere, capability: 'PRACTICE_MANAGE', firmId, clientId: otherClient, grantedBy: fixtureUser, reason: 'client finance' } });
    // Future grants cannot consume the 1,000-client limit or disclose the active client's agreements.
    const scheduledClients = Array.from({ length: 1_000 }, (_, index) => ({ id: randomUUID(), firmId, name: 'Scheduled ' + index }));
    await db.client.createMany({ data: scheduledClients });
    const grantedAt = new Date(Date.now() + 3_600_000);
    await db.roleGrant.createMany({ data: scheduledClients.map(c => ({ userId: scoped, firmId, clientId: c.id,
      capability: 'PRACTICE_MANAGE', grantedAt, grantedBy: fixtureUser, reason: 'Scheduled portfolio' })) });
    await db.roleGrant.create({ data: { userId: elsewhere, firmId, clientId, capability: 'PRACTICE_MANAGE',
      grantedAt, grantedBy: fixtureUser, reason: 'Scheduled client' } });
    assert.deepEqual(await server.feeSettlementPage(actor(scoped), '0'), { page: 0, hasMore: false, rows: [queueRow] });
    assert.deepEqual(await server.feeSettlementWorkspace(actor(scoped), agreement.id), settlementView);
    assert.deepEqual(await server.feeSettlementPage(actor(elsewhere), undefined), { page: 0, hasMore: false, rows: [] });
    await assert.rejects(server.feeSettlementWorkspace(actor(elsewhere), agreement.id), uiRefused('scope.denied'));
    // The same portfolio counts once its grants are effective.
    assert.equal((await db.roleGrant.updateMany({ where: { userId: scoped, grantedAt },
      data: { grantedAt: new Date(Date.now() - 60_000) } })).count, scheduledClients.length);
    await assert.rejects(server.feeSettlementPage(actor(scoped), undefined), uiRefused('scope.limit'));
    // A grant expired or revoked no longer opens the client.
    await db.roleGrant.updateMany({ where: { userId: scoped }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await assert.rejects(server.feeSettlementPage(actor(scoped), undefined), uiRefused('scope.denied'));

    // Issued vouchers, receipts and their emails are protected history, and a payment document names exactly one payment.
    await assert.rejects(db.commercialDocument.update({ where: { id: voucher.id }, data: { fileName: 'Edited.docx' } }));
    await assert.rejects(db.commercialNotification.update({ where: { id: receiptEmail.id }, data: { subject: 'Edited' } }));
    await assert.rejects(db.commercialDocument.create({ data: { ...voucher, id: randomUUID(), receiptId: null } }));
    await assert.rejects(db.commercialDocument.create({ data: { ...voucher, id: randomUUID() } }));

    await db.user.update({ where: { id: fixtureUser }, data: { role: 'APPROVER' } });
    const lifecyclePaid = await ok(await get(lifecycle));
    assert.deepEqual([lifecyclePaid.summary.stageIndex, lifecyclePaid.summary.blockedReasons], [4, []]);
    const ready = await ok(await get(readiness));
    assert.deepEqual([ready.activation.status, ready.canActivate, ready.advancePayment.status, ready.advancePayment.outstanding],
      ['READY_FOR_REVIEW', true, 'PAID', '0.000000']);
    assert.deepEqual(ready.blockers, []);
    assert.deepEqual(ready.nextActions, [{ key: 'REVIEW_ACTIVATION', label: 'Review and activate the engagement', href: `/app/engagements/${engagementId}/activation` }]);
    const eligible = await ok(await get(review));
    assert.deepEqual(eligible.blockers, []);
    assert.equal(eligible.eligible, true);
    assert.equal(eligible.commercial.offerSha256, offer);
    assert.equal(eligible.letterTerms.status, 'ACCEPTED');
    const intent = { requestId: randomUUID(), reviewBasis: eligible.reviewBasis };
    const activationPreview = (await ok(await post(`${review}/preview`, intent))).value;
    let confirm: { requestId: string; reviewBasis: string; reviewed: true; expectedRequestHash: string } = {
      ...intent, reviewed: true, expectedRequestHash: activationPreview.requestHash,
    };
    await failure(await post(review, { ...confirm, reviewed: false }), 400, 'request.invalid');
    await failure(await post(review, { ...confirm, expectedRequestHash: 'c'.repeat(64) }), 400, 'request.invalid');
    let lookup = `${review}/receipts/${intent.requestId}?requestHash=`;
    assert.deepEqual(await ok(await get(lookup + confirm.expectedRequestHash)), { found: false, receipt: null });
    const hold = await db.engagementHold.create({ data: {
      id: randomUUID(), firmId, clientId, engagementId, kind: 'RISK', reason: 'Review pending', createdAt: new Date(),
    } });
    const progressPath = `engagements/${engagementId}/progress`;
    await db.roleGrant.create({ data: {
      userId: fixtureUser, capability: 'FIELDWORK_WRITE', firmId, clientId, engagementId,
      grantedBy: fixtureUser, reason: 'audit tracker fixture',
    } });
    const lifecycleHeld = await ok(await get(lifecycle));
    assert.deepEqual((await ok(await get(progressPath))).gates, ['Open hold: Review pending']);
    assert.deepEqual(lifecycleHeld.summary.blockedReasons, ['Open hold: Review pending']);
    await db.roleGrant.update({ where: { id: detailGrant.id }, data: { revokedAt: new Date(), revokedBy: colleague } });
    const hiddenHold = await ok(await get(lifecycle));
    assert.deepEqual(hiddenHold.summary.blockedReasons, ['Some engagement readiness details are restricted to firm-wide management.']);
    assert.ok(!JSON.stringify(hiddenHold).includes('Review pending'));
    const hiddenProgress = await ok(await get(progressPath));
    assert.deepEqual(hiddenProgress.gates, [...hiddenHold.summary.blockedReasons, 'An engagement hold remains open.']);
    assert.ok(!JSON.stringify(hiddenProgress).includes('Review pending'));
    const heldReport = await ok(await get(readiness));
    assert.equal(heldReport.activation.status, 'BLOCKED');
    assert.deepEqual(heldReport.blockers, [{ code: 'ENGAGEMENT_HOLD_OPEN', label: 'Open hold: Review pending' }]);
    assert.deepEqual(heldReport.nextActions, []);
    const held = await ok(await get(review));
    assert.equal(held.eligible, false);
    assert.equal(held.blockers[0].code, 'holds.active');
    await failure(await post(review, confirm), 409, 'generation.stale');
    await failure(await post(`${review}/preview`, { ...intent, reviewBasis: held.reviewBasis }), 400, 'gate.blocked');
    assert.equal(await db.engagementActivation.count({ where: { engagementId } }), 0);
    const shell = await ok(await get(`engagements/${engagementId}?holdPage=0&holdPageSize=10`));
    assert.equal(shell.canActivate, true);
    assert.deepEqual(shell.holdMetrics, { total: 1, active: 1, released: 0 });
    assert.equal(shell.holds[0].id, hold.id);
    await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
    if (process.env['RUN_ACTIVATION_BROWSER'] === '1') {
      // Both Angular builds share a separate listener so their reads do not consume the API fixture's IP quota.
      const browser = await listen();
      try {
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
            env: { ...process.env, ACTIVATION_FIXTURE_ORIGIN: browser.origin, ACTIVATION_FIXTURE_ID: engagementId, ACTIVATION_CLIENT_ID: clientId }, stdio: 'inherit',
          });
          child.once('error', reject);
          child.once('exit', code => code === 0 ? done() : reject(new Error('Activation browser verification failed')));
        });
      } finally { await browser.application.close(); }
      const row = await db.engagementActivation.findUniqueOrThrow({ where: { engagementId } });
      confirm = { ...confirm, requestId: row.requestId, expectedRequestHash: row.requestHash };
      lookup = `${review}/receipts/${row.requestId}?requestHash=`;
    }
    const [activationFirst, activationReplay] = await Promise.all([post(review, confirm).then(r => ok(r)), post(review, confirm).then(r => ok(r))]);
    assert.deepEqual(activationFirst, activationReplay);
    assert.equal(activationFirst.value.requestHash, confirm.expectedRequestHash);
    assert.equal(activationFirst.value.resultGeneration, '3');
    assert.deepEqual(await ok(await get(lookup + confirm.expectedRequestHash)), { found: true, receipt: activationFirst.value });
    await failure(await get(lookup + 'd'.repeat(64)), 409, 'idempotency.conflict');
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'ENGAGEMENT_DIRECTORY_CREATED' } }), 1);
    assert.equal(await db.engagementDirectoryCategory.count({ where: { engagementId } }), 5);
    const initialPlanning = await ok(await get(lifecycle));
    assert.deepEqual([initialPlanning.summary.stageIndex, initialPlanning.summary.canonicalStage,
      initialPlanning.summary.isArchived, initialPlanning.summary.blockedReasons],
      [5, 'PORTAL_ACTIVE_PLANNING', false, ['Some engagement readiness details are restricted to firm-wide management.']]);
    const planningGrant = await db.roleGrant.create({ data: {
      userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'stage 5 lifecycle fixture',
    } });
    const planningDetails = await ok(await get(lifecycle));
    assert.deepEqual([planningDetails.summary.blockedReasons, planningDetails.summary.deepLink],
      [['Trial balance intake and acceptance required', 'Materiality calculation and formal Partner planning approval required'],
        `/app/engagements/${engagementId}/audit-plan`]);
    // The retained upload exists, but the worker has not accepted a source and no Partner
    // has approved current planning. Neither the upload nor its parsing advances the stage.
    const queuedDocument = await db.document.create({ data: {
      engagementId, key: `fixture/${engagementId}/pending-trial-balance.csv`, sha256: 'd'.repeat(64), filename: 'pending-trial-balance.csv',
    } });
    const pendingImport = await db.tbImport.create({ data: {
      firmId, clientId, engagementId, documentId: queuedDocument.id, sha256: queuedDocument.sha256, status: 'QUEUED',
    } });
    const queuedPlanning = await ok(await get(lifecycle));
    assert.deepEqual(queuedPlanning.summary, planningDetails.summary);
    await db.tbImport.update({ where: { id: pendingImport.id }, data: { status: 'PARSING' } });
    assert.deepEqual((await ok(await get(lifecycle))).summary, planningDetails.summary);
    const progress = await ok(await get(progressPath));
    assert.deepEqual([progress.phase, progress.stageIndex, progress.gates, progress.nextActionLink, progress.gateOpen],
      ['Audit planning', 5, planningDetails.summary.blockedReasons, planningDetails.summary.deepLink, true]);
    await db.tbImport.update({ where: { id: pendingImport.id }, data: { status: 'FAILED' } });
    // After the first trial balance the stage stays readable: the plan gate says what is still open.
    const afterImport = await ok(await get(lifecycle));
    assert.deepEqual([afterImport.summary.stageIndex, afterImport.summary.blockedReasons.length > 0, afterImport.summary.deepLink],
      [5, true, `/app/engagements/${engagementId}/audit-plan`]);
    const importProgress = await ok(await get(progressPath));
    assert.deepEqual([importProgress.phase, importProgress.stageIndex, importProgress.gates], ['Audit planning', 5, afterImport.summary.blockedReasons]);
    // Restore the synthetic pending import so the later recall test depends on payment, not on an unrelated import.
    await db.tbImport.update({ where: { id: pendingImport.id }, data: { status: 'PARSING' } });

    // A separate listener keeps these accounting requests out of the finance fixture's IP quota.
    // Use real staff sessions and the ordinary importer/independent reviewer commands.
    const sourceApi5 = await listen();
    try {
      const scope5 = { firmId, clientId, engagementId };
      const importer5 = randomUUID(), reviewer5 = randomUUID();
      await db.user.createMany({ data: [
        { id: importer5, email: 'lifecycle-tb-preparer@example.test', role: 'PREPARER' },
        { id: reviewer5, email: 'lifecycle-tb-reviewer@example.test', role: 'REVIEWER' },
      ] });
      await db.membership.createMany({ data: [
        { ...scope5, userId: importer5, role: 'PREPARER' },
        { ...scope5, userId: reviewer5, role: 'REVIEWER' },
      ] });
      const grant5 = { ...scope5, grantedBy: fixtureUser, reason: 'Synthetic lifecycle trial balance' };
      await db.roleGrant.createMany({ data: [
        { ...grant5, userId: importer5, capability: 'ENGAGEMENT_READ' },
        { ...grant5, engagementId: null, userId: importer5, capability: 'FIELDWORK_WRITE' },
        { ...grant5, userId: reviewer5, capability: 'ENGAGEMENT_READ' },
        { ...grant5, userId: reviewer5, capability: 'FIELDWORK_FINALIZE' },
      ] });
      const staff5 = async (userId: string) => {
        const { sessionToken } = await server.createStaffSession(userId);
        const xsrf = server.staffXsrfToken(sessionToken);
        return { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + xsrf, 'x-xsrf-token': xsrf };
      };
      const importing5 = await staff5(importer5), reviewing5 = await staff5(reviewer5);
      const read5 = (path: string, headers: Record<string, string> = { cookie }) =>
        fetch(sourceApi5.origin + '/api/ui/' + path, { headers });
      const write5 = (path: string, data: object, headers: Record<string, string>) =>
        fetch(sourceApi5.origin + '/api/ui/' + path, { method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(data) });
      const dates5 = await db.engagement.findUniqueOrThrow({ where: { id: engagementId },
        select: { periodStart: true, periodEnd: true, currency: true } });
      assert.ok(dates5.periodStart && dates5.periodEnd);
      const start5 = dates5.periodStart.toISOString().slice(0, 10), end5 = dates5.periodEnd.toISOString().slice(0, 10);
      const periodCode5 = 'STAGE5-EXTERNAL';
      const { id: periodId5 } = await ok(await write5('accounting/clients/' + clientId + '/periods',
        { code: periodCode5, start: start5, end: end5, currency: dates5.currency, basis: 'STATUTORY', reviewed: true }, importing5));
      const retainedPeriod5 = await db.clientReportingPeriod.findUniqueOrThrow({ where: { id: periodId5 } });
      assert.deepEqual([retainedPeriod5.status, retainedPeriod5.revision], ['DRAFT', 1n]);
      const csv5 = [
        'PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode',
        `${periodCode5},HQ,001,Cash,123.000001,${dates5.currency},`,
        `${periodCode5},HQ,002,Capital,-123.000001,${dates5.currency},`,
      ].join('\n');
      const upload5 = (action: 'preview' | 'import', proof?: { revision: string; fileSha256: string }) => {
        const form = new FormData();
        form.set('file', new Blob([csv5], { type: 'text/csv' }), 'stage-five.csv');
        if (proof) {
          form.set('reviewed', 'true');
          form.set('revision', proof.revision);
          form.set('fileSha256', proof.fileSha256);
        }
        return fetch(sourceApi5.origin + '/api/ui/engagements/' + engagementId + '/tb-intake/' + action,
          { method: 'POST', headers: importing5, body: form });
      };
      const preview5 = (await ok(await upload5('preview'))).value;
      assert.equal(preview5.canImport, true);
      const imported5 = (await ok(await upload5('import', preview5))).value.periods;
      assert.equal(imported5.length, 1);
      const datasetId5: string = imported5[0].datasetId;
      assert.ok(datasetId5);
      await server.validatePendingPeriods();
      const acceptance5 = 'datasets/' + datasetId5 + '/source/acceptance';
      const candidate5 = await ok(await read5(acceptance5, reviewing5));
      assert.deepEqual([candidate5.periodId, candidate5.importState, candidate5.validationStatus, candidate5.balanced, candidate5.receipt, candidate5.canAccept],
        [periodId5, 'SEALED', 'Accepted', true, null, true]);
      const pending5 = await ok(await read5(lifecycle));
      assert.equal(pending5.summary.stageIndex, 5);
      assert.ok(pending5.summary.blockedReasons.includes('Trial balance intake and acceptance required'));
      const assent5 = { revision: candidate5.revision, evidenceReference: 'Synthetic independent review 5', reviewed: true };
      const accepted5: string = (await ok(await write5(acceptance5, assent5, reviewing5))).value;
      const receipt5 = await db.periodSourceDecision.findUniqueOrThrow({ where: { id: accepted5 } });
      assert.deepEqual([receipt5.datasetId, receipt5.periodId, receipt5.sourceIdentityHash, receipt5.acceptedByUserId],
        [datasetId5, periodId5, candidate5.sourceHash, reviewer5]);
      const ready5 = await ok(await read5(lifecycle));
      assert.deepEqual([ready5.summary.stageIndex, ready5.summary.canonicalStage, ready5.summary.blockedReasons, ready5.summary.deepLink],
        [5, 'PORTAL_ACTIVE_PLANNING', ['Materiality calculation and formal Partner planning approval required'], planningDetails.summary.deepLink]);
      assert.equal(JSON.stringify(ready5).includes(datasetId5), false);
      assert.equal(JSON.stringify(ready5).includes(accepted5), false);
      assert.equal(await db.materialityAssessment.count({ where: scope5 }), 0);
      assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'ACTIVATE_PORTAL' } }), 1);
      assert.deepEqual(await db.clientReportingPeriod.findUniqueOrThrow({ where: { id: periodId5 } }), retainedPeriod5);
    } finally {
      await sourceApi5.application.close();
    }

    await db.roleGrant.update({ where: { id: planningGrant.id }, data: { revokedAt: new Date(), revokedBy: colleague } });
    const restrictedProgress = await ok(await get(progressPath));
    assert.deepEqual([restrictedProgress.gates, restrictedProgress.nextActionLink],
      [initialPlanning.summary.blockedReasons, `/app/engagements/${engagementId}`]);
    const activeReport = await ok(await get(readiness));
    assert.deepEqual([activeReport.activation.status, activeReport.canActivate, activeReport.nextActions], ['ACTIVE', false, []]);
    const activated = await ok(await get(review));
    assert.equal(activated.status, 'Active');
    assert.equal(activated.activation.id, activationFirst.value.id);
    assert.equal(activated.eligible, false);
    assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'ACTIVATE_PORTAL' } }), 1);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'LIFECYCLE_ACTIVATE_PORTAL' } }), 1);
    assert.equal(await db.clientPortalIntent.count({ where: { firmId, clientId, activatedEngagementId: engagementId, state: 'READY_TO_INVITE' } }), 1);
    const clientProfile = (await ok(await get(`clients/${clientId}`))).portalIntent;
    assert.deepEqual([clientProfile.state, clientProfile.contactHasClientAccess], ['INVITED', true]);
    // The activation opened the recipient's login. A place for another year, or one that is not open yet, is not operational access.
    const portal = await db.portalUser.update({ where: { email: clientProfile.recipientEmail }, data: { mustChangePassword: false } });
    const access = { firmId, clientId, portalUserId: portal.id };
    const staged = await db.portalMembership.update({ where: { portalUserId_engagementId: { portalUserId: portal.id, engagementId } }, data: { advanceClearedAt: null } });
    await db.portalMembership.create({ data: { ...access, engagementId: engagement, advanceClearedAt: new Date() } });
    const join = (userId: string, id: string) => server.authorizeRealtimeJoin(
      { kind: 'portal', userId }, { engagementId: id, resource: { type: 'engagement' } },
    );
    const deniedUpload = /Portal uploads are not available for this engagement/;
    const deniedInvite = /Portal credentials are invalid or expired/;
    const deniedJoin = /Realtime room access denied/;
    await assert.rejects(server.assertPortalUploadAllowed(portal.id, engagement), deniedUpload);
    await assert.rejects(join(portal.id, engagement), deniedJoin);
    const portalStatus = async () => (await ok(await get(`clients/${clientId}`))).portalIntent;
    assert.equal((await portalStatus()).contactHasClientAccess, false);
    await assert.rejects(server.issuePortalInvitation(staged.id), /Portal credentials are invalid or expired/);
    await assert.rejects(server.assertPortalUploadAllowed(portal.id, engagementId), /Portal uploads are not available for this engagement/);
    assert.equal(await db.portalCredentialToken.count({ where: { portalMembershipId: staged.id } }), 0);
    await db.portalMembership.update({ where: { id: staged.id }, data: { advanceClearedAt: new Date(Date.now() + 60_000) } });
    assert.equal((await portalStatus()).contactHasClientAccess, false);
    await assert.rejects(server.issuePortalInvitation(staged.id), /Portal credentials are invalid or expired/);
    await assert.rejects(server.assertPortalUploadAllowed(portal.id, engagementId), /Portal uploads are not available/);
    await db.portalMembership.update({ where: { id: staged.id }, data: { advanceClearedAt: new Date() } });
    const invited = await portalStatus();
    assert.deepEqual([invited.state, invited.contactHasClientAccess], ['INVITED', true]);
    await server.assertPortalUploadAllowed(portal.id, engagementId);
    // Staff credentials alone never grant the client finance view. An unpaid sibling does not widen it.
    const portalGet = (token: string, path = '/api/ui/portal/finance') => fetch(origin + path, {
      headers: { cookie: 'auditsphere_portal_session=' + token },
    });
    await failure(await get('portal/finance'), 401, 'session.unavailable');
    let releasedFinanceCsrf = '';
    let parkedPbcClient: { sessionToken: string; csrfToken: string } | undefined;
    const primaryRequests192:string[]=[];
    const simulationPolicy262 = randomUUID();
    let closedPrimaryRequest192: string | undefined;
    const openFinance = async (membershipId: string) => {
      const invitation = await server.issuePortalInvitation(membershipId);
      const pending = await server.redeemPortalInvitation(invitation.token);
      await failure(await portalGet(pending.sessionToken), 401, 'session.unavailable');
      const ready = await finishPortalSignIn(server, pending, randomBytes(20).toString('hex') + 'Tt3');
      if(membershipId===staged.id) {
        // 171: only genuine rotated local account in exact activated paid scope.
        const sourceTerms='/api/ui/portal/first-sign-in',sourceActivity='/api/ui/portal/activity';
        const text='Synthetic plain-text local portal terms for test 171.';
        const digest=createHash('sha256').update(text,'utf8').digest('hex');
        const termEnv={WEB_ORIGIN:origin,NATIVE_PORTAL_TERMS_VERSION:'SYN-171',NATIVE_PORTAL_TERMS_TEXT:text,NATIVE_PORTAL_TERMS_SHA256:digest};
        const originalEnv=Object.fromEntries(Object.keys(termEnv).map(key=>[key,process.env[key]]));
        Object.assign(process.env,termEnv);
        try {
          const readyCookie='auditsphere_portal_session='+ready.sessionToken;
          const csrfCookie='auditsphere_portal_csrf='+ready.csrfToken;
          const consent=(body:object,csrf=ready.csrfToken)=>fetch(origin+sourceTerms,{
            method:'POST',headers:{origin,cookie:readyCookie+'; '+csrfCookie,'x-csrf-token':csrf,'content-type':'application/json'},
            body:JSON.stringify(body),
          });
          await failure(await portalGet(pending.sessionToken,sourceTerms),401,'session.unavailable');
          const state=await ok(await portalGet(ready.sessionToken,sourceTerms));
          assert.deepEqual(state,{available:true,completed:false,termsVersion:'SYN-171',termsDigest:digest,termsText:text});
          await failure(await portalGet(ready.sessionToken,sourceActivity),403,'scope.denied');
          await failure(await portalGet(ready.sessionToken,sourceActivity+'?cursor=invalid'),400,'request.invalid');
          await failure(await consent({acknowledged:true,termsDigest:'0'.repeat(64)}),409,'revision.stale');
          await failure(await consent({acknowledged:false,termsDigest:digest}),400,'request.invalid');
          const noCsrf=await consent({acknowledged:true,termsDigest:digest},'');
          assert.ok([401,403].includes(noCsrf.status),await noCsrf.clone().text());
          if(process.env['RUN_NATIVE_PORTAL_ACCOUNT_BROWSER']==='1') {
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                env:{...process.env,NATIVE_PORTAL_ACCOUNT_ORIGIN:origin,NATIVE_PORTAL_ACCOUNT_SESSION_COOKIE:readyCookie,
                  NATIVE_PORTAL_ACCOUNT_CSRF_COOKIE:csrfCookie,NATIVE_PORTAL_ACCOUNT_TERMS_DIGEST:digest,
                  NATIVE_PORTAL_ACCOUNT_EXPECTED_EVENT:'Invoice posted'},stdio:'inherit',
              });
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native portal account browser verification failed.')));
            });
          } else {
            assert.deepEqual(await ok(await consent({acknowledged:true,termsDigest:digest})),{value:true});
          }
          assert.deepEqual(await ok(await consent({acknowledged:true,termsDigest:digest})),{value:true});
          const activity=await ok(await portalGet(ready.sessionToken,sourceActivity));
          assert.equal(activity.nativeFinanceActivityOnly,true);
          assert.ok(activity.items.some((item:{kind:string;targetId:string})=>item.kind==='INVOICE_POSTED'&&item.targetId===invoiceId));
          assert.ok(activity.items.some((item:{kind:string;targetId:string})=>item.kind==='PAYMENT_RECEIPT'&&item.targetId===first.id));
          assert.ok(activity.items.some((item:{kind:string;targetId:string})=>item.kind==='PAYMENT_RECEIPT'&&item.targetId===paid.id));
          assert.ok(activity.items.every((item:{actorLabel:unknown})=>item.actorLabel===null));
          const retained=await ok(await portalGet(ready.sessionToken,sourceTerms));
          assert.deepEqual(retained,{...state,available:false,completed:true});
          const rotation=await db.nativePortalPasswordRotation.findUniqueOrThrow({where:{portalUserId:portal.id}});
          assert.equal(rotation.portalUserId,portal.id);
          const receipt=await db.portalFirstSignInReceipt.findFirstOrThrow({where:{portalUserId:portal.id}});
          const saved=await db.nativePortalTermsConsent.findFirstOrThrow({where:{portalUserId:portal.id}});
          assert.deepEqual([receipt.identityPath,receipt.membershipId,saved.termsDigest],['UNOBSERVED',staged.id,digest]);
          assert.equal(await db.nativePortalTermsConsent.count({where:{portalUserId:portal.id}}),1);
          // Execute only during the real original primary member's current activated window.
          assert.equal(membershipId,staged.id);
          const scope192={firmId,clientId,engagementId};
          const primary192=await db.clientContact.findFirstOrThrow({where:{firmId,clientId,clientPrimary:true,isActive:true,
            AND:[{OR:[{validFrom:null},{validFrom:{lte:new Date()}}]},{OR:[{validTo:null},{validTo:{gte:new Date()}}]}]}});
          const intent192=await db.clientPortalIntent.findUniqueOrThrow({where:{activatedEngagementId:engagementId}});
          assert.deepEqual([primary192.id,primary192.email.toLowerCase(),intent192.activatedEngagementId,intent192.state],
            [intent192.clientContactId,portal.email.toLowerCase(),engagementId,'READY_TO_INVITE']);
          const member192=await db.portalMembership.findUniqueOrThrow({where:{id:staged.id}});
          assert.deepEqual([member192.portalUserId,member192.releasedAt,member192.revokedAt],[portal.id,null,null]);
          assert.ok(member192.advanceClearedAt);
          const syntheticDelegate192=await db.portalUser.create({data:{email:'synthetic-delegate-'+randomUUID()+'@example.test'}});
          const target192=await db.portalMembership.create({data:{...scope192,portalUserId:syntheticDelegate192.id,
            advanceClearedAt:new Date()}});
          const invite192=await server.issuePortalInvitation(target192.id);
          const pending192=await server.redeemPortalInvitation(invite192.token);
          const targetSession192=await finishPortalSignIn(server,pending192,randomBytes(20).toString('hex')+'Tt4');
          const makerId192=randomUUID(), reviewerId192=randomUUID();
          await db.user.createMany({data:[
            {id:makerId192,email:'pbc-del-maker-'+makerId192+'@example.test',role:'PREPARER'},
            {id:reviewerId192,email:'pbc-del-reviewer-'+reviewerId192+'@example.test',role:'REVIEWER'},
          ]});
          await db.membership.createMany({data:[
            {...scope192,userId:makerId192,role:'PREPARER'},
            {...scope192,userId:reviewerId192,role:'REVIEWER'},
          ]});
          const grants192=await Promise.all([
            {userId:makerId192,capability:'ENGAGEMENT_READ'},
            {userId:makerId192,capability:'FIELDWORK_WRITE'},
            {userId:reviewerId192,capability:'ENGAGEMENT_READ'},
            {userId:reviewerId192,capability:'FIELDWORK_WRITE'},
            {userId:reviewerId192,capability:'REVIEW_RESOLVE'},
            {userId:reviewerId192,capability:'NATIVE_PBC_PUBLISH'},
            {userId:reviewerId192,capability:'NATIVE_PBC_DELEGATION_APPROVE'},
          ].map(x=>db.roleGrant.create({data:{...scope192,...x,grantedBy:fixtureUser}})));
          const session192=async(userId:string)=>{
            const {sessionToken}=await server.createStaffSession(userId);
            const csrf=server.staffXsrfToken(sessionToken);
            return {cookie:'auditsphere_session='+sessionToken+'; XSRF-TOKEN='+csrf,'x-xsrf-token':csrf};
          };
          const prevDelegation192=process.env.NATIVE_PBC_TEXT_DELEGATION_ENABLED;
          process.env.NATIVE_PBC_TEXT_DELEGATION_ENABLED='true';
          try {
            const maker192=await session192(makerId192), reviewer192=await session192(reviewerId192);
            await withPbcDraftListener(async origin192=>{
              const client192=(s:{sessionToken:string;csrfToken:string})=>({
                cookie:'auditsphere_portal_session='+s.sessionToken+'; auditsphere_portal_csrf='+s.csrfToken,
                'x-csrf-token':s.csrfToken,origin:origin192,
              });
              const owner192=client192(ready), delegate192=client192(targetSession192);
              const wire192=(path:string,auth:Record<string,string>,body?:object)=>fetch(origin192+'/api/ui'+path,{
                method:body===undefined?'GET':'POST',headers:{...auth,...(body===undefined?{}:{'content-type':'application/json'})},
                ...(body===undefined?{}:{body:JSON.stringify(body)}),
              });
              assert.deepEqual(await ok(await wire192('/portal/first-sign-in',delegate192,{acknowledged:true,termsDigest:digest})),{value:true});
              const targetTerms192=await db.portalFirstSignInReceipt.findFirstOrThrow({where:{portalUserId:syntheticDelegate192.id}});
              assert.deepEqual([targetTerms192.membershipId,targetTerms192.engagementId,targetTerms192.identityPath],
                [target192.id,engagementId,'UNOBSERVED']);
              const finance192=()=>wire192('/portal/finance',delegate192).then(ok).then(x=>x.agreements);
              const initialFinance192=await finance192();
              assert.ok(initialFinance192.some((x:{engagementId:string})=>x.engagementId===engagementId));
              const initialOutbox192=await db.outboxEvent.count({where:scope192});
              const fields192={description:'Private synthetic owner request; not disclosed to the delegate.',
                clientOwnerId:portal.id,membershipId:staged.id,reviewerId:reviewerId192,
                dueDate:new Date(Date.now()+86400000*10).toISOString().slice(0,10),requestedFormat:'Text only'};
              const staffRoot192='/engagements/'+engagementId;
              const prepareReviewed192=async(path:string,auth:Record<string,string>,body:object)=>{
                const draft={...body,requestId:randomUUID(),reviewed:false};
                const preview=(await ok(await wire192(path,auth,draft))).value;
                assert.equal(preview.canProceed,true);
                return {...draft,reviewed:true,reviewBasis:preview.reviewBasis,expectedRequestHash:preview.requestHash};
              };
              const propose192=staffRoot192+'/native-shared-pbc-proposals';
              const proposal192=(await ok(await wire192(propose192,maker192,
                await prepareReviewed192(propose192+'/preview',maker192,fields192)))).value;
              const published192=(await ok(await wire192(staffRoot192+'/pbc',reviewer192,
                await prepareReviewed192(staffRoot192+'/native-shared-pbc-publication/preview',reviewer192,
                  {...fields192,proposalId:proposal192})))).value as string;
              const clientPath192='/portal/requests/'+published192;
              assert.equal((await ok(await wire192(clientPath192,owner192))).objective,fields192.description);
              await failure(await wire192(clientPath192,delegate192),403,'scope.denied');
              const permitPath192=(id:string)=>'/pbc-requests/'+id+'/native-delegation-permits';
              const summary192='Reviewed delegated text says where to find the reference, and nothing else.';
              const permitBody192=await prepareReviewed192(permitPath192(published192)+'/preview',reviewer192,
                {membershipId:target192.id,summary:summary192});
              const denyAltered192=await wire192(permitPath192(published192),reviewer192,{...permitBody192,summary:'Not reviewed.'});
              assert.equal(denyAltered192.status,409);
              const permit192=(await ok(await wire192(permitPath192(published192),reviewer192,permitBody192))).value as string;
              assert.match(permit192,/^[a-f0-9-]{36}$/);
              const readReceipt192=(root:string,body:{requestId:string;expectedRequestHash:string},auth:Record<string,string>)=>
                wire192(root+'/receipts/'+body.requestId+'?requestHash='+body.expectedRequestHash,auth).then(ok);
              const approvedPermit192=await readReceipt192(permitPath192(published192),permitBody192,reviewer192);
              assert.deepEqual([approvedPermit192.found,approvedPermit192.receipt.permitId],[true,permit192]);
              // Staff approval alone is not a client disclosure.
              await failure(await wire192(clientPath192,delegate192),403,'scope.denied');
              const grantPath192=clientPath192+'/delegations';
              const add192={userId:syntheticDelegate192.id,permitId:permit192};
              await failure(await wire192(grantPath192,owner192,add192),400,'request.invalid');
              const grant192=await prepareReviewed192(grantPath192+'/preview',owner192,add192);
              await failure(await wire192(grantPath192,delegate192,grant192),403,'scope.denied');
              const delegated192=(await ok(await wire192(grantPath192,owner192,grant192))).value as string;
              assert.match(delegated192,/^[a-f0-9-]{36}$/);
              assert.deepEqual(await ok(await wire192(grantPath192,owner192,grant192)),{value:delegated192});
              const grantReceipt192=await readReceipt192(grantPath192,grant192,owner192);
              assert.deepEqual([grantReceipt192.found,grantReceipt192.receipt.delegationId],[true,delegated192]);
              assert.deepEqual(await ok(await wire192(clientPath192,delegate192)),
                {nativeTextDelegatedSummaryOnly:true,id:published192,summary:summary192,dueDate:fields192.dueDate});
              for(const suffix of ['/history','/reply-receipts/'+randomUUID()])
                await failure(await wire192(clientPath192+suffix,delegate192),403,'scope.denied');
              const delegateHistory192=await wire192(clientPath192+'/reply/preview',delegate192,
                {requestId:randomUUID(),body:'Attempt forbidden delegate reply.',expectedConversationRevision:'0',reviewed:false});
              assert.equal(delegateHistory192.status,403);
              await failure(await wire192(clientPath192+'/uploads',delegate192,{fileName:'not-accessible.pdf',
                contentType:'application/pdf',byteCount:'1',sha256:'a'.repeat(64),requestId:randomUUID()}),403,'scope.denied');
              assert.deepEqual(await finance192(),initialFinance192);
              assert.deepEqual(await db.portalMembership.findUniqueOrThrow({where:{id:target192.id}}),target192);
              assert.deepEqual(await db.portalFirstSignInReceipt.findFirstOrThrow({where:{portalUserId:syntheticDelegate192.id}}),targetTerms192);

              const revokePath192=grantPath192+'/'+delegated192+'/revoke';
              const revoke192=await prepareReviewed192(revokePath192+'/preview',owner192,{});
              await failure(await wire192(revokePath192,delegate192,revoke192),403,'scope.denied');
              assert.deepEqual(await ok(await wire192(revokePath192,owner192,revoke192)),{value:true});
              assert.deepEqual(await ok(await wire192(revokePath192,owner192,revoke192)),{value:true});
              const revoked192=await readReceipt192(grantPath192,revoke192,owner192);
              assert.deepEqual([revoked192.found,revoked192.receipt.delegationId],[true,delegated192]);
              await failure(await wire192(clientPath192,delegate192),403,'scope.denied');
              assert.equal((await ok(await wire192(clientPath192,owner192))).objective,fields192.description);
              assert.deepEqual(await finance192(),initialFinance192);
              assert.deepEqual(await db.portalMembership.findUniqueOrThrow({where:{id:target192.id}}),target192);
              assert.deepEqual(await db.portalFirstSignInReceipt.findFirstOrThrow({where:{portalUserId:syntheticDelegate192.id}}),targetTerms192);
              assert.equal(await db.nativePbcDelegationPermit.count({where:{id:permit192}}),1);
              assert.equal(await db.nativePbcTextDelegation.count({where:{id:delegated192}}),1);
              assert.equal(await db.nativePbcTextDelegationRevocation.count({where:{delegationId:delegated192}}),1);
              if(process.env['RUN_NATIVE_PORTAL_PBC_DELEGATION_BROWSER']==='1'){
                const bFields192={...fields192,description:'Separate private synthetic owner request for the delegation browser.'};
                const bp192=(await ok(await wire192(propose192,maker192,
                  await prepareReviewed192(propose192+'/preview',maker192,bFields192)))).value;
                const bRequest192=(await ok(await wire192(staffRoot192+'/pbc',reviewer192,
                  await prepareReviewed192(staffRoot192+'/native-shared-pbc-publication/preview',reviewer192,
                    {...bFields192,proposalId:bp192})))).value;
                await new Promise<void>((done,reject)=>{
                  const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                    env:{...process.env,NATIVE_PORTAL_PBC_DELEGATION_ORIGIN:origin192,NATIVE_PORTAL_PBC_DELEGATION_ENGAGEMENT_ID:engagementId,
                      NATIVE_PORTAL_PBC_DELEGATION_PBC_REQUEST_ID:bRequest192,NATIVE_PORTAL_PBC_DELEGATION_STAFF_COOKIE:reviewer192.cookie,
                      NATIVE_PORTAL_PBC_DELEGATION_OWNER_COOKIE:owner192.cookie,NATIVE_PORTAL_PBC_DELEGATION_DELEGATE_COOKIE:delegate192.cookie,
                      NATIVE_PORTAL_PBC_DELEGATION_DELEGATE_MEMBERSHIP_ID:target192.id,NATIVE_PORTAL_PBC_DELEGATION_DELEGATE_USER_ID:syntheticDelegate192.id},
                    stdio:'inherit',
                  });
                  child.once('error',reject);
                  child.once('exit',code=>code===0?done():reject(new Error('Native text-delegation browser verification failed.')));
                });
                primaryRequests192.push(bRequest192);
              }
              assert.equal(await db.outboxEvent.count({where:scope192}),initialOutbox192);
              primaryRequests192.push(published192);
              closedPrimaryRequest192=published192;
            });
          } finally {
            if(prevDelegation192===undefined) delete process.env.NATIVE_PBC_TEXT_DELEGATION_ENABLED;
            else process.env.NATIVE_PBC_TEXT_DELEGATION_ENABLED=prevDelegation192;
            await db.roleGrant.updateMany({where:{id:{in:grants192.map(row=>row.id)}},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            // Remove only this test-created secondary membership from later roster assumptions.
            await db.portalMembership.update({where:{id:target192.id},data:{releasedAt:new Date()}});
          }

        } finally {
          for(const [key,value] of Object.entries(originalEnv)) {
            if(value===undefined) delete process.env[key];
            else process.env[key]=value;
          }
        }
      }
      if (membershipId !== staged.id) parkedPbcClient = { sessionToken: ready.sessionToken, csrfToken: ready.csrfToken };
      else releasedFinanceCsrf = ready.csrfToken;
      return ready.sessionToken;
    };
    const clientToken = await openFinance(staged.id);
    const clientFinance = await ok(await portalGet(clientToken));
    assert.equal(clientFinance.agreements.length, 1);
    const bill = clientFinance.agreements[0];
    assert.deepEqual([bill.agreementId, bill.engagementId, bill.agreedFee, bill.outstandingBalance],
      [agreement.id, engagementId, '20000.000000', '10000.000000']);
    assert.equal(bill.invoices.length, 1);
    const advanceView = bill.invoices[0];
    assert.deepEqual([advanceView.invoiceId, advanceView.cashApplied, advanceView.outstandingAmount, advanceView.collectionStatus, advanceView.agingStatus],
      [invoiceId, '10000.000000', '0.000000', 'PAID', 'SETTLED']);
    const download = '/api/commercial/documents/' + settlement.id + '/download';
    assert.deepEqual(bill.receipts.map((r: { receiptId: string; appliedAmount: string; downloadUrl: string }) =>
      [r.receiptId, r.appliedAmount, r.downloadUrl]), [[paid.id, '0.010000', download], [first.id, '9999.990000', download]]);
    const receiptsPath = '/api/ui/portal/finance/agreements/' + agreement.id + '/receipts?pageSize=1';
    const { advanceClearedAt } = await db.portalMembership.findUniqueOrThrow({ where: { id: staged.id } });
    await db.portalMembership.update({ where: { id: staged.id }, data: { advanceClearedAt: new Date(Date.now() + 60_000) } });
    await failure(await portalGet(clientToken, receiptsPath), 403, 'scope.denied');
    await db.portalMembership.update({ where: { id: staged.id }, data: { advanceClearedAt } });
    const newest = await ok(await portalGet(clientToken, receiptsPath));
    assert.equal(newest.hasMore, true);
    assert.deepEqual(newest.receipts, [bill.receipts[0]]);
    const older = await ok(await portalGet(clientToken, receiptsPath + '&cursor=' + newest.nextCursor));
    assert.deepEqual(older.receipts, [bill.receipts[1]]);
    assert.equal(older.nextCursor, null);
    await failure(await portalGet(clientToken, receiptsPath + '&pageSize=50'), 400, 'request.invalid');
    await failure(await portalGet(clientToken, receiptsPath.replace(agreement.id, randomUUID()) + '&cursor=' + newest.nextCursor), 400, 'request.invalid');
    await failure(await portalGet(clientToken, receiptsPath.replace(agreement.id, randomUUID())), 403, 'scope.denied');
    const receiptFile = await portalGet(clientToken, download);
    assert.equal(receiptFile.status, 200);
    assert.equal(receiptFile.headers.get('cache-control'), 'no-store');
    assert.equal(sha256(new Uint8Array(await receiptFile.arrayBuffer())), settlement.sha256Hex);
    await failure(await portalGet(clientToken, download.replace(settlement.id, voucher.id)), 403, 'scope.denied');
    await db.portalMembership.update({ where: { id: staged.id }, data: { releasedAt: new Date() } });
    assert.equal((await portalStatus()).contactHasClientAccess, false);
    await assert.rejects(server.assertPortalUploadAllowed(portal.id, engagementId), /Portal uploads are not available for this engagement/);
    assert.deepEqual((await ok(await portalGet(clientToken))).agreements, []);
    await failure(await portalGet(clientToken, download), 403, 'scope.denied');
    if(closedPrimaryRequest192) {
      const releaseEnv192={NATIVE_PBC_TEXT_DELEGATION_ENABLED:'true',
        NATIVE_PORTAL_TERMS_VERSION:'SYN-171',NATIVE_PORTAL_TERMS_TEXT:'Synthetic plain-text local portal terms for test 171.',
        NATIVE_PORTAL_TERMS_SHA256:createHash('sha256').update('Synthetic plain-text local portal terms for test 171.').digest('hex')};
      const previous192=Object.fromEntries(Object.keys(releaseEnv192).map(key=>[key,process.env[key]]));
      Object.assign(process.env,releaseEnv192);
      try {
        await withPbcDraftListener(async closedOrigin192=>{
          const response=await fetch(closedOrigin192+'/api/ui/portal/requests/'+closedPrimaryRequest192,{
            headers:{cookie:'auditsphere_portal_session='+clientToken},
          });
          await failure(response,403,'scope.denied');
        });
      } finally {
        for(const [key,value] of Object.entries(previous192)) if(value===undefined) delete process.env[key]; else process.env[key]=value;
      }
    }

    const participant = await db.portalUser.create({ data: { email: 'accounts@gulf.example' } });
    const participantGrant = await db.portalMembership.create({ data: {
      firmId, clientId, engagementId, portalUserId: participant.id, advanceClearedAt: new Date(),
    } });
    const participantToken = await openFinance(participantGrant.id);
    // The operational grant stays open throughout the recall. Test both new and outstanding invitations.
    const liaison = await db.portalUser.create({ data: { email: 'liaison@gulf.example', mustChangePassword: false } });
    const current = await db.portalMembership.create({ data: {
      firmId, clientId, engagementId, portalUserId: liaison.id, advanceClearedAt: new Date(),
    } });
    const beforeRecall = await server.issuePortalInvitation(current.id);
    await server.assertPortalUploadAllowed(liaison.id, engagementId);
    assert.equal((await join(liaison.id, engagementId)).snapshot.engagementId, engagementId);
    // Native PBC creates an internal draft, not a sent client request.
    const pbcPreparerId = randomUUID(), pbcReviewerId = randomUUID();
    const pbcScope = { firmId, clientId, engagementId };
    await db.user.createMany({ data: [
      { id: pbcPreparerId, email: 'pbc-maker@gulf.example', displayName: 'Workflow Associate', role: 'PREPARER' },
      { id: pbcReviewerId, email: 'pbc-reviewer@gulf.example', displayName: 'PBC Reviewer', role: 'REVIEWER' },
    ] });
    await db.membership.createMany({ data: [
      { ...pbcScope, userId: pbcPreparerId, role: 'PREPARER' },
      { ...pbcScope, userId: pbcReviewerId, role: 'REVIEWER' },
    ] });
    const pbcWorkGrant = await db.roleGrant.create({ data: {
      ...pbcScope, userId: pbcPreparerId, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser,
    } });
    await db.roleGrant.createMany({ data: [
      { ...pbcScope, userId: pbcPreparerId, capability: 'ENGAGEMENT_READ', grantedBy: fixtureUser },
      { ...pbcScope, userId: pbcReviewerId, capability: 'ENGAGEMENT_READ', grantedBy: fixtureUser },
      { ...pbcScope, userId: pbcReviewerId, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser },
      { ...pbcScope, userId: pbcReviewerId, capability: 'REVIEW_RESOLVE', grantedBy: fixtureUser },
    ] });
    const issuePbcStaff = async (userId: string) => {
      const { sessionToken } = await server.createStaffSession(userId);
      const token = server.staffXsrfToken(sessionToken);
      return { cookie: `auditsphere_session=${sessionToken}; XSRF-TOKEN=${token}`, 'x-xsrf-token': token };
    };
    const pbcAuth = await issuePbcStaff(pbcPreparerId);
    const pbcReviewerAuth = await issuePbcStaff(pbcReviewerId);
    const representationPolicy192=randomUUID(),scanPolicy193=randomUUID();
    async function withPbcDraftListener<T>(inspect: (pbcOrigin: string) => Promise<T>): Promise<T> {
      class PbcDraftTestModule {}
      Module({ controllers: [NativePbcDraftUiController, StaffSessionController, server.PortalFinanceController, server.PortalPackageController, server.PortalAuthController,
        server.NativeSharedPbcStaffController, server.NativeSharedPbcPortalController,
        server.NativePbcPdfPortalController, server.NativePbcPdfTransferController, server.NativePbcPdfStaffController, server.NativePbcDelegationPermitController, server.NativePbcTextDelegationController, server.NativeVerifiedPbcTransferUiController, server.NativeSimulatedTaskApplicabilityUiController, server.NativeAuditDifferencesUiController, server.NativeDifferenceAggregateUiController, server.NativeDifferencesAreaUiController, server.NativeTbAccountSchedulesUiController, server.NativeTbSelectionReviewUiController, server.NativeTbItemLimitationUiController, server.NativeManagementLetterStaffUiController, server.NativeManagementLetterArtifactController, server.NativeManagementLetterPortalController, server.NativeBankScheduleUiController, server.NativeControlledCatalogueUiController, server.NativeBookedBankSourceUiController, server.NativeBankReconciliationUiController, server.NativeLocalTaskRemindersUiController, server.WorkflowReminderRulesUiController, server.NativeGlCutOffUiController, server.NativeRepresentationScanStaffUiController, server.NativeRepresentationScanPortalUiController, server.NativeRepresentationScanDownloadController, server.ResourcePlanningUiController, server.BudgetUiController, server.NativeRepresentationStaffUiController, server.NativeRepresentationPortalUiController, server.WorkflowTemplatesUiController,
        server.EngagementWorkflowPlanUiController, server.WorkflowTasksUiController, server.WorkflowTaskQueueUiController,
        WorkspaceUiController, server.SubsequentEventsUiController, server.OpeningBalancesUiController, server.AnalyticalPreparationUiController, server.FindingsUiController, server.ManualConfirmationsUiController, server.PhysicalCustodyUiController, server.NativeSupplementalCommandUiController, server.NativeSupplementalReviewPointOriginController, server.NativeSupplementalReviewPointController, server.NativeSupplementalReviewUiController, server.NativeInvestigationUiController, server.NativeQualitativeRiskUiController, server.PortfolioUiController, server.NativeManualNoteUiController, server.NativeVarianceUiController, server.NativeGoingConcernUiController, ...server.PERIOD_UI_CONTROLLERS, server.NativeManualResultUiController, server.NativeManualProcedureUiController, server.NativePracticeForecastUiController, server.NativeTimeUiController, server.PlanningUiController], providers: [StaffSessionGuard,{provide:server.NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY,useValue:{policyId:simulationPolicy262}}] })(PbcDraftTestModule);
      const previousFlag = process.env.WORKFLOW_EXPERIENCE_ENABLED;
      const previousPbcOrigin = process.env.WEB_ORIGIN;
      process.env.WORKFLOW_EXPERIENCE_ENABLED = 'true';
      let application: NestFastifyApplication | undefined;
      try {
        application = await NestFactory.create<NestFastifyApplication>(PbcDraftTestModule, createFastifyAdapter(), { logger: false });
        await configureHttpSecurity(application, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
        application.setGlobalPrefix('api/v1', { exclude: ['api/ui/{*splat}', 'api/pbc/uploads/{*splat}', 'api/deliverables/{*splat}', { path: 'api/representation-scans/:scanId/download', method: RequestMethod.GET }] });
        await application.listen(0, '127.0.0.1');
        const address = application.getHttpServer().address();
        assert.ok(address && typeof address === 'object');
        const scopedOrigin = `http://127.0.0.1:${address.port}`;
        process.env.WEB_ORIGIN = scopedOrigin;
        return await inspect(scopedOrigin);
      } finally {
        try { await application?.close(); } finally {
          if (previousPbcOrigin === undefined) delete process.env.WEB_ORIGIN;
          else process.env.WEB_ORIGIN = previousPbcOrigin;
          if (previousFlag === undefined) delete process.env.WORKFLOW_EXPERIENCE_ENABLED;
          else process.env.WORKFLOW_EXPERIENCE_ENABLED = previousFlag;
        }
      }
    }
    const pbcDraftUrl = (pbcOrigin: string, scopedEngagement = engagementId) =>
      `${pbcOrigin}/api/ui/engagements/${scopedEngagement}/pbc/drafts`;
    const pbcDraftGet = (pbcOrigin: string, suffix = '', auth: Record<string, string> = pbcAuth, scopedEngagement = engagementId) =>
      fetch(pbcDraftUrl(pbcOrigin, scopedEngagement) + suffix, { headers: { cookie: auth.cookie! } });
    const pbcDraftPost = (pbcOrigin: string, body: object, auth: Record<string, string> = pbcAuth) =>
      fetch(pbcDraftUrl(pbcOrigin), { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    let planningBasis160PeriodId = '';
    let simulatedRequiredTaskId = '';
    const pbcCommand = await withPbcDraftListener(async pbcOrigin => {
      const portalSnapshot = await db.portalMembership.findUniqueOrThrow({ where: { id: current.id } });
      const beforeRetained = await db.retainedPbcRequest.count({ where: pbcScope });
      const basis = await ok(await pbcDraftGet(pbcOrigin));
      assert.deepEqual([basis.engagementId, basis.periodStart, basis.periodEnd, basis.drafts],
        [engagementId, '2026-01-01', '2026-12-31', []]);
      assert.match(basis.reviewBasis, /^[0-9a-f]{64}$/);
      assert.deepEqual(basis.clientOwners.find((owner: { membershipId: string }) => owner.membershipId === current.id),
        { membershipId: current.id, id: liaison.id, email: liaison.email });
      assert.deepEqual(basis.reviewers.find((reviewer: { id: string }) => reviewer.id === pbcReviewerId),
        { id: pbcReviewerId, name: 'PBC Reviewer' });
      const command = { requestId: randomUUID(), expectedReviewBasis: basis.reviewBasis, objective: 'Prepare a synthetic audit evidence request.',
        requestedFormat: 'PDF', clientMembershipId: current.id, clientOwnerUserId: liaison.id,
        reviewerUserId: pbcReviewerId, dueDate: '2026-11-30', reviewed: true };
      await failure(await pbcDraftPost(pbcOrigin, command, { cookie: pbcAuth.cookie }), 403, 'csrf.invalid');
      await failure(await pbcDraftGet(pbcOrigin, '', pbcAuth, engagement), 403, 'scope.denied');
      await failure(await pbcDraftPost(pbcOrigin, { ...command, reviewerUserId: pbcPreparerId }), 403, 'scope.denied');
      await failure(await pbcDraftPost(pbcOrigin, { ...command, clientMembershipId: participantGrant.id }), 403, 'scope.denied');
      await failure(await pbcDraftPost(pbcOrigin, { ...command, expectedReviewBasis: 'f'.repeat(64) }), 409, 'revision.stale');
      await failure(await pbcDraftPost(pbcOrigin, { ...command, firmOwnerUserId: pbcReviewerId }), 400, 'request.invalid');
      assert.deepEqual(await ok(await pbcDraftGet(pbcOrigin, '/requests/' + command.requestId)), { found: false, receipt: null });
      await failure(await pbcDraftPost(pbcOrigin, { ...command, dueDate: '2026-02-29' }), 400, 'request.invalid');
      await failure(await pbcDraftPost(pbcOrigin, { ...command, reviewed: false }), 400, 'request.invalid');
      await failure(await pbcDraftPost(pbcOrigin, { ...command, objective: 'a'.repeat(2001) }), 400, 'request.invalid');
      const [created, concurrent] = await Promise.all([pbcDraftPost(pbcOrigin, command), pbcDraftPost(pbcOrigin, command)]);
      const saved = (await ok(created)).value;
      assert.deepEqual((await ok(concurrent)).value, saved);
      await failure(await pbcDraftPost(pbcOrigin, { ...command, expectedReviewBasis: 'e'.repeat(64) }), 409, 'idempotency.conflict');
      await assert.rejects(db.nativePbcDraft.update({ where: { id: saved.id }, data: { objective: 'Attempted rewrite' } }),
        /immutable|append.only/i);
      await assert.rejects(db.nativePbcDraftCommunication.delete({ where: { draftId: saved.id } }),
        /immutable|append.only/i);
      assert.deepEqual([saved.requestId, saved.objective, saved.requestedFormat, saved.dueDate, saved.clientOwnerUserId,
        saved.reviewerUserId, saved.state, saved.revision],
      [command.requestId, command.objective, 'PDF', command.dueDate, liaison.id, pbcReviewerId, 'DRAFT', '1']);
      assert.match(saved.contentHash, /^[0-9a-f]{64}$/);
      assert.match(saved.createdAt, /Z$/);
      assert.deepEqual((await ok(await pbcDraftPost(pbcOrigin, command))).value, saved);
      await failure(await pbcDraftPost(pbcOrigin, { ...command, objective: 'Alter the retained request.' }), 409, 'idempotency.conflict');
      assert.deepEqual(await ok(await pbcDraftGet(pbcOrigin, '/requests/' + command.requestId)), { found: true, receipt: saved });
      assert.deepEqual((await ok(await pbcDraftGet(pbcOrigin))).drafts, [saved]);
      const reviewerView = await ok(await pbcDraftGet(pbcOrigin, '', pbcReviewerAuth));
      assert.deepEqual(reviewerView.drafts, []);
      assert.deepEqual(await ok(await pbcDraftGet(pbcOrigin, '/requests/' + command.requestId, pbcReviewerAuth)),
        { found: false, receipt: null });
      assert.equal(await db.nativePbcDraft.count({ where: pbcScope }), 1);
      assert.equal(await db.nativePbcDraftCommunication.count({ where: { ...pbcScope, draftId: saved.id } }), 1);
      assert.equal(await db.retainedPbcRequest.count({ where: pbcScope }), beforeRetained);
      assert.deepEqual(await db.portalMembership.findUniqueOrThrow({ where: { id: current.id } }), portalSnapshot);
      if (process.env.RUN_PBC_DRAFT_BROWSER === '1') {
        const principal = pbcAuth.cookie.split(';')[0];
        assert.match(principal, /^auditsphere_session=.+$/);
        await new Promise<void>((done, reject) => {
          const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
            'scripts/parity/visual.config.ts'], {
              env: { ...process.env, PBC_DRAFT_ORIGIN: pbcOrigin, PBC_DRAFT_STAFF_COOKIE: principal,
                PBC_DRAFT_ENGAGEMENT_ID: engagementId },
              stdio: 'inherit',
            });
          child.once('error', reject);
          child.once('exit', (code, signal) => code === 0 ? done() :
            reject(new Error(`PBC draft browser verification failed (${code ?? signal})`)));
        });
        assert.equal(await db.nativePbcDraft.count({ where: pbcScope }), 2);
        assert.equal(await db.nativePbcDraftCommunication.count({ where: pbcScope }), 2);
        assert.equal(await db.retainedPbcRequest.count({ where: pbcScope }), beforeRetained);
      }
      // True paid activated 111 scope + already rotated existing participant, no new client identity.
      assert.ok(parkedPbcClient);
      const parkedClient182 = { cookie:'auditsphere_portal_session='+parkedPbcClient.sessionToken+
        '; auditsphere_portal_csrf='+parkedPbcClient.csrfToken,
        'x-csrf-token':parkedPbcClient.csrfToken,origin:pbcOrigin };
      const releasedActor182 = { cookie:'auditsphere_portal_session='+clientToken };
      const pbcWire182=(path:string,auth:Record<string,string>,body?:object)=>fetch(pbcOrigin+'/api/ui'+path,{
        method:body===undefined?'GET':'POST',headers:{...auth,...(body===undefined?{}:{'content-type':'application/json'})},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),
      });
      const sourceTerms182={NATIVE_PORTAL_TERMS_VERSION:'SYN-171',
        NATIVE_PORTAL_TERMS_TEXT:'Synthetic plain-text local portal terms for test 171.',
        NATIVE_PORTAL_TERMS_SHA256:createHash('sha256').update('Synthetic plain-text local portal terms for test 171.','utf8').digest('hex')};
      const earlierTerms182=Object.fromEntries(Object.keys(sourceTerms182).map(key=>[key,process.env[key]]));
      const pub182=await db.roleGrant.create({data:{...pbcScope,userId:pbcReviewerId,capability:'NATIVE_PBC_PUBLISH',grantedBy:fixtureUser}});
      Object.assign(process.env,sourceTerms182);
      try {
        const origin182='/engagements/'+engagementId;
        const queue182=origin182+'/pbc';
        const proposal182=origin182+'/native-shared-pbc-proposals';
        const receipt182=(requestId:string,requestHash:string)=>origin182+'/native-shared-pbc-receipts/'+requestId+'?requestHash='+requestHash;
        const outboxBefore182=await db.outboxEvent.count({where:pbcScope});
        const oldRequests182=await db.retainedPbcRequest.count({where:pbcScope});
        assert.deepEqual(await ok(await pbcWire182('/portal/first-sign-in',parkedClient182,
          {acknowledged:true,termsDigest:sourceTerms182.NATIVE_PORTAL_TERMS_SHA256})),{value:true});
        const termsReceipt182=await db.portalFirstSignInReceipt.findFirstOrThrow({where:{portalUserId:participant.id}});
        assert.deepEqual([termsReceipt182.engagementId,termsReceipt182.membershipId,termsReceipt182.identityPath],
          [engagementId,participantGrant.id,'UNOBSERVED']);
        const initial182=await ok(await pbcWire182(queue182,pbcAuth));
        assert.deepEqual([initial182.nativePortalTextPbcOnly,initial182.engagementId,initial182.canPropose,initial182.requests.map((row:{id:string})=>row.id).sort()],
          [true,engagementId,true,[...primaryRequests192].sort()]);
        assert.ok(initial182.clientOwners.some((r:{id:string;membershipId:string})=>r.id===participant.id&&r.membershipId===participantGrant.id));
        assert.ok(initial182.reviewers.some((r:{id:string})=>r.id===pbcReviewerId));
        const fields182={description:'Synthetic request for the exact engagement document reference.',
          clientOwnerId:participant.id,membershipId:participantGrant.id,reviewerId:pbcReviewerId,
          dueDate:'2027-03-31',requestedFormat:'Text only in this application lane'};
        const draft182={...fields182,requestId:randomUUID(),reviewed:false};
        await failure(await pbcWire182(proposal182,pbcAuth,draft182),400,'request.invalid');
        const proposalPreview182=(await ok(await pbcWire182(proposal182+'/preview',pbcAuth,draft182))).value;
        assert.equal(proposalPreview182.canProceed,true);
        const reviewedDraft182={...draft182,reviewed:true,reviewBasis:proposalPreview182.reviewBasis,
          expectedRequestHash:proposalPreview182.requestHash};
        const proposed182=(await ok(await pbcWire182(proposal182,pbcAuth,reviewedDraft182))).value as string;
        assert.match(proposed182,/^[a-f0-9-]{36}$/);
        assert.deepEqual(await ok(await pbcWire182(proposal182,pbcAuth,reviewedDraft182)),{value:proposed182});
        const proposalReceipt182=await ok(await pbcWire182(receipt182(draft182.requestId,proposalPreview182.requestHash),pbcAuth));
        assert.deepEqual([proposalReceipt182.found,proposalReceipt182.receipt.proposalId,proposalReceipt182.receipt.pbcRequestId],[true,proposed182,null]);
        assert.deepEqual(await ok(await pbcWire182(receipt182(draft182.requestId,proposalPreview182.requestHash),pbcReviewerAuth)),
          {found:false,receipt:null});
        // Neither staff preparation nor queue preview gives the client visibility.
        await failure(await pbcWire182('/portal/requests/'+proposed182,parkedClient182),403,'scope.denied');
        const publish182={...fields182,proposalId:proposed182,requestId:randomUUID(),reviewed:false};
        const publishPreview182=origin182+'/native-shared-pbc-publication/preview';
        await failure(await pbcWire182(publishPreview182,pbcAuth,publish182),403,'scope.denied');
        await failure(await pbcWire182(queue182,pbcReviewerAuth,fields182),400,'request.invalid');
        const publicationPreview182=(await ok(await pbcWire182(publishPreview182,pbcReviewerAuth,publish182))).value;
        assert.deepEqual(publicationPreview182.fields,{...fields182,proposalId:proposed182});
        const exactPublication182={...publish182,reviewed:true,reviewBasis:publicationPreview182.reviewBasis,
          expectedRequestHash:publicationPreview182.requestHash};
        const { issuedNativeRequestReader } = await import('../../../packages/server/dist/modules/practice/public.js');
        const issued182 = (userId = pbcReviewerId) => db.$transaction(async tx => {
          const read = await issuedNativeRequestReader(tx, actor(userId), clientId);
          if (!read) return null;
          // Force each publication into its own page, including the empty tail.
          const rows = [];
          let after: string | undefined;
          for (;;) {
            const page = await read(after, 1);
            assert.ok(page);
            if (!page.length) return rows;
            rows.push(...page);
            after = page[0]!.id;
          }
        });
        const before182 = await issued182();
        assert.ok(before182);
        assert.deepEqual(before182.map(row => row.id), [...primaryRequests192].sort());
        const publishedId182=(await ok(await pbcWire182(queue182,pbcReviewerAuth,exactPublication182))).value as string;
        assert.match(publishedId182,/^[a-f0-9-]{36}$/);
        assert.deepEqual(await ok(await pbcWire182(queue182,pbcReviewerAuth,exactPublication182)),{value:publishedId182});
        assert.deepEqual(await issued182(), [...before182,
          { id: publishedId182, engagementId, state: 'PUBLISHED', revision: '0' }].sort((a,b) => a.id.localeCompare(b.id)));
        assert.equal(await issued182(fixtureUser), null);
        const publishReceipt182=await ok(await pbcWire182(receipt182(publish182.requestId,publicationPreview182.requestHash),pbcReviewerAuth));
        assert.deepEqual([publishReceipt182.found,publishReceipt182.receipt.pbcRequestId,publishReceipt182.receipt.notificationState],
          [true,publishedId182,'QUEUED_DISPATCH_DISABLED']);
        assert.ok((await ok(await pbcWire182(queue182,pbcReviewerAuth))).requests.some((r:{id:string})=>r.id===publishedId182));
        // Client-only original detail + paginated text history in this bounded no-attachment lane.
        const clientPbc182='/portal/requests/'+publishedId182;
        const history182=clientPbc182+'/history?uploadPage=0&conversationPage=0&pageSize=25';
        await failure(await pbcWire182(clientPbc182,releasedActor182),403,'scope.denied');
        await failure(await pbcWire182(clientPbc182,pbcAuth),401,'session.unavailable');
        const detail182=await ok(await pbcWire182(clientPbc182,parkedClient182));
        assert.deepEqual([detail182.id,detail182.objective,detail182.canReply,detail182.canUpload,detail182.canDelegate,detail182.notificationDispatchEnabled],
          [publishedId182,fields182.description,true,false,false,false]);
        const more182='/pbc-requests/'+publishedId182+'/more-files';
        const draftMore182={body:'Synthetic follow-up asks only for an exact text reference.',requestId:randomUUID(),
          expectedConversationRevision:publishReceipt182.receipt.conversationRevision,reviewed:false};
        const previewMore182=(await ok(await pbcWire182(more182+'/preview',pbcReviewerAuth,draftMore182))).value;
        const exactMore182={...draftMore182,reviewed:true,reviewBasis:previewMore182.reviewBasis,expectedRequestHash:previewMore182.requestHash};
        await failure(await pbcWire182(more182,pbcReviewerAuth,draftMore182),400,'request.invalid');
        assert.deepEqual(await ok(await pbcWire182(more182,pbcReviewerAuth,exactMore182)),{value:true});
        const follow182=await ok(await pbcWire182(receipt182(draftMore182.requestId,previewMore182.requestHash),pbcReviewerAuth));
        assert.deepEqual([follow182.found,follow182.receipt.pbcRequestId,follow182.receipt.notificationState],[true,publishedId182,'QUEUED_DISPATCH_DISABLED']);
        const reply182={requestId:randomUUID(),body:'Synthetic client text response without file content.',
          expectedConversationRevision:follow182.receipt.conversationRevision,reviewed:false};
        const replyPreview182=(await ok(await pbcWire182(clientPbc182+'/reply/preview',parkedClient182,reply182))).value;
        const exactReply182={...reply182,reviewed:true,reviewBasis:replyPreview182.reviewBasis,expectedRequestHash:replyPreview182.requestHash};
        const response182=(await ok(await pbcWire182(clientPbc182+'/reply',parkedClient182,exactReply182))).value;
        assert.deepEqual([response182.requestId,response182.pbcRequestId,response182.bodySha256],
          [reply182.requestId,publishedId182,createHash('sha256').update(reply182.body,'utf8').digest('hex')]);
        assert.deepEqual((await ok(await pbcWire182(clientPbc182+'/reply',parkedClient182,exactReply182))).value,response182);
        assert.deepEqual(await issued182(pbcPreparerId), [...before182,
          { id: publishedId182, engagementId, state: 'PUBLISHED', revision: '2' }].sort((a,b) => a.id.localeCompare(b.id)));
        const { reviewClientRequests } = await import('../../../packages/server/dist/modules/commercial/client-offboarding-readiness.js');
        const requestRollback = new Error('discard synthetic retained publications');
        await assert.rejects(db.$transaction(async tx => {
          const reviewRequests = () => reviewClientRequests(tx, actor(pbcReviewerId), clientId, new Set([engagementId]));
          const original = await reviewRequests();
          assert.ok(original);
          assert.equal(await reviewClientRequests(tx, actor(pbcReviewerId), clientId, new Set()), null);
          const retained = { ...pbcScope, objective: 'Synthetic request', area: 'BANK', periodStart: new Date('2025-01-01'),
            periodEnd: new Date('2025-12-31'), clientOwnerUserId: liaison.id, firmOwnerUserId: pbcPreparerId,
            reviewerUserId: pbcReviewerId, dueDate: '2026-11-30', revision: 1n, updatedAt: new Date() };
          await tx.retainedPbcRequest.create({ data: { ...retained, id: randomUUID(), state: 'SENT' } });
          assert.equal((await reviewRequests())?.count, original.count + 1);
          await tx.retainedPbcRequest.create({ data: { ...retained, id: publishedId182, state: 'SENT' } });
          assert.equal(await reviewRequests(), null, 'a duplicate across sources invalidates the whole count');
          throw requestRollback;
        }), error => error === requestRollback);
        const replyReceipt182=clientPbc182+'/reply-receipts/'+reply182.requestId;
        assert.deepEqual(await ok(await pbcWire182(replyReceipt182,parkedClient182)),response182);
        await failure(await pbcWire182(replyReceipt182,releasedActor182),403,'scope.denied');
        const historyView182=await ok(await pbcWire182(history182,parkedClient182));
        assert.deepEqual([historyView182.requestId,historyView182.uploadPage,historyView182.conversationPage,historyView182.pageSize],
          [publishedId182,0,0,25]);
        for(const body of [draftMore182.body,reply182.body]) {
          assert.ok(historyView182.conversation.some((item:{body:string})=>item.body===body));
        }
        const parkedNotifications182=await db.nativeParkedPbcNotification.findMany({where:{...pbcScope,pbcRequestId:publishedId182}});
        assert.equal(parkedNotifications182.length,2);
        for(const row of parkedNotifications182) assert.deepEqual([row.recipientMembershipId,row.state,row.dispatchEnabled],
          [participantGrant.id,'QUEUED',false]);
        assert.equal(await db.outboxEvent.count({where:pbcScope}),outboxBefore182);
        assert.equal(await db.retainedPbcRequest.count({where:pbcScope}),oldRequests182);
        // Exact local bytes only; no provider transfer/acceptance is inferred or executed.
        const pdf185=syntheticPdf('Synthetic PBC PDF for local staged byte proof only.');
        const wholeSha185=createHash('sha256').update(pdf185).digest('hex');
        const stageGrant185=()=>db.roleGrant.create({data:{...pbcScope,userId:pbcReviewerId,
          capability:'NATIVE_PBC_STAGE_PDF',grantedBy:fixtureUser}});
        let pbcPdfPower=await stageGrant185();
        const declineGrant185=()=>db.roleGrant.update({where:{id:pbcPdfPower.id},
          data:{revokedAt:new Date(),revokedBy:fixtureUser}});
        const bare185=(path:string,auth:Record<string,string>,token:string,offset:number,bytes:Uint8Array,sha:string)=>
          fetch(pbcOrigin+path,{method:'POST',headers:{...auth,'content-type':'application/octet-stream',
            'X-Upload-Offset':String(offset),'X-Content-SHA256':sha,'X-Pbc-Upload-Capability':token},body:new Uint8Array(bytes)});
        const originalStageFlag185=process.env.NATIVE_PBC_PDF_STAGING_ENABLED;
        process.env.NATIVE_PBC_PDF_STAGING_ENABLED='true';
        try {
          const uploadBase185=clientPbc182+'/uploads';
          const detailBefore185=await ok(await pbcWire182(clientPbc182,parkedClient182));
          assert.deepEqual([detailBefore185.nativeLocalPbcPdfAvailable,detailBefore185.localPdfUpload],[true,null]);
          const original185={requestId:randomUUID(),fileName:'synthetic-retained-pbc.pdf',contentType:'application/pdf',
            byteCount:String(pdf185.byteLength),sha256:wholeSha185};
          await failure(await pbcWire182(uploadBase185,parkedClient182,{...original185,contentType:'application/zip'}),400,'request.invalid');
          const staleSigner185={...parkedClient182,'x-csrf-token':'not-the-retained-token'};
          assert.equal((await pbcWire182(uploadBase185,staleSigner185,original185)).status,403);
          const transport185=(response:Response)=>{
            const transport=response.headers.getSetCookie().find(value=>value.startsWith('auditsphere_pbc_pdf_transport='));
            if(!transport) throw new Error('No scoped PBC upload transport cookie.');
            assert.ok(/(?:^|;\s*)HttpOnly(?:;|$)/i.test(transport));
            assert.ok(/(?:^|;\s*)Path=\/api\/pbc\/uploads(?:;|$)/i.test(transport));
            return transport.split(';',1)[0]!;
          };
          const startedResponse185=await pbcWire182(uploadBase185,parkedClient182,original185);
          const started185=(await ok(startedResponse185)).value;
          const firstTransport185=transport185(startedResponse185);
          const uploadId185=started185.uploadIntentId as string;
          assert.match(uploadId185,/^[a-f0-9-]{36}$/);
          assert.deepEqual([started185.pbcRequestId,started185.state,String(started185.receivedByteCount)],
            [publishedId182,'STARTED','0']);
          const firstCapability185=started185.capability;
          assert.equal(typeof firstCapability185,'string');
          assert.ok(firstCapability185.length>20);
          const resume185={fileName:original185.fileName,byteCount:original185.byteCount,sha256:wholeSha185};
          const download185=pbcOrigin+'/api/pbc/uploads/'+uploadId185+'/download';
          await failure(await fetch(download185,{headers:pbcReviewerAuth}),409,'gate.blocked');
          const resumedResponse185=await pbcWire182(uploadBase185+'/'+uploadId185+'/resume',parkedClient182,resume185);
          const resumed185=(await ok(resumedResponse185)).value;
          const freshTransport185=transport185(resumedResponse185);
          assert.ok(firstTransport185!==freshTransport185);
          const rawCookies185=(transport:string)=>transport+'; auditsphere_portal_csrf='+parkedClient182['x-csrf-token'];
          const rawAuth185={origin:pbcOrigin,cookie:rawCookies185(freshTransport185),'x-csrf-token':parkedClient182['x-csrf-token']};
          assert.equal(resumed185.uploadIntentId,uploadId185);
          assert.equal(resumed185.nextChunkIndex,0);
          const cap185=resumed185.capability;
          assert.ok(cap185!==firstCapability185,'Exact capability rotation expected.');
          const split185=Math.floor(pdf185.byteLength/2);
          const left185=pdf185.subarray(0,split185), right185=pdf185.subarray(split185);
          const partSha185=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
          const chunks185='/api/pbc/uploads/'+uploadId185+'/chunks/';
          const oldNonce185=await bare185(chunks185+'0',{...rawAuth185,cookie:rawCookies185(firstTransport185)},firstCapability185,0,left185,partSha185(left185));
          await failure(oldNonce185,403,'scope.denied');
          await failure(await bare185(chunks185+'0',rawAuth185,firstCapability185,0,left185,partSha185(left185)),403,'scope.denied');
          await failure(await bare185(chunks185+'0',{...rawAuth185,cookie:rawCookies185(firstTransport185)},cap185,0,left185,partSha185(left185)),403,'scope.denied');
          const wrongDigest185=await bare185(chunks185+'0',rawAuth185,cap185,0,left185,'a'.repeat(64));
          assert.ok([400,409].includes(wrongDigest185.status),await wrongDigest185.clone().text());
          const wrongOffset185=await bare185(chunks185+'0',rawAuth185,cap185,1,left185,partSha185(left185));
          await failure(wrongOffset185,409,'pbc.chunk-offset');
          const acceptedFirst185=await ok(await bare185(chunks185+'0',rawAuth185,cap185,0,left185,partSha185(left185)));
          assert.deepEqual(acceptedFirst185,{state:'CHUNKING',uploadId:uploadId185,chunkIndex:0,offset:0,byteCount:split185});
          // Simulate entering the release stage while an authorized upload request
          // waits on the engagement. No release or external transfer is fabricated.
          const enteringRelease = async (request: () => Promise<Response>) => {
            const previous = await db.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { state: true } });
            try {
              const pending = await db.$transaction(async tx => {
                await tx.engagement.update({ where: { id: engagementId }, data: { state: 'DELIVERABLE_RELEASE' } });
                const response = request();
                for (let attempt = 0; attempt < 250; attempt++) {
                  const waiting = await tx.$queryRaw<{ pid: number }[]>`
                    SELECT pid FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
                  if (waiting.length) return { response };
                  await new Promise(resolve => setTimeout(resolve, 10));
                }
                throw new Error('PBC upload did not reach the engagement lock');
              }, { timeout: 10000 });
              await failure(await pending.response, 409, 'gate.blocked');
            } finally {
              await db.engagement.update({ where: { id: engagementId }, data: previous });
            }
          };
          for(let index=1;index<=4;index++){
            const offset=split185+index-1;
            const bytes=index<4?right185.subarray(index-1,index):right185.subarray(index-1);
            const append = () => bare185(chunks185+index,rawAuth185,cap185,offset,bytes,partSha185(bytes));
            if (index === 4) {
              await enteringRelease(append);
              assert.equal(await db.nativePbcPdfChunk.count({ where: { uploadId: uploadId185 } }), 4);
            }
            const ack=await ok(await append());
            assert.deepEqual(ack,{state:'CHUNKING',uploadId:uploadId185,chunkIndex:index,offset,byteCount:bytes.length});
          }
          const current185=(await ok(await pbcWire182(clientPbc182,parkedClient182))).localPdfUpload;
          assert.deepEqual([current185.state,current185.receivedByteCount,current185.revision],['CHUNKING',pdf185.byteLength,7]);
          const complete185='/pbc-uploads/'+uploadId185+'/complete';
          const completeBody185={declaredSha256:wholeSha185,expectedRevision:current185.revision,reviewed:true};
          assert.ok(Number.isSafeInteger(completeBody185.expectedRevision));
          await failure(await pbcWire182(complete185,pbcAuth,completeBody185),403,'scope.denied');
          await declineGrant185();
          await failure(await pbcWire182(complete185,pbcReviewerAuth,completeBody185),403,'scope.denied');
          pbcPdfPower=await stageGrant185();
          const wrongComplete185=await pbcWire182(complete185,pbcReviewerAuth,{...completeBody185,declaredSha256:'b'.repeat(64)});
          assert.ok([400,409].includes(wrongComplete185.status),await wrongComplete185.clone().text());
          const completeUpload = () => pbcWire182(complete185,pbcReviewerAuth,completeBody185);
          await enteringRelease(completeUpload);
          assert.equal(await db.nativePbcPdfStage.count({ where: { uploadId: uploadId185 } }), 0);
          assert.equal(await db.nativeParkedPbcPdfTransfer.count({ where: { uploadId: uploadId185 } }), 0);
          const staged185=(await ok(await completeUpload())).value;
          assert.deepEqual([staged185.uploadIntentId,staged185.state,staged185.capability],[uploadId185,'STAGED',null]);
          const detailAfter185=await ok(await pbcWire182(clientPbc182,parkedClient182));
          assert.deepEqual([detailAfter185.state,detailAfter185.acceptance,detailAfter185.localPdfUpload.state,
            detailAfter185.localPdfUpload.sha256,detailAfter185.localPdfUpload.transferDispatchEnabled],
            [detailBefore185.state,null,'STAGED',wholeSha185,false]);
          assert.ok([401,403].includes((await fetch(download185,{headers:parkedClient182})).status));
          const downloaded185=await fetch(download185,{headers:pbcReviewerAuth});
          assert.equal(downloaded185.status,200,await (downloaded185.ok?Promise.resolve(''):downloaded185.clone().text()));
          assert.match(downloaded185.headers.get('content-type')??'',/^application\/pdf(?:[; ]|$)/i);
          assert.match(downloaded185.headers.get('content-disposition')??'',/^attachment;/i);
          assert.equal(downloaded185.headers.get('x-content-sha256'),wholeSha185);
          assert.equal(downloaded185.headers.get('x-pbc-upload-id'),uploadId185);
          const downloadedBytes185=Buffer.from(await downloaded185.arrayBuffer());
          assert.deepEqual(downloadedBytes185,Buffer.from(pdf185));
          assert.equal(partSha185(downloadedBytes185),wholeSha185);
          assert.equal(await db.nativePbcPdfUpload.count({where:{...pbcScope,id:uploadId185}}),1);
          assert.equal(await db.nativePbcPdfChunk.count({where:{uploadId:uploadId185}}),5);
          assert.equal(await db.nativePbcPdfStage.count({where:{uploadId:uploadId185}}),1);
          const caps185=await db.nativePbcPdfCapability.findMany({where:{uploadId:uploadId185},orderBy:{ordinal:'asc'},
            select:{ordinal:true,capabilityHash:true,transportHash:true}});
          assert.equal(caps185.length,2);
          assert.deepEqual(caps185.map(c=>c.capabilityHash),[firstCapability185,cap185].map(t=>createHash('sha256').update(t).digest('hex')));
          assert.deepEqual(caps185.map(c=>c.transportHash),[firstTransport185,freshTransport185].map(cookie=>
            createHash('sha256').update(cookie.slice(cookie.indexOf('=')+1)).digest('hex')));

          assert.equal(await db.nativeParkedPbcPdfTransfer.count({where:{...pbcScope,uploadId:uploadId185,state:'QUEUED',dispatchEnabled:false,contentSha256:wholeSha185}}),1);
          assert.equal(await db.outboxEvent.count({where:pbcScope}),outboxBefore182);

          {
            const root262 = '/pbc-requests/'+publishedId182+'/local-transfer';
            const state262 = '/pbc-requests/'+publishedId182+'/state';
            const verifyActor262 = {...pbcReviewerAuth,origin:pbcOrigin};
            const preview262 = (body:object,auth:Record<string,string>=verifyActor262)=>pbcWire182(root262+'/preview',auth,body);
            const inspect262 = ()=>pbcWire182(root262,verifyActor262).then(r=>ok(r));
            const operationCount262 = () => db.$queryRaw<Array<{count:bigint}>>`SELECT count(*) FROM background_operations WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid`
              .then(rows=>rows[0]!.count);
            const approver262=randomUUID();
            await db.user.create({data:{id:approver262,email:'simulation-admin-262@example.test',displayName:'Synthetic Simulation Administrator',role:'ADMIN'}});
            await db.roleGrant.create({data:{firmId,userId:approver262,capability:'ENGAGEMENT_READ',grantedBy:fixtureUser}});
            const verifierGrant262=await db.roleGrant.create({data:{...pbcScope,userId:pbcReviewerId,
              capability:'NATIVE_PBC_VERIFY_SIMULATED',grantedBy:fixtureUser}});
            const stagedRevision262=String(staged185.revision);
            const pending262={requestId:randomUUID(),action:'VERIFY',expectedRevision:'2',reviewedUploadIntentId:uploadId185,
              reviewedUploadRevision:stagedRevision262,reviewedContentSha256Hex:wholeSha185};
            const prove262=async(body:object)=>{
              const value=(await ok(await preview262(body))).value;
              assert.equal(value.canProceed,true);
              assert.match(value.reviewBasis,/^[0-9a-f]{64}$/);
              assert.match(value.requestHash,/^[0-9a-f]{64}$/);
              return value;
            };
            const attach262=(body:object,proof:{reviewBasis:string;requestHash:string})=>({...body,
              reviewBasis:proof.reviewBasis,expectedRequestHash:proof.requestHash,reviewed:true});
            const receipt262=(requestId:string,requestHash:string,auth=verifyActor262)=>
              pbcWire182(root262+'/receipts/'+requestId+'?requestHash='+requestHash,auth);
            const stateBody262=(input:typeof pending262,proof:{reviewBasis:string;requestHash:string})=>{
              const {action,...fields}=input;
              return attach262({...fields,state:action,clarificationReason:null},proof);
            };
            try {
              const beforeOps262=await operationCount262();
              assert.ok([403,404].includes((await pbcWire182(root262,verifyActor262)).status));
              await db.$executeRaw`INSERT INTO "NativePbcSimulationPolicy" ("id","firmId","clientId","engagementId",
                "termsDigest","approvedByUserId","validUntil") VALUES (${simulationPolicy262}::uuid,${firmId}::uuid,
                ${clientId}::uuid,${engagementId}::uuid,${sourceTerms182.NATIVE_PORTAL_TERMS_SHA256},
                ${approver262}::uuid,now()+interval '2 hours')`;
              const stagedState262=await inspect262();
              assert.deepEqual([stagedState262.state,stagedState262.revision,stagedState262.uploadId,
                stagedState262.uploadRevision,stagedState262.contentSha256,stagedState262.verification],
                ['STAGED','2',uploadId185,stagedRevision262,wholeSha185,null]);
              const assertDenied262=async (response:Response, statuses:number[])=>{
                assert.ok(statuses.includes(response.status),await response.clone().text());
              };
              await assertDenied262(await pbcWire182(root262,pbcAuth),[403]);
              await assertDenied262(await pbcWire182(root262,parkedClient182),[401,403]);
              await assertDenied262(await pbcWire182('/pbc-requests/'+randomUUID()+'/local-transfer',verifyActor262),[403,404]);
              await assertDenied262(await preview262({...pending262,action:'UNDER_REVIEW'}),[409]);
              await assertDenied262(await preview262({...pending262,reviewedUploadIntentId:randomUUID()}),[409]);
              await assertDenied262(await preview262({...pending262,expectedRevision:'1'}),[409]);
              const initialProof262=await prove262(pending262);
              const pendingExecute262=attach262(pending262,initialProof262);
              await assertDenied262(await pbcWire182(root262,{cookie:verifyActor262.cookie,origin:pbcOrigin},pendingExecute262),[403]);
              await assertDenied262(await pbcWire182(root262,verifyActor262,{...pendingExecute262,reviewed:false}),[400]);
              await assertDenied262(await pbcWire182(root262,verifyActor262,{...pendingExecute262,expectedRequestHash:'9'.repeat(64)}),[409]);
              const hold262=await db.engagementHold.create({data:{id:randomUUID(),...pbcScope,kind:'PROFESSIONAL',
                reason:'Synthetic transfer hold',createdAt:new Date()}});
              try {await assertDenied262(await pbcWire182(root262,verifyActor262,pendingExecute262),[409]);}
              finally {await db.engagementHold.update({where:{id:hold262.id},data:{releasedAt:new Date()}});}
              assert.equal(await operationCount262(),beforeOps262);

              // Only in this test database: alter the stored copy before its independent readback.
              await db.$executeRawUnsafe(`CREATE FUNCTION test_tamper_native_simulated_pbc_262() RETURNS trigger LANGUAGE plpgsql AS
                $$ BEGIN NEW.bytes = set_byte(NEW.bytes, 0, (get_byte(NEW.bytes, 0)+1)%256); RETURN NEW; END $$`);
              try {
                await db.$executeRawUnsafe(`CREATE TRIGGER "zz_test_tamper_native_simulated_pbc_262" BEFORE INSERT
                  ON "NativeSimulatedPbcObject" FOR EACH ROW EXECUTE FUNCTION test_tamper_native_simulated_pbc_262()`);
                const proof=await prove262(pending262);
                await assertDenied262(await pbcWire182(root262,verifyActor262,attach262(pending262,proof)),[409]);
                assert.deepEqual(await ok(await receipt262(pending262.requestId,proof.requestHash)),{found:false,receipt:null});
                assert.equal((await inspect262()).state,'STAGED');
                assert.equal(await operationCount262(),beforeOps262);
                const rows=await db.$queryRaw<Array<{count:bigint}>>`SELECT count(*) FROM "NativeSimulatedPbcObject"
                  WHERE "uploadId"=${uploadId185}::uuid`;
                assert.equal(rows[0]!.count,0n);
              } finally {
                await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "zz_test_tamper_native_simulated_pbc_262" ON "NativeSimulatedPbcObject"`);
                await db.$executeRawUnsafe(`DROP FUNCTION test_tamper_native_simulated_pbc_262()`);
              }

              const transferProof262=await prove262(pending262);
              const transferExecute262=attach262(pending262,transferProof262);
              const received262=(await ok(await pbcWire182(root262,verifyActor262,transferExecute262))).value;
              assert.deepEqual((await ok(await pbcWire182(root262,verifyActor262,transferExecute262))).value,received262);
              assert.deepEqual(await ok(await receipt262(pending262.requestId,transferProof262.requestHash)),{found:true,receipt:received262});
              await assertDenied262(await receipt262(pending262.requestId,'9'.repeat(64)),[409]);
              assert.equal(await operationCount262(),beforeOps262+1n);
              assert.equal((await inspect262()).state,'RECEIVED');

              const receivedUploadRevision262=String(Number(stagedRevision262)+1);
              const action262=(action:string,expectedRevision:string)=>({...pending262,requestId:randomUUID(),action,expectedRevision,
                reviewedUploadRevision:receivedUploadRevision262});
              const beforeReview262=action262('UNDER_REVIEW','3');
              const noUnderReview262=action262('ACCEPTED','3');
              await assertDenied262(await preview262(noUnderReview262),[409]);
              const underProof262=await prove262(beforeReview262);
              const underCmd262=stateBody262(beforeReview262,underProof262);
              await assertDenied262(await pbcWire182(state262,verifyActor262,{...underCmd262,reviewedUploadIntentId:randomUUID()}),[409]);
              await assertDenied262(await pbcWire182(state262,pbcAuth,underCmd262),[403]);
              if(process.env['RUN_NATIVE_SIMULATED_PBC_REVIEW_BROWSER']==='1'){
                await new Promise<void>((done,reject)=>{
                  const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                    env:{...process.env,NATIVE_SIMULATED_PBC_REVIEW_ORIGIN:pbcOrigin,
                      NATIVE_SIMULATED_PBC_REVIEW_ENGAGEMENT_ID:engagementId,NATIVE_SIMULATED_PBC_REVIEW_REVIEWER_COOKIE:pbcReviewerAuth.cookie,
                      NATIVE_SIMULATED_PBC_REVIEW_PBC_REQUEST_ID:publishedId182,NATIVE_SIMULATED_PBC_REVIEW_UPLOAD_ID:uploadId185,
                      NATIVE_SIMULATED_PBC_REVIEW_PDF_SHA256:wholeSha185},stdio:'inherit',
                  });
                  child.once('error',reject);
                  child.once('exit',code=>code===0?done():reject(new Error('Native simulated PBC review browser verification failed.')));
                });
              } else {
                assert.deepEqual(await ok(await pbcWire182(state262,verifyActor262,underCmd262)),{value:true});
                assert.deepEqual(await ok(await pbcWire182(state262,verifyActor262,underCmd262)),{value:true});
                assert.equal((await ok(await receipt262(beforeReview262.requestId,underProof262.requestHash))).found,true);
                assert.equal((await inspect262()).state,'UNDER_REVIEW');
                const accept262=action262('ACCEPTED','4');
                const acceptProof262=await prove262(accept262);
                const acceptCmd262=stateBody262(accept262,acceptProof262);
                await assertDenied262(await pbcWire182(state262,verifyActor262,{...acceptCmd262,reviewedUploadRevision:stagedRevision262}),[409]);
                await assertDenied262(await pbcWire182(state262,verifyActor262,{...acceptCmd262,reviewedContentSha256Hex:'a'.repeat(64)}),[409]);
                assert.deepEqual(await ok(await pbcWire182(state262,verifyActor262,acceptCmd262)),{value:true});
                assert.deepEqual(await ok(await pbcWire182(state262,verifyActor262,acceptCmd262)),{value:true});
                assert.equal((await ok(await receipt262(accept262.requestId,acceptProof262.requestHash))).found,true);
              }
              const done262=await inspect262();
              assert.deepEqual([done262.state,done262.revision,done262.uploadId,done262.uploadRevision,done262.contentSha256],
                ['ACCEPTED','5',uploadId185,receivedUploadRevision262,wholeSha185]);
              assert.equal(await operationCount262(),beforeOps262+1n);
              const evidence262=await db.$queryRaw<Array<{id:string;action:string;state:string;revision:number;uploadRevision:number;
                previousEventId:string|null;verificationId:string;objectId:string;operationId:string;contentSha256:string;
                uploadId:string;actorUserId:string;actorSessionId:string}>>`SELECT id,action,state,revision,"uploadRevision",
                "previousEventId","verificationId","objectId","operationId","contentSha256","uploadId","actorUserId","actorSessionId"
                FROM "NativePbcVerifiedTransferEvent" WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid
                  AND "engagementId"=${engagementId}::uuid AND "pbcRequestId"=${publishedId182}::uuid ORDER BY revision`;
              assert.deepEqual(evidence262.map(e=>[e.action,e.state,e.revision,String(e.uploadRevision),e.uploadId,e.contentSha256,e.actorUserId]),
                [['VERIFY','RECEIVED',3],['UNDER_REVIEW','UNDER_REVIEW',4],['ACCEPTED','ACCEPTED',5]].map(x=>
                  [...x,receivedUploadRevision262,uploadId185,wholeSha185,pbcReviewerId]));
              const [v262,u262,a262]=evidence262;
              assert.ok(v262&&u262&&a262);
              assert.deepEqual(evidence262.map(e=>e.verificationId),[v262.id,v262.id,v262.id]);
              assert.deepEqual(evidence262.map(e=>e.previousEventId),[null,v262.id,u262.id]);
              assert.deepEqual([...new Set(evidence262.map(e=>e.operationId))],[v262.operationId]);
              assert.deepEqual([...new Set(evidence262.map(e=>e.objectId))],[v262.objectId]);
              const uploadOrigin262=await db.nativePbcPdfUpload.findUniqueOrThrow({where:{id:uploadId185}});
              assert.notEqual(uploadOrigin262.portalUserId,a262.actorUserId);
              const object262=await db.$queryRaw<Array<{bytes:Uint8Array;contentSha256:string;byteCount:number;policyId:string}>>`
                SELECT bytes,"contentSha256","byteCount","policyId" FROM "NativeSimulatedPbcObject"
                  WHERE id=${v262.objectId}::uuid AND "uploadId"=${uploadId185}::uuid`;
              assert.equal(object262.length,1);
              assert.deepEqual([object262[0]!.contentSha256,object262[0]!.byteCount,object262[0]!.policyId],
                [wholeSha185,pdf185.byteLength,simulationPolicy262]);
              assert.deepEqual(Buffer.from(object262[0]!.bytes),Buffer.from(pdf185));
              const operation262=await db.backgroundOperation.findUniqueOrThrow({where:{id:v262.operationId}});
              assert.deepEqual([operation262.firmId,operation262.clientId,operation262.engagementId,operation262.type,operation262.state],
                [firmId,clientId,engagementId,'VerifySimulatedPbcTransfer.v1','COMPLETED']);
              assert.deepEqual(operation262.result,{mode:'SIMULATED',objectId:v262.objectId,verificationId:v262.id,contentSha256:wholeSha185});
              assert.ok(operation262.completedAt);
              let afterSimulationPolicyWithdrawal264:()=>Promise<void>=async()=>{};
              {
                // New genuine independent template and no PBC plan/defer, rules, or automatic completion.
                const maker264=randomUUID(), reviewedBy264=randomUUID(), assigned264=randomUUID();
                await db.user.createMany({data:[
                  {id:maker264,email:'synthetic-applicability-manager-264@example.test',displayName:'Synthetic Scope Manager',role:'APPROVER'},
                  {id:reviewedBy264,email:'synthetic-applicability-partner-264@example.test',displayName:'Synthetic Scope Partner',role:'APPROVER'},
                  {id:assigned264,email:'synthetic-applicability-assignee-264@example.test',displayName:'Synthetic Task Assignee',role:'PREPARER'},
                ]});
                await db.membership.createMany({data:[
                  {...pbcScope,userId:maker264,role:'APPROVER'}, {...pbcScope,userId:reviewedBy264,role:'APPROVER'},
                  {...pbcScope,userId:assigned264,role:'PREPARER'},
                ]});
                await db.roleGrant.createMany({data:[
                  ...[maker264,reviewedBy264].map(userId=>({firmId,userId,capability:'ENGAGEMENT_READ',grantedBy:fixtureUser})),
                  ...[maker264,reviewedBy264,assigned264].flatMap(userId=>
                    (userId===assigned264?['ENGAGEMENT_READ','FIELDWORK_WRITE']:['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE'])
                    .map(capability=>({...pbcScope,userId,capability,grantedBy:fixtureUser}))),
                ]});
                await db.practiceStaffGradeAssignment.createMany({data:[
                  {firmId,userId:maker264,grade:'AUDIT_MANAGER',effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser},
                  {firmId,userId:reviewedBy264,grade:'ENGAGEMENT_PARTNER',effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser},
                  {firmId,userId:assigned264,grade:'AUDIT_ASSOCIATE',effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser},
                ]});
                const proposer264=await issuePbcStaff(maker264), confirmer264=await issuePbcStaff(reviewedBy264);
                const assignee264=await issuePbcStaff(assigned264);
                const templates264='/practice/workflow-templates', plans264='/engagements/'+engagementId+'/task-plan';
                const stepKey264='synthetic-exact-condition';
                const sourceCondition264='A separately specified synthetic scope applies to this period.';
                const version264=(await ok(await pbcWire182(templates264+'/drafts',proposer264,{
                  name:'Synthetic conditional task pilot',serviceRoute:'FinancialStatementAudit',steps:[{
                    stableKey:stepKey264,title:'Synthetic scope applicability',instructions:'Review the exact accepted simulation evidence.',
                    phase:'AUDIT_PLANNING',suggestedStaffingLevel:null,requiredTask:true,sortOrder:1,dueDateOffsetDays:null,
                    dependsOnStepKeys:[],evidenceRequirements:[],applicabilityCondition:sourceCondition264,
                  }],
                }))).value as string;
                const draft264=await db.workflowTemplateRevision.findFirstOrThrow({where:{firmId,id:version264}});
                const versionPath264=templates264+'/'+draft264.templateId+'/revisions/'+version264;
                await ok(await pbcWire182(versionPath264+'/review',confirmer264,{
                  expectedRevision:1,rationale:'Independent synthetic conditional template review.',
                }));
                await ok(await pbcWire182(versionPath264+'/publish',confirmer264,{
                  expectedRevision:2,rationale:'Publish the exact synthetic template after review.',
                }));
                const row264=await db.workflowTemplateRevision.findFirstOrThrow({where:{firmId,id:version264}});
                const step264=await db.workflowTemplateStep.findFirstOrThrow({where:{firmId,templateRevisionId:version264,stableKey:stepKey264}});
                assert.deepEqual([row264.status,row264.lastEditedByUserId,row264.reviewedByUserId,row264.publishedByUserId,
                  step264.requiredTask,step264.applicabilityCondition],['PUBLISHED',maker264,reviewedBy264,reviewedBy264,true,sourceCondition264]);
                const input264={templateRevisionId:version264,owners:[{stepKey:stepKey264,assigneeUserId:assigned264}]};
                const allBefore264=(await ok(await pbcWire182(plans264+'/preview',proposer264,input264))).value;
                assert.deepEqual([allBefore264.previewOnly,allBefore264.canExecute,allBefore264.nativeSimulatedConditionalPlanOnly],[false,true,undefined]); // An ordinary conditional task, without the simulation.
                const retiredAfter264=await db.roleGrant.createMany({data:[
                  ...[maker264,reviewedBy264].map(userId=>({...pbcScope,userId,
                    capability:'NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE',grantedBy:fixtureUser})),
                  {...pbcScope,userId:maker264,capability:'NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN',grantedBy:fixtureUser},
                ]});
                assert.equal(retiredAfter264.count,3);
                const compilePolicy264=randomUUID();
                const conditionDigest264=createHash('sha256').update(sourceCondition264,'utf8').digest('hex');
                await db.$executeRaw`INSERT INTO "NativeSimulatedConditionalTemplatePolicy" ("id","firmId","clientId","engagementId",
                  "transferPolicyId","templateRevisionId","templateStepId","templateContentDigest","conditionDigest","pbcRequestId",
                  "proposerUserId","reviewerUserId","approvedByUserId","validUntil") VALUES (
                    ${compilePolicy264}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${simulationPolicy262}::uuid,
                    ${version264}::uuid,${step264.id}::uuid,${row264.contentDigest},${conditionDigest264},
                    ${publishedId182}::uuid,${maker264}::uuid,${reviewedBy264}::uuid,${approver262}::uuid,now()+interval '1 hour')`;
                const approvedPlan264=(await ok(await pbcWire182(plans264+'/preview',proposer264,input264))).value;
                assert.deepEqual([approvedPlan264.nativeSimulatedConditionalPlanOnly,approvedPlan264.previewOnly,approvedPlan264.canExecute,
                  approvedPlan264.steps[0].applicabilityCondition,approvedPlan264.steps[0].selectedAssigneeUserId],
                  [true,false,true,sourceCondition264,assigned264]);
                assert.notEqual(approvedPlan264.previewDigest,allBefore264.previewDigest);
                const noCompile264=(await ok(await pbcWire182(plans264+'/preview',confirmer264,input264))).value;
                assert.deepEqual([noCompile264.previewOnly,noCompile264.canExecute,noCompile264.nativeSimulatedConditionalPlanOnly],[false,true,undefined]); // An ordinary conditional task, without the simulation.
                const exec264={...input264,expectedPreviewDigest:approvedPlan264.previewDigest,idempotencyKey:randomUUID()};
                await assertDenied262(await pbcWire182(plans264+'/execute',proposer264,{...exec264,
                  expectedPreviewDigest:allBefore264.previewDigest}),[409]);
                // Only in the disposable fixture: omit the mandatory link and prove the entire plan rolls back.
                const taskCount264=await db.workTask.count({where:pbcScope});
                await db.$executeRawUnsafe(`CREATE FUNCTION test_missing_simulated_task_link_264() RETURNS trigger
                  LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`);
                try {
                  await db.$executeRawUnsafe(`CREATE TRIGGER test_missing_simulated_task_link_264 BEFORE INSERT
                    ON "NativeSimulatedConditionalTaskPlan" FOR EACH ROW EXECUTE FUNCTION test_missing_simulated_task_link_264()`);
                  await assertDenied262(await pbcWire182(plans264+'/execute',proposer264,exec264),[409]);
                  assert.equal(await db.workTask.count({where:pbcScope}),taskCount264);
                  assert.equal(await db.workflowTaskPlanReceipt.count({where:{...pbcScope,templateRevisionId:version264}}),0);
                } finally {
                  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_missing_simulated_task_link_264 ON "NativeSimulatedConditionalTaskPlan"`);
                  await db.$executeRawUnsafe(`DROP FUNCTION test_missing_simulated_task_link_264()`);
                }
                const plan264=(await ok(await pbcWire182(plans264+'/execute',proposer264,exec264))).value;
                assert.deepEqual([plan264.taskCount,plan264.pbcDrafts],[1,[]]);
                const [taskId264]=plan264.taskIds as string[];
                assert.ok(taskId264);
                simulatedRequiredTaskId = taskId264;
                const item264=await db.workflowTaskPlanReceiptItem.findFirstOrThrow({where:{...pbcScope,receiptId:plan264.receiptId,
                  templateRevisionId:version264,templateStepId:step264.id,workTaskId:taskId264}});
                const binding264=await db.workflowTaskBinding.findFirstOrThrow({where:{...pbcScope,id:item264.workflowTaskBindingId}});
                const taskBefore264=await db.workTask.findFirstOrThrow({where:{...pbcScope,id:taskId264}});
                assert.deepEqual([binding264.requiredTask,binding264.assignmentSource,binding264.revision,taskBefore264.assigneeUserId,
                  taskBefore264.status],[true,'TEMPLATE',1n,assigned264,'IN_PROGRESS']);
                const bridge264=await db.$queryRaw<Array<{policyId:string;transferPolicyId:string;receiptId:string;bindingId:string;
                  workTaskId:string;actorUserId:string}>>`SELECT "policyId","transferPolicyId","receiptId","bindingId","workTaskId","actorUserId"
                    FROM "NativeSimulatedConditionalTaskPlan" WHERE "firmId"=${firmId}::uuid AND "workTaskId"=${taskId264}::uuid`;
                assert.deepEqual(bridge264,[{policyId:compilePolicy264,transferPolicyId:simulationPolicy262,receiptId:plan264.receiptId,
                  bindingId:binding264.id,workTaskId:taskId264,actorUserId:maker264}]);
                const applicability264='/engagements/'+engagementId+'/workflow/tasks/'+taskId264+'/applicability';
                const picked264=applicability264+'?sourceRequestId='+publishedId182;
                const reveal264=async(auth=proposer264,resource=picked264)=>ok(await pbcWire182(resource,auth));
                const readConditionalProgress264 = async () => {
                  const path = '/engagements/' + engagementId + '/progress';
                  const progress = await ok(await pbcWire182(path, assignee264));
                  const step = progress.steps.find((row: {taskId:string}) => row.taskId === taskId264);
                  assert.ok(step, 'The retained conditional step must stay visible to its assigned staff member');
                  assert.deepEqual([step.requirement, step.applicabilityCondition, step.state],
                    ['CONDITIONAL', sourceCondition264, 'PENDING']);
                  assert.equal(progress.notApplicable, 0);
                  assert.equal(progress.gateOpen, true);
                  return [progress.applicableRequired, progress.pendingRequired, progress.completedRequired,
                    progress.blockedRequired, progress.percentComplete];
                };
                const progressBefore264 = await readConditionalProgress264();
                const read264=await reveal264();
                assert.deepEqual([read264.nativeSimulatedTaskApplicabilityOnly,read264.affectsTaskProgress,read264.engagementId,
                  read264.taskId,read264.taskRevision,read264.canPropose,read264.preview.sourceReceiptId],
                  [true,false,engagementId,taskId264,'1',true,a262.id]);
                assert.match(read264.preview.basisHash,/^[0-9a-f]{64}$/);
                await assertDenied262(await pbcWire182(picked264,assignee264),[403]);
                // A different request must be denied outright, not exposed as an unavailable preview.
                await failure(await pbcWire182(applicability264+'?sourceRequestId='+randomUUID(),proposer264),403,'scope.denied');
                const notReady264=await reveal264(proposer264,applicability264);
                assert.equal(notReady264.canPropose,false);
                assert.equal(notReady264.preview,null);
                const assertActors264=async(slot:string[],full:string)=>assert.deepEqual(
                  [...new Set(await db.roleGrant.findMany({where:{...pbcScope,userId:{in:slot},capability:full,revokedAt:null},
                    select:{userId:true}}).then(rows=>rows.map(r=>r.userId)))].sort(),[...slot].sort());
                await assertActors264([maker264,reviewedBy264],'NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE');
                if(process.env['RUN_NATIVE_SIMULATED_TASK_APPLICABILITY_BROWSER']==='1'){
                  await new Promise<void>((done,reject)=>{
                    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                      env:{...process.env,NATIVE_SIMULATED_TASK_APPLICABILITY_ORIGIN:pbcOrigin,
                        NATIVE_SIMULATED_TASK_APPLICABILITY_ENGAGEMENT_ID:engagementId,NATIVE_SIMULATED_TASK_APPLICABILITY_TASK_ID:taskId264,
                        NATIVE_SIMULATED_TASK_APPLICABILITY_PBC_REQUEST_ID:publishedId182,
                        NATIVE_SIMULATED_TASK_APPLICABILITY_PROPOSER_COOKIE:proposer264.cookie,
                        NATIVE_SIMULATED_TASK_APPLICABILITY_REVIEWER_COOKIE:confirmer264.cookie},stdio:'inherit',
                    });
                    child.once('error',reject);
                    child.once('exit',code=>code===0?done():reject(new Error('Synthetic conditional task browser verification failed.')));
                  });
                }
                const unchosen264=await reveal264();
                const propose264={sourceReceiptId:a262.id,expectedTaskRevision:'1',expectedProposalId:unchosen264.latestProposalId,
                  basisHash:unchosen264.preview.basisHash,reason:'Exact synthetic condition is not applicable in the retained scope.',
                  idempotencyKey:randomUUID(),reviewed:true};
                const proposals264=applicability264+'/proposals', decisions264=applicability264+'/decisions';
                await assertDenied262(await pbcWire182(proposals264,assignee264,propose264),[403]);
                await assertDenied262(await pbcWire182(proposals264,proposer264,{...propose264,sourceReceiptId:v262.id}),[403,409]);
                await assertDenied262(await pbcWire182(proposals264,proposer264,{...propose264,expectedTaskRevision:'2'}),[409]);
                await assertDenied262(await pbcWire182(proposals264,proposer264,{...propose264,reviewed:false}),[400]);
                const proposed264=(await ok(await pbcWire182(proposals264,proposer264,propose264))).value;
                assert.deepEqual((await ok(await pbcWire182(proposals264,proposer264,propose264))).value,proposed264);
                assert.deepEqual(await reveal264(proposer264,applicability264+'/receipts/'+propose264.idempotencyKey),proposed264);
                await assertDenied262(await pbcWire182(applicability264+'/receipts/'+propose264.idempotencyKey,confirmer264),[404]);
                const review264=await reveal264(confirmer264);
                assert.deepEqual([review264.canApprove,review264.proposal.isLatest,review264.proposal.basisCurrent,review264.proposal.decision],
                  [true,true,true,null]);
                const decide264={proposalId:proposed264.proposalId,expectedDecisionId:null,kind:'APPROVE',expectedTaskRevision:'1',
                  basisHash:propose264.basisHash,reason:'Independent review of the exact retained simulated source.',
                  idempotencyKey:randomUUID(),reviewed:true};
                await assertDenied262(await pbcWire182(decisions264,proposer264,decide264),[403]);
                const hold264=await db.engagementHold.create({data:{id:randomUUID(),...pbcScope,kind:'PROFESSIONAL',
                  reason:'Synthetic conditional decision hold',createdAt:new Date()}});
                try {await assertDenied262(await pbcWire182(decisions264,confirmer264,decide264),[409]);}
                finally {await db.engagementHold.update({where:{id:hold264.id},data:{releasedAt:new Date()}});}
                const approved264=(await ok(await pbcWire182(decisions264,confirmer264,decide264))).value;
                assert.deepEqual(await reveal264(confirmer264,applicability264+'/receipts/'+decide264.idempotencyKey),approved264);
                assert.equal((await reveal264(confirmer264)).proposal.decision.kind,'APPROVE');
                assert.deepEqual(await readConditionalProgress264(), progressBefore264);
                const afterApproval264=await db.workTask.findUniqueOrThrow({where:{id:taskId264}});
                assert.deepEqual([afterApproval264.status,afterApproval264.completedAt],[taskBefore264.status,null]);
                assert.equal((await db.workflowTaskBinding.findUniqueOrThrow({where:{id:binding264.id}})).revision,1n);
                const revoke264={...decide264,kind:'REVOKE',expectedDecisionId:approved264.decisionId,idempotencyKey:randomUUID(),
                  reason:'Withdraw the independently reviewed conditional exclusion.'};
                // Withdrawing has no state check of its own: the database refuses it on a closed file, and the reviewer is told why.
                const open264=await db.engagement.findUniqueOrThrow({where:{id:engagementId},select:{state:true}});
                await db.engagement.update({where:{id:engagementId},data:{state:'ARCHIVED_READ_ONLY'}});
                try {await failure(await pbcWire182(decisions264,confirmer264,revoke264),409,'engagement.closed');}
                finally {await changeClosedFile(db,tx=>tx.engagement.update({where:{id:engagementId},data:open264}));}
                const revoked264=(await ok(await pbcWire182(decisions264,confirmer264,revoke264))).value;
                const history264=await reveal264(confirmer264,applicability264+'/history');
                assert.deepEqual(history264.items.slice(0,3).map((x:{id:string;kind:string})=>[x.id,x.kind]),
                  [[revoked264.decisionId,'REVOKE'],[approved264.decisionId,'APPROVE'],[proposed264.proposalId,'PROPOSE']]);
                assert.equal((await reveal264(confirmer264)).proposal.decision.kind,'REVOKE');
                const events264=await db.$queryRaw<Array<{id:string;kind:string;sourceReceiptId:string;basisHash:string;
                  actorUserId:string;workTaskId:string;previousDecisionId:string|null}>>`SELECT id,kind,"sourceReceiptId","basisHash",
                  "actorUserId","workTaskId","previousDecisionId" FROM "NativeSimulatedTaskApplicabilityEvent"
                  WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid
                    AND "workTaskId"=${taskId264}::uuid AND "proposalId"=${proposed264.proposalId}::uuid ORDER BY "occurredAt",kind`;
                assert.deepEqual(events264.map(e=>[e.id,e.kind,e.sourceReceiptId,e.basisHash,e.actorUserId,e.workTaskId,e.previousDecisionId]),
                  [[proposed264.proposalId,'PROPOSE',a262.id,propose264.basisHash,maker264,taskId264,null],
                    [approved264.decisionId,'APPROVE',a262.id,propose264.basisHash,reviewedBy264,taskId264,null],
                    [revoked264.decisionId,'REVOKE',a262.id,propose264.basisHash,reviewedBy264,taskId264,approved264.decisionId]]);
                const taskAfter264=await db.workTask.findUniqueOrThrow({where:{id:taskId264}});
                assert.deepEqual([taskAfter264.status,taskAfter264.completedAt],[taskBefore264.status,null]);
                assert.equal(await db.outboxEvent.count({where:pbcScope}),outboxBefore182);
                afterSimulationPolicyWithdrawal264=async()=>{
                  const blocked=await reveal264();
                  assert.equal(blocked.canPropose,false);
                  assert.equal(blocked.canApprove,false);
                  assert.equal(blocked.preview.basisHash,null);
                  const history=await reveal264(confirmer264,applicability264+'/history');
                  assert.ok(history.items.some((x:{id:string})=>x.id===revoked264.decisionId));
                  assert.deepEqual(await readConditionalProgress264(), progressBefore264);
                };
              }

              assert.equal(await db.nativeParkedPbcPdfTransfer.count({where:{...pbcScope,uploadId:uploadId185,state:'QUEUED',
                dispatchEnabled:false,contentSha256:wholeSha185}}),1);
              assert.equal(await db.outboxEvent.count({where:pbcScope}),outboxBefore182);
              await db.$executeRaw`INSERT INTO "NativePbcSimulationPolicyRevocation" ("policyId","revokedByUserId")
                VALUES (${simulationPolicy262}::uuid,${approver262}::uuid)`;
              await afterSimulationPolicyWithdrawal264();
              await assertDenied262(await pbcWire182(root262,verifyActor262),[403]);
              await assertDenied262(await receipt262(pending262.requestId,transferProof262.requestHash),[403]);
              assert.equal(await operationCount262(),beforeOps262+1n);
            } finally {
              await db.roleGrant.update({where:{id:verifierGrant262.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            }
          }

          if(process.env['RUN_NATIVE_PORTAL_PBC_UPLOAD_BROWSER']==='1'){
            const fieldsBrowser185={...fields182,description:'Separate synthetic approved request for browser-stage PDF.'};
            const pBrowser185={...fieldsBrowser185,requestId:randomUUID(),reviewed:false};
            const pPreviewBrowser185=(await ok(await pbcWire182(proposal182+'/preview',pbcAuth,pBrowser185))).value;
            const pIdBrowser185=(await ok(await pbcWire182(proposal182,pbcAuth,{...pBrowser185,reviewed:true,
              reviewBasis:pPreviewBrowser185.reviewBasis,expectedRequestHash:pPreviewBrowser185.requestHash}))).value;
            const bPub185={...fieldsBrowser185,proposalId:pIdBrowser185,requestId:randomUUID(),reviewed:false};
            const bPubPreview185=(await ok(await pbcWire182(publishPreview182,pbcReviewerAuth,bPub185))).value;
            const bRequest185=(await ok(await pbcWire182(queue182,pbcReviewerAuth,{...bPub185,reviewed:true,
              reviewBasis:bPubPreview185.reviewBasis,expectedRequestHash:bPubPreview185.requestHash}))).value as string;
            assert.equal((await ok(await pbcWire182('/portal/requests/'+bRequest185,parkedClient182))).localPdfUpload,null);
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                env:{...process.env,NATIVE_PORTAL_PBC_UPLOAD_ORIGIN:pbcOrigin,NATIVE_PORTAL_PBC_UPLOAD_ENGAGEMENT_ID:engagementId,
                  NATIVE_PORTAL_PBC_UPLOAD_PBC_REQUEST_ID:bRequest185,NATIVE_PORTAL_PBC_UPLOAD_CLIENT_COOKIE:parkedClient182.cookie,
                  NATIVE_PORTAL_PBC_UPLOAD_REVIEWER_COOKIE:pbcReviewerAuth.cookie,
                  NATIVE_PORTAL_PBC_UPLOAD_PDF_BASE64:Buffer.from(syntheticPdf('Separate browser synthetic PDF only.')).toString('base64')},
                stdio:'inherit',
              });
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native local PBC upload browser verification failed.')));
            });
          }
        } finally {
          if(originalStageFlag185===undefined) delete process.env.NATIVE_PBC_PDF_STAGING_ENABLED;
          else process.env.NATIVE_PBC_PDF_STAGING_ENABLED=originalStageFlag185;
          await declineGrant185();
        }

        if(process.env['RUN_NATIVE_PORTAL_PBC_BROWSER']==='1'){
          // Isolate the optional browser journey from the communications fixture's IP quota.
          await withPbcDraftListener(browserOrigin=>new Promise<void>((done,reject)=>{
            const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
              env:{...process.env,NATIVE_PORTAL_PBC_ORIGIN:browserOrigin,NATIVE_PORTAL_PBC_ENGAGEMENT_ID:engagementId,
                NATIVE_PORTAL_PBC_STAFF_COOKIE:pbcAuth.cookie,NATIVE_PORTAL_PBC_REVIEWER_COOKIE:pbcReviewerAuth.cookie,
                NATIVE_PORTAL_PBC_CLIENT_COOKIE:parkedClient182.cookie,NATIVE_PORTAL_PBC_REVIEWER_ID:pbcReviewerId,
                NATIVE_PORTAL_PBC_MEMBERSHIP_ID:participantGrant.id,NATIVE_PORTAL_PBC_CLIENT_OWNER_ID:participant.id},stdio:'inherit',
            });
            child.once('error',reject);
            child.once('exit',code=>code===0?done():reject(new Error('Native parked PBC browser verification failed.')));
          }));
          assert.equal(await db.outboxEvent.count({where:pbcScope}),outboxBefore182);
        }
      } finally {
        for(const [key,value] of Object.entries(earlierTerms182)) if(value===undefined) delete process.env[key]; else process.env[key]=value;
        await db.roleGrant.update({where:{id:pub182.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
      }

      // Typed plan execution with explicit PBC deferral retains a blocking task without creating or sending a request.
      {
        const planAuthorId = randomUUID(), planPublisherId = randomUUID(), planManagerId = randomUUID();
        await db.user.createMany({ data: [
          { id: planAuthorId, email: 'pbc-template-author@gulf.example', role: 'APPROVER' },
          { id: planPublisherId, email: 'pbc-template-publisher@gulf.example', role: 'APPROVER' },
          { id: planManagerId, email: 'pbc-plan-manager@gulf.example', role: 'APPROVER' },
        ] });
        await db.membership.create({ data: { ...pbcScope, userId: planManagerId, role: 'APPROVER' } });
        await db.roleGrant.createMany({ data: [
          ...[planAuthorId, planPublisherId].map(userId => ({ firmId, userId, capability: 'ENGAGEMENT_READ' as const,
            grantedBy: fixtureUser })),
          ...(['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE'] as const).map(capability => ({
            ...pbcScope, userId: planManagerId, capability, grantedBy: fixtureUser,
          })),
        ] });
        await db.practiceStaffGradeAssignment.createMany({ data: [
          { firmId, userId: pbcPreparerId, grade: 'AUDIT_ASSOCIATE', effectiveFrom: new Date('2025-01-01'), assignedBy: fixtureUser },
          { firmId, userId: planManagerId, grade: 'AUDIT_MANAGER', effectiveFrom: new Date('2025-01-01'), assignedBy: fixtureUser },
        ] });
        const retainedMilestone = await db.engagementMilestonePlan.findFirst({ where: pbcScope, orderBy: { revision: 'desc' } });
        const milestone = retainedMilestone ?? await db.engagementMilestonePlan.create({ data: {
          id: randomUUID(), ...pbcScope, revision: 1n, scheduledByUserId: planManagerId, scheduledAt: new Date(),
          periodEnd: new Date('2026-12-31'), statutoryFilingCutoff: new Date('2027-05-01'),
          fieldworkStartDate: new Date('2027-01-15'), draftReportDate: new Date('2027-03-01'),
          finalReportDate: new Date('2027-04-01'), archiveDeadlineDate: new Date('2027-05-31'), warnings: [],
        } });
        const planAuth = await issuePbcStaff(planManagerId), templateAuthor = await issuePbcStaff(planAuthorId),
          templatePublisher = await issuePbcStaff(planPublisherId);
        // Supported communications is scoped and explicitly incomplete; it never promotes routing into proof of delivery.
        {
          const communications = (auth: { cookie: string } | null = planAuth, target = engagementId) =>
            fetch(pbcOrigin + '/api/ui/engagements/' + target + '/communications',
              { headers: auth === null ? {} : { cookie: auth.cookie } });
          assert.equal((await communications(null)).status, 401);
          await failure(await communications(pbcAuth), 403, 'scope.denied');
          await failure(await communications(planAuth), 403, 'scope.denied');
          const timelineGrant = await db.roleGrant.create({ data: { ...pbcScope, userId: planManagerId,
            capability: 'EXTERNAL_COMMUNICATION_READ', grantedBy: fixtureUser } });
          await failure(await communications(planAuth, engagement), 403, 'scope.denied');
          const unassignedReviewerId = randomUUID();
          await db.user.create({ data: { id: unassignedReviewerId, email: 'unassigned-comms-reviewer@gulf.example', role: 'REVIEWER' } });
          await db.roleGrant.createMany({ data: (['ENGAGEMENT_READ','REVIEW_RESOLVE','EXTERNAL_COMMUNICATION_READ'] as const).map(capability => ({
            ...pbcScope, userId: unassignedReviewerId, capability, grantedBy: fixtureUser,
          })) });
          await failure(await communications(await issuePbcStaff(unassignedReviewerId)), 403, 'scope.denied');
          const initialDispatch = await db.correspondenceDispatchRecord.findUniqueOrThrow({ where: { id: dispatchId } });
          // Reuse the genuine routing snapshot, not the agreement letter: a newer dispatch of
          // that exact letter would (correctly) invalidate the commercial acceptance proof.
          const dispatch = { ...initialDispatch, documentType: 'DOCUMENT_REGISTER', documentReference: 'Register 42',
            documentSha256: createHash('sha256').update('Synthetic register 42').digest('hex') };
          const exactDispatchId = randomUUID(), otherDispatchId = randomUUID();
          await db.correspondenceDispatchRecord.createMany({ data: [
            { ...dispatch, id: exactDispatchId, engagementId, dispatchedAt: new Date('2026-12-14T09:00:00.000Z') },
            { ...dispatch, id: otherDispatchId, engagementId: engagement, dispatchedAt: new Date('2026-12-14T09:00:00.000Z') },
          ] });
          const queuedBefore = await db.commercialNotification.count({ where: { firmId } });
          const initial = await ok(await communications());
          assert.equal(initial.engagementId, engagementId);
          assert.deepEqual(initial.unsupportedSources, ['PBC_PROVIDER_EMAIL', 'AUDIT_DELIVERABLE_NOTIFICATION']);
          assert.equal(Object.hasOwn(initial, 'totalCount'), false);
          assert.equal(initial.supportedCount, initial.entries.length);
          assert.equal(initial.entries.some((entry: { id: string }) => entry.id === otherDispatchId), false);
          assert.equal(initial.entries.filter((entry: { id: string }) => entry.id === voucherEmail.id).length, 1);
          const realVoucher = initial.entries.find((entry: { id: string }) => entry.id === voucherEmail.id);
          const exactDispatch = initial.entries.find((entry: { id: string }) => entry.id === exactDispatchId);
          const wireTime = (dt: Date) => dt.toISOString().replace(/\.(\d{3})Z$/, (_match, milliseconds: string) => '.' + milliseconds + '000Z');
          assert.deepEqual(realVoucher, { id: voucherEmail.id, source: 'COMMERCIAL', kind: 'PAYMENT_VOUCHER',
            subject: voucherEmail.subject, recipient: voucherEmail.recipient, status: 'QUEUED',
            recordedAtUtc: wireTime(voucherEmail.createdAt), deliveredAtUtc: null, sourceLink: '/app/clients/' + clientId });
          assert.deepEqual(exactDispatch, { id: exactDispatchId, source: 'CORRESPONDENCE', kind: dispatch.documentType,
            subject: dispatch.documentReference, recipient: `${dispatch.recipientName} <${dispatch.recipientEmail}>`, status: 'RECORDED',
            recordedAtUtc: '2026-12-14T09:00:00.000000Z', deliveredAtUtc: null, sourceLink: '/app/clients/' + clientId });
          assert.equal(initial.entries.some((entry: object) => Object.hasOwn(entry, 'body') || Object.hasOwn(entry, 'documentId') ||
            Object.hasOwn(entry, 'receiptId')), false);
          assert.ok(!JSON.stringify(initial).includes(voucherEmail.body));
          const bulkIds = Array.from({ length: 201 }, () => randomUUID()).sort();
          await db.correspondenceDispatchRecord.createMany({ data: bulkIds.map(id => ({
            ...dispatch, id, engagementId, dispatchedAt: new Date('2025-12-14T09:00:00.000Z'),
          })) });
          const capped = await ok(await communications());
          assert.equal(capped.supportedCount, initial.supportedCount + bulkIds.length);
          assert.equal(capped.entries.length, 200);
          assert.deepEqual(capped.entries.slice(0, initial.entries.length), initial.entries);
          assert.deepEqual(capped.entries.slice(initial.entries.length).map((entry: { id: string }) => entry.id),
            bulkIds.slice(0, 200 - initial.entries.length));
          assert.equal(await db.commercialNotification.count({ where: { firmId } }), queuedBefore);
          if (process.env.RUN_COMMUNICATIONS_BROWSER === '1') {
            const managerCookie = planAuth.cookie.split(';')[0], staffCookie = pbcAuth.cookie.split(';')[0];
            assert.match(managerCookie, /^auditsphere_session=.+$/);
            assert.match(staffCookie, /^auditsphere_session=.+$/);
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
                'scripts/parity/visual.config.ts'], {
                  env: { ...process.env, COMMUNICATIONS_ORIGIN: pbcOrigin, COMMUNICATIONS_MANAGER_COOKIE: managerCookie,
                    COMMUNICATIONS_ENGAGEMENT_ID: engagementId, COMMUNICATIONS_STAFF_COOKIE: staffCookie },
                  stdio: 'inherit',
                });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Communications timeline browser failed.')));
            });
            assert.equal(await db.commercialNotification.count({ where: { firmId } }), queuedBefore);
          }
          await db.roleGrant.update({ where: { id: timelineGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          await failure(await communications(), 403, 'scope.denied');
        }
        // Exercise the manual event owner independently from the native PBC workflow and its limits.
        await withPbcDraftListener(async eventOrigin => {
          const eventBase = eventOrigin + '/api/ui/engagements/' + engagementId + '/completion/subsequent-events';
          const eventCall = (suffix: string, auth: Record<string, string> = pbcAuth, body?: object) => fetch(eventBase + suffix, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          const eventState = (auth = pbcAuth, id?: string) =>
            eventCall('/state' + (id ? '?selectedRecordId=' + id : ''), auth).then(ok);
          const absent = await eventState();
          assert.equal(absent.nativeManualEvents, true);
          assert.equal(absent.selectedRecordId, null);
          assert.equal(absent.record, null);
          assert.equal(absent.expectedRevision, '0');
          assert.equal(absent.canPrepare, true);
          assert.equal(absent.canReview, false);
          assert.match(absent.reviewBasis, /^[a-f0-9]{64}$/);
          const before = await ok(await eventCall(''));
          assert.equal(before.nativeManualEvents, true);
          assert.equal(before.hasMore, false);
          assert.deepEqual(before.records, []);
          assert.equal((await eventCall('/state', {})).status, 401);
          await failure(await eventCall('/state?selectedRecordId=' + randomUUID()), 403, 'scope.denied');
          const baseFields = { procedureId: null, periodEndDate: '2026-12-31', eventDate: '2027-01-15',
            description: 'Synthetic independent manual event', classification: 'NON_ADJUSTING',
            adjustmentRequired: false, disclosureRequired: false, disclosureReference: null,
            rationale: 'Conditions arose after the reporting period.', currency: 'QAR', financialEffect: '1.000001',
            evidenceReferences: ['Synthetic event workpaper reference'] };
          const bodyFor = (state: { expectedRevision: string; reviewBasis: string; selectedRecordId: string | null },
            fields: object | null) => ({ requestId: randomUUID(), expectedRevision: state.expectedRevision,
            reviewBasis: state.reviewBasis, selectedRecordId: state.selectedRecordId, fields });
          const initial = bodyFor(absent, baseFields);
          await failure(await eventCall('/prepare/preview', { cookie: pbcAuth.cookie }, initial), 403, 'csrf.invalid');
          await failure(await eventCall('/prepare/preview', pbcAuth, { ...initial, fields: {
            ...baseFields, financialEffect: 1.000001,
          } }), 400, 'request.invalid');
          await failure(await eventCall('/prepare/preview', pbcAuth, { ...initial, reviewBasis: '0'.repeat(64) }), 409, 'generation.stale');
          const preparePreview = async (input: object) => (await ok(await eventCall('/prepare/preview', pbcAuth, input))).value;
          const confirm = (input: object, preview: { requestHash: string }) =>
            ({ ...input, expectedRequestHash: preview.requestHash, reviewed: true });
          const initialPreview = await preparePreview(initial);
          assert.equal(initialPreview.action, 'PREPARE');
          assert.equal(initialPreview.canProceed, true);
          assert.equal(initialPreview.currentRecord, null);
          assert.match(initialPreview.requestHash, /^[a-f0-9]{64}$/);
          await failure(await eventCall('/prepare', pbcAuth, { ...confirm(initial, initialPreview), reviewed: false }), 400, 'request.invalid');
          const initialCommand = confirm(initial, initialPreview);
          const [first, retry] = await Promise.all([
            eventCall('/prepare', pbcAuth, initialCommand).then(ok),
            eventCall('/prepare', pbcAuth, initialCommand).then(ok),
          ]);
          const event = first.value.result, eventReview = '/' + event.id + '/review';
          assert.deepEqual(first, retry);
          assert.equal(event.revision, '1');
          assert.equal(event.recordedByUserId, pbcPreparerId);
          assert.equal(event.financialEffect, '1.000001');
          assert.equal(event.reviewedByUserId, null);
          assert.deepEqual(event.evidenceReferences, baseFields.evidenceReferences);
          assert.equal(first.value.subsequentEventReviewId, event.id);
          await failure(await eventCall('/prepare', pbcAuth, { ...initialCommand, fields: {
            ...baseFields, rationale: 'Different retained intent.',
          } }), 409, 'idempotency.conflict');
          const receiptUrl = (cmd: { requestId: string }, preview: { requestHash: string }) =>
            '/receipts/' + cmd.requestId + '?requestHash=' + preview.requestHash;
          assert.deepEqual(await ok(await eventCall(receiptUrl(initial, initialPreview))), { found: true, receipt: first.value });
          assert.deepEqual(await ok(await eventCall(receiptUrl(initial, initialPreview), pbcReviewerAuth)), { found: false, receipt: null });
          const preparerState = await eventState(pbcAuth, event.id);
          assert.equal(preparerState.canReview, false);
          const selfReview = bodyFor(preparerState, null);
          const selfPreview = (await ok(await eventCall(eventReview + '/preview', pbcAuth, selfReview))).value;
          assert.equal(selfPreview.canProceed, false);
          assert.ok(selfPreview.blockers.length > 0);
          assert.match(selfPreview.requestHash, /^[a-f0-9]{64}$/);
          await failure(await eventCall(eventReview, pbcAuth, confirm(selfReview, selfPreview)), 409, 'gate.blocked');
          const independentState = await eventState(pbcReviewerAuth, event.id);
          assert.equal(independentState.canReview, true);
          assert.equal(independentState.expectedRevision, '1');
          const reviewed = bodyFor(independentState, null);
          // A mismatched request and path are invalid before lookup; a well-formed unknown target is scoped out.
          const unknownEvent = randomUUID();
          await failure(await eventCall('/' + unknownEvent + '/review/preview', pbcReviewerAuth, reviewed), 400, 'request.invalid');
          await failure(await eventCall('/' + unknownEvent + '/review/preview', pbcReviewerAuth,
            { ...reviewed, selectedRecordId: unknownEvent }), 403, 'scope.denied');
          const reviewPreview = (await ok(await eventCall(eventReview + '/preview', pbcReviewerAuth, reviewed))).value;
          assert.equal(reviewPreview.canProceed, true);
          const reviewReceipt = (await ok(await eventCall(eventReview, pbcReviewerAuth, confirm(reviewed, reviewPreview)))).value;
          assert.equal(reviewReceipt.result.revision, '2');
          assert.equal(reviewReceipt.result.reviewedRevision, '1');
          assert.equal(reviewReceipt.result.reviewedByUserId, pbcReviewerId);
          assert.equal(reviewReceipt.result.recordedByUserId, pbcPreparerId);
          assert.ok(reviewReceipt.result.reviewedAt);
          const latest = await eventState(pbcAuth, event.id);
          const amendedFields = { ...baseFields, rationale: 'Pending further corroboration.',
            classification: 'PENDING_ASSESSMENT', financialEffect: null, evidenceReferences: [] };
          const amendment = bodyFor(latest, amendedFields);
          await failure(await eventCall('/prepare/preview', pbcAuth, { ...amendment,
            expectedRevision: preparerState.expectedRevision, reviewBasis: preparerState.reviewBasis }), 409, 'generation.stale');
          const amendmentPreview = await preparePreview(amendment);
          assert.equal(amendmentPreview.canProceed, true);
          const amendmentReceipt = (await ok(await eventCall('/prepare', pbcAuth, confirm(amendment, amendmentPreview)))).value;
          assert.equal(amendmentReceipt.result.id, event.id);
          assert.equal(amendmentReceipt.result.revision, '3');
          assert.equal(amendmentReceipt.result.classification, 'PENDING_ASSESSMENT');
          assert.equal(amendmentReceipt.result.reviewedByUserId, null);
          assert.equal(amendmentReceipt.result.reviewedAt, null);
          assert.deepEqual(await ok(await eventCall(receiptUrl(reviewed, reviewPreview), pbcReviewerAuth)), { found: true, receipt: reviewReceipt });
          const pendingState = await eventState(pbcReviewerAuth, event.id);
          assert.equal(pendingState.canReview, false);
          const pending = bodyFor(pendingState, null);
          const pendingPreview = (await ok(await eventCall(eventReview + '/preview', pbcReviewerAuth, pending))).value;
          assert.equal(pendingPreview.canProceed, false);
          assert.match(pendingPreview.requestHash, /^[a-f0-9]{64}$/);
          await failure(await eventCall(eventReview, pbcReviewerAuth, confirm(pending, pendingPreview)), 409, 'gate.blocked');
          assert.deepEqual(await ok(await eventCall(receiptUrl(pending, pendingPreview), pbcReviewerAuth)), { found: false, receipt: null });
          const listed = await ok(await eventCall(''));
          assert.equal(listed.nativeManualEvents, true);
          assert.equal(listed.hasMore, false);
          assert.deepEqual(listed.records, [amendmentReceipt.result]);

          // Go through the table owner, rather than relying on API grants or HTTP checks to reject mutation.
          for (const [table, identity] of [
            ['NativeSubsequentEvent', 'id'],
            ['NativeSubsequentEventRevision', 'eventId'],
            ['NativeSubsequentEventReceipt', 'eventId'],
          ] as const) {
            await assert.rejects(db.$executeRawUnsafe(
              `UPDATE "${table}" SET "${identity}"="${identity}" WHERE "${identity}"=$1::uuid`, event.id
            ), /append-only/);
            await assert.rejects(db.$executeRawUnsafe(
              `DELETE FROM "${table}" WHERE "${identity}"=$1::uuid`, event.id
            ), /append-only/);
            await assert.rejects(db.$executeRawUnsafe(`TRUNCATE TABLE "${table}" CASCADE`), /append-only/);
          }

          const orphanId = randomUUID();
          await assert.rejects(db.$transaction(async tx => {
            await tx.nativeSubsequentEvent.create({ data: {
              ...pbcScope, id: orphanId, eventDate: new Date('2027-02-01'), description: 'Synthetic orphan event',
              recordedByUserId: pbcPreparerId,
            } });
            // No SET CONSTRAINTS here: the transaction must fail at COMMIT, not merely in application code.
          }), /first retained preparation receipt/);
          assert.equal(await db.nativeSubsequentEvent.count({ where: { id: orphanId } }), 0);

          const injectedFields = { ...amendedFields, rationale: 'Synthetic direct authoring probe.' };
          const tryDirectRevision = (expectedRevision: bigint, actorId: string, epoch: bigint, requestId = randomUUID()) =>
            db.$transaction(async tx => {
              const recordedAt = new Date();
              const resultRevision = expectedRevision + 1n;
              await tx.nativeSubsequentEventRevision.create({ data: {
                ...pbcScope, eventId: event.id, revision: resultRevision, action: 'PREPARE',
                periodEndDate: new Date(injectedFields.periodEndDate), classification: injectedFields.classification,
                adjustmentRequired: injectedFields.adjustmentRequired, disclosureRequired: injectedFields.disclosureRequired,
                disclosureReference: injectedFields.disclosureReference, rationale: injectedFields.rationale,
                currency: injectedFields.currency, financialEffect: null, evidenceReferences: [], recordedAt,
              } });
              const requestHash = 'a'.repeat(64), reviewBasis = 'b'.repeat(64);
              await tx.nativeSubsequentEventReceipt.create({ data: {
                ...pbcScope, id: randomUUID(), eventId: event.id, resultRevision, actorId, actorEpoch: epoch,
                requestId, requestHash, reviewBasis, action: 'PREPARE', expectedRevision,
                inputJson: JSON.stringify({ selectedRecordId: event.id, fields: injectedFields }),
                previewJson: JSON.stringify({ requestId, action: 'PREPARE', requestHash, reviewBasis, canProceed: true,
                  expectedRevision: String(expectedRevision), currentRecord: { id: event.id, revision: String(expectedRevision) } }),
              } });
            });
          await assert.rejects(tryDirectRevision(4n, pbcPreparerId, 0n), /exact retained predecessor/);
          await assert.rejects(tryDirectRevision(3n, pbcReviewerId, 0n), /original author/);
          await assert.rejects(tryDirectRevision(3n, checker, 0n), /exact current staff seat/);
          await assert.rejects(tryDirectRevision(3n, pbcPreparerId, 1n), /stale staff session/);
          await assert.rejects(tryDirectRevision(3n, pbcPreparerId, 0n, initial.requestId), /unique constraint/i);
          const retainedEvent = await db.nativeSubsequentEvent.findUniqueOrThrow({
            where: { id: event.id }, include: { revisions: { orderBy: { revision: 'asc' }, include: { receipt: true } } },
          });
          assert.deepEqual(retainedEvent.revisions.map(r => [r.revision, r.action, r.reviewedByUserId, r.receipt?.requestId]), [
            [1n, 'PREPARE', null, initial.requestId], [2n, 'REVIEW', pbcReviewerId, reviewed.requestId],
            [3n, 'PREPARE', null, amendment.requestId],
          ]);
          assert.deepEqual(await ok(await eventCall(receiptUrl(initial, initialPreview))), { found: true, receipt: first.value });
          assert.deepEqual((await ok(await eventCall(''))).records, [amendmentReceipt.result]);
        });
        if (process.env.RUN_SUBSEQUENT_EVENTS_BROWSER === '1') {
          await withPbcDraftListener(async eventOrigin => {
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
                'scripts/parity/visual.config.ts'], { stdio: 'inherit', env: { ...process.env,
                  SUBSEQUENT_EVENTS_ORIGIN: eventOrigin, SUBSEQUENT_EVENTS_ENGAGEMENT_ID: engagementId,
                  SUBSEQUENT_EVENTS_PERIOD_END: '2026-12-31',
                  SUBSEQUENT_EVENTS_PREPARER_COOKIE: pbcAuth.cookie.split(';')[0],
                  SUBSEQUENT_EVENTS_REVIEWER_COOKIE: pbcReviewerAuth.cookie.split(';')[0],
                } });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Subsequent events browser failed.')));
            });
          });
        }
        // Manual opening verification exercises exact decimal arithmetic and independent retained approval.
        await withPbcDraftListener(async openingOrigin => {
          const base = openingOrigin + '/api/ui/engagements/' + engagementId + '/completion/opening-balances';
          const asOfDate = '2026-01-02';
          const call = (path: string, auth: Record<string, string> = pbcAuth, body?: object) => fetch(base + path, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          const state = (auth = pbcAuth) => call('/state?asOfDate=' + asOfDate, auth).then(ok);
          const preview = async (path: string, body: object, auth = pbcAuth) =>
            (await ok(await call(path + '/preview', auth, body))).value;
          const confirm = (body: object, p: { requestHash: string }) => ({ ...body, reviewed: true, expectedRequestHash: p.requestHash });
          const execute = async (path: string, body: object, p: { requestHash: string }, auth = pbcAuth) =>
            (await ok(await call(path, auth, confirm(body, p)))).value;
          const request = (s: { expectedRevision: string; reviewBasis: string; record: { id: string } | null },
            fields: object | null, comment: string | null = null) => ({
            requestId: randomUUID(), expectedRevision: s.expectedRevision, reviewBasis: s.reviewBasis,
            expectedVerificationId: s.record?.id ?? null, fields, comment,
          });
          const contents = { procedureId: null, priorPeriodId: null, priorReference: 'Synthetic approved prior audit schedule',
            asOfDate, currency: 'QAR', openingSignedTotal: '-110.000001', agreedSignedTotal: '-110',
            accountingPoliciesConsistent: true, rationale: 'Manual verification reconciles signed carried-forward balances.',
            evidenceReferences: ['Synthetic prior account reconciliation, section 4'] };
          assert.equal((await call('/state?asOfDate=' + asOfDate, {})).status, 401);
          const empty = await state();
          assert.equal(empty.nativeManualOpeningBalances, true);
          assert.equal(empty.asOfDate, asOfDate);
          assert.equal(empty.expectedRevision, '0');
          assert.equal(empty.record, null);
          assert.equal(empty.canReview, false);
          assert.equal(empty.canPrepare, true);
          assert.match(empty.reviewBasis, /^[a-f0-9]{64}$/);
          await failure(await call('/' + randomUUID()), 403, 'scope.denied');
          const prepare = request(empty, contents);
          await failure(await call('/prepare/preview', { cookie: pbcAuth.cookie }, prepare), 403, 'csrf.invalid');
          await failure(await call('/prepare/preview', pbcAuth, { ...prepare, fields: { ...contents, openingSignedTotal: -110.000001 } }), 400, 'request.invalid');
          await failure(await call('/prepare/preview', pbcAuth, { ...prepare, fields: { ...contents, evidenceReferences: [' '] } }), 400, 'request.invalid');
          await failure(await call('/prepare/preview', pbcAuth, { ...prepare, fields: { ...contents, procedureId: randomUUID() } }), 403, 'scope.denied');
          await failure(await call('/prepare/preview', pbcAuth, { ...prepare, fields: { ...contents, priorPeriodId: randomUUID() } }), 403, 'scope.denied');
          await failure(await call('/prepare/preview', pbcAuth, { ...prepare, reviewBasis: '0'.repeat(64) }), 409, 'revision.stale');
          const initialPreview = await preview('/prepare', prepare);
          assert.equal(initialPreview.canProceed, true);
          assert.equal(initialPreview.currentRecord, null);
          assert.match(initialPreview.requestHash, /^[a-f0-9]{64}$/);
          await failure(await call('/prepare', pbcAuth, { ...confirm(prepare, initialPreview), reviewed: false }), 400, 'request.invalid');
          const initial = await execute('/prepare', prepare, initialPreview);
          const id: string = initial.result.id;
          const reviewPath = '/' + id + '/review';
          assert.equal(initial.verificationId, id);
          assert.equal(initial.result.revision, '1');
          assert.equal(initial.result.recordedByUserId, pbcPreparerId);
          assert.equal(initial.result.differenceAmount, '-0.000001');
          assert.equal(initial.result.conclusion, 'DIFFERENCES_UNRESOLVED');
          assert.equal(initial.result.comparisonResolved, false);
          assert.equal(initial.result.currentIndependentReview, false);
          assert.deepEqual(await ok(await call('/' + id)), initial.result);
          assert.deepEqual(await execute('/prepare', prepare, initialPreview), initial);
          await failure(await call('/prepare', pbcAuth, confirm({ ...prepare, fields: { ...contents, rationale: 'Alternate basis.' } },
            initialPreview)), 409, 'idempotency.conflict');
          const receipt = (cmd: { requestId: string }, p: { requestHash: string }, auth = pbcAuth) =>
            call('/receipts/' + cmd.requestId + '?requestHash=' + p.requestHash, auth).then(ok);
          assert.deepEqual(await receipt(prepare, initialPreview), { found: true, receipt: initial });
          assert.deepEqual(await receipt(prepare, initialPreview, pbcReviewerAuth), { found: false, receipt: null });
          const unresolved = request(await state(pbcReviewerAuth), null);
          const unresolvedReview = await preview(reviewPath, unresolved, pbcReviewerAuth);
          assert.equal(unresolvedReview.canProceed, false);
          assert.ok(unresolvedReview.blockers.length > 0);
          await failure(await call(reviewPath, pbcReviewerAuth, confirm(unresolved, unresolvedReview)), 409, 'gate.blocked');
          const resolved = request(await state(), { ...contents, openingSignedTotal: '-110.000000', accountingPoliciesConsistent: false });
          const resolvedPreview = await preview('/prepare', resolved);
          assert.equal(resolvedPreview.canProceed, true);
          const second = await execute('/prepare', resolved, resolvedPreview);
          assert.equal(second.result.id, id);
          assert.equal(second.result.revision, '2');
          assert.equal(second.result.differenceAmount, '0');
          assert.equal(second.result.conclusion, 'DIFFERENCES_RESOLVED');
          assert.equal(second.result.comparisonResolved, true);
          assert.equal(second.result.currentIndependentReview, false);
          const self = request(await state(), null);
          const selfPreview = await preview(reviewPath, self);
          assert.equal(selfPreview.canProceed, false);
          await failure(await call(reviewPath, pbcAuth, confirm(self, selfPreview)), 409, 'gate.blocked');
          const reviewState = await state(pbcReviewerAuth);
          assert.equal(reviewState.canReview, true);
          assert.equal(reviewState.canPrepare, false);
          const review = request(reviewState, null, 'Independently checked signed amounts and purpose.');
          await failure(await call('/' + randomUUID() + '/review/preview', pbcReviewerAuth, review), 403, 'scope.denied');
          await failure(await call(reviewPath + '/preview', pbcReviewerAuth, unresolved), 409, 'revision.stale');
          const reviewPreview = await preview(reviewPath, review, pbcReviewerAuth);
          const third = await execute(reviewPath, review, reviewPreview, pbcReviewerAuth);
          assert.equal(third.result.revision, '3');
          assert.equal(third.result.reviewedBasisRevision, '2');
          assert.equal(third.result.reviewedByUserId, pbcReviewerId);
          assert.equal(third.result.recordedByUserId, pbcPreparerId);
          assert.equal(third.result.currentIndependentReview, true);
          assert.equal(third.result.reviewComment, review.comment);
          assert.ok(third.result.reviewedAt);
          assert.equal((await state(pbcReviewerAuth)).canReview, false);
          const amendment = request(await state(), { ...contents, openingSignedTotal: '-110', rationale: 'Reverified accounting policy basis.' });
          const amendmentPreview = await preview('/prepare', amendment);
          const fourth = await execute('/prepare', amendment, amendmentPreview);
          assert.equal(fourth.result.id, id);
          assert.equal(fourth.result.revision, '4');
          assert.equal(fourth.result.conclusion, 'AGREED');
          assert.equal(fourth.result.comparisonResolved, true);
          assert.equal(fourth.result.currentIndependentReview, false);
          assert.equal(fourth.result.reviewedByUserId, null);
          assert.equal(fourth.result.reviewedAt, null);
          assert.equal(fourth.result.reviewedBasisRevision, '2');
          assert.equal(fourth.result.reviewComment, review.comment);
          assert.deepEqual(await ok(await call('/' + id, pbcReviewerAuth)), fourth.result);
          assert.deepEqual(await receipt(review, reviewPreview, pbcReviewerAuth), { found: true, receipt: third });
          assert.equal((await state(pbcReviewerAuth)).canReview, true);

          // These writes use the fixture's DB owner, not the HTTP permission layer.
          for (const [table, identity] of [
            ['NativeOpeningBalanceVerification', 'id'],
            ['NativeOpeningBalanceRevision', 'verificationId'],
            ['NativeOpeningBalanceReceipt', 'verificationId'],
          ] as const) {
            await assert.rejects(db.$executeRawUnsafe(
              `UPDATE "${table}" SET "${identity}"="${identity}" WHERE "${identity}"=$1::uuid`, id
            ), /append-only/);
            await assert.rejects(db.$executeRawUnsafe(
              `DELETE FROM "${table}" WHERE "${identity}"=$1::uuid`, id
            ), /append-only/);
            await assert.rejects(db.$executeRawUnsafe(`TRUNCATE TABLE "${table}" CASCADE`), /append-only/);
          }
          const orphanId = randomUUID();
          await assert.rejects(db.$transaction(async tx => {
            await tx.nativeOpeningBalanceVerification.create({ data: {
              ...pbcScope, id: orphanId, asOfDate: new Date('2026-01-03'), recordedByUserId: pbcPreparerId,
            } });
            // Let the deferred check fire at actual COMMIT.
          }), /first retained preparation receipt/);
          assert.equal(await db.nativeOpeningBalanceVerification.count({ where: { id: orphanId } }), 0);

          const tryDirectPrepare = (expectedRevision: bigint, options: {
            author?: string; epoch?: bigint; requestId?: string; reviewBasisRevision?: bigint | null;
            history?: string | null; opening?: string; agreed?: string; evidence?: string[]; claimedOpening?: string;
          } = {}) => db.$transaction(async tx => {
            const resultRevision = expectedRevision + 1n;
            const opening = options.opening ?? '-110', agreed = options.agreed ?? '-110';
            const evidenceReferences = options.evidence ?? contents.evidenceReferences;
            const requestId = options.requestId ?? randomUUID();
            const requestHash = 'a'.repeat(64), reviewBasis = 'b'.repeat(64);
            const comment = review.comment;
            await tx.nativeOpeningBalanceRevision.create({ data: {
              ...pbcScope, verificationId: id, revision: resultRevision, action: 'PREPARE',
              priorReference: contents.priorReference, currency: contents.currency,
              openingSignedTotal: opening, agreedSignedTotal: agreed, accountingPoliciesConsistent: true,
              rationale: contents.rationale, evidenceReferences, recordedAt: new Date(),
              reviewedBasisRevision: options.reviewBasisRevision === undefined ? 2n : options.reviewBasisRevision,
              reviewComment: options.history === undefined ? comment : options.history,
            } });
            await tx.nativeOpeningBalanceReceipt.create({ data: {
              ...pbcScope, id: randomUUID(), verificationId: id, resultRevision,
              actorId: options.author ?? pbcPreparerId, actorEpoch: options.epoch ?? 0n,
              requestId, requestHash, reviewBasis, action: 'PREPARE', expectedRevision,
              inputJson: JSON.stringify({ expectedRevision: String(expectedRevision), reviewBasis, expectedVerificationId: id,
                fields: { ...contents, openingSignedTotal: options.claimedOpening ?? opening, agreedSignedTotal: agreed, evidenceReferences }, comment: null }),
              previewJson: JSON.stringify({ requestId, action: 'PREPARE', requestHash, reviewBasis, canProceed: true,
                expectedRevision: String(expectedRevision), currentRecord: { id, revision: String(expectedRevision) } }),
            } });
          });
          await assert.rejects(tryDirectPrepare(5n), /exact retained predecessor/);
          await assert.rejects(tryDirectPrepare(4n, { author: pbcReviewerId }), /original author/);
          await assert.rejects(tryDirectPrepare(4n, { author: checker }), /exact current staff seat/);
          await assert.rejects(tryDirectPrepare(4n, { epoch: 1n }), /stale staff session/);
          await assert.rejects(tryDirectPrepare(4n, { reviewBasisRevision: null, history: null }), /cannot rewrite historical review/);
          await assert.rejects(tryDirectPrepare(4n, { history: 'Forged independent review comment.' }), /cannot rewrite historical review/);
          await assert.rejects(tryDirectPrepare(4n, { claimedOpening: '-110.000001' }), /exact persisted operands/);
          await assert.rejects(tryDirectPrepare(4n, { opening: '9999999999999.999999', agreed: '-9999999999999.999999' }), /numeric field overflow|numeric value out of range|22003/i);
          await assert.rejects(tryDirectPrepare(4n, { evidence: [] }), /check constraint|23514/i);
          await assert.rejects(tryDirectPrepare(4n, { requestId: prepare.requestId }), /unique constraint/i);
          const persisted = await db.nativeOpeningBalanceVerification.findUniqueOrThrow({
            where: { id }, include: { revisions: { orderBy: { revision: 'asc' }, include: { receipt: true } } },
          });
          assert.deepEqual(persisted.revisions.map(r => [r.revision, r.conclusion, r.reviewedByUserId, r.reviewedBasisRevision,
            r.reviewComment, r.receipt?.requestId]), [
            [1n, 'DIFFERENCES_UNRESOLVED', null, null, null, prepare.requestId],
            [2n, 'DIFFERENCES_RESOLVED', null, null, null, resolved.requestId],
            [3n, 'DIFFERENCES_RESOLVED', pbcReviewerId, 2n, review.comment, review.requestId],
            [4n, 'AGREED', null, 2n, review.comment, amendment.requestId],
          ]);
          assert.deepEqual(await receipt(prepare, initialPreview), { found: true, receipt: initial });
          assert.deepEqual(await receipt(review, reviewPreview, pbcReviewerAuth), { found: true, receipt: third });
          assert.deepEqual(await ok(await call('/' + id, pbcReviewerAuth)), fourth.result);
        });
        if (process.env.RUN_OPENING_BALANCES_BROWSER === '1') {
          await withPbcDraftListener(async openingOrigin => {
            await new Promise<void>((done, reject) => {
              const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
                'scripts/parity/visual.config.ts'], { stdio: 'inherit', env: { ...process.env,
                  OPENING_BALANCES_ORIGIN: openingOrigin, OPENING_BALANCES_ENGAGEMENT_ID: engagementId,
                  OPENING_BALANCES_AS_OF_DATE: '2026-01-01',
                  OPENING_BALANCES_PREPARER_COOKIE: pbcAuth.cookie.split(';')[0],
                  OPENING_BALANCES_REVIEWER_COOKIE: pbcReviewerAuth.cookie.split(';')[0],
                } });
              child.once('error', reject);
              child.once('exit', code => code === 0 ? done() : reject(new Error('Opening balances browser failed.')));
            });
          });
        }

        // 142: real scoped FSA findings, with immutable reviewed response and designations only.
        await withPbcDraftListener(async findingOrigin => {
          const rpc = (path: string, actor: Record<string,string> = pbcAuth, body?: object) =>
            fetch(findingOrigin + '/api/ui' + path, { method: body === undefined ? 'GET' : 'POST',
              headers: {...actor,...(body===undefined?{}:{'content-type':'application/json'})},
              ...(body===undefined?{}:{body:JSON.stringify(body)}) });
          const planPath='/engagements/'+engagementId+'/audit-plan';
          const draft={findingType:'CONTROL_DEFICIENCY',impactDescription:'Synthetic manual findings evidence',monetaryAmount:'10.000001'};
          const add = (obj: object = draft, actor = pbcAuth, path=planPath) => rpc(path+'/findings',actor,obj);
          await failure(await add(),403,'scope.denied');
          const respondPower=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
            capability:'NATIVE_FINDING_RESPOND',grantedBy:fixtureUser}});
          const designatePower=await db.roleGrant.create({data:{...pbcScope,userId:planManagerId,
            capability:'NATIVE_FINDING_DESIGNATE',grantedBy:fixtureUser}});
          await failure(await add({...draft,monetaryAmount:'0.0000001'}),400,'request.invalid');
          await failure(await add(draft,{cookie:pbcAuth.cookie} as typeof pbcAuth),403,'csrf.invalid');
          await failure(await add(draft,pbcAuth,'/engagements/'+engagement+'/audit-plan'),403,'scope.denied');
          const creation=(await ok(await add())).value;
          const id=creation.findingId;
          assert.match(id,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
          assert.deepEqual([creation.findingType,creation.corrected,creation.status],[draft.findingType,false,'OPEN']);
          const record='/findings/'+id, commandPath=record+'/commands';
          const state=(actor=pbcAuth)=>rpc(commandPath+'/state',actor).then(ok);
          const first=await state();
          assert.deepEqual([first.finding.findingId,first.finding.engagementId,first.finding.monetaryAmount,first.finding.revision,
            first.finding.managementResponse,first.canRecordResponse,first.canDesignate],[id,engagementId,'10.000001','1',null,true,false]);
          const firstProjected=await ok(await rpc(record));
          assert.equal(firstProjected.findingId ?? firstProjected.id,id);
          const originRow=await db.nativeAuditFinding.findUniqueOrThrow({where:{id}});
          const getPlan=await ok(await rpc(planPath));
          assert.ok(getPlan.findings.some((finding:{id?:string;findingId?:string})=>(finding.findingId??finding.id)===id));
          const request={requestId:randomUUID(),expectedRevision:'1',reviewBasis:first.reviewBasis,
            fields:{action:'RECORD_RESPONSE',response:{managementResponse:'Synthetic management response',corrected:true},designation:null},
            expectedRequestHash:null,reviewed:false};
          const preview=(await ok(await rpc(commandPath+'/preview',pbcAuth,request))).value;
          assert.deepEqual([preview.canProceed,preview.before.revision,preview.nextRevision],[true,'1','2']);
          assert.match(preview.requestHash,/^[a-f0-9]{64}$/);
          const action={...request,expectedRequestHash:preview.requestHash,reviewed:true};
          await failure(await rpc(commandPath+'/actions',pbcAuth,{...action,reviewed:false}),400,'request.invalid');
          const changed=await rpc(commandPath+'/actions',pbcAuth,{...action,expectedRequestHash:'f'.repeat(64)});
          assert.ok(!changed.ok,await changed.clone().text());
          const receipt=(await ok(await rpc(commandPath+'/actions',pbcAuth,action))).value;
          assert.deepEqual([receipt.findingId,receipt.actorId,receipt.amendment.before.revision,receipt.amendment.after.revision,
            receipt.amendment.after.status,receipt.amendment.after.managementResponse],
          [id,pbcPreparerId,'1','2','CORRECTED',request.fields.response.managementResponse]);
          assert.deepEqual((await ok(await rpc(commandPath+'/actions',pbcAuth,action))).value,receipt);
          const recovery=commandPath+'/receipts/'+request.requestId+'?requestHash='+preview.requestHash;
          assert.deepEqual(await ok(await rpc(recovery)),{found:true,receipt});
          assert.deepEqual(await ok(await rpc(recovery,planAuth)),{found:false,receipt:null});
          const conflict=await rpc(commandPath+'/actions',pbcAuth,{...action,fields:{...action.fields,
            response:{managementResponse:'Different replay intent',corrected:true}}});
          assert.ok(!conflict.ok,await conflict.clone().text());
          const manager=await state(planAuth);
          assert.deepEqual([manager.finding.revision,manager.canRecordResponse,manager.canDesignate],['2',false,true]);
          const letter = async (kind:'DESIGNATE_MANAGEMENT_LETTER'|'UNDESIGNATE_MANAGEMENT_LETTER', revision:string) => {
            const now=await state(planAuth);
            const propose={requestId:randomUUID(),expectedRevision:revision,reviewBasis:now.reviewBasis,
              fields:{action:kind,response:null,designation:kind==='DESIGNATE_MANAGEMENT_LETTER'?{recommendation:'Synthetic metadata recommendation'}:null},
              expectedRequestHash:null,reviewed:false};
            const checked=(await ok(await rpc(commandPath+'/preview',planAuth,propose))).value;
            assert.equal(checked.canProceed,true);
            await failure(await rpc(commandPath+'/actions',pbcAuth,
              {...propose,reviewed:true,expectedRequestHash:checked.requestHash}),403,'scope.denied');
            return (await ok(await rpc(commandPath+'/actions',planAuth,
              {...propose,reviewed:true,expectedRequestHash:checked.requestHash}))).value;
          };
          const designated=await letter('DESIGNATE_MANAGEMENT_LETTER','2');
          assert.deepEqual([designated.amendment.after.revision,designated.amendment.after.letterDesignatedByUserId,
            designated.amendment.after.letterRecommendation],['3',planManagerId,'Synthetic metadata recommendation']);
          const undesignated=await letter('UNDESIGNATE_MANAGEMENT_LETTER','3');
          assert.deepEqual([undesignated.amendment.after.revision,undesignated.amendment.after.letterDesignatedAt,
            undesignated.amendment.after.letterDesignatedByUserId,undesignated.amendment.after.letterRecommendation],['4',null,null,null]);
          assert.deepEqual(await db.nativeAuditFinding.findUniqueOrThrow({where:{id}}),originRow);
          assert.equal(await db.nativeAuditFindingAmendment.count({where:{findingId:id}}),3);
          assert.deepEqual(await ok(await rpc(recovery)),{found:true,receipt});
          // 170: old paths may only execute the same previously reviewed native command.
          {
            const directFinding=(await ok(await add({...draft,impactDescription:'Synthetic direct finding adapter evidence'}))).value;
            const directId=directFinding.findingId as string;
            const directRoot='/findings/'+directId;
            const originBefore=await db.nativeAuditFinding.findUniqueOrThrow({where:{id:directId}});
            const countBefore=await db.commercialNotification.count({where:{firmId}});
            const executeReviewedDirect=async(suffix:string,actor:Record<string,string>,fields:object,sourceFields:object)=>{
              const state=await ok(await rpc(directRoot+'/commands/state',actor));
              const request={requestId:randomUUID(),expectedRevision:state.finding.revision,reviewBasis:state.reviewBasis,fields,
                reviewed:false,expectedRequestHash:null};
              const preview=(await ok(await rpc(directRoot+'/commands/preview',actor,request))).value;
              const body={...sourceFields,requestId:request.requestId,expectedRevision:request.expectedRevision,
                reviewBasis:request.reviewBasis,expectedRequestHash:preview.requestHash,reviewed:true};
              await failure(await rpc(directRoot+suffix,actor,sourceFields),400,'request.invalid');
              await failure(await rpc(directRoot+suffix,{cookie:actor.cookie!},body),403,'csrf.invalid');
              await failure(await rpc(directRoot+suffix,actor,{...body,reviewed:false}),400,'request.invalid');
              const wrongHash=await rpc(directRoot+suffix,actor,{...body,expectedRequestHash:'0'.repeat(64)});
              assert.equal(wrongHash.status,409,await wrongHash.clone().text());
              const result=(await ok(await rpc(directRoot+suffix,actor,body))).value;
              assert.deepEqual((await ok(await rpc(directRoot+suffix,actor,body))).value,result);
              const recovery=await ok(await rpc(directRoot+'/commands/receipts/'+request.requestId+'?requestHash='+preview.requestHash,actor));
              assert.equal(recovery.found,true);
              return {result,body};
            };
            const responseFields={managementResponse:'Reviewed synthetic direct response',corrected:true};
            const response=await executeReviewedDirect('/response',pbcAuth,
              {action:'RECORD_RESPONSE',response:responseFields,designation:null},responseFields);
            assert.deepEqual([response.result.findingId,response.result.status,response.result.corrected],[directId,'CORRECTED',true]);
            await failure(await rpc(directRoot+'/response',planAuth,response.body),403,'scope.denied');
            const recommendation='Synthetic direct designation recommendation';
            const designate=await executeReviewedDirect('/management-letter-designation',planAuth,
              {action:'DESIGNATE_MANAGEMENT_LETTER',response:null,designation:{recommendation}},{designated:true,recommendation});
            assert.deepEqual([designate.result.findingId,designate.result.designated,designate.result.recommendation],
              [directId,true,recommendation]);
            assert.ok(designate.result.designatedAt);
            await failure(await rpc(directRoot+'/management-letter-designation',pbcAuth,designate.body),403,'scope.denied');
            const remove=await executeReviewedDirect('/management-letter-designation',planAuth,
              {action:'UNDESIGNATE_MANAGEMENT_LETTER',response:null,designation:null},{designated:false,recommendation:null});
            assert.deepEqual([remove.result.findingId,remove.result.designated,remove.result.designatedAt,remove.result.recommendation],
              [directId,false,null,null]);
            assert.equal(await db.nativeAuditFindingAmendment.count({where:{findingId:directId}}),3);
            assert.deepEqual(await db.nativeAuditFinding.findUniqueOrThrow({where:{id:directId}}),originBefore);
            assert.equal(await db.commercialNotification.count({where:{firmId}}),countBefore);
          }
          if(process.env['RUN_NATIVE_FINDINGS_BROWSER']==='1'){
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                stdio:'inherit',env:{...process.env,NATIVE_FINDINGS_ORIGIN:findingOrigin,NATIVE_FINDINGS_ENGAGEMENT_ID:engagementId,
                  NATIVE_FINDINGS_STAFF_COOKIE:pbcAuth.cookie.split(';')[0]}});
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native findings browser check failed.')));
            });
          }
          await db.roleGrant.update({where:{id:respondPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await failure(await add(),403,'scope.denied');
          await db.roleGrant.update({where:{id:designatePower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          assert.equal((await state(planAuth)).canDesignate,false);
        });
        await withPbcDraftListener(async letterOrigin=>{
          assert.ok(parkedPbcClient);
          const clientAuth210={cookie:'auditsphere_portal_session='+parkedPbcClient.sessionToken+
            '; auditsphere_portal_csrf='+parkedPbcClient.csrfToken,'x-csrf-token':parkedPbcClient.csrfToken,origin:letterOrigin};
          // Keep the released member's valid session and CSRF proof: this must reach the scope guard.
          assert.equal(releasedFinanceCsrf.length,64);
          const releasedAuth210={cookie:'auditsphere_portal_session='+clientToken+'; auditsphere_portal_csrf='+releasedFinanceCsrf,
            'x-csrf-token':releasedFinanceCsrf,origin:letterOrigin};
          const termsText210='Synthetic plain-text local portal terms for test 171.';
          const terms210={NATIVE_PORTAL_TERMS_VERSION:'SYN-171',NATIVE_PORTAL_TERMS_TEXT:termsText210,
            NATIVE_PORTAL_TERMS_SHA256:createHash('sha256').update(termsText210,'utf8').digest('hex')};
          const restoreTerms210=Object.fromEntries(Object.keys(terms210).map(key=>[key,process.env[key]]));
          Object.assign(process.env,terms210);
          const consentReceipt=await db.portalFirstSignInReceipt.findFirstOrThrow({where:{portalUserId:participant.id}});
          assert.deepEqual([consentReceipt.firmId,consentReceipt.clientId,consentReceipt.engagementId,consentReceipt.membershipId,consentReceipt.identityPath],
            [firmId,clientId,engagementId,participantGrant.id,'UNOBSERVED']);
          assert.ok(await db.engagementActivation.findFirst({where:pbcScope}));
          type LetterAuth=Record<string,string>;
          const letterHttp=(path:string,auth:LetterAuth|null=pbcAuth,body?:object,csrf=true,raw=false)=>fetch(
            letterOrigin+(raw?'':'/api/ui')+path,{method:body===undefined?'GET':'POST',
              headers:auth?{...auth,...(body===undefined?{}:{'content-type':'application/json'}),...(!csrf?{
                'x-xsrf-token':'','x-csrf-token':''}:{})}:undefined,
              ...(body===undefined?{}:{body:JSON.stringify(body)})});
          const staffRoot='/engagements/'+engagementId+'/native-management-letter';
          const originalReports='/engagements/'+engagementId+'/completion/reports';
          const documents='/portal/documents';
          const outboxBefore=await db.outboxEvent.count({where:pbcScope});
          const notificationsBefore=await db.commercialNotification.count({where:{firmId}});
          const staffCaps:{id:string}[]=[];
          try {
            await failure(await letterHttp(staffRoot),403,'scope.denied');
            for(const [userId,capability] of [[pbcPreparerId,'NATIVE_FINDING_RESPOND'],[pbcPreparerId,'NATIVE_MANAGEMENT_LETTER_PREPARE'],
              [planManagerId,'NATIVE_FINDING_DESIGNATE'],[planManagerId,'NATIVE_MANAGEMENT_LETTER_SHARE']] as const){
              staffCaps.push(await db.roleGrant.create({data:{...pbcScope,userId,capability,grantedBy:fixtureUser}}));
            }
            const exactFinding210=async(label:string)=>{
              const impactDescription='Synthetic '+label+' reporting control documentation was incomplete.';
              const recommendation='Synthetic '+label+' retain the independently reviewed control documentation.';
              const draft={findingType:'CONTROL_DEFICIENCY',impactDescription,monetaryAmount:null};
              const finding=(await ok(await letterHttp('/engagements/'+engagementId+'/audit-plan/findings',pbcAuth,draft))).value;
              const command='/findings/'+finding.findingId+'/commands';
              const state=await ok(await letterHttp(command+'/state',planAuth));
              assert.deepEqual([state.canDesignate,state.finding.revision,state.finding.engagementId],[true,'1',engagementId]);
              const input={requestId:randomUUID(),expectedRevision:'1',reviewBasis:state.reviewBasis,
                fields:{action:'DESIGNATE_MANAGEMENT_LETTER',response:null,designation:{recommendation}},
                expectedRequestHash:null,reviewed:false};
              const proof=(await ok(await letterHttp(command+'/preview',planAuth,input))).value;
              const committed=(await ok(await letterHttp(command+'/actions',planAuth,{...input,reviewed:true,expectedRequestHash:proof.requestHash}))).value;
              assert.deepEqual([committed.amendment.after.findingId,committed.amendment.after.letterDesignatedByUserId,
                committed.amendment.after.letterRecommendation],[finding.findingId,planManagerId,recommendation]);
              assert.ok(committed.amendment.after.letterDesignatedAt);
              return {id:finding.findingId as string,impactDescription,recommendation};
            };
            const consent=await ok(await letterHttp('/portal/first-sign-in',clientAuth210));
            assert.equal(consent.completed,true);
            const ownedFinding=await exactFinding210('direct-210');
            const initialRoster=await ok(await letterHttp(staffRoot,planAuth));
            assert.deepEqual([initialRoster.nativeUnsignedManagementLetterOnly,initialRoster.engagementId,initialRoster.canShare],
              [true,engagementId,true]);
            await failure(await letterHttp(staffRoot.replace(engagementId,randomUUID()),planAuth),403,'scope.denied');
            await failure(await letterHttp(documents,releasedAuth210),403,'scope.denied');
            const hidden=await ok(await letterHttp(documents,clientAuth210));
            assert.deepEqual([hidden.nativeUnsignedManagementLetterOnly,hidden.documents,hidden.signedLetters,hidden.bundles],
              [true,[],null,null]);
            const reviewedLetter=(body:object,proof:{reviewBasis:string;requestHash:string})=>({
              ...body,reviewBasis:proof.reviewBasis,expectedRequestHash:proof.requestHash,reviewed:true,
            });
            const letterReceipt=(key:string,hash:string,actor:LetterAuth)=>letterHttp(staffRoot+'/receipts/'+key+'?requestHash='+hash,actor).then(ok);
            const draft={requestId:randomUUID(),kind:'MANAGEMENT_LETTER'};
            await failure(await letterHttp(staffRoot+'/preview',planAuth,draft),403,'scope.denied');
            assert.equal((await letterHttp(originalReports,pbcAuth,{kind:'MANAGEMENT_LETTER'})).status,400);
            assert.notEqual((await letterHttp(staffRoot+'/preview',pbcAuth,{...draft,kind:'INDEPENDENT_AUDITORS_REPORT'})).status,200);
            const prep=(await ok(await letterHttp(staffRoot+'/preview',pbcAuth,draft))).value;
            assert.match(prep.requestHash,/^[a-f0-9]{64}$/);
            assert.match(prep.reviewBasis,/^[a-f0-9]{64}$/);
            const draftRequest=reviewedLetter(draft,prep);
            assert.equal((await letterHttp(originalReports,pbcAuth,draftRequest,false)).status,403);
            assert.equal((await letterHttp(originalReports,pbcAuth,{...draftRequest,expectedRequestHash:'e'.repeat(64)})).status,409);
            const generated=(await ok(await letterHttp(originalReports,pbcAuth,draftRequest))).value;
            const deliverableId=generated.deliverableId;
            assert.ok(deliverableId);
            assert.deepEqual((await ok(await letterHttp(originalReports,pbcAuth,draftRequest))).value,generated);
            assert.equal((await letterReceipt(draft.requestId,prep.requestHash,pbcAuth)).found,true);
            assert.deepEqual(await letterReceipt(draft.requestId,prep.requestHash,planAuth),{found:false,receipt:null});
            assert.equal((await ok(await letterHttp(documents,clientAuth210))).documents.length,0,'A generated internal draft is not visible without named reviewed disclosure.');
            const rawStaff='/api/deliverables/'+deliverableId+'/download';
            assert.equal((await letterHttp(rawStaff,clientAuth210,undefined,true,true)).status,401);
            const document=await letterHttp(rawStaff,planAuth,undefined,true,true);
            assert.equal(document.status,200,await document.clone().text());
            assert.equal(document.headers.get('content-type'),'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
            assert.equal(document.headers.get('cache-control'),'private, no-store, no-transform');
            assert.equal(document.headers.get('x-content-type-options'),'nosniff');
            const exactBytes=Buffer.from(await document.arrayBuffer());
            const digest=createHash('sha256').update(exactBytes).digest('hex');
            const archive=server.unzip(exactBytes);assert.ok(archive);
            assert.ok(archive?.has('[Content_Types].xml')&&archive.has('word/document.xml'));
            const documentXml=archive.get('word/document.xml')!.toString('utf8');
            assert.ok(documentXml.includes(ownedFinding.impactDescription)&&documentXml.includes(ownedFinding.recommendation));
            assert.ok(![...archive.keys()].some(key=>/vbaProject|_xmlsignatures|word\/media/i.test(key)));
            assert.ok(!/Independent Auditor.?s Report|Official firm seal/i.test(documentXml));
            const shareDraft={requestId:randomUUID(),membershipId:participantGrant.id};
            const shareBase='/deliverables/'+deliverableId;
            await failure(await letterHttp(shareBase+'/native-share/preview',pbcAuth,shareDraft),403,'scope.denied');
            assert.equal((await letterHttp(shareBase+'/native-share/preview',planAuth,{...shareDraft,membershipId:randomUUID()})).status,403);
            const sharePreview=(await ok(await letterHttp(shareBase+'/native-share/preview',planAuth,shareDraft))).value;
            const exactShare=reviewedLetter(shareDraft,sharePreview);
            assert.equal((await letterHttp(shareBase+'/share',planAuth,shareDraft)).status,400);
            const reviewId=(await ok(await letterHttp(shareBase+'/share',planAuth,exactShare))).value as string;
            assert.ok(reviewId&&reviewId!==deliverableId);
            assert.deepEqual(await ok(await letterHttp(shareBase+'/share',planAuth,exactShare)),{value:reviewId});
            assert.equal((await letterReceipt(shareDraft.requestId,sharePreview.requestHash,planAuth)).found,true);
            const visible=await ok(await letterHttp(documents,clientAuth210));
            const portalRow=visible.documents.find((r:{reviewId:string})=>r.reviewId===reviewId);
            assert.deepEqual([portalRow.reviewId,portalRow.deliverableId,portalRow.kind,portalRow.sha256,portalRow.acknowledgedAt,portalRow.comments,
              visible.signedLetters,visible.bundles],[reviewId,deliverableId,'MANAGEMENT_LETTER',digest,null,[],null,null]);
            const portalDownload=documents+'/'+reviewId+'/download';
            assert.equal(portalRow.downloadPath,'/api/ui'+portalDownload);
            await failure(await letterHttp(portalDownload,releasedAuth210),403,'scope.denied');
            await failure(await letterHttp(documents+'/'+randomUUID()+'/download',clientAuth210),403,'scope.denied');
            const delivered=await letterHttp(portalDownload,clientAuth210);
            assert.equal(delivered.status,200,await delivered.clone().text());
            assert.equal(delivered.headers.get('cache-control'),'private, no-store, no-transform');
            assert.equal(delivered.headers.get('x-content-type-options'),'nosniff');
            const receivedBytes=Buffer.from(await delivered.arrayBuffer());
            assert.deepEqual(receivedBytes,exactBytes);
            assert.equal(createHash('sha256').update(receivedBytes).digest('hex'),portalRow.sha256);
            const memberDoc=documents+'/'+reviewId;
            const comment={requestId:randomUUID(),body:'Synthetic client response asking for the wording to remain a draft.'};
            const commentReceipt=memberDoc+'/comment-receipts/'+comment.requestId;
            assert.equal((await letterHttp(memberDoc+'/comment',clientAuth210,comment,false)).status,403);
            await failure(await letterHttp(memberDoc+'/comment',releasedAuth210,comment),403,'scope.denied');
            const commentId=(await ok(await letterHttp(memberDoc+'/comment',clientAuth210,comment))).value as string;
            assert.ok(commentId&&commentId!==reviewId);
            assert.deepEqual(await ok(await letterHttp(memberDoc+'/comment',clientAuth210,comment)),{value:commentId});
            assert.equal(await ok(await letterHttp(commentReceipt,clientAuth210)),commentId);
            assert.equal(await ok(await letterHttp(memberDoc+'/comment-receipts/'+randomUUID(),clientAuth210)),null);
            assert.equal((await letterHttp(memberDoc+'/comment',clientAuth210,{...comment,body:'Different comment with same identity.'})).status,409);
            const acknowledge=memberDoc+'/acknowledge';
            assert.equal((await letterHttp(acknowledge,clientAuth210,{sha256:digest,reviewed:true})).status,409);
            const resolveBase='/deliverable-comments/'+commentId;
            const resolve={requestId:randomUUID(),resolution:'Confirmed this is only an unsigned management-letter draft for review.'};
            await failure(await letterHttp(resolveBase+'/native-resolve/preview',pbcAuth,resolve),403,'scope.denied');
            const resolvedPreview=(await ok(await letterHttp(resolveBase+'/native-resolve/preview',planAuth,resolve))).value;
            const exactResolution=reviewedLetter(resolve,resolvedPreview);
            assert.equal((await letterHttp(resolveBase+'/resolve',planAuth,{...exactResolution,expectedRequestHash:'b'.repeat(64)})).status,409);
            assert.deepEqual(await ok(await letterHttp(resolveBase+'/resolve',planAuth,exactResolution)),{value:true});
            assert.deepEqual(await ok(await letterHttp(resolveBase+'/resolve',planAuth,exactResolution)),{value:true});
            assert.equal((await letterReceipt(resolve.requestId,resolvedPreview.requestHash,planAuth)).found,true);
            assert.equal((await letterHttp(acknowledge,clientAuth210,{sha256:'f'.repeat(64),reviewed:true})).status,409);
            assert.equal((await letterHttp(acknowledge,clientAuth210,{sha256:digest,reviewed:false})).status,400);
            assert.deepEqual(await ok(await letterHttp(acknowledge,clientAuth210,{sha256:digest,reviewed:true})),{value:true});
            assert.deepEqual(await ok(await letterHttp(acknowledge,clientAuth210,{sha256:digest,reviewed:true})),{value:true});
            assert.equal(await ok(await letterHttp(commentReceipt,clientAuth210)),commentId,'Own exact prior comment is recoverable after final acknowledgement.');
            assert.equal((await letterHttp(memberDoc+'/comment',clientAuth210,{...comment,requestId:randomUUID()})).status,409);
            const afterAck=(await ok(await letterHttp(documents,clientAuth210))).documents.find((r:{reviewId:string})=>r.reviewId===reviewId);
            assert.ok(afterAck.acknowledgedAt);
            assert.deepEqual(afterAck.comments,[{commentId,body:comment.body,bodySha256:createHash('sha256').update(comment.body,'utf8').digest('hex'),fromClient:true,resolution:resolve.resolution}]);
            const retainedDraft210=await db.nativeManagementLetterDraft.findUniqueOrThrow({where:{id:deliverableId}});
            assert.deepEqual([retainedDraft210.firmId,retainedDraft210.clientId,retainedDraft210.engagementId,
              retainedDraft210.sha256,retainedDraft210.byteCount],
              [firmId,clientId,engagementId,digest,exactBytes.byteLength]);
            assert.deepEqual(Buffer.from(retainedDraft210.content),exactBytes);
            assert.match(retainedDraft210.fileName,/\.docx$/i);
            assert.match(retainedDraft210.sourceDigest,/^[a-f0-9]{64}$/);
            assert.ok(JSON.stringify(retainedDraft210.sourceModel).includes(ownedFinding.id));
            const share210=await db.nativeManagementLetterDisclosure.findFirstOrThrow({where:{reviewId,action:'SHARE'}});
            assert.deepEqual([share210.reviewId,share210.draftId,share210.membershipId,share210.recipientUserId,
              share210.consentReceiptId,share210.contentSha256,share210.termsDigest],
              [reviewId,deliverableId,participantGrant.id,participant.id,consentReceipt.id,digest,terms210.NATIVE_PORTAL_TERMS_SHA256]);
            const retainedComment=await db.nativeManagementLetterComment.findUniqueOrThrow({where:{id:commentId}});
            assert.deepEqual([retainedComment.id,retainedComment.reviewId,retainedComment.actorUserId,retainedComment.requestId,
              retainedComment.body,retainedComment.bodySha256],[commentId,reviewId,participant.id,comment.requestId,
              comment.body,createHash('sha256').update(comment.body,'utf8').digest('hex')]);
            assert.equal(await db.nativeManagementLetterResolution.count({where:{commentId}}),1);
            assert.equal(await db.nativeManagementLetterComment.count({where:{reviewId}}),1);
            const oldAcknowledgement=await db.nativeManagementLetterAcknowledgement.findFirstOrThrow({where:{reviewId}});
            assert.equal(await db.nativeManagementLetterAcknowledgement.count({where:{reviewId}}),1);
            assert.deepEqual([oldAcknowledgement.reviewId,oldAcknowledgement.actorUserId,oldAcknowledgement.sha256,oldAcknowledgement.reviewed],
              [reviewId,participant.id,digest,true]);
            const retractActor210=randomUUID();
            await db.user.create({data:{id:retractActor210,email:'synthetic-letter-withdrawer@example.test',
              displayName:'Synthetic independent withdrawal Partner',role:'APPROVER'}});
            await db.membership.create({data:{...pbcScope,userId:retractActor210,role:'APPROVER'}});
            await db.practiceStaffGradeAssignment.create({data:{firmId,userId:retractActor210,grade:'ENGAGEMENT_PARTNER',
              effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser}});
            for(const capability of ['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_MANAGEMENT_LETTER_SHARE']){
              staffCaps.push(await db.roleGrant.create({data:{...pbcScope,userId:retractActor210,capability,grantedBy:fixtureUser}}));
            }
            const retractAuth210=await issuePbcStaff(retractActor210);
            const withdrawBase=shareBase+'/native-withdraw';
            const withdraw={requestId:randomUUID(),reviewId,reason:'Independently withdraw the exact local unsigned draft share; original acknowledgement is retained.'};
            await failure(await letterHttp(withdrawBase+'/preview',planAuth,withdraw),403,'scope.denied');
            const withdrawPreview=(await ok(await letterHttp(withdrawBase+'/preview',retractAuth210,withdraw))).value;
            const exactWithdraw=reviewedLetter(withdraw,withdrawPreview);
            assert.deepEqual(await ok(await letterHttp(withdrawBase,retractAuth210,exactWithdraw)),{value:true});
            assert.deepEqual(await ok(await letterHttp(withdrawBase,retractAuth210,exactWithdraw)),{value:true});
            const withdrawalReceipt=await letterReceipt(withdraw.requestId,withdrawPreview.requestHash,retractAuth210);
            assert.deepEqual([withdrawalReceipt.found,withdrawalReceipt.receipt?.action,withdrawalReceipt.receipt?.status,
              withdrawalReceipt.receipt?.reviewId,withdrawalReceipt.receipt?.deliverableId,withdrawalReceipt.receipt?.sha256],
              [true,'WITHDRAW','WITHDRAWN',reviewId,deliverableId,digest]);
            const withheld=await ok(await letterHttp(documents,clientAuth210));
            assert.ok(!withheld.documents.some((x:{reviewId:string})=>x.reviewId===reviewId));
            await failure(await letterHttp(portalDownload,clientAuth210),403,'scope.denied');
            await failure(await letterHttp(commentReceipt,clientAuth210),403,'scope.denied');
            assert.equal(await db.nativeManagementLetterDisclosure.count({where:{reviewId}}),2);
            assert.deepEqual(await db.nativeManagementLetterAcknowledgement.findFirstOrThrow({where:{reviewId}}),oldAcknowledgement);
            assert.deepEqual(await db.nativeManagementLetterDraft.findUniqueOrThrow({where:{id:deliverableId}}),retainedDraft210);
            if(process.env['RUN_NATIVE_MANAGEMENT_LETTER_BROWSER']==='1'){
              const browserFinding210=await exactFinding210('browser-214');
              assert.notEqual(browserFinding210.id,ownedFinding.id,'A new independently designated finding creates the genuine distinct current draft basis.');
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_MANAGEMENT_LETTER_ORIGIN:letterOrigin,NATIVE_MANAGEMENT_LETTER_ENGAGEMENT_ID:engagementId,
                    NATIVE_MANAGEMENT_LETTER_MAKER_COOKIE:pbcAuth.cookie,
                    NATIVE_MANAGEMENT_LETTER_REVIEWER_COOKIE:planAuth.cookie,
                    NATIVE_MANAGEMENT_LETTER_CLIENT_COOKIE:clientAuth210.cookie,
                    NATIVE_MANAGEMENT_LETTER_FINDING_ID:browserFinding210.id,
                    NATIVE_MANAGEMENT_LETTER_MEMBERSHIP_ID:participantGrant.id},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native unsigned management-letter browser verification failed.')));
              });
            }
            assert.equal(await db.outboxEvent.count({where:pbcScope}),outboxBefore);
            assert.equal(await db.commercialNotification.count({where:{firmId}}),notificationsBefore);
          } finally {
            for(const grant of staffCaps)await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            for(const [key,value] of Object.entries(restoreTerms210)){
              if(value===undefined)delete process.env[key];else process.env[key]=value;
            }
          }
        });
        // 143: caller-declared population metadata remains pending; this does not verify evidence.
        await withPbcDraftListener(async populationOrigin => {
          const populationRpc = (path:string, auth:Record<string,string>=pbcAuth, body?:object) =>
            fetch(populationOrigin+'/api/ui'+path,{method:body===undefined?'GET':'POST',
              headers:{...auth,...(body===undefined?{}:{'content-type':'application/json'})},
              ...(body===undefined?{}:{body:JSON.stringify(body)})});
          const nativePlanPath='/engagements/'+engagementId+'/audit-plan';
          const declaration={purpose:'Synthetic declared inventory population',assertion:'COMPLETENESS',
            sourceReceiptReference:'DECLARED-MANUAL-SOURCE',extractionParameters:'Declared source cut-off: 2026-12-31; all qualifying records.',
            rowCount:37,monetaryControlTotal:'12.345678',currency:'QAR'};
          const register=(data:object=declaration,auth:Record<string,string>=pbcAuth,base=nativePlanPath)=>
            populationRpc(base+'/populations',auth,data);
          await failure(await register(),403,'scope.denied');
          const populationPower=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
            capability:'NATIVE_POPULATION_REGISTER',grantedBy:fixtureUser}});
          await failure(await register(declaration,{cookie:pbcAuth.cookie}),403,'csrf.invalid');
          await failure(await register(declaration,pbcReviewerAuth),403,'scope.denied');
          await failure(await register(declaration,pbcAuth,'/engagements/'+engagement+'/audit-plan'),403,'scope.denied');
          for(const fields of [{purpose:''},{sourceReceiptReference:''},{extractionParameters:''},{rowCount:-1},
            {monetaryControlTotal:'12.3456789'},{monetaryControlTotal:'-0.000001'},{currency:'qa'},{reviewed:true}]){
            const invalid=await register({...declaration,...fields});
            assert.equal(invalid.status,400,await invalid.clone().text());
          }
          const saved=(await ok(await register())).value;
          const populationId=saved.populationId;
          assert.match(populationId,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
          assert.deepEqual([saved.purpose,saved.status,saved.rowCount,String(saved.monetaryControlTotal)],
            [declaration.purpose,'PENDING_APPROVAL',37,'12.345678']);
          const populationPath='/audit/populations/'+populationId;
          await failure(await populationRpc('/audit/populations/'+randomUUID()),403,'scope.denied');
          const view=await ok(await populationRpc(populationPath,pbcReviewerAuth));
          assert.deepEqual([view.id,view.engagementId,view.purpose,view.assertion,view.sourceReceiptReference,view.extractionParameters,
            view.rowCount,String(view.monetaryControlTotal),view.currency,view.exclusions,view.status,view.nativeDeclaredOnly],
          [populationId,engagementId,declaration.purpose,declaration.assertion,declaration.sourceReceiptReference,declaration.extractionParameters,
            37,'12.345678','QAR',null,'PENDING_APPROVAL',true]);
          assert.deepEqual([view.selections,view.evidence],[null,null]);
          const nativePlan=await ok(await populationRpc(nativePlanPath,pbcReviewerAuth));
          const listed=nativePlan.populations.find((x:{ id?:string;populationId?:string })=>(x.id??x.populationId)===populationId);
          assert.equal(listed?.nativeDeclaredOnly,true);
          const retained=await db.nativeAuditPopulation.findUniqueOrThrow({where:{id:populationId}});
          assert.deepEqual([retained.id,retained.firmId,retained.clientId,retained.engagementId,retained.monetaryControlTotal.toFixed(6)],
            [populationId,firmId,pbcScope.clientId,engagementId,'12.345678']);
          if(process.env['RUN_NATIVE_POPULATIONS_BROWSER']==='1'){
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                stdio:'inherit',env:{...process.env,NATIVE_POPULATIONS_ORIGIN:populationOrigin,NATIVE_POPULATIONS_ENGAGEMENT_ID:engagementId,
                  NATIVE_POPULATIONS_STAFF_COOKIE:pbcAuth.cookie.split(';')[0]}});
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native declared population browser check failed.')));
            });
          }
          await db.roleGrant.update({where:{id:populationPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await failure(await register(),403,'scope.denied');
          assert.deepEqual(await ok(await populationRpc(populationPath)),view);
          assert.deepEqual(await db.nativeAuditPopulation.findUniqueOrThrow({where:{id:populationId}}),retained);
        });
        // 144: scoped confirmation review and verified downloads against synthetic storage only.
        await withPbcDraftListener(async confirmationOrigin => {
          const origin = confirmationOrigin + '/api/ui/engagements/';
          const confirm = (suffix='', actor:Record<string,string>=pbcAuth, body?:object, scopedEngagement=engagementId) =>
            fetch(origin+scopedEngagement+'/confirmations'+suffix,{method:body===undefined?'GET':'POST',
              headers:{...actor,...(body===undefined?{}:{'content-type':'application/json'})},
              ...(body===undefined?{}:{body:JSON.stringify(body)})});
          const list=(actor=pbcAuth, filter='ALL')=>confirm('?page=0&filter='+filter,actor).then(ok);
          const request={areaCode:'LEGAL',procedureId:null,currency:'QAR',confirmationDate:'2026-12-31',
            sourceRecordId:'SYN-CONFIRM-LEGAL-144',bookedAmount:'12.345678',respondent:'Synthetic legal respondent',
            contactValidationSource:'Synthetic independently traced contact register',bookedSource:null,reviewed:true};
          const preexisting=await list();
          assert.equal(preexisting.canPrepare,false);
          await failure(await confirm('',pbcAuth,{...request,reviewToken:preexisting.createReviewToken}),403,'scope.denied');
          const prep=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,capability:'NATIVE_CONFIRMATION_PREPARE',grantedBy:fixtureUser}});
          let approve=await db.roleGrant.create({data:{...pbcScope,userId:pbcReviewerId,capability:'NATIVE_CONFIRMATION_APPROVE',grantedBy:fixtureUser}});
          const critical=await db.roleGrant.create({data:{...pbcScope,userId:planManagerId,capability:'NATIVE_CONFIRMATION_CRITICALITY',grantedBy:fixtureUser}});
          const preparer=await list();
          assert.deepEqual([preparer.engagementId,preparer.page,preparer.canPrepare,preparer.canReview,preparer.canSetCriticality],
            [engagementId,0,true,false,false]);
          assert.equal(preparer.nativeManualPreDispatchOnly,true);
          assert.match(preparer.createReviewToken,/^[a-f0-9]{64}$/);
          assert.deepEqual(new Set(preparer.areaCodes),new Set(['CASH_BANK','INVENTORY','INVESTMENTS','LEGAL','RECEIVABLES','PAYABLES']));
          const reviewer=await list(pbcReviewerAuth);
          assert.deepEqual([reviewer.canPrepare,reviewer.canReview],[false,true]);
          assert.notEqual(reviewer.createReviewToken,preparer.createReviewToken);
          await failure(await confirm('',{cookie:pbcAuth.cookie},{...request,reviewToken:preparer.createReviewToken}),403,'csrf.invalid');
          await failure(await confirm('',pbcAuth,{...request,reviewToken:preparer.createReviewToken},engagement),403,'scope.denied');
          await failure(await confirm('',pbcAuth,{...request,reviewToken:preparer.createReviewToken,bookedAmount:'12.3456789'}),400,'request.invalid');
          await failure(await confirm('',pbcAuth,{...request,reviewToken:reviewer.createReviewToken}),409,'revision.stale');
          const prepared=(await ok(await confirm('',pbcAuth,{...request,reviewToken:preparer.createReviewToken}))).value;
          const caseId=prepared.confirmationCaseId, path='/'+caseId;
          assert.match(caseId,/^[a-f0-9]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
          assert.equal(prepared.status,'DRAFT');
          await failure(await confirm(path,pbcReviewerAuth,undefined,engagement),403,'scope.denied');
          const detail=(actor=pbcAuth)=>confirm(path,actor).then(ok);
          const maker=await detail();
          assert.deepEqual([maker.case.id,maker.case.ownerId,maker.case.status,maker.case.bookedAmount,maker.preparedByMe,
            maker.contactValidationSource,maker.case.dispatchedAt,maker.dispatchReference,maker.bookedSource,maker.closure],
            [caseId,pbcPreparerId,'DRAFT','12.345678',true,request.contactValidationSource,null,null,null,null]);
          assert.deepEqual([maker.nativeManualPreDispatchOnly,maker.case.monitoring,maker.responses,maker.alternatives,maker.canApprove],
            [true,'NOT_DISPATCHED',null,null,false]);
          const original=await db.nativeManualConfirmationCase.findUniqueOrThrow({where:{id:caseId}});
          const reviewerDetail=await detail(pbcReviewerAuth);
          assert.deepEqual([reviewerDetail.preparedByMe,reviewerDetail.canApprove],[false,true]);
          assert.notEqual(reviewerDetail.reviewToken,maker.reviewToken);
          const action=(input:object,actor:Record<string,string>)=>confirm(path+'/actions',actor,input);
          await failure(await action({action:'APPROVE',reviewed:true,reviewToken:maker.reviewToken},pbcAuth),403,'scope.denied');
          await failure(await action({action:'APPROVE',reviewed:true,reviewToken:maker.reviewToken},pbcReviewerAuth),409,'revision.stale');
          assert.deepEqual(await ok(await action({action:'APPROVE',reviewed:true,reviewToken:reviewerDetail.reviewToken},pbcReviewerAuth)),{value:true});
          const manager=await detail(planAuth);
          assert.equal(manager.case.status,'APPROVED');
          // R23-D05: a lawyer's confirmation is Critical by default and cannot be lowered once approved for sending.
          assert.deepEqual([manager.case.critical,manager.case.criticalityRationale,manager.canSetCriticality],
            [true,'Critical by default under firm policy.',false]);
          await failure(await action({action:'CRITICALITY',reviewed:true,reviewToken:(await detail(pbcReviewerAuth)).reviewToken,
            critical:true,rationale:'Independent synthetic criticality'},pbcReviewerAuth),403,'scope.denied');
          // Source-shaped reviewed criticality uses the same immutable native action.
          const criticalPath = confirmationOrigin + '/api/ui/confirmations/' + caseId + '/criticality';
          const directCritical = (url: string, actor: Record<string,string>, body: object) => fetch(url, { method: 'POST',
            headers: { ...actor, 'content-type': 'application/json' }, body: JSON.stringify(body) });
          const criticalBody = { critical: true, rationale: 'Independent synthetic criticality',
            reviewed: true, reviewToken: manager.reviewToken };
          await failure(await directCritical(criticalPath, planAuth, { critical: true, rationale: criticalBody.rationale }), 400, 'request.invalid');
          await failure(await directCritical(criticalPath, pbcReviewerAuth,
            { ...criticalBody, reviewToken: (await detail(pbcReviewerAuth)).reviewToken }), 403, 'scope.denied');
          await failure(await directCritical(criticalPath.replace(caseId, randomUUID()), planAuth, criticalBody), 403, 'scope.denied');
          await failure(await directCritical(criticalPath, planAuth, { ...criticalBody, critical: false }), 409, 'gate.blocked');
          assert.deepEqual(await ok(await directCritical(criticalPath, planAuth, criticalBody)), { value: true });
          await failure(await directCritical(criticalPath, planAuth, criticalBody), 409, 'revision.stale');
          const criticalProjection=await detail(planAuth);
          assert.deepEqual([criticalProjection.case.status,criticalProjection.case.critical,criticalProjection.case.criticalityRationale,
            criticalProjection.case.dispatchedAt,criticalProjection.dispatchReference,criticalProjection.bookedSource],
            ['APPROVED',true,'Independent synthetic criticality',null,null,null]);
          assert.ok((await list(pbcAuth,'CRITICAL')).items.some((x:{id:string})=>x.id===caseId));
          assert.deepEqual(await db.nativeManualConfirmationCase.findUniqueOrThrow({where:{id:caseId}}),original);
          const item=(sourceRecordId:string,bookedAmount:string)=>({sourceRecordId,bookedAmount,respondent:'Synthetic batch respondent',
            contactValidationSource:'Synthetic independently checked contact record',bookedSource:null});
          const batch={areaCode:'RECEIVABLES',procedureId:null,currency:'QAR',confirmationDate:'2026-12-31',reviewed:true,
            reviewToken:(await list()).createReviewToken,cases:[item('SYN-BATCH-144-A','1.000001'),item('SYN-BATCH-144-B','2.000002')]};
          const count=()=>db.nativeManualConfirmationCase.count({where:pbcScope});
          const beforeBatch=await count();
          await failure(await confirm('/batch',pbcAuth,{...batch,cases:[batch.cases[0],{...batch.cases[1],bookedAmount:'2.0000007'}]}),400,'request.invalid');
          assert.equal(await count(),beforeBatch);
          const batched=(await ok(await confirm('/batch',pbcAuth,batch))).value;
          assert.deepEqual([batched.areaCode,batched.createdCount,batched.totalBookedAmount,batched.cases.map((x:{status:string})=>x.status)],
            ['RECEIVABLES',2,'3.000003',['DRAFT','DRAFT']]);
          assert.equal(await count(),beforeBatch+2);
          const badDuplicate=await confirm('/batch',pbcAuth,{...batch,reviewToken:(await list()).createReviewToken,
            cases:[item('SYN-BATCH-144-C','4'),batch.cases[0]]});
          await failure(badDuplicate,409,'idempotency.conflict');
          assert.equal(await count(),beforeBatch+2);
          const assess = (input: object, actor: Record<string,string>) => confirm(path+'/response-assessments',actor,input);
          const observation = { action:'OBSERVE',reviewToken:(await detail()).reviewToken,revision:0,reviewed:true,
            origin:'DIRECT',channel:'Secure mail',reference:'Synthetic original',
            dispatchReference:'Synthetic dispatch',assessment:'Checked independent respondent source.',confirmedAmount:'12.345679' };
          await failure(await assess({...observation,preparerId:pbcPreparerId},pbcAuth),400,'request.invalid');
          await failure(await assess(observation,{cookie:pbcAuth.cookie}),403,'csrf.invalid');
          await failure(await confirm(path+'/response-assessments',pbcAuth,observation,engagement),403,'scope.denied');
          await failure(await assess(observation,pbcReviewerAuth),403,'scope.denied');
          await failure(await assess({...observation,origin:'NO_RESPONSE'},pbcAuth),400,'request.invalid');
          assert.deepEqual(await ok(await assess({...observation,origin:'FORWARDED'},pbcAuth)),{value:true});
          await failure(await assess(observation,pbcAuth),409,'generation.stale');
          const examine = {action:'ASSESS',reviewToken:(await detail(pbcReviewerAuth)).reviewToken,revision:1,reviewed:true,
            reliable:true,conclusion:'Confirmed original source and reconciled the exact difference.'};
          await failure(await assess(examine,pbcAuth),403,'scope.denied');
          await failure(await assess(examine,pbcReviewerAuth),409,'gate.blocked');
          assert.deepEqual(await ok(await assess({...examine,reliable:false,conclusion:'Forwarded copy rejected.'},pbcReviewerAuth)),{value:true});
          assert.equal((await list()).outstandingCritical,1);
          // Synthetic finalized metadata only. document-upload.integration exercises actual byte ingestion.
          const content=Buffer.from('respondent,balance\nSynthetic,12.345679\n');
          const digest=sha256(content), category='03_Fieldwork & Testing', storageKey=randomUUID();
          const storageReference='synthetic-receipt-'+storageKey;
          const document=await db.document.create({data:{engagementId,category,key:storageReference,sha256:digest,filename:'reply.csv'}});
          const version=await db.documentVersion.create({data:{engagementId,documentId:document.id,sequence:1,provider:'local-s3',
            storageReference,versionId:storageReference,sha256:digest,sizeBytes:content.length,createdBy:pbcPreparerId}});
          const originalReceipt={documentVersionId:version.id,sha256:digest};
          const pinned={...observation,revision:2,original:originalReceipt};
          await failure(await assess(pinned,pbcAuth),409,'gate.blocked');
          await db.documentUploadSession.create({data:{...pbcScope,actorId:pbcPreparerId,category,originalFilename:'reply.csv',
            declaredContentType:'text/csv',declaredSizeBytes:content.length,storageKey,storageReference,actualSha256:digest,
            actualSizeBytes:content.length,status:'FINALIZED',documentId:document.id,documentVersionId:version.id,
            uploadedAt:new Date(),finalizedAt:new Date(),expiresAt:new Date(Date.now()+60000)}});
          await failure(await assess(pinned,pbcAuth),409,'gate.blocked');
          await db.storedObject.create({data:{engagementId,key:storageKey,reference:storageReference,sha256:digest,
            status:'REFERENCED',documentId:document.id,resolvedAt:new Date()}});
          await failure(await assess({...pinned,original:{...originalReceipt,sha256:'0'.repeat(64)}},pbcAuth),409,'gate.blocked');
          await failure(await assess({...pinned,origin:'NO_RESPONSE',confirmedAmount:null},pbcAuth),400,'request.invalid');
          await failure(await assess({...pinned,original:{...originalReceipt,storageReference}},pbcAuth),400,'request.invalid');
          assert.deepEqual(await ok(await assess(pinned,pbcAuth)),{value:true});
          const pending=(await detail(pbcReviewerAuth)).assessment;
          assert.deepEqual(pending.source.original,originalReceipt);
          assert.ok(!JSON.stringify(pending).includes(storageReference));
          assert.deepEqual([pending.outcome,pending.canReview,pending.differenceAmount],['PENDING_REVIEW',true,'0.000001']);
          assert.equal((await list()).outstandingCritical,1);
          await failure(await assess(examine,pbcReviewerAuth),409,'generation.stale');
          const attempts=await Promise.all([1,2].map(()=>assess({...examine,revision:3},pbcReviewerAuth)));
          assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
          assert.equal((await list()).outstandingCritical,0);
          const reviews=await db.nativeConfirmationResponseReview.findMany({where:{...pbcScope,caseId},
            orderBy:{revision:'asc'},select:{outcome:true,preparerId:true,reviewerId:true}});
          assert.deepEqual(reviews.map(row=>[row.outcome,row.preparerId,row.reviewerId]),[
            ['PENDING_REVIEW',pbcPreparerId,null],['RETURNED_UNRELIABLE',pbcPreparerId,pbcReviewerId],
            ['PENDING_REVIEW',pbcPreparerId,null],['DIFFERENCE_REVIEWED',pbcPreparerId,pbcReviewerId],
          ]);
          const reminder={sentOn:'2025-12-02',channel:'Courier',reference:'Retained delivery receipt'};
          const noReply={...observation,revision:4,origin:'NO_RESPONSE',confirmedAmount:null,reminder};
          for(const invalid of [{reference:''},{sentOn:'2025-02-29'},{sentOn:'9999-12-31'},{channel:' '},{actorId:pbcReviewerId}])
            await failure(await assess({...noReply,reminder:{...reminder,...invalid}},pbcAuth),400,'request.invalid');
          const alternative={procedure:'Checked subsequent settlement against bank statement',reference:'Statement line 42'};
          await failure(await assess({...noReply,alternative},pbcAuth),409,'gate.blocked');
          await failure(await assess({...noReply,origin:'DIRECT',alternative},pbcAuth),400,'request.invalid');
          assert.deepEqual(await ok(await assess(noReply,pbcAuth)),{value:true});
          const reopened=(await detail(pbcReviewerAuth)).assessment;
          assert.equal(reopened.outcome,'NO_RESPONSE');
          assert.deepEqual(reopened.source.reminder,reminder);
          assert.deepEqual(reopened.history.map((entry:{revision:number})=>entry.revision),[4,3,2,1]);
          assert.deepEqual(reopened.history[0].source.original,originalReceipt);
          assert.equal(reopened.history[0].differenceAmount,'0.000001');
          assert.equal(reopened.history[2].conclusion,'Forwarded copy rejected.');
          assert.equal(reopened.history[2].source.origin,'FORWARDED');
          assert.equal(reopened.hasOlder,false);
          assert.equal((await list()).outstandingCritical,1);
          const download={...originalReceipt,revision:4,headRevision:5,reviewToken:(await detail(pbcReviewerAuth)).reviewToken};
          const originalPath=path+'/original';
          await failure(await confirm(originalPath,{cookie:pbcReviewerAuth.cookie},download),403,'csrf.invalid');
          await failure(await confirm(originalPath,planAuth,download),403,'scope.denied');
          await failure(await confirm(originalPath,pbcReviewerAuth,download,engagement),403,'scope.denied');
          await failure(await confirm(originalPath,pbcReviewerAuth,{...download,headRevision:4}),409,'revision.stale');
          await failure(await confirm(originalPath,pbcReviewerAuth,{...download,revision:1}),409,'revision.stale');
          await failure(await confirm(originalPath,pbcReviewerAuth,{...download,documentVersionId:randomUUID()}),409,'revision.stale');
          await failure(await confirm(originalPath,pbcReviewerAuth,{...download,sha256:'a'.repeat(64)}),409,'revision.stale');
          let corrupt=true, revokeDuringRead=false;
          const storage=createServer(async(req,res)=>{
            if(req.method!=='GET'||req.url?.split('?')[0]!=='/evidence/'+storageReference){res.writeHead(404).end();return;}
            if(revokeDuringRead){
              revokeDuringRead=false;
              await db.roleGrant.update({where:{id:approve.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            }
            res.writeHead(200,{'content-length':content.length}).end(corrupt?Buffer.alloc(content.length):content);
          });
          await new Promise<void>((resolve,reject)=>storage.once('error',reject).listen(0,'127.0.0.1',resolve));
          const address=storage.address();
          assert.ok(address&&typeof address==='object');
          const settings={STORAGE_PROVIDER:'local-s3',S3_BUCKET:'evidence',S3_ENDPOINT:'http://127.0.0.1:'+address.port,
            S3_ACCESS_KEY:'synthetic',S3_SECRET_KEY:'synthetic',SHAREPOINT_DRIVE_ID:'fixture',SHAREPOINT_FOLDER_ID:'fixture'};
          const previous=new Map(Object.keys(settings).map(name=>[name,process.env[name]]));
          Object.assign(process.env,settings);
          try{
            const damaged=await confirm(originalPath,pbcReviewerAuth,download);
            assert.equal(damaged.status,500);
            assert.equal(damaged.headers.get('content-disposition'),null);
            assert.equal(await db.auditEvent.count({where:{engagementId,actorId:pbcReviewerId,resourceId:version.id,action:'DOCUMENT_VERSION_DOWNLOAD_FAILED'}}),1);
            corrupt=false;
            const saved=await confirm(originalPath,pbcReviewerAuth,download);
            assert.equal(saved.status,200);
            assert.equal(saved.headers.get('x-confirmation-revision'),'4');
            assert.equal(saved.headers.get('x-document-version-id'),version.id);
            assert.equal(saved.headers.get('x-auditsphere-document-sha256'),digest);
            assert.match(saved.headers.get('cache-control')??'',/no-store/);
            assert.deepEqual(Buffer.from(await saved.arrayBuffer()),content);
            if(process.env['RUN_NATIVE_CONFIRMATIONS_BROWSER']==='1'){
              await withPbcDraftListener(browserOrigin=>new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  stdio:'inherit',env:{...process.env,NATIVE_CONFIRMATIONS_ORIGIN:browserOrigin,
                    NATIVE_CONFIRMATIONS_DOCUMENT_VERSION:version.id,NATIVE_CONFIRMATIONS_DOCUMENT_HASH:digest,
                    NATIVE_CONFIRMATIONS_ENGAGEMENT_ID:engagementId,NATIVE_CONFIRMATIONS_PREPARER_COOKIE:pbcAuth.cookie.split(';')[0],
                    NATIVE_CONFIRMATIONS_APPROVER_COOKIE:pbcReviewerAuth.cookie.split(';')[0],
                    NATIVE_CONFIRMATIONS_CRITICALITY_COOKIE:planAuth.cookie.split(';')[0]}});
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native confirmations browser check failed.')));
              }));
            }
            revokeDuringRead=true;
            const revoked=await confirm(originalPath,pbcReviewerAuth,{...download,reviewToken:(await detail(pbcReviewerAuth)).reviewToken});
            await failure(revoked,403,'scope.denied');
            assert.equal(revoked.headers.get('content-disposition'),null);
            assert.equal(await db.auditEvent.count({where:{engagementId,actorId:pbcReviewerId,resourceId:version.id,
              action:'DOCUMENT_VERSION_DOWNLOAD_RESPONSE_ABORTED'}}),1);
            approve=await db.roleGrant.create({data:{...pbcScope,userId:pbcReviewerId,capability:'NATIVE_CONFIRMATION_APPROVE',grantedBy:fixtureUser}});
          }finally{
            storage.close();
            for(const [name,value] of previous)if(value===undefined)delete process.env[name];else process.env[name]=value;
          }
          const dual=await db.roleGrant.create({data:{...pbcScope,userId:pbcReviewerId,
            capability:'NATIVE_CONFIRMATION_PREPARE',grantedBy:fixtureUser}});
          const dualToken=(await detail(pbcReviewerAuth)).reviewToken;
          assert.deepEqual(await ok(await assess({...observation,revision:5,reviewToken:dualToken},pbcReviewerAuth)),{value:true});
          assert.equal((await detail(pbcReviewerAuth)).assessment.canReview,false);
          await failure(await assess({...examine,revision:6,reviewToken:dualToken},pbcReviewerAuth),403,'scope.denied');
          assert.equal(await db.nativeConfirmationResponseReview.count({where:{...pbcScope,caseId}}),6);
          const events=await db.auditEvent.findMany({where:{engagementId,action:{in:['CONFIRMATION_RESPONSE_OBSERVED','CONFIRMATION_RESPONSE_REVIEWED']},
            payload:{path:['caseId'],equals:caseId}},select:{actorId:true,action:true}});
          assert.equal(events.length,6);
          assert.equal(events.filter(e=>e.action==='CONFIRMATION_RESPONSE_REVIEWED' && e.actorId===pbcReviewerId).length,2);
          for(let revision=6;revision<12;revision++){
            assert.deepEqual(await ok(await assess({...observation,reviewToken:(await detail(pbcAuth)).reviewToken,revision,origin:'NO_RESPONSE',confirmedAmount:null},pbcAuth)),{value:true});
          }
          const capped=(await detail(pbcReviewerAuth)).assessment;
          assert.equal(capped.hasOlder,true);
          assert.deepEqual(capped.history[6].source.reminder,reminder);
          assert.equal(capped.source.reminder,undefined);
          assert.deepEqual(capped.history.map((entry:{revision:number})=>entry.revision),[11,10,9,8,7,6,5,4,3,2]);
          assert.equal(await db.nativeConfirmationResponseReview.count({where:{...pbcScope,caseId}}),12);
          // Alternative procedures need an area that is not Critical by default (R23-D05).
          const altPath='/'+(await ok(await confirm('',pbcAuth,{...request,areaCode:'RECEIVABLES',sourceRecordId:'ALT-REVIEW-01',
            reviewToken:(await list()).createReviewToken}))).value.confirmationCaseId;
          const altDetail=()=>confirm(altPath,pbcReviewerAuth).then(ok);
          const altPost=(input:object)=>confirm(altPath+'/response-assessments',pbcReviewerAuth,input);
          await ok(await confirm(altPath+'/actions',pbcReviewerAuth,{action:'APPROVE',reviewed:true,reviewToken:(await altDetail()).reviewToken}));
          const altEntry={...noReply,alternative,revision:0,reviewToken:(await altDetail()).reviewToken};
          await failure(await altPost({...altEntry,alternative:{...alternative,reference:' '}}),400,'request.invalid');
          await ok(await altPost(altEntry));
          assert.equal((await altDetail()).assessment.canReview,false);
          const altReview={action:'ASSESS_ALTERNATIVE',reviewed:true,revision:1,sufficient:false,
            conclusion:'Additional work needed to reconcile payment',reviewToken:(await altDetail()).reviewToken};
          await failure(await altPost(altReview),403,'scope.denied');
          const altMakerDetail=()=>confirm(altPath,pbcAuth).then(ok);
          await ok(await confirm(altPath+'/response-assessments',pbcAuth,{...altEntry,revision:1,reviewToken:(await altMakerDetail()).reviewToken}));
          await failure(await altPost({...examine,revision:2,reviewToken:(await altDetail()).reviewToken}),409,'generation.stale');
          await ok(await altPost({...altReview,revision:2,reviewToken:(await altDetail()).reviewToken}));
          const insufficient=(await altDetail()).assessment;
          assert.deepEqual([insufficient.outcome,insufficient.canReview,insufficient.conclusion],['NO_RESPONSE',false,altReview.conclusion]);
          await failure(await altPost({...altReview,revision:3,sufficient:true,reviewToken:(await altDetail()).reviewToken}),409,'generation.stale');
          for(const grant of [prep,approve,critical,dual]){
            await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          assert.equal((await list()).canPrepare,false);
          assert.equal((await list(pbcReviewerAuth)).canReview,false);
          assert.equal((await list(planAuth)).canSetCriticality,false);
          assert.equal((await detail()).assessment,null);
          await failure(await confirm(originalPath,pbcReviewerAuth,download),403,'scope.denied');
          await failure(await assess({...observation,revision:12},pbcAuth),403,'scope.denied');
        });
        // 145: register real unlinked synthetic custody and retain location history only.
        await withPbcDraftListener(async custodyOrigin=>{
          const base='/engagements/'+engagementId+'/fieldwork/physical';
          const custody=(path:string,auth:Record<string,string>=pbcAuth,body?:object)=>
            fetch(custodyOrigin+'/api/ui'+path,{method:body===undefined?'GET':'POST',
              headers:{...auth,...(body===undefined?{}:{'content-type':'application/json'})},
              ...(body===undefined?{}:{body:JSON.stringify(body)})});
          const specimen={fileIndex:'SYN-CUSTODY-145-01',boxReference:'SYN-BX-145-01',
            description:'Synthetic custody control evidence held unlinked',location:'Audit workroom shelf A'};
          const createCustody=(fields:object=specimen,actor:Record<string,string>=pbcAuth,route=base)=>custody(route,actor,fields);
          await failure(await custody(base),403,'scope.denied');
          await failure(await createCustody(),403,'scope.denied');
          const custodyPower=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
            capability:'NATIVE_PHYSICAL_CUSTODY',grantedBy:fixtureUser}});
          const empty=await ok(await custody(base+'?page=0'));
          assert.deepEqual([empty.nativePhysicalCustodyOnly,empty.engagementId,empty.page,empty.hasMore,empty.canManage,empty.items],
            [true,engagementId,0,false,true,[]]);
          await failure(await custody(base+'?page=-1'),400,'request.invalid');
          await failure(await createCustody({...specimen,boxReference:''}),400,'request.invalid');
          await failure(await createCustody(specimen,{cookie:pbcAuth.cookie}),403,'csrf.invalid');
          await failure(await createCustody(specimen,pbcAuth,'/engagements/'+engagement+'/fieldwork/physical'),403,'scope.denied');
          await failure(await createCustody(specimen,pbcReviewerAuth),403,'scope.denied');
          const itemId=(await ok(await createCustody())).value;
          assert.match(itemId,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
          await failure(await createCustody(),409,'idempotency.conflict');
          const itemPath=base+'/'+itemId;
          const move=(changes:object={},actor:Record<string,string>=pbcAuth)=>
            custody('/physical-items/'+itemId+'/move',actor,{toLocation:'Secured archive room',expectedRevision:'1',reviewed:true,...changes});
          const start=await ok(await custody(itemPath));
          assert.deepEqual([start.nativePhysicalCustodyOnly,start.item.id,start.item.createdByUserId,start.item.fileIndex,start.item.boxReference,
            start.item.description,start.item.location,start.item.revision],
          [true,itemId,pbcPreparerId,specimen.fileIndex,specimen.boxReference,specimen.description,specimen.location,'1']);
          await failure(await custody('/engagements/'+engagement+'/fieldwork/physical/'+itemId),403,'scope.denied');
          await failure(await custody(itemPath,pbcReviewerAuth),403,'scope.denied');
          await failure(await move({expectedRevision:'2'}),409,'revision.stale');
          await failure(await move({toLocation:specimen.location}),400,'request.invalid');
          await failure(await move({reviewed:false}),400,'request.invalid');
          await failure(await move({},pbcReviewerAuth),403,'scope.denied');
          const races=await Promise.all([move(),move()]);
          assert.equal(races.filter(x=>x.ok).length,1);
          assert.deepEqual(await ok(races.find(x=>x.ok)!),{value:true});
          await failure(races.find(x=>!x.ok)!,409,'revision.stale');
          const current=await ok(await custody(itemPath));
          assert.deepEqual([current.item.revision,current.item.location,current.item.createdAt],['2','Secured archive room',start.item.createdAt]);
          const event=current.movements[0];
          assert.deepEqual([event.revision,event.fromLocation,event.toLocation,event.movedByUserId],
            ['2',specimen.location,'Secured archive room',pbcPreparerId]);
          assert.deepEqual(current.movements.slice(1),start.movements);
          const retainedItem=await db.nativePhysicalItem.findUniqueOrThrow({where:{id:itemId}});
          assert.equal(retainedItem.initialLocation,specimen.location);
          const movementRows=await db.nativePhysicalMovement.findMany({where:{...pbcScope,itemId},orderBy:{revision:'asc'}});
          assert.deepEqual(movementRows.map(row=>[row.action,row.revision,row.fromLocation,row.toLocation]),
            [['REGISTER',1n,null,specimen.location],['MOVE',2n,specimen.location,'Secured archive room']]);
          await assert.rejects(db.nativePhysicalMovement.update({where:{id:movementRows[0].id},data:{toLocation:'forged'}}));
          const inventory=await ok(await custody(base+'?page=0'));
          const moved=inventory.items.find((x:{id:string})=>x.id===itemId);
          assert.deepEqual(moved,current.item);
          if(process.env['RUN_NATIVE_PHYSICAL_CUSTODY_BROWSER']==='1'){
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                stdio:'inherit',env:{...process.env,NATIVE_PHYSICAL_CUSTODY_ORIGIN:custodyOrigin,
                  NATIVE_PHYSICAL_CUSTODY_ENGAGEMENT_ID:engagementId,NATIVE_PHYSICAL_CUSTODY_STAFF_COOKIE:pbcAuth.cookie.split(';')[0]}});
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native physical custody browser check failed.')));
            });
          }
          await db.roleGrant.update({where:{id:custodyPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await failure(await custody(itemPath),403,'scope.denied');
          await failure(await move({expectedRevision:'2'}),403,'scope.denied');
        });
        // Each scenario uses the full HTTP policy. Share PostgreSQL state and real sessions, not
        // a single IP's rolling request budget across unrelated suites on faster CI runners.
        // 159: exact supplemental procedure authority, independent publication, no catalogue or readiness claim.
        await withPbcDraftListener(async pbcOrigin => {
          const manualRoot='/api/ui/engagements/'+engagementId+'/native-manual-procedures';
          const manualCall=(suffix='',auth=pbcAuth,body?:object,target=engagementId)=>fetch(
            pbcOrigin+manualRoot.replace(engagementId,target)+suffix,{
            method:body?'POST':'GET',headers:{...auth,...(body?{'content-type':'application/json'}:{})},
            ...(body?{body:JSON.stringify(body)}:{}),
          });
          await failure(await manualCall(),403,'scope.denied');
          const authorPower=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
            capability:'NATIVE_MANUAL_PROCEDURE_AUTHOR',grantedBy:fixtureUser}});
          const publishPower=await db.roleGrant.create({data:{...pbcScope,userId:planManagerId,
            capability:'NATIVE_MANUAL_PROCEDURE_PUBLISH',grantedBy:fixtureUser}});
          try {
            const initial=await ok(await manualCall());
            assert.deepEqual([initial.nativeSupplementalOnly,initial.engagementId,initial.canAuthor,initial.canPublish],
              [true,engagementId,true,false]);
            const independent=await ok(await manualCall('',planAuth));
            assert.deepEqual([independent.canAuthor,independent.canPublish],[false,true]);
            await failure(await manualCall('',pbcReviewerAuth),403,'scope.denied');
            await failure(await manualCall('',pbcAuth,undefined,randomUUID()),403,'scope.denied');
            const authoredInput={requestId:randomUUID(),code:'MANUAL-FIXTURE-159',title:'Synthetic supplemental procedure',
              wording:'Trace the flagged synthetic occurrence to its documented entry.',
              rationale:'Record an additional local procedure, not an official catalogue step.'};
            const authorPreview=await ok(await manualCall('/definitions/preview',pbcAuth,authoredInput));
            assert.deepEqual([authorPreview.nativeSupplementalOnly,authorPreview.engagementId,authorPreview.requestId],
              [true,engagementId,authoredInput.requestId]);
            assert.match(authorPreview.reviewBasis,/^[a-f0-9]{64}$/);
            assert.match(authorPreview.contentHash,/^[a-f0-9]{64}$/);
            const authorSave={...authoredInput,reviewed:true,reviewBasis:authorPreview.reviewBasis};
            await failure(await manualCall('/definitions',pbcAuth,{...authorSave,reviewed:false}),400,'request.invalid');
            const authored=await ok(await manualCall('/definitions',pbcAuth,authorSave));
            assert.deepEqual([authored.nativeSupplementalOnly,authored.engagementId,authored.requestId,authored.actorId,
              authored.action,authored.contentHash],[true,engagementId,authoredInput.requestId,pbcPreparerId,'AUTHOR',authorPreview.contentHash]);
            assert.deepEqual(await ok(await manualCall('/definitions',pbcAuth,authorSave)),authored);
            const authorRecovery='/receipts/'+authoredInput.requestId;
            assert.deepEqual(await ok(await manualCall(authorRecovery)),{found:true,receipt:authored});
            assert.deepEqual(await ok(await manualCall(authorRecovery,planAuth)),{found:false,receipt:null});
            const inspect=async()=> (await ok(await manualCall('',planAuth))).items.find((r:{id:string})=>r.id===authored.definitionId);
            const authorRow=await inspect();
            assert.deepEqual([authorRow.code,authorRow.title,authorRow.wording,authorRow.rationale,authorRow.authorId,
              authorRow.status,authorRow.publicationId,authorRow.applicabilityId],[authoredInput.code,authoredInput.title,
              authoredInput.wording,authoredInput.rationale,pbcPreparerId,'DRAFT',null,null]);
            const publish={requestId:randomUUID(),definitionId:authored.definitionId,kind:'PUBLISH',publicationId:null,
              rationale:'Independently verified the exact supplemental text.'};
            await failure(await manualCall('/decisions/preview',pbcAuth,publish),403,'scope.denied');
            const publishPreview=await ok(await manualCall('/decisions/preview',planAuth,publish));
            const publishExact={...publish,reviewed:true,reviewBasis:publishPreview.reviewBasis};
            const published=await ok(await manualCall('/decisions',planAuth,publishExact));
            assert.deepEqual([published.definitionId,published.actorId,published.action,published.contentHash],
              [authored.definitionId,planManagerId,'PUBLISH',authored.contentHash]);
            const publishedRow=await inspect();
            assert.deepEqual([publishedRow.status,publishedRow.publicationId,publishedRow.applicabilityId],['PUBLISHED',published.recordId,null]);
            const applies={requestId:randomUUID(),definitionId:authored.definitionId,kind:'APPLICABLE',publicationId:published.recordId,
              rationale:'This supplemental procedure applies to this exact synthetic FSA only.'};
            await failure(await manualCall('/decisions/preview',pbcAuth,applies),403,'scope.denied');
            const applicationPreview=await ok(await manualCall('/decisions/preview',planAuth,applies));
            const exactApplication={...applies,reviewed:true,reviewBasis:applicationPreview.reviewBasis};
            assert.equal(independent.nativeSourceApplicability,true);
            const applyOriginal=(data:object,auth=planAuth,id=authored.definitionId)=>fetch(
              pbcOrigin+'/api/ui/procedures/'+id+'/applicability',{
                method:'POST',headers:{...auth,'content-type':'application/json'},body:JSON.stringify(data),
              });
            const expectedApplicability={commandId:applies.requestId,decision:'APPLICABLE',rationale:applies.rationale,
              expectedApplicabilityRevision:0,expectedDefinitionRevision:1,proposalDecisionId:null,
              publicationId:published.recordId,reviewed:true,reviewBasis:applicationPreview.reviewBasis};
            await failure(await applyOriginal(expectedApplicability,pbcAuth),403,'scope.denied');
            await failure(await applyOriginal(expectedApplicability,planAuth,randomUUID()),403,'scope.denied');
            await failure(await applyOriginal({...expectedApplicability,reviewed:false}),400,'request.invalid');
            await failure(await applyOriginal({...expectedApplicability,decision:'NOT_APPLICABLE'}),400,'request.invalid');
            await failure(await applyOriginal({...expectedApplicability,expectedDefinitionRevision:2}),400,'request.invalid');
            await failure(await applyOriginal({...expectedApplicability,expectedApplicabilityRevision:1}),400,'request.invalid');
            await failure(await applyOriginal({...expectedApplicability,reviewBasis:'f'.repeat(64)}),409,'generation.stale');
            assert.equal((await inspect()).status,'PUBLISHED');
            const sourceApplicable=await ok(await applyOriginal(expectedApplicability));
            assert.ok(sourceApplicable.value.decisionId);
            assert.deepEqual(sourceApplicable.value,{nativeSupplementalOnly:true,auditProcedureId:authored.definitionId,
              sourceProcedureId:authoredInput.code,status:'APPLICABLE',procedureStatus:'IN_PROGRESS',
              decisionId:sourceApplicable.value.decisionId,applicabilityRevision:1,action:'APPLICABLE'});
            assert.deepEqual(await ok(await applyOriginal(expectedApplicability)),sourceApplicable);
            const applied=await ok(await manualCall('/decisions',planAuth,exactApplication));
            assert.equal(sourceApplicable.value.decisionId,applied.recordId);
            assert.equal(await db.nativeManualProcedureDecision.count({
              where:{...pbcScope,definitionId:authored.definitionId,kind:'APPLICABLE'},
            }),1);
            assert.equal((await applyOriginal({...expectedApplicability,rationale:'Changed already reviewed decision.'})).status,409);
            assert.deepEqual([applied.definitionId,applied.actorId,applied.action,applied.contentHash],
              [authored.definitionId,planManagerId,'APPLICABLE',authored.contentHash]);
            assert.deepEqual(await ok(await manualCall('/decisions',planAuth,exactApplication)),applied);
            assert.deepEqual(await ok(await manualCall('/receipts/'+applies.requestId,planAuth)),{found:true,receipt:applied});
            assert.deepEqual(await ok(await manualCall('/receipts/'+applies.requestId,pbcAuth)),{found:false,receipt:null});
            const finalManual=await inspect();
            assert.deepEqual([finalManual.status,finalManual.publicationId,finalManual.applicabilityId,finalManual.contentHash],
              ['APPLICABLE',published.recordId,applied.recordId,authored.contentHash]);
            assert.ok(!Object.hasOwn(finalManual,'reviewedResultId')&&!Object.hasOwn(finalManual,'catalogueId'));
            // 164: attach one actual custody item to the independently published and applicable native definition.
            await withPbcDraftListener(async physicalLinkOrigin=>{
              const physicalBase='/api/ui/engagements/'+engagementId+'/fieldwork/physical';
              const physicalCall=(suffix:string,auth=pbcAuth,input?:object)=>fetch(physicalLinkOrigin+suffix,{
                method:input?'POST':'GET',headers:{...auth,...(input?{'content-type':'application/json'}:{})},
                ...(input?{body:JSON.stringify(input)}:{}),
              });
              const createPhysical=async(fileIndex:string)=>(await ok(await physicalCall(physicalBase,pbcAuth,{
                fileIndex,boxReference:'Synthetic box 164',description:'Synthetic physical evidence location',location:'Intake cabinet',
              }))).value;
              await failure(await physicalCall('/api/ui/physical-items/'+randomUUID()+'/link',pbcAuth,{
                procedureId:authored.definitionId,
              }),403,'scope.denied');
              const custodyLinkPower=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
                capability:'NATIVE_PHYSICAL_CUSTODY',grantedBy:fixtureUser}});
              try {
                const physicalId=await createPhysical('SYN-DIRECT-164');
                const detailPath=physicalBase+'/'+physicalId;
                const attachPath='/api/ui/physical-items/'+physicalId+'/link';
                const linkInput={procedureId:authored.definitionId};
                const baseline=await ok(await physicalCall(detailPath));
                assert.equal(baseline.nativePhysicalProcedureLinks,true);
                assert.deepEqual(baseline.procedureLinks,[]);
                await failure(await physicalCall(attachPath,planAuth,linkInput),403,'scope.denied');
                await failure(await physicalCall(attachPath,pbcAuth,{procedureId:randomUUID()}),403,'scope.denied');
                await failure(await physicalCall('/api/ui/physical-items/'+randomUUID()+'/link',pbcAuth,linkInput),403,'scope.denied');
                const linkId=(await ok(await physicalCall(attachPath,pbcAuth,linkInput))).value;
                assert.equal((await ok(await physicalCall(attachPath,pbcAuth,linkInput))).value,linkId);
                const scopedLink=await db.nativePhysicalProcedureLink.findUniqueOrThrow({where:{id:linkId}});
                assert.deepEqual([scopedLink.firmId,scopedLink.clientId,scopedLink.engagementId,scopedLink.itemId,
                  scopedLink.definitionId,scopedLink.publicationId,scopedLink.applicabilityId,scopedLink.actorUserId],
                [firmId,clientId,engagementId,physicalId,authored.definitionId,published.recordId,applied.recordId,pbcPreparerId]);
                assert.equal(await db.nativePhysicalProcedureLink.count({where:{...pbcScope,itemId:physicalId}}),1);
                const linked=await ok(await physicalCall(detailPath));
                assert.deepEqual(linked.item,baseline.item);
                assert.deepEqual(linked.movements,baseline.movements);
                assert.deepEqual(linked.procedureLinks.map((row:{id:string;procedureId:string;code:string;title:string})=>
                  [row.id,row.procedureId,row.code,row.title]),[[linkId,authored.definitionId,authoredInput.code,authoredInput.title]]);
                if(process.env['RUN_NATIVE_PHYSICAL_LINK_BROWSER']==='1') {
                  const browserItemId=await createPhysical('SYN-BROWSER-164');
                  await new Promise<void>((done,reject)=>{
                    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                      env:{...process.env,NATIVE_PHYSICAL_LINK_ORIGIN:physicalLinkOrigin,NATIVE_PHYSICAL_LINK_ENGAGEMENT_ID:engagementId,
                        NATIVE_PHYSICAL_LINK_STAFF_COOKIE:pbcAuth.cookie.split(';')[0],NATIVE_PHYSICAL_LINK_PROCEDURE_ID:authored.definitionId,
                        NATIVE_PHYSICAL_LINK_PROCEDURE_CODE:authoredInput.code,NATIVE_PHYSICAL_LINK_ITEM_ID:browserItemId,
                        NATIVE_PHYSICAL_LINK_FILE_INDEX:'SYN-BROWSER-164'},stdio:'inherit',
                    });
                    child.once('error',reject);
                    child.once('exit',code=>code===0?done():reject(new Error('Native physical procedure link browser verification failed.')));
                  });
                }
                await db.roleGrant.update({where:{id:custodyLinkPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                await failure(await physicalCall(attachPath,pbcAuth,linkInput),403,'scope.denied');
              } finally {
                await db.roleGrant.updateMany({where:{id:custodyLinkPower.id,revokedAt:null},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
            });

            if(process.env['RUN_NATIVE_MANUAL_PROCEDURE_BROWSER']==='1'||process.env['RUN_NATIVE_MANUAL_RESULTS_BROWSER']==='1') {
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,RUN_NATIVE_MANUAL_PROCEDURE_BROWSER:'1',NATIVE_MANUAL_PROCEDURE_ORIGIN:pbcOrigin,NATIVE_MANUAL_PROCEDURE_ENGAGEMENT_ID:engagementId,
                    NATIVE_MANUAL_PROCEDURE_AUTHOR_COOKIE:pbcAuth.cookie.split(';')[0],
                    NATIVE_MANUAL_PROCEDURE_PUBLISHER_COOKIE:planAuth.cookie.split(';')[0]},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native supplemental procedure browser verification failed.')));
              });
            }
          } finally {
            for(const grant of [authorPower,publishPower])
              await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await failure(await manualCall(),403,'scope.denied');
        });

        // Exercise a real accepted TB, approved mapping and materiality before relying on supplemental results.
        await withPbcDraftListener(async pbcOrigin => {
          const grants160=await Promise.all([
            ...['FIELDWORK_WRITE','ENGAGEMENT_READ'].map(capability=>db.roleGrant.create({data:{firmId,clientId,userId:pbcPreparerId,capability,grantedBy:fixtureUser}})),
            ...['FIELDWORK_FINALIZE','ENGAGEMENT_READ'].map(capability=>db.roleGrant.create({data:{firmId,clientId,userId:pbcReviewerId,capability,grantedBy:fixtureUser}})),
            ...[planManagerId,pbcReviewerId].map(userId=>db.roleGrant.create({data:{firmId,userId,capability:'TAXONOMY_MANAGE',grantedBy:fixtureUser}})),
            ...[[pbcReviewerId,'MATERIALITY_MANAGE'],[planManagerId,'MATERIALITY_APPROVE'],
              [pbcPreparerId,'NATIVE_MANUAL_RESULT_SUBMIT'],[planManagerId,'NATIVE_MANUAL_RESULT_REVIEW']].map(([userId,capability])=>
              db.roleGrant.create({data:{...pbcScope,userId:userId!,capability:capability!,grantedBy:fixtureUser}})),
          ]);
          try {
            const resultRoot='/api/ui/engagements/'+engagementId+'/native-manual-results';
            const resultCall=(suffix='',auth=pbcAuth,input?:object)=>fetch(pbcOrigin+resultRoot+suffix,{
              method:input?'POST':'GET',headers:{...auth,...(input?{'content-type':'application/json'}:{})},
              ...(input?{body:JSON.stringify(input)}:{}),
            });
            assert.equal((await ok(await resultCall())).planningReady,false);
            const basis160=await approveNativePlanningBasisFixture({origin:pbcOrigin,clientId,engagementId,
              approverId:planManagerId,reviewerId:pbcReviewerId,preparer:pbcAuth,reviewer:pbcReviewerAuth,approver:planAuth});
            planningBasis160PeriodId=basis160.period;
            await verifyPeriodPlanApproval(pbcScope, basis160, pbcPreparerId, pbcReviewerId, fixtureUser);
            if (process.env.RUN_PERIOD_PLAN_BROWSER === '1') {
              // Browser approval commits. Keep the original planning audit intact for every later scenario.
              for (const command of [
                ['createdb', '-U', 'test_owner', 'period_plan_browser'],
                ['pg_dump', '-U', 'test_owner', '-Fc', '-f', '/tmp/plan.dump', 'auditsphere'],
                ['pg_restore', '-U', 'test_owner', '-e', '-d', 'period_plan_browser', '/tmp/plan.dump'],
              ]) assert.equal((await container.exec(command)).exitCode, 0, command[0]);
              const copy = new URL(uri);
              copy.pathname = '/period_plan_browser';
              execFileSync(process.execPath, ['apps/api/tests/period-plan-browser.ts', engagementId, pbcPreparerId, pbcReviewerId,
                basis160.period, basis160.dataset, basis160.mappingId, colleague], {
                env: { ...env, DATABASE_URL: copy.href, MIGRATION_DATABASE_URL: copy.href }, stdio: 'inherit', timeout: 90000,
              });
            }
            const panel=await ok(await resultCall());
            assert.deepEqual([panel.nativeManualResultsOnly,panel.engagementId,panel.canSubmit,panel.canReview,panel.planningReady,
              panel.unavailablePriorResults],[true,engagementId,true,false,true,0]);
            const definition=panel.items.find((row:{code:string})=>row.code==='MANUAL-FIXTURE-159');
            assert.equal(definition.state,'APPLICABLE');
            const proof160Reference='SYNTHETIC-DIRECT-RESULT-160';
            const submission={requestId:randomUUID(),definitionId:definition.definitionId,applicabilityId:definition.applicabilityId,
              workPerformed:'😀 Reviewed synthetic scoped source entries.',conclusion:'The retained observation supports the local procedure.',
              manualEvidence:[{reference:proof160Reference,observation:'Independently review the exact recorded synthetic observation.'}]};
            await failure(await resultCall('/submit/preview',planAuth,submission),403,'scope.denied');
            const submitPreview=await ok(await resultCall('/submit/preview',pbcAuth,submission));
            assert.deepEqual([submitPreview.action,submitPreview.definitionId,submitPreview.applicabilityId],
              ['SUBMIT',definition.definitionId,definition.applicabilityId]);
            assert.match(submitPreview.evidenceDigest,/^[a-f0-9]{64}$/);
            const submit={...submission,reviewed:true,reviewBasis:submitPreview.reviewBasis};
            const submitted=await ok(await resultCall('/submit',pbcAuth,submit));

            // A genuine submitted supplemental result, without independent review, is not evidence for this assessment.
            await withPbcDraftListener(async goingOrigin => {
              const path = goingOrigin + '/api/ui/engagements/' + engagementId + '/completion/going-concern-assessments';
              const testGrant = await db.roleGrant.create({ data: { ...pbcScope, userId: pbcPreparerId,
                capability: 'NATIVE_GOING_CONCERN_PREPARE', grantedBy: fixtureUser } });
              try {
                const day = '2027-01-17';
                const state = await ok(await fetch(path + '/state?assessmentDate=' + day, { headers: pbcAuth }));
                assert.equal(state.nativeReviewedManualEvidenceOnly, true);
                assert.equal(state.canPrepare, true);
                await failure(await fetch(path + '/prepare/preview', { method: 'POST',
                  headers: { ...pbcAuth, 'content-type': 'application/json' },
                  body: JSON.stringify({ requestId: randomUUID(), reviewBasis: state.reviewBasis, expectedRevision: '0',
                    fields: { procedureId: null, assessmentDate: day, periodCoveredTo: '2027-12-31',
                      forecastReviewOutcome: 'Synthetic scoped forecast observation.', materialUncertaintyIdentified: false,
                      disclosureAdequate: true, currency: 'QAR', rationale: 'Synthetic evidence cannot be used before review.',
                      evidenceReferences: ['SYNTHETIC-DIRECT-RESULT-160'] } }) }), 409, 'gate.blocked');
                assert.equal(await db.nativeGoingConcernRevision.count({ where: pbcScope }), 0);
              } finally {
                await db.roleGrant.update({ where: { id: testGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
              }
            });
            // 163: immutable typed notes on the exact submitted result; response does not satisfy independent review.
            const { unresolvedReviewNotes } = await import('../../../packages/server/src/modules/fieldwork/public.js');
            const noteBlockers = (scope = pbcScope) => db.$transaction(tx => unresolvedReviewNotes(tx, scope));
            const existingNoteBlockers = new Set(await noteBlockers());
            await withPbcDraftListener(async noteOrigin=>{
              const noteWrite=(suffix:string,auth:Record<string,string>,body:object)=>fetch(noteOrigin+'/api/ui/review-notes'+suffix,{
                method:'POST',headers:{...auth,'content-type':'application/json'},body:JSON.stringify(body),
              });
              const noteReviewTrial=()=>fetch(noteOrigin+resultRoot+'/review/preview',{
                method:'POST',headers:{...planAuth,'content-type':'application/json'},
                body:JSON.stringify({requestId:randomUUID(),resultId:submitted.resultId,rationale:'Review will wait for exact note resolution.'}),
              });
              const excerpt='synthetic scoped source entries';
              const noteInput={resultId:submitted.resultId,field:'WORK_PERFORMED',excerpt,body:'Clarify which synthetic entry was compared.'};
              await failure(await noteWrite('',planAuth,noteInput),403,'scope.denied');
              const noteRespondGrant=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
                capability:'NATIVE_MANUAL_NOTE_RESPOND',grantedBy:fixtureUser}});
              const noteReviewGrant=await db.roleGrant.create({data:{...pbcScope,userId:planManagerId,
                capability:'NATIVE_MANUAL_NOTE_REVIEW',grantedBy:fixtureUser}});
              try {
                await failure(await noteWrite('',pbcAuth,noteInput),403,'scope.denied');
                await failure(await noteWrite('',planAuth,{...noteInput,resultId:randomUUID()}),403,'scope.denied');
                const invalidExcerpt=await noteWrite('',planAuth,{...noteInput,excerpt:excerpt.toUpperCase()});
                await failure(invalidExcerpt,400,'request.invalid');
                const initialNote=(await ok(await noteWrite('',planAuth,noteInput))).value;
                const anchor=await db.nativeManualResultNote.findUniqueOrThrow({where:{id:initialNote}});
                assert.deepEqual([anchor.resultId,anchor.resultRevision,anchor.field,anchor.excerpt,anchor.startOffset,anchor.actorUserId],
                  [submitted.resultId,1n,'WORK_PERFORMED',excerpt,submission.workPerformed.indexOf(excerpt),planManagerId]);
                assert.notEqual(anchor.startOffset,[...submission.workPerformed.slice(0,anchor.startOffset)].length,'UTF-16 rather than code-point offset');
                const openHandoffNotes = new Set([...existingNoteBlockers, initialNote]);
                assert.deepEqual(new Set(await noteBlockers()), openHandoffNotes);
                assert.deepEqual(await noteBlockers({ ...pbcScope, engagementId: randomUUID() }), []);
                assert.deepEqual(await noteBlockers({ ...pbcScope, firmId: randomUUID() }), []);
                const assertReviewBlocked=async()=>{
                  const response=await noteReviewTrial();
                  assert.equal(response.status,409,await response.clone().text());
                  assert.equal((await response.json()).code,'gate.blocked');
                };
                await assertReviewBlocked();
                const notesView=await ok(await resultCall('',planAuth));
                assert.equal(notesView.nativeAnchoredNotes,true);
                const noteItem=notesView.items.find((row:{resultId:string})=>row.resultId===submitted.resultId).notes.items
                  .find((row:{id:string})=>row.id===initialNote);
                assert.deepEqual([noteItem.field,noteItem.excerpt,noteItem.start,noteItem.body,noteItem.status,noteItem.events],
                  [noteInput.field,excerpt,anchor.startOffset,noteInput.body,'OPEN',[]]);
                const events='/'+initialNote+'/events';
                const responseDraft={kind:'RESPONSE',body:'Identified the exact synthetic sample entry and its scoped record.'};
                const resolution={kind:'RESOLVED',body:'Independently reviewed the exact focused response.'};
                await failure(await noteWrite(events,pbcAuth,resolution),403,'scope.denied');
                await failure(await noteWrite(events,planAuth,responseDraft),403,'scope.denied');
                assert.deepEqual(await ok(await noteWrite(events,pbcAuth,responseDraft)),{value:true});
                assert.deepEqual(new Set(await noteBlockers()), openHandoffNotes, 'A preparer reply does not clear manager handoff evidence');
                await assertReviewBlocked();
                assert.deepEqual(await ok(await noteWrite(events,planAuth,resolution)),{value:true});
                assert.deepEqual(new Set(await noteBlockers()), existingNoteBlockers, 'Only independent resolution clears this handoff blocker');
                const noteEvents=await db.nativeManualResultNoteEvent.findMany({where:{noteId:initialNote},orderBy:{ordinal:'asc'}});
                assert.deepEqual(noteEvents.map(row=>[row.kind,row.actorUserId,row.body]),
                  [['RESPONSE',pbcPreparerId,responseDraft.body],['RESOLVED',planManagerId,resolution.body]]);
                const reviewedQuestion=await ok(await noteReviewTrial());
                assert.equal(reviewedQuestion.action,'REVIEW');
                assert.equal(reviewedQuestion.evidenceDigest,submitted.evidenceDigest);
                const unchanged=(await ok(await resultCall())).items.find((row:{resultId:string})=>row.resultId===submitted.resultId);
                assert.deepEqual([unchanged.state,unchanged.evidenceDigest,unchanged.workPerformed,unchanged.conclusion,unchanged.manualEvidence],
                  ['SUBMITTED',submitted.evidenceDigest,submission.workPerformed,submission.conclusion,submission.manualEvidence]);
                if(process.env['RUN_NATIVE_ANCHORED_NOTES_BROWSER']==='1') {
                  await new Promise<void>((done,reject)=>{
                    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                      env:{...process.env,NATIVE_MANUAL_REVIEW_NOTES_ORIGIN:noteOrigin,NATIVE_MANUAL_REVIEW_NOTES_ENGAGEMENT_ID:engagementId,
                        NATIVE_MANUAL_REVIEW_NOTES_DEFINITION_ID:definition.definitionId,NATIVE_MANUAL_REVIEW_NOTES_RESULT_ID:submitted.resultId,
                        NATIVE_MANUAL_REVIEW_NOTES_PROCEDURE_CODE:definition.code,NATIVE_MANUAL_REVIEW_NOTES_PREPARER_COOKIE:pbcAuth.cookie.split(';')[0],
                        NATIVE_MANUAL_REVIEW_NOTES_REVIEWER_COOKIE:planAuth.cookie.split(';')[0]},stdio:'inherit',
                    });
                    child.once('error',reject);
                    child.once('exit',code=>code===0?done():reject(new Error('Native anchored notes browser verification failed.')));
                  });
                }
              } finally {
                for(const grant of [noteRespondGrant,noteReviewGrant])
                  await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
              await failure(await noteWrite('',planAuth,noteInput),403,'scope.denied');
            });

            assert.deepEqual(await ok(await resultCall('/submit',pbcAuth,submit)),submitted);
            assert.deepEqual(await ok(await resultCall('/receipts/'+submission.requestId,planAuth)),{found:false,receipt:null});
            const review={requestId:randomUUID(),resultId:submitted.resultId,rationale:'Independently reviewed actual supplemental evidence.'};
            await failure(await resultCall('/review/preview',pbcAuth,review),403,'scope.denied');
            const reviewPreview=await ok(await resultCall('/review/preview',planAuth,review));
            assert.deepEqual([reviewPreview.action,reviewPreview.resultId,reviewPreview.evidenceDigest],
              ['REVIEW',submitted.resultId,submitted.evidenceDigest]);
            const result160Reviewed=await ok(await resultCall('/review',planAuth,{...review,reviewed:true,reviewBasis:reviewPreview.reviewBasis}));
            assert.deepEqual([result160Reviewed.resultId,result160Reviewed.actorId,result160Reviewed.evidenceDigest],
              [submitted.resultId,planManagerId,submitted.evidenceDigest]);
            assert.ok(result160Reviewed.reviewId);
            assert.deepEqual(await ok(await resultCall('/receipts/'+review.requestId,planAuth)),{found:true,receipt:result160Reviewed});
            const final=(await ok(await resultCall())).items.find((row:{resultId:string})=>row.resultId===submitted.resultId);
            assert.deepEqual([final.state,final.reviewId,final.manualEvidence],['REVIEWED',result160Reviewed.reviewId,submission.manualEvidence]);

            // 161: source-shaped going-concern records based only on exact independently reviewed native evidence.
            const goingMakerGrant = await db.roleGrant.create({ data: { ...pbcScope, userId: pbcPreparerId,
              capability: 'NATIVE_GOING_CONCERN_PREPARE', grantedBy: fixtureUser } });
            const goingReviewGrant = await db.roleGrant.create({ data: { ...pbcScope, userId: planManagerId,
              capability: 'NATIVE_GOING_CONCERN_REVIEW', grantedBy: fixtureUser } });
            const goingEvidenceReference = 'SYNTHETIC-DIRECT-RESULT-160';
            const {nativeGoingConcernCompletionEvidence}=await import('../../../packages/server/src/modules/fieldwork/public.js');
            const governingConcern=(scope=pbcScope)=>db.$transaction(tx=>nativeGoingConcernCompletionEvidence(tx,scope));
            assert.deepEqual(await governingConcern(),{state:'NO_NATIVE_ASSESSMENT'});
            const goingBase = '/engagements/' + engagementId + '/completion/going-concern-assessments';
            try {
              await withPbcDraftListener(async goingOrigin => {
                const rpc = (suffix: string, auth: Record<string, string> = pbcAuth, body?: object, base = goingBase) =>
                  fetch(goingOrigin + '/api/ui' + base + suffix, { method: body === undefined ? 'GET' : 'POST',
                    headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
                const day = '2027-01-17';
                const state = (auth: Record<string, string> = pbcAuth, date = day) => rpc('/state?assessmentDate=' + date, auth).then(ok);
                const fields = { procedureId: null, assessmentDate: day, periodCoveredTo: '2027-12-31',
                  forecastReviewOutcome: 'Synthetic staff-recorded forecast review observation.',
                  materialUncertaintyIdentified: false, disclosureAdequate: true, currency: 'QAR',
                  rationale: 'Synthetic completion exercise; no forecast or opinion is being independently certified.',
                  evidenceReferences: [goingEvidenceReference] };
                const prepare = (basis: { reviewBasis: string; expectedRevision: string }, inputs: object = fields) =>
                  ({ requestId: randomUUID(), expectedRevision: basis.expectedRevision, reviewBasis: basis.reviewBasis, fields: inputs });
                const receiptLookup = (requestId: string, requestHash: string, auth: Record<string, string> = pbcAuth) =>
                  rpc('/receipts/' + requestId + '?requestHash=' + requestHash, auth);
                const before = await state();
                assert.deepEqual([before.nativeReviewedManualEvidenceOnly, before.engagementId, before.clientId, before.assessmentDate,
                  before.expectedRevision, before.record, before.canPrepare, before.canReview], [true, engagementId, clientId, day, '0', null, true, false]);
                const reviewerBefore = await state(planAuth);
                assert.equal(reviewerBefore.canPrepare, false);
                assert.equal(reviewerBefore.canReview, false);
                assert.notEqual(reviewerBefore.reviewBasis, before.reviewBasis);
                await failure(await rpc('/state?assessmentDate=2027-02-30'), 400, 'request.invalid');
                await failure(await rpc('/state?assessmentDate=' + day, pbcAuth,
                  undefined, '/engagements/' + engagement + '/completion/going-concern-assessments'), 403, 'scope.denied');
                await failure(await rpc('/prepare/preview', pbcAuth, prepare(before, { ...fields,
                  periodCoveredTo: '2026-12-31' })), 400, 'request.invalid');
                await failure(await rpc('/prepare/preview', pbcAuth, prepare(before, { ...fields,
                  evidenceReferences: ['UNKNOWN-SYNTHETIC-161'] })), 409, 'gate.blocked');
                await failure(await rpc('/prepare/preview', pbcAuth, prepare(before, { ...fields,
                  procedureId: randomUUID() })), 400, 'request.invalid');
                await failure(await rpc('/prepare/preview', planAuth, prepare(reviewerBefore)), 403, 'scope.denied');
                const firstCommand = prepare(before);
                const firstPreview = (await ok(await rpc('/prepare/preview', pbcAuth, firstCommand))).value;
                assert.deepEqual([firstPreview.action, firstPreview.requestId, firstPreview.canProceed, firstPreview.currentRecord],
                  ['PREPARE', firstCommand.requestId, true, null]);
                const firstExecute = { ...firstCommand, expectedRequestHash: firstPreview.requestHash, reviewed: true };
                await failure(await rpc('/prepare', { cookie: pbcAuth.cookie }, firstExecute), 403, 'csrf.invalid');
                const first = (await ok(await rpc('/prepare', pbcAuth, firstExecute))).value;
                assert.equal(first.actorId, pbcPreparerId);
                assert.deepEqual([first.result.revision, first.result.reviewedRevision, first.result.reviewedByUserId,
                  first.result.procedureId, first.result.conclusion, first.result.evidenceReferences],
                  ['1', null, null, null, 'NO_MATERIAL_UNCERTAINTY', [goingEvidenceReference]]);
                assert.deepEqual(await governingConcern(),{state:'ONE_NATIVE_ASSESSMENT',horizon:'MET',review:null});
                assert.deepEqual((await ok(await rpc('/prepare', pbcAuth, firstExecute))).value, first);
                assert.deepEqual(await ok(await receiptLookup(first.requestId, first.requestHash)), { found: true, receipt: first });
                assert.deepEqual(await ok(await receiptLookup(first.requestId, first.requestHash, planAuth)), { found: false, receipt: null });
                const changedHash = (first.requestHash.startsWith('0') ? '1' : '0') + first.requestHash.slice(1);
                await failure(await receiptLookup(first.requestId, changedHash), 409, 'idempotency.conflict');
                await failure(await rpc('/prepare', pbcAuth, { ...firstExecute, fields: { ...fields, rationale: 'Changed intent.' } }),
                  409, 'idempotency.conflict');
                await failure(await rpc('/prepare/preview', pbcAuth, prepare(before)), 409, 'generation.stale');
                const reviewPath = '/' + first.goingConcernAssessmentId + '/review';
                const reviewState = await state(planAuth);
                assert.deepEqual([reviewState.expectedRevision, reviewState.canReview, reviewState.record.id],
                  ['1', true, first.goingConcernAssessmentId]);
                const makerState = await state();
                assert.equal(makerState.canReview, false);
                const check = { requestId: randomUUID(), expectedRevision: '1', reviewBasis: reviewState.reviewBasis, fields: null };
                await failure(await rpc(reviewPath + '/preview', pbcAuth, { ...check, reviewBasis: makerState.reviewBasis }), 403, 'scope.denied');
                const reviewPreview = (await ok(await rpc(reviewPath + '/preview', planAuth, check))).value;
                assert.deepEqual([reviewPreview.action, reviewPreview.canProceed, reviewPreview.currentRecord.id], ['REVIEW', true, first.goingConcernAssessmentId]);
                const reviewExec = { ...check, expectedRequestHash: reviewPreview.requestHash, reviewed: true };
                const reviewedReceipt = (await ok(await rpc(reviewPath, planAuth, reviewExec))).value;
                assert.deepEqual([reviewedReceipt.actorId, reviewedReceipt.result.recordedByUserId, reviewedReceipt.result.reviewedByUserId,
                  reviewedReceipt.result.revision, reviewedReceipt.result.reviewedRevision], [planManagerId, pbcPreparerId, planManagerId, '2', '1']);
                assert.deepEqual((await ok(await rpc(reviewPath, planAuth, reviewExec))).value, reviewedReceipt);
                assert.deepEqual(await ok(await receiptLookup(reviewedReceipt.requestId, reviewedReceipt.requestHash, planAuth)),
                  { found: true, receipt: reviewedReceipt });
                const retainedConcernReview=await db.nativeGoingConcernRevision.findUniqueOrThrow({where:{id:reviewedReceipt.id}});
                const currentConcern={state:'ONE_NATIVE_ASSESSMENT',horizon:'MET',review:{
                  assessmentId:first.goingConcernAssessmentId,reviewId:reviewedReceipt.id,reviewRevision:'2',
                  conclusion:'NO_MATERIAL_UNCERTAINTY',periodCoveredTo:'2027-12-31',minimumHorizon:'2027-12-31',
                  evidenceIdentityHash:retainedConcernReview.evidenceIdentityHash,
                }};
                assert.deepEqual(await governingConcern(),currentConcern);
                assert.deepEqual(await governingConcern({...pbcScope,firmId:randomUUID()}),{state:'NO_NATIVE_ASSESSMENT'});
                const rollbackVersionChange=new Error('Rollback isolated engagement version change');
                await assert.rejects(db.$transaction(async tx=>{
                  await tx.engagement.update({where:{id:engagementId},data:{version:{increment:1}}});
                  assert.deepEqual(await nativeGoingConcernCompletionEvidence(tx,pbcScope),
                    {state:'ONE_NATIVE_ASSESSMENT',horizon:'MET',review:null},
                    'Retained review evidence cannot be reused automatically after an engagement version change.');
                  throw rollbackVersionChange;
                }), error=>error===rollbackVersionChange);
                assert.deepEqual(await governingConcern(),currentConcern);

                const nextNoteGrant=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
                  capability:'REVIEW_RAISE',grantedBy:fixtureUser}});
                try {
                  const open=await server.raiseReviewNote(pbcPreparerId,engagementId,{
                    workpackage:'SYNTHETIC-161-COMPLETION',body:'Open question invalidates the reviewed supporting evidence.'});
                  try {
                    assert.deepEqual(await governingConcern(),{state:'ONE_NATIVE_ASSESSMENT',horizon:'MET',review:null});
                    assert.deepEqual(await ok(await receiptLookup(reviewedReceipt.requestId,reviewedReceipt.requestHash,planAuth)),
                      {found:true,receipt:reviewedReceipt});
                  } finally {
                    await server.resolveReviewNote(planManagerId,engagementId,open.noteId,{
                      resolution:'Authorized independent reviewer resolved the evidence question.'});
                  }
                  assert.deepEqual(await governingConcern(),currentConcern);
                } finally {
                  await db.roleGrant.update({where:{id:nextNoteGrant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                }

                const makerAfterReview = await state();
                const amendment = prepare(makerAfterReview, { ...fields, periodCoveredTo:'2027-12-30',
                  rationale: 'Synthetic amended assessment.', materialUncertaintyIdentified: true, disclosureAdequate: false });
                const amendPreview = (await ok(await rpc('/prepare/preview', pbcAuth, amendment))).value;
                const revised = (await ok(await rpc('/prepare', pbcAuth, { ...amendment, expectedRequestHash: amendPreview.requestHash, reviewed: true }))).value;
                assert.deepEqual([revised.goingConcernAssessmentId, revised.result.revision, revised.result.reviewedByUserId, revised.result.reviewedRevision,
                  revised.result.conclusion], [first.goingConcernAssessmentId, '3', null, null, 'INADEQUATE_DISCLOSURE']);
                assert.deepEqual(await governingConcern(),{state:'ONE_NATIVE_ASSESSMENT',horizon:'SHORT',review:null});

                const blockedReview = await state(planAuth);
                assert.equal(blockedReview.canReview, false);
                assert.match(blockedReview.blockers.join(' '), /adequately disclosed/i);
                const refused = { requestId: randomUUID(), reviewBasis: blockedReview.reviewBasis, expectedRevision: '3', fields: null };
                const cannotProceed = (await ok(await rpc(reviewPath + '/preview', planAuth, refused))).value;
                assert.equal(cannotProceed.canProceed, false);
                await failure(await rpc(reviewPath, planAuth, { ...refused, expectedRequestHash: cannotProceed.requestHash, reviewed: true }),
                  409, 'gate.blocked');
                const rows = await db.nativeGoingConcernRevision.findMany({ where: { ...pbcScope, assessmentId: first.goingConcernAssessmentId },
                  orderBy: { revision: 'asc' } });
                assert.deepEqual(rows.map(row => [row.revision, row.action, row.actorUserId]),
                  [[1n, 'PREPARE', pbcPreparerId], [2n, 'REVIEW', planManagerId], [3n, 'PREPARE', pbcPreparerId]]);
                assert.equal(new Set(rows.map(row => row.resultId)).size, 1);
                assert.equal(new Set(rows.map(row => row.resultReviewId)).size, 1);
                assert.equal(new Set(rows.map(row => row.evidenceIdentityHash)).size, 1);
                const anchored = await db.nativeManualProcedureResult.findUniqueOrThrow({ where: { id: rows[0]!.resultId } });
                const anchoredReview = await db.nativeManualProcedureResultReview.findUniqueOrThrow({ where: { id: rows[0]!.resultReviewId } });
                assert.equal(anchoredReview.resultId, anchored.id);
                assert.notEqual(anchoredReview.actorUserId, anchored.actorUserId);
                assert.deepEqual(anchored.manualEvidence, [{ reference: goingEvidenceReference,
                  observation: (anchored.manualEvidence as Array<{ observation: string }>)[0]!.observation }]);
                const { id: immutable } = rows[0]!;
                await assert.rejects(db.nativeGoingConcernRevision.update({ where: { id: immutable }, data: { evidenceIdentityHash: 'c'.repeat(64) } }));
                await assert.rejects(db.nativeGoingConcernRevision.delete({ where: { id: immutable } }));
                assert.deepEqual(await ok(await receiptLookup(first.requestId, first.requestHash)), { found: true, receipt: first });
                // A genuine new open review note invalidates native result eligibility without holding the engagement.
                // The historical assessment commitment remains recoverable.
                const noteGrant = await db.roleGrant.create({ data: { ...pbcScope, userId: pbcPreparerId,
                  capability: 'REVIEW_RAISE', grantedBy: fixtureUser } });
                try {
                  const open = await server.raiseReviewNote(pbcPreparerId, engagementId, { workpackage: 'SYNTHETIC-161',
                    body: 'Synthetic review note temporarily blocks proof currency.' });
                  try {
                    const report = await db.$queryRaw<{ current: boolean }[]>`
                      SELECT native_manual_result_current(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${anchored.id}::uuid) AS "current"`;
                    assert.equal(report[0]?.current, false);
                    const candidate = await state(pbcAuth, '2027-01-19');
                    assert.equal(candidate.canPrepare, false, 'An open note must prevent reliance on supplemental evidence.');
                    await failure(await rpc('/prepare/preview', pbcAuth, prepare(candidate,
                      { ...fields, assessmentDate: '2027-01-19' })), 409, 'gate.blocked');
                    assert.deepEqual(await ok(await receiptLookup(first.requestId, first.requestHash)), { found: true, receipt: first });
                  } finally {
                    await server.resolveReviewNote(planManagerId, engagementId, open.noteId, {
                      resolution: 'Synthetic currentness fixture independently resolved.' });
                  }
                } finally {
                  await db.roleGrant.update({ where: { id: noteGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
                }
                const competingDate='2027-01-20';
                const competitor=prepare(await state(pbcAuth,competingDate),{...fields,assessmentDate:competingDate});
                const competingPreview=(await ok(await rpc('/prepare/preview',pbcAuth,competitor))).value;
                const competing=(await ok(await rpc('/prepare',pbcAuth,{
                  ...competitor,expectedRequestHash:competingPreview.requestHash,reviewed:true}))).value;
                assert.notEqual(competing.goingConcernAssessmentId,first.goingConcernAssessmentId);
                assert.equal(competing.result.revision,'1');
                assert.deepEqual(await governingConcern(),{state:'AMBIGUOUS_NATIVE_ASSESSMENTS'},
                  'Never prefer the other record merely because its record-local revision is larger.');
              });
              if (process.env['RUN_NATIVE_GOING_CONCERN_BROWSER'] === '1') {
                await withPbcDraftListener(async goingOrigin => {
                  await new Promise<void>((done, reject) => {
                    const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts',
                      'native-going-concern.live.ts'], { stdio: 'inherit', env: { ...process.env,
                      NATIVE_GOING_CONCERN_ORIGIN: goingOrigin, NATIVE_GOING_CONCERN_ENGAGEMENT_ID: engagementId,
                      NATIVE_GOING_CONCERN_REFERENCE: goingEvidenceReference,
                      NATIVE_GOING_CONCERN_ASSESSMENT_DATE: '2027-01-18', NATIVE_GOING_CONCERN_MINIMUM_HORIZON: '2027-12-31',
                      NATIVE_GOING_CONCERN_CURRENCY: 'QAR', NATIVE_GOING_CONCERN_PREPARER_COOKIE: pbcAuth.cookie.split(';')[0],
                      NATIVE_GOING_CONCERN_REVIEWER_COOKIE: planAuth.cookie.split(';')[0] } });
                    child.once('error', reject);
                    child.once('exit', code => code === 0 ? done() : reject(new Error('Native going-concern browser check failed.')));
                  });
                });
              }
            } finally {
              for (const grant of [goingMakerGrant, goingReviewGrant])
                await db.roleGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
            }
            // 162: exact independently reviewed manual evidence, not external balance or audit-clearance proof.
            await withPbcDraftListener(async varianceOrigin=>{
              const varianceRoot='/api/ui/engagements/'+engagementId+'/completion/variance-investigations';
              const varianceCall=(suffix:string,auth=pbcAuth,body?:object,target=engagementId)=>
                fetch(varianceOrigin+varianceRoot.replace(engagementId,target)+suffix,{
                  method:body?'POST':'GET',headers:{...auth,...(body?{'content-type':'application/json'}:{})},
                  ...(body?{body:JSON.stringify(body)}:{}),
                });
              const fields={procedureId:null,accountArea:'SYNTHETIC DIRECT VARIANCE 162',periodReference:'2026',
                expectedAmount:'-200.000000',actualAmount:'-150.000000',investigationThreshold:'50.000000',
                currency:'QAR',explanation:null,evidenceReferences:[proof160Reference]};
              const qs='/state?'+new URLSearchParams({accountArea:fields.accountArea,periodReference:fields.periodReference});
              await failure(await varianceCall(qs),403,'scope.denied');
              const varianceGrants=await Promise.all([
                db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,capability:'NATIVE_VARIANCE_PREPARE',grantedBy:fixtureUser}}),
                db.roleGrant.create({data:{...pbcScope,userId:planManagerId,capability:'NATIVE_VARIANCE_REVIEW',grantedBy:fixtureUser}}),
              ]);
              try {
                await failure(await varianceCall(qs,pbcAuth,undefined,randomUUID()),403,'scope.denied');
                const begin=await ok(await varianceCall(qs));
                assert.deepEqual([begin.nativeReviewedManualEvidenceOnly,begin.declaredAmounts,begin.record,begin.canPrepare,begin.canReview],
                  [true,true,null,true,false]);
                const prep={requestId:randomUUID(),expectedRevision:begin.expectedRevision,reviewBasis:begin.reviewBasis,fields};
                await failure(await varianceCall('/prepare/preview',pbcAuth,{...prep,fields:{...fields,evidenceReferences:['UNVERIFIED-162']}}),
                  409,'gate.blocked');
                const pv=(await ok(await varianceCall('/prepare/preview',pbcAuth,prep))).value;
                assert.equal(pv.canProceed,true);
                const preparedInput={...prep,reviewed:true,expectedRequestHash:pv.requestHash};
                const prepared=(await ok(await varianceCall('/prepare',pbcAuth,preparedInput))).value;
                assert.deepEqual([prepared.result.expectedAmount,prepared.result.actualAmount,prepared.result.differenceAmount,
                  prepared.result.differencePercent,prepared.result.exceedsThreshold,prepared.result.conclusion,prepared.result.revision],
                  ['-200.000000','-150.000000','50.000000','25.0000',false,'EXPLAINED','1']);
                assert.deepEqual((await ok(await varianceCall('/prepare',pbcAuth,preparedInput))).value,prepared);
                const prepRecovery='/receipts/'+prep.requestId+'?requestHash='+pv.requestHash;
                assert.deepEqual(await ok(await varianceCall(prepRecovery)),{found:true,receipt:prepared});
                assert.deepEqual(await ok(await varianceCall(prepRecovery,planAuth)),{found:false,receipt:null});
                const afterPrepare=await ok(await varianceCall(qs,planAuth));
                assert.equal(afterPrepare.canReview,true);
                const reviewPath='/'+prepared.varianceInvestigationId+'/review';
                const review={requestId:randomUUID(),expectedRevision:afterPrepare.expectedRevision,reviewBasis:afterPrepare.reviewBasis,fields:null};
                const reviewPreview=(await ok(await varianceCall(reviewPath+'/preview',planAuth,review))).value;
                assert.equal(reviewPreview.canProceed,true);
                const exactReview={...review,reviewed:true,expectedRequestHash:reviewPreview.requestHash};
                const reviewed=(await ok(await varianceCall(reviewPath,planAuth,exactReview))).value;
                assert.deepEqual([reviewed.varianceInvestigationId,reviewed.result.revision,reviewed.result.reviewedRevision,
                  reviewed.result.reviewedByUserId,reviewed.result.evidenceReferences],
                [prepared.varianceInvestigationId,'2','1',planManagerId,[proof160Reference]]);
                assert.deepEqual(await ok(await varianceCall('/receipts/'+review.requestId+'?requestHash='+reviewPreview.requestHash,planAuth)),
                  {found:true,receipt:reviewed});
                const final=await ok(await varianceCall(qs));
                assert.equal(final.canReview,false);
                const physical=await db.nativeVarianceRevision.findMany({where:{...pbcScope,varianceId:prepared.varianceInvestigationId},orderBy:{revision:'asc'}});
                assert.deepEqual(physical.map(row=>[row.action,row.resultId,row.resultReviewId]),
                  [['PREPARE',result160Reviewed.resultId,result160Reviewed.reviewId],['REVIEW',result160Reviewed.resultId,result160Reviewed.reviewId]]);
                if(process.env['RUN_NATIVE_VARIANCE_BROWSER']==='1') {
                  await new Promise<void>((done,reject)=>{
                    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                      env:{...process.env,NATIVE_VARIANCE_ORIGIN:varianceOrigin,NATIVE_VARIANCE_ENGAGEMENT_ID:engagementId,
                        NATIVE_VARIANCE_PREPARER_COOKIE:pbcAuth.cookie.split(';')[0],
                        NATIVE_VARIANCE_REVIEWER_COOKIE:planAuth.cookie.split(';')[0],NATIVE_VARIANCE_REFERENCE:proof160Reference,
                        NATIVE_VARIANCE_AREA_CODE:'SYNTHETIC BROWSER VARIANCE 162',NATIVE_VARIANCE_SUBJECT_KEY:fields.periodReference},stdio:'inherit',
                    });
                    child.once('error',reject);
                    child.once('exit',code=>code===0?done():reject(new Error('Native variance browser verification failed.')));
                  });
                }
              } finally {
                for(const grant of varianceGrants) await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
              await failure(await varianceCall(qs),403,'scope.denied');
            });
            // 165 after 161/162: genuinely separate supplemental procedure and actual signed workpaper.
            await withPbcDraftListener(async procedureOrigin=>{
              const wire=(path:string,auth=pbcAuth,input?:object)=>fetch(procedureOrigin+'/api/ui'+path,{
                method:input?'POST':'GET',headers:{...auth,...(input?{'content-type':'application/json'}:{})},
                ...(input?{body:JSON.stringify(input)}:{}),
              });
              const author165=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
                capability:'NATIVE_MANUAL_PROCEDURE_AUTHOR',grantedBy:fixtureUser}});
              const publish165=await db.roleGrant.create({data:{...pbcScope,userId:planManagerId,
                capability:'NATIVE_MANUAL_PROCEDURE_PUBLISH',grantedBy:fixtureUser}});
              try {
                const manual='/engagements/'+engagementId+'/native-manual-procedures';
                const applicable165=async(code:string)=>{
                  const author={requestId:randomUUID(),code,title:'Synthetic procedure command '+code,
                    wording:'Record a scoped synthetic observation.',rationale:'Independent local supplemental procedure.'};
                  const pv=await ok(await wire(manual+'/definitions/preview',pbcAuth,author));
                  const created=await ok(await wire(manual+'/definitions',pbcAuth,{...author,reviewed:true,reviewBasis:pv.reviewBasis}));
                  const decision=async(kind:'PUBLISH'|'APPLICABLE',publicationId:string|null)=>{
                    const item={requestId:randomUUID(),definitionId:created.definitionId,kind,publicationId,
                      rationale:'Reviewed exact supplemental command fixture independently.'};
                    const preview=await ok(await wire(manual+'/decisions/preview',planAuth,item));
                    return ok(await wire(manual+'/decisions',planAuth,{...item,reviewed:true,reviewBasis:preview.reviewBasis}));
                  };
                  const published165=await decision('PUBLISH',null);
                  await decision('APPLICABLE',published165.recordId);
                  return created.definitionId as string;
                };
                const procedureId=await applicable165('MANUAL-FIXTURE-CMD-165');
                const commands='/procedures/'+procedureId+'/commands';
                const current=await ok(await wire(commands+'/state'));
                assert.deepEqual([current.nativeSupplementalOnly,current.basis.procedureId,current.basis.canSubmit,current.basis.latestResultId],
                  [true,procedureId,true,null]);
                assert.match(current.stateHash,/^[a-f0-9]{64}$/);
                const pins=(basis:{definitionRevision:number;inputGeneration:number;currentResultRevision:number})=>({
                  expectedDefinitionRevision:basis.definitionRevision,expectedInputGeneration:basis.inputGeneration,
                  expectedResultRevision:basis.currentResultRevision,
                });
                const shared={reviewed:false,expectedRequestHash:null};
                const observation='Two exact synthetic declared observations';
                // Reverse lexical order witnesses the retained submission order, not a coincidentally sorted list.
                const manualSelections = [
                  { kind: 'MANUAL_REFERENCE', manualReference: 'SYNTHETIC-165-Z', observation: 'Counted three register entries.' },
                  { kind: 'MANUAL_REFERENCE', manualReference: 'SYNTHETIC-165-A', observation: 'Noted a QAR 0.01 difference.' },
                ];
                const evidenceReferences = manualSelections.map(item => item.manualReference);
                const submit={...shared,...pins(current.basis),action:'SUBMIT_RESULT',requestId:randomUUID(),resultId:null,
                  workPerformed:'Examined the exact synthetic declared basis.',conclusion:'Reviewed synthetic observation.',
                  structuredResultJson:JSON.stringify({observation}),evidenceReferences,
                  evidenceSelections:manualSelections,decision:null,comment:null};
                const unrelated=await wire('/procedures/'+randomUUID()+'/commands/state');
                assert.ok([403,404].includes(unrelated.status),await unrelated.clone().text());
                await failure(await wire(commands+'/preview',planAuth,submit),403,'scope.denied');
                const pv=(await ok(await wire(commands+'/preview',pbcAuth,submit))).value;
                assert.deepEqual([pv.nativeSupplementalOnly,pv.action,pv.canProceed],[true,'SUBMIT_RESULT',true]);
                assert.match(pv.requestHash,/^[a-f0-9]{64}$/);
                const exact={...submit,reviewed:true,expectedRequestHash:pv.requestHash};
                const submitted165=(await ok(await wire(commands+'/actions',pbcAuth,exact))).value;
                assert.deepEqual([submitted165.procedureId,submitted165.action,submitted165.actorUserId,submitted165.resultStatus,
                  submitted165.resultRevision],[procedureId,'SUBMIT_RESULT',pbcPreparerId,'SUBMITTED',1]);
                assert.ok(submitted165.resultId&&submitted165.workpaperId);
                assert.deepEqual((await ok(await wire(commands+'/actions',pbcAuth,exact))).value,submitted165);
                const submitLookup=commands+'/receipts/'+submit.requestId+'?requestHash='+pv.requestHash;
                assert.deepEqual(await ok(await wire(submitLookup)),{found:true,receipt:submitted165});
                assert.deepEqual(await ok(await wire(submitLookup,planAuth)),{found:false,receipt:null});
                const workpaper=await db.nativeSupplementalWorkpaper.findUniqueOrThrow({where:{id:submitted165.workpaperId}});
                assert.deepEqual([workpaper.resultId,workpaper.definitionId,workpaper.submissionCommandId,workpaper.resultRevision,
                  workpaper.status,workpaper.evidenceDigest,JSON.parse(workpaper.structuredResultJson)],
                [submitted165.resultId,procedureId,submitted165.id,1n,'SUBMITTED_SNAPSHOT',submitted165.evidenceDigest,{observation}]);
                const directReview=await resultCall('/review/preview',planAuth,{requestId:randomUUID(),resultId:submitted165.resultId,
                  rationale:'Try crossing command origins, which must be rejected.'});
                assert.ok([400,403,409].includes(directReview.status),await directReview.clone().text());
                const originalLaneOnDirect=await wire('/procedures/'+definition.definitionId+'/commands/state',planAuth);
                if(originalLaneOnDirect.status===200) {
                  assert.equal((await originalLaneOnDirect.json()).basis.canReview,false);
                } else assert.ok([403,409].includes(originalLaneOnDirect.status),await originalLaneOnDirect.clone().text());
                // 166: exact signed workpaper in independent review queue, only while current and submitted.
                const inboxPath='/work/reviews';
                const reviewDetail='/procedures/'+procedureId+'/review';
                await failure(await wire(inboxPath,planAuth),403,'scope.denied');
                await failure(await wire(reviewDetail,pbcAuth),403,'scope.denied');
                const detailed=await ok(await wire(reviewDetail,planAuth));
                assert.deepEqual([detailed.nativeSupplementalOnly,detailed.procedureId,detailed.currentResult.id,
                  detailed.currentResult.workpaperId,detailed.currentResult.nativeEvidenceDigest,detailed.storedEvidenceAvailable],
                [true,procedureId,submitted165.resultId,submitted165.workpaperId,submitted165.evidenceDigest,false]);
                assert.deepEqual(JSON.parse(detailed.currentResult.evidenceReferencesJson),evidenceReferences);
                assert.equal(detailed.physicalAssociationsOnly,true);
                assert.deepEqual(detailed.evidence,[]);
                assert.deepEqual(detailed.notes,[]);
                const submittedEvidenceJson: string = detailed.currentResult.submittedEvidenceJson;
                assert.equal(detailed.currentResult.evidenceDigest, sha256(Buffer.from(submittedEvidenceJson, 'utf8')));
                const retainedManualEvidence = JSON.parse(submittedEvidenceJson);
                assert.deepEqual(retainedManualEvidence,{version:1,selections:manualSelections.map(selection => ({
                  ...selection, recordedByUserId: pbcPreparerId, recordedAt: retainedManualEvidence.selections[0]?.recordedAt,
                })),legacyReferences:[]});
                let reviewed165: {id:string;resultId:string;reviewId:string;workpaperId:string;procedureId:string;
                  resultStatus:string;decision:string};
                const inboxPower=await db.roleGrant.create({data:{firmId,userId:planManagerId,
                  capability:'NATIVE_PROCEDURE_INBOX',grantedBy:fixtureUser}});
                try {
                  await failure(await wire(inboxPath,pbcAuth),403,'scope.denied');
                  await failure(await wire(inboxPath+'?pageSize=101',planAuth),400,'workflow.review-inbox-invalid');
                  await failure(await wire(inboxPath+'?afterResultId='+submitted165.resultId,planAuth),400,'workflow.review-inbox-invalid');
                  const queue=await ok(await wire(inboxPath,planAuth));
                  assert.equal(queue.nativeSupplementalOnly,true);
                  const queued=queue.reviews.find((row:{resultId:string})=>row.resultId===submitted165.resultId);
                  assert.deepEqual([queued.resultId,queued.procedureId,queued.engagementId,queued.sourceProcedureId,queued.revision],
                    [submitted165.resultId,procedureId,engagementId,'MANUAL-FIXTURE-CMD-165',1]);
                  assert.match(queued.submittedAt,/^\d{4}-\d{2}-\d{2}T.*\.\d{6}Z$/);
                  assert.equal(retainedManualEvidence.selections[0]?.recordedAt,queued.submittedAt);
                  assert.equal(Date.parse(queued.submittedAt), workpaper.submittedAt.getTime());
                  assert.ok(!queued.preparedByDisplayName.includes('@'));
                  assert.ok(!queue.reviews.some((row:{resultId:string})=>row.resultId===result160Reviewed.resultId));
                  const after='?'+new URLSearchParams({afterSubmittedAt:queued.submittedAt,afterResultId:queued.resultId,pageSize:'1'});
                  assert.ok(!(await ok(await wire(inboxPath+after,planAuth))).reviews.some((row:{resultId:string})=>row.resultId===queued.resultId));
                  if(process.env['RUN_NATIVE_PROCEDURE_INBOX_BROWSER']==='1') {
                    await new Promise<void>((done,reject)=>{
                      const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                        env:{...process.env,NATIVE_PROCEDURE_INBOX_ORIGIN:procedureOrigin,NATIVE_PROCEDURE_INBOX_ENGAGEMENT_ID:engagementId,
                          NATIVE_PROCEDURE_INBOX_PROCEDURE_ID:procedureId,NATIVE_PROCEDURE_INBOX_RESULT_ID:submitted165.resultId,
                          NATIVE_PROCEDURE_INBOX_WORKPAPER_ID:submitted165.workpaperId,
                          NATIVE_PROCEDURE_INBOX_NATIVE_DIGEST:submitted165.evidenceDigest,
                          NATIVE_PROCEDURE_INBOX_MANUAL_SELECTIONS:JSON.stringify(manualSelections.map(selection => ({
                            ...selection, recordedByUserId: pbcPreparerId, recordedAt: queued.submittedAt,
                          }))),
                          NATIVE_PROCEDURE_INBOX_REVIEWER_COOKIE:planAuth.cookie.split(';')[0]},stdio:'inherit',
                      });
                      child.once('error',reject);
                      child.once('exit',code=>code===0?done():reject(new Error('Native procedure inbox browser verification failed.')));
                    });
                  }
                const reviewerState=await ok(await wire(commands+'/state',planAuth));
                assert.deepEqual([reviewerState.basis.latestResultId,reviewerState.basis.canReview],[submitted165.resultId,true]);
                const review={...shared,...pins(reviewerState.basis),action:'REVIEW_RESULT',requestId:randomUUID(),resultId:submitted165.resultId,
                  workPerformed:null,conclusion:null,structuredResultJson:null,evidenceReferences:null,evidenceSelections:null,
                  decision:'REVIEWED',comment:'Independently reviewed the signed supplemental workpaper.'};
                await failure(await wire(commands+'/preview',pbcAuth,review),403,'scope.denied');
                const rp=(await ok(await wire(commands+'/preview',planAuth,review))).value;
                reviewed165=(await ok(await wire(commands+'/actions',planAuth,{...review,reviewed:true,expectedRequestHash:rp.requestHash}))).value;
                assert.deepEqual([reviewed165.procedureId,reviewed165.resultId,reviewed165.workpaperId,reviewed165.resultStatus,reviewed165.decision],
                  [procedureId,submitted165.resultId,submitted165.workpaperId,'REVIEWED','REVIEWED']);
                assert.ok(reviewed165.reviewId);
                assert.deepEqual(await ok(await wire(commands+'/receipts/'+review.requestId+'?requestHash='+rp.requestHash,planAuth)),
                  {found:true,receipt:reviewed165});
                assert.equal(await db.nativeSupplementalProcedureCommand.count({where:{id:{in:[submitted165.id,reviewed165.id]}}}),2);
                  const postDecisionQueue=await ok(await wire(inboxPath,planAuth));
                  assert.ok(!postDecisionQueue.reviews.some((row:{resultId:string})=>row.resultId===submitted165.resultId));
                } finally {
                  await db.roleGrant.update({where:{id:inboxPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                }
                await failure(await wire(inboxPath,planAuth),403,'scope.denied');
                // New reviewed inception on an actual separately reviewed signed native workpaper.
                const reviewPointCapability = 'NATIVE_SUPPLEMENTAL_REVIEW_POINT';
                const workpaperId179 = reviewed165.workpaperId;
                assert.ok(workpaperId179);
                const paper179 = await db.nativeSupplementalWorkpaper.findUniqueOrThrow({ where: { id: workpaperId179 } });
                const origin179 = '/audit/native-supplemental-workpapers/' + workpaperId179 + '/review-points';
                await failure(await wire(origin179, planAuth), 403, 'scope.denied');
                const power179 = await db.roleGrant.create({ data: { ...pbcScope, userId: planManagerId,
                  capability: reviewPointCapability, grantedBy: fixtureUser } });
                try {
                  const originState = await ok(await wire(origin179,planAuth));
                  assert.deepEqual([originState.nativeSupplementalReviewPointsOnly,originState.workpaperId,originState.targetRevision,
                    originState.canRaise,originState.items],[true,workpaperId179,'1',true,[]]);
                  await failure(await wire(origin179.replace(workpaperId179,randomUUID()),planAuth),403,'scope.denied');
                  await failure(await wire(origin179,pbcAuth),403,'scope.denied');
                  const raiseDraft = {
                    requestId:randomUUID(),expectedTargetRevision:'1',
                    fields:{significant:true,comment:'Synthetic administrative review point on this reviewed signed workpaper.'},
                    reviewed:false,
                  };
                  await failure(await wire(origin179+'/preview',planAuth,{...raiseDraft,expectedTargetRevision:'2'}),409,'generation.stale');
                  const raisePreview = (await ok(await wire(origin179+'/preview',planAuth,raiseDraft))).value;
                  assert.deepEqual([raisePreview.workpaperId,raisePreview.targetRevision,raisePreview.fields,raisePreview.canProceed],
                    [workpaperId179,'1',raiseDraft.fields,true]);
                  const raiseExact={...raiseDraft,reviewed:true,reviewBasis:raisePreview.reviewBasis,expectedRequestHash:raisePreview.requestHash};
                  await failure(await wire(origin179,planAuth,raiseDraft),400,'request.invalid');
                  const raised = (await ok(await wire(origin179,planAuth,raiseExact))).value;
                  assert.deepEqual((await ok(await wire(origin179,planAuth,raiseExact))).value,raised);
                  assert.deepEqual(await ok(await wire(origin179+'/receipts/'+raiseDraft.requestId+'?requestHash='+raisePreview.requestHash,planAuth)),
                    {found:true,receipt:raised});
                  await failure(await wire(origin179,planAuth,{...raiseExact,fields:{...raiseExact.fields,comment:'Changed exact review point'}}),409,'idempotency.conflict');
                  const point = raised.reviewPoint;
                  assert.deepEqual([point.targetKind,point.targetId,point.targetRevision,point.dispositionRevision,
                    point.raisedByUserId,point.cleared,point.status,point.comment],
                    ['workpaper',workpaperId179,'1','1',planManagerId,false,'BLOCKING',raiseDraft.fields.comment]);
                  assert.equal((await ok(await wire(origin179,planAuth))).items[0].reviewPointId,point.reviewPointId);

                  const root179='/reviews/'+point.reviewPointId;
                  const commands179=root179+'/commands';
                  await failure(await wire(root179,pbcAuth),403,'scope.denied');
                  await failure(await wire('/reviews/'+randomUUID(),planAuth),403,'scope.denied');
                  const detail179=await ok(await wire(root179,planAuth));
                  assert.deepEqual([detail179.nativeSupplementalReviewPointsOnly,detail179.id,detail179.targetId,
                    detail179.dispositionRevision,detail179.status,detail179.canChangeDisposition],
                    [true,point.reviewPointId,workpaperId179,'1','BLOCKING',true]);
                  const prepare179=async(action:'CLEAR'|'REOPEN')=>{
                    const state=await ok(await wire(commands179+'/state',planAuth));
                    assert.equal(state.nativeSupplementalReviewPointsOnly,true);
                    assert.equal(state.canChangeDisposition,true);
                    const request={requestId:randomUUID(),reviewBasis:state.reviewBasis,
                      expectedDispositionRevision:state.reviewPoint.dispositionRevision,fields:{action},reviewed:false};
                    const preview=(await ok(await wire(commands179+'/preview',planAuth,request))).value;
                    assert.equal(preview.before.targetId,workpaperId179);
                    assert.equal(preview.before.dispositionRevision,request.expectedDispositionRevision);
                    assert.equal(preview.canProceed,true);
                    return {request,preview,exact:{...request,reviewed:true,expectedRequestHash:preview.requestHash}};
                  };
                  const clear179=await prepare179('CLEAR');
                  const stale179=await prepare179('CLEAR');
                  await failure(await wire(commands179+'/actions',planAuth,clear179.request),400,'request.invalid');
                  await failure(await wire(commands179+'/actions',planAuth,{...clear179.exact,expectedRequestHash:'a'.repeat(64)}),409,'generation.stale');
                  const cleared179=(await ok(await wire(commands179+'/actions',planAuth,clear179.exact))).value;
                  assert.deepEqual([cleared179.dispositionEvent.before.status,cleared179.dispositionEvent.after.status,
                    cleared179.dispositionEvent.after.dispositionRevision],['BLOCKING','CLEARED','2']);
                  assert.deepEqual((await ok(await wire(commands179+'/actions',planAuth,clear179.exact))).value,cleared179);
                  await failure(await wire(commands179+'/actions',planAuth,stale179.exact),409,'generation.stale');
                  const clearReceipt179=commands179+'/receipts/'+clear179.request.requestId+'?requestHash='+clear179.preview.requestHash;
                  assert.deepEqual(await ok(await wire(clearReceipt179,planAuth)),{found:true,receipt:cleared179});
                  await failure(await wire(clearReceipt179,pbcAuth),403,'scope.denied');

                  const reopen179=await prepare179('REOPEN');
                  const direct179={requestId:reopen179.exact.requestId,reviewBasis:reopen179.exact.reviewBasis,
                    expectedRequestHash:reopen179.exact.expectedRequestHash,expectedDispositionRevision:'2',reviewed:true,cleared:false};
                  await failure(await wire(root179+'/disposition',planAuth,{cleared:false,expectedDispositionRevision:'2'}),400,'request.invalid');
                  assert.deepEqual(await ok(await wire(root179+'/disposition',planAuth,direct179)),{value:true});
                  const reopenReceipt179=commands179+'/receipts/'+reopen179.request.requestId+'?requestHash='+reopen179.preview.requestHash;
                  const recovered179=await ok(await wire(reopenReceipt179,planAuth));
                  assert.deepEqual([recovered179.found,recovered179.receipt.dispositionEvent.before.status,
                    recovered179.receipt.dispositionEvent.after.status,recovered179.receipt.dispositionEvent.after.dispositionRevision],
                    [true,'CLEARED','BLOCKING','3']);
                  assert.deepEqual((await ok(await wire(commands179+'/actions',planAuth,reopen179.exact))).value,recovered179.receipt);
                  assert.equal((await ok(await wire(root179,planAuth))).dispositionRevision,'3');
                  assert.deepEqual(await db.nativeSupplementalWorkpaper.findUniqueOrThrow({where:{id:workpaperId179}}),paper179);
                  const reviewState179=await ok(await wire(commands+'/state',planAuth));
                  assert.deepEqual([reviewState179.basis.latestResultId,reviewState179.basis.latestReviewId,reviewState179.basis.latestReviewDecision],
                    [reviewed165.resultId,reviewed165.reviewId,'REVIEWED']);
                  if(process.env['RUN_NATIVE_SUPPLEMENTAL_REVIEW_POINT_BROWSER']==='1') {
                    await new Promise<void>((done,reject)=>{
                      const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                        env:{...process.env,NATIVE_SUPPLEMENTAL_REVIEW_POINT_ORIGIN:procedureOrigin,
                          NATIVE_SUPPLEMENTAL_REVIEW_POINT_ENGAGEMENT_ID:engagementId,NATIVE_SUPPLEMENTAL_REVIEW_POINT_PROCEDURE_ID:procedureId,
                          NATIVE_SUPPLEMENTAL_REVIEW_POINT_WORKPAPER_ID:workpaperId179,
                          NATIVE_SUPPLEMENTAL_REVIEW_POINT_REVIEWER_COOKIE:planAuth.cookie.split(';')[0]},stdio:'inherit',
                      });
                      child.once('error',reject);
                      child.once('exit',code=>code===0?done():reject(new Error('Native supplemental review point browser verification failed.')));
                    });
                  }
                } finally {
                  await db.roleGrant.update({where:{id:power179.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                }
                await failure(await wire(origin179,planAuth),403,'scope.denied');

                await withPbcDraftListener(async samplingOrigin => {
                  const samplingProcedureId=await applicable165('MANUAL-TB-SAMPLE-204');
                  const sourceDataset=await db.periodDataset.findUniqueOrThrow({where:{id:basis160.dataset}});
                  const sourceAcceptance=await db.periodSourceDecision.findUniqueOrThrow({where:{datasetId:sourceDataset.id}});
                  const originalSourceRows=await db.periodDatasetRow.findMany({where:{datasetId:sourceDataset.id},orderBy:{sourceLine:'asc'}});
                  assert.deepEqual([sourceDataset.firmId,sourceDataset.clientId,sourceDataset.engagementId,sourceDataset.periodId,
                    sourceDataset.importState,sourceDataset.currency,sourceDataset.rowCount,sourceAcceptance.acceptedByUserId,
                    sourceAcceptance.entity],[firmId,clientId,engagementId,basis160.period,'SEALED','QAR',2,pbcReviewerId,'HQ']);
                  assert.notEqual(sourceDataset.importedByUserId,sourceAcceptance.acceptedByUserId);
                  assert.deepEqual(originalSourceRows.map(r=>[r.accountCode,r.accountName,r.amount.toFixed(6),r.currency]),
                    [['001','Cash','100000.000000','QAR'],['002','Capital','-100000.000000','QAR']]);
                  const authorizedMateriality=await db.materialityAssessment.findUniqueOrThrow({where:{id:basis160.assessed.result.resultId}});
                  const sampleScope='/engagements/'+engagementId+'/fieldwork/sampling';
                  type SamplingAuth=Record<string,string>;
                  const sampleHttp=(path:string,auth:SamplingAuth|null=pbcAuth,body?:object,csrf=true)=>fetch(samplingOrigin+'/api/ui'+path,{
                    method:body===undefined?'GET':'POST',
                    headers:{...(body===undefined?{}:{'content-type':'application/json'}),
                      ...(auth?{cookie:auth.cookie!}:{}),
                      ...(auth&&csrf&&body!==undefined?{'x-xsrf-token':auth['x-xsrf-token']!}:{})},
                    ...(body===undefined?{}:{body:JSON.stringify(body)}),
                  });
                  const nativeSchedules='/engagements/'+engagementId+'/native-tb-account-schedules';
                  const ownership=[
                    [pbcPreparerId,'NATIVE_TB_SCHEDULE_PREPARE'],[planManagerId,'NATIVE_TB_SCHEDULE_REVIEW'],
                  ];
                  await failure(await sampleHttp(nativeSchedules),403,'scope.denied');
                  const scheduleCaps=await Promise.all(ownership.map(([userId,capability])=>db.roleGrant.create({
                    data:{...pbcScope,userId:userId!,capability:capability!,grantedBy:fixtureUser},
                  })));
                  try {
                    const previewSchedule=(actor:SamplingAuth,body:object)=>sampleHttp(nativeSchedules+'/preview',actor,body);
                    const assented=(body:object,p:{reviewBasis:string;requestHash:string})=>({
                      ...body,reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true,
                    });
                    const nativeLookup=(requestId:string,requestHash:string,actor:SamplingAuth)=>sampleHttp(
                      nativeSchedules+'/receipts/'+requestId+'?requestHash='+requestHash,actor).then(ok);
                    const draft={requestId:randomUUID(),action:'PREPARE',expectedRevision:'0',
                      fields:{rationale:'Synthetic independently accepted trial-balance account balances only; not transaction sampling.'}};
                    await failure(await previewSchedule(planAuth,draft),403,'scope.denied');
                    await failure(await sampleHttp(nativeSchedules.replace(engagementId,randomUUID())),403,'scope.denied');
                    assert.equal((await sampleHttp(nativeSchedules,null)).status,401);
                    const preview=(await ok(await previewSchedule(pbcAuth,draft))).value;
                    assert.match(preview.requestHash,/^[a-f0-9]{64}$/);
                    const assent=assented(draft,preview);
                    assert.equal((await sampleHttp(nativeSchedules+'/actions',pbcAuth,assent,false)).status,403);
                    assert.ok([400,409].includes((await sampleHttp(nativeSchedules+'/actions',pbcAuth,{...assent,expectedRequestHash:'f'.repeat(64)})).status));
                    const schedule=(await ok(await sampleHttp(nativeSchedules+'/actions',pbcAuth,assent))).value;
                    assert.equal(schedule.status,'RECONCILED');
                    const scheduleId=schedule.scheduleId;
                    assert.ok(scheduleId);
                    assert.deepEqual((await ok(await sampleHttp(nativeSchedules+'/actions',pbcAuth,assent))).value,schedule);
                    assert.equal((await nativeLookup(draft.requestId,preview.requestHash,pbcAuth)).found,true);
                    assert.deepEqual(await nativeLookup(draft.requestId,preview.requestHash,planAuth),{found:false,receipt:null});

                    const sampleDraft={requestId:randomUUID(),procedureId:samplingProcedureId,scheduleId,method:'KEY_ITEM',keyItemThreshold:'100000.000000',tolerableMisstatement:'1.000000',
                      rationale:'Test exact high-exposure account balances, not transaction-level evidence or population completeness.'};
                    assert.ok([400,409].includes((await sampleHttp(sampleScope+'/preview',pbcAuth,sampleDraft)).status));
                    const approval={requestId:randomUUID(),action:'APPROVE',expectedRevision:'1',
                      fields:{scheduleId,conclusion:'Independently reviewed the complete accepted two-row account-balance reconciliation.'}};
                    await failure(await previewSchedule(pbcAuth,approval),403,'scope.denied');
                    const approvalProof=(await ok(await previewSchedule(planAuth,approval))).value;
                    const approved=(await ok(await sampleHttp(nativeSchedules+'/actions',planAuth,assented(approval,approvalProof)))).value;
                    assert.deepEqual([approved.scheduleId,approved.status],[scheduleId,'APPROVED']);
                    assert.equal((await nativeLookup(approval.requestId,approvalProof.requestHash,planAuth)).found,true);
                    const scheduleRows=await db.nativeTbScheduleEvent.findMany({where:{...pbcScope,scheduleId},orderBy:{expectedRevision:'asc'}});
                    assert.deepEqual(scheduleRows.map(r=>[r.action,r.expectedRevision,r.actorUserId,(r.receiptJson as {status:string}).status]),[['PREPARE',0n,pbcPreparerId,'RECONCILED'],['APPROVE',1n,planManagerId,'APPROVED']]);

                    for(const threshold of ['100000.000001','0.000000','100000.0000001']){
                      const response=await sampleHttp(sampleScope+'/preview',pbcAuth,{...sampleDraft,requestId:randomUUID(),keyItemThreshold:threshold});
                      assert.ok([400,409].includes(response.status),await response.clone().text());
                    }
                    assert.equal((await sampleHttp(sampleScope+'/preview',pbcAuth,{...sampleDraft,method:'RANDOM',seed:1,sampleSize:1})).status,400);
                    // R23-D04: a sample states its tolerable misstatement, above zero and never above performance materiality.
                    const performance=(await db.materialityAssessment.findFirstOrThrow({where:{...pbcScope,status:'APPROVED'},
                      orderBy:{approvedAt:'desc'}})).tolerableError;
                    assert.equal((await sampleHttp(sampleScope+'/preview',pbcAuth,{...sampleDraft,tolerableMisstatement:undefined})).status,400);
                    for(const tolerableMisstatement of ['0.000000',performance.plus('0.000001').toFixed(6)]){
                      const response=await sampleHttp(sampleScope+'/preview',pbcAuth,{...sampleDraft,requestId:randomUUID(),tolerableMisstatement});
                      assert.ok([400,409].includes(response.status),await response.clone().text());
                    }
                    await ok(await sampleHttp(sampleScope+'/preview',pbcAuth,{...sampleDraft,requestId:randomUUID(),tolerableMisstatement:performance.toFixed(6)}));
                    await failure(await sampleHttp(sampleScope+'/preview',pbcAuth,{...sampleDraft,procedureId:randomUUID()}),403,'scope.denied');
                    await failure(await sampleHttp(sampleScope+'/preview',planAuth,sampleDraft),403,'scope.denied');
                    const rendered=(await ok(await sampleHttp(sampleScope+'/preview',pbcAuth,sampleDraft))).value;
                    assert.equal(rendered.nativeTbAccountSamplingOnly,true);
                    assert.match(rendered.previewDigest,/^[a-f0-9]{64}$/);
                    assert.match(rendered.sourceDigest,/^[a-f0-9]{64}$/);
                    const outcome=rendered.outcome;
                    assert.deepEqual([outcome.method,outcome.populationCount,outcome.selectedCount,outcome.populationSignedTotal,
                      outcome.populationAbsoluteTotal,outcome.selectedAbsoluteTotal,outcome.coveragePercent,outcome.keyItemThreshold],
                      ['KEY_ITEM',2,2,'0.000000','200000.000000','200000.000000','100.000000','100000.000000']);
                    assert.deepEqual(outcome.items.map((i:{signedAmount:string;cumulativeAbsoluteAmount:string})=>[
                      i.signedAmount,i.cumulativeAbsoluteAmount]),[['100000.000000','100000.000000'],['-100000.000000','200000.000000']]);
                    const below=(await ok(await sampleHttp(sampleScope+'/preview',pbcAuth,{...sampleDraft,
                      requestId:randomUUID(),keyItemThreshold:'99999.999999'}))).value;
                    assert.equal(below.outcome.selectedCount,2);
                    assert.notEqual(below.previewDigest,rendered.previewDigest);
                    assert.notEqual((await sampleHttp(sampleScope,pbcAuth,sampleDraft)).status,200);
                    assert.equal((await sampleHttp(sampleScope,pbcAuth,{...sampleDraft,expectedPreviewDigest:'f'.repeat(64),reviewed:true})).status,409);
                    const exact={...sampleDraft,expectedPreviewDigest:rendered.previewDigest,reviewed:true};
                    const selected=(await ok(await sampleHttp(sampleScope,pbcAuth,exact))).value;
                    assert.deepEqual([selected.nativeTbAccountSamplingOnly,selected.selectedCount,selected.populationCount,
                      selected.coveragePercent,selected.previewDigest],[true,2,2,'100.000000',rendered.previewDigest]);
                    assert.ok(selected.selectionId);
                    assert.deepEqual((await ok(await sampleHttp(sampleScope,pbcAuth,exact))).value,selected);
                    assert.equal((await nativeLookup(sampleDraft.requestId,rendered.previewDigest,pbcAuth)).found,true);
                    assert.deepEqual(await nativeLookup(sampleDraft.requestId,rendered.previewDigest,planAuth),{found:false,receipt:null});
                    const sampleSetPath='/selections/'+selected.selectionId+'/sample-set';
                    assert.equal((await ok(await sampleHttp(sampleSetPath,planAuth))).tolerableMisstatement,'1.000000');
                    await failure(await sampleHttp(sampleSetPath.replace(selected.selectionId,randomUUID()),planAuth),403,'scope.denied');
                    const pageOne=await ok(await sampleHttp(sampleSetPath+'?page=1&pageSize=1',planAuth));
                    const pageTwo=await ok(await sampleHttp(sampleSetPath+'?page=2&pageSize=1',planAuth));
                    const sampleSet=await ok(await sampleHttp(sampleSetPath+'?page=1&pageSize=100',planAuth));
                    assert.deepEqual([sampleSet.selectionId,sampleSet.procedureId,sampleSet.status,sampleSet.selectedCount,sampleSet.selectedSignedTotal],
                      [selected.selectionId,samplingProcedureId,'SUBMITTED',2,'0.000000']);
                    assert.deepEqual(sampleSet.items.map((r:{signedAmount:string})=>r.signedAmount),['100000.000000','-100000.000000']);
                    assert.deepEqual([...pageOne.items,...pageTwo.items],sampleSet.items);
                    assert.ok(sampleSet.items.every((r:{selectionItemId:string;currency:string})=>typeof r.selectionItemId==='string'&&r.currency==='QAR'));
                    const retainedSample=await db.nativeTbScheduleEvent.findUniqueOrThrow({where:{id:selected.selectionId}});
                    assert.deepEqual([retainedSample.firmId,retainedSample.clientId,retainedSample.engagementId,
                      retainedSample.action,retainedSample.scheduleId,retainedSample.procedureId,retainedSample.sourceDigest],
                      [firmId,clientId,engagementId,'SAMPLE',scheduleId,samplingProcedureId,rendered.sourceDigest]);
                    const retainedItems=await db.nativeTbSampleItem.findMany({where:{selectionId:selected.selectionId},orderBy:{ordinal:'asc'}});
                    assert.equal(retainedItems.length,2);
                    assert.deepEqual(retainedItems.map(r=>[r.id,r.sourceRowId,r.signedAmount.toFixed(6),
                      r.cumulativeAbsoluteAmount.toFixed(6),r.currency]),
                      [[sampleSet.items[0].selectionItemId,originalSourceRows[0]!.id,'100000.000000','100000.000000','QAR'],
                        [sampleSet.items[1].selectionItemId,originalSourceRows[1]!.id,'-100000.000000','200000.000000','QAR']]);
                    assert.deepEqual(outcome.items.map((i:{sourceRowId:string})=>i.sourceRowId),originalSourceRows.map(r=>r.id));
                    {
                      const reviewPath=(selectionId:string)=>'/selections/'+selectionId+'/review';
                      const reviewRoot=(selectionId:string)=>'/selections/'+selectionId+'/native-review';
                      const reviewReceipt204=(selectionId:string,requestId:string,requestHash:string,actor:SamplingAuth=planAuth)=>
                        sampleHttp(reviewRoot(selectionId)+'/receipts/'+requestId+'?requestHash='+requestHash,actor);
                      assert.deepEqual([sampleSet.engagementId,sampleSet.sourceDigest,sampleSet.canReview,sampleSet.selectionReview],
                        [engagementId,rendered.sourceDigest,true,null]);
                      const originalDraft={requestId:randomUUID(),decision:'REVIEWED',comment:'Independent review of the exact selected account balances; no item tests.',
                        expectedRevision:'1'};
                      await failure(await sampleHttp(reviewRoot(selected.selectionId)+'/preview',pbcAuth,originalDraft),403,'scope.denied');
                      await failure(await sampleHttp(reviewRoot(randomUUID())+'/preview',planAuth,originalDraft),403,'scope.denied');
                      assert.equal((await sampleHttp(reviewRoot(selected.selectionId)+'/preview',null,originalDraft)).status,401);
                      assert.equal((await sampleHttp(reviewRoot(selected.selectionId)+'/preview',planAuth,{...originalDraft,expectedRevision:'2'})).status,409);
                      assert.equal((await sampleHttp(reviewPath(selected.selectionId),planAuth,{decision:'REVIEWED',comment:originalDraft.comment})).status,400);
                      const preview207=(await ok(await sampleHttp(reviewRoot(selected.selectionId)+'/preview',planAuth,originalDraft))).value;
                      assert.deepEqual([preview207.nativeTbAccountSamplingOnly,preview207.selectionId,preview207.requestId,
                        preview207.expectedRevision,preview207.decision,preview207.canProceed,preview207.selectedCount,
                        preview207.selectedSignedTotal,preview207.sourceDigest],
                        [true,selected.selectionId,originalDraft.requestId,'1','REVIEWED',true,2,'0.000000',rendered.sourceDigest]);
                      assert.match(preview207.requestHash,/^[a-f0-9]{64}$/);
                      assert.match(preview207.reviewBasis,/^[a-f0-9]{64}$/);
                      const execution={...originalDraft,reviewed:true,reviewBasis:preview207.reviewBasis,expectedRequestHash:preview207.requestHash};
                      assert.equal((await sampleHttp(reviewPath(selected.selectionId),planAuth,execution,false)).status,403);
                      assert.equal((await sampleHttp(reviewPath(selected.selectionId),planAuth,{...execution,expectedRequestHash:'f'.repeat(64)})).status,409);
                      const reviewed207=(await ok(await sampleHttp(reviewPath(selected.selectionId),planAuth,execution))).value;
                      assert.deepEqual([reviewed207.selectionId,reviewed207.selectedCount,reviewed207.selectedSignedTotal,reviewed207.status],
                        [selected.selectionId,2,'0.000000','REVIEWED']);
                      assert.deepEqual((await ok(await sampleHttp(reviewPath(selected.selectionId),planAuth,execution))).value,reviewed207);
                      assert.equal((await sampleHttp(reviewPath(selected.selectionId),planAuth,{...execution,comment:'Changed independent review content.'})).status,409);
                      const recovered=await ok(await reviewReceipt204(selected.selectionId,originalDraft.requestId,preview207.requestHash));
                      assert.deepEqual([recovered.found,recovered.receipt?.selectionId,recovered.receipt?.engagementId,recovered.receipt?.requestId,
                        recovered.receipt?.requestHash,recovered.receipt?.decision,recovered.receipt?.revision,recovered.receipt?.comment,recovered.receipt?.reviewerUserId],
                        [true,selected.selectionId,engagementId,originalDraft.requestId,preview207.requestHash,'REVIEWED','2',originalDraft.comment,planManagerId]);
                      await failure(await reviewReceipt204(selected.selectionId,originalDraft.requestId,preview207.requestHash,pbcAuth),403,'scope.denied');
                      assert.deepEqual(await ok(await reviewReceipt204(selected.selectionId,randomUUID(),preview207.requestHash)),{found:false,receipt:null});
                      assert.equal((await reviewReceipt204(selected.selectionId,originalDraft.requestId,'e'.repeat(64))).status,409);
                      const afterReview=await ok(await sampleHttp(sampleSetPath+'?page=1&pageSize=100',planAuth));
                      assert.deepEqual([afterReview.status,afterReview.canReview,afterReview.selectionReview?.decision],
                        ['REVIEWED',false,'REVIEWED']);
                      assert.deepEqual(afterReview.items,sampleSet.items,'Professional item tests and selected source rows were not changed by selection review.');
                      assert.deepEqual(await db.nativeTbScheduleEvent.findUniqueOrThrow({where:{id:selected.selectionId}}),retainedSample);
                      assert.deepEqual(await db.nativeTbSampleItem.findMany({where:{selectionId:selected.selectionId},orderBy:{ordinal:'asc'}}),retainedItems);
                      assert.equal(await db.nativeTbSelectionReview.count({where:{selectionId:selected.selectionId}}),1);
                      const physicalReview=await db.nativeTbSelectionReview.findFirstOrThrow({where:{selectionId:selected.selectionId}});
                      assert.deepEqual([physicalReview.id,physicalReview.selectionId,physicalReview.actorUserId,physicalReview.decision],
                        [recovered.receipt.id,selected.selectionId,planManagerId,'REVIEWED']);
                      assert.deepEqual([physicalReview.revision,physicalReview.expectedRevision,(physicalReview.proofJson as {sourceDigest:string}).sourceDigest],
                        [2n,1n,rendered.sourceDigest]);
                      {
                        const testedItem=retainedItems[0]!, browserItem=retainedItems[1]!;
                        const recordPath='/selection-items/'+testedItem.id+'/tests';
                        const recordRoot='/selection-items/'+testedItem.id+'/native-test';
                        await failure(await sampleHttp(recordRoot+'/preview',pbcAuth,{
                          requestId:randomUUID(),expectedRevision:'0',workPerformed:'Synthetic unapproved attempt.',evidenceReferences:[],
                          result:'LIMITATION',exceptionAmount:null,contradictoryEvidence:null,followUp:'Synthetic follow-up.',
                        }),403,'scope.denied');
                        const itemPowers=await Promise.all([[pbcPreparerId,'NATIVE_TB_ITEM_LIMITATION_PREPARE'],
                          [planManagerId,'NATIVE_TB_ITEM_LIMITATION_REVIEW']].map(([userId,capability])=>db.roleGrant.create({
                            data:{...pbcScope,userId:userId!,capability:capability!,grantedBy:fixtureUser},
                          })));
                        try {
                          const draft={requestId:randomUUID(),expectedRevision:'0',
                            workPerformed:'Traced the selected exact signed account balance to retained source account 001 and its current trial-balance schedule.',
                            evidenceReferences:[],result:'LIMITATION',exceptionAmount:null,contradictoryEvidence:null,
                            followUp:'Obtain transaction-level supporting records before drawing any conclusion about underlying transactions.'};
                          await failure(await sampleHttp(recordRoot+'/preview',planAuth,draft),403,'scope.denied');
                          await failure(await sampleHttp(recordRoot.replace(testedItem.id,randomUUID())+'/preview',pbcAuth,draft),403,'scope.denied');
                          assert.equal((await sampleHttp(recordRoot+'/preview',null,draft)).status,401);
                          for(const altered of [{result:'PASS'},{followUp:' '},{exceptionAmount:'0.010001'},
                            {evidenceReferences:['unverified-reference']},{contradictoryEvidence:'Unverified allegation.'}]){
                            const refused=await sampleHttp(recordRoot+'/preview',pbcAuth,{...draft,...altered});
                            assert.equal(refused.status,400,await refused.clone().text());
                          }
                          const recordPreview=(await ok(await sampleHttp(recordRoot+'/preview',pbcAuth,draft))).value;
                          assert.deepEqual([recordPreview.engagementId,recordPreview.selectionId,recordPreview.selectionItemId,recordPreview.testId,
                            recordPreview.action,recordPreview.requestId,recordPreview.expectedRevision,recordPreview.canProceed,recordPreview.fields?.result],
                            [engagementId,selected.selectionId,testedItem.id,null,'RECORD',draft.requestId,'0',true,'LIMITATION']);
                          assert.match(recordPreview.reviewBasis,/^[a-f0-9]{64}$/);
                          assert.match(recordPreview.requestHash,/^[a-f0-9]{64}$/);
                          const execute={...draft,reviewBasis:recordPreview.reviewBasis,expectedRequestHash:recordPreview.requestHash,reviewed:true};
                          assert.equal((await sampleHttp(recordPath,pbcAuth,execute,false)).status,403);
                          assert.equal((await sampleHttp(recordPath,pbcAuth,{...execute,expectedRequestHash:'f'.repeat(64)})).status,409);
                          const recorded=(await ok(await sampleHttp(recordPath,pbcAuth,execute))).value;
                          assert.deepEqual([recorded.revision,recorded.result],['1','LIMITATION']);
                          const testId=recorded.auditItemTestId;
                          assert.ok(testId);
                          assert.deepEqual((await ok(await sampleHttp(recordPath,pbcAuth,execute))).value,recorded);
                          const actorReceipt=(root:string,input:{requestId:string;expectedRequestHash:string},actor:SamplingAuth)=>
                            sampleHttp(root+'/receipts/'+input.requestId+'?requestHash='+input.expectedRequestHash,actor);
                          const recoveredRecord=await ok(await actorReceipt(recordRoot,execute,pbcAuth));
                          assert.deepEqual([recoveredRecord.found,recoveredRecord.receipt?.status,recoveredRecord.receipt?.testId,
                            recoveredRecord.receipt?.selectionItemId,recoveredRecord.receipt?.actorUserId],
                           [true,'RECORDED',testId,testedItem.id,pbcPreparerId]);
                          assert.equal((await actorReceipt(recordRoot,execute,planAuth)).status,403);
                          assert.equal((await actorReceipt(recordRoot,{...execute,expectedRequestHash:'a'.repeat(64)},pbcAuth)).status,409);
                          const testRoot='/item-tests/'+testId+'/native-review';
                          const reviewRoute='/item-tests/'+testId+'/review';
                          const reviewDraft={requestId:randomUUID(),expectedRevision:'1',decision:'REVIEWED',
                            comment:'Independently reviewed the stated account-balance limitation; no transaction work is represented.'};
                          await failure(await sampleHttp(testRoot+'/preview',pbcAuth,reviewDraft),403,'scope.denied');
                          assert.equal((await sampleHttp(testRoot+'/preview',planAuth,{...reviewDraft,expectedRevision:'2'})).status,409);
                          const reviewProof=(await ok(await sampleHttp(testRoot+'/preview',planAuth,reviewDraft))).value;
                          assert.deepEqual([reviewProof.engagementId,reviewProof.selectionId,reviewProof.selectionItemId,reviewProof.testId,
                            reviewProof.action,reviewProof.expectedRevision,reviewProof.fields?.decision],
                            [engagementId,selected.selectionId,testedItem.id,testId,'REVIEW','1','REVIEWED']);
                          const decision={...reviewDraft,reviewBasis:reviewProof.reviewBasis,expectedRequestHash:reviewProof.requestHash,reviewed:true};
                          assert.equal((await sampleHttp(reviewRoute,planAuth,decision,false)).status,403);
                          assert.equal((await sampleHttp(reviewRoute,planAuth,{...decision,expectedRequestHash:'f'.repeat(64)})).status,409);
                          assert.deepEqual(await ok(await sampleHttp(reviewRoute,planAuth,decision)),{value:true});
                          assert.deepEqual(await ok(await sampleHttp(reviewRoute,planAuth,decision)),{value:true});
                          const recoveredReview=await ok(await actorReceipt(testRoot,decision,planAuth));
                          assert.deepEqual([recoveredReview.found,recoveredReview.receipt?.testId,recoveredReview.receipt?.selectionItemId,
                            recoveredReview.receipt?.actorUserId,recoveredReview.receipt?.status,recoveredReview.receipt?.revision],
                            [true,testId,testedItem.id,planManagerId,'REVIEWED','2']);
                          assert.equal((await actorReceipt(testRoot,decision,pbcAuth)).status,403);
                          const actual=await db.nativeTbItemLimitationEvent.findMany({where:{...pbcScope,testId},orderBy:{revision:'asc'}});
                          assert.deepEqual(actual.map(r=>[r.action,r.selectionId,r.selectionItemId,r.actorUserId,r.revision]),
                            [['RECORD',selected.selectionId,testedItem.id,pbcPreparerId,1n],['REVIEW',selected.selectionId,testedItem.id,planManagerId,2n]]);
                          assert.deepEqual(await db.nativeTbSelectionReview.findFirstOrThrow({where:{selectionId:selected.selectionId}}),physicalReview);
                          assert.deepEqual(await db.nativeTbSampleItem.findMany({where:{selectionId:selected.selectionId},orderBy:{ordinal:'asc'}}),retainedItems);
                          if(process.env['RUN_NATIVE_TB_ITEM_LIMITATION_BROWSER']==='1'){
                            assert.equal(await db.nativeTbItemLimitationEvent.count({where:{selectionItemId:browserItem.id}}),0);
                            await new Promise<void>((done,reject)=>{
                              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                                env:{...process.env,NATIVE_TB_ITEM_LIMITATION_ORIGIN:samplingOrigin,NATIVE_TB_ITEM_LIMITATION_ENGAGEMENT_ID:engagementId,
                                  NATIVE_TB_ITEM_LIMITATION_SELECTION_ID:selected.selectionId,NATIVE_TB_ITEM_LIMITATION_ITEM_ID:browserItem.id,
                                  NATIVE_TB_ITEM_LIMITATION_PREPARER_COOKIE:pbcAuth.cookie,
                                  NATIVE_TB_ITEM_LIMITATION_REVIEWER_COOKIE:planAuth.cookie},stdio:'inherit',
                              });
                              child.once('error',reject);
                              child.once('exit',code=>code===0?done():reject(new Error('Native trial-balance item limitation browser verification failed.')));
                            });
                          }
                        } finally {
                          for(const cap of itemPowers)await db.roleGrant.update({where:{id:cap.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                        }
                      }
                      const freshSelection=async (code:string)=>{
                        const procedureId=await applicable165(code);
                        const draft={...sampleDraft,requestId:randomUUID(),procedureId};
                        const preview=(await ok(await sampleHttp(sampleScope+'/preview',pbcAuth,draft))).value;
                        const sampled=(await ok(await sampleHttp(sampleScope,pbcAuth,{...draft,expectedPreviewDigest:preview.previewDigest,reviewed:true}))).value;
                        assert.ok(sampled.selectionId&&sampled.selectionId!==selected.selectionId);
                        assert.equal((await ok(await sampleHttp('/selections/'+sampled.selectionId+'/sample-set',planAuth))).status,'SUBMITTED');
                        return {procedureId,selectionId:sampled.selectionId as string};
                      };
                      const reconsider=await freshSelection('MANUAL-TB-RETURN-207');
                      const requested={requestId:randomUUID(),decision:'CHANGES_REQUIRED',comment:'Independently flag the account-balance selection rationale for correction.',
                        expectedRevision:'1'};
                      assert.equal((await sampleHttp(reviewRoot(reconsider.selectionId)+'/preview',planAuth,{...requested,comment:' '})).status,400);
                      const returnProof=(await ok(await sampleHttp(reviewRoot(reconsider.selectionId)+'/preview',planAuth,requested))).value;
                      const returned=(await ok(await sampleHttp(reviewPath(reconsider.selectionId),planAuth,{...requested,reviewed:true,
                        reviewBasis:returnProof.reviewBasis,expectedRequestHash:returnProof.requestHash}))).value;
                      assert.deepEqual([returned.selectionId,returned.status],[reconsider.selectionId,'CHANGES_REQUIRED']);
                      const returnedState=await ok(await sampleHttp('/selections/'+reconsider.selectionId+'/sample-set',planAuth));
                      assert.deepEqual([returnedState.status,returnedState.canReview,returnedState.selectionReview?.decision],
                        ['CHANGES_REQUIRED',false,'CHANGES_REQUIRED']);
                      assert.equal((await sampleHttp(reviewRoot(reconsider.selectionId)+'/preview',planAuth,{...originalDraft,requestId:randomUUID()})).status,409);
                      if(process.env['RUN_NATIVE_TB_SELECTION_REVIEW_BROWSER']==='1'){
                        const browser=await freshSelection('MANUAL-TB-REV-BROWSER-207');
                        await new Promise<void>((done,reject)=>{
                          const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                            env:{...process.env,NATIVE_TB_SELECTION_REVIEW_ORIGIN:samplingOrigin,NATIVE_TB_SELECTION_REVIEW_ENGAGEMENT_ID:engagementId,
                              NATIVE_TB_SELECTION_REVIEW_REVIEWER_COOKIE:planAuth.cookie,NATIVE_TB_SELECTION_REVIEW_SELECTION_ID:browser.selectionId,
                              NATIVE_TB_SELECTION_REVIEW_PROCEDURE_ID:browser.procedureId,NATIVE_TB_SELECTION_REVIEW_SCHEDULE_ID:scheduleId},stdio:'inherit',
                          });
                          child.once('error',reject);
                          child.once('exit',code=>code===0?done():reject(new Error('Native trial-balance sample selection review browser verification failed.')));
                        });
                      }
                    }
                    if(process.env['RUN_NATIVE_TB_SAMPLING_BROWSER']==='1'){
                      const browserProcedureId=await applicable165('MANUAL-TB-BROWSER-206');
                      assert.notEqual(browserProcedureId,samplingProcedureId);
                      await new Promise<void>((done,reject)=>{
                        const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                          env:{...process.env,NATIVE_TB_SAMPLING_ORIGIN:samplingOrigin,NATIVE_TB_SAMPLING_ENGAGEMENT_ID:engagementId,
                            NATIVE_TB_SAMPLING_PREPARER_COOKIE:pbcAuth.cookie,NATIVE_TB_SAMPLING_REVIEWER_COOKIE:planAuth.cookie,
                            NATIVE_TB_SAMPLING_PROCEDURE_ID:browserProcedureId,NATIVE_TB_SAMPLING_SCHEDULE_ID:scheduleId},stdio:'inherit',
                        });
                        child.once('error',reject);
                        child.once('exit',code=>code===0?done():reject(new Error('Native trial-balance account sampling browser verification failed.')));
                      });
                    }
                    // [AC-21] Changed trial-balance population: advancing the client accounting input
                    // generation changes the signed account-balance population proof and sourceDigest.
                    // The retained schedule and selection are no longer current, and a fresh sample
                    // attempt against the old schedule is refused as a stale revision.
                    const clientInputBeforePopulationChange=await db.client.findUniqueOrThrow({where:{id:clientId},
                      select:{inputGeneration:true}});
                    // The current risk evidence generation is bound to the client input generation;
                    // advance both together so the changed input remains an otherwise cleared engagement.
                    const populationRiskDecision=await db.clientAcceptanceDecision.findFirstOrThrow({
                      where:{firmId,clientId,serviceRoute:'FinancialStatementAudit',decision:{not:'Pending'},
                        OR:[{engagementId},{engagementId:null}]},
                      orderBy:[{generation:'desc'},{decidedAt:'desc'},{id:'desc'}]});
                    assert.equal(populationRiskDecision.generation,clientInputBeforePopulationChange.inputGeneration);
                    const setPopulationRiskGeneration=async(generation:bigint)=>{
                      await db.$executeRawUnsafe('ALTER TABLE "ClientAcceptanceDecision" DISABLE TRIGGER USER');
                      try { await db.clientAcceptanceDecision.update({where:{id:populationRiskDecision.id},
                        data:{generation,evaluationRound:generation}}); }
                      finally { await db.$executeRawUnsafe('ALTER TABLE "ClientAcceptanceDecision" ENABLE TRIGGER USER'); }
                    };
                    await setPopulationRiskGeneration(clientInputBeforePopulationChange.inputGeneration+1n);
                    await db.client.update({where:{id:clientId},data:{inputGeneration:{increment:1n}}});
                    try {
                      const movedState=await ok(await sampleHttp(nativeSchedules,planAuth));
                      assert.deepEqual([movedState.schedules.length,movedState.canSample],[0,false]);
                      await failure(await sampleHttp(sampleScope+'/preview',pbcAuth,
                        {...sampleDraft,requestId:randomUUID()}),409,'revision.stale');
                      const movedSample=await sampleHttp(sampleScope,pbcAuth,{...sampleDraft,
                        requestId:randomUUID(),expectedPreviewDigest:rendered.previewDigest,reviewed:true});
                      assert.equal(movedSample.status,409,await movedSample.clone().text());
                      assert.equal((await movedSample.json()).code,'revision.stale');
                      await failure(await sampleHttp('/selections/'+selected.selectionId+
                        '/sample-set?page=1&pageSize=100',planAuth),409,'gate.blocked');
                      assert.deepEqual(await db.nativeTbSampleItem.findMany({
                        where:{selectionId:selected.selectionId},orderBy:{ordinal:'asc'}}),retainedItems);
                      assert.deepEqual(await db.nativeTbScheduleEvent.findUniqueOrThrow({
                        where:{id:selected.selectionId}}),retainedSample);
                    } finally {
                      await db.client.update({where:{id:clientId},
                        data:{inputGeneration:clientInputBeforePopulationChange.inputGeneration}});
                      await setPopulationRiskGeneration(populationRiskDecision.generation);
                    }
                    const restoredPopulationState=await ok(await sampleHttp(nativeSchedules,planAuth));
                    assert.equal(restoredPopulationState.schedules.find(
                      (row:{scheduleId:string})=>row.scheduleId===scheduleId)?.sourceDigest,rendered.sourceDigest);

                    // [AC-21] A duplicate sampling unit cannot be retained through the API: the
                    // persisted selection refuses a second item for the same selected source row.
                    await assert.rejects(db.nativeTbSampleItem.create({data:{
                      id:randomUUID(),firmId,clientId,engagementId,selectionId:selected.selectionId,
                      sourceRowId:retainedItems[0]!.sourceRowId,ordinal:retainedItems[0]!.ordinal,
                      stableRowId:retainedItems[0]!.stableRowId,signedAmount:retainedItems[0]!.signedAmount,
                      cumulativeAbsoluteAmount:retainedItems[0]!.cumulativeAbsoluteAmount,currency:'QAR',
                      inclusionReason:retainedItems[0]!.inclusionReason}}),/Unique constraint failed/i);
                  } finally {
                    for(const cap of scheduleCaps) await db.roleGrant.update({where:{id:cap.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                  }
                  assert.deepEqual(await db.periodDataset.findUniqueOrThrow({where:{id:sourceDataset.id}}),sourceDataset);
                  assert.deepEqual(await db.periodSourceDecision.findUniqueOrThrow({where:{id:sourceAcceptance.id}}),sourceAcceptance);
                  assert.deepEqual(await db.periodDatasetRow.findMany({where:{datasetId:sourceDataset.id},orderBy:{sourceLine:'asc'}}),originalSourceRows);
                  assert.deepEqual(await db.materialityAssessment.findUniqueOrThrow({where:{id:authorizedMateriality.id}}),authorizedMateriality);
                });
                if(process.env['RUN_NATIVE_PROCEDURE_COMMAND_BROWSER']==='1') {
                  const browserCode='MANUAL-BROWSER-CMD-165';
                  const browserDef=await applicable165(browserCode);
                  await new Promise<void>((done,reject)=>{
                    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                      env:{...process.env,NATIVE_PROCEDURE_COMMAND_ORIGIN:procedureOrigin,NATIVE_PROCEDURE_COMMAND_ENGAGEMENT_ID:engagementId,
                        NATIVE_PROCEDURE_COMMAND_DEFINITION_ID:browserDef,NATIVE_PROCEDURE_COMMAND_PROCEDURE_CODE:browserCode,
                        NATIVE_PROCEDURE_COMMAND_PREPARER_COOKIE:pbcAuth.cookie.split(';')[0],
                        NATIVE_PROCEDURE_COMMAND_REVIEWER_COOKIE:planAuth.cookie.split(';')[0]},stdio:'inherit',
                    });
                    child.once('error',reject);
                    child.once('exit',code=>code===0?done():reject(new Error('Native supplemental procedure command browser verification failed.')));
                  });
                }
              } finally {
                for(const grant of [author165,publish165]) await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
            });

            await withPbcDraftListener(async differencesOrigin => {
              const differencePartner = randomUUID();
              await db.user.create({data:{id:differencePartner,email:'synthetic-difference-partner-198@example.test',
                displayName:'Synthetic independent materiality Partner',role:'APPROVER'}});
              await db.membership.create({data:{...pbcScope,userId:differencePartner,role:'APPROVER'}});
              await db.practiceStaffGradeAssignment.create({data:{firmId,userId:differencePartner,grade:'ENGAGEMENT_PARTNER',
                effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser}});
              const differencePartnerAuth=await issuePbcStaff(differencePartner);
              const root='/engagements/'+engagementId+'/native-audit-differences';
              const original='/accounting/differences';
              type DifferenceAuth = Record<string,string>;
              const readWrite=(path:string,auth:DifferenceAuth|null=pbcAuth,body?:object,csrf=true)=>fetch(
                differencesOrigin+'/api/ui'+path,{method:body===undefined?'GET':'POST',
                  headers:auth?{cookie:auth.cookie!,...(body===undefined?{}:{'content-type':'application/json',
                    ...(csrf?{'x-xsrf-token':auth['x-xsrf-token']!}:{})})}:undefined,
                  ...(body===undefined?{}:{body:JSON.stringify(body)})});
              const materialityAssessmentId=basis160.assessed.result.resultId;
              const managerMateriality=await db.materialityAssessment.findUniqueOrThrow({where:{id:materialityAssessmentId}});
              assert.deepEqual([managerMateriality.engagementId,managerMateriality.clientId,managerMateriality.status,
                managerMateriality.approvedBy,managerMateriality.periodMappingId,managerMateriality.datasetId],
              [engagementId,clientId,'APPROVED',planManagerId,basis160.mappingId,basis160.dataset]);
              assert.ok(managerMateriality.approvedAt);
              const originalRoles=[
                [pbcPreparerId,'NATIVE_DIFFERENCE_PREPARE'],[planManagerId,'NATIVE_DIFFERENCE_REVIEW'],
                ...['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','MATERIALITY_APPROVE','NATIVE_DIFFERENCE_PARTNER']
                  .map(capability=>[differencePartner,capability]),
              ];
              await failure(await readWrite(root),403,'scope.denied');
              const grants=await Promise.all(originalRoles.map(([userId,capability])=>db.roleGrant.create({
                data:{...pbcScope,userId:userId!,capability:capability!,grantedBy:fixtureUser},
              })));
              try {
                const prepare=(action:'DECLARE'|'EVALUATE'|'RATIFY_MATERIALITY',expectedRevision:string,fields:object)=>
                  ({requestId:randomUUID(),action,expectedRevision,fields});
                const reviewed=async (input:ReturnType<typeof prepare>,actor:DifferenceAuth)=>{
                  const proof=(await ok(await readWrite(root+'/preview',actor,input))).value;
                  assert.equal(proof.requestId,input.requestId);
                  assert.match(proof.requestHash,/^[a-f0-9]{64}$/);
                  assert.equal(typeof proof.reviewBasis,'string');
                  return {...input,reviewBasis:proof.reviewBasis,expectedRequestHash:proof.requestHash,reviewed:true};
                };
                const actions=root+'/actions';
                const lookup=(command:{requestId:string;expectedRequestHash:string})=>
                  root+'/receipts/'+command.requestId+'?requestHash='+command.expectedRequestHash;
                const signedFields={accountArea:'AUDIT_DIFFERENCES',differenceType:'FACTUAL',
                  description:'Synthetic staff-declared uncorrected difference.',amount:'10.250001',currency:'QAR',
                  qualitativeConcerns:'Synthetic scoped observation only; no journal or external adjustment.'};
                await failure(await readWrite(root.replace(engagementId,randomUUID())),403,'scope.denied');
                assert.equal((await readWrite(root,null)).status,401);
                for(const amount of ['0.000000','0.0000001','1e-6']){
                  assert.equal((await readWrite(root+'/preview',pbcAuth,prepare('DECLARE','0',{...signedFields,amount}))).status,400);
                }
                const {nativeDifferenceCompletionEvidence}=await import('../../../packages/server/src/modules/fieldwork/public.js');
                const completionDifferenceBasis=(scope=pbcScope)=>db.$transaction(tx=>nativeDifferenceCompletionEvidence(tx,scope));
                assert.deepEqual(await completionDifferenceBasis(),{state:'NO_NATIVE_DIFFERENCES'});
                const initialEventCount=await db.nativeAuditDifferenceEvent.count({where:pbcScope});
                const firstDraft=prepare('DECLARE','0',signedFields);
                await failure(await readWrite(root+'/preview',planAuth,firstDraft),403,'scope.denied');
                const first=await reviewed(firstDraft,pbcAuth);
                assert.equal((await readWrite(actions,pbcAuth,first,false)).status,403);
                assert.equal((await readWrite(actions,pbcAuth,{...first,expectedRequestHash:'f'.repeat(64)})).status,409);
                const declared=(await ok(await readWrite(actions,pbcAuth,first))).value;
                assert.deepEqual([declared.action,declared.engagementId,declared.revision,declared.requestHash,declared.differenceId],
                  ['DECLARE',engagementId,'1',first.expectedRequestHash,declared.eventId]);
                assert.ok(declared.differenceId);
                assert.deepEqual(await completionDifferenceBasis(),{state:'CURRENT_REVIEW_REQUIRED'});
                assert.deepEqual(await completionDifferenceBasis({...pbcScope,engagementId:randomUUID()}),{state:'NO_NATIVE_DIFFERENCES'});
                assert.deepEqual((await ok(await readWrite(actions,pbcAuth,first))).value,declared);
                assert.deepEqual(await ok(await readWrite(lookup(first),pbcAuth)),{found:true,receipt:declared});
                assert.deepEqual(await ok(await readWrite(lookup(first),planAuth)),{found:false,receipt:null});
                assert.equal((await readWrite(actions,pbcAuth,{...first,fields:{...signedFields,amount:'10.250002'}})).status,409);
                const secondDraft=prepare('DECLARE','0',{...signedFields,amount:'-10.250000',
                  description:'Synthetic independent signed negative-direction difference.'});
                const second=await reviewed(secondDraft,pbcAuth);
                const declaredNegative=(await ok(await readWrite(actions,pbcAuth,second))).value;
                assert.ok(declaredNegative.differenceId && declaredNegative.differenceId!==declared.differenceId);
                const beforeEvaluations=await ok(await readWrite(original,planAuth));
                for(const id of [declared.differenceId,declaredNegative.differenceId]){
                  assert.equal(beforeEvaluations.find((row:{id:string})=>row.id===id)?.status,'OPEN');
                }
                const evaluated=[];
                for(const differenceId of [declared.differenceId,declaredNegative.differenceId]){
                  const draft=prepare('EVALUATE','1',{differenceId,evaluation:'Independently evaluated exact staff declaration; remains uncorrected.'});
                  await failure(await readWrite(root+'/preview',pbcAuth,draft),403,'scope.denied');
                  const command=await reviewed(draft,planAuth);
                  const receipt=(await ok(await readWrite(actions,planAuth,command))).value;
                  assert.deepEqual([receipt.engagementId,receipt.differenceId,receipt.revision,receipt.action,receipt.status],
                    [engagementId,differenceId,'2','EVALUATE','EVALUATED']);
                  assert.deepEqual(await ok(await readWrite(lookup(command),planAuth)),{found:true,receipt});
                  evaluated.push(receipt);
                }
                await failure(await readWrite(original,pbcAuth),403,'scope.denied');
                const register=await ok(await readWrite(original,planAuth));
                assert.ok(Array.isArray(register));
                for(const [id,amount] of [[declared.differenceId,'10.250001'],[declaredNegative.differenceId,'-10.250000']] as const){
                  const row:{id:string;accountArea:string;differenceType:string;amount:string;currency:string;status:string;proposedJournalId:string|null;nativeUncorrectedOnly:boolean}|undefined=register.find((candidate:{id:string})=>candidate.id===id);
                  assert.deepEqual([row?.id,row?.accountArea,row?.differenceType,row?.amount,row?.currency,row?.status,
                    row?.proposedJournalId,row?.nativeUncorrectedOnly],
                  [id,signedFields.accountArea,'FACTUAL',amount,'QAR','EVALUATED',null,true]);
                }
                // T105 AC1: both amounts are far below the threshold, and the concern is still there for the reviewer.
                const {sadThreshold}=await db.materialityAssessment.findUniqueOrThrow({where:{id:materialityAssessmentId},select:{sadThreshold:true}});
                assert.ok(sadThreshold && Number(sadThreshold)>10.250001,String(sadThreshold));
                for(const id of [declared.differenceId,declaredNegative.differenceId])
                  assert.ok(JSON.stringify(await ok(await readWrite(root,planAuth))).includes(id));
                assert.equal(JSON.stringify(await ok(await readWrite(root,planAuth))).split(JSON.stringify(signedFields.qualitativeConcerns)).length-1>=2,true);
                const ratifyDraft=prepare('RATIFY_MATERIALITY','0',{materialityAssessmentId,
                  rationale:'Synthetic independent Partner ratifies the exact current approved assessment and retained source only.'});
                await failure(await readWrite(root+'/preview',planAuth,ratifyDraft),403,'scope.denied');
                assert.equal((await readWrite(root+'/preview',differencePartnerAuth,{...ratifyDraft,
                  fields:{...ratifyDraft.fields,materialityAssessmentId:randomUUID()}})).status,409);
                const ratify=await reviewed(ratifyDraft,differencePartnerAuth);
                const ratification=(await ok(await readWrite(actions,differencePartnerAuth,ratify))).value;
                assert.deepEqual([ratification.action,ratification.status,ratification.revision,ratification.differenceId],
                  ['RATIFY_MATERIALITY','MATERIALITY_RATIFIED','1',null]);
                assert.deepEqual(await ok(await readWrite(lookup(ratify),differencePartnerAuth)),{found:true,receipt:ratification});
                assert.deepEqual(await ok(await readWrite(lookup(ratify),planAuth)),{found:false,receipt:null});
                assert.equal(await db.nativeAuditDifferenceEvent.count({where:pbcScope}),initialEventCount+5);
                const physicalRatification=await db.nativeAuditDifferenceEvent.findUniqueOrThrow({where:{id:ratification.eventId}});
                assert.deepEqual([physicalRatification.id,physicalRatification.actorUserId,
                  physicalRatification.materialityAssessmentId,physicalRatification.differenceId,physicalRatification.action],
                  [ratification.eventId,differencePartner,materialityAssessmentId,null,'RATIFY_MATERIALITY']);
                const physicalDifferences=await db.nativeAuditDifferenceEvent.findMany({where:{...pbcScope,
                  differenceId:{in:[declared.differenceId,declaredNegative.differenceId]}},orderBy:[{differenceId:'asc'},{revision:'asc'}]});
                assert.equal(physicalDifferences.length,4);
                for(const [id,signed] of [[declared.differenceId,'10.250001'],[declaredNegative.differenceId,'-10.250000']] as const){
                  const chain=physicalDifferences.filter(x=>x.differenceId===id);
                  assert.deepEqual(chain.map(x=>[x.action,x.revision,x.actorUserId,x.materialityAssessmentId,x.planningHash]),
                    [['DECLARE',1n,pbcPreparerId,materialityAssessmentId,physicalRatification.planningHash],
                      ['EVALUATE',2n,planManagerId,materialityAssessmentId,physicalRatification.planningHash]]);
                  assert.equal((chain[0]?.fields as {amount:string}).amount,signed);
                  assert.equal(chain[0]?.id,id);
                }
                assert.deepEqual(await db.materialityAssessment.findUniqueOrThrow({where:{id:materialityAssessmentId}}),managerMateriality);
                {
                  const aggregate=root+'/aggregate';
                  const originalAggregate='/engagements/'+engagementId+'/fieldwork/aggregate';
                  const snapshotDraft={requestId:randomUUID(),expectedRevision:'0',
                    conclusion:'Synthetic independent aggregation of the complete currently evaluated uncorrected population.'};
                  const aggregateProof=async (path:string, actor:DifferenceAuth, body:{requestId:string;expectedRevision:string;conclusion?:string})=>{
                    const p=(await ok(await readWrite(path,actor,body))).value;
                    assert.equal(p.requestId,body.requestId);
                    assert.match(p.requestHash,/^[a-f0-9]{64}$/);
                    return {...body,reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true,proof:p};
                  };
                  const wireAggregate=<T extends {proof:unknown}>(command:T)=>{const {proof:_,...body}=command;return body;};
                  const readAggregateReceipt=(command:{requestId:string;expectedRequestHash:string},actor:DifferenceAuth)=>
                    readWrite(aggregate+'/receipts/'+command.requestId+'?requestHash='+command.expectedRequestHash,actor).then(ok);
                  await failure(await readWrite(aggregate+'/preview',planAuth,snapshotDraft),403,'scope.denied');
                  const prepareCommand=await aggregateProof(aggregate+'/preview',pbcAuth,snapshotDraft);
                  const pinned=prepareCommand.proof.basis;
                  assert.deepEqual([pinned.rowCount,pinned.currency,pinned.grossUncorrected,pinned.netUncorrected,
                    pinned.materialityAssessmentId,pinned.ratificationId],[2,'QAR','20.500001','0.000001',materialityAssessmentId,ratification.eventId]);
                  assert.match(pinned.populationHash,/^[a-f0-9]{64}$/);
                  assert.equal((await readWrite(originalAggregate,pbcAuth,snapshotDraft)).status,400);
                  assert.equal((await readWrite(originalAggregate,pbcAuth,{...wireAggregate(prepareCommand),expectedRequestHash:'f'.repeat(64)})).status,409);
                  const prepared=(await ok(await readWrite(originalAggregate,pbcAuth,wireAggregate(prepareCommand)))).value;
                  assert.ok(prepared.auditAreaAssessmentId);
                  assert.deepEqual((await ok(await readWrite(originalAggregate,pbcAuth,wireAggregate(prepareCommand)))).value,prepared);
                  const prepareReceipt=await readAggregateReceipt(prepareCommand,pbcAuth);
                  assert.equal(prepareReceipt.found,true);
                  assert.deepEqual(await readAggregateReceipt(prepareCommand,planAuth),{found:false,receipt:null});
                  const originalReview=(id:string)=>'/area-assessments/'+id+'/review';
                  const reviewPreview=(id:string)=>aggregate+'/'+id+'/review/preview';
                  const assessmentId=prepared.auditAreaAssessmentId;
                  const draftReview={requestId:randomUUID(),expectedRevision:'1'};
                  await failure(await readWrite(reviewPreview(assessmentId),pbcAuth,draftReview),403,'scope.denied');
                  const staleAfterPopulationChange=await aggregateProof(reviewPreview(assessmentId),planAuth,draftReview);
                  assert.equal(staleAfterPopulationChange.proof.basis.populationHash,pinned.populationHash);
                  assert.deepEqual(await completionDifferenceBasis(),{state:'CURRENT_REVIEW_REQUIRED'},
                    'a retained preparation is not an independent decision');
                  // Actual newly declared and independently evaluated row changes the whole-population fingerprint.
                  const added=await reviewed(prepare('DECLARE','0',{...signedFields,amount:'0.010000',
                    description:'Synthetic subsequent exact-population change.'}),pbcAuth);
                  const addedReceipt=(await ok(await readWrite(actions,pbcAuth,added))).value;
                  const addedEval=await reviewed(prepare('EVALUATE','1',{differenceId:addedReceipt.differenceId,
                    evaluation:'Independently reviewed subsequent difference remains uncorrected.'}),planAuth);
                  const addedEvaluated=(await ok(await readWrite(actions,planAuth,addedEval))).value;
                  assert.equal(addedEvaluated.status,'EVALUATED');
                  assert.equal((await readWrite(originalReview(assessmentId),planAuth,wireAggregate(staleAfterPopulationChange))).status,409);
                  const replacement=await aggregateProof(aggregate+'/preview',pbcAuth,{...snapshotDraft,requestId:randomUUID()});
                  assert.notEqual(replacement.proof.basis.populationHash,pinned.populationHash);
                  assert.deepEqual([replacement.proof.basis.rowCount,replacement.proof.basis.grossUncorrected,
                    replacement.proof.basis.netUncorrected,replacement.proof.basis.ratificationId],
                    [3,'20.510001','0.010001',ratification.eventId]);
                  const next=(await ok(await readWrite(originalAggregate,pbcAuth,wireAggregate(replacement)))).value;
                  const decision=await aggregateProof(reviewPreview(next.auditAreaAssessmentId),planAuth,{...draftReview,requestId:randomUUID()});
                  assert.equal(decision.proof.basis.populationHash,replacement.proof.basis.populationHash);
                  assert.equal((await readWrite(originalReview(next.auditAreaAssessmentId),planAuth,wireAggregate(decision),false)).status,403);
                  assert.deepEqual(await ok(await readWrite(originalReview(next.auditAreaAssessmentId),planAuth,wireAggregate(decision))),{value:true});
                  assert.deepEqual(await ok(await readWrite(originalReview(next.auditAreaAssessmentId),planAuth,wireAggregate(decision))),{value:true});
                  const reviewedReceipt=await readAggregateReceipt(decision,planAuth);
                  assert.equal(reviewedReceipt.found,true);
                  assert.deepEqual(await readAggregateReceipt(decision,pbcAuth),{found:false,receipt:null});
                  const currentAggregate=await db.nativeDifferenceAggregateEvent.findMany({where:{...pbcScope,
                    assessmentId:next.auditAreaAssessmentId},orderBy:{revision:'asc'}});
                  assert.deepEqual(currentAggregate.map(x=>[x.action,x.revision]),[['PREPARE',1n],['REVIEW',2n]]);
                  const proof=await db.$transaction(async tx=>{
                    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id=${engagementId}::uuid FOR UPDATE`;
                    return nativeDifferenceCompletionEvidence(tx,pbcScope,true);
                  });
                  assert.deepEqual(proof,{state:'CURRENT_REVIEW',review:{
                    assessmentId:next.auditAreaAssessmentId,reviewId:currentAggregate[1]!.id,
                    populationHash:replacement.proof.basis.populationHash,materialityAssessmentId,
                  }});
                  const revokeOnlyInTest=new Error('Rollback isolated authority change');
                  const ratifyingGrant=grants.find(g=>g.userId===differencePartner&&g.capability==='NATIVE_DIFFERENCE_PARTNER');
                  assert.ok(ratifyingGrant);
                  await assert.rejects(db.$transaction(async tx=>{
                    await tx.roleGrant.update({where:{id:ratifyingGrant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                    assert.deepEqual(await nativeDifferenceCompletionEvidence(tx,pbcScope),{state:'CURRENT_REVIEW_REQUIRED'});
                    throw revokeOnlyInTest;
                  }),error=>error===revokeOnlyInTest);
                  assert.deepEqual(await completionDifferenceBasis(),proof);

                  const assessmentHistory=await ok(await readWrite(aggregate,planAuth));
                  assert.deepEqual(assessmentHistory.items.map((item:{current:boolean;revision:string;canReview:boolean})=>
                    [item.current,item.revision,item.canReview]),[[true,'2',false],[false,'1',false]]);
                  assert.equal(decision.proof.population.length,3);
                  assert.equal(new Set(decision.proof.population.map((entry:{differenceId:string})=>entry.differenceId)).size,3);
                  assert.equal(decision.proof.population.some((entry:object)=>Object.hasOwn(entry,'description')||Object.hasOwn(entry,'evaluation')),false);
                  assert.equal(await db.nativeDifferenceAggregateEvent.count({where:{...pbcScope,assessmentId,action:'REVIEW'}}),0);
                  assert.deepEqual(await db.materialityAssessment.findUniqueOrThrow({where:{id:materialityAssessmentId}}),managerMateriality);
                  {
                    const areaPath='/engagements/'+engagementId+'/fieldwork/areas/AUDIT_DIFFERENCES/summary';
                    await failure(await readWrite(areaPath,pbcAuth),403,'scope.denied');
                    await failure(await readWrite(areaPath,differencePartnerAuth),403,'scope.denied');
                    await failure(await readWrite(areaPath.replace(engagementId,randomUUID()),planAuth),403,'scope.denied');
                    assert.equal((await readWrite(areaPath,null)).status,401);
                    assert.notEqual((await readWrite(areaPath.replace('AUDIT_DIFFERENCES','CASH_AND_BANK'),planAuth)).status,200);
                    assert.equal((await readWrite(areaPath+'?unexpected=true',planAuth)).status,400);
                    const area=await ok(await readWrite(areaPath,planAuth));
                    assert.deepEqual([area.nativeAuditDifferencesAreaOnly,area.engagementId,area.areaCode,area.sectionNumber,area.sectionTitle],
                      [true,engagementId,'AUDIT_DIFFERENCES',19,'Audit Differences & Adjustments']);
                    const unavailable=['procedureCount','applicableProcedureCount','reviewedProcedureCount','procedures','scheduleCount',
                      'approvedScheduleCount','selectionCount','selectedItemCount','testedItemCount','exceptionItemCount','cutOffRecordedCount',
                      'cutOffExceptionCount','subsequentRecordedCount','subsequentMatchedCount','confirmationCount','confirmationClosedCount',
                      'workpapersReviewed','hasBlockingEvidence'];
                    for(const key of unavailable)assert.equal(area[key],null,key+' is not measured by the audited differences subset');
                    const physical=await db.nativeAuditDifferenceEvent.findMany({where:{...pbcScope,action:'DECLARE',
                      id:{in:[declared.differenceId,declaredNegative.differenceId,addedReceipt.differenceId]}}});
                    assert.equal(physical.length,3);
                    assert.equal(area.differences.length,3);
                    for(const row of physical){
                      const f=row.fields as {accountArea:string;differenceType:string;amount:string;currency:string};
                      assert.equal(f.accountArea,'AUDIT_DIFFERENCES');
                      const found=area.differences.find((x:{differenceId:string})=>x.differenceId===row.id);
                      assert.deepEqual([found?.differenceId,found?.differenceType,found?.amount,found?.currency,found?.status,found?.correctionState],
                        [row.id,f.differenceType,f.amount,f.currency,'EVALUATED',null]);
                    }
                    const assessment=area.assessments.find((x:{assessmentId:string})=>x.assessmentId===next.auditAreaAssessmentId);
                    assert.deepEqual([assessment?.assessmentId,assessment?.assessmentKind,assessment?.status,String(assessment?.revision),
                      assessment?.conclusion,assessment?.preparedByMe],
                      [next.auditAreaAssessmentId,'AGGREGATE_DIFFERENCES','REVIEWED','2',snapshotDraft.conclusion,false]);
                    assert.ok(!area.assessments.some((x:{assessmentId:string})=>x.assessmentId===assessmentId),
                      'A prior changed-population aggregate cannot be presented as the current reviewed assessment.');
                    if(process.env['RUN_NATIVE_DIFFERENCE_AREA_SUMMARY_BROWSER']==='1'){
                      await new Promise<void>((done,reject)=>{
                        const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                          env:{...process.env,NATIVE_DIFFERENCE_AREA_SUMMARY_ORIGIN:differencesOrigin,
                            NATIVE_DIFFERENCE_AREA_SUMMARY_ENGAGEMENT_ID:engagementId,
                            NATIVE_DIFFERENCE_AREA_SUMMARY_REVIEWER_COOKIE:planAuth.cookie.split(';')[0],
                            NATIVE_DIFFERENCE_AREA_SUMMARY_ASSESSMENT_ID:next.auditAreaAssessmentId,
                            NATIVE_DIFFERENCE_AREA_SUMMARY_DIFFERENCE_ID:declaredNegative.differenceId},stdio:'inherit',
                        });
                        child.once('error',reject);
                        child.once('exit',code=>code===0?done():reject(new Error('Native audit-differences area summary browser verification failed.')));
                      });
                    }
                  }
                  const {exerciseUnsignedRepresentationFeeWitness}=await import('./fee-unsigned-representation-fixture.js');
                  await withPbcDraftListener(async representationOrigin=>{
                    assert.ok(parkedPbcClient);
                    const bytes192=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
                    const templateText192=JSON.stringify([{
                      heading:'Synthetic management review draft',
                      paragraphs:['This independently authored training draft identifies the retained accounting source and the specific recorded differences to be discussed.',
                        'No statement about completeness, materiality of the financial statements as a whole, signature authority, issuance or audit opinion is made.'],
                    }]);
                    const portalCookie192='auditsphere_portal_session='+parkedPbcClient.sessionToken+
                      '; auditsphere_portal_csrf='+parkedPbcClient.csrfToken;
                    const consent192=await db.portalFirstSignInReceipt.findFirstOrThrow({where:{...pbcScope,portalUserId:participant.id,
                      membershipId:participantGrant.id,termsVersion:'SYN-171',identityPath:'UNOBSERVED'},include:{nativeConsent:true}});
                    assert.ok(consent192.nativeConsent);
                    const reviewerReceipt192=await db.nativeDifferenceAggregateEvent.findFirstOrThrow({where:{...pbcScope,assessmentId:next.auditAreaAssessmentId,action:'REVIEW'}});
                    const activation192=await db.engagementActivation.findFirstOrThrow({where:pbcScope,select:{id:true}});
                    const termsText192='Synthetic plain-text local portal terms for test 171.';
                    const terms192={NATIVE_PORTAL_TERMS_VERSION:'SYN-171',NATIVE_PORTAL_TERMS_TEXT:termsText192,NATIVE_PORTAL_TERMS_SHA256:bytes192(termsText192)};
                    const restore192=Object.fromEntries(Object.keys(terms192).map(k=>[k,process.env[k]]));
                    Object.assign(process.env,terms192);
                    try {
                      const mandate192=randomUUID();
                      const unsigned192 = await exerciseUnsignedRepresentationFeeWitness({
                        origin:representationOrigin,...pbcScope,makerId:planManagerId,reviewerId:differencePartner,
                        recipientUserId:participant.id,membershipId:participantGrant.id,grantedBy:fixtureUser,
                        maker:planAuth,reviewer:differencePartnerAuth,client:{cookie:portalCookie192,origin:representationOrigin,'x-csrf-token':parkedPbcClient.csrfToken},
                        wrongStaff:pbcAuth,wrongClient:{cookie:'auditsphere_portal_session='+clientToken,origin:representationOrigin},
                        mandateId:mandate192,materialityAssessmentId,differenceAssessmentId:next.auditAreaAssessmentId,
                        differenceReviewId:reviewerReceipt192.id,differencePopulationHash:replacement.proof.basis.populationHash,
                        differenceRatificationId:ratification.eventId,grossUncorrected:'20.510001',netUncorrected:'0.010001',
                        seededPolicy:async()=>{
                          await db.$executeRaw`INSERT INTO "NativeRepresentationPolicy"(id,"firmId","clientId","engagementId","activationId","templateText",
                            "templateSha256","templateVersion","approvalReference","approvalEvidenceSha256","authoredByUserId","approvedByUserId","validFrom","validUntil")
                           VALUES(${representationPolicy192}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${activation192.id}::uuid,
                             ${templateText192},${bytes192(templateText192)},'LOCAL-REPRESENTATION-SYNTHETIC','isolated-template-review-192',
                             ${bytes192('Synthetic independent approved draft text reference 192')},${planManagerId}::uuid,${differencePartner}::uuid,
                             now()-interval '5 minutes',now()+interval '2 hours')`;
                          await db.$executeRaw`INSERT INTO "NativeRepresentationMandate"(id,"firmId","clientId","engagementId","policyId","membershipId",
                            "membershipVersion","portalUserId","termsReceiptId","termsDigest","authorityReference","authorityEvidenceSha256","approvedByUserId","validFrom","validUntil")
                           VALUES(${mandate192}::uuid,${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${representationPolicy192}::uuid,
                             ${participantGrant.id}::uuid,${consent192.nativeConsent!.membershipVersion},${participant.id}::uuid,${consent192.id}::uuid,
                             ${terms192.NATIVE_PORTAL_TERMS_SHA256},'isolated-representative-mandate-192',${bytes192('Synthetic named representative mandate approval 192')},
                             ${differencePartner}::uuid,now()-interval '5 minutes',now()+interval '2 hours')`;
                        },
                        assertPhysical:async e=>{
                          const rows=await db.$queryRaw<Array<{makerId:string;reviewerId:string;portalUserId:string;draftSha:string;sharedSha:string;ackSha:string;
                            draftFileName:string;byteCount:number;mandateId:string;authoritySession:string;sourceReviewId:string;rawDigest:string}>>`
                            SELECT d."actorUserId" AS "makerId",r."actorUserId" AS "reviewerId",a."portalUserId",d."artifactSha256" AS "draftSha",
                             r."artifactSha256" AS "sharedSha",a."artifactSha256" AS "ackSha",d."fileName" AS "draftFileName",
                             octet_length(d.content) AS "byteCount",r."mandateId",a."portalSessionId" AS "authoritySession",
                             d."sourceModel"->>'differenceReviewId' AS "sourceReviewId",encode(sha256(d.content),'hex') AS "rawDigest"
                            FROM "NativeRepresentationDraft" d JOIN "NativeRepresentationDisclosure" r ON
                             (r."firmId",r."clientId",r."engagementId",r."draftId")=(d."firmId",d."clientId",d."engagementId",d.id)
                            JOIN "NativeRepresentationAcknowledgement" a ON
                             (a."firmId",a."clientId",a."engagementId",a."reviewId")=(r."firmId",r."clientId",r."engagementId",r.id)
                            WHERE (d."firmId",d."clientId",d."engagementId",d.id,r.id,d."policyId",r."membershipId",r."termsReceiptId")=
                             (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${e.deliverableId}::uuid,${e.reviewId}::uuid,
                              ${representationPolicy192}::uuid,${participantGrant.id}::uuid,${consent192.id}::uuid) AND a.reviewed`;
                          assert.equal(rows.length,1);
                          const row=rows[0]!;
                          assert.deepEqual([row.makerId,row.reviewerId,row.portalUserId,row.draftSha,row.sharedSha,row.ackSha,row.rawDigest,row.draftFileName,
                            row.byteCount,row.mandateId,row.sourceReviewId],
                            [planManagerId,differencePartner,participant.id,e.artifactSha256,e.artifactSha256,e.artifactSha256,e.artifactSha256,e.fileName,
                             e.byteCount,mandate192,reviewerReceipt192.id]);
                          assert.match(row.authoritySession,/^[a-f0-9-]{36}$/);
                        },
                      });
                      const {exerciseRepresentationScanFeeWitness}=await import('./fee-representation-scan-fixture.js');
                      {
                        assert.ok(parkedPbcClient);
                        const scanCandidate193 = randomUUID();
                        const certificationAdmin193 = randomUUID();
                        await db.user.createMany({data:[
                          {id:scanCandidate193,email:'synthetic-appointed-partner-193@example.test',
                            displayName:'Synthetic appointed Partner candidate 193',role:'APPROVER'},
                          {id:certificationAdmin193,email:'synthetic-certification-reviewer-193@example.test',
                            displayName:'Synthetic independent certification reviewer 193',role:'ADMIN'},
                        ]});
                        const fixtureGrants193 = await Promise.all([
                          // Real firm staff discovery for the certification target, not an engagement seat or scan capability.
                          db.roleGrant.create({data:{firmId,clientId,userId:scanCandidate193,capability:'ENGAGEMENT_READ',grantedBy:fixtureUser}}),
                          // Distinct current authorized administrative reviewer, not an engagement writer.
                          db.roleGrant.create({data:{firmId,userId:certificationAdmin193,capability:'ENGAGEMENT_READ',grantedBy:fixtureUser}}),
                          // Existing real grade-four Partner records the certification; the original endpoint requires firm-wide planning authority.
                          db.roleGrant.create({data:{firmId,userId:differencePartner,capability:'ENGAGEMENT_READ',grantedBy:fixtureUser}}),
                        ]);
                        try {
                          const pin193 = async () => {
                            const [g,c,a] = await Promise.all([
                              db.engagement.findUniqueOrThrow({where:{id:engagementId},select:{version:true,state:true}}),
                              db.client.findUniqueOrThrow({where:{id:clientId},select:{inputGeneration:true}}),
                              db.engagementActivation.findFirstOrThrow({where:pbcScope,select:{id:true,reviewBasis:true}}),
                            ]);
                            return {g,c,a};
                          };
                          const basisBefore193 = await pin193();
                          await exerciseRepresentationScanFeeWitness({
                            origin:representationOrigin,...pbcScope,
                            representationPolicyId:representationPolicy192,scanPolicyId:scanPolicy193,mandateId:mandate192,
                            deliverableId:unsigned192.deliverableId,reviewId:unsigned192.reviewId,letterSha256:unsigned192.artifactSha256,
                            participantId:participant.id,signatory:'Synthetic approved representative 193',approvedByUserId:planManagerId,
                            partnerId:scanCandidate193,staffingManager:differencePartnerAuth,certificationRecorder:differencePartnerAuth,
                            certificationAdmin:await issuePbcStaff(certificationAdmin193),independentButNotAppointed:planAuth,
                            portal:{cookie:portalCookie192,origin:representationOrigin,'x-csrf-token':parkedPbcClient.csrfToken},
                            wrongPortal:{cookie:'auditsphere_portal_session='+clientToken,origin:representationOrigin},
                            issuePartnerSession:()=>issuePbcStaff(scanCandidate193),
                            syntheticPdf:syntheticPdf('Synthetic demonstration page',unsigned192.artifactSha256),
                            grantedByUserId:fixtureUser,
                          });
                          assert.deepEqual(await pin193(),basisBefore193,'Exact appointment and revocation must preserve the acknowledged 192 source generation');
                        } finally {
                          for(const grant of fixtureGrants193)await db.roleGrant.updateMany({where:{id:grant.id,revokedAt:null},
                            data:{revokedAt:new Date(),revokedBy:fixtureUser}});
                        }
                      }
                    }finally{
                      for(const [k,v] of Object.entries(restore192)) { if(v===undefined)delete process.env[k];else process.env[k]=v; }
                    }
                  });

                  if(process.env['RUN_NATIVE_UNCORRECTED_DIFFERENCES_BROWSER']==='1'){
                    await new Promise<void>((done,reject)=>{
                      const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                        env:{...process.env,NATIVE_UNCORRECTED_DIFFERENCES_ORIGIN:differencesOrigin,
                          NATIVE_UNCORRECTED_DIFFERENCES_ENGAGEMENT_ID:engagementId,
                          NATIVE_UNCORRECTED_DIFFERENCES_PREPARER_COOKIE:pbcAuth.cookie,
                          NATIVE_UNCORRECTED_DIFFERENCES_REVIEWER_COOKIE:planAuth.cookie,
                          NATIVE_UNCORRECTED_DIFFERENCES_PARTNER_COOKIE:differencePartnerAuth.cookie},stdio:'inherit',
                      });
                      child.once('error',reject);
                      child.once('exit',code=>code===0?done():reject(new Error('Native uncorrected differences browser verification failed.')));
                    });
                  }
                }
              } finally {
                for(const grant of grants) await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
              await failure(await readWrite(root),403,'scope.denied');
            });

            if(process.env['RUN_NATIVE_MANUAL_RESULTS_BROWSER']==='1') {
              const browserDefinition=(await ok(await resultCall())).items.find((row:{code:string})=>row.code==='MANUAL-BROWSER-159');
              assert.ok(browserDefinition?.definitionId,'Run 159 browser prerequisite to create a distinct applicable procedure');
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_MANUAL_RESULTS_ORIGIN:pbcOrigin,NATIVE_MANUAL_RESULTS_ENGAGEMENT_ID:engagementId,
                    NATIVE_MANUAL_RESULTS_PROCEDURE_CODE:browserDefinition.code,NATIVE_MANUAL_RESULTS_DEFINITION_ID:browserDefinition.definitionId,
                    NATIVE_MANUAL_RESULTS_PREPARER_COOKIE:pbcAuth.cookie.split(';')[0],
                    NATIVE_MANUAL_RESULTS_REVIEWER_COOKIE:planAuth.cookie.split(';')[0]},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native manual results browser verification failed.')));
              });
            }
            assert.ok(basis160.assessed.result.resultId);
          } finally {
            for(const cap of grants160) await db.roleGrant.update({where:{id:cap.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
        });

        // Native qualitative (not quantitative FSLI) risk; scoped staff, independent Partner and ranked owner.
        await withPbcDraftListener(async riskOrigin => {
          const partner172 = randomUUID();
          const partnerName172 = 'Synthetic qualitative risk Partner';
          await db.user.create({data:{id:partner172,email:'synthetic-risk-partner-172@example.test',
            displayName:partnerName172,role:'APPROVER'}});
          await db.membership.create({data:{...pbcScope,userId:partner172,role:'APPROVER'}});
          await db.practiceStaffGradeAssignment.create({data:{firmId,userId:partner172,grade:'ENGAGEMENT_PARTNER',
            effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser}});
          const partnerAuth172=await issuePbcStaff(partner172);
          const root='/api/ui/engagements/'+engagementId+'/qualitative-risks';
          const original='/api/ui/engagements/'+engagementId+'/audit-plan/risks';
          const direct=(id:string,action:'band'|'owner'|'partner-review')=>'/api/ui/risks/'+id+'/'+action;
          const call172=(path:string,auth:Record<string,string>=pbcReviewerAuth,body?:object,xsrf=true)=>
            fetch(riskOrigin+path,{method:body===undefined?'GET':'POST',
              headers:{cookie:auth.cookie!,...(body===undefined?{}:{'content-type':'application/json',
                ...(xsrf?{'x-xsrf-token':auth['x-xsrf-token']!}:{})})},...(body===undefined?{}:{body:JSON.stringify(body)})});
          const createFields={area:'Synthetic audit cash area',assertion:'Completeness',
            description:'Synthetic qualitative risk 172 direct',drivers:'Synthetic manually described risk drivers',
            significance:'SIGNIFICANT',response:'Independently inspect synthetic receipts against acknowledgements.'};
          const request=(action:'CREATE'|'BAND'|'PARTNER_REVIEW'|'OWNER',expectedRevision:string,
            fields:object,riskId:string|null=null)=>({requestId:randomUUID(),riskId,action,expectedRevision,fields});
          const first=request('CREATE','0',createFields);
          await failure(await call172(root+'/preview',pbcReviewerAuth,first),403,'scope.denied');
          const initial=await db.nativeQualitativeRiskEvent.count({where:pbcScope});
          const { qualitativeRiskPlanDigest } = await import('../../../packages/server/src/modules/fieldwork/public.js');
          const planningDigest = () => qualitativeRiskPlanDigest(db, pbcScope);
          const beforeRisk = await planningDigest();
          const grantSpecs=[
            ...[pbcReviewerId,planManagerId].flatMap(userId=>['RISK_MANAGE','NATIVE_QUALITATIVE_RISK_PREPARE'].map(capability=>({userId,capability}))),
            ...['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','RISK_PARTNER_CLEAR','NATIVE_QUALITATIVE_RISK_APPROVE']
              .map(capability=>({userId:partner172,capability})),
          ];
          const grants=await Promise.all(grantSpecs.map(data=>db.roleGrant.create({data:{...pbcScope,...data,grantedBy:fixtureUser}})));
          const preview=(input:ReturnType<typeof request>,auth:Record<string,string>=pbcReviewerAuth)=>call172(root+'/preview',auth,input).then(ok);
          const command=(input:ReturnType<typeof request>,proof:{requestHash:string;reviewBasis:string})=>({
            ...input.fields,requestId:input.requestId,expectedRevision:input.expectedRevision,
            reviewed:true,expectedRequestHash:proof.requestHash,reviewBasis:proof.reviewBasis,
          });
          const receipt=(input:ReturnType<typeof request>,proof:{requestHash:string},auth:Record<string,string>=pbcReviewerAuth)=>
            call172(root+'/receipts/'+input.requestId+'?requestHash='+proof.requestHash,auth).then(ok);
          try {
            const initialState=await ok(await call172(root));
            assert.equal(initialState.nativeQualitativeRisk,true);
            assert.equal(initialState.canCreate,true);
            assert.ok(initialState.owners.some((owner:{userId:string;grade:string;rank:number})=>
              owner.userId===planManagerId && owner.grade==='AUDIT_MANAGER' && owner.rank===3));
            const firstProof=await preview(first);
            assert.deepEqual([firstProof.nativeQualitativeRisk,firstProof.engagementId,firstProof.action,firstProof.expectedRevision,firstProof.canProceed],
              [true,engagementId,'CREATE','0',true]);
            assert.match(firstProof.reviewBasis,/^[a-f0-9]{64}$/);
            assert.match(firstProof.requestHash,/^[a-f0-9]{64}$/);
            assert.equal((await call172(original,pbcReviewerAuth,command(first,firstProof),false)).status,403);
            await failure(await call172(original,pbcReviewerAuth,createFields),400,'request.invalid');
            await failure(await call172(original,pbcReviewerAuth,{...command(first,firstProof),reviewBasis:'0'.repeat(64)}),409,'revision.stale');
            const accepted=(await ok(await call172(original,pbcReviewerAuth,command(first,firstProof)))).value;
            assert.deepEqual([accepted.area,accepted.assertion,accepted.significanceDecision,accepted.severity,accepted.status],
              [createFields.area,createFields.assertion,'SIGNIFICANT','Significant','IDENTIFIED']);
            const riskId=String(accepted.riskId);
            assert.match(riskId,/^[a-f0-9-]{36}$/);
            const identified = await planningDigest();
            assert.match(identified ?? '', /^[a-f0-9]{64}$/);
            assert.notEqual(identified, beforeRisk);
            assert.deepEqual((await ok(await call172(original,pbcReviewerAuth,command(first,firstProof)))).value,accepted);
            assert.equal(await planningDigest(), identified);
            const recovered=await receipt(first,firstProof);
            assert.equal(recovered.found,true);
            assert.deepEqual([recovered.receipt.action,recovered.receipt.riskId,recovered.receipt.actorUserId,recovered.receipt.revision],
              ['CREATE',riskId,pbcReviewerId,'1']);
            assert.deepEqual(await receipt(first,firstProof,planAuth),{found:false,receipt:null});
            await failure(await call172(original,pbcReviewerAuth,{...command(first,firstProof),description:'Changed synthetic risk payload'}),409,'idempotency.conflict');
            const bandFields={likelihood:1,magnitude:1,fraud:false,rationale:'Significance still routes the risk as RED.',criticalEstimate:false};
            const band=request('BAND','1',bandFields,riskId);
            await failure(await call172(root+'/preview',pbcReviewerAuth,{...band,fields:{...bandFields,likelihood:4}}),400,'request.invalid');
            const bandProof=await preview(band);
            const bandId=(await ok(await call172(direct(riskId,'band'),pbcReviewerAuth,command(band,bandProof)))).value;
            const assessed = await planningDigest();
            assert.notEqual(assessed, identified);
            const ownerFields={ownerUserId:partner172};
            const beforeClear=request('OWNER','2',ownerFields,riskId);
            await failure(await call172(root+'/preview',planAuth,beforeClear),409,'gate.blocked');
            const clearance=request('PARTNER_REVIEW','2',{note:'Synthetic independent qualitative risk clearance.'},riskId);
            await failure(await call172(root+'/preview',planAuth,clearance),403,'scope.denied');
            const clearanceProof=await preview(clearance,partnerAuth172);
            const clearanceId=(await ok(await call172(direct(riskId,'partner-review'),partnerAuth172,command(clearance,clearanceProof)))).value;
            const cleared = await planningDigest();
            assert.notEqual(cleared, assessed);
            const owner=request('OWNER','3',ownerFields,riskId);
            await failure(await call172(root+'/preview',pbcAuth,owner),403,'scope.denied');
            await failure(await call172(root+'/preview',planAuth,{...owner,fields:{ownerUserId:pbcPreparerId}}),409,'gate.blocked');
            const ownerProof=await preview(owner,planAuth);
            const holder=await db.engagementHold.create({data:{id:randomUUID(),...pbcScope,kind:'PROFESSIONAL',
              reason:'Synthetic qualitative risk hold',createdAt:new Date()}});
            try { await failure(await call172(direct(riskId,'owner'),planAuth,command(owner,ownerProof)),409,'gate.blocked'); }
            finally { await db.engagementHold.update({where:{id:holder.id},data:{releasedAt:new Date()}}); }
            assert.equal(await planningDigest(), cleared);
            const currentOwnerProof=await preview(owner,planAuth);
            const ownerId=(await ok(await call172(direct(riskId,'owner'),planAuth,command(owner,currentOwnerProof)))).value;
            assert.notEqual(await planningDigest(), cleared);
            assert.equal(await qualitativeRiskPlanDigest(db, { ...pbcScope, engagementId: randomUUID() }), null);
            const final=await ok(await call172(root,planAuth));
            const row=final.items.find((item:{riskId:string})=>item.riskId===riskId);
            assert.ok(row);
            assert.deepEqual([row.revision,row.assessment.id,row.assessment.band,row.clearance.id,
              row.clearance.partnerUserId,row.owner.id,row.owner.ownerUserId,row.owner.rank],
              ['4',bandId,'RED',clearanceId,partner172,ownerId,partner172,4]);
            const persisted=await db.nativeQualitativeRiskEvent.findMany({where:{...pbcScope,riskId},orderBy:{revision:'asc'}});
            assert.deepEqual(persisted.map(v=>[v.action,v.revision,v.previousId]),
              [['CREATE',1n,null],['BAND',2n,persisted[0]!.id],['PARTNER_REVIEW',3n,bandId],['OWNER',4n,clearanceId]]);
            assert.deepEqual(persisted.slice(1).map(v=>v.id),[bandId,clearanceId,ownerId]);
            assert.equal(await db.nativeQualitativeRiskEvent.count({where:pbcScope}),initial+4);
            if(process.env['RUN_NATIVE_QUALITATIVE_RISK_BROWSER']==='1') {
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_QUALITATIVE_RISK_ORIGIN:riskOrigin,NATIVE_QUALITATIVE_RISK_ENGAGEMENT_ID:engagementId,
                    NATIVE_QUALITATIVE_RISK_AUTHOR_COOKIE:planAuth.cookie.split(';')[0],
                    NATIVE_QUALITATIVE_RISK_PARTNER_COOKIE:partnerAuth172.cookie.split(';')[0],
                    NATIVE_QUALITATIVE_RISK_OWNER_USER_ID:partner172,NATIVE_QUALITATIVE_RISK_OWNER_NAME:partnerName172},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native qualitative risk browser verification failed.')));
              });
            }
          } finally {
            for(const grant of grants) await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await failure(await call172(root+'/preview',pbcReviewerAuth,{...first,requestId:randomUUID()}),403,'scope.denied');
        });

        await withPbcDraftListener(async pbcOrigin => {
        const templateBase = '/api/ui/practice/workflow-templates';
        const planBase = '/api/ui/engagements/' + engagementId + '/task-plan';
        const call = (path: string, credentials: Record<string, string>, body?: object) => fetch(pbcOrigin + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { ...credentials, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const valueOf = async (response: Response) => (await ok(response)).value;
        const templateRevisionId = await valueOf(await call(templateBase + '/drafts', templateAuthor, {
          name: 'Native single deferred PBC plan', serviceRoute: 'FinancialStatementAudit', steps: [{
            stableKey: 'tb-request', title: 'Request retained trial balance', instructions: 'Use exact PBC owners.',
            phase: 'CLIENT_ONBOARDING', suggestedStaffingLevel: null, requiredTask: true,
            sortOrder: 1, dueDateOffsetDays: 0, dependsOnStepKeys: [], evidenceRequirements: [],
            pbcDefinition: { objective: 'Request trial balance without delivery.', entityScope: 'FinancialStatementAudit',
              area: 'General ledger', requestedFormat: 'XLSX', confidentiality: 'Internal',
              acceptanceCriteria: 'Agrees to the trial balance control totals.' },
          }],
        }));
        const template = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: templateRevisionId, firmId } });
        const revPath = templateBase + '/' + template.templateId + '/revisions/' + templateRevisionId;
        await ok(await call(revPath + '/review', templatePublisher, { expectedRevision: 1, rationale: 'Independently review the PBC step.' }));
        await ok(await call(revPath + '/publish', templatePublisher, { expectedRevision: 2, rationale: 'Publish the typed PBC step.' }));
        const selection = { stepKey: 'tb-request', clientOwnerUserId: liaison.id, firmOwnerUserId: planManagerId,
          reviewerUserId: pbcReviewerId };
        const plan = { templateRevisionId, owners: [{ stepKey: 'tb-request', assigneeUserId: pbcPreparerId }],
          pbcOwners: [selection], evidenceSelections: [], deferPbcDrafts: true };
        const beforeDrafts = await db.nativePbcDraft.count({ where: pbcScope });
        const beforeCommunications = await db.nativePbcDraftCommunication.count({ where: pbcScope });
        const notDeferred = await valueOf(await call(planBase + '/preview', planAuth, { ...plan, deferPbcDrafts: false }));
        assert.equal(notDeferred.canExecute, false, 'No implicit request creation or delivery');
        const noAssignee = await valueOf(await call(planBase + '/preview', planAuth, { ...plan, owners: [] }));
        assert.equal(noAssignee.canExecute, false, 'The manager must explicitly select an eligible assignee');
        await failure(await call(planBase + '/preview', pbcAuth, plan), 403, 'scope.denied');
        await failure(await call(planBase + '/preview', planAuth, { ...plan,
          pbcOwners: [{ ...selection, clientOwnerUserId: randomUUID() }] }), 403, 'scope.denied');
        const beforePlan = await valueOf(await call(planBase + '/preview', planAuth, plan));
        assert.equal(beforePlan.milestonePlanId, milestone.id);
        assert.equal(beforePlan.canExecute, true);
        assert.equal(beforePlan.steps.length, 1);
        const assertSeats = (step: { pbc: Record<string, unknown>; selectedAssigneeUserId: string }) => {
          assert.equal(step.selectedAssigneeUserId, pbcPreparerId);
          assert.deepEqual([step.pbc.clientOwnerUserId, step.pbc.firmOwnerUserId, step.pbc.reviewerUserId,
            step.pbc.pbcRequestId, step.pbc.periodStart, step.pbc.periodEnd],
          [liaison.id, planManagerId, pbcReviewerId, null, '2026-01-01', '2026-12-31']);
          assert.equal(step.pbc.state, 'READY_DRAFT');
        };
        assertSeats(beforePlan.steps[0]);
        const execute = { ...plan, expectedPreviewDigest: beforePlan.previewDigest, idempotencyKey: randomUUID() };
        const completedPlan = await valueOf(await call(planBase + '/execute', planAuth, execute));
        assert.equal(completedPlan.taskCount, 1);
        assert.deepEqual(completedPlan.pbcDrafts, []);
        assert.deepEqual(await ok(await call(planBase + '/receipts/' + execute.idempotencyKey, planAuth)),
          { ...completedPlan, replayed: true });
        assert.deepEqual(await valueOf(await call(planBase + '/execute', planAuth, execute)),
          { ...completedPlan, replayed: true });
        await failure(await call(planBase + '/execute', planAuth, { ...execute, pbcOwners: [] }), 409, 'idempotency.conflict');
        const retainedTaskId = completedPlan.taskIds[0];
        const tasksPath = '/api/ui/engagements/' + engagementId + '/workflow/tasks/' + retainedTaskId;
        const taskRows = '/api/ui/engagements/' + engagementId + '/workflow/tasks';
        for (const route of [taskRows, taskRows + '?taskId=' + retainedTaskId]) {
          const view = await ok(await call(route, pbcAuth));
          const row = view.tasks.find((item: { id: string }) => item.id === retainedTaskId);
          assert.deepEqual([row.status, row.pendingPbc, row.unmetEvidencePrerequisites, row.canComplete],
            ['IN_PROGRESS', true, 1, false]);
        }
        const queue = await ok(await call('/api/ui/work/tasks?view=TEAM&engagementFilterId=' + engagementId, planAuth));
        assert.ok(simulatedRequiredTaskId);
        const simulatedRequiredRow = queue.tasks.find((row: { taskId: string }) => row.taskId === simulatedRequiredTaskId);
        assert.ok(simulatedRequiredRow, 'A withdrawn simulation cannot remove the still-required task or hide the team queue');
        assert.deepEqual([simulatedRequiredRow.requiredTask, simulatedRequiredRow.taskStatus,
          simulatedRequiredRow.applicabilityCondition, simulatedRequiredRow.pbcRequestId], [true, 'IN_PROGRESS', null, null]);
        const retainedRow = queue.tasks.find((row: { taskId: string }) => row.taskId === retainedTaskId);
        assert.deepEqual([retainedRow.unmetEvidencePrerequisites, retainedRow.canComplete], [1, false]);
        await assert.rejects(db.workTask.update({ where: { id: retainedTaskId },
          data: { status: 'COMPLETED', completedAt: new Date() } }), /Deferred PBC task needs authoritative accepted evidence/);
        const dependency = await ok(await call(tasksPath + '/dependencies', pbcAuth));
        await failure(await call(tasksPath + '/complete', pbcAuth, { expectedRevision: dependency.taskRevision }),
          400, 'gate.blocked');
        const afterPlan = await valueOf(await call(planBase + '/preview', planAuth, plan));
        assert.equal(afterPlan.alreadyInstantiated, true);
        assert.equal(afterPlan.canExecute, false);
        assert.equal(afterPlan.steps[0].existingTaskId, retainedTaskId);
        assertSeats(afterPlan.steps[0]);
        assert.equal(await db.nativePbcDraft.count({ where: pbcScope }), beforeDrafts);
        assert.equal(await db.nativePbcDraftCommunication.count({ where: pbcScope }), beforeCommunications);
        assert.equal(await db.retainedPbcRequest.count({ where: pbcScope }), beforeRetained);
        if (process.env.RUN_DEFERRED_PBC_BROWSER === '1') {
          const freshRevision = await valueOf(await call(templateBase + '/drafts', templateAuthor, {
            name: 'Browser evidence deferral checklist', serviceRoute: 'FinancialStatementAudit', steps: [{
              stableKey: 'tb-browser', title: 'Retain browser evidence request task', instructions: 'Keep delivery deferred.',
              phase: 'CLIENT_ONBOARDING', suggestedStaffingLevel: null, requiredTask: true,
              sortOrder: 1, dueDateOffsetDays: 0, dependsOnStepKeys: [], evidenceRequirements: [],
              pbcDefinition: { objective: 'Retain browser evidence request without delivery.', entityScope: 'FinancialStatementAudit',
                area: 'General ledger', requestedFormat: 'XLSX', confidentiality: 'Internal',
                acceptanceCriteria: 'Matches the named trial balance.' },
            }],
          }));
          const freshTemplate = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: freshRevision, firmId } });
          const freshPath = templateBase + '/' + freshTemplate.templateId + '/revisions/' + freshRevision;
          await ok(await call(freshPath + '/review', templatePublisher, { expectedRevision: 1, rationale: 'Review the fresh browser plan.' }));
          await ok(await call(freshPath + '/publish', templatePublisher, { expectedRevision: 2, rationale: 'Publish the fresh browser plan.' }));
          const freshInput = { ...plan, templateRevisionId: freshRevision,
            owners: [{ stepKey: 'tb-browser', assigneeUserId: pbcPreparerId }],
            pbcOwners: [{ ...selection, stepKey: 'tb-browser' }] };
          const beforeBrowser = await valueOf(await call(planBase + '/preview', planAuth, freshInput));
          assert.equal(beforeBrowser.alreadyInstantiated, false);
          assert.equal(beforeBrowser.canExecute, true);
          const principal = planAuth.cookie.split(';')[0];
          assert.match(principal, /^auditsphere_session=.+$/);
          await new Promise<void>((done, reject) => {
            const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
              'scripts/parity/visual.config.ts'], {
                env: { ...process.env, DEFERRED_PBC_ORIGIN: pbcOrigin, DEFERRED_PBC_MANAGER_COOKIE: principal,
                  DEFERRED_PBC_ENGAGEMENT_ID: engagementId, DEFERRED_PBC_TEMPLATE_REVISION_ID: freshRevision,
                  DEFERRED_PBC_CLIENT_OWNER_ID: liaison.id, DEFERRED_PBC_REVIEWER_ID: pbcReviewerId,
                  DEFERRED_PBC_ASSIGNEE_ID: pbcPreparerId, DEFERRED_PBC_ASSIGNEE_COOKIE: pbcAuth.cookie.split(';')[0],
                  },
                stdio: 'inherit',
              });
            child.once('error', reject);
            child.once('exit', (code, signal) => code === 0 ? done() :
              reject(new Error(`Deferred PBC browser verification failed (${code ?? signal})`)));
          });
          const afterBrowser = await valueOf(await call(planBase + '/preview', planAuth, freshInput));
          assert.equal(afterBrowser.alreadyInstantiated, true);
          assert.ok(afterBrowser.steps[0].existingTaskId);
          assert.notEqual(afterBrowser.steps[0].existingTaskId, retainedTaskId);
          const linked = process.env.RUN_LINKED_PBC_BROWSER === '1';
          if (linked) {
            assert.equal(afterBrowser.steps[0].pbc.state, 'LINKED');
            assert.equal(afterBrowser.steps[0].pbc.pbcRequestState, 'DRAFT');
            assert.ok(afterBrowser.steps[0].pbc.pbcRequestId);
          } else assert.equal(afterBrowser.steps[0].pbc.pbcRequestId, null);
          assert.equal(await db.workflowTaskPlanReceipt.count({ where: { ...pbcScope, templateRevisionId: freshRevision } }), 1);
          assert.equal(await db.nativePbcDraft.count({ where: pbcScope }), beforeDrafts + Number(linked));
          assert.equal(await db.nativePbcDraftCommunication.count({ where: pbcScope }), beforeCommunications + Number(linked));
          assert.equal(await db.retainedPbcRequest.count({ where: pbcScope }), beforeRetained);
        }
        // 113: use a fresh reviewed digest to link precisely one existing deferred task to an unsent draft.
        const pendingLinkPlan = { templateRevisionId, pbcOwners: [selection] };
        const reviewedLink = await valueOf(await call(planBase + '/preview', planAuth, pendingLinkPlan));
        assert.equal(reviewedLink.steps[0].existingTaskId, retainedTaskId);
        assert.equal(reviewedLink.steps[0].pbc.state, 'READY_DRAFT');
        assert.equal(reviewedLink.canCreatePbcDrafts, true);
        const linkPath = planBase + '/pbc-drafts';
        const linkCommand = { ...pendingLinkPlan, expectedPreviewDigest: reviewedLink.previewDigest };
        const planLinkWhere = { ...pbcScope, receiptId: completedPlan.receiptId };
        const taskBeforeLink = await db.workflowTaskBinding.findFirstOrThrow({ where: { ...pbcScope, workTaskId: retainedTaskId } });
        const commercialBeforeLink = await db.commercialNotification.count({ where: { firmId } });
        const draftsBeforeLink = await db.nativePbcDraft.count({ where: pbcScope });
        const communicationBeforeLink = await db.nativePbcDraftCommunication.count({ where: pbcScope });
        await failure(await call(linkPath, { cookie: planAuth.cookie }, linkCommand), 403, 'csrf.invalid');
        await failure(await call(linkPath, pbcAuth, linkCommand), 403, 'scope.denied');
        await failure(await call(linkPath, planAuth, { ...linkCommand, expectedPreviewDigest: 'f'.repeat(64) }), 409, 'revision.stale');
        assert.equal(await db.workflowTaskPlanPbcDraftLink.count({ where: planLinkWhere }), 0);
        // Simulate release after review. A captured preview must never authorize a later draft.
        const checkClosedRequest = async (previewPath: string, input: object, command: object) => {
          const original = await db.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { state: true } });
          const effects = () => Promise.all([
            db.workflowTaskPlanPbcDraftLink.count({ where: pbcScope }),
            db.workflowTaskActivity.count({ where: pbcScope }),
            db.nativePbcDraft.count({ where: pbcScope }),
            db.nativePbcDraftCommunication.count({ where: pbcScope }),
            db.outboundMessage.count({ where: { engagementId } }),
            db.outboxEvent.count({ where: pbcScope }),
          ]);
          const before = await effects();
          try {
            for (const state of ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY']) {
              await db.engagement.update({ where: { id: engagementId }, data: { state } });
              await failure(await call(previewPath, planAuth, input), 409, 'gate.blocked');
              await failure(await call(linkPath, planAuth, command), 409, 'gate.blocked');
              assert.deepEqual(await effects(), before);
            }
          } finally {
            await changeClosedFile(db, tx => tx.engagement.update({ where: { id: engagementId }, data: original }));
          }
        };
        await checkClosedRequest(planBase + '/preview', pendingLinkPlan, linkCommand);
        const contenders = await Promise.all([call(linkPath, planAuth, linkCommand), call(linkPath, planAuth, linkCommand)]);
        assert.deepEqual(contenders.map(response => response.status).sort(), [200, 409]);
        await failure(contenders.find(response => response.status === 409)!, 409, 'revision.stale');
        const linkedReceipt = await valueOf(contenders.find(response => response.status === 200)!);
        assert.equal(linkedReceipt.receiptId, completedPlan.receiptId);
        assert.deepEqual(linkedReceipt.taskIds, [retainedTaskId]);
        assert.equal(linkedReceipt.pbcDrafts.length, 1);
        const publicLink = linkedReceipt.pbcDrafts[0];
        assert.deepEqual([publicLink.stepKey, publicLink.templateStepId, publicLink.taskId],
          ['tb-request', reviewedLink.steps[0].templateStepId, retainedTaskId]);
        const retainedLink = await db.workflowTaskPlanPbcDraftLink.findFirstOrThrow({ where: planLinkWhere });
        assert.deepEqual([retainedLink.nativePbcDraftId, retainedLink.workTaskId, retainedLink.workflowTaskBindingId,
          retainedLink.actorUserId, retainedLink.previousTaskRevision, retainedLink.taskRevision],
        [publicLink.pbcRequestId, retainedTaskId, taskBeforeLink.id, planManagerId, taskBeforeLink.revision, taskBeforeLink.revision + 1n]);
        const retainedDraft = await db.nativePbcDraft.findUniqueOrThrow({ where: { id: retainedLink.nativePbcDraftId } });
        assert.deepEqual([retainedDraft.planLinkId, retainedDraft.state, retainedDraft.revision, retainedDraft.clientMembershipId,
          retainedDraft.clientOwnerUserId, retainedDraft.firmOwnerUserId, retainedDraft.reviewerUserId],
        [retainedLink.id, 'DRAFT', 1n, current.id, liaison.id, planManagerId, pbcReviewerId]);
        // A plan-only draft without a matching link must roll back its origin communication, too.
        await assert.rejects(db.nativePbcDraft.create({
          data: { ...retainedDraft, id: randomUUID(), requestId: randomUUID(), planLinkId: randomUUID() },
        }), /foreign key|NativePbcDraft_exact_plan_link_fkey/i);
        const requested = await db.nativePbcDraftCommunication.findUniqueOrThrow({ where: { draftId: retainedDraft.id } });
        assert.deepEqual([requested.kind, requested.revision, requested.authorUserId], ['REQUEST', 1n, planManagerId]);
        const activity = await db.workflowTaskActivity.findUniqueOrThrow({ where: { id: retainedLink.activityId } });
        assert.deepEqual([activity.kind, activity.workTaskId, activity.taskRevision],
          ['TASK_PBC_DRAFT_LINKED', retainedTaskId, taskBeforeLink.revision + 1n]);
        const linkedPreview = await valueOf(await call(planBase + '/preview', planAuth, pendingLinkPlan));
        assert.equal(linkedPreview.canCreatePbcDrafts, false);
        assert.equal(linkedPreview.steps[0].pbc.state, 'LINKED');
        assert.equal(linkedPreview.steps[0].pbc.pbcRequestId, retainedDraft.id);
        assert.equal(linkedPreview.steps[0].pbc.pbcRequestState, 'DRAFT');
        await failure(await call(linkPath, planAuth, linkCommand), 409, 'revision.stale');
        assert.deepEqual(await valueOf(await call(linkPath, planAuth, {
          ...linkCommand, expectedPreviewDigest: linkedPreview.previewDigest,
        })), { ...linkedReceipt, replayed: true });
        assert.deepEqual(await ok(await call(planBase + '/receipts/' + execute.idempotencyKey, planAuth)),
          { ...linkedReceipt, replayed: true });
        await failure(await call(tasksPath + '/complete', pbcAuth, { expectedRevision: Number(retainedLink.taskRevision) }),
          400, 'gate.blocked');
        assert.equal(await db.workflowTaskPlanPbcDraftLink.count({ where: planLinkWhere }), 1);
        await assert.rejects(db.workflowTaskPlanPbcDraftLink.update({ where: { id: retainedLink.id }, data: { taskRevision: 99n } }),
          /immutable|append.only/i);
        assert.equal(await db.nativePbcDraft.count({ where: pbcScope }), draftsBeforeLink + 1);
        assert.equal(await db.nativePbcDraftCommunication.count({ where: pbcScope }), communicationBeforeLink + 1);
        assert.equal(await db.retainedPbcRequest.count({ where: pbcScope }), beforeRetained);
        assert.equal(await db.commercialNotification.count({ where: { firmId } }), commercialBeforeLink);

        // 155: exact scoped activities, explicit omission of unsupported sources, stable UTC cursor.
        {
          const activityGet=(query='',auth:{cookie:string}|null=planAuth,target=engagementId)=>
            fetch(pbcOrigin+'/api/ui/engagements/'+target+'/activity'+query,
              {headers:auth?{cookie:auth.cookie}:{}});
          assert.equal((await activityGet('',null)).status,401);
          await failure(await activityGet(),403,'scope.denied');
          const externalActivityGrant=await db.roleGrant.create({data:{...pbcScope,userId:planManagerId,
            capability:'EXTERNAL_COMMUNICATION_READ',grantedBy:fixtureUser}});
          try {
            await failure(await activityGet('',pbcAuth),403,'scope.denied');
            await failure(await activityGet('',planAuth,randomUUID()),403,'scope.denied');
            await failure(await activityGet('',planAuth,engagement),403,'scope.denied');
            await failure(await activityGet('?pageSize=101'),400,'activity.cursor-invalid');
            await failure(await activityGet('?afterSource=3'),400,'activity.cursor-invalid');
            await failure(await activityGet('?from=2000-01-01&to=2000-04-01'),400,'activity.range-invalid');
            const firstDispatch=await db.correspondenceDispatchRecord.findUniqueOrThrow({where:{id:dispatchId}});
            const at=new Date();
            const privateRef='Private synthetic activity reference 155';
            const syntheticActivityRoutingId=randomUUID(), excludedActivityRoutingId=randomUUID();
            const activityRouting={...firstDispatch,documentType:'DOCUMENT_REGISTER',documentReference:privateRef,
              documentSha256:createHash('sha256').update(privateRef).digest('hex')};
            await db.correspondenceDispatchRecord.create({data:{...activityRouting,id:syntheticActivityRoutingId,
              engagementId,dispatchedAt:at}});
            const nativeActivity=await ok(await activityGet('?pageSize=100'));
            assert.deepEqual([nativeActivity.engagementId,nativeActivity.nativeActivityOnly,nativeActivity.supportedSources],
              [engagementId,true,[3,6,7]]);
            assert.ok(nativeActivity.items.every((row:{source:number})=>[3,6,7].includes(row.source)));
            const taskActivity=nativeActivity.items.find((row:{id:string})=>row.id===activity.id);
            const routingActivity=nativeActivity.items.find((row:{id:string})=>row.id===syntheticActivityRoutingId);
            const voucherActivity=nativeActivity.items.find((row:{id:string})=>row.id===voucherEmail.id);
            assert.deepEqual([taskActivity.source,taskActivity.kind,taskActivity.actorUserId,taskActivity.sourceHref],
              [3,activity.kind,activity.actorUserId,'/app/work']);
            assert.deepEqual([routingActivity.source,routingActivity.kind,routingActivity.currentStatus,routingActivity.sourceHref],
              [6,'CORRESPONDENCE_RECORDED','RECORDED','/app/engagements/'+engagementId+'/completion']);
            assert.deepEqual([voucherActivity.source,voucherActivity.kind,voucherActivity.actorUserId,voucherActivity.sourceHref],
              [7,'PAYMENT_VOUCHER',null,'/app/engagements/'+engagementId+'/completion']);
            assert.ok(!JSON.stringify(nativeActivity).includes(privateRef));
            assert.ok(!JSON.stringify(nativeActivity).includes(voucherEmail.body));
            const small=await ok(await activityGet('?pageSize=1'));
            assert.equal(small.items.length,1);
            assert.equal(small.hasMore,true);
            assert.deepEqual(small.items[0],nativeActivity.items[0]);
            assert.deepEqual(small.nextCursor,{atUtc:small.items[0].atUtc,source:small.items[0].source,id:small.items[0].id});
            const newerAt=new Date(Date.parse(small.snapshotAtUtc)+1000);
            await db.correspondenceDispatchRecord.create({data:{...activityRouting,id:excludedActivityRoutingId,
              engagementId,dispatchedAt:newerAt}});
            const cursorQuery=new URLSearchParams({from:small.from,to:small.to,pageSize:'100',snapshotAtUtc:small.snapshotAtUtc,
              afterAtUtc:small.nextCursor.atUtc,afterSource:String(small.nextCursor.source),afterId:small.nextCursor.id});
            const continuation=await ok(await activityGet('?'+cursorQuery));
            assert.equal(continuation.snapshotAtUtc,small.snapshotAtUtc);
            assert.deepEqual(continuation.items,nativeActivity.items.slice(1));
            assert.ok(!continuation.items.some((row:{id:string})=>row.id===excludedActivityRoutingId));
            if(process.env['RUN_NATIVE_ACTIVITY_BROWSER']==='1') {
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_ACTIVITY_FROM:nativeActivity.from,NATIVE_ACTIVITY_TO:nativeActivity.to,NATIVE_ACTIVITY_ORIGIN:pbcOrigin,NATIVE_ACTIVITY_ENGAGEMENT_ID:engagementId,
                    NATIVE_ACTIVITY_MANAGER_COOKIE:planAuth.cookie.split(';')[0],NATIVE_ACTIVITY_STAFF_COOKIE:pbcAuth.cookie.split(';')[0]},stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native activity browser verification failed.')));
              });
            }
          } finally {
            for(const grant of [externalActivityGrant])
              await db.roleGrant.update({where:{id:grant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          await failure(await activityGet(),403,'scope.denied');
        }

        // 156: real active FSA and verified native task, without projecting unimplemented phase gates.
        {
          const workflowGet=(auth:{cookie:string}|null=planAuth,target=engagementId)=>
            fetch(pbcOrigin+'/api/ui/engagements/'+target+'/workflow',{headers:auth?{cookie:auth.cookie}:{}});
          assert.equal((await workflowGet(null)).status,401);
          await failure(await workflowGet(planAuth,randomUUID()),403,'scope.denied');
          await failure(await workflowGet(planAuth,engagement),403,'scope.denied');
          await failure(await workflowGet(pbcAuth),403,'scope.denied');
          const retainedWork=await db.workTask.findUniqueOrThrow({where:{id:retainedTaskId}});
          const activeEngagement=await db.engagement.findUniqueOrThrow({where:{id:engagementId}});
          assert.deepEqual([retainedWork.firmId,retainedWork.clientId,retainedWork.engagementId],[firmId,clientId,engagementId]);
          // The dated item originates in the genuine reviewed plan, not a generated default or a milestone guess.
          const beforeStaffing = await ok(await workflowGet());
          assert.equal(beforeStaffing.auditContext.sourceMode, 'EXTERNAL_SOURCE');
          assert.equal(Object.hasOwn(beforeStaffing.auditContext, 'sourceIdentifier'), false);
          assert.equal(beforeStaffing.tasks.find((row:{id:string}) => row.id === retainedTaskId).staffedOwner, null);
          const workflowAssignment = await db.engagementStaffAssignment.create({ data: {
            ...pbcScope, id: randomUUID(), userId: pbcPreparerId, staffingLevel: 'STAFF_ASSOCIATE',
            membershipRole: 'PREPARER', assignedAt: new Date(), assignedByUserId: fixtureUser,
          } });
          const nativeWorkflow=await ok(await workflowGet());
          assert.deepEqual([nativeWorkflow.auditContext.periodStart, nativeWorkflow.auditContext.periodEnd,
            nativeWorkflow.auditContext.schedule.finalReport], ['2026-01-01','2026-12-31',milestone.finalReportDate.toISOString().slice(0,10)]);
          assert.deepEqual([nativeWorkflow.nativeActivePlanningOnly,nativeWorkflow.engagementId,nativeWorkflow.clientId,
            nativeWorkflow.serviceRoute,nativeWorkflow.canonicalStage,nativeWorkflow.canonicalIndex,nativeWorkflow.currentPhase,
            nativeWorkflow.canonicalLabel],[true,engagementId,clientId,activeEngagement.serviceRoute,
            activeEngagement.state,null,'AUDIT_PLANNING','Active audit planning']);
          for(const absent of ['phases','responsibleRole','responsibleUsers','nextActions','blockers','archive'])
            assert.equal(nativeWorkflow[absent],null,absent);
          const checkGate = async (view: typeof nativeWorkflow, command: string) => {
            const gates = await server.lifecycleGates(engagementId, planManagerId);
            const expected = gates.commands.find(gate => gate.command === command);
            assert.ok(expected);
            assert.deepEqual(view.evidenceGate, { command, unmet: expected.unmet.map(item => item.message) });
          };
          await checkGate(nativeWorkflow, 'START_FIELDWORK');
          assert.match(nativeWorkflow.evaluatedAtUtc,/Z$/);
          const task=nativeWorkflow.tasks.find((row:{id:string})=>row.id===retainedTaskId);
          assert.deepEqual(task,{id:retainedTaskId,title:retainedWork.title,staffedOwner:'Workflow Associate',status:retainedWork.status,
            dueDate:retainedWork.dueDate?.toISOString().slice(0,10)??null});
          assert.equal(nativeWorkflow.tasks.some((row:object)=>Object.hasOwn(row,'href')||Object.hasOwn(row,'assigneeUserId')),false);
          // A retained profile and an older plan cannot supply facts for another period.
          try {
            await db.engagement.update({ where: { id: engagementId }, data: { periodEnd: new Date('2026-12-30') } });
            await failure(await workflowGet(), 400, 'gate.blocked');
          } finally {
            await db.engagement.update({ where: { id: engagementId }, data: { periodEnd: activeEngagement.periodEnd } });
          }
          // Only the stored stage selects the current phase. A task never grants clearance.
          try {
            for (const [state, phase] of [
              ['FIELDWORK_EXECUTION', 'AUDIT_FIELDWORK'],
              ['MANAGERIAL_REVIEW', 'MANAGER_REVIEW'],
              ['PARTNER_APPROVAL', 'PARTNER_SIGNOFF'],
            ] as const) {
              await db.engagement.update({where:{id:engagementId},data:{state}});
              const view = await ok(await workflowGet());
              await checkGate(view, { FIELDWORK_EXECUTION: 'SUBMIT_FOR_REVIEW', MANAGERIAL_REVIEW: 'APPROVE_MANAGER_REVIEW',
                PARTNER_APPROVAL: 'AUTHORIZE_FINAL_REPORT' }[state]);
              assert.deepEqual([view.nativeActivePlanningOnly, view.canonicalStage, view.currentPhase,
                view.blockers, view.nextActions, view.phases], [false, state, phase, null, null, null]);
              await failure(await workflowGet(pbcAuth),403,'scope.denied');
            }
            await db.engagement.update({where:{id:engagementId},data:{state:'DELIVERABLE_RELEASE'}});
            await failure(await workflowGet(),400,'gate.blocked');
          } finally {
            await db.engagement.update({where:{id:engagementId},data:{state:activeEngagement.state}});
          }
          const workflowHold=await db.engagementHold.create({data:{id:randomUUID(),...pbcScope,kind:'PROFESSIONAL',
            reason:'Synthetic native workflow hold',createdAt:new Date()}});
          try { await failure(await workflowGet(),400,'gate.blocked'); }
          finally {await db.engagementHold.update({where:{id:workflowHold.id},data:{releasedAt:new Date()}});}
          await ok(await workflowGet());
          if(process.env['RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER']==='1') {
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                env:{...process.env,NATIVE_ENGAGEMENT_WORKFLOW_ORIGIN:pbcOrigin,NATIVE_ENGAGEMENT_WORKFLOW_ENGAGEMENT_ID:engagementId,
                  NATIVE_ENGAGEMENT_WORKFLOW_STAFF_COOKIE:planAuth.cookie.split(';')[0],
                  NATIVE_ENGAGEMENT_WORKFLOW_DENIED_COOKIE:pbcAuth.cookie.split(';')[0],
                  NATIVE_ENGAGEMENT_WORKFLOW_TASK_ID:retainedTaskId,NATIVE_ENGAGEMENT_WORKFLOW_TASK_TITLE:retainedWork.title},stdio:'inherit',
              });
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native workflow browser verification failed.')));
            });
          }
          await db.engagementStaffAssignment.update({ where: { id: workflowAssignment.id },
            data: { revokedAt: new Date(), revokedByUserId: fixtureUser } });
          const revokedWorkflow = await ok(await workflowGet());
          assert.equal(revokedWorkflow.tasks.find((row:{id:string}) => row.id === retainedTaskId).staffedOwner, null);
        }

        // 114: a separate real retained plan supports review and materialization
        // of one strictly pinned, unsent pack item. Keep the 113 path unchanged.
        const packKey = 'tb-pack';
        const packTitle = 'Request retained PBC pack schedule';
        const packDefinition = {
          objective: 'Request the pinned bank schedule without delivery.', entityScope: 'FinancialStatementAudit',
          area: 'Cash and bank', requestedFormat: 'PDF', controlTotals: 'Match the named account balances.',
          confidentiality: 'Confidential', acceptanceCriteria: 'Retain the complete approved bank schedule.',
        };
        const packRevision = await valueOf(await call(templateBase + '/drafts', templateAuthor, {
          name: 'Reviewed nonqueue native PBC pack', serviceRoute: 'FinancialStatementAudit', steps: [{
            stableKey: packKey, title: packTitle, instructions: 'Use the pinned unsent request only.',
            phase: 'CLIENT_ONBOARDING', suggestedStaffingLevel: null, requiredTask: true,
            sortOrder: 1, dueDateOffsetDays: 0, dependsOnStepKeys: [], evidenceRequirements: [], pbcDefinition: packDefinition,
          }],
        }));
        const packRevisionRow = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: packRevision, firmId } });
        const packRevisionPath = templateBase + '/' + packRevisionRow.templateId + '/revisions/' + packRevision;
        await ok(await call(packRevisionPath + '/review', templatePublisher, { expectedRevision: 1, rationale: 'Review the fixed nonqueue pack step.' }));
        await ok(await call(packRevisionPath + '/publish', templatePublisher, { expectedRevision: 2, rationale: 'Publish the independent single pack step.' }));
        const packOwners = [{ ...selection, stepKey: packKey }];
        const packPlan = { ...plan, templateRevisionId: packRevision, pbcOwners: packOwners,
          owners: [{ stepKey: packKey, assigneeUserId: pbcPreparerId }] };
        const packExecutionPreview = await valueOf(await call(planBase + '/preview', planAuth, packPlan));
        assert.equal(packExecutionPreview.canExecute, true);
        const packExecution = { ...packPlan, expectedPreviewDigest: packExecutionPreview.previewDigest, idempotencyKey: randomUUID() };
        const packReceipt = await valueOf(await call(planBase + '/execute', planAuth, packExecution));
        assert.equal(packReceipt.taskCount, 1);
        assert.deepEqual(packReceipt.pbcDrafts, []);
        const packTaskId = packReceipt.taskIds[0], packWhere = { ...pbcScope, receiptId: packReceipt.receiptId };
        const packBinding = await db.workflowTaskBinding.findFirstOrThrow({ where: { ...pbcScope, workTaskId: packTaskId } });
        const pendingPackPlan = await valueOf(await call(planBase + '/preview', planAuth, { templateRevisionId: packRevision, pbcOwners: packOwners }));
        const packStep = pendingPackPlan.steps[0];
        assert.equal(packStep.pbc.state, 'READY_DRAFT');
        assert.equal(packStep.existingTaskId, packTaskId);

        const packPath = planBase + '/pbc-pack/preview';
        const packBody = { templateRevisionId: packRevision, pbcOwners: packOwners,
          pack: { items: [{ stepKey: packKey }], queueForDelivery: false } };
        const queueBody = { ...packBody, pack: { ...packBody.pack, queueForDelivery: true } };
        const withPackItem = (override: Record<string, string>) => ({
          ...packBody, pack: { ...packBody.pack, items: [{ stepKey: packKey, ...override }] },
        });
        const mailBeforePack = await db.outboundMessage.count({ where: { engagementId } });
        const outboxBeforePack = await db.outboxEvent.count({ where: pbcScope });
        const externalBeforePack = await db.commercialNotification.count({ where: { firmId } });
        const draftsBeforePack = await db.nativePbcDraft.count({ where: pbcScope });
        const originsBeforePack = await db.nativePbcDraftCommunication.count({ where: pbcScope });

        await failure(await call(packPath, { cookie: planAuth.cookie }, packBody), 403, 'csrf.invalid');
        await failure(await call(packPath, pbcAuth, packBody), 403, 'scope.denied');
        await failure(await call(packPath, planAuth, queueBody), 400, 'workflow.plan-invalid');
        const packEdits: Record<string, string>[] = [{ dueDate: '2027-08-01' }, { objective: 'Do not accept an altered text.' }];
        for (const change of packEdits)
          await failure(await call(packPath, planAuth, withPackItem(change)), 400, 'workflow.plan-pbc-pack-unsupported');
        const packReview = await valueOf(await call(packPath, planAuth, packBody));
        assert.match(packReview.reviewDigest, /^[0-9a-f]{64}$/);
        assert.notEqual(packReview.reviewDigest, pendingPackPlan.previewDigest);
        assert.deepEqual(packReview, {
          engagementId, templateRevisionId: packRevision, templateVersion: packRevisionRow.version,
          reviewDigest: packReview.reviewDigest, queueForDelivery: false, items: [{
            stepKey: packKey, templateStepId: packStep.templateStepId, title: packTitle, definition: packDefinition,
            periodStart: '2026-01-01', periodEnd: '2026-12-31', dueDate: packStep.pbc.dueDate,
            clientOwnerUserId: liaison.id, firmOwnerUserId: planManagerId, reviewerUserId: pbcReviewerId, recipientEmail: null,
          }],
        });
        const packCommand = { ...packBody, expectedPreviewDigest: packReview.reviewDigest };
        await failure(await call(linkPath, { cookie: planAuth.cookie }, packCommand), 403, 'csrf.invalid');
        await failure(await call(linkPath, pbcAuth, packCommand), 403, 'scope.denied');
        await failure(await call(linkPath, planAuth, { ...queueBody, expectedPreviewDigest: packReview.reviewDigest }), 400, 'workflow.plan-invalid');
        await failure(await call(linkPath, planAuth, { ...packCommand, expectedPreviewDigest: pendingPackPlan.previewDigest }),
          409, 'revision.stale');
        await failure(await call(linkPath, planAuth, { ...withPackItem({ objective: 'Alter the reviewed request.' }),
          expectedPreviewDigest: packReview.reviewDigest }), 400, 'workflow.plan-pbc-pack-unsupported');
        assert.equal(await db.workflowTaskPlanPbcDraftLink.count({ where: packWhere }), 0);
        assert.equal(await db.nativePbcDraft.count({ where: pbcScope }), draftsBeforePack);

        await checkClosedRequest(packPath, packBody, packCommand);
        const packed = await valueOf(await call(linkPath, planAuth, packCommand));
        assert.equal(packed.receiptId, packReceipt.receiptId);
        assert.deepEqual(packed.taskIds, [packTaskId]);
        assert.deepEqual(packed.pbcDrafts, [{ stepKey: packKey, templateStepId: packStep.templateStepId,
          taskId: packTaskId, pbcRequestId: packed.pbcDrafts[0].pbcRequestId }]);
        const packLink = await db.workflowTaskPlanPbcDraftLink.findFirstOrThrow({ where: packWhere });
        assert.deepEqual([packLink.nativePbcDraftId, packLink.workflowTaskBindingId, packLink.taskRevision],
          [packed.pbcDrafts[0].pbcRequestId, packBinding.id, packBinding.revision + 1n]);
        const packedDraft = await db.nativePbcDraft.findUniqueOrThrow({ where: { id: packLink.nativePbcDraftId } });
        assert.deepEqual([packedDraft.state, packedDraft.revision, packedDraft.planLinkId, packedDraft.objective,
          packedDraft.dueDate.toISOString().slice(0, 10), packedDraft.clientMembershipId, packedDraft.reviewerUserId],
        ['DRAFT', 1n, packLink.id, packDefinition.objective, packStep.pbc.dueDate, current.id, pbcReviewerId]);
        const packedOrigin = await db.nativePbcDraftCommunication.findUniqueOrThrow({ where: { draftId: packedDraft.id } });
        assert.deepEqual([packedOrigin.kind, packedOrigin.body, packedOrigin.revision, packedOrigin.authorUserId],
          ['REQUEST', packDefinition.objective, 1n, planManagerId]);
        assert.deepEqual(await ok(await call(planBase + '/receipts/' + packExecution.idempotencyKey, planAuth)),
          { ...packed, replayed: true });
        await failure(await call(linkPath, planAuth, packCommand), 409, 'revision.stale');
        await failure(await call(taskRows + '/' + packTaskId + '/complete', pbcAuth,
          { expectedRevision: Number(packLink.taskRevision) }), 400, 'gate.blocked');
        assert.equal(await db.workflowTaskPlanPbcDraftLink.count({ where: packWhere }), 1);
        assert.equal(await db.nativePbcDraft.count({ where: pbcScope }), draftsBeforePack + 1);
        assert.equal(await db.nativePbcDraftCommunication.count({ where: pbcScope }), originsBeforePack + 1);
        assert.equal(await db.retainedPbcRequest.count({ where: pbcScope }), beforeRetained);
        assert.equal(await db.outboundMessage.count({ where: { engagementId } }), mailBeforePack);
        assert.equal(await db.outboxEvent.count({ where: pbcScope }), outboxBeforePack);
        assert.equal(await db.commercialNotification.count({ where: { firmId } }), externalBeforePack);
        // 146: effort-only forecast over actual active scope, real binding and independently approved time.
        await withPbcDraftListener(async forecastOrigin=>{
          const forecastPath='/api/ui/practice/forecasts';
          const fc=(actor:Record<string,string>=planAuth,query='')=>fetch(forecastOrigin+forecastPath+query,{headers:actor});
          const fw=(path:string,actor:Record<string,string>,body:object)=>fetch(forecastOrigin+'/api/ui'+path,
            {method:'POST',headers:{...actor,'content-type':'application/json'},body:JSON.stringify(body)});
          await failure(await fc(),403,'scope.denied');
          const forecastPower=await db.roleGrant.create({data:{firmId,userId:planManagerId,
            capability:'NATIVE_PRACTICE_FORECAST_READ',grantedBy:fixtureUser}});
          await failure(await fc(pbcAuth),403,'scope.denied');
          await failure(await fc(planAuth,'?afterEngagementId=not-a-uuid'),400,'request.invalid');
          await failure(await fc(planAuth,'?afterEngagementId=00000000-0000-0000-0000-000000000000'),400,'request.invalid');
          const page=()=>fc().then(ok);
          const rowOf=(p:Awaited<ReturnType<typeof page>>)=>p.items.find((row:{engagementId:string})=>row.engagementId===engagementId);
          const snapshot=await page();
          const baseline=rowOf(snapshot);
          assert.ok(baseline,'Authentically activated engagement must appear in the scoped forecast');
          assert.deepEqual([snapshot.nativeEffortOnly,snapshot.pageSize,baseline.costToComplete,
            baseline.projectedStaffCost,baseline.projectedContribution,baseline.budgetOverrunMinutes],[true,25,null,null,null,null]);
          const staffPlan='SENIOR_AUDITOR';
          const roleLine=(row:typeof baseline)=>row.resources.find((x:{role:string})=>x.role===staffPlan) ??
            {role:staffPlan,knownRemainingMinutes:0,unstaffedMinutes:0,tasksWithoutEstimate:0};
          const taskId=(await ok(await fw('/engagements/'+engagementId+'/workflow/tasks',planAuth,{
            title:'Synthetic forecast time control',phase:'AUDIT_FIELDWORK',ordinal:99701,dueDate:null,plannedEffortMinutes:90,
            assignedRole:staffPlan,assigneeUserId:pbcPreparerId,idempotencyKey:randomUUID(),
          }))).value;
          assert.match(taskId,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
          const binding=await db.workflowTaskBinding.findFirstOrThrow({where:{...pbcScope,workTaskId:taskId}});
          assert.deepEqual([binding.plannedEffortMinutes,binding.assigneeUserIdSnapshot],[90,pbcPreparerId]);
          const beforeTime=rowOf(await page());
          assert.equal(roleLine(beforeTime).knownRemainingMinutes,roleLine(baseline).knownRemainingMinutes+90);
          assert.equal(beforeTime.approvedMinutesToDate,baseline.approvedMinutesToDate);
          const time='/practice/time/entries';
          const draft={taskId,workDate:'2026-07-15',startMinute:540,durationMinutes:60,role:'Staff',
            activity:'Fieldwork',billable:false,narrative:'Synthetic actual approved forecast effort'};
          const entryId=(await ok(await fw(time,pbcAuth,draft))).value;
          assert.ok(entryId);
          assert.equal((await ok(await fw(time+'/'+entryId+'/submit',pbcAuth,{}))).value,true);
          const beforeApproval=rowOf(await page());
          assert.deepEqual([beforeApproval.approvedMinutesToDate,roleLine(beforeApproval).knownRemainingMinutes],
            [beforeTime.approvedMinutesToDate,roleLine(beforeTime).knownRemainingMinutes]);
          // No-charge time needs a Partner of the engagement (R23-D07).
          await failure(await fw(time+'/'+entryId+'/approve',pbcReviewerAuth,{}),400,'protected-state.denied');
          const timePartnerId=randomUUID();
          await db.user.create({data:{id:timePartnerId,email:'time-partner-146@example.invalid',displayName:'Synthetic Time Partner',role:'APPROVER'}});
          const timePartnerPlace={...pbcScope,userId:timePartnerId};
          await db.membership.create({data:{...timePartnerPlace,role:'APPROVER'}});
          await db.roleGrant.createMany({data:['FIELDWORK_WRITE','REVIEW_RESOLVE'].map(capability=>({...timePartnerPlace,capability,grantedBy:fixtureUser,reason:'Synthetic approval of no-charge time'}))});
          assert.equal((await ok(await fw(time+'/'+entryId+'/approve',await issuePbcStaff(timePartnerId),{}))).value,true);
          await db.roleGrant.updateMany({where:timePartnerPlace,data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await db.membership.deleteMany({where:timePartnerPlace});
          const evidence=await db.nativePracticeTimeCurrent.findUniqueOrThrow({where:{entryId}});
          assert.deepEqual([evidence.firmId,evidence.clientId,evidence.engagementId,evidence.status,evidence.durationMinutes],
            [firmId,pbcScope.clientId,engagementId,'APPROVED',60]);
          const end=rowOf(await page());
          assert.deepEqual([end.approvedMinutesToDate,roleLine(end).knownRemainingMinutes,roleLine(end).unstaffedMinutes,
            roleLine(end).tasksWithoutEstimate,end.costToComplete,end.projectedStaffCost,end.projectedContribution],
            [(baseline.approvedMinutesToDate??0)+60,roleLine(baseline).knownRemainingMinutes+30,
              roleLine(baseline).unstaffedMinutes,roleLine(baseline).tasksWithoutEstimate,null,null,null]);
          if(beforeTime.remainingMinutes!==null) assert.equal(end.remainingMinutes,beforeTime.remainingMinutes-60);
          else assert.equal(end.remainingMinutes,null);
          assert.equal(end.currency,null);
          assert.ok(!end.limitations.includes('COST_INCOMPLETE'));
          assert.ok(!end.limitations.includes('NO_UNAMBIGUOUS_FEE'));
          const afterPage=await ok(await fc(planAuth,'?afterEngagementId='+engagementId));
          assert.equal(afterPage.items.some((row:{engagementId:string})=>row.engagementId===engagementId),false);
          // Use the same genuinely activated audit and current approved time to
          // check the forecast's status boundary, without issuing or signing anything.
          const originalStage=await db.engagement.findUniqueOrThrow({where:{id:engagementId},select:{state:true}});
          try {
            await db.engagement.update({where:{id:engagementId},data:{state:'DELIVERABLE_RELEASE'}});
            assert.deepEqual(rowOf(await page()),end,'pre-issue report delivery remains in the active effort forecast');
            await db.engagement.update({where:{id:engagementId},data:{state:'COMPLIANCE_COUNTDOWN'}});
            assert.equal(rowOf(await page()),undefined,'completed engagements leave the active effort forecast');
          } finally {
            await db.engagement.update({where:{id:engagementId},data:originalStage});
          }
          if(process.env['RUN_NATIVE_PRACTICE_FORECAST_BROWSER']==='1'){
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                stdio:'inherit',env:{...process.env,NATIVE_PRACTICE_FORECAST_ORIGIN:forecastOrigin,
                  NATIVE_PRACTICE_FORECAST_STAFF_COOKIE:planAuth.cookie.split(';')[0],NATIVE_PRACTICE_FORECAST_ENGAGEMENT_ID:engagementId,
                  NATIVE_PRACTICE_FORECAST_ENGAGEMENT_LABEL:end.label,NATIVE_PRACTICE_FORECAST_APPROVED_MINUTES:String(end.approvedMinutesToDate),
                  NATIVE_PRACTICE_FORECAST_REMAINING_MINUTES:end.remainingMinutes===null?'UNAVAILABLE':String(end.remainingMinutes)}});
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native effort forecast browser check failed.')));
            });
          }
          await db.roleGrant.update({where:{id:forecastPower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          await failure(await fc(),403,'scope.denied');
        });
        // 233–235 use real reviewed reminder publication and active paid scoped tasks; no timers or outbound job.
        await withPbcDraftListener(async dueOrigin=>{
          const dueScope='/engagements/'+engagementId+'/workflow/tasks';
          const rules='/practice/reminder-rules';
          const sendDue=(path:string,auth:Record<string,string>=planAuth,body?:object)=>fetch(dueOrigin+'/api/ui'+path,{
            method:body===undefined?'GET':'POST',headers:{...auth,...(body===undefined?{}:{'content-type':'application/json'})},
            ...(body===undefined?{}:{body:JSON.stringify(body)}),
          });
          const ruleAuthorId=randomUUID(), ruleReviewerId=randomUUID(), historyReaderId=randomUUID();
          await db.user.createMany({data:[
            {id:ruleAuthorId,email:'due-author-233@example.invalid',displayName:'Synthetic Due Rule Author',role:'APPROVER'},
            {id:ruleReviewerId,email:'due-reviewer-233@example.invalid',displayName:'Synthetic Due Rule Reviewer',role:'APPROVER'},
            {id:historyReaderId,email:'due-observer-233@example.invalid',displayName:'Synthetic Due History Reader',role:'ADMIN'},
          ]});
          const dueGrants=await Promise.all([ruleAuthorId,ruleReviewerId,historyReaderId].map(userId=>db.roleGrant.create({
            data:{firmId,userId,capability:'ENGAGEMENT_READ',grantedBy:fixtureUser,reason:'Synthetic rule publication or read scope'},
          })));
          await db.membership.create({data:{...pbcScope,userId:ruleAuthorId,role:'APPROVER'}});
          dueGrants.push(...await Promise.all(['ENGAGEMENT_READ','FIELDWORK_WRITE'].map(capability=>db.roleGrant.create({
            data:{...pbcScope,userId:ruleAuthorId,capability,grantedBy:fixtureUser,reason:'Synthetic exact on-demand reminder scope'},
          }))));
          const [ruleAuthor,ruleReviewer,historyReader]=await Promise.all([ruleAuthorId,ruleReviewerId,historyReaderId].map(issuePbcStaff));
          const asOf=new Date(), dueDate=asOf.toISOString().slice(0,10);
          const zonedTime=(offsetMinutes:number)=>new Date(asOf.getTime()+offsetMinutes*60_000).toISOString().slice(11,16);
          const policy=(quiet:boolean)=>({
            name:quiet?'Synthetic due reminder during quiet hours':'Synthetic reviewed task due reminder',
            sourceKind:'TASK_DUE',recipientKind:'RESPONSIBLE_STAFF',offsetDays:0,repeatEveryDays:0,maxScheduledWindowCount:null,
            timeZoneId:'UTC',quietHoursStart:zonedTime(quiet?-45:60),quietHoursEnd:zonedTime(quiet?45:120),
            effectiveFromUtc:new Date(asOf.getTime()-60_000).toISOString(),
          });
          const prepareRule=async(quiet:boolean)=>{
            const drafted=(await ok(await sendDue(rules+'/drafts',ruleAuthor,{requestKey:randomUUID(),definition:policy(quiet)}))).value;
            const {ruleId,revisionId,contentDigest}=drafted as {ruleId:string;revisionId:string;contentDigest:string};
            assert.equal(drafted.status,'DRAFT');
            const revision=rules+'/'+ruleId+'/revisions/'+revisionId;
            const review={expectedRevision:drafted.revision,contentDigest,rationale:'Independently reviewed this exact synthetic task-only reminder definition.'};
            assert.equal((await sendDue(revision+'/review',ruleAuthor,review)).status,400);
            const reviewed=(await ok(await sendDue(revision+'/review',ruleReviewer,review))).value;
            assert.equal(reviewed,true);
            const latest=await ok(await sendDue(revision,ruleAuthor));
            assert.equal(latest.status,'REVIEWED');
            const published=(await ok(await sendDue(revision+'/publish',ruleAuthor,{expectedRevision:latest.revision,contentDigest,
              rationale:'Publish the independently reviewed internal synthetic reminder policy.'}))).value;
            assert.equal(published,true);
            const book=await db.workflowReminderRuleRevision.findUniqueOrThrow({where:{id:revisionId}});
            assert.deepEqual([book.firmId,book.ruleId,book.status,book.contentDigest,book.publishedByUserId,book.reviewedByUserId],
              [firmId,ruleId,'PUBLISHED',contentDigest,ruleAuthorId,ruleReviewerId]);
            assert.ok(book.publishedSessionGeneration);
            const publication=await db.workflowReminderRuleDecision.findFirstOrThrow({
              where:{firmId,ruleId,ruleRevisionId:revisionId,kind:'PUBLISHED'},
            });
            return {ruleId,revisionId,contentDigest,publicationId:publication.id};
          };
          const actualTask=async(ordinal:number,title:string)=>{
            const taskId=(await ok(await sendDue(dueScope,planAuth,{title,phase:'AUDIT_FIELDWORK',ordinal,dueDate,
              assignedRole:'SENIOR_AUDITOR',assigneeUserId:pbcPreparerId,idempotencyKey:randomUUID()}))).value as string;
            const task=await db.workTask.findUniqueOrThrow({where:{id:taskId}});
            const binding=await db.workflowTaskBinding.findFirstOrThrow({where:{...pbcScope,workTaskId:taskId}});
            assert.deepEqual([task.firmId,task.clientId,task.engagementId,task.status,task.assigneeUserId,
              task.dueDate?.toISOString().slice(0,10),binding.assigneeUserIdSnapshot],
              [firmId,clientId,engagementId,'IN_PROGRESS',pbcPreparerId,dueDate,pbcPreparerId]);
            return {task,binding};
          };
          const oldDueFlag=process.env.NATIVE_LOCAL_TASK_REMINDERS_ENABLED;
          process.env.NATIVE_LOCAL_TASK_REMINDERS_ENABLED='true';
          try {
            const liveRule=await prepareRule(false);
            const quietRule=await prepareRule(true);
            const positive=await actualTask(99811,'Synthetic due reminder source');
            const suppressed=await actualTask(99812,'Synthetic work closes before internal reminder');
            const quietSource=await actualTask(99813,'Synthetic wait during quiet hours');
            const pulse=(ruleId:string)=>rules+'/'+ruleId+'/native-pulse';
            const executions=(ruleId:string,query='')=>sendDue(rules+'/'+ruleId+'/executions'+query,historyReader).then(ok);
            const preview=(ruleId:string,taskId:string,requestId=randomUUID(),auth=ruleAuthor)=>
              sendDue(pulse(ruleId)+'/preview',auth,{requestId,taskId});
            const originalOutboxCount=await db.outboundMessage.count({where:{engagementId}});
            const originalWorkCount=await db.workTask.count({where:pbcScope});
            const noRun=await executions(liveRule.ruleId);
            assert.equal(noRun.nativeLocalTaskRemindersOnly,true);
            assert.deepEqual([noRun.ruleId,noRun.items,noRun.hasMore,noRun.nextCursor,noRun.canOpenOperations],
              [liveRule.ruleId,[],false,null,false]);

            const refusesWithoutEffect=(response:Response)=>failure(response,409,'gate.blocked');
            await failure(await preview(liveRule.ruleId,positive.task.id,randomUUID(),pbcAuth),403,'scope.denied');
            await failure(await preview(liveRule.ruleId,positive.task.id,randomUUID(),ruleReviewer),403,'scope.denied');
            await failure(await preview(liveRule.ruleId,randomUUID()),403,'scope.denied');
            await refusesWithoutEffect(await preview(quietRule.ruleId,quietSource.task.id));
            assert.equal((await executions(quietRule.ruleId)).items.length,0);
            const queue=async(taskId:string)=>{
              const draft={requestId:randomUUID(),taskId};
              const previewProof=(await ok(await preview(liveRule.ruleId,taskId,draft.requestId))).value;
              assert.match(previewProof.requestHash,/^[0-9a-f]{64}$/);
              assert.equal(previewProof.canProceed,true);
              const scope= pulse(liveRule.ruleId);
              const body={...draft,reviewed:true,expectedRequestHash:previewProof.requestHash};
              await failure(await sendDue(scope,ruleAuthor,{...body,expectedRequestHash:'0'.repeat(64)}),409,'revision.stale');
              await failure(await sendDue(scope,{cookie:ruleAuthor.cookie},body),403,'csrf.invalid');
              const accepted=(await ok(await sendDue(scope,ruleAuthor,body))).value;
              assert.match(accepted.operationId,/^[0-9a-f-]{36}$/);
              assert.equal(accepted.actorUserId,ruleAuthorId);
              const receiptPath=scope+'/receipts/'+draft.requestId+'?requestHash='+previewProof.requestHash;
              const receipt=await ok(await sendDue(receiptPath,ruleAuthor));
              assert.equal(receipt.found,true);
              assert.deepEqual(receipt.receipt,accepted);
              assert.equal((await sendDue(receiptPath,pbcAuth)).status,403);
              assert.deepEqual((await ok(await sendDue(scope,ruleAuthor,body))).value,accepted);
              return {accepted,body,scope};
            };
            const positiveRun=await queue(positive.task.id);
            const suppressedRun=await queue(suppressed.task.id);
            assert.notEqual(positiveRun.accepted.operationId,suppressedRun.accepted.operationId);
            const queued=await executions(liveRule.ruleId);
            assert.deepEqual(queued.items.map((row:{state:string})=>row.state),['QUEUED','QUEUED']);
            assert.equal(await db.workTask.count({where:pbcScope}),originalWorkCount);
            assert.equal(await db.outboundMessage.count({where:{engagementId}}),originalOutboxCount);

            // Real source completion after queueing, not a fixture override or a fabricated suppression row.
            assert.equal((await ok(await sendDue(dueScope+'/'+suppressed.task.id+'/complete',planAuth,{
              expectedRevision:Number(suppressed.binding.revision),
            }))).value,true);
            assert.equal((await db.workTask.findUniqueOrThrow({where:{id:suppressed.task.id}})).status,'COMPLETED');
            await server.processNativeTaskReminderPass();
            await server.processNativeTaskReminderPass();
            await server.processNativeTaskReminderPass();

            const executed=await executions(liveRule.ruleId);
            assert.deepEqual([executed.ruleId,executed.items.length,executed.hasMore,executed.nextCursor],[liveRule.ruleId,2,false,null]);
            const complete=executed.items.find((row:{sourceId:string})=>row.sourceId===positive.task.id);
            const withheld=executed.items.find((row:{sourceId:string})=>row.sourceId===suppressed.task.id);
            assert.ok(complete&&withheld);
            assert.deepEqual([complete.state,complete.operationId,complete.ruleRevisionId,complete.clientId,complete.engagementId,
              complete.sourceKind,complete.sourceDueDate,complete.recipientUserId],
              ['COMPLETED',positiveRun.accepted.operationId,liveRule.revisionId,clientId,engagementId,'TASK_DUE',dueDate,pbcPreparerId]);
            assert.deepEqual([withheld.state,withheld.operationId,withheld.createdTaskId],
              ['SUPPRESSED',suppressedRun.accepted.operationId,null]);
            assert.ok(withheld.errorCode);
            const followupId=complete.createdTaskId as string;
            assert.match(followupId,/^[0-9a-f-]{36}$/);
            assert.notEqual(followupId,positive.task.id);
            const followup=await db.workTask.findUniqueOrThrow({where:{id:followupId}});
            const followupBinding=await db.workflowTaskBinding.findFirstOrThrow({where:{...pbcScope,workTaskId:followupId}});
            assert.deepEqual([followup.firmId,followup.clientId,followup.engagementId,followup.assigneeUserId,followup.dueDate?.toISOString().slice(0,10)],
              [firmId,clientId,engagementId,pbcPreparerId,dueDate]);
            const databaseRuns=await db.$queryRaw<{
              id:string;taskId:string;bindingId:string;ruleRevisionId:string;ruleDigest:string;publicationId:string;
            }[]>`SELECT id,"taskId","bindingId","ruleRevisionId","ruleDigest","publicationId" FROM "NativeTaskReminderRun"
              WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid ORDER BY id`;
            assert.deepEqual(databaseRuns.map(row=>[row.id,row.taskId,row.bindingId,row.ruleRevisionId,row.ruleDigest,row.publicationId]),
              [[positiveRun.accepted.operationId,positive.task.id,positive.binding.id,liveRule.revisionId,liveRule.contentDigest,liveRule.publicationId],
                [suppressedRun.accepted.operationId,suppressed.task.id,suppressed.binding.id,liveRule.revisionId,liveRule.contentDigest,liveRule.publicationId]]
                .sort((a,b)=>a[0]!.localeCompare(b[0]!)));
            const outcomes=await db.$queryRaw<{
              operationId:string;status:string;reasonCode:string|null;followUpTaskId:string|null;followUpBindingId:string|null;
            }[]>`SELECT "operationId",status,"reasonCode","followUpTaskId","followUpBindingId" FROM "NativeTaskReminderOutcome"
              WHERE "operationId" IN (${positiveRun.accepted.operationId}::uuid,${suppressedRun.accepted.operationId}::uuid) ORDER BY status`;
            assert.deepEqual(outcomes,[
              {operationId:positiveRun.accepted.operationId,status:'COMPLETED',reasonCode:null,followUpTaskId:followupId,followUpBindingId:followupBinding.id},
              {operationId:suppressedRun.accepted.operationId,status:'SUPPRESSED',reasonCode:'source-changed',followUpTaskId:null,followUpBindingId:null},
            ]);

            // Replayed commands and outbox passes do not add obligations, and a follow-up cannot spawn itself.
            await refusesWithoutEffect(await preview(liveRule.ruleId,followupId));
            assert.equal((await executions(quietRule.ruleId)).items.length,0);
            assert.deepEqual((await ok(await sendDue(positiveRun.scope,ruleAuthor,positiveRun.body))).value,positiveRun.accepted);
            assert.deepEqual((await ok(await sendDue(suppressedRun.scope,ruleAuthor,suppressedRun.body))).value,suppressedRun.accepted);
            await server.processNativeTaskReminderPass();
            assert.equal(await db.workTask.count({where:pbcScope}),originalWorkCount+1);
            assert.equal(await db.outboundMessage.count({where:{engagementId}}),originalOutboxCount);

            const pageOne=await executions(liveRule.ruleId,'?pageSize=1');
            assert.equal(pageOne.hasMore,true);
            assert.equal(pageOne.items.length,1);
            assert.ok(pageOne.nextCursor);
            const rest=await executions(liveRule.ruleId,'?pageSize=1&afterCreatedAt='+encodeURIComponent(pageOne.nextCursor.createdAt)+
              '&afterOperationId='+pageOne.nextCursor.operationId);
            assert.equal(rest.hasMore,false);
            assert.deepEqual([...pageOne.items,...rest.items],executed.items);
            assert.equal((await sendDue(rules+'/'+liveRule.ruleId+'/executions?afterOperationId='+randomUUID(),historyReader)).status,400);
            assert.equal((await sendDue(rules+'/'+liveRule.ruleId+'/executions',pbcAuth)).status,403);
            if(process.env.RUN_NATIVE_TASK_DUE_EXECUTIONS_BROWSER==='1') {
              const browserSource=await actualTask(99814,'Synthetic browser-only local due reminder source');
              const beforeBrowserDrain=await db.workTask.count({where:pbcScope});
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_TASK_DUE_EXECUTIONS_ORIGIN:dueOrigin,NATIVE_TASK_DUE_EXECUTIONS_ADMIN_COOKIE:historyReader.cookie,
                    NATIVE_TASK_DUE_EXECUTIONS_RULE_ID:liveRule.ruleId,NATIVE_TASK_DUE_EXECUTIONS_FOLLOWUP_TASK_ID:followupId,
                    NATIVE_TASK_DUE_EXECUTIONS_SUPPRESSED_SOURCE_TASK_ID:suppressed.task.id,
                    NATIVE_TASK_DUE_EXECUTIONS_ADMIN_USER_ID:historyReaderId,NATIVE_TASK_DUE_EXECUTIONS_AUTHOR_USER_ID:ruleAuthorId,
                    NATIVE_TASK_DUE_EXECUTIONS_AUTHOR_COOKIE:ruleAuthor.cookie,NATIVE_TASK_DUE_EXECUTIONS_PULSE_TASK_ID:browserSource.task.id},
                  stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native task-due execution browser proof failed.')));
              });
              const pendingBrowser=await executions(liveRule.ruleId);
              const browserRun=pendingBrowser.items.find((row:{sourceId:string})=>row.sourceId===browserSource.task.id);
              assert.ok(browserRun);
              assert.deepEqual([pendingBrowser.items.length,browserRun.state,browserRun.createdTaskId],[3,'QUEUED',null]);
              assert.equal(await db.workTask.count({where:pbcScope}),beforeBrowserDrain);
              assert.equal(await server.processNativeTaskReminderPass(),1);
              const completedBrowser=await executions(liveRule.ruleId);
              const completedRun=completedBrowser.items.find((row:{operationId:string})=>row.operationId===browserRun.operationId);
              assert.deepEqual([completedBrowser.items.length,completedRun?.state,completedRun?.sourceId],[3,'COMPLETED',browserSource.task.id]);
              assert.ok(completedRun?.createdTaskId&&completedRun.createdTaskId!==browserSource.task.id);
              const browserFollowup=await db.workTask.findUniqueOrThrow({where:{id:completedRun.createdTaskId}});
              assert.deepEqual([browserFollowup.firmId,browserFollowup.clientId,browserFollowup.engagementId,browserFollowup.assigneeUserId],
                [firmId,clientId,engagementId,pbcPreparerId]);
              assert.equal(await db.workTask.count({where:pbcScope}),beforeBrowserDrain+1);
              assert.equal(await db.outboundMessage.count({where:{engagementId}}),originalOutboxCount);
            }
          } finally {
            if(oldDueFlag===undefined) delete process.env.NATIVE_LOCAL_TASK_REMINDERS_ENABLED;
            else process.env.NATIVE_LOCAL_TASK_REMINDERS_ENABLED=oldDueFlag;
            await db.roleGrant.updateMany({where:{id:{in:dueGrants.map(row=>row.id)},revokedAt:null},
              data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
        });
        });
      }
      // Exact activated source fixture; retain its original planning stage after the independent PBC assertions above.
      const analyticalBefore = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
      assert.ok(await db.engagementActivation.count({ where: pbcScope }));
      assert.ok(await db.clientPortalIntent.count({ where: { firmId, clientId, activatedEngagementId: engagementId } }));
      assert.ok(analyticalBefore.periodStart && analyticalBefore.periodEnd);
      const primary = await db.clientReportingPeriod.findUniqueOrThrow({where:{id:planningBasis160PeriodId}});
      assert.deepEqual([primary.firmId,primary.clientId,primary.periodCode,primary.currency,primary.status,
        primary.startDate.toISOString(),primary.endDate.toISOString()],
      [firmId,clientId,'2026','QAR','DRAFT',analyticalBefore.periodStart.toISOString(),analyticalBefore.periodEnd.toISOString()]);
      const analyticalCurrent = primary.id, analyticalPrior = randomUUID(), analyticalOther = randomUUID();
      const analyticalPeriod = { firmId, clientId, basis: 'Accrual', status: 'DRAFT', revision: 1n,
        currency: 'QAR', createdAt: new Date(), createdByUserId: pbcPreparerId };
      await db.clientReportingPeriod.createMany({ data: [
        { ...analyticalPeriod, id: analyticalPrior, periodCode: 'AN-2025',
          startDate: new Date('2025-01-01T00:00:00Z'), endDate: new Date('2025-12-31T00:00:00Z') },
        { ...analyticalPeriod, id: analyticalOther, periodCode: 'AN-2024-USD', currency: 'USD',
          startDate: new Date('2024-01-01T00:00:00Z'), endDate: new Date('2024-12-31T00:00:00Z') },
      ] });
      assert.equal(analyticalBefore.state, 'PORTAL_ACTIVE_PLANNING');
      {
        await withPbcDraftListener(async analyticalOrigin => {
          const base = analyticalOrigin + '/api/ui/engagements/' + engagementId + '/analytical-preparation';
          const call = (suffix: string, auth: Record<string, string> = pbcAuth, input?: object) => fetch(base + suffix, {
            method: input === undefined ? 'GET' : 'POST',
            headers: { ...auth, ...(input === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(input === undefined ? {} : { body: JSON.stringify(input) }),
          });
          const statePath = '/state?periodId=' + analyticalCurrent + '&comparisonPeriodId=' + analyticalPrior;
          assert.equal((await call('', {})).status, 401);
          await failure(await call(''), 403, 'scope.denied');
          const grant = await db.roleGrant.create({ data: { ...pbcScope, userId: pbcPreparerId,
            capability: 'ANALYTICAL_PREPARATION', grantedBy: fixtureUser } });
          try {
            await failure(await call('', pbcReviewerAuth), 403, 'scope.denied');
            const context = await ok(await call(''));
            assert.equal(context.engagementId, engagementId);
            assert.equal(context.clientId, clientId);
            assert.ok(context.inputGeneration >= 1);
            assert.equal(context.periods.find((p: { id: string }) => p.id === analyticalCurrent)?.canPrepare, true);
            const state = await ok(await call(statePath));
            assert.deepEqual([state.engagementId, state.clientId, state.periodId, state.comparisonPeriodId, state.currency, state.canPrepare],
              [engagementId, clientId, analyticalCurrent, analyticalPrior, 'QAR', true]);
            assert.match(state.reviewBasis, /^[a-f0-9]{64}$/);
            await failure(await call(statePath.replace(analyticalPrior, randomUUID())), 403, 'scope.denied');
            await failure(await call(statePath.replace(analyticalPrior, analyticalCurrent)), 403, 'scope.denied');
            const mismatched = await ok(await call(statePath.replace(analyticalPrior, analyticalOther)));
            assert.equal(mismatched.canPrepare, false);
            assert.match(mismatched.blockers.join(' '), /currency/);
            const fields = { periodId: analyticalCurrent, comparisonPeriodId: analyticalPrior, area: 'Fixture analytical review',
              measure: 'Fictional cash movement', currentAmount: '1.999997', priorAmount: '2', budgetAmount: '4.000000',
              denominatorBasis: 'Absolute prior balance', formulaVersion: 'fixture-v1', explanation: 'Synthetic manual figures only',
              seasonalityExplanation: 'Fictional seasonal shift' };
            const command = { requestId: randomUUID(), reviewBasis: state.reviewBasis, fields,
              reason: 'Reviewed the fictional period and selected prior figures',
              evidenceReference: 'Fixture-only workpaper reference', reviewed: false };
            await failure(await call('/preview', { cookie: pbcAuth.cookie }, command), 403, 'csrf.invalid');
            await failure(await call('/preview', pbcAuth, { ...command, fields: { ...fields, currentAmount: 1.999997 } }), 400, 'request.invalid');
            await failure(await call('/preview', pbcAuth, { ...command, reviewBasis: '0'.repeat(64) }), 409, 'revision.stale');
            await failure(await call('', pbcAuth, command), 400, 'request.invalid');
            const prepared = (await ok(await call('/preview', pbcAuth, command))).value;
            assert.deepEqual([prepared.canProceed, prepared.resultStatus, prepared.varianceRatio, prepared.currentAmount,
              prepared.priorAmount, prepared.budgetAmount], [true, 'DRAFT', '-0.000002', '1.999997', '2.000000', '4.000000']);
            assert.match(prepared.requestHash, /^[a-f0-9]{64}$/);
            const receiptPath = '/receipts/' + command.requestId + '?requestHash=' + prepared.requestHash;
            assert.deepEqual(await ok(await call(receiptPath)), { found: false, receipt: null });
            const dispatch = { ...command, reviewed: true };
            const [first, replay] = await Promise.all([call('', pbcAuth, dispatch).then(ok), call('', pbcAuth, dispatch).then(ok)]);
            assert.deepEqual(first, replay);
            assert.deepEqual([first.value.actorId, first.value.requestId, first.value.requestHash, first.value.result.kind,
              first.value.result.varianceRatio, first.value.result.status],
              [pbcPreparerId, command.requestId, prepared.requestHash, 'ANALYTICAL', '-0.000002', 'DRAFT']);
            assert.deepEqual(await ok(await call(receiptPath)), { found: true, receipt: first.value });
            await failure(await call(receiptPath, pbcReviewerAuth), 403, 'scope.denied');
            await failure(await call('', pbcAuth, { ...dispatch, reason: 'Conflicting text on same receipt' }), 409, 'idempotency.conflict');
            const retained = await db.nativeAnalyticalPreparation.findUniqueOrThrow({ where: { id: first.value.id }, include: { evidence: true } });
            assert.equal(retained.evidenceId, first.value.evidenceId);
            assert.equal(retained.evidence.ratio?.toFixed(6), '-0.000002');
            assert.equal(retained.evidence.movementFlags, 'SEASONAL_MOVEMENT');
            assert.equal(retained.evidence.reviewedByUserId, null);
            assert.equal(retained.evidence.reviewedAt, null);
            assert.equal(retained.evidence.inputHash, createHash('sha256').update(retained.evidence.inputSnapshotJson).digest('hex'));
            assert.equal(await db.nativeAnalyticalPreparation.count({ where: { ...pbcScope, actorId: pbcPreparerId } }), 1);
            await assert.rejects(db.retainedAnalyticalReview.update({ where: { id: retained.evidenceId }, data: { status: 'APPROVED' } }));
            await assert.rejects(db.nativeAnalyticalPreparation.delete({ where: { id: retained.id } }));
            const noPrior = { ...command, requestId: randomUUID(), fields: { ...fields, priorAmount: '0', budgetAmount: '' } };
            const unavailable = (await ok(await call('/preview', pbcAuth, noPrior))).value;
            assert.deepEqual([unavailable.canProceed, unavailable.resultStatus, unavailable.varianceRatio], [true, 'INSUFFICIENT_DATA', null]);
            const noPriorSaved = (await ok(await call('', pbcAuth, { ...noPrior, reviewed: true }))).value;
            const noPriorRow = await db.retainedAnalyticalReview.findUniqueOrThrow({ where: { id: noPriorSaved.evidenceId } });
            assert.deepEqual([noPriorRow.status, noPriorRow.ratio, noPriorRow.budgetAmount], ['INSUFFICIENT_DATA', null, null]);
            const hold = await db.engagementHold.create({ data: { id: randomUUID(), ...pbcScope, kind: 'PROFESSIONAL', reason: 'Synthetic analytical hold', createdAt: new Date() } });
            try {
              const held = await ok(await call(statePath));
              assert.equal(held.canPrepare, false);
              assert.notEqual(held.reviewBasis, state.reviewBasis);
              assert.ok(held.blockers.length > 0);
            } finally { await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } }); }
            // 168: actual retained non-zero analytical calculation, not a raw declared investigation balance.
            {
              const investigationBase=analyticalOrigin+'/api/ui/engagements/'+engagementId+'/fieldwork/investigations';
              const investigations=(auth=pbcAuth,url=investigationBase)=>fetch(url,{headers:auth});
              await failure(await investigations(),403,'scope.denied');
              const investigatePower=await db.roleGrant.create({data:{...pbcScope,userId:pbcPreparerId,
                capability:'ADJUSTMENT_MANAGE',grantedBy:fixtureUser}});
              try {
                await failure(await investigations(pbcReviewerAuth),403,'scope.denied');
                await failure(await investigations(pbcAuth,investigationBase.replace(engagementId,randomUUID())),403,'scope.denied');
                const actual=await ok(await investigations());
                assert.deepEqual([actual.engagementId,actual.nativeInvestigationSubset],[engagementId,true]);
                assert.equal(typeof actual.canOpenGeneralLedger,'boolean');
                const items=actual.groups.find((group:{category:string})=>group.category==='MOVEMENTS')?.items??[];
                const item=items.find((row:{sourceId:string})=>row.sourceId===retained.evidenceId);
                assert.equal(item?.sourceKind,'ANALYTICAL');
                assert.ok(item.subject.trim()&&item.observation.trim()&&item.nextStep.trim());
                assert.ok(!items.some((row:{sourceId:string})=>row.sourceId===noPriorSaved.evidenceId));
                assert.deepEqual((await ok(await investigations())).groups,actual.groups);
                if(process.env['RUN_NATIVE_INVESTIGATIONS_BROWSER']==='1') {
                  await new Promise<void>((done,reject)=>{
                    const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                      env:{...process.env,NATIVE_INVESTIGATIONS_ORIGIN:analyticalOrigin,NATIVE_INVESTIGATIONS_ENGAGEMENT_ID:engagementId,
                        NATIVE_INVESTIGATIONS_STAFF_COOKIE:pbcAuth.cookie.split(';')[0],NATIVE_INVESTIGATIONS_DENIED_COOKIE:pbcReviewerAuth.cookie.split(';')[0],
                        NATIVE_INVESTIGATIONS_SOURCE_ID:retained.evidenceId,NATIVE_INVESTIGATIONS_EXPECTED_SUBJECT:item.subject},stdio:'inherit',
                    });
                    child.once('error',reject);
                    child.once('exit',code=>code===0?done():reject(new Error('Native investigations browser verification failed.')));
                  });
                }
              } finally {
                await db.roleGrant.update({where:{id:investigatePower.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
              await failure(await investigations(),403,'scope.denied');
            }
            if (process.env['RUN_ANALYTICAL_PREPARATION_BROWSER'] === '1') {
              const analyticalStaffCookie = pbcAuth.cookie.split(';')[0]!;
              assert.match(analyticalStaffCookie, /^auditsphere_session=.+$/);
              await new Promise<void>((done, reject) => {
                const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
                  env: { ...process.env, ANALYTICAL_PREPARATION_ORIGIN: analyticalOrigin,
                    ANALYTICAL_PREPARATION_STAFF_COOKIE: analyticalStaffCookie, ANALYTICAL_PREPARATION_ENGAGEMENT_ID: engagementId,
                    ANALYTICAL_PREPARATION_PERIOD_ID: analyticalCurrent, ANALYTICAL_PREPARATION_COMPARISON_PERIOD_ID: analyticalPrior },
                  stdio: 'inherit',
                });
                child.once('error', reject);
                child.once('exit', code => code === 0 ? done() : reject(new Error('Analytical preparation browser verification failed.')));
              });
            }
          } finally {
            await db.roleGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
          }
          await failure(await call(''), 403, 'scope.denied');
        });
      }
        // 236–239: staff-only library of independent synthetic content, never an audit programme adoption.
        await withPbcDraftListener(async catalogueOrigin => {
          const catalogueMakerId=randomUUID(), cataloguePublisherId=randomUUID(), scopedOnlyId=randomUUID();
          const otherCatalogueFirm=randomUUID(), otherCatalogueOwnerId=randomUUID();
          await db.firm.create({data:{id:otherCatalogueFirm,name:'Synthetic other catalogue firm'}});
          await db.user.createMany({data:[
            {id:catalogueMakerId,email:'catalogue-maker-236@example.invalid',role:'APPROVER'},
            {id:cataloguePublisherId,email:'catalogue-publisher-236@example.invalid',role:'APPROVER'},
            {id:scopedOnlyId,email:'catalogue-scoped-236@example.invalid',role:'APPROVER'},
            {id:otherCatalogueOwnerId,email:'catalogue-other-236@example.invalid',role:'APPROVER'},
          ]});
          const owners=[catalogueMakerId,cataloguePublisherId,scopedOnlyId,otherCatalogueOwnerId];
          const now=Date.now();
          await db.practiceStaffGradeAssignment.createMany({data:owners.map(userId=>({
            firmId:userId===otherCatalogueOwnerId?otherCatalogueFirm:firmId,userId,grade:'ENGAGEMENT_PARTNER',
            effectiveFrom:new Date(new Date(now-86_400_000).toISOString().slice(0,10)),assignedBy:fixtureUser,
          }))});
          await db.membership.create({data:{...pbcScope,userId:scopedOnlyId,role:'APPROVER'}});
          const catalogueGrants=await Promise.all(owners.flatMap(userId=>
            ['NATIVE_CONTROLLED_LIBRARY_READ','NATIVE_CONTROLLED_LIBRARY_MANAGE'].map(capability=>db.roleGrant.create({
              data:{...(userId===scopedOnlyId?pbcScope:{firmId:userId===otherCatalogueOwnerId?otherCatalogueFirm:firmId}),
                userId,capability,grantedBy:fixtureUser,reason:'Synthetic independent library authority only'},
            }))));
          // Keep a valid staff session after removing catalogue grants; authorization must return 403, not 401.
          catalogueGrants.push(await db.roleGrant.create({data:{firmId,userId:cataloguePublisherId,
            capability:'ENGAGEMENT_READ',grantedBy:fixtureUser,reason:'Synthetic staff session remains valid without catalogue access'}}));
          const [catalogueMaker,cataloguePublisher,scopedOnly,otherCatalogueOwner]=await Promise.all(owners.map(issuePbcStaff));
          const base236='/api/ui/audit/library';
          const request236=(suffix='',auth:Record<string,string>=catalogueMaker,body?:object)=>{
            const headers={...auth,...(body===undefined?{}:{'content-type':'application/json'})};
            return fetch(catalogueOrigin+base236+suffix,{method:body===undefined?'GET':'POST',headers,
              ...(body===undefined?{}:{body:JSON.stringify(body)})});
          };
          const rows236=[
            {sourceProcedureId:'LOCAL-236-01',sectionNumber:1,sectionTitle:'Synthetic catalogue controls',ordinal:1,
              sourceWording:'Count three blue sample tokens in a fictional inventory tray.'},
            {sourceProcedureId:'LOCAL-236-02',sectionNumber:1,sectionTitle:'Synthetic catalogue controls',ordinal:2,
              sourceWording:'Match the fictional tray label to its demo index.'},
            ...Array.from({length:99},(_,i)=>({
              sourceProcedureId:'LOCAL-236-'+String(i+3).padStart(2,'0'),sectionNumber:1,sectionTitle:'Synthetic catalogue controls',
              ordinal:i+3,sourceWording:i===98?'Count the fictional Quartz token labeled %_.':'Count fictional inventory token '+(i+3)+'.',
            })),
            {sourceProcedureId:'LOCAL-236-WRAP-01',sectionNumber:2,sectionTitle:'Synthetic catalogue wrap-up',ordinal:1,
              sourceWording:'Record the demo outcome without drawing an audit conclusion.'},
          ];
          const int236=(value:number)=>{const b=Buffer.alloc(4);b.writeInt32BE(value);return b;};
          const str236=(value:string)=>{const b=Buffer.from(value,'utf8');return Buffer.concat([int236(b.length),b]);};
          const sha236=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
          const manifestText236=JSON.stringify(rows236), sourceHash236=sha236(manifestText236);
          const contentDigest236=sha236(Buffer.concat(rows236.flatMap(r=>[
            str236(r.sourceProcedureId),int236(r.sectionNumber),str236(r.sectionTitle),int236(r.ordinal),str236(r.sourceWording),
          ])));
          const version236='AS-SYNTHETIC-DIRECT-236';
          const prepare236={version:version236,sourceHash:sourceHash236,commandId:randomUUID(),reviewed:true};
          const policy236={id:randomUUID(),firmId,programCode:'NATIVE-INDEPENDENT-SYNTHETIC-236',reference:'synthetic-approval-236',
            sourceHash:sourceHash236,contentDigest:contentDigest236,effectiveFrom:new Date(now-300_000),
            validUntil:new Date(now+86_400_000),manifestText:manifestText236,
            authorizedByUserId:catalogueMakerId,reviewedByUserId:cataloguePublisherId};
          try {
            await failure(await request236('',pbcReviewerAuth),403,'scope.denied');
            await failure(await request236('',scopedOnly),403,'scope.denied');
            await failure(await request236(),404,'not.found');
            const expectNoPolicy236=async()=>failure(await request236('',otherCatalogueOwner),404,'not.found');
            await expectNoPolicy236();
            const overview236='?view=library';
            await failure(await request236(overview236,pbcReviewerAuth),403,'scope.denied');
            await failure(await request236(overview236,scopedOnly),403,'scope.denied');
            await failure(await request236('?view=unknown'),400,'request.invalid');
            await failure(await request236(overview236+'&version='+version236),400,'request.invalid');
            await failure(await request236('?version='+version236),404,'not.found');
            assert.deepEqual(await ok(await request236(overview236)),{
              canPrepare:false,canPublish:false,canPublishSelected:false,versions:[],selectedVersion:null,sections:[],
            });
            const prior236=await db.nativeControlledCataloguePolicy.count({where:{firmId}});
            // Provisioning uses the disposable database owner, not a catalogue route or an application permission.
            await assert.rejects(db.nativeControlledCataloguePolicy.create({data:{...policy236,id:randomUUID(),
              reference:'wrong-content-236',contentDigest:sha236('not the content')}}));
            await assert.rejects(db.nativeControlledCataloguePolicy.create({data:{...policy236,id:randomUUID(),
              reference:'expired-policy-236',effectiveFrom:new Date(now-86_400_000),validUntil:new Date(now-60_000)}}));
            await assert.rejects(db.nativeControlledCataloguePolicy.create({data:{...policy236,id:randomUUID(),
              reference:'self-approved-policy-236',reviewedByUserId:catalogueMakerId}}));
            assert.equal(await db.nativeControlledCataloguePolicy.count({where:{firmId}}),prior236);
            await db.nativeControlledCataloguePolicy.create({data:policy236});

            const empty236=await ok(await request236());
            assert.deepEqual(await ok(await request236(overview236)),empty236);
            assert.deepEqual([empty236.nativeIndependentCatalogueOnly,empty236.policy.id,empty236.policy.programCode,
              empty236.policy.sourceHash,empty236.policy.contentDigest,empty236.canPrepare,empty236.versions],
              [true,policy236.id,policy236.programCode,sourceHash236,contentDigest236,true,[]]);
            const prepPath236='/versions/prepare';
            await failure(await request236(prepPath236,pbcReviewerAuth,prepare236),403,'scope.denied');
            await failure(await request236(prepPath236,catalogueMaker,{version:version236,sourceHash:sourceHash236}),400,'request.invalid');
            const mismatch236=await request236(prepPath236,catalogueMaker,{...prepare236,sourceHash:sha236('different source')});
            assert.equal(mismatch236.status,409,await mismatch236.clone().text());

            const draft236=(await ok(await request236(prepPath236,catalogueMaker,prepare236))).value;
            const versionId236=draft236.programVersionId as string;
            assert.deepEqual([draft236.nativeIndependentCatalogueOnly,draft236.policy.id,draft236.commandId,draft236.version,
              draft236.status,draft236.createdByUserId,draft236.approvedByUserId,draft236.procedureCount,draft236.sourceHash,
              draft236.contentDigest],[true,policy236.id,prepare236.commandId,version236,'DRAFT',
              catalogueMakerId,null,rows236.length,sourceHash236,contentDigest236]);
            assert.deepEqual((await ok(await request236(prepPath236,catalogueMaker,prepare236))).value,draft236);
            await failure(await request236(prepPath236,catalogueMaker,{...prepare236,version:'AS-CONFLICT-236'}),409,'idempotency.conflict');
            const publishPath236='/versions/'+versionId236+'/publish';
            const publish236={expectedContentDigest:contentDigest236,publicationReviewReference:'independent-version-review-236',
              commandId:randomUUID(),reviewed:true};
            const makerVersion236=await ok(await request236('?version='+version236));
            const approverVersion236=await ok(await request236('?version='+version236,cataloguePublisher));
            assert.deepEqual([makerVersion236.selectedVersion.programVersionId,makerVersion236.canPublishSelected,
              approverVersion236.canPublishSelected],[versionId236,false,true]);
            const sectionPath236='/'+versionId236+'/sections/1';
            const draftSection236=await ok(await request236(sectionPath236,cataloguePublisher));
            assert.deepEqual([draftSection236.nativeIndependentCatalogueOnly,draftSection236.sectionTitle,draftSection236.totalCount,
              draftSection236.page,draftSection236.pageSize],[true,rows236[0].sectionTitle,101,1,100]);
            assert.deepEqual(draftSection236.items.map((item:{sourceProcedureId:string;sourceWording:string;
              applicabilityCondition:string|null;expectedEvidence:string|null})=>[
              item.sourceProcedureId,item.sourceWording,item.applicabilityCondition,item.expectedEvidence]),
              rows236.slice(0,100).map(r=>[r.sourceProcedureId,r.sourceWording,null,null]));
            const tail236=await ok(await request236(sectionPath236+'?page=2',cataloguePublisher));
            assert.deepEqual([tail236.page,tail236.pageSize,tail236.totalCount,tail236.items.length],[2,100,101,1]);
            assert.deepEqual(tail236.items.map((item:{sourceProcedureId:string;sourceWording:string})=>[item.sourceProcedureId,item.sourceWording]),
              [[rows236[100]!.sourceProcedureId,rows236[100]!.sourceWording]]);
            const allIds236=[...draftSection236.items,...tail236.items].map((item:{procedureId:string;sourceProcedureId:string})=>
              [item.procedureId,item.sourceProcedureId]);
            assert.equal(new Set(allIds236.map(([id]:string[])=>id)).size,101);
            assert.deepEqual(allIds236.map(([,code]:string[])=>code),rows236.slice(0,101).map(r=>r.sourceProcedureId));
            const literal236=await ok(await request236(sectionPath236+'?search='+encodeURIComponent(' %_ '),cataloguePublisher));
            assert.deepEqual([literal236.page,literal236.totalCount,literal236.items],[1,1,tail236.items]);
            const literalSecond236=await ok(await request236(sectionPath236+'?search='+encodeURIComponent('%_')+'&page=2',cataloguePublisher));
            assert.deepEqual([literalSecond236.page,literalSecond236.totalCount,literalSecond236.items],[2,1,[]]);
            const miss236=await ok(await request236(sectionPath236+'?search=quartz',cataloguePublisher));
            assert.deepEqual([miss236.totalCount,miss236.items,miss236.sectionTitle],[0,[],draftSection236.sectionTitle]);
            const wrap236=await ok(await request236('/'+versionId236+'/sections/2',cataloguePublisher));
            assert.deepEqual([wrap236.totalCount,wrap236.items[0]?.sourceProcedureId],[1,rows236[101]!.sourceProcedureId]);
            for (const q of ['?page=0','?page=6','?page=01','?page=1&page=2'])
              await failure(await request236(sectionPath236+q,cataloguePublisher),400,'request.invalid');
            const searched236=await ok(await request236(sectionPath236+'?search=LOCAL-236-02',cataloguePublisher));
            assert.deepEqual([searched236.totalCount,searched236.items[0].sourceProcedureId],[1,'LOCAL-236-02']);
            const foreign236=await request236(sectionPath236,otherCatalogueOwner);
            assert.ok([403,404].includes(foreign236.status),await foreign236.clone().text());
            assert.ok(!(await foreign236.text()).includes(rows236[0].sourceWording));
            const foreignTail236=await request236(sectionPath236+'?page=2',otherCatalogueOwner);
            assert.ok([403,404].includes(foreignTail236.status),await foreignTail236.clone().text());
            assert.ok(!(await foreignTail236.text()).includes(rows236[100]!.sourceWording));
            await failure(await request236(publishPath236,catalogueMaker,publish236),403,'scope.denied');
            await failure(await request236(publishPath236,cataloguePublisher,
              {...publish236,expectedContentDigest:sha236('different content')}),409,'revision.stale');

            const published236=(await ok(await request236(publishPath236,cataloguePublisher,publish236))).value;
            assert.deepEqual([published236.programVersionId,published236.status,published236.createdByUserId,
              published236.approvedByUserId,published236.publicationReviewReference,published236.contentDigest],
              [versionId236,'PUBLISHED',catalogueMakerId,cataloguePublisherId,publish236.publicationReviewReference,contentDigest236]);
            assert.deepEqual((await ok(await request236(publishPath236,cataloguePublisher,publish236))).value,published236);
            const receipt236=await ok(await request236('/receipts/'+publish236.commandId,cataloguePublisher));
            assert.deepEqual([receipt236.found,receipt236.receipt.actorUserId,receipt236.receipt.policyId,
              receipt236.receipt.result.programVersionId,receipt236.receipt.result.status],
              [true,cataloguePublisherId,policy236.id,versionId236,'PUBLISHED']);
            const notOwned236=await ok(await request236('/receipts/'+publish236.commandId,catalogueMaker));
            assert.deepEqual([notOwned236.found,notOwned236.receipt],[false,null]);
            assert.equal(await db.nativeControlledCatalogueVersion.count({where:{firmId}}),1);
            assert.equal(await db.nativeControlledCatalogueProcedure.count({where:{firmId}}),rows236.length);
            assert.equal(await db.nativeControlledCatalogueCommand.count({where:{firmId}}),2);
            await assert.rejects(db.$executeRaw`UPDATE "NativeControlledCataloguePolicy" SET "manifestText"='[]'
              WHERE id=${policy236.id}::uuid`);
            await assert.rejects(db.$executeRaw`DELETE FROM "NativeControlledCatalogueVersion" WHERE id=${versionId236}::uuid`);

            if (process.env.RUN_NATIVE_INDEPENDENT_CATALOGUE_BROWSER==='1') {
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  stdio:'inherit',env:{...process.env,NATIVE_INDEPENDENT_CATALOGUE_ORIGIN:catalogueOrigin,
                    NATIVE_INDEPENDENT_CATALOGUE_PREPARER_COOKIE:catalogueMaker.cookie,
                    NATIVE_INDEPENDENT_CATALOGUE_PUBLISHER_COOKIE:cataloguePublisher.cookie,
                    NATIVE_INDEPENDENT_CATALOGUE_VERSION:'AS-SYNTHETIC-BROWSER-236',
                    NATIVE_INDEPENDENT_CATALOGUE_SOURCE_HASH:sourceHash236,
                    NATIVE_INDEPENDENT_CATALOGUE_CONTENT_DIGEST:contentDigest236,
                    NATIVE_INDEPENDENT_CATALOGUE_SECTION_NUMBER:'1',
                    NATIVE_INDEPENDENT_CATALOGUE_SYNTHETIC_TITLE:rows236[0].sectionTitle},
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native independent catalogue browser check failed.')));
              });
            }
            await db.roleGrant.updateMany({where:{userId:cataloguePublisherId,capability:'NATIVE_CONTROLLED_LIBRARY_MANAGE',
              firmId,clientId:null,engagementId:null,revokedAt:null},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            assert.equal((await ok(await request236('',cataloguePublisher))).canPrepare,false);
            await failure(await request236(publishPath236,cataloguePublisher,publish236),403,'scope.denied');
            await db.roleGrant.updateMany({where:{userId:cataloguePublisherId,capability:'NATIVE_CONTROLLED_LIBRARY_READ',
              firmId,clientId:null,engagementId:null,revokedAt:null},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            await failure(await request236(sectionPath236,cataloguePublisher),403,'scope.denied');
            const revokedTail236=await request236(sectionPath236+'?page=2',cataloguePublisher);
            assert.equal(revokedTail236.status,403,await revokedTail236.clone().text());
            assert.ok(!(await revokedTail236.text()).includes(rows236[100]!.sourceWording));
            const retainedCount236=await db.nativeControlledCatalogueCommand.count({where:{firmId}});
            await db.nativeControlledCataloguePolicyRevocation.create({data:{firmId,policyId:policy236.id,
              revokedByUserId:catalogueMakerId,reason:'Retire the isolated synthetic deployment policy.'}});
            await failure(await request236(),404,'not.found');
            const staleRead236=await request236(sectionPath236);
            assert.equal(staleRead236.status,404,await staleRead236.clone().text());
            assert.ok(!(await staleRead236.text()).includes(rows236[0].sourceWording));
            const staleWrite236=await request236(prepPath236,catalogueMaker,{...prepare236,
              version:'AS-WITHDRAWN-236',commandId:randomUUID()});
            assert.equal(staleWrite236.status,404,await staleWrite236.clone().text());
            assert.equal(await db.nativeControlledCatalogueCommand.count({where:{firmId}}),retainedCount236);
          } finally {
            await db.roleGrant.updateMany({where:{id:{in:catalogueGrants.map(g=>g.id)},revokedAt:null},
              data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
        });
      // 215–221 deliberately LAST in the paid listener: actual accepted GL changes accountingGeneration.
      await withPbcDraftListener(async bankOrigin => {
        const bankBase = bankOrigin+'/api/ui';
        const bankEngagement = '/engagements/'+engagementId;
        const bankPeriodId=planningBasis160PeriodId, bankAsOf='2026-12-31', bankCode='001';
        const bankPeriod=await db.clientReportingPeriod.findUniqueOrThrow({where:{id:bankPeriodId}});
        assert.deepEqual([bankPeriod.firmId,bankPeriod.clientId,bankPeriod.periodCode,bankPeriod.currency,bankPeriod.status,
          bankPeriod.endDate.toISOString().slice(0,10)],[firmId,clientId,'2026','QAR','DRAFT',bankAsOf]);
        assert.equal(await db.clientReportingBook.count({where:{firmId,clientId,periodId:bankPeriodId}}),0);
        const bankProfile=await db.accountingProfileRevision.findFirstOrThrow({where:{firmId,clientId},
          orderBy:{revision:'desc'}});
        assert.deepEqual([bankProfile.sourceMode,bankProfile.currency],['EXTERNAL_SOURCE','QAR']);
        const bankTb=await db.periodSourceDecision.findFirstOrThrow({
          where:{...pbcScope,periodId:bankPeriodId,currency:'QAR',entity:'HQ',dataset:{bookId:null}},
          orderBy:{generation:'desc'},include:{dataset:{include:{rows:{where:{accountCode:bankCode,entity:'HQ'}}}}},
        });
        assert.notEqual(bankTb.acceptedByUserId,bankTb.dataset.importedByUserId);
        assert.equal(bankTb.dataset.importState,'SEALED');
        assert.deepEqual(bankTb.dataset.rows.map(row=>[row.currency,row.amount.toFixed(6)]),[['QAR','100000.000000']]);
        assert.equal(await db.clientLedgerDecision.count({where:{...pbcScope,periodId:bankPeriodId}}),0);

        const bankReviewerId=randomUUID();
        await db.user.create({data:{id:bankReviewerId,email:'bank-control-reviewer-215@example.invalid',
          displayName:'Synthetic Bank Control Reviewer',role:'APPROVER'}});
        await db.membership.create({data:{...pbcScope,userId:bankReviewerId,role:'APPROVER'}});
        await db.practiceStaffGradeAssignment.create({data:{firmId,userId:bankReviewerId,grade:'AUDIT_MANAGER',
          effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser}});
        const bankAuth=await issuePbcStaff(bankReviewerId);
        const bankGrant=(userId:string,capability:string)=>db.roleGrant.create({data:{
          ...pbcScope,userId,capability,grantedBy:fixtureUser,
        }});
        const bankGrants=await Promise.all([
          bankGrant(bankReviewerId,'ENGAGEMENT_READ'),bankGrant(bankReviewerId,'FIELDWORK_WRITE'),
          bankGrant(bankReviewerId,'REVIEW_RESOLVE'),bankGrant(bankReviewerId,'FIELDWORK_FINALIZE'),
          bankGrant(pbcPreparerId,'NATIVE_BANK_SCHEDULE_PREPARE'),
          bankGrant(bankReviewerId,'NATIVE_BANK_SCHEDULE_REVIEW'),
        ]);
        const bankCall=(path:string,auth:Record<string,string>=pbcAuth,body?:unknown)=>fetch(bankBase+path,{
          method:body===undefined?'GET':'POST',headers:{...auth,...(body===undefined?{}:{'content-type':'application/json'})},
          ...(body===undefined?{}:{body:JSON.stringify(body)}),
        });
        const cashGL=(tag:string,amount:string)=>[
          'PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount',
          '2026,HQ,QAR,'+tag+',A,GL-'+tag+','+bankAsOf+',ERP,Synthetic,001,'+amount+',0,QAR,'+amount+','+amount,
          '2026,HQ,QAR,'+tag+',B,GL-'+tag+','+bankAsOf+',ERP,Synthetic,002,0,'+amount+',QAR,-'+amount+',-'+amount,
        ].join('\n');
        const bankGl=(mode:'preview'|'import',csv:string,proof?:{revision:string;fileSha256:string})=>{
          const form=new FormData();
          form.set('file',new Blob([csv],{type:'text/csv'}),'synthetic-general-ledger-215.csv');
          if(proof) {
            form.set('reviewed','true');form.set('revision',proof.revision);form.set('fileSha256',proof.fileSha256);
          }
          return fetch(bankBase+bankEngagement+'/general-ledger/'+mode,{method:'POST',headers:pbcAuth,body:form});
        };
        const acceptBankMovement=async(csv:string)=>{
          const preview=(await ok(await bankGl('preview',csv))).value;
          const fileDigest=sha256(Buffer.from(csv,'utf8'));
          assert.equal(preview.fileSha256,fileDigest);
          const imported=(await ok(await bankGl('import',csv,preview))).value;
          const batch=await db.clientLedgerBatch.findUniqueOrThrow({where:{id:imported.importBatchId}});
          assert.deepEqual([batch.firmId,batch.clientId,batch.engagementId,batch.periodId,batch.currency,batch.entity,batch.bookId,
            batch.importState,batch.rawFileSha256,batch.importedByUserId,batch.rowCount],
          [firmId,clientId,engagementId,bankPeriodId,'QAR','HQ',null,'SEALED',fileDigest,pbcPreparerId,2]);
          const approval='/gl-sources/'+batch.id+'/acceptance';
          const authorized=await ok(await bankCall(approval,bankAuth));
          assert.equal(authorized.canAccept,true);
          const importer=await ok(await bankCall(approval,pbcAuth));
          assert.equal(importer.canAccept,false);
          const acceptance={revision:authorized.revision,evidenceReference:'Synthetic independent ledger review '+batch.id,reviewed:true};
          assert.equal((await bankCall(approval,bankAuth,{...acceptance,revision:importer.revision})).status,409);
          assert.equal(await db.clientLedgerDecision.count({where:{batchId:batch.id}}),0);
          const decisionId=(await ok(await bankCall(approval,bankAuth,acceptance))).value;
          const decision=await db.clientLedgerDecision.findUniqueOrThrow({where:{id:decisionId}});
          const selected=await ok(await bankCall(approval,bankAuth));
          assert.deepEqual([decision.batchId,decision.acceptedByUserId,decision.sourceIdentityHash],
            [batch.id,bankReviewerId,batch.normalizedDatasetDigest]);
          assert.deepEqual([selected.selected.decisionId,selected.selected.importBatchId,selected.selected.trialBalanceDatasetId],
            [decision.id,batch.id,null]);
          return {batch,decision};
        };
        try {
          const currentBankGl=await acceptBankMovement(cashGL('CAPITAL-215','100000.000000'));
          const effectiveCash=await db.clientLedgerAccount.findFirstOrThrow({
            where:{firmId,clientId,chartId:currentBankGl.batch.chartId,accountCode:bankCode},
          });
          assert.deepEqual([effectiveCash.stableIdentity,effectiveCash.accountType,effectiveCash.normalBalance,
            effectiveCash.isPosting,effectiveCash.status],['FSA-CASH-160','ASSET','DEBIT',true,'ACTIVE']);
          const bankGlCash=await db.clientLedgerLine.findMany({where:{batchId:currentBankGl.batch.id,accountCode:bankCode}});
          assert.deepEqual(bankGlCash.map(row=>[row.debit.toFixed(6),row.credit.toFixed(6),row.functionalAmount.toFixed(6)]),
            [['100000.000000','0.000000','100000.000000']]);
          const statementAccountReference='SYN-ACCOUNT-CONTROL-215';
          const statementCsv=Buffer.from([
            'AS-BANK-STATEMENT-1,'+[bankPeriodId,bankCode,statementAccountReference,bankAsOf,'QAR'].join(','),
            'valueDate,sourceReference,description,signedAmount',
            bankAsOf+',OPENING,Opening balance,0.000000',
            bankAsOf+',SYN-STATEMENT-TRANSFER-215,Independently declared synthetic credit,100000.000000',
            bankAsOf+',CLOSING,Closing balance,100000.000000',
          ].join('\n'),'utf8');
          assert.notEqual(sha256(statementCsv),currentBankGl.batch.rawFileSha256);
          const bankSchedules=bankEngagement+'/native-bank-schedules';
          const recon=bankEngagement+'/fieldwork/bank-reconciliations';
          const assertComparisonOnly=(value: Record<string,unknown>) => {
            assert.equal(value.nativeBankReconciliationOnly,true);
            assert.equal(value.openingVerified,false);
            assert.equal(value.statementExternallyVerified,false);
            assert.equal(value.bankConfirmationEligible,false);
          };
          const basicBankFields={periodId:bankPeriodId,accountCode:bankCode,asOfDate:bankAsOf};
          const statementFields={...basicBankFields,statementAccountReference,
            statementCsvBase64:statementCsv.toString('base64'),statementDigest:sha256(statementCsv)};
          const scheduleIntent=(action:string,fields:object)=>({requestId:randomUUID(),action,fields});
          const schedulePreview=async(input:ReturnType<typeof scheduleIntent>,auth=pbcAuth)=>
            (await ok(await bankCall(bankSchedules+'/preview',auth,input))).value;
          const exactCommand=(input:object,proof:{reviewBasis:string;requestHash:string})=>({
            ...input,reviewBasis:proof.reviewBasis,expectedRequestHash:proof.requestHash,reviewed:true,
          });
          const scheduleExecute=async(input:object,proof:{reviewBasis:string;requestHash:string},auth=pbcAuth)=>
            (await ok(await bankCall(bankSchedules,auth,exactCommand(input,proof)))).value;
          const bankList=async()=>ok(await bankCall(bankSchedules,bankAuth));
          const browserBank=async(flag:string,overrides:Record<string,string>={})=>{
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                env:{...process.env,RUN_NATIVE_BANK_SCHEDULES_BROWSER:'0',RUN_NATIVE_BANK_RECONCILIATION_BROWSER:'0',[flag]:'1',
                  NATIVE_BANK_ORIGIN:bankOrigin,NATIVE_BANK_ENGAGEMENT_ID:engagementId,NATIVE_BANK_PREPARER_COOKIE:pbcAuth.cookie,
                  NATIVE_BANK_REVIEWER_COOKIE:bankAuth.cookie,NATIVE_BANK_PERIOD_ID:bankPeriodId,NATIVE_BANK_ACCOUNT_CODE:bankCode,
                  NATIVE_BANK_AS_OF_DATE:bankAsOf,NATIVE_BANK_STATEMENT_ACCOUNT_REFERENCE:statementAccountReference,
                  NATIVE_BANK_STATEMENT_CSV_BASE64:statementFields.statementCsvBase64,...overrides},
                stdio:'inherit',
              });
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native bank control browser proof failed.')));
            });
          };
          const initialBankList=await bankList();
          assertComparisonOnly(initialBankList);
          assert.equal(initialBankList.schedules.length,0);
          assert.ok(initialBankList.eligiblePeriods.some((p:{periodId:string;accounts:{accountCode:string}[]})=>
            p.periodId===bankPeriodId&&p.accounts.some(account=>account.accountCode===bankCode)));
          assert.equal((await bankCall(bankSchedules,pbcReviewerAuth)).status,403);
          assert.equal((await bankCall(bankSchedules.replace(engagementId,randomUUID()),bankAuth)).status,403);

          // Account 002 is a real posting counterpart: accepted GL movement and
          // accepted TB balance match exactly. Its approved classification is CAP,
          // never CASH; therefore equality of the controls cannot admit it.
          const counter=await db.clientLedgerAccount.findFirstOrThrow({where:{
            firmId,clientId,chartId:currentBankGl.batch.chartId,accountCode:'002',
          }});
          assert.deepEqual([counter.accountType,counter.normalBalance,counter.isPosting,counter.status],['EQUITY','CREDIT',true,'ACTIVE']);
          const counterLine=await db.clientLedgerLine.findFirstOrThrow({where:{
            batchId:currentBankGl.batch.id,accountCode:'002',
          }});
          const selectedBankTb=await db.periodSourceDecision.findFirstOrThrow({where:{
            firmId,clientId,engagementId,periodId:bankPeriodId,entity:'HQ',currency:'QAR',
          },orderBy:{generation:'desc'}});
          const counterTb=await db.periodDatasetRow.findFirstOrThrow({where:{datasetId:selectedBankTb.datasetId,accountCode:'002'}});
          assert.deepEqual([counterLine.functionalAmount.toFixed(6),counterTb.amount.toFixed(6)],['-100000.000000','-100000.000000']);
          const bankCashMap=await db.periodMapping.findFirstOrThrow({where:{
            firmId,clientId,engagementId,decisionId:selectedBankTb.id,chartId:currentBankGl.batch.chartId,review:{isNot:null},
          },orderBy:{version:'desc'},include:{review:true,allocations:true}});
          assert.ok(bankCashMap.review&&bankCashMap.review.reviewedByUserId!==bankCashMap.createdByUserId);
          assert.deepEqual(bankCashMap.allocations.filter(x=>['001','002'].includes(x.sourceAccountCode))
            .sort((a,b)=>a.sourceAccountCode.localeCompare(b.sourceAccountCode)).map(x=>
              [x.sourceAccountCode,x.destinationCode,x.statementSection,x.fraction.toFixed(6)]),
          [['001','CASH','ASSETS','1.000000'],['002','CAP','EQUITY','1.000000']]);
          assert.equal(initialBankList.eligiblePeriods.some((p:{periodId:string;accounts:{accountCode:string}[]})=>
            p.periodId===bankPeriodId&&p.accounts.some(account=>account.accountCode==='002')),false);
          const deniedCounter=scheduleIntent('PREPARE_LEDGER',{...basicBankFields,accountCode:'002'});
          const badCounter=await bankCall(bankSchedules+'/preview',pbcAuth,deniedCounter);
          assert.equal(badCounter.status,409);
          assert.equal(await db.nativeBankScheduleEvent.count({where:{engagementId,requestId:deniedCounter.requestId}}),0);

          const prepareLedger=scheduleIntent('PREPARE_LEDGER',basicBankFields);
          const prepareStatement=scheduleIntent('PREPARE_STATEMENT',statementFields);
          assert.equal((await bankCall(bankSchedules+'/preview',pbcAuth,{...prepareStatement,fields:{
            ...statementFields,statementAccountReference:'SYN-OTHER-ACCOUNT',
          }})).ok,false);
          assert.equal((await bankCall(bankSchedules+'/preview',pbcAuth,{...prepareStatement,fields:{
            ...statementFields,statementDigest:'0'.repeat(64),
          }})).ok,false);
          const inconsistentClosing=Buffer.from(statementCsv.toString('utf8').replace('Closing balance,100000.000000',
            'Closing balance,100000.000001'),'utf8');
          assert.equal((await bankCall(bankSchedules+'/preview',pbcAuth,{...prepareStatement,fields:{
            ...statementFields,statementCsvBase64:inconsistentClosing.toString('base64'),statementDigest:sha256(inconsistentClosing),
          }})).ok,false);
          assert.equal((await bankList()).schedules.length,0);

          if(process.env.RUN_NATIVE_BANK_SCHEDULES_BROWSER==='1') await browserBank('RUN_NATIVE_BANK_SCHEDULES_BROWSER');
          else {
            const approveSchedule=async(scheduleId:string)=>{
              const approval=scheduleIntent('APPROVE',{scheduleId,conclusion:'Independently reviewed exact synthetic closing control.'});
              assert.equal((await bankCall(bankSchedules+'/preview',pbcAuth,approval)).status,403);
              const proof=await schedulePreview(approval,bankAuth);
              assert.match(proof.requestHash,/^[a-f0-9]{64}$/);
              const accepted=await scheduleExecute(approval,proof,bankAuth);
              assert.deepEqual([accepted.scheduleId,accepted.status],[scheduleId,'APPROVED']);
              const lookup=bankSchedules+'/receipts/'+approval.requestId+'?requestHash='+proof.requestHash;
              const recovery=await ok(await bankCall(lookup,bankAuth));
              assert.equal(recovery.found,true);
              assert.equal(recovery.receipt.scheduleId,scheduleId);
              const foreign=await bankCall(lookup,pbcAuth);
              assert.ok(foreign.status===403||!(await ok(foreign)).found);
            };
            const ledgerPrepared=await schedulePreview(prepareLedger);
            assert.match(ledgerPrepared.reviewBasis,/^[a-f0-9]{64}$/);
            assert.equal((await bankCall(bankSchedules,pbcAuth,exactCommand(prepareLedger,
              {...ledgerPrepared,requestHash:'0'.repeat(64)}))).status,409);
            const ledger=await scheduleExecute(prepareLedger,ledgerPrepared);
            assert.equal(ledger.status,'DRAFT');
            await approveSchedule(ledger.scheduleId);
            const statementPrepared=await schedulePreview(prepareStatement);
            assert.match(statementPrepared.reviewBasis,/^[a-f0-9]{64}$/);
            assert.equal(JSON.stringify(statementPrepared).includes(statementFields.statementCsvBase64),false);
            const statement=await scheduleExecute(prepareStatement,statementPrepared);
            assert.equal(statement.status,'DRAFT');
            await approveSchedule(statement.scheduleId);
          }

          const approved=await bankList();
          assertComparisonOnly(approved);
          assert.equal(approved.schedules.length,2);
          const approvedLedger=approved.schedules.find((row:{kind:string})=>row.kind==='BANK_LEDGER');
          const approvedStatement=approved.schedules.find((row:{kind:string})=>row.kind==='BANK_STATEMENT');
          assert.ok(approvedLedger&&approvedStatement);
          assert.deepEqual([approvedLedger.status,approvedStatement.status],['APPROVED','APPROVED']);
          const ledgerScheduleId=approvedLedger.scheduleId??approvedLedger.id;
          const statementScheduleId=approvedStatement.scheduleId??approvedStatement.id;
          assert.notEqual(ledgerScheduleId,statementScheduleId);
          const scheduleRows=await db.$queryRaw<{
            id:string;scheduleId:string;action:string;actorUserId:string;statementBytes:Uint8Array|null;sourceDigest:string;
          }[]>`SELECT id,"scheduleId",action,"actorUserId","statementBytes","sourceDigest" FROM "NativeBankScheduleEvent"
            WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid`;
          assert.equal(scheduleRows.length,4);
          const ledgerPrepareNative=scheduleRows.find(row=>row.scheduleId===ledgerScheduleId&&row.action==='PREPARE_LEDGER');
          const statementPrepareNative=scheduleRows.find(row=>row.scheduleId===statementScheduleId&&row.action==='PREPARE_STATEMENT');
          assert.ok(ledgerPrepareNative&&statementPrepareNative);
          assert.equal(ledgerPrepareNative.actorUserId,pbcPreparerId);
          assert.equal(statementPrepareNative.actorUserId,pbcPreparerId);
          assert.equal(ledgerPrepareNative.statementBytes,null);
          assert.ok(statementPrepareNative.statementBytes);
          assert.deepEqual(Buffer.from(statementPrepareNative.statementBytes),statementCsv);
          assert.match(ledgerPrepareNative.sourceDigest,/^[a-f0-9]{64}$/);
          assert.match(statementPrepareNative.sourceDigest,/^[a-f0-9]{64}$/);
          assert.notEqual(ledgerPrepareNative.sourceDigest,statementPrepareNative.sourceDigest);
          assert.deepEqual(scheduleRows.filter(row=>row.action==='APPROVE').map(row=>[row.actorUserId,row.scheduleId])
            .sort((a,b)=>a[1]!.localeCompare(b[1]!)),[ledgerScheduleId,statementScheduleId].sort().map(id=>[bankReviewerId,id]));
          const sourceItems=[...approvedLedger.reconciliationItems,...approvedStatement.reconciliationItems];
          assert.equal(sourceItems.length,2);
          assert.deepEqual(sourceItems.map(row=>[row.itemType,row.signedAmount,row.sourceScheduleId]),
            [['LEDGER','100000.000000',ledgerScheduleId],['STATEMENT','100000.000000',statementScheduleId]]);
          assert.notEqual(sourceItems[0].stableItemId,sourceItems[1].stableItemId);

          const {nativeBankCompletionEvidence}=await import('../../../packages/server/src/modules/fieldwork/public.js');
          const completionBank=(scope=pbcScope)=>db.$transaction(tx=>nativeBankCompletionEvidence(tx,scope));
          assert.deepEqual(await completionBank(),{state:'NO_NATIVE_RECONCILIATIONS'});
          const beforeRecon=await ok(await bankCall(recon+'/command-state',pbcAuth));
          assertComparisonOnly(beforeRecon);
          assert.deepEqual([beforeRecon.engagementId,beforeRecon.clientId,beforeRecon.canCreate,beforeRecon.record],
            [engagementId,clientId,true,null]);
          const create={procedureId:null,ledgerScheduleId,statementScheduleId,asOfDate:bankAsOf,items:sourceItems};
          const createCommand={requestId:randomUUID(),expectedGeneration:beforeRecon.expectedGeneration,
            reviewBasis:beforeRecon.reviewBasis,create,review:null};
          const wrongInputs={...create,items:[{...sourceItems[0],signedAmount:'99999.999999'},sourceItems[1]]};
          const modified=await bankCall(recon+'/create/preview',pbcAuth,{...createCommand,create:wrongInputs});
          assert.ok(!modified.ok||!(await ok(modified)).value.canProceed);
          const createProof=(await ok(await bankCall(recon+'/create/preview',pbcAuth,createCommand))).value;
          assert.equal(createProof.canProceed,true);
          assert.equal(createProof.action,'CREATE');
          assert.match(createProof.requestHash,/^[a-f0-9]{64}$/);
          assert.equal((await bankCall(recon+'/create',pbcAuth,exactCommand(createCommand,
            {...createProof,requestHash:'0'.repeat(64)}))).status,409);
          assert.equal((await ok(await bankCall(recon+'?offset=0&limit=25',bankAuth))).total,0);

          let reconciliationId:string;
          if(process.env.RUN_NATIVE_BANK_RECONCILIATION_BROWSER==='1') {
            await browserBank('RUN_NATIVE_BANK_RECONCILIATION_BROWSER',{NATIVE_BANK_LEDGER_SCHEDULE_ID:ledgerScheduleId,
              NATIVE_BANK_STATEMENT_SCHEDULE_ID:statementScheduleId});
            const reviewedPage=await ok(await bankCall(recon+'?offset=0&limit=25',bankAuth));
            assert.equal(reviewedPage.rows.length,1);
            reconciliationId=reviewedPage.rows[0].id;
          } else {
            const committed=(await ok(await bankCall(recon+'/create',pbcAuth,exactCommand(createCommand,createProof)))).value;
            reconciliationId=committed.bankReconciliationId;
            assert.equal(committed.actorId,pbcPreparerId);
            assert.equal(committed.result.createdByUserId,pbcPreparerId);
            assert.equal(committed.result.reviewedByUserId,null);
            assert.equal(committed.result.procedureId,null);
            assert.deepEqual(await completionBank(),{state:'NATIVE_RECONCILIATIONS',reviews:[],pending:1,stale:0});

            assert.deepEqual((await ok(await bankCall(recon+'/create',pbcAuth,exactCommand(createCommand,createProof)))).value,committed);
            const receipt=(action:string,id:string,hash:string)=>recon+'/receipts/'+id+'?requestHash='+hash+'&action='+action;
            const ownCreate=await ok(await bankCall(receipt('CREATE',createCommand.requestId,createProof.requestHash),pbcAuth));
            assert.equal(ownCreate.found,true);
            assert.deepEqual(ownCreate.receipt,committed);
            const nonCreator=await bankCall(receipt('CREATE',createCommand.requestId,createProof.requestHash),bankAuth);
            assert.ok(nonCreator.status===403||!(await ok(nonCreator)).found);

            const reviewRoot=recon+'/'+reconciliationId+'/review';
            const reviewState=await ok(await bankCall(recon+'/command-state?reconciliationId='+reconciliationId,bankAuth));
            assert.equal(reviewState.canReview,true);
            const requestReview={requestId:randomUUID(),expectedGeneration:reviewState.expectedGeneration,
              reviewBasis:reviewState.reviewBasis,create:null,review:{reconciliationId,decision:'APPROVED',
                conclusion:'Independently reviewed matching synthetic closing controls, no external statement or opening assurance.'}};
            const self=await bankCall(reviewRoot+'/preview',pbcAuth,requestReview);
            assert.ok(!self.ok||!(await ok(self)).value.canProceed);
            const reviewProof=(await ok(await bankCall(reviewRoot+'/preview',bankAuth,requestReview))).value;
            assert.equal(reviewProof.canProceed,true);
            const review=(await ok(await bankCall(reviewRoot,bankAuth,exactCommand(requestReview,reviewProof)))).value;
            assert.equal(review.actorId,bankReviewerId);
            assert.equal(review.result.reviewedByUserId,bankReviewerId);
            const recovered=await ok(await bankCall(receipt('REVIEW',requestReview.requestId,reviewProof.requestHash),bankAuth));
            assert.equal(recovered.found,true);
            assert.deepEqual(recovered.receipt,review);
            assert.deepEqual((await ok(await bankCall(reviewRoot,bankAuth,exactCommand(requestReview,reviewProof)))).value,review);
          }

          const reconList=await ok(await bankCall(recon+'?offset=0&limit=25',bankAuth));
          assertComparisonOnly(reconList);
          assert.deepEqual([reconList.total,reconList.rows[0].id,reconList.rows[0].status],[1,reconciliationId,'APPROVED']);
          const reconDetail=await ok(await bankCall(recon+'/'+reconciliationId+'?offset=0&limit=100',bankAuth));
          assertComparisonOnly(reconDetail);
          assert.deepEqual([reconDetail.ledgerScheduleId,reconDetail.statementScheduleId,reconDetail.total],
            [ledgerScheduleId,statementScheduleId,2]);
          assert.deepEqual([reconDetail.reconciliation.createdByUserId,reconDetail.reconciliation.reviewedByUserId,
            reconDetail.reconciliation.ledgerBalance,reconDetail.reconciliation.statementBalance,reconDetail.reconciliation.timingItemTotal,
            reconDetail.reconciliation.proposedCorrectionTotal,reconDetail.reconciliation.residual],
          [pbcPreparerId,bankReviewerId,'100000.000000','100000.000000','0.000000','0.000000','0.000000']);
          assert.deepEqual(reconDetail.items.map((row:{stableItemId:string})=>row.stableItemId).sort(),
            sourceItems.map(row=>row.stableItemId).sort());
          assert.equal((await bankCall(recon.replace(engagementId,randomUUID()),bankAuth)).status,403);
          assert.equal((await bankCall(recon+'/'+reconciliationId,pbcReviewerAuth)).status,403);
          assert.equal((await bankCall(recon+'?limit=26',bankAuth)).status,400);

          const persistedRecon=await db.$queryRaw<{
            id:string;action:string;actorUserId:string;ledgerScheduleId:string;statementScheduleId:string;sourceFingerprint:string;
          }[]>`SELECT id,action,"actorUserId","ledgerScheduleId","statementScheduleId","sourceFingerprint"
            FROM "NativeBankReconciliationEvent" WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid
            AND "engagementId"=${engagementId}::uuid AND "reconciliationId"=${reconciliationId}::uuid ORDER BY action`;
          assert.deepEqual(persistedRecon.map(row=>[row.action,row.actorUserId,row.ledgerScheduleId,row.statementScheduleId]),[
            ['CREATE',pbcPreparerId,ledgerScheduleId,statementScheduleId],
            ['REVIEW',bankReviewerId,ledgerScheduleId,statementScheduleId],
          ]);
          assert.match(persistedRecon[0]!.sourceFingerprint,/^[a-f0-9]{64}$/);
          assert.equal(persistedRecon[0]!.sourceFingerprint,persistedRecon[1]!.sourceFingerprint);
          assert.deepEqual(await completionBank(),{state:'NATIVE_RECONCILIATIONS',pending:0,stale:0,reviews:[{
            reconciliationId,reviewId:persistedRecon[1]!.id,ledgerScheduleId,statementScheduleId,
            sourceFingerprint:persistedRecon[1]!.sourceFingerprint,
          }]});
          assert.deepEqual(await completionBank({...pbcScope,clientId:randomUUID()}),{state:'NO_NATIVE_RECONCILIATIONS'});


          // 184 is a separate eligibility decision. Existing bank approvals never change.
          const bookedApprovalUserId=randomUUID();
          await db.user.create({data:{id:bookedApprovalUserId,email:'booked-source-reviewer-184@example.invalid',
            displayName:'Synthetic Booked Source Reviewer',role:'APPROVER'}});
          await db.membership.create({data:{...pbcScope,userId:bookedApprovalUserId,role:'APPROVER'}});
          await db.practiceStaffGradeAssignment.create({data:{firmId,userId:bookedApprovalUserId,
            grade:'AUDIT_MANAGER',effectiveFrom:new Date('2025-01-01'),assignedBy:fixtureUser}});
          const bookedApprover=await issuePbcStaff(bookedApprovalUserId);
          const bookedGrants=await Promise.all([
            bankGrant(bookedApprovalUserId,'ENGAGEMENT_READ'),
            bankGrant(bookedApprovalUserId,'FIELDWORK_WRITE'),
            bankGrant(bookedApprovalUserId,'REVIEW_RESOLVE'),
            bankGrant(bookedApprovalUserId,'NATIVE_BANK_SOURCE_APPROVE'),
            bankGrant(pbcPreparerId,'NATIVE_CONFIRMATION_PREPARE'),
          ]);
          const bookedPreparerGrant=bookedGrants[4]!;
          const originalBankSources=bankEngagement+'/confirmations/bank-sources';
          const sourceList=()=>bankCall(originalBankSources+'?page=0&pageSize=5',pbcAuth).then(ok);
          const sourceDetail=()=>bankCall(originalBankSources+'/'+reconciliationId,pbcAuth).then(ok);
          const registeredConfirmations=()=>db.nativeManualConfirmationRegistration.count({where:pbcScope});
          const beforeBankSourceConfirmations=await registeredConfirmations();
          const cutoffDocumentDate='2027-01-02';
          const cutoffGlWithDates=cashGL('CAPITAL-STALE-221','99999.000000').split('\n')
            .map((line,index)=>line+','+(index===0?'DocumentDate':cutoffDocumentDate)).join('\n');
          let newer:Awaited<ReturnType<typeof acceptBankMovement>>;
          const assertBookedSourceLimits=(root:Record<string,unknown>)=>assert.deepEqual(
            [root.nativeZeroOpeningBookedSourceOnly,root.openingVerified,root.statementExternallyVerified,root.canDispatch],
            [true,false,false,false],
          );
          const assertUnusableBankSource=(record:{eligible:boolean;bookedAmount:string|null;snapshotSha256:string|null;blocker:string|null})=>{
            assert.deepEqual([record.eligible,record.bookedAmount,record.snapshotSha256],[false,null,null]);
            assert.equal(typeof record.blocker,'string');
            assert.ok(record.blocker!.trim());
          };
          try {
            const approvalRoot=bankEngagement+'/native-bank-source-approvals';
            const approvalDraft={requestId:randomUUID(),reconciliationId,
              reason:'Independently reviewed exact zero-declared-opening booked-balance arithmetic and retained sources.'};
            const beforeSource=await sourceDetail();
            assertBookedSourceLimits(beforeSource);
            assertUnusableBankSource(beforeSource);
            assert.equal(beforeSource.reconciliationId,reconciliationId);
            const beforeList=await sourceList();
            assertBookedSourceLimits(beforeList);
            assert.deepEqual([beforeList.engagementId,beforeList.page,beforeList.pageSize,beforeList.total],[engagementId,0,5,1]);
            assert.equal(beforeList.sources.length,1);
            assertUnusableBankSource(beforeList.sources[0]);
            for(const [page,pageSize] of [[1,1],[100000,5]] as const){
              const absent=await ok(await bankCall(originalBankSources+'?page='+page+'&pageSize='+pageSize,pbcAuth));
              assert.deepEqual([absent.page,absent.pageSize,absent.total,absent.sources],[page,pageSize,1,[]]);
            }
            assert.equal((await bankCall(originalBankSources+'?page=100001&pageSize=5',pbcAuth)).status,400);
            assert.equal((await bankCall(originalBankSources,bankAuth)).status,403);
            assert.equal((await bankCall(originalBankSources,pbcReviewerAuth)).status,403);
            assert.equal((await bankCall(originalBankSources+'/'+randomUUID(),pbcAuth)).status,403);
            assert.equal((await bankCall(originalBankSources.replace(engagementId,randomUUID()),pbcAuth)).status,403);
            assert.equal((await bankCall(originalBankSources+'?page=0&pageSize=6',pbcAuth)).status,400);
            assert.equal((await bankCall(approvalRoot+'/preview',pbcAuth,approvalDraft)).status,403);
            assert.equal((await bankCall(approvalRoot+'/preview',bankAuth,approvalDraft)).status,403);
            const reviewerGrant=await bankGrant(bankReviewerId,'NATIVE_BANK_SOURCE_APPROVE');
            try{
              const reviewState=await ok(await bankCall(approvalRoot,bankAuth));
              assert.deepEqual(reviewState.candidates,[]);
              assert.equal((await bankCall(approvalRoot+'/preview',bankAuth,approvalDraft)).status,403);
            }finally{
              await db.roleGrant.update({where:{id:reviewerGrant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            }
            const state=await ok(await bankCall(approvalRoot,bookedApprover));
            assert.ok(state.candidates.some((candidate:{reconciliationId:string})=>candidate.reconciliationId===reconciliationId));
            let originalApprovalLookup:string|undefined;
            if(process.env.RUN_NATIVE_BOOKED_SOURCE_BROWSER==='1'){
              await new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_BOOKED_SOURCE_ORIGIN:bankOrigin,NATIVE_BOOKED_SOURCE_ENGAGEMENT_ID:engagementId,
                    NATIVE_BOOKED_SOURCE_APPROVER_COOKIE:bookedApprover.cookie,NATIVE_BOOKED_SOURCE_PREPARER_COOKIE:pbcAuth.cookie,
                    NATIVE_BOOKED_SOURCE_RECONCILIATION_ID:reconciliationId,NATIVE_BOOKED_SOURCE_BOOKED_AMOUNT:'100000.000000'},
                  stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native booked-source browser proof failed.')));
              });
            } else {
              const bookProof=(await ok(await bankCall(approvalRoot+'/preview',bookedApprover,approvalDraft))).value;
              assert.deepEqual([bookProof.requestId,bookProof.engagementId,bookProof.reconciliationId,bookProof.canProceed],
                [approvalDraft.requestId,engagementId,reconciliationId,true]);
              assert.match(bookProof.reviewBasis,/^[0-9a-f]{64}$/);
              assert.match(bookProof.requestHash,/^[0-9a-f]{64}$/);
              assert.equal((await bankCall(approvalRoot+'/actions',bookedApprover,approvalDraft)).status,400);
              assert.equal((await bankCall(approvalRoot+'/actions',bookedApprover,
                exactCommand(approvalDraft,{...bookProof,requestHash:'0'.repeat(64)}))).status,409);
              assertUnusableBankSource(await sourceDetail());
              const approvalCommand=exactCommand(approvalDraft,bookProof);
              const receipt=(await ok(await bankCall(approvalRoot+'/actions',bookedApprover,approvalCommand))).value;
              assert.deepEqual([receipt.actorUserId,receipt.reconciliationId,receipt.requestId,receipt.requestHash],
                [bookedApprovalUserId,reconciliationId,approvalDraft.requestId,bookProof.requestHash]);
              assert.deepEqual((await ok(await bankCall(approvalRoot+'/actions',bookedApprover,approvalCommand))).value,receipt);
              originalApprovalLookup=approvalRoot+'/receipts/'+approvalDraft.requestId+'?requestHash='+bookProof.requestHash;
              const recovery=await ok(await bankCall(originalApprovalLookup,bookedApprover));
              assert.equal(recovery.found,true);
              assert.deepEqual(recovery.receipt,receipt);
              assert.equal((await bankCall(originalApprovalLookup,pbcAuth)).status,403);
            }
            const approvedOption=await sourceDetail();
            assertBookedSourceLimits(approvedOption);
            assert.deepEqual([approvedOption.reconciliationId,approvedOption.sourceAsOfDate,approvedOption.entityIdentifier,
              approvedOption.currency,approvedOption.bookedAmount,approvedOption.ledgerScheduleId,approvedOption.statementScheduleId,
              approvedOption.eligible,approvedOption.blocker],
              [reconciliationId,bankAsOf,'HQ','QAR','100000.000000',ledgerScheduleId,statementScheduleId,true,null]);
            assert.match(approvedOption.snapshotSha256,/^[a-f0-9]{64}$/);
            const exposed=JSON.stringify(approvedOption);
            assert.equal(exposed.includes(statementFields.statementCsvBase64),false);
            assert.equal(exposed.includes(statementAccountReference),false);
            assert.equal(exposed.includes('SYN-STATEMENT-TRANSFER-215'),false);
            const finalList=await sourceList();
            assert.equal(finalList.total,1);
            assertBookedSourceLimits(finalList);
            assert.deepEqual(finalList.sources.map((option:{reconciliationId:string;bookedAmount:string;snapshotSha256:string;eligible:boolean})=>
              [option.reconciliationId,option.bookedAmount,option.snapshotSha256,option.eligible]),
              [[reconciliationId,approvedOption.bookedAmount,approvedOption.snapshotSha256,true]]);
            const bookingProof=await db.$queryRaw<{
              reconciliationId:string;reconciliationReviewId:string;sourceFingerprint:string;snapshotSha256:string;actorUserId:string;
            }[]>`SELECT "reconciliationId","reconciliationReviewId","sourceFingerprint","snapshotSha256","actorUserId"
              FROM "NativeZeroOpeningBookedSourceApproval"
              WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid
              AND "reconciliationId"=${reconciliationId}::uuid`;
            assert.deepEqual(bookingProof,[{reconciliationId,reconciliationReviewId:persistedRecon[1]!.id,
              sourceFingerprint:persistedRecon[1]!.sourceFingerprint,snapshotSha256:approvedOption.snapshotSha256,actorUserId:bookedApprovalUserId}]);
            assert.equal(await registeredConfirmations(),beforeBankSourceConfirmations);
          // Current accepted GL is explicitly superseded by a real independently accepted mismatching source.
          // Prior receipts and review rows survive, but no fresh comparison may fall back to the old source.
          newer=await acceptBankMovement(cutoffGlWithDates);
          assert.notEqual(newer.decision.id,currentBankGl.decision.id);
          assert.equal((await db.periodSourceDecision.findFirstOrThrow({
            where:{...pbcScope,periodId:bankPeriodId,currency:'QAR',entity:'HQ',dataset:{bookId:null}},orderBy:{generation:'desc'},
          })).id,bankTb.id);
          assert.equal((await bankCall(recon+'/command-state?reconciliationId='+reconciliationId,bankAuth)).status,409);
          const staleState=await ok(await bankCall(recon+'/command-state',bankAuth));
          assert.equal(staleState.canCreate,false);
          assert.equal(staleState.canReview,false);
          assert.notEqual(staleState.expectedGeneration,beforeRecon.expectedGeneration);
          assert.deepEqual(await completionBank(),{state:'NATIVE_RECONCILIATIONS',reviews:[],pending:0,stale:1},
            'A superseding accepted ledger withdraws current proof without dropping retained history.');

          assert.equal(await db.clientLedgerDecision.count({where:{...pbcScope,periodId:bankPeriodId}}),2);
            const supersededOption=await sourceDetail();
            assert.equal(supersededOption.reconciliationId,reconciliationId);
            assertBookedSourceLimits(supersededOption);
            assertUnusableBankSource(supersededOption);
            const supersededList=await sourceList();
            assert.equal(supersededList.total,1);
            assertBookedSourceLimits(supersededList);
            assert.equal(supersededList.sources.length,1);
            assert.equal(supersededList.sources[0].reconciliationId,reconciliationId);
            assertUnusableBankSource(supersededList.sources[0]);
            const physicalAfter=await db.$queryRaw<{snapshotSha256:string}[]>`SELECT "snapshotSha256"
              FROM "NativeZeroOpeningBookedSourceApproval"
              WHERE "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid AND "engagementId"=${engagementId}::uuid
              AND "reconciliationId"=${reconciliationId}::uuid`;
            assert.deepEqual(physicalAfter,[{snapshotSha256:approvedOption.snapshotSha256}]);
            if(originalApprovalLookup) assert.equal((await ok(await bankCall(originalApprovalLookup,bookedApprover))).found,true);
            assert.equal(await registeredConfirmations(),beforeBankSourceConfirmations);
            await db.roleGrant.update({where:{id:bookedPreparerGrant.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            const broadOnly=await db.roleGrant.create({data:{firmId,clientId,userId:pbcPreparerId,
              capability:'NATIVE_CONFIRMATION_PREPARE',grantedBy:fixtureUser}});
            try{
              assert.equal((await bankCall(originalBankSources+'/'+reconciliationId,pbcAuth)).status,403);
            }finally{
              await db.roleGrant.update({where:{id:broadOnly.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            }
          } finally {
            await db.roleGrant.updateMany({where:{id:{in:bookedGrants.map(row=>row.id)},revokedAt:null},
              data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
          const cutoffCash=await db.clientLedgerLine.findFirstOrThrow({
            where:{batchId:newer.batch.id,accountCode:bankCode},
            include:{journal:true},
          });
          assert.deepEqual([cutoffCash.originalCurrency,cutoffCash.functionalAmount.toFixed(6),
            cutoffCash.journal.postingDate.toISOString().slice(0,10),cutoffCash.journal.documentDate?.toISOString().slice(0,10),
            cutoffCash.journal.serviceDate,newer.batch.rawFileSha256],
          ['QAR','99999.000000',bankAsOf,cutoffDocumentDate,null,sha256(Buffer.from(cutoffGlWithDates,'utf8'))]);
          const cutoffCashAccount=await db.clientLedgerAccount.findFirstOrThrow({where:{
            firmId,clientId,chartId:newer.batch.chartId,accountCode:bankCode,
          }});
          assert.deepEqual([cutoffCashAccount.stableIdentity,cutoffCashAccount.status,cutoffCashAccount.isPosting],
            ['FSA-CASH-160','ACTIVE',true]);
          const [currentPlanning]=await db.$queryRaw<{basis:{assessmentId:string;sourceDecisionId:string;datasetId:string;
            accountingGeneration:string;mappingId:string;mappingVersion:number;datasetDigest:string}|null}[]>`SELECT native_manual_result_planning_basis(
              ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid) AS basis`;
          assert.ok(currentPlanning?.basis);
          assert.deepEqual([currentPlanning.basis.sourceDecisionId,currentPlanning.basis.datasetId],[bankTb.id,bankTb.datasetId]);
          assert.match(currentPlanning.basis.accountingGeneration,/^[1-9][0-9]*$/);
          const cutoffReviewerId=bankReviewerId;
          const cutoffReviewerAuth=bankAuth;
          const widerCutoff=await db.roleGrant.create({data:{firmId,clientId,userId:cutoffReviewerId,
            capability:'NATIVE_GL_CUTOFF_REVIEW',grantedBy:fixtureUser}});
          try { assert.equal((await bankCall(bankEngagement+'/native-gl-cutoff',cutoffReviewerAuth)).status,403); }
          finally { await db.roleGrant.update({where:{id:widerCutoff.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}}); }
          const cutoffGrants=await Promise.all([
            bankGrant(pbcPreparerId,'NATIVE_MANUAL_PROCEDURE_AUTHOR'),
            bankGrant(cutoffReviewerId,'NATIVE_MANUAL_PROCEDURE_PUBLISH'),
            bankGrant(pbcPreparerId,'NATIVE_GL_CUTOFF_PREPARE'),
            bankGrant(cutoffReviewerId,'NATIVE_GL_CUTOFF_REVIEW'),
          ]);
          try {
            const manualPath=bankEngagement+'/native-manual-procedures';
            const freshApplicableCutoff=async(code:string)=>{
              const author={requestId:randomUUID(),code,title:'Booked and recorded synthetic document dates',
                wording:'Compare the booked transaction date with the document date recorded on the accepted external ledger.',
                rationale:'Capture a date discrepancy only; this does not inspect a document or assess shipping or clearance.'};
              const sourceProof=await ok(await bankCall(manualPath+'/definitions/preview',pbcAuth,author));
              const definition=await ok(await bankCall(manualPath+'/definitions',pbcAuth,
                {...author,reviewed:true,reviewBasis:sourceProof.reviewBasis}));
              const publish=async(kind:'PUBLISH'|'APPLICABLE',publicationId:string|null)=>{
                const decision={requestId:randomUUID(),definitionId:definition.definitionId,kind,publicationId,
                  rationale:'Independently reviewed this exact scope-limited date-comparison purpose.'};
                const proof=await ok(await bankCall(manualPath+'/decisions/preview',cutoffReviewerAuth,decision));
                return ok(await bankCall(manualPath+'/decisions',cutoffReviewerAuth,{...decision,reviewed:true,reviewBasis:proof.reviewBasis}));
              };
              const publication=await publish('PUBLISH',null);
              const applicability=await publish('APPLICABLE',publication.recordId);
              return {procedureId:definition.definitionId as string,publicationId:publication.recordId as string,
                applicabilityId:applicability.recordId as string};
            };
            const cutoffProcedure=await freshApplicableCutoff('MANUAL-GL-CUTOFF-225');
            const glCutoff=bankEngagement+'/native-gl-cutoff';
            const cutoffIntent=(action:string,fields:object)=>({requestId:randomUUID(),action,fields});
            const cutoffPreview=async(input:ReturnType<typeof cutoffIntent>,auth=pbcAuth)=>
              (await ok(await bankCall(glCutoff+'/preview',auth,input))).value;
            const executeCutoff=async(input:ReturnType<typeof cutoffIntent>,proof:{reviewBasis:string;requestHash:string},auth=pbcAuth)=>
              (await ok(await bankCall(glCutoff+'/actions',auth,exactCommand(input,proof)))).value;
            const cutoffState=async(auth=pbcAuth)=>ok(await bankCall(glCutoff,auth));
            const cutoffReceipt=async(requestId:string,requestHash:string,auth=pbcAuth)=>ok(await bankCall(
              glCutoff+'/receipts/'+requestId+'?requestHash='+requestHash,auth));
            const cutoffFlags=(value:Record<string,unknown>)=>{
              assert.deepEqual([value.nativeGlCutOffOnly,value.documentArtifactVerified,value.shippingEvidenceAvailable,
                value.balancesReconciled,value.cutOffClearanceAvailable],[true,false,false,false,false]);
            };
            const glState=await cutoffState();
            cutoffFlags(glState);
            assert.ok(glState.eligibleSources.some((source:{periodId:string;accountCode:string;asOfDate:string})=>
              source.periodId===bankPeriodId&&source.accountCode===bankCode&&source.asOfDate===bankAsOf));
            assert.ok(glState.procedures.some((source:{procedureId:string})=>source.procedureId===cutoffProcedure.procedureId));
            assert.equal((await bankCall(glCutoff,pbcReviewerAuth)).status,403);
            assert.equal((await bankCall(glCutoff.replace(engagementId,randomUUID()),cutoffReviewerAuth)).status,403);

            const prepareSchedule=cutoffIntent('PREPARE_SCHEDULE',{periodId:bankPeriodId,accountCode:bankCode,asOfDate:bankAsOf});
            assert.equal((await bankCall(glCutoff+'/preview',cutoffReviewerAuth,prepareSchedule)).status,403);
            const scheduleProof=await cutoffPreview(prepareSchedule);
            assert.equal(scheduleProof.canProceed,true);
            assert.match(scheduleProof.requestHash,/^[a-f0-9]{64}$/);
            assert.equal((await bankCall(glCutoff+'/actions',pbcAuth,{...exactCommand(prepareSchedule,scheduleProof),
              expectedRequestHash:'0'.repeat(64)})).status,409);
            const drafted=await executeCutoff(prepareSchedule,scheduleProof);
            assert.ok(drafted.scheduleId);
            const cutoffScheduleId=drafted.scheduleId as string;
            const draftedState=await cutoffState(cutoffReviewerAuth);
            const exactSchedule=draftedState.schedules.find((row:{scheduleId:string})=>row.scheduleId===cutoffScheduleId);
            assert.deepEqual([exactSchedule.status,exactSchedule.periodId,exactSchedule.accountCode,exactSchedule.populationCount],
              ['DRAFT',bankPeriodId,bankCode,1]);
            assert.equal(exactSchedule.rows.length,1);
            assert.deepEqual(exactSchedule.rows.map((row:{sourceRowId:string;journalId:string;postingDate:string;documentDate:string;signedAmount:string})=>
              [row.sourceRowId,row.journalId,row.postingDate,row.documentDate,row.signedAmount]),
            [[cutoffCash.id,cutoffCash.journal.id,bankAsOf,cutoffDocumentDate,'99999.000000']]);
            assert.match(exactSchedule.sourceDigest,/^[a-f0-9]{64}$/);
            const approval=cutoffIntent('APPROVE_SCHEDULE',{scheduleId:cutoffScheduleId,
              conclusion:'Independently reviewed the complete scoped transaction row and recorded dates, no other evidence asserted.'});
            assert.equal((await bankCall(glCutoff+'/preview',pbcAuth,approval)).status,403);
            const approvalProof=await cutoffPreview(approval,cutoffReviewerAuth);
            const approved=await executeCutoff(approval,approvalProof,cutoffReviewerAuth);
            assert.equal(approved.scheduleId,cutoffScheduleId);
            assert.equal((await cutoffReceipt(approval.requestId,approvalProof.requestHash,cutoffReviewerAuth)).found,true);
            const approvedState=await cutoffState();
            assert.equal(approvedState.schedules.find((row:{scheduleId:string})=>row.scheduleId===cutoffScheduleId).status,'APPROVED');

            const createSample=async(procedureId:string)=>{
              const sample=cutoffIntent('SAMPLE',{scheduleId:cutoffScheduleId,procedureId,keyItemThreshold:'99999.000000',tolerableMisstatement:'1.000000',
                rationale:'Choose exact key item from independently approved transaction date population.'});
              const above=cutoffIntent('SAMPLE',{...sample.fields,keyItemThreshold:'99999.000001'});
              const zero=await bankCall(glCutoff+'/preview',pbcAuth,above);
              assert.ok(!zero.ok||!(await ok(zero)).value.canProceed);
              // R23-D04: the cut-off sample needs its own tolerable misstatement, within performance materiality.
              for(const tolerableMisstatement of [undefined,'0.000000','999999999999.000000']){
                const refused=await bankCall(glCutoff+'/preview',pbcAuth,cutoffIntent('SAMPLE',{...sample.fields,tolerableMisstatement}));
                if (refused.ok) assert.equal((await ok(refused)).value.canProceed, false);
                else assert.ok([400, 409].includes(refused.status), 'Unexpected sampling response ' + refused.status);
              }
              const proof=await cutoffPreview(sample);
              const receipt=await executeCutoff(sample,proof);
              assert.ok(receipt.selectionId);
              const state=await cutoffState(cutoffReviewerAuth);
              const selection=state.selections.find((row:{selectionId:string})=>row.selectionId===receipt.selectionId);
              assert.deepEqual([selection.status,selection.scheduleId,selection.procedureId,selection.selectedCount],
                ['SUBMITTED',cutoffScheduleId,procedureId,1]);
              assert.deepEqual([selection.items[0].sourceRowId,selection.items[0].cutOff],[cutoffCash.id,null]);
              return {selectionId:receipt.selectionId as string,item:selection.items[0] as {
                selectionItemId:string;sourceRowId:string;postingDate:string;documentDate:string;evidenceReference:string;
              }};
            };
            const selected=await createSample(cutoffProcedure.procedureId);
            const input={periodEndDate:bankAsOf,transactionDate:selected.item.postingDate,documentDate:selected.item.documentDate,
              shipReceiveDate:null,workPerformed:'Compared the booked date with the document date recorded in the accepted ledger.',
              evidenceReferences:[selected.item.evidenceReference],expectedRevision:0};
            const record=cutoffIntent('RECORD_CUTOFF',{...input,selectionItemId:selected.item.selectionItemId});
            const blockedBeforeReview=await bankCall(glCutoff+'/preview',pbcAuth,record);
            assert.ok(!blockedBeforeReview.ok||!(await ok(blockedBeforeReview)).value.canProceed);
            const selectionReview=cutoffIntent('REVIEW_SELECTION',{selectionId:selected.selectionId,decision:'REVIEWED',
              conclusion:'Independently reproduced selection for comparison of imported dates only.'});
            assert.equal((await bankCall(glCutoff+'/preview',pbcAuth,selectionReview)).status,403);
            const proofReview=await cutoffPreview(selectionReview,cutoffReviewerAuth);
            const acceptedSelection=await executeCutoff(selectionReview,proofReview,cutoffReviewerAuth);
            assert.equal(acceptedSelection.selectionId,selected.selectionId);
            assert.equal((await cutoffReceipt(selectionReview.requestId,proofReview.requestHash,cutoffReviewerAuth)).found,true);
            assert.equal((await cutoffState()).selections.find((row:{selectionId:string})=>row.selectionId===selected.selectionId).status,'REVIEWED');

            for(const altered of [{documentDate:null},{documentDate:bankAsOf},{transactionDate:cutoffDocumentDate},
              {shipReceiveDate:cutoffDocumentDate},{evidenceReferences:[]},{evidenceReferences:['arbitrary synthetic unverified source']},
              {expectedRevision:1}]){
              const denied=await bankCall(glCutoff+'/preview',pbcAuth,cutoffIntent('RECORD_CUTOFF',{...record.fields,...altered}));
              assert.ok(!denied.ok||!(await ok(denied)).value.canProceed,JSON.stringify(altered));
            }
            const cutoffProof=await cutoffPreview(record);
            cutoffFlags(cutoffProof);
            assert.equal(cutoffProof.canProceed,true);
            assert.deepEqual([cutoffProof.cutOff.selectionItemId,cutoffProof.cutOff.periodEndIndicator,cutoffProof.cutOff.isCutOffException,
              cutoffProof.cutOff.transactionDate,cutoffProof.cutOff.documentDate,cutoffProof.cutOff.evidenceReferences],
            [selected.item.selectionItemId,'BEFORE_PERIOD_END',true,bankAsOf,cutoffDocumentDate,input.evidenceReferences]);
            const originalCutoff='/selection-items/'+selected.item.selectionItemId+'/cut-off-test';
            const cutoffCommand=exactCommand({...input,requestId:record.requestId},cutoffProof);
            assert.equal((await bankCall(originalCutoff,pbcAuth,input)).status,400);
            assert.equal((await bankCall(originalCutoff,pbcAuth,{...cutoffCommand,expectedRequestHash:'0'.repeat(64)})).status,409);
            assert.equal((await bankCall(originalCutoff,cutoffReviewerAuth,cutoffCommand)).status,403);
            assert.equal((await bankCall(originalCutoff.replace(selected.item.selectionItemId,randomUUID()),pbcAuth,cutoffCommand)).status,403);
            const recorded=(await ok(await bankCall(originalCutoff,pbcAuth,cutoffCommand))).value;
            cutoffFlags(recorded);
            assert.deepEqual([recorded.selectionItemId,recorded.periodEndIndicator,recorded.isCutOffException,recorded.revision],
              [selected.item.selectionItemId,'BEFORE_PERIOD_END',true,1]);
            assert.match(recorded.cutOffTestId,/^[0-9a-f-]{36}$/);
            assert.deepEqual((await ok(await bankCall(originalCutoff,pbcAuth,cutoffCommand))).value,recorded);
            const recovered=await cutoffReceipt(record.requestId,cutoffProof.requestHash);
            assert.deepEqual([recovered.found,recovered.receipt.cutOffTestId,recovered.receipt.actorUserId],
              [true,recorded.cutOffTestId,pbcPreparerId]);
            const observer=await cutoffReceipt(record.requestId,cutoffProof.requestHash,cutoffReviewerAuth);
            assert.equal(observer.found,false);

            const rowProof=await db.$queryRaw<{id:string;sourceRowId:string}[]>`SELECT id,"sourceRowId"
              FROM "NativeGlCutOffSampleItem" WHERE "selectionId"=${selected.selectionId}::uuid`;
            assert.deepEqual(rowProof,[{id:selected.item.selectionItemId,sourceRowId:cutoffCash.id}]);
            const retainedCutoff=await db.$queryRaw<{action:string;actorUserId:string}[]>`
              SELECT action,"actorUserId" FROM "NativeGlCutOffEvent" WHERE id=${recorded.cutOffTestId}::uuid`;
            assert.deepEqual(retainedCutoff,[{action:'RECORD_CUTOFF',actorUserId:pbcPreparerId}]);
            const afterCutoff=await cutoffState();
            const storedSelection=afterCutoff.selections.find((row:{selectionId:string})=>row.selectionId===selected.selectionId);
            assert.equal(storedSelection.status,'REVIEWED');
            assert.equal(storedSelection.items[0].cutOff.cutOffTestId,recorded.cutOffTestId);
            assert.equal(storedSelection.items[0].cutOff.isCutOffException,true);
            assert.equal(await db.clientLedgerDecision.count({where:{...pbcScope,periodId:bankPeriodId}}),2);
            if(process.env.RUN_NATIVE_GL_CUTOFF_BROWSER==='1'){
              const browserProcedure=await freshApplicableCutoff('MANUAL-BROWSER-GL-CUTOFF-229');
              const pristine=await createSample(browserProcedure.procedureId);
              await withPbcDraftListener(browserOrigin => new Promise<void>((done,reject)=>{
                const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                  env:{...process.env,NATIVE_GL_CUTOFF_ORIGIN:browserOrigin,NATIVE_GL_CUTOFF_ENGAGEMENT_ID:engagementId,
                    NATIVE_GL_CUTOFF_PREPARER_COOKIE:pbcAuth.cookie,NATIVE_GL_CUTOFF_REVIEWER_COOKIE:cutoffReviewerAuth.cookie,
                    NATIVE_GL_CUTOFF_SELECTION_ID:pristine.selectionId,NATIVE_GL_CUTOFF_SELECTION_ITEM_ID:pristine.item.selectionItemId,
                    NATIVE_GL_CUTOFF_PROCEDURE_ID:browserProcedure.procedureId},
                  stdio:'inherit',
                });
                child.once('error',reject);
                child.once('exit',code=>code===0?done():reject(new Error('Native GL cutoff browser proof failed.')));
              }));
            }
            const reviseUnchangedCutoffProfile=async()=>{
              const power=await db.roleGrant.create({data:{
                firmId,clientId,userId:bankReviewerId,capability:'FIELDWORK_WRITE',grantedBy:fixtureUser,
              }});
              try{
                const existing=(await ok(await bankCall('/accounting/clients/'+clientId,bankAuth))).profile;
                assert.equal(existing.sourceMode,'EXTERNAL_SOURCE');assert.equal(existing.currency,'QAR');
                const next=await ok(await bankCall('/accounting/clients/'+clientId+'/profile',bankAuth,{
                  profileId:existing.id,revision:existing.revision,jurisdiction:existing.jurisdiction,
                  currency:existing.currency,fiscalMonth:existing.fiscalMonth,fiscalDay:existing.fiscalDay,
                  sourceSystem:existing.sourceSystem,sourceIdentifier:existing.sourceIdentifier,
                  sourceMode:existing.sourceMode,reviewed:true,reason:'Synthetic profile revision currentness witness without changes to imported bytes.',
                }));
                assert.equal(next.revision,String(BigInt(existing.revision)+1n));
                return next.revision as string;
              }finally{
                await db.roleGrant.update({where:{id:power.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
              }
            };
            {
              const revision=await reviseUnchangedCutoffProfile();
              const unchangedGl=await db.clientLedgerDecision.findFirstOrThrow({where:{...pbcScope,periodId:bankPeriodId},orderBy:{generation:'desc'}});
              assert.equal(unchangedGl.id,newer.decision.id);
              const samePlanning=await db.$queryRaw<{basis:unknown}[]>`SELECT native_manual_result_planning_basis(
                ${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid) AS basis`;
              assert.deepEqual(samePlanning[0]?.basis,currentPlanning.basis,'Only the profile revision changed, not the planning or GL/TB generation.');
              const current=await cutoffState();
              cutoffFlags(current);
              assert.ok(current.eligibleSources.some((source:{periodId:string;accountCode:string})=>
                source.periodId===bankPeriodId&&source.accountCode===bankCode));
              assert.equal(current.schedules.length,0);
              assert.equal(current.selections.length,0);
              await failure(await bankCall(glCutoff+'/preview',pbcAuth,{...record,requestId:randomUUID()}),409,'revision.stale');
              const stillRetained=await cutoffReceipt(record.requestId,cutoffProof.requestHash);
              assert.deepEqual(stillRetained,recovered);
              const repinned=await cutoffPreview({...prepareSchedule,requestId:randomUUID()});
              assert.notEqual(repinned.sourceDigest,scheduleProof.sourceDigest);
              const [physical]=await db.$queryRaw<{revision:string;sourceDigest:string}[]>`SELECT
                "proofJson"#>>'{source,accountingProfileRevision}' AS revision,"sourceDigest"
                FROM "NativeGlCutOffEvent" WHERE id=${cutoffScheduleId}::uuid`;
              assert.equal(BigInt(physical!.revision)+1n,BigInt(revision));
              assert.equal(physical!.sourceDigest,scheduleProof.sourceDigest);
            }

            // A genuine materiality recalculation can obsolete retained evidence, but cannot resolve an existing note.
            const noteGrants=await Promise.all([
              bankGrant(pbcPreparerId,'NATIVE_MANUAL_RESULT_SUBMIT'),bankGrant(cutoffReviewerId,'NATIVE_MANUAL_RESULT_REVIEW'),
              bankGrant(cutoffReviewerId,'NATIVE_MANUAL_NOTE_REVIEW'),bankGrant(pbcReviewerId,'MATERIALITY_MANAGE'),
            ]);
            try{
              const definition=await freshApplicableCutoff('MANUAL-NOTE-BASIS-DRIFT');
              const resultPath=bankEngagement+'/native-manual-results';
              const request={requestId:randomUUID(),definitionId:definition.procedureId,applicabilityId:definition.applicabilityId,
                workPerformed:'Compared retained chart amounts to the approved planning baseline.',
                conclusion:'The synthetic source matches the current baseline.',
                manualEvidence:[{reference:'SYN-NOTE-BASIS',observation:'Independently reviewed synthetic balance inputs.'}]};
              const submittedProof=await ok(await bankCall(resultPath+'/submit/preview',pbcAuth,request));
              const retained=await ok(await bankCall(resultPath+'/submit',pbcAuth,
                {...request,reviewed:true,reviewBasis:submittedProof.reviewBasis}));
              const body='Inspect the retained synthetic statement before financial handoff.';
              const noteId=(await ok(await bankCall('/review-notes',cutoffReviewerAuth,
                {resultId:retained.resultId,field:'WORK_PERFORMED',excerpt:'retained chart amounts',body}))).value as string;
              const open=await db.nativeManualResultNote.findUniqueOrThrow({where:{id:noteId}});
              const visible=await ok(await bankCall(resultPath,cutoffReviewerAuth));
              assert.ok(visible.items.some((item:{resultId:string;notes:{items:{id:string;status:string}[]}})=>
                item.resultId===retained.resultId && item.notes.items.some(note=>note.id===noteId && note.status==='OPEN')));
              const basis=currentPlanning.basis!;
              const pins={mappingId:basis.mappingId,expectedDatasetId:basis.datasetId,
                expectedMappingVersion:String(basis.mappingVersion),expectedDatasetDigest:basis.datasetDigest};
              const plan=bankEngagement+'/audit-plan/commands';
              const state=await ok(await bankCall(plan+'/state?action=CALCULATE_MATERIALITY&'+new URLSearchParams(pins),pbcReviewerAuth));
              assert.equal(state.canProceed,true);
              const calculation={requestId:randomUUID(),reviewBasis:state.reviewBasis,reviewed:false,expectedRequestHash:null,fields:{
                action:'CALCULATE_MATERIALITY',round:null,approve:null,createRisk:null,assessRisk:null,assignRiskOwner:null,
                clearRisk:null,linkProcedureRisk:null,calculate:{...pins,benchmarkKind:'TOTAL_ASSETS',destinationCode:null,
                  ratePercent:'0.8',performancePercent:'75',trivialPercent:'5',
                  rationale:'A new reviewed calculation request leaves the previous assessment as historical evidence.',
                  qualitativeConsiderations:'Synthetic retained review note; no professional conclusion.',
                },
              }};
              const reviewed=(await ok(await bankCall(plan+'/preview',pbcReviewerAuth,calculation))).value;
              const draft=(await ok(await bankCall(plan+'/actions',pbcReviewerAuth,{
                ...calculation,reviewed:true,expectedRequestHash:reviewed.requestHash,fields:reviewed.canonicalInput,
              }))).value;
              assert.equal(draft.result.materiality.state,'DRAFT');
              assert.notEqual(draft.result.resultId,basis.assessmentId);
              const hidden=await ok(await bankCall(resultPath,cutoffReviewerAuth));
              assert.equal(hidden.planningReady,false);
              assert.equal(hidden.unresolvedHiddenNotes,visible.unresolvedHiddenNotes+1);
              const wire=JSON.stringify(hidden);
              for(const privateValue of [body,noteId,retained.resultId,request.workPerformed]) assert.equal(wire.includes(privateValue),false);
              await failure(await bankCall(resultPath.replace(engagementId,randomUUID()),cutoffReviewerAuth),403,'scope.denied');
              await failure(await bankCall('/review-notes/'+noteId+'/events',cutoffReviewerAuth,{kind:'RESOLVED',body:'Recorded after basis drift.'}),
                409,'generation.stale');
              assert.deepEqual(await db.nativeManualResultNote.findUniqueOrThrow({where:{id:noteId}}),open);
              assert.equal(await db.nativeManualResultNoteEvent.count({where:{...pbcScope,noteId}}),0);
              const {unresolvedReviewNotes}=await import('../../../packages/server/src/modules/fieldwork/public.js');
              assert.ok((await db.$transaction(tx=>unresolvedReviewNotes(tx,pbcScope))).includes(noteId));
            }finally{
              await db.roleGrant.updateMany({where:{id:{in:noteGrants.map(row=>row.id)},revokedAt:null},
                data:{revokedAt:new Date(),revokedBy:fixtureUser}});
            }
          } finally {
            await db.roleGrant.updateMany({where:{id:{in:cutoffGrants.map(row=>row.id)},revokedAt:null},
              data:{revokedAt:new Date(),revokedBy:fixtureUser}});
          }
        } finally {
          await db.roleGrant.updateMany({where:{id:{in:bankGrants.map(row=>row.id)},revokedAt:null},
            data:{revokedAt:new Date(),revokedBy:fixtureUser}});
        }
      });
      return command;
    });
    // [AC-05] An approved recall withdraws current clearance without changing the historical activation.
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'BILLING' } });
    const reversal = (await ok(await post(`finance/allocations/${allocation.id}/reversals`, {
      amount: '0.01', reference: 'Recall 42', reason: 'Payment recalled by the bank', expectedRevision: 0, reviewed: true,
    }))).value;
    // Offboarding reads the current allocated balance, never the historical PAID flag.
    const assess = async () => ok(await get(`clients/${clientId}/offboarding-readiness`));
    assert.deepEqual((await ok(await portalGet(participantToken))).agreements, [bill]);
    const cashPending = await assess();
    assert.equal(cashPending.sections[1].items[2].count, 0);
    assert.equal(cashPending.sections[2].items[0].count, 1);
    assert.match(cashPending.sections[2].items[0].detail, /PLANNED 1 .*PAID 1/);
    await server.reviewAllocationReversal(actor(checker), reversal, { approve: true, reason: 'Bank recall confirmed', reviewed: true });
    assert.deepEqual((await ok(await portalGet(participantToken))).agreements, []);
    await failure(await portalGet(participantToken, receiptsPath), 403, 'scope.denied');
    await failure(await portalGet(participantToken, download), 403, 'scope.denied');
    const cashRecalled = await assess();
    assert.notEqual(cashRecalled.readinessDigest, cashPending.readinessDigest);
    assert.equal(cashRecalled.sections[1].items[2].detail, 'QAR 1 receipt(s), 0.01 unapplied');
    assert.equal(cashRecalled.sections[2].items[0].count, 2);
    assert.match(cashRecalled.sections[2].items[0].detail, /INVOICED 1 \(0\.01 owner-calculated outstanding/);
    await failure(await post(`clients/${clientId}/offboarding-closeout`, {
      requestKey: randomUUID(), dispositionNotes: 'Before the recall', expectedRevision: cashPending.archiveRevision,
      expectedReadinessDigest: cashPending.readinessDigest, acknowledgedActionItems: [],
    }), 409, 'generation.stale');
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'APPROVER' } });
    assert.deepEqual(await db.portalMembership.findUnique({ where: { id: current.id } }), current);

    await withPbcDraftListener(async pbcOrigin => {
      await failure(await pbcDraftPost(pbcOrigin, { ...pbcCommand, requestId: randomUUID() }), 409, 'gate.blocked');
      assert.equal(await db.nativePbcDraft.count({ where: { ...pbcScope, planLinkId: null } }), process.env.RUN_PBC_DRAFT_BROWSER === '1' ? 2 : 1);
      await db.roleGrant.update({ where: { id: pbcWorkGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await failure(await pbcDraftGet(pbcOrigin), 403, 'scope.denied');
      await failure(await pbcDraftGet(pbcOrigin, '/requests/' + pbcCommand.requestId), 403, 'scope.denied');
    });

    await assert.rejects(server.assertPortalUploadAllowed(liaison.id, engagementId), deniedUpload);
    await assert.rejects(join(liaison.id, engagementId), deniedJoin);
    await assert.rejects(server.issuePortalInvitation(current.id), deniedInvite);
    await assert.rejects(server.redeemPortalInvitation(beforeRecall.token), deniedInvite);
    assert.equal(await db.portalSession.count({ where: { portalUserId: liaison.id } }), 0);
    assert.equal(await db.portalCredentialToken.count({ where: { portalMembershipId: current.id, consumedAt: null } }), 1);
    const recallReport = await ok(await get(readiness));
    assert.deepEqual([recallReport.activation.status, recallReport.advancePayment.status, recallReport.advancePayment.outstanding,
      recallReport.blockers[0].code], ['ACTIVE', 'PARTIALLY_ALLOCATED', '0.010000', 'ADVANCE_NOT_ALLOCATED']);
    await failure(await get(lifecycle), 409, 'lifecycle.evidence-unsupported');
    const recalled = await ok(await get(review));
    assert.ok(recalled.blockers.some((b: { code: string }) => b.code === 'advance.unpaid'));
    assert.equal(recalled.activation.id, activationFirst.value.id);
    const withheld = await ok(await get(progressPath));
    assert.deepEqual([withheld.evaluationComplete, withheld.stageIndex, withheld.percentComplete, withheld.gateOpen], [false, null, null, true]);
    assert.equal((await ok(await get(`clients/${clientId}`))).portalIntent.state, 'AWAITING_ACCEPTANCE');
    await db.client.update({ where: { id: clientId }, data: { inputGeneration: { increment: 1n } } });
    assert.equal((await ok(await get(`clients/${clientId}`))).portalIntent.state, 'AWAITING_ACCEPTANCE');
    const staleReport = await ok(await get(readiness));
    assert.deepEqual([staleReport.clientApproval.status, staleReport.partnerRisk.status, staleReport.engagementLetter.status,
      staleReport.activation.status], ['CURRENT', 'STALE', 'STALE', 'ACTIVE']);
    await failure(await get(lifecycle), 409, 'lifecycle.evidence-unsupported');
    const stale = await ok(await get(review));
    assert.ok(stale.blockers.some((b: { code: string }) => b.code === 'acceptance.stale'));
    assert.equal(stale.activation.id, activationFirst.value.id);
    await assert.rejects(db.engagementActivation.update({ where: { engagementId }, data: { reviewBasis: 'e'.repeat(64) } }));
    await assert.rejects(db.engagementActivation.delete({ where: { engagementId } }));
    await db.roleGrant.updateMany({ where: { engagementId, capability: 'RISK_PARTNER_CLEAR' }, data: { revokedAt: new Date(), revokedBy: colleague } });
    await failure(await post(review, confirm), 403, 'scope.denied');
    await failure(await get(lookup + confirm.expectedRequestHash), 403, 'scope.denied');
    await db.roleGrant.updateMany({ where: { firmId, userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', engagementId: null },
      data: { revokedAt: new Date(), revokedBy: colleague } });
    await failure(await get(readiness), 403, 'scope.denied');
    // A mutable stage on an unrelated draft does not establish an activation receipt.
    const unsupportedId = (await db.engagement.create({ data: {
      firmId, clientId, name: 'Unverified legacy planning fixture', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: new Date('2028-01-01T00:00:00Z'), periodEnd: new Date('2028-12-31T00:00:00Z'), state: 'PORTAL_ACTIVE_PLANNING',
    } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: unsupportedId, role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId,
      engagementId: unsupportedId, grantedBy: colleague, reason: 'unsupported stage fixture' } });
    await failure(await get(`engagements/${unsupportedId}/lifecycle`), 409, 'lifecycle.evidence-unsupported');

    await db.user.update({ where: { id: fixtureUser }, data: { role: 'BILLING' } });
    // A billing source that names the unbilled balance milestone without its invoice link needs reconciliation before finance can read the settlement.
    const advanceLine = await db.billingInvoiceLine.findFirstOrThrow({ where: { invoiceId } });
    const balanceMilestone = agreement.milestones.find(m => m.kind === 'BALANCE')!;
    await db.billingSourceAllocation.create({ data: {
      id: randomUUID(), firmId, invoiceLineId: advanceLine.id, sourceKind: 'FEE_MILESTONE', sourceId: balanceMilestone.id, sourceRevision: 1n, quantity: '1',
      amount: balanceMilestone.amount, createdAt: new Date(),
    } });
    await failure(await get(`finance/fee-agreements/${agreement.id}`), 400, 'gate.blocked');
    await assert.rejects(server.feeSettlementWorkspace(actor(checker), agreement.id), uiRefused('gate.blocked', 'Fee milestones require reconciliation.'));

    // Exercise the real worker login after all checks that depend on the queued timeline.
    const money = async () => [await db.billingReceipt.findMany({ orderBy: { id: 'asc' } }), await db.billingReceiptAllocation.findMany({ orderBy: { id: 'asc' } }),
      await db.commercialDocument.findMany({ orderBy: { id: 'asc' }, select: { id: true, sha256Hex: true } })];
    const recorded = await money();
    const delivered: string[] = [];
    const queued = await db.commercialNotification.count({ where: { deliveryState: 'QUEUED' } });
    for (let index = 0; index < queued; index++) {
      const pass = await runMail('accept');
      if (!pass.claimed) break;
      delivered.push(...pass.sent);
    }
    for (const message of [secondVoucherEmail, receiptEmail]) {
      const file = await db.commercialDocument.findUniqueOrThrow({ where: { id: message.documentId! } });
      const digest = createHash('sha256').update(JSON.stringify([[{ email: message.recipient }], message.subject, message.body]))
        .update(file.bytes).digest('hex');
      assert.equal(delivered.filter(value => value === digest).length, 1);
      const attempt = await db.commercialMailDeliveryAttempt.findFirstOrThrow({ where: { notificationId: message.id } });
      assert.deepEqual([attempt.state, attempt.providerReceipt], ['ACCEPTED', 'restricted-accept']);
    }
    const changed = await db.commercialMailDeliveryAttempt.findFirstOrThrow({ where: { notificationId: voucherEmail.id } });
    assert.deepEqual([changed.state, changed.code], ['BLOCKED', 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED']);
    assert.equal((await runMail('accept')).claimed, 0);
    // One voucher was not delivered. The payment, its allocation and every voucher stand as recorded.
    assert.deepEqual(await money(), recorded);
  } finally {
    await app?.close();
    await scanner?.close();
    await disconnect?.();
    await container.stop();
  }
});
