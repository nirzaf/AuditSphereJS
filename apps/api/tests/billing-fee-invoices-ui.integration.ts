import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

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
function syntheticPdf(label: string) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${label.length + 2} >>\nstream\n% ${label}\nendstream`,
  ];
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

test('[AC-05] finance issues, reviews, posts and sends the advance invoice of an accepted fee agreement, then records receipts, allocations and credit notes', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_billing').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let receiptEvidenceApp: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-billing-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, FinanceUiController, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = server;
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
    Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, FinanceUiController], providers: [StaffSessionGuard] })(BillingModule);
    async function startBillingFixture() {
      const listener = await NestFactory.create<NestFastifyApplication>(BillingModule, createFastifyAdapter(), { logger: false });
      try {
        await configureHttpSecurity(listener, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
        listener.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
        await listener.listen(0, '127.0.0.1');
        const address = listener.getHttpServer().address();
        assert.ok(address && typeof address === 'object');
        return { listener, origin: `http://127.0.0.1:${address.port}` };
      } catch (error) {
        await listener.close();
        throw error;
      }
    }
    const { listener, origin } = await startBillingFixture();
    app = listener;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string, base = origin) => fetch(`${base}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown, xsrf = true, base = origin) => fetch(`${base}/api/ui/${path}`, {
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

    // An accepted, signed engagement letter for a converted client, exactly as the engagement letter flow records it.
    const manager = randomUUID();
    await db.rateCardVersion.create({ data: { id: manager, firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR', ratePerHour: '750', status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });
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
      fee: '15000', currency: 'QAR', periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Fieldwork in February',
    }));
    const { id: quotationId } = await ok(await post(`proposals/${proposalId}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1.1', risk: '5', discount: '0', nonStandardTerms: false, note: null,
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '10.5', rateCardId: manager }],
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

    // The firm finance profile is a maker/checker draft: one per firm, approved by someone other than its maker.
    await failure(await get('finance/profile'), 400, 'finance.profile-not-found');
    for (const invalid of [{ functionalCurrency: 'QA', profileKind: 'TEST' }, { functionalCurrency: 'QAR', profileKind: 'STAGING' }, {}])
      await failure(await post('finance/profile', invalid), 400, 'finance.profile-invalid');
    await failure(await post('finance/profile', { functionalCurrency: 'QAR', profileKind: 'TEST' }, false), 403, 'csrf.invalid');
    const draft = (await ok(await post('finance/profile', { functionalCurrency: ' qar ', profileKind: 'test' }))).value;
    assert.deepEqual([draft.functionalCurrency, draft.profileKind, draft.revision, draft.createdByUserId], ['QAR', 'TEST', 1, fixtureUser]);
    assert.match(draft.draftBasisSha256, /^[0-9a-f]{64}$/);
    await failure(await post('finance/profile', { functionalCurrency: 'USD', profileKind: 'PRODUCTION' }), 400, 'finance.profile-conflict');
    let profile = await ok(await get('finance/profile'));
    assert.deepEqual([profile.id, profile.approved, profile.revision, profile.draftBasisSha256], [draft.id, false, 1, draft.draftBasisSha256]);
    const approval = { expectedRevision: 1, expectedDraftBasisSha256: draft.draftBasisSha256 };
    for (const invalid of [{ expectedRevision: '1', expectedDraftBasisSha256: draft.draftBasisSha256 }, { expectedRevision: 0, expectedDraftBasisSha256: draft.draftBasisSha256 }, { expectedRevision: 1, expectedDraftBasisSha256: 'abc' }])
      await failure(await post(`finance/profile/${draft.id}/approve`, invalid), 400, 'finance.profile-review-invalid');
    const self = await post(`finance/profile/${draft.id}/approve`, approval);
    assert.equal(self.status, 403);
    assert.deepEqual(await self.json(), { code: 'scope.denied', message: 'The finance-profile maker cannot approve their own draft.' });
    await failure(await post(`finance/profile/${draft.id}/approve`, { ...approval, expectedDraftBasisSha256: 'f'.repeat(64) }), 409, 'generation.stale');
    await failure(await post(`finance/profile/${draft.id}/approve`, { ...approval, expectedRevision: 2 }), 409, 'generation.stale');
    assert.equal((await post('finance/profile/nope/approve', approval)).status, 404);
    await assert.rejects(server.approveFinanceProfile(actor(colleague), draft.id, approval), refused('scope.denied'));

    // The advance invoice is a draft for exactly the agreed advance, created once and linked to its milestone.
    // Concurrent requests serialize on the milestone row lock: both name the one draft.
    const [first, second] = await Promise.all([advanceInvoice({ reviewed: true }), advanceInvoice({ reviewed: true })]);
    const { id: invoiceId } = await ok(first);
    assert.deepEqual(await ok(second), { id: invoiceId });
    assert.deepEqual(await ok(await advanceInvoice({ reviewed: true })), { id: invoiceId });
    const invoice = await db.billingInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const number = `AGR-${agreement.id.replaceAll('-', '').toUpperCase()}-ADV`;
    assert.deepEqual([invoice.invoiceNumber, invoice.status, invoice.currency, invoice.total.toFixed(2), invoice.createdByUserId],
      [number, 'DRAFT', 'QAR', advanceMilestone.amount.toFixed(2), fixtureUser]);
    const lines = await db.billingInvoiceLine.findMany({ where: { invoiceId } });
    assert.equal(lines.length, 1);
    assert.deepEqual([lines[0].sourceKind, lines[0].sourceId, lines[0].lineTotal.toFixed(2)], ['FEE_MILESTONE', advanceMilestone.id, advanceMilestone.amount.toFixed(2)]);
    assert.match(lines[0].description, /^Advance fee \(\d+(\.\d+)?% of agreed fee [\d,]+\.\d{2} QAR\)$/);
    const account = await db.billingAccount.findUniqueOrThrow({ where: { id: invoice.billingAccountId } });
    assert.deepEqual([account.clientId, account.currency], [clientId, 'QAR']);
    let view = await workspace();
    const advanceItem = () => view.milestones.find((m: { kind: string }) => m.kind === 'ADVANCE')!;
    assert.deepEqual([view.advancePreparation.state, advanceItem().state, advanceItem().invoiceId, advanceItem().invoiceNumber, advanceItem().invoiceStatus],
      ['DRAFT_CREATED', 'INVOICED', invoiceId, number, 'DRAFT']);
    assert.equal(view.advancePreparation.message, 'The advance invoice draft exists. Finance review and posting are still required before it is official.');

    // The balance invoice waits for the advance to be paid and the financial package to be released.
    await failure(await post(`fee-agreements/${agreement.id}/balance-invoice`, { reviewed: true }), 400, 'gate.blocked');
    assert.equal(await db.billingInvoice.count(), 1);

    // Review: submit, then a reviewer other than the preparer approves; posting needs the approved profile.
    const invoicePath = (action: string, id = invoiceId) => `finance/invoices/${id}/${action}`;
    await failure(await post(invoicePath('approve')), 400, 'protected-state.denied');
    // As in the source, the approved-profile gate is checked before the invoice state.
    await failure(await post(invoicePath('post')), 400, 'gate.blocked');
    await failure(await post(invoicePath('send')), 400, 'protected-state.denied');
    await failure(await post(invoicePath('submit'), undefined, false), 403, 'csrf.invalid');
    const offboardingPath = `clients/${clientId}/offboarding-readiness`;
    const closeoutPath = `clients/${clientId}/offboarding-closeout`;
    const beforeSubmission = await ok(await get(offboardingPath));
    const unposted = (readiness: typeof beforeSubmission) =>
      readiness.sections[1].items.find((item: { key: string }) => item.key === 'UNPOSTED_INVOICES');
    assert.deepEqual([unposted(beforeSubmission).state, unposted(beforeSubmission).count], ['ACTION_REQUIRED', 1]);

    assert.deepEqual(await ok(await post(invoicePath('submit'))), { value: true });
    assert.deepEqual(await ok(await post(invoicePath('submit'))), { value: true });
    const afterSubmission = await ok(await get(offboardingPath));
    assert.deepEqual(afterSubmission.sections, beforeSubmission.sections);
    assert.notEqual(afterSubmission.readinessDigest, beforeSubmission.readinessDigest);
    assert.doesNotMatch(JSON.stringify(afterSubmission), new RegExp(invoiceId));
    assert.equal((await ok(await get(offboardingPath))).readinessDigest, afterSubmission.readinessDigest);

    const reviewedInvoiceStage = {
      requestKey: randomUUID(), expectedRevision: afterSubmission.archiveRevision,
      expectedReadinessDigest: afterSubmission.readinessDigest,
      dispositionNotes: 'Invoice submitted and awaiting independent finance review.',
      acknowledgedActionItems: ['UNPOSTED_INVOICES'], archiveClientOnCloseout: false,
    };
    await failure(await post(closeoutPath, { ...reviewedInvoiceStage,
      requestKey: randomUUID(), expectedReadinessDigest: beforeSubmission.readinessDigest,
    }), 409, 'generation.stale');
    const offboardingReceipt = await ok(await post(closeoutPath, reviewedInvoiceStage));
    assert.equal(offboardingReceipt.status, 'BLOCKED_DECISION');
    const own = await post(invoicePath('approve'));
    assert.equal(own.status, 400);
    assert.deepEqual(await own.json(), { code: 'protected-state.denied', message: 'Invoice preparers cannot approve their own invoice.' });
    await failure(await post(invoicePath('submit', randomUUID())), 403, 'scope.denied');
    assert.equal((await post('finance/invoices/nope/submit')).status, 404);
    await assert.rejects(server.approveInvoice(actor(colleague), invoiceId), refused('scope.denied'));
    await server.approveInvoice(actor(checker), invoiceId);
    await server.approveInvoice(actor(checker), invoiceId);
    const approved = await db.billingInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    assert.deepEqual([approved.status, approved.approvedByUserId], ['APPROVED', checker]);
    const afterInvoiceApproval = await ok(await get(offboardingPath));
    assert.deepEqual(afterInvoiceApproval.sections, afterSubmission.sections);
    assert.notEqual(afterInvoiceApproval.readinessDigest, afterSubmission.readinessDigest);
    assert.deepEqual(await ok(await post(closeoutPath, reviewedInvoiceStage)), offboardingReceipt);
    assert.equal(await db.clientOffboardingRecord.count({ where: { clientId } }), 1);
    assert.equal((await workspace()).advancePreparation.state, 'DRAFT_CREATED');
    await assert.rejects(server.postInvoice(actor(checker), invoiceId), refused('scope.denied'));
    const blocked = await post(invoicePath('post'));
    assert.equal(blocked.status, 400);
    assert.deepEqual(await blocked.json(), { code: 'gate.blocked', message: 'An approved finance profile in the billing currency is required.' });

    // A reviewer approves the exact profile draft; a replay by the same reviewer is the same approval.
    const profileApproval = await server.approveFinanceProfile(actor(checker), draft.id, approval);
    assert.deepEqual([profileApproval.profileId, profileApproval.approvedRevision, profileApproval.approvedDraftBasisSha256], [draft.id, 1, draft.draftBasisSha256]);
    assert.deepEqual(await server.approveFinanceProfile(actor(checker), draft.id, approval), profileApproval);
    await failure(await post(`finance/profile/${draft.id}/approve`, approval), 400, 'finance.profile-already-approved');
    profile = await ok(await get('finance/profile'));
    assert.equal(profile.approved, true);

    // Posting makes the invoice official; delivery is recorded separately.
    assert.deepEqual(await ok(await post(invoicePath('post'))), { value: true });
    assert.deepEqual(await ok(await post(invoicePath('post'))), { value: true });
    view = await workspace();
    assert.deepEqual([view.advancePreparation.state, view.advancePreparation.message, advanceItem().invoiceStatus],
      ['OFFICIAL_INVOICE', 'The advance invoice is POSTED. Delivery is recorded separately from posting.', 'POSTED']);
    assert.deepEqual(await ok(await post(invoicePath('send'))), { value: true });
    const sent = await db.billingInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    assert.equal(sent.status, 'SENT');
    assert.ok(sent.postedAt && sent.sentAt && sent.sentAt >= sent.postedAt);
    assert.equal((await workspace()).advancePreparation.message, 'The advance invoice is SENT. Delivery is recorded separately from posting.');
    // The milestone keeps its invoice: a repeat issue returns it.
    assert.deepEqual(await ok(await advanceInvoice({ reviewed: true })), { id: invoiceId });

    // Receipts carry an exact request identity: a replay returns the retained outcome, a changed intent conflicts.
    const receipts = `finance/billing-accounts/${account.id}/receipts`;
    const receiptBody = (body: Record<string, unknown> = {}) => ({ requestId: firstReceipt, amount: '100.50', reference: ' Bank transfer 1 ', reviewed: true, receivedAt: '2026-12-14T09:30:00.000Z', ...body });
    const firstReceipt = randomUUID();
    for (const invalid of [{ requestId: undefined }, { requestId: 'nope' }, { requestId: '00000000-0000-0000-0000-000000000000' }])
      await failure(await post(receipts, receiptBody(invalid)), 400, 'billing.command-invalid');
    for (const invalid of [{ amount: '1e3' }, { amount: '1,000' }, { amount: 100 }, { amount: ' 1' }, { reference: ' ' }, { reference: 'x'.repeat(201) }, { reviewed: false },
      { receivedAt: '2026-12-14T09:30:00Z' }, { receivedAt: '2026-02-30T09:30:00.000Z' }, { amount: '99999999999999' }])
      await failure(await post(receipts, receiptBody(invalid)), 400, 'billing.invalid');
    for (const amount of ['0', '-5', '1.0000001']) {
      const response = await post(receipts, receiptBody({ amount }));
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { code: 'billing.invalid', message: 'Receipt amount must be positive and have at most 6 decimals.' });
    }
    await failure(await post(receipts, receiptBody(), false), 403, 'csrf.invalid');
    await failure(await post(`finance/billing-accounts/${randomUUID()}/receipts`, receiptBody()), 403, 'scope.denied');
    assert.equal((await post('finance/billing-accounts/nope/receipts', receiptBody())).status, 404);
    const { value: receiptId } = await ok(await post(receipts, receiptBody()));
    assert.deepEqual(await ok(await post(receipts, receiptBody({ amount: '100.500000' }))), { value: receiptId });
    await failure(await post(receipts, receiptBody({ amount: '100.51' })), 409, 'idempotency.conflict');
    const receipt = await db.billingReceipt.findUniqueOrThrow({ where: { id: receiptId } });
    assert.deepEqual([receipt.amount.toFixed(2), receipt.currency, receipt.reference, receipt.status, receipt.recordedByUserId, receipt.receivedAt.toISOString()],
      ['100.50', 'QAR', 'Bank transfer 1', 'RECORDED', fixtureUser, '2026-12-14T09:30:00.000Z']);
    const lookup = await ok(await get(`finance/commands/receipts/${firstReceipt}`));
    assert.deepEqual([lookup.requestId, lookup.action, lookup.outcome.action, lookup.outcome.resultId, lookup.outcome.receiptId, lookup.outcome.invoiceId, lookup.outcome.amount],
      [firstReceipt, 'RECORD_RECEIPT', 'RECORD_RECEIPT', receiptId, receiptId, null, '100.5']);
    assert.match(lookup.requestHash, /^[0-9a-f]{64}$/);
    await failure(await get(`finance/commands/receipts/${randomUUID()}`), 403, 'scope.denied');
    await failure(await get('finance/commands/receipts/00000000-0000-0000-0000-000000000000'), 400, 'billing.command-invalid');
    assert.equal((await get('finance/commands/receipts/nope')).status, 404);
    // Another finance user's request ids are their own.
    const checkerRequest = randomUUID();
    const checkerReceipt = await server.recordReceipt(actor(checker), account.id, { requestId: checkerRequest, amount: '5', reference: 'Cash', reviewed: true });
    await failure(await get(`finance/commands/receipts/${checkerRequest}`), 403, 'scope.denied');
    assert.equal((await server.billingCommandReceipt(actor(checker), checkerRequest)).outcome.resultId, checkerReceipt);

    // An allocation applies part of a receipt to the posted invoice, within both balances.
    const allocations = `finance/receipts/${receiptId}/allocations`;
    const firstAllocation = randomUUID();
    const allocationBody = (body: Record<string, unknown> = {}) => ({ requestId: firstAllocation, invoiceId, amount: '40', reviewed: true, ...body });
    for (const invalid of [{ invoiceId: 'nope' }, { amount: 'forty' }, { reviewed: false }])
      await failure(await post(allocations, allocationBody(invalid)), 400, 'billing.invalid');
    await failure(await post(allocations, allocationBody({ invoiceId: randomUUID() })), 403, 'scope.denied');
    await failure(await post(allocations, allocationBody({ amount: '100.51' })), 400, 'billing.over-allocation');
    const allocated = (await ok(await post(allocations, allocationBody()))).value;
    assert.deepEqual([allocated.receiptId, allocated.invoiceId, allocated.amount], [receiptId, invoiceId, '40']);
    assert.deepEqual((await ok(await post(allocations, allocationBody()))).value, allocated);
    await failure(await post(allocations, allocationBody({ amount: '41' })), 409, 'idempotency.conflict');
    // The pair is allocated once; a further amount from the same receipt to the same invoice conflicts.
    await failure(await post(allocations, allocationBody({ requestId: randomUUID(), amount: '1' })), 409, 'idempotency.conflict');
    view = await workspace();
    assert.deepEqual([advanceItem().allocated, advanceItem().outstanding, advanceItem().state],
      [advanceMilestone.amount.minus(advanceMilestone.amount.minus(40)).toFixed(6), advanceMilestone.amount.minus(40).toFixed(6), 'INVOICED']);

    // A finance manager credits part of the unsettled value under a unique note number.
    const credits = `finance/invoices/${invoiceId}/credit-notes`;
    const creditBody = (body: Record<string, unknown> = {}) => ({ requestId: randomUUID(), noteNumber: 'CN-001', amount: '10', reason: 'Agreed discount', reviewed: true, ...body });
    for (const invalid of [{ noteNumber: ' ' }, { noteNumber: 'x'.repeat(65) }, { reason: '' }, { reason: 'x'.repeat(1001) }, { reviewed: false }])
      await failure(await post(credits, creditBody(invalid)), 400, 'billing.invalid');
    await failure(await post(credits, creditBody({ amount: advanceMilestone.amount.minus(40).plus('0.000001').toFixed(6) })), 400, 'billing.over-credit');
    await assert.rejects(server.issueCreditNote(actor(checker), invoiceId, creditBody()), refused('scope.denied'));
    const creditRequest = randomUUID();
    const { value: requestedCredit } = await ok(await post(credits, creditBody({ requestId: creditRequest })));
    assert.deepEqual(await ok(await post(credits, creditBody({ requestId: creditRequest }))), { value: requestedCredit });
    await failure(await post(credits, creditBody()), 400, 'billing.duplicate');
    await failure(await post(`finance/invoices/${randomUUID()}/credit-notes`, creditBody()), 403, 'scope.denied');
    assert.equal((await ok(await get(`finance/commands/receipts/${creditRequest}`))).outcome.invoiceId, invoiceId);
    // Nothing is credited before a Partner approves (docs/parity D-P75; the rules have their own suite).
    assert.equal(await db.billingCreditNote.count(), 0);
    const { BillingAdjustmentService } = await import('../../../packages/server/dist/modules/practice/billing-adjustments.js');
    await new BillingAdjustmentService(db, { now: () => new Date() }).review(actor(colleague), requestedCredit, { approve: true, reason: 'Agreed with the client', reviewed: true });
    const note = await db.billingCreditNote.findFirstOrThrow(), creditId = note.id;
    assert.deepEqual([note.noteNumber, note.amount.toFixed(2), note.status, note.currency], ['CN-001', '10.00', 'ISSUED', 'QAR']);

    // A finance manager asks to unapply part of the allocation, and a different finance reviewer decides it.
    const reversals = `finance/allocations/${allocated.allocationId}/reversals`;
    const reversalBody = (body: Record<string, unknown> = {}) => ({ amount: '15', reference: 'Bank recall 0042', reason: 'Payment recalled by the bank', expectedRevision: 0, reviewed: true, ...body });
    for (const invalid of [{ amount: 'fifteen' }, { amount: 15 }, { amount: '0' }, { amount: '-1' }, { amount: '1.0000001' }, { reference: ' ' }, { reference: 'x'.repeat(201) },
      { reference: 'https://bank.example/recall' }, { reference: '/recalls/42' }, { reference: 'Recall?42' }, { reference: 'Recall#42' }, { reason: '' }, { reason: 'x'.repeat(1001) },
      { reviewed: false }, { expectedRevision: -1 }, { expectedRevision: 1.5 }, { expectedRevision: 'one' }])
      await assert.rejects(server.requestAllocationReversal(actor(fixtureUser), allocated.allocationId, reversalBody(invalid)), refused('billing.reversal-invalid'));
    await failure(await post(reversals, reversalBody({ amount: '0' })), 400, 'billing.reversal-invalid');
    await failure(await post(reversals, reversalBody(), false), 403, 'csrf.invalid');
    assert.equal((await post('finance/allocations/nope/reversals', reversalBody())).status, 404);
    await failure(await post(`finance/allocations/${randomUUID()}/reversals`, reversalBody()), 403, 'scope.denied');
    await assert.rejects(server.requestAllocationReversal(actor(checker), allocated.allocationId, reversalBody()), refused('scope.denied'));
    await failure(await post(reversals, reversalBody({ amount: '40.000001' })), 400, 'billing.reversal-over-allocation');
    await failure(await post(reversals, reversalBody({ expectedRevision: 1 })), 409, 'revision.stale');
    // The additional offboarding scenario has its own normally secured loopback fixture.
    // Keep the original billing suite's HTTP workload and rate policy unchanged.
    const evidenceFixture = await startBillingFixture();
    receiptEvidenceApp = evidenceFixture.listener;
    const readReceiptEvidence = () => fetch(`${evidenceFixture.origin}/api/ui/${offboardingPath}`, { headers: { cookie } });
    const reviewReceiptEvidence = (body: unknown) => fetch(`${evidenceFixture.origin}/api/ui/${closeoutPath}`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-xsrf-token': jar.get('XSRF-TOKEN')! },
      body: JSON.stringify(body),
    });
    const beforePendingReversal = await ok(await readReceiptEvidence());
    const { value: firstReversal } = await ok(await post(reversals, reversalBody()));
    assert.deepEqual(await ok(await post(reversals, reversalBody())), { value: firstReversal });
    await failure(await post(reversals, reversalBody({ amount: '5' })), 400, 'gate.blocked');
    const pendingReversal = await db.billingReceiptAllocationReversal.findUniqueOrThrow({ where: { id: firstReversal } });
    assert.deepEqual([pendingReversal.revision, pendingReversal.amount.toFixed(2), pendingReversal.status, pendingReversal.submittedByUserId], [1n, '15.00', 'PENDING_REVIEW', fixtureUser]);
    // A pending reversal changes no balance.
    view = await workspace();
    assert.equal(advanceItem().allocated, '40.000000');
    assert.equal((await ok(await readReceiptEvidence())).readinessDigest, beforePendingReversal.readinessDigest);

    const reviews = (id: string) => `finance/allocation-reversals/${id}/review`;
    const decision = { approve: true, reason: 'Bank recall confirmed', reviewed: true };
    for (const invalid of [{ reason: ' ' }, { reason: 'x'.repeat(1001) }, { reviewed: false }])
      await assert.rejects(server.reviewAllocationReversal(actor(checker), firstReversal, { ...decision, ...invalid }), refused('billing.reversal-invalid'));
    assert.equal((await post(reviews('nope'), decision)).status, 404);
    await failure(await post(reviews(randomUUID()), decision), 403, 'scope.denied');
    // The requester cannot decide their own reversal, and a manager without the reviewer grant cannot decide it at all.
    await failure(await post(reviews(firstReversal), decision), 400, 'gate.blocked');
    await assert.rejects(server.reviewAllocationReversal(actor(colleague), firstReversal, decision), refused('scope.denied'));
    await server.reviewAllocationReversal(actor(checker), firstReversal, decision);
    await server.reviewAllocationReversal(actor(checker), firstReversal, decision);
    await assert.rejects(server.reviewAllocationReversal(actor(checker), firstReversal, { ...decision, approve: false }), refused('gate.blocked'));
    const approvedReversal = await db.billingReceiptAllocationReversal.findUniqueOrThrow({ where: { id: firstReversal } });
    assert.deepEqual([approvedReversal.status, approvedReversal.reviewedByUserId, approvedReversal.reviewReason], ['APPROVED', checker, 'Bank recall confirmed']);
    view = await workspace();
    assert.deepEqual([advanceItem().allocated, advanceItem().outstanding],
      ['25.000000', advanceMilestone.amount.minus(25).toFixed(6)]);

    // The next request names the new revision; a rejected request leaves the exact effective basis as it was.
    const beforeRejectedReversal = await ok(await readReceiptEvidence());
    await failure(await post(reversals, reversalBody({ amount: '25.000001', expectedRevision: 1 })), 400, 'billing.reversal-over-allocation');
    await failure(await post(reversals, reversalBody({ amount: '5' })), 409, 'revision.stale');
    const { value: secondReversal } = await ok(await post(reversals, reversalBody({ amount: '5', expectedRevision: 1 })));
    await server.reviewAllocationReversal(actor(checker), secondReversal, { approve: false, reason: 'Recall withdrawn', reviewed: true });
    assert.equal((await db.billingReceiptAllocationReversal.findUniqueOrThrow({ where: { id: secondReversal } })).status, 'REJECTED');
    view = await workspace();
    assert.equal(advanceItem().allocated, '25.000000');
    assert.equal((await ok(await readReceiptEvidence())).readinessDigest, beforeRejectedReversal.readinessDigest);
    await assert.rejects(db.billingReceiptAllocationReversal.update({ where: { id: firstReversal }, data: { amount: '1' } }));
    await assert.rejects(db.billingReceiptAllocationReversal.deleteMany({ where: { id: secondReversal } }));

    // A finance manager proposes evidence-backed payment terms for the invoice, and a different finance reviewer decides them.
    const terms = `finance/invoices/${invoiceId}/payment-terms`;
    const termsBody = (body: Record<string, unknown> = {}) => ({ dueDate: '2027-01-31', basis: ' contractual_due_date ', termsDescription: 'Net 30 from invoice date',
      evidenceReference: 'Engagement letter clause 7.2', expectedRevision: 0, reviewed: true, ...body });
    for (const invalid of [{ dueDate: undefined }, { dueDate: '2027-02-30' }, { dueDate: '31/01/2027' }, { dueDate: '2027-01-31T00:00:00Z' }, { basis: 'NET_30' }, { basis: undefined },
      { termsDescription: ' ' }, { termsDescription: 'x'.repeat(301) }, { evidenceReference: '' }, { evidenceReference: 'x'.repeat(501) },
      { evidenceReference: 'https://files.example/letter.pdf' }, { evidenceReference: '\\\\share\\letter.pdf' }, { evidenceReference: 'Letter?v=2' }, { evidenceReference: 'Letter#7' },
      { reviewed: false }, { expectedRevision: -1 }, { expectedRevision: 0.5 }])
      await assert.rejects(server.submitInvoicePaymentTerms(actor(fixtureUser), invoiceId, termsBody(invalid)), refused('billing.terms-invalid'));
    await failure(await post(terms, termsBody({ dueDate: '2027-02-30' })), 400, 'billing.terms-invalid');
    await failure(await post(terms, termsBody(), false), 403, 'csrf.invalid');
    assert.equal((await post('finance/invoices/nope/payment-terms', termsBody())).status, 404);
    await failure(await post(`finance/invoices/${randomUUID()}/payment-terms`, termsBody()), 403, 'scope.denied');
    await assert.rejects(server.submitInvoicePaymentTerms(actor(checker), invoiceId, termsBody()), refused('scope.denied'));
    await failure(await post(terms, termsBody({ expectedRevision: 1 })), 409, 'revision.stale');
    const beforeCollectionTerms = await ok(await get(offboardingPath));
    assert.equal(beforeCollectionTerms.sections[1].items[0].count, 1);
    const { value: firstTerms } = await ok(await post(terms, termsBody()));
    assert.deepEqual(await ok(await post(terms, termsBody())), { value: firstTerms });
    await failure(await post(terms, termsBody({ dueDate: '2027-02-28' })), 400, 'gate.blocked');
    const pendingTerms = await db.billingInvoicePaymentTermsRevision.findUniqueOrThrow({ where: { id: firstTerms } });
    assert.deepEqual([pendingTerms.revision, pendingTerms.dueDate.toISOString().slice(0, 10), pendingTerms.basis, pendingTerms.termsDescription, pendingTerms.status],
      [1n, '2027-01-31', 'CONTRACTUAL_DUE_DATE', 'Net 30 from invoice date', 'PENDING_REVIEW']);
    assert.equal((await ok(await get(offboardingPath))).readinessDigest, beforeCollectionTerms.readinessDigest);


    const termsReview = (id: string) => `finance/invoice-payment-terms/${id}/review`;
    const termsDecision = { approve: true, reason: 'Matches the signed letter', reviewed: true };
    for (const invalid of [{ reason: '' }, { reason: 'x'.repeat(1001) }, { reviewed: false }])
      await assert.rejects(server.reviewInvoicePaymentTerms(actor(checker), firstTerms, { ...termsDecision, ...invalid }), refused('billing.terms-invalid'));
    assert.equal((await post(termsReview('nope'), termsDecision)).status, 404);
    await failure(await post(termsReview(randomUUID()), termsDecision), 403, 'scope.denied');
    await failure(await post(termsReview(firstTerms), termsDecision), 400, 'gate.blocked');
    await assert.rejects(server.reviewInvoicePaymentTerms(actor(colleague), firstTerms, termsDecision), refused('scope.denied'));
    await server.reviewInvoicePaymentTerms(actor(checker), firstTerms, termsDecision);
    await server.reviewInvoicePaymentTerms(actor(checker), firstTerms, termsDecision);
    await assert.rejects(server.reviewInvoicePaymentTerms(actor(checker), firstTerms, { ...termsDecision, reason: 'Changed my mind' }), refused('gate.blocked'));
    const approvedTerms = await db.billingInvoicePaymentTermsRevision.findUniqueOrThrow({ where: { id: firstTerms } });
    assert.deepEqual([approvedTerms.status, approvedTerms.reviewedByUserId, approvedTerms.reviewReason], ['APPROVED', checker, 'Matches the signed letter']);
    const afterCollectionTerms = await ok(await get(offboardingPath));
    assert.deepEqual(afterCollectionTerms.sections, beforeCollectionTerms.sections);
    assert.notEqual(afterCollectionTerms.readinessDigest, beforeCollectionTerms.readinessDigest);
    assert.doesNotMatch(JSON.stringify(afterCollectionTerms), /2027-01-31|Engagement letter clause 7\.2/);
    const collectionReview = {
      requestKey: randomUUID(), expectedRevision: afterCollectionTerms.archiveRevision,
      expectedReadinessDigest: afterCollectionTerms.readinessDigest, dispositionNotes: 'Finance must collect the posted balance.',
      acknowledgedActionItems: ['OUTSTANDING_INVOICES'], archiveClientOnCloseout: false,
    };
    await failure(await post(closeoutPath, { ...collectionReview, requestKey: randomUUID(),
      expectedReadinessDigest: beforeCollectionTerms.readinessDigest }), 409, 'generation.stale');
    const collectionReceipt = await ok(await post(closeoutPath, collectionReview));
    assert.equal(collectionReceipt.status, 'BLOCKED_DECISION');

    // The next proposal names revision 1; a rejected proposal leaves the approved terms in force.
    await failure(await post(terms, termsBody({ dueDate: '2027-02-28' })), 409, 'revision.stale');
    const { value: secondTerms } = await ok(await post(terms, termsBody({ dueDate: '2027-02-28', basis: 'REVIEWED_TERMS_SNAPSHOT', expectedRevision: 1 })));
    await server.reviewInvoicePaymentTerms(actor(checker), secondTerms, { approve: false, reason: 'No signed variation', reviewed: true });
    assert.equal((await db.billingInvoicePaymentTermsRevision.findUniqueOrThrow({ where: { id: secondTerms } })).status, 'REJECTED');
    assert.equal((await ok(await get(offboardingPath))).readinessDigest, afterCollectionTerms.readinessDigest);

    await assert.rejects(db.billingInvoicePaymentTermsRevision.update({ where: { id: firstTerms }, data: { dueDate: new Date('2027-03-01') } }));
    await assert.rejects(db.billingInvoicePaymentTermsRevision.deleteMany({ where: { id: secondTerms } }));

    // The invoice workspace shows the invoice with its exact line source, allocations and reversal history, receipts,
    // credit notes and payment terms, and what this reader may do next.
    const total = advanceMilestone.amount;
    const workspaceView = await ok(await get(`finance/invoices/${invoiceId}`));
    assert.deepEqual([workspaceView.id, workspaceView.billingAccountId, workspaceView.invoiceNumber, workspaceView.currency, workspaceView.total, workspaceView.status],
      [invoiceId, account.id, number, 'QAR', total.toFixed(6), 'SENT']);
    assert.deepEqual([workspaceView.credited, workspaceView.allocated, workspaceView.outstanding], ['10.000000', '25.000000', total.minus(35).toFixed(6)]);
    assert.deepEqual(workspaceView.lines.map((line: { id: string; source: unknown }) => [line.id, line.source]), [[lines[0].id, {
      lineId: lines[0].id, kind: 'FEE_MILESTONE', state: 'AVAILABLE', sourceId: advanceMilestone.id, sourceRevision: 1, feeAgreementId: agreement.id,
      workDate: null, durationMinutes: null, message: 'ADVANCE fee milestone. The settlement workspace rechecks current finance access.' }]]);
    assert.equal(workspaceView.allocations.length, 1);
    const allocationView = workspaceView.allocations[0];
    assert.deepEqual([allocationView.id, allocationView.receiptReference, allocationView.amount, allocationView.appliedAfterReversals, allocationView.reversed,
      allocationView.remainingToReverse, allocationView.latestReversalRevision, allocationView.canRequestReversal, allocationView.canReviewReversal],
      [allocated.allocationId, 'Bank transfer 1', '40.000000', '25.000000', '15.000000', '25.000000', 2, true, false]);
    assert.deepEqual(allocationView.reversals.map((r: { id: string; status: string; revision: number }) => [r.id, r.status, r.revision]),
      [[secondReversal, 'REJECTED', 2], [firstReversal, 'APPROVED', 1]]);
    assert.deepEqual(workspaceView.receipts.map((r: { id: string; amount: string; allocated: string; remaining: string }) => [r.id, r.amount, r.allocated, r.remaining]),
      [[checkerReceipt, '5.000000', '0.000000', '5.000000'], [receiptId, '100.500000', '25.000000', '75.500000']]);
    assert.deepEqual(workspaceView.creditNotes.map((c: { id: string; amount: string }) => [c.id, c.amount]), [[creditId, '10.000000']]);
    assert.deepEqual(workspaceView.paymentTerms.map((t: { id: string; revision: number; dueDate: string; status: string }) => [t.id, t.revision, t.dueDate, t.status]),
      [[secondTerms, 2, '2027-02-28', 'REJECTED'], [firstTerms, 1, '2027-01-31', 'APPROVED']]);
    assert.deepEqual([workspaceView.receiptsHaveMore, workspaceView.creditNotesHaveMore, workspaceView.paymentTermsHaveMore], [false, false, false]);
    // The session user prepared the invoice, so cannot approve it; they manage and review the client's billing.
    assert.deepEqual([workspaceView.canSubmitPaymentTerms, workspaceView.canReviewPaymentTerms, workspaceView.canIssueCreditNote, workspaceView.canApproveInvoice,
      workspaceView.canPostInvoice, workspaceView.canSendInvoice, workspaceView.canAct, workspaceView.accessMode, workspaceView.accessReason],
      [true, false, true, false, true, true, true, 'OPERATIONAL', null]);
    // A finance reviewer may approve another's invoice and review a pending proposal, but not request reversals or terms.
    const pendingProposal = (await ok(await post(terms, termsBody({ dueDate: '2027-03-31', expectedRevision: 2 })))).value;
    const reviewerView = await server.invoiceWorkspace(actor(checker), invoiceId);
    assert.deepEqual([reviewerView.canSubmitPaymentTerms, reviewerView.canReviewPaymentTerms, reviewerView.canIssueCreditNote, reviewerView.canApproveInvoice,
      reviewerView.canPostInvoice, reviewerView.allocations[0].canRequestReversal], [false, true, false, true, false, false]);
    assert.equal((await ok(await get(`finance/invoices/${invoiceId}`))).canSubmitPaymentTerms, false);
    await server.reviewInvoicePaymentTerms(actor(checker), pendingProposal, { approve: true, reason: 'Variation signed', reviewed: true });
    // History pages walk back from a cursor of both values.
    const receiptPage = await ok(await get(`finance/invoices/${invoiceId}?receiptBefore=${encodeURIComponent(workspaceView.receipts[0].receivedAt)}&receiptBeforeId=${checkerReceipt}`));
    assert.deepEqual(receiptPage.receipts.map((r: { id: string }) => r.id), [receiptId]);
    await failure(await get(`finance/invoices/${invoiceId}?receiptBefore=2026-12-14T09:30:00.000Z`), 400, 'billing.invalid');
    for (const cursor of [{ receiptBefore: '2026-12-14T09:30:00.000Z' }, { receiptBeforeId: receiptId }, { creditBefore: 'nope', creditBeforeId: creditId },
      { receiptBefore: '2026-12-14T09:30:00.000Z', receiptBeforeId: '00000000-0000-0000-0000-000000000000' }])
      await assert.rejects(server.invoiceWorkspace(actor(fixtureUser), invoiceId, cursor), refused('billing.invalid'));
    assert.equal((await get('finance/invoices/nope')).status, 404);
    await failure(await get(`finance/invoices/${randomUUID()}`), 403, 'scope.denied');
    await assert.rejects(server.invoiceWorkspace(actor(colleague), invoiceId), refused('scope.denied'));

    // The firm invoice workbench lists invoices for firm-wide finance users with complete per-currency totals.
    const workbench = await ok(await get('finance/invoices'));
    assert.deepEqual([workbench.total, workbench.page, workbench.pageSize, workbench.accessMode, workbench.accessReason], [1, 0, 25, 'OPERATIONAL', null]);
    assert.deepEqual(workbench.totals, [{ currency: 'QAR', basis: 'POSTED', count: 1, total: total.toFixed(6), credited: '10.000000', allocated: '25.000000',
      outstanding: total.minus(35).toFixed(6) }]);
    const listed = workbench.items[0];
    assert.deepEqual([listed.id, listed.invoiceNumber, listed.clientId, listed.kind, listed.engagementId, listed.multipleEngagements, listed.status, listed.revision,
      listed.outstanding, listed.approvedDueDate, listed.paymentTermsPending], [invoiceId, number, clientId, 'ADVANCE', agreement.engagementId, false, 'SENT', 1,
      total.minus(35).toFixed(6), '2027-03-31', false]);
    assert.equal((await ok(await get(`finance/invoices?status=SENT&currency=qar&clientId=${clientId}&number=${number.slice(4, 12).toLowerCase()}&page=0`))).total, 1);
    const financeManager = actor(fixtureUser);
    for (const filter of [{ status: 'SENT' }, { currency: ' qar ' }, { clientId: clientId.toUpperCase() }, { number: number.slice(4, 12).toLowerCase() }, { page: '0' }, { status: '' }])
      assert.equal((await server.invoiceWorkbench(financeManager, filter)).total, 1, JSON.stringify(filter));
    for (const filter of [{ status: 'DRAFT' }, { currency: 'USD' }, { clientId: randomUUID() }, { number: 'zzz' }, { status: 'CANCELLED' }]) {
      const empty = await server.invoiceWorkbench(financeManager, filter);
      assert.deepEqual([empty.total, empty.totals], [0, []], JSON.stringify(filter));
    }
    assert.deepEqual((await server.invoiceWorkbench(financeManager, { page: '1' })).items, []);
    await failure(await get('finance/invoices?status=sent'), 400, 'request.invalid');
    for (const filter of [{ status: 'sent' }, { currency: 'QA' }, { currency: 'Q1R' }, { clientId: 'nope' }, { clientId: '00000000-0000-0000-0000-000000000000' },
      { number: 'x'.repeat(51) }, { page: '-1' }, { page: '10001' }, { page: 'one' }, { status: ['SENT', 'POSTED'] }])
      await assert.rejects(server.invoiceWorkbench(financeManager, filter), refused('request.invalid'));
    // Workbench reads need firm-wide finance authority; a client-scoped grant is not enough.
    await assert.rejects(server.invoiceWorkbench(actor(colleague)), refused('scope.denied'));

    // Firm receivables ageing reads every posted firm invoice as of a UTC date, with exact settlement figures.
    const today = new Date().toISOString().slice(0, 10);
    const clientRow = await db.client.findUniqueOrThrow({ where: { id: clientId }, select: { legalName: true, name: true } });
    const legalName = clientRow.legalName ?? clientRow.name;
    const engagementRow = agreement.engagementId ? await db.engagement.findUniqueOrThrow({ where: { id: agreement.engagementId } }) : null;
    const engagementName = engagementRow?.serviceRoute && engagementRow.periodStart && engagementRow.periodEnd
      ? `${engagementRow.serviceRoute} · ${engagementRow.periodStart.toISOString().slice(0, 10)}–${engagementRow.periodEnd.toISOString().slice(0, 10)}` : null;
    const outstanding = total.minus(35).toFixed(6);
    const aging = await ok(await get(`finance/receivables-aging?asOf=${today}`));
    assert.equal(aging.asOfDate, today);
    assert.match(aging.dateBasis, /^UTC invoice posting/);
    assert.match(aging.bucketPolicy, /Currency totals are never combined\.$/);
    assert.deepEqual(aging.rows, [{
      invoiceId, clientId, legalClientName: legalName, engagementId: agreement.engagementId, engagementName, invoiceType: 'ADVANCE', invoiceNumber: number,
      dueDate: '2027-03-31', originalAmount: total.toFixed(6), appliedReceipts: '40.000000', reversedReceipts: '15.000000', appliedCredits: '10.000000', outstanding,
      daysOverdue: 0, bucket: 'CURRENT_NOT_YET_DUE', currency: 'QAR', paymentTermsStatus: 'APPROVED',
      financeRecipients: ['Mona Saleh <mona@gulf.example>', 'Noor Haddad <noor@gulf.example>'],
    }]);
    const subtotalOf = (key: Record<string, unknown>) => ({ ...key, currency: 'QAR', invoiceCount: 1, originalAmount: total.toFixed(6), appliedReceipts: '40.000000',
      reversedReceipts: '15.000000', appliedCredits: '10.000000', outstanding });
    assert.deepEqual(aging.clientCurrencySubtotals, [subtotalOf({ clientId, legalClientName: legalName, engagementId: null, engagementName: null })]);
    assert.deepEqual(aging.engagementCurrencySubtotals, agreement.engagementId
      ? [subtotalOf({ clientId, legalClientName: legalName, engagementId: agreement.engagementId, engagementName })] : []);
    assert.deepEqual(aging.currencySubtotals, [subtotalOf({ clientId: null, legalClientName: null, engagementId: null, engagementName: null })]);
    // Days overdue use calendar dates; the buckets follow the source policy.
    const later = await server.receivablesAging(financeManager, '2027-04-15');
    assert.deepEqual([later.rows[0].daysOverdue, later.rows[0].bucket], [15, 'OVERDUE_1_30']);
    assert.deepEqual([server.agingBucket('2027-03-31', '2027-07-01', later.rows[0].outstanding), server.agingBucket(null, '2027-07-01', later.rows[0].outstanding),
      server.agingBucket('2027-03-31', '2027-05-30', later.rows[0].outstanding), server.agingBucket('2027-03-31', '2027-06-29', later.rows[0].outstanding),
      server.daysOverdue('2027-03-31', '2027-03-30'), server.daysOverdue(null, '2027-03-30')],
      ['OVERDUE_OVER_90', 'UNDATED_REVIEW_REQUIRED', 'OVERDUE_31_60', 'OVERDUE_61_90', 0, null]);
    // Before the invoice was posted there is nothing to age.
    const before = await server.receivablesAging(financeManager, '2026-01-01');
    assert.deepEqual([before.rows, before.clientCurrencySubtotals, before.engagementCurrencySubtotals, before.currencySubtotals], [[], [], [], []]);
    await failure(await get('finance/receivables-aging?asOf=2026-02-30'), 400, 'finance.as-of-invalid');
    for (const asOf of [undefined, '', 'nope', '2026-1-01', '2026-13-01', '0000-01-01', '2026-01-01T00:00:00Z', 20260101])
      assert.equal(server.parseAsOfDate(asOf), null, String(asOf));
    assert.equal(server.parseAsOfDate(['2026-01-01', 'nope']), '2026-01-01');
    await assert.rejects(server.receivablesAging(financeManager, '9999-12-31'), refused('finance.as-of-invalid'));
    await assert.rejects(server.receivablesAgingView(financeManager, 'nope'), refused('finance.as-of-invalid'));
    // Ageing needs firm-wide finance authority; a client-scoped grant is not enough.
    await assert.rejects(server.receivablesAging(actor(colleague), today), refused('scope.denied'));
    // The CSV export carries the rows and every subtotal, with the report date in a header.
    const exported = await post('finance/receivables-aging/export', { asOfDate: today });
    assert.equal(exported.status, 200, await exported.clone().text());
    assert.deepEqual([exported.headers.get('content-type'), exported.headers.get('content-disposition'), exported.headers.get('x-receivables-as-of'), exported.headers.get('cache-control')],
      ['text/csv; charset=utf-8', `attachment; filename="firm-receivables-aging-${today}.csv"`, today, 'no-store']);
    const csv = (await exported.text()).split('\r\n');
    assert.equal(csv.length, (agreement.engagementId ? 5 : 4) + 1);
    assert.equal(csv.at(-1), '');
    assert.match(csv[0], /^As of date,Invoice ID,Legal client,/);
    assert.equal(csv[1], [`"${today}"`, `"${invoiceId}"`, `"${legalName}"`, `"${clientId}"`, `"${engagementName ?? ''}"`, `"${agreement.engagementId ?? ''}"`, '"ADVANCE"',
      `"${number}"`, '"2027-03-31"', total.toFixed(6), '40.000000', '15.000000', '10.000000', outstanding, '"0"', '"CURRENT_NOT_YET_DUE"', '"QAR"', '"APPROVED"',
      '"Mona Saleh <mona@gulf.example>; Noor Haddad <noor@gulf.example>"'].join(','));
    assert.match(csv[2], /^"[^"]+","CLIENT CURRENCY TOTAL",/);
    assert.match(csv.at(-2)!, new RegExp(`^"${today}","CURRENCY TOTAL","","","","","","","",${total.toFixed(6).replace('.', '\\.')},`));
    await failure(await post('finance/receivables-aging/export', { asOfDate: '2026/01/01' }), 400, 'finance.as-of-invalid');
    await failure(await post('finance/receivables-aging/export', { asOfDate: today }, false), 403, 'csrf.invalid');
    await assert.rejects(server.receivablesAgingExport(actor(colleague), { asOfDate: today }), refused('scope.denied'));
    await assert.rejects(server.receivablesAgingExport(financeManager, { asOfDate: 20260101 }), refused('finance.as-of-invalid'));

    // Unbilled time observes retained time and its billing-source reservations for firm-wide finance users.
    const rateCard = (await db.practiceRateCard.create({ data: { firmId, grade: 'AUDIT_SENIOR', currency: 'QAR', hourlyRate: '300', effectiveFrom: new Date('2026-01-01T00:00:00Z'), createdBy: fixtureUser } })).id;
    const gradeAssignment = (await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: fixtureUser, grade: 'AUDIT_SENIOR', effectiveFrom: new Date('2026-01-01T00:00:00Z'), assignedBy: colleague } })).id;
    const timeEntry = async (workDate: string, minutes: number, engagementId = engagement) => (await db.practiceTimeEntry.create({ data: {
      firmId, clientId, engagementId, staffUserId: fixtureUser, gradeAssignmentId: gradeAssignment, rateCardId: rateCard, workDate: new Date(`${workDate}T00:00:00Z`),
      minutes, grade: 'AUDIT_SENIOR', currency: 'QAR', hourlyRateSnapshot: '300', chargeOutValueSnapshot: String(minutes * 5),
    } })).id;
    const offboardingTime = async () => (await ok(await get(`clients/${clientId}/offboarding-readiness`))).sections[1].items[3];
    assert.equal((await offboardingTime()).count, 0);
    const reservedEntry = await timeEntry('2026-11-02', 90);
    const openEntry = await timeEntry('2026-11-03', 50);
    const replacedEntry = await timeEntry('2026-11-04', 60);
    const replacementEntry = await timeEntry('2026-11-04', 45);
    await db.practiceTimeEntryCorrection.create({ data: { firmId, engagementId: engagement, staffUserId: fixtureUser, originalEntryId: replacedEntry,
      replacementEntryId: replacementEntry, reason: 'Wrong duration', correctedBy: fixtureUser } });
    const timeInvoice = randomUUID(), timeLine = randomUUID();
    await db.billingInvoice.create({ data: { id: timeInvoice, firmId, billingAccountId: account.id, invoiceNumber: 'TIME-0001', currency: 'QAR', subtotal: '450', tax: '0', total: '450',
      createdByUserId: fixtureUser, createdAt: new Date() } });
    await db.billingInvoiceLine.create({ data: { id: timeLine, firmId, invoiceId: timeInvoice, description: 'Fieldwork time', quantity: '1.5', unitPrice: '300', lineTotal: '450',
      sourceKind: 'TIME', sourceId: reservedEntry, sourceRevision: 1n } });
    await db.billingSourceAllocation.create({ data: { id: randomUUID(), firmId, invoiceLineId: timeLine, sourceKind: 'TIME', sourceId: reservedEntry, sourceRevision: 1n,
      quantity: '1.5', amount: '450', createdAt: new Date() } });
    const engagementFacts = await db.engagement.findUniqueOrThrow({ where: { id: engagement } });
    const label = `${engagementFacts.serviceRoute} · ${engagementFacts.periodStart!.toISOString().slice(0, 10)}–${engagementFacts.periodEnd!.toISOString().slice(0, 10)}`;
    const basis = agreement.engagementId === engagement ? 'FIXED_FEE_REFERENCE' : 'TIME_SOURCE_REFERENCE';
    const unbilled = await ok(await get('finance/unbilled-time?from=2026-11-01&to=2026-11-30'));
    assert.deepEqual([unbilled.from, unbilled.to, unbilled.totalEntries, unbilled.page, unbilled.pageSize, unbilled.hasMore], ['2026-11-01', '2026-11-30', '3', 0, 50, false]);
    assert.match(unbilled.observedAtUtc, /^\d{4}-\d{2}-\d{2}T/);
    assert.match(unbilled.basisNotice, /^Current approved-time/);
    const timeRow = (timeEntryId: string, workDate: string, durationMinutes: number, standardValue: string, bucket: string, invoice: [string, string] | null, reason: string | null) => ({
      timeEntryId, revision: 1, clientId, clientName: legalName, engagementId: engagement, engagementLabel: label, workDate, durationMinutes, currency: 'QAR', standardValue,
      bucket, feeBasis: basis, invoiceId: invoice?.[0] ?? null, invoiceNumber: invoice?.[1] ?? null, reason });
    assert.deepEqual(unbilled.rows, [
      timeRow(reservedEntry, '2026-11-02', 90, '450.000000', 'RESERVED', [timeInvoice, 'TIME-0001'], null),
      timeRow(openEntry, '2026-11-03', 50, '250.000000', 'UNALLOCATED', null, null),
      timeRow(replacementEntry, '2026-11-04', 45, '225.000000', 'REVIEW_REQUIRED', null, 'Corrected time requires review of its prior billing links.'),
    ]);
    const subtotal = (bucket: string, minutes: string, value: string) => ({ currency: 'QAR', bucket, feeBasis: basis, entryCount: '1', minutes, standardValue: value, unavailableValueCount: '0' });
    assert.deepEqual(unbilled.subtotals, [subtotal('RESERVED', '90', '450.000000'), subtotal('REVIEW_REQUIRED', '45', '225.000000'), subtotal('UNALLOCATED', '50', '250.000000')]);
    const handover = await ok(await get(`clients/${clientId}/offboarding-readiness`));
    const timeFinding = handover.sections[1].items[3];
    assert.equal(timeFinding.key, 'APPROVED_UNBILLED_TIME');
    assert.equal(timeFinding.count, 3);
    assert.equal(timeFinding.state, 'ACTION_REQUIRED');
    assert.equal(timeFinding.detail, `RESERVED/${basis} 1; REVIEW_REQUIRED/${basis} 1; UNALLOCATED/${basis} 1`);
    assert.ok(!JSON.stringify(handover).includes(reservedEntry));
    const unbilledPage = await server.unbilledTime(financeManager, { from: '2026-11-01', to: '2026-11-30', pageSize: '10', page: '1', clientId: clientId.toUpperCase(), engagementId: engagement });
    assert.deepEqual([unbilledPage.rows, unbilledPage.totalEntries, unbilledPage.hasMore, unbilledPage.subtotals.length], [[], '3', false, 3]);
    assert.equal((await server.unbilledTime(financeManager, { from: '2026-11-03', to: '2026-11-03' })).totalEntries, '1');
    await failure(await get('finance/unbilled-time?from=2026-11-30&to=2026-11-01'), 400, 'wip.query-invalid');
    for (const invalid of [{ from: undefined }, { from: '2025-11-01', to: '2026-11-02' }, { pageSize: '20' }, { page: '-1' }, { page: '10001' }, { page: 'one' },
      { clientId: '00000000-0000-0000-0000-000000000000' }, { engagementId: 'nope' }, { from: '2026-02-30' }])
      await assert.rejects(server.unbilledTime(financeManager, { from: '2026-11-01', to: '2026-11-30', ...invalid }), refused('wip.query-invalid'), JSON.stringify(invalid));
    await failure(await get(`finance/unbilled-time?from=2026-11-01&to=2026-11-30&clientId=${randomUUID()}`), 403, 'scope.denied');
    await assert.rejects(server.unbilledTime(financeManager, { from: '2026-11-01', to: '2026-11-30', engagementId: randomUUID() }), refused('scope.denied'));
    await assert.rejects(server.unbilledTime(actor(colleague), { from: '2026-11-01', to: '2026-11-30' }), refused('scope.denied'));
    // A billing link that does not match its source is never guessed into a bucket.
    await db.billingSourceAllocation.create({ data: { id: randomUUID(), firmId, invoiceLineId: timeLine, sourceKind: 'TIME', sourceId: openEntry, sourceRevision: 1n,
      quantity: '1', amount: '1', createdAt: new Date() } });
    await assert.rejects(server.unbilledTime(financeManager, { from: '2026-11-01', to: '2026-11-30' }), refused('wip.source-integrity'));

    const inconsistent = await offboardingTime();
    assert.deepEqual([inconsistent.count, inconsistent.state], [null, 'UNKNOWN']);
    await timeEntry('2027-11-03', 60);
    const longHistory = await offboardingTime();
    assert.equal(longHistory.count, null);
    assert.match(longHistory.detail, /366-day/);

    // The billing record is protected history.
    await assert.rejects(db.billingInvoice.update({ where: { id: invoiceId }, data: { status: 'DRAFT' } }));
    await assert.rejects(db.billingInvoice.update({ where: { id: invoiceId }, data: { total: '1' } }));
    await assert.rejects(db.billingInvoiceLine.update({ where: { id: lines[0].id }, data: { description: 'Edited' } }));
    await assert.rejects(db.billingInvoiceLine.deleteMany({ where: { invoiceId } }));
    await assert.rejects(db.billingSourceAllocation.deleteMany({ where: { invoiceLineId: lines[0].id } }));
    await assert.rejects(db.billingAccount.update({ where: { id: account.id }, data: { currency: 'USD' } }));
    await assert.rejects(db.firmFinanceProfile.deleteMany({ where: { id: draft.id } }));
    await assert.rejects(db.feeMilestone.update({ where: { id: advanceMilestone.id }, data: { invoiceId: null } }));
    await assert.rejects(db.billingReceipt.update({ where: { id: receiptId }, data: { reference: 'Edited' } }));
    await assert.rejects(db.billingReceiptAllocation.deleteMany({ where: { receiptId } }));
    await assert.rejects(db.billingCreditNote.update({ where: { id: creditId }, data: { amount: '1' } }));
    await assert.rejects(db.billingCommandReceipt.updateMany({ where: { requestId: firstReceipt }, data: { outcomeJson: '{}' } }));

    // [AC-05] Independent finance users compete for the same five QAR. Either can win.
    const beforeRace = await server.invoiceWorkspace(actor(fixtureUser), invoiceId);
    const beforeReceiptBasis = await ok(await readReceiptEvidence());
    const receiptFinding = (view: typeof beforeReceiptBasis) => view.sections[1].items.find((row: { key: string }) => row.key === 'UNAPPLIED_RECEIPTS');
    assert.equal(receiptFinding(beforeReceiptBasis)?.state, 'ACTION_REQUIRED');
    const receiptReview = { requestKey: randomUUID(), expectedRevision: beforeReceiptBasis.archiveRevision,
      expectedReadinessDigest: beforeReceiptBasis.readinessDigest, dispositionNotes: 'Finance must reconcile the unapplied receipts.',
      acknowledgedActionItems: ['UNAPPLIED_RECEIPTS'], archiveClientOnCloseout: false };
    const retainedReceiptReview = await ok(await reviewReceiptEvidence(receiptReview));
    assert.equal(retainedReceiptReview.status, 'BLOCKED_DECISION');
    const actors = [fixtureUser, checker];
    const requests = actors.map(() => ({ requestId: randomUUID(), invoiceId, amount: '5', reviewed: true }));
    const compete = (index: number) => server.allocateReceipt(actor(actors[index]), checkerReceipt, requests[index]);
    const attempts = await Promise.allSettled([compete(0), compete(1)]);
    const winner = attempts.findIndex(item => item.status === 'fulfilled');
    assert.ok(winner >= 0);
    const success = attempts[winner], conflict = attempts[1 - winner];
    assert.ok(success.status === 'fulfilled');
    assert.ok(conflict.status === 'rejected');
    refused('billing.over-allocation')(conflict.reason);
    assert.deepEqual(await compete(winner), success.value);
    const applications = await db.billingReceiptAllocation.findMany({ where: { firmId, receiptId: checkerReceipt } });
    assert.deepEqual(applications.map(row => [row.id, row.invoiceId, row.amount.toFixed(6)]),
      [[success.value.allocationId, invoiceId, '5.000000']]);
    assert.equal(await db.billingCommandReceipt.count({ where: { firmId, requestId: { in: requests.map(item => item.requestId) } } }), 1);
    const afterWin = await server.invoiceWorkspace(actor(fixtureUser), invoiceId);
    assert.notEqual(afterWin.outstanding, beforeRace.outstanding);
    const recall = await server.requestAllocationReversal(actor(fixtureUser), success.value.allocationId,
      reversalBody({ amount: '5', reference: 'Cash returned' }));
    await server.reviewAllocationReversal(actor(checker), recall, decision);
    const afterRecall = await server.invoiceWorkspace(actor(fixtureUser), invoiceId);
    assert.equal(afterRecall.allocations.find(item => item.id === success.value.allocationId)?.appliedAfterReversals, '0.000000');
    assert.equal(await db.billingReceiptAllocation.count({ where: { firmId, receiptId: checkerReceipt } }), 1);
    // The reversal restores the invoice balance; the accepted allocation and its reversal stay as history.
    assert.equal(afterRecall.outstanding, beforeRace.outstanding);
    assert.equal(afterRecall.allocated, beforeRace.allocated);
    const afterReceiptBasis = await ok(await readReceiptEvidence());
    assert.deepEqual(afterReceiptBasis.sections, beforeReceiptBasis.sections);
    assert.notEqual(afterReceiptBasis.readinessDigest, beforeReceiptBasis.readinessDigest, 'same public findings are not the same receipt evidence');
    for (const privateFact of [receiptId, checkerReceipt, success.value.allocationId, recall, 'Cash returned']) {
      assert.equal(JSON.stringify(afterReceiptBasis).includes(privateFact), false, 'private cash evidence is not part of the response');
    }
    await failure(await reviewReceiptEvidence({ ...receiptReview, requestKey: randomUUID() }), 409, 'generation.stale');
    assert.deepEqual(await ok(await reviewReceiptEvidence(receiptReview)), retainedReceiptReview);
    // A reversed pair is never posted twice: the source keeps one allocation per receipt and invoice, so a new request
    // for the freed five is refused under either actor and the history stays one allocation with one approved reversal.
    const again = [randomUUID(), randomUUID()].map(requestId => ({ requestId, invoiceId, amount: '5', reviewed: true }));
    const reapplied = await Promise.allSettled(again.map((body, index) => server.allocateReceipt(actor(actors[index]), checkerReceipt, body)));
    for (const item of reapplied) {
      assert.ok(item.status === 'rejected');
      refused('idempotency.conflict')(item.reason);
    }
    const unchanged = await server.invoiceWorkspace(actor(fixtureUser), invoiceId);
    assert.deepEqual([unchanged.outstanding, unchanged.allocated], [beforeRace.outstanding, beforeRace.allocated]);
    assert.equal(await db.billingReceiptAllocation.count({ where: { firmId, receiptId: checkerReceipt } }), 1);
    assert.equal(await db.billingCommandReceipt.count({ where: { firmId, requestId: { in: again.map(item => item.requestId) } } }), 0);
    assert.equal(await db.billingReceiptAllocationReversal.count({ where: { firmId, receiptAllocationId: success.value.allocationId } }), 1);

    // A separately approved terms revision still changes review evidence when its due date is unchanged.
    const beforeSameDueRevision = await ok(await get(offboardingPath));
    const sameDue = (await ok(await post(terms, termsBody({ dueDate: '2027-03-31', expectedRevision: 3,
      evidenceReference: 'Reviewed successor for the same due date' })))).value;
    assert.equal((await ok(await get(offboardingPath))).readinessDigest, beforeSameDueRevision.readinessDigest);
    await server.reviewInvoicePaymentTerms(actor(checker), sameDue, { approve: true, reason: 'Current contract evidence confirmed', reviewed: true });
    const afterSameDueRevision = await ok(await get(offboardingPath));
    assert.deepEqual(afterSameDueRevision.sections, beforeSameDueRevision.sections);
    assert.notEqual(afterSameDueRevision.readinessDigest, beforeSameDueRevision.readinessDigest);
    assert.deepEqual(await ok(await post(closeoutPath, collectionReview)), collectionReceipt);
    assert.equal(await db.clientOffboardingRecord.count({ where: { clientId } }), 3);

    // Count all permitted drafts and retain the last page in the review digest.
    const seedUnposted = (first: number, last: number) => db.$executeRaw`
      INSERT INTO "BillingInvoice" (id, "firmId", "billingAccountId", "invoiceNumber", currency,
        subtotal, tax, total, "createdByUserId", "createdAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${account.id}::uuid, 'SYN-OFFBOARDING-DRAFT-' || serial,
        'QAR', 1, 0, 1, ${fixtureUser}::uuid, now()
      FROM generate_series(${first}::integer, ${last}::integer) AS serial`;
    const existingDrafts = await db.billingInvoice.count({ where: {
      firmId, billingAccountId: account.id, status: { in: ['DRAFT', 'REVIEW_REQUIRED', 'APPROVED'] },
    } });
    assert.ok(existingDrafts < 10_000);
    const remaining = 10_000 - existingDrafts;
    assert.equal(await seedUnposted(1, remaining), remaining);
    const supportedUnposted = unposted(await ok(await get(offboardingPath)));
    assert.deepEqual([supportedUnposted.state, supportedUnposted.count], ['ACTION_REQUIRED', 10_000]);
    const lastDraft = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
    await db.billingInvoice.create({ data: { id: lastDraft, firmId, billingAccountId: account.id,
      invoiceNumber: 'SYN-OFFBOARDING-LAST', currency: 'QAR', subtotal: '1', tax: '0', total: '1',
      createdByUserId: fixtureUser, createdAt: new Date() } });
    const largeReview = await ok(await get(offboardingPath));
    assert.deepEqual([unposted(largeReview).state, unposted(largeReview).count], ['ACTION_REQUIRED', 10_001]);
    assert.ok(!JSON.stringify(largeReview).includes(lastDraft));
    assert.equal((await ok(await readReceiptEvidence())).readinessDigest, largeReview.readinessDigest);
    await ok(await post(invoicePath('submit', lastDraft), undefined, true, evidenceFixture.origin));
    const submittedLast = await ok(await readReceiptEvidence());
    assert.deepEqual(submittedLast.sections, largeReview.sections);
    assert.notEqual(submittedLast.readinessDigest, largeReview.readinessDigest);
    await failure(await reviewReceiptEvidence({ ...reviewedInvoiceStage, requestKey: randomUUID(),
      expectedRevision: largeReview.archiveRevision, expectedReadinessDigest: largeReview.readinessDigest }), 409, 'generation.stale');
    assert.deepEqual(await ok(await reviewReceiptEvidence(reviewedInvoiceStage)), offboardingReceipt);

    // A retained time invoice can legitimately contain work from two engagements of one client.
    // AC-41: prove both variants through the separate signed-in evidence reader. Both listeners
    // keep their normal rate limits; the original listener continues the billing command journey.
    const timePostedAt = new Date('2026-12-12T00:00:00Z');
    const priorDate = '2026-12-11', timeAsOfDate = '2026-12-12';
    const readAging = async (asOf: string): Promise<Awaited<ReturnType<typeof server.receivablesAgingView>>> =>
      ok(await get(`finance/receivables-aging?asOf=${asOf}`, evidenceFixture.origin));
    const priorToTimePosting = await readAging(priorDate);
    const beforeTimeInvoices = await readAging(timeAsOfDate);
    const otherEngagement = (await db.engagement.create({ data: {
      firmId, clientId, name: 'Second audit period', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'),
    } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: otherEngagement, role: 'PREPARER' } });
    const seedPostedTime = async (number: string, sources: readonly { sourceId: string; amount: string; quantity: string }[], amount: string) => {
      const id = randomUUID();
      await db.billingInvoice.create({ data: { id, firmId, billingAccountId: account.id, invoiceNumber: number, currency: 'QAR', status: 'POSTED',
        subtotal: amount, tax: '0', total: amount, createdByUserId: fixtureUser, createdAt: timePostedAt, approvedByUserId: checker,
        approvedAt: timePostedAt, postedAt: timePostedAt } });
      await db.billingInvoiceLine.createMany({ data: sources.map(source => ({ id: randomUUID(), firmId, invoiceId: id, description: 'Retained time',
        quantity: source.quantity, unitPrice: '300', lineTotal: source.amount, sourceKind: 'TIME', sourceId: source.sourceId, sourceRevision: 1n })) });
      return id;
    };
    const singleEngagementInvoice = await seedPostedTime('SYN-AR-TIME-SINGLE', [
      { sourceId: await timeEntry('2026-12-07', 30), amount: '150', quantity: '0.5' },
      { sourceId: await timeEntry('2026-12-08', 60), amount: '300', quantity: '1' },
    ], '450');
    const multiEngagementInvoice = await seedPostedTime('SYN-AR-TIME-MULTI', [
      { sourceId: await timeEntry('2026-12-09', 15), amount: '75', quantity: '0.25' },
      { sourceId: await timeEntry('2026-12-10', 45, otherEngagement), amount: '225', quantity: '0.75' },
    ], '300');
    assert.deepEqual(await readAging(priorDate), priorToTimePosting);
    const timed = await readAging(timeAsOfDate);
    const attributes = (id: string) => timed.rows.filter(row => row.invoiceId === id)
      .map(row => [row.invoiceType, row.clientId, row.engagementId, row.engagementName, row.currency, row.outstanding]);
    assert.deepEqual(attributes(singleEngagementInvoice), [['TIME', clientId, engagement, label, 'QAR', '450.000000']]);
    assert.deepEqual(attributes(multiEngagementInvoice), [['TIME', clientId, null, null, 'QAR', '300.000000']]);
    const microBalance = (subtotal: { outstanding: string } | undefined) => BigInt((subtotal?.outstanding ?? '0').replace('.', ''));
    const delta = (before: { outstanding: string } | undefined, after: { outstanding: string } | undefined) => microBalance(after) - microBalance(before);
    type Aging = typeof timed;
    const forClient = (snapshot: Aging) => snapshot.clientCurrencySubtotals.find(row => row.clientId === clientId && row.currency === 'QAR');
    const forCurrency = (snapshot: Aging) => snapshot.currencySubtotals.find(row => row.currency === 'QAR');
    const forEngagement = (snapshot: Aging) => snapshot.engagementCurrencySubtotals.find(row => row.engagementId === engagement && row.currency === 'QAR');
    assert.equal(delta(forClient(beforeTimeInvoices), forClient(timed)), 750_000_000n);
    assert.equal(delta(forCurrency(beforeTimeInvoices), forCurrency(timed)), 750_000_000n);
    assert.equal(delta(forEngagement(beforeTimeInvoices), forEngagement(timed)), 450_000_000n);
    assert.equal(timed.engagementCurrencySubtotals.some(row => row.engagementId === otherEngagement), false);
    const timeCsvResponse = await post('finance/receivables-aging/export', { asOfDate: timeAsOfDate }, true, evidenceFixture.origin);
    assert.equal(timeCsvResponse.status, 200, await timeCsvResponse.clone().text());
    const timeCsv = (await timeCsvResponse.text()).split('\r\n');
    assert.ok(timeCsv.some(line => line.startsWith(`"${timeAsOfDate}","${singleEngagementInvoice}","${legalName}","${clientId}","${label}","${engagement}","TIME",`)));
    assert.ok(timeCsv.some(line => line.startsWith(`"${timeAsOfDate}","${multiEngagementInvoice}","${legalName}","${clientId}","","","TIME",`)));
    assert.ok(timeCsv.some(line => line.startsWith(`"${timeAsOfDate}","ENGAGEMENT CURRENCY TOTAL","${legalName}","${clientId}","${label}","${engagement}",`)));
    assert.ok(!timeCsv.some(line => line.includes(`"${otherEngagement}"`)));

    // Workbench totals describe the whole filtered cohort, even when an invoice with settlements is on another page.
    const workbenchPrefix = number.slice(0, 4);
    const literal = `${workbenchPrefix}-SYN_WBENCH`;
    const lookalike = `${workbenchPrefix}-SYNXWBENCH`;
    const otherBillingClient = await db.client.create({ data: { firmId, name: 'Workbench USD client' } });
    const usdAccount = await db.billingAccount.create({ data: { id: randomUUID(), firmId, clientId: otherBillingClient.id, currency: 'USD', createdAt: timePostedAt } });
    const original = await db.billingInvoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { createdAt: true } });
    const newer = new Date(original.createdAt.getTime() + 1_000);
    const workbenchDraft = (invoiceNumber: string, billingAccountId: string, amount: string, currency = 'QAR') =>
      ({ id: randomUUID(), firmId, invoiceNumber, billingAccountId, currency, subtotal: amount, tax: '0', total: amount,
        createdAt: newer, createdByUserId: fixtureUser });
    await db.billingInvoice.createMany({ data: [
      ...Array.from({ length: 25 }, (_, i) => ({
        ...workbenchDraft(`${literal}-${i + 1}`, account.id, '1.000001'), status: 'POSTED',
        approvedByUserId: checker, approvedAt: newer, postedAt: newer,
      })),
      workbenchDraft(`${literal}-DRAFT`, account.id, '2.000002'),
      workbenchDraft(`${lookalike}-DRAFT`, account.id, '9.000000'),
      workbenchDraft(`${literal}-USD`, usdAccount.id, '3.000003', 'USD'),
    ] });
    const workbenchRead = async (value: URLSearchParams) => ok(await get(`finance/invoices?${value}`, evidenceFixture.origin));
    const literalPage = await workbenchRead(new URLSearchParams({ number: literal.toLowerCase(), clientId }));
    assert.deepEqual([literalPage.total, literalPage.items.length, literalPage.totals], [26, 25, [
      { currency: 'QAR', basis: 'POSTED', count: 25, total: '25.000025', credited: '0.000000', allocated: '0.000000', outstanding: '25.000025' },
      { currency: 'QAR', basis: 'UNPOSTED', count: 1, total: '2.000002', credited: null, allocated: null, outstanding: null },
    ]]);
    const filtered = new URLSearchParams({ number: workbenchPrefix.toLowerCase(), currency: 'qar' });
    const workbenchFirst = await workbenchRead(filtered);
    filtered.set('page', '1');
    const workbenchSecond = await workbenchRead(filtered);
    assert.deepEqual([workbenchFirst.total, workbenchFirst.items.length, workbenchSecond.items.length, workbenchSecond.totals],
      [28, 25, 3, workbenchFirst.totals]);
    assert.ok(!workbenchFirst.items.some((row: { id: string }) => row.id === invoiceId));
    assert.ok(workbenchSecond.items.some((row: { id: string }) => row.id === invoiceId));
    assert.deepEqual(workbenchFirst.totals, [
      { currency: 'QAR', basis: 'POSTED', count: 26, total: total.plus('25.000025').toFixed(6), credited: '10.000000',
        allocated: '25.000000', outstanding: total.plus('25.000025').minus(35).toFixed(6) },
      { currency: 'QAR', basis: 'UNPOSTED', count: 2, total: '11.000002', credited: null, allocated: null, outstanding: null },
    ]);
    const usdOnly = await workbenchRead(new URLSearchParams({ number: literal.toLowerCase(), currency: 'USD', status: 'DRAFT' }));
    assert.deepEqual([usdOnly.total, usdOnly.items[0]?.clientId, usdOnly.totals], [1, otherBillingClient.id, [
      { currency: 'USD', basis: 'UNPOSTED', count: 1, total: '3.000003', credited: null, allocated: null, outstanding: null },
    ]]);

    // Offboarding has independent source-defined limits for ageing and receipts.
    // The other client's posted invoices and receipts must not consume either allowance.
    const { offboardingFinance } = await import('../../../packages/server/dist/modules/practice/public.js');
    const assessUsd = () => db.$transaction(tx => offboardingFinance(tx, actor(fixtureUser), otherBillingClient.id, timeAsOfDate),
      { isolationLevel: 'RepeatableRead', timeout: 25_000 });
    const seedPosted = (first: number, last: number) => db.$executeRaw`
      INSERT INTO "BillingInvoice" (id, "firmId", "billingAccountId", "invoiceNumber", currency, status,
        subtotal, tax, total, "createdByUserId", "createdAt", "approvedByUserId", "approvedAt", "postedAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${usdAccount.id}::uuid, 'SYN-POSTED-' || serial, 'USD', 'POSTED',
        1.000001, 0, 1.000001, ${fixtureUser}::uuid, ${timePostedAt}, ${checker}::uuid, ${timePostedAt}, ${timePostedAt}
      FROM generate_series(${first}::integer, ${last}::integer) AS serial`;
    const seedReceipts = (first: number, last: number) => db.$executeRaw`
      INSERT INTO "BillingReceipt" (id, "firmId", "billingAccountId", amount, currency, reference, "recordedByUserId", "receivedAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${usdAccount.id}::uuid, 1.000001, 'USD', 'SYN-RECEIPT-' || serial,
        ${fixtureUser}::uuid, ${timePostedAt} FROM generate_series(${first}::integer, ${last}::integer) AS serial`;
    assert.equal(await seedPosted(1, 10_000), 10_000);
    assert.equal(await seedReceipts(1, 5000), 5000);
    const seedTerms = (first: number, last: number, invoices: number) => db.$executeRaw`
      INSERT INTO "BillingInvoicePaymentTermsRevision" (id, "firmId", "invoiceId", revision, "dueDate", basis,
        "termsDescription", "evidenceReference", status, "submittedByUserId", "submittedAt", "reviewedByUserId", "reviewedAt", "reviewReason")
      SELECT gen_random_uuid(), ${firmId}::uuid, i.id, n, DATE '2027-01-01', 'CONTRACTUAL_DUE_DATE',
        'Synthetic terms', 'Synthetic contract', 'REJECTED', ${fixtureUser}::uuid, ${timePostedAt}, ${checker}::uuid, ${timePostedAt}, 'Declined'
      FROM (SELECT id FROM "BillingInvoice" WHERE "billingAccountId" = ${usdAccount.id}::uuid AND status = 'POSTED'
        ORDER BY id LIMIT ${invoices}) i CROSS JOIN generate_series(${first}::integer, ${last}::integer) n`;
    assert.equal(await seedTerms(1, 5, 10_000), 50_000);
    const supported = await assessUsd();
    assert.ok(supported);
    assert.deepEqual(supported.invoices, { count: 10_000, detail: 'USD 10000.01' });
    assert.equal(supported.receipts.count, 5000);
    assert.equal(supported.receipts.detail, 'USD 5000 receipt(s), 5000.005 unapplied');
    assert.equal(await seedTerms(6, 6, 1), 1);
    const excessTerms = await assessUsd();
    assert.ok(excessTerms);
    assert.equal(excessTerms.invoices.count, null);
    assert.match(excessTerms.invoices.detail ?? '', /too much retained payment-terms history/);
    assert.equal(excessTerms.receipts.count, 5000);
    assert.equal(await seedPosted(10_001, 10_001), 1);
    const excessPosted = await assessUsd();
    assert.ok(excessPosted);
    assert.equal(excessPosted.invoices.count, null);
    assert.match(excessPosted.invoices.detail ?? '', /10,000-invoice interactive limit/);
    assert.equal(excessPosted.postedReceivableFacts, null);
    assert.equal(excessPosted.receipts.detail, supported.receipts.detail);
    assert.equal(excessPosted.receipts.count, 5000);
    // Four small applications per receipt. Rejected reversals do not restore cash.
    const seedApplications = (first: number, last: number, receiptsToUse: number) => db.$executeRaw`
      INSERT INTO "BillingReceiptAllocation" (id, "firmId", "receiptId", "invoiceId", amount, "createdAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, r.id, i.id, 0.0001, ${timePostedAt}
      FROM (SELECT id FROM "BillingReceipt" WHERE "billingAccountId" = ${usdAccount.id}::uuid ORDER BY id LIMIT ${receiptsToUse}) r
      CROSS JOIN (SELECT id FROM "BillingInvoice" WHERE "billingAccountId" = ${usdAccount.id}::uuid AND status = 'POSTED'
        ORDER BY id OFFSET ${first - 1} LIMIT ${last - first + 1}) i`;
    assert.equal(await seedApplications(1, 4, 5000), 20_000);
    const seedReversals = (revision: number, limit: number) => db.$executeRaw`
      INSERT INTO "BillingReceiptAllocationReversal" (id, "firmId", "receiptAllocationId", revision, amount, reference, reason,
        status, "submittedByUserId", "submittedAt", "reviewedByUserId", "reviewedAt", "reviewReason")
      SELECT gen_random_uuid(), a."firmId", a.id, ${revision}, a.amount, 'Synthetic recall', 'Review',
        'REJECTED', ${fixtureUser}::uuid, ${timePostedAt}, ${checker}::uuid, ${timePostedAt}, 'Declined'
      FROM "BillingReceiptAllocation" a JOIN "BillingReceipt" r ON r.id = a."receiptId" AND r."firmId" = a."firmId"
      WHERE r."billingAccountId" = ${usdAccount.id}::uuid ORDER BY a.id LIMIT ${limit}`;
    assert.equal(await seedReversals(1, 20_000), 20_000);
    assert.equal((await assessUsd())?.receipts.detail, 'USD 5000 receipt(s), 4998.005 unapplied');
    assert.equal(await seedReversals(2, 1), 1);
    const excessReversals = await assessUsd();
    assert.equal(excessReversals?.receipts.count, null);
    assert.match(excessReversals?.receipts.detail ?? '', /reversal history exceeds/);
    assert.equal(await seedApplications(5, 5, 1), 1);
    const excessAllocations = await assessUsd();
    assert.equal(excessAllocations?.receipts.count, null);
    assert.match(excessAllocations?.receipts.detail ?? '', /allocation history exceeds/);
    assert.equal(await seedReceipts(5001, 5001), 1);
    const excessReceipts = await assessUsd();
    assert.ok(excessReceipts);
    assert.equal(excessReceipts.receipts.count, null);
    assert.match(excessReceipts.receipts.detail ?? '', /recorded-receipt population exceeds/);
    assert.equal(excessReceipts.receipts.facts, null);
    assert.equal(excessReceipts.unposted.count, 1);

    // Imported history can have several valid receipts and credits within one millisecond. Both page tails must use
    // exact stored time with the ID tie-breaker; at the nominal boundary, three records share the same microsecond.
    const pagedClient = (await db.client.create({ data: { firmId, name: 'History paging fixture' } })).id;
    const pagedAccount = (await db.billingAccount.create({ data: { id: randomUUID(), firmId, clientId: pagedClient, currency: 'QAR', createdAt: timePostedAt } })).id;
    const pagedInvoice = (await db.billingInvoice.create({ data: {
      ...workbenchDraft('PAGING-EXACT-TIME', pagedAccount, '1000'), status: 'POSTED',
      approvedByUserId: checker, approvedAt: timePostedAt, postedAt: timePostedAt,
    } })).id;
    const receiptsSeed = await db.$executeRaw`
      INSERT INTO "BillingReceipt" (id, "firmId", "billingAccountId", amount, currency, reference, "recordedByUserId", "receivedAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${pagedAccount}::uuid, 1, 'QAR', 'PAGING-RECEIPT-' || n, ${fixtureUser}::uuid,
        TIMESTAMPTZ '2026-12-14T09:30:00.123Z' + GREATEST(n, 3) * INTERVAL '1 microsecond'
      FROM generate_series(1, 102) n`;
    const creditsSeed = await db.$executeRaw`
      INSERT INTO "BillingCreditNote" (id, "firmId", "billingAccountId", "invoiceId", "noteNumber", currency, amount, reason,
        "createdByUserId", "createdAt")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${pagedAccount}::uuid, ${pagedInvoice}::uuid, 'PAGING-CREDIT-' || n, 'QAR',
        1, 'Synthetic imported credit', ${fixtureUser}::uuid, TIMESTAMPTZ '2026-12-14T09:30:00.123Z' + GREATEST(n, 3) * INTERVAL '1 microsecond'
      FROM generate_series(1, 102) n`;
    assert.deepEqual([receiptsSeed, creditsSeed], [102, 102]);
    const readHistory = async (query = new URLSearchParams()) => ok(await get(`finance/invoices/${pagedInvoice}?${query}`, evidenceFixture.origin));
    const startPage = await readHistory();
    assert.deepEqual([startPage.receipts.length, startPage.creditNotes.length, startPage.receiptsHaveMore, startPage.creditNotesHaveMore], [100, 100, true, true]);
    const lastReceipt = startPage.receipts.at(-1), lastCredit = startPage.creditNotes.at(-1);
    const nextPage = await readHistory(new URLSearchParams({ receiptBefore: lastReceipt.receivedAt, receiptBeforeId: lastReceipt.id,
      creditBefore: lastCredit.createdAt, creditBeforeId: lastCredit.id }));
    const expectedReceiptIds = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "BillingReceipt"
      WHERE "firmId" = ${firmId}::uuid AND "billingAccountId" = ${pagedAccount}::uuid ORDER BY "receivedAt" DESC, id DESC`;
    const expectedCreditIds = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "BillingCreditNote"
      WHERE "firmId" = ${firmId}::uuid AND "invoiceId" = ${pagedInvoice}::uuid ORDER BY "createdAt" DESC, id DESC`;
    const readIds = (a: { id: string }[], b: { id: string }[]) => [...a, ...b].map(r => r.id);
    assert.deepEqual([nextPage.receipts.length, nextPage.creditNotes.length, lastReceipt.receivedAt, lastCredit.createdAt],
      [2, 2, '2026-12-14T09:30:00.123003Z', '2026-12-14T09:30:00.123003Z']);
    assert.deepEqual(readIds(startPage.receipts, nextPage.receipts), expectedReceiptIds.map(row => row.id));
    assert.deepEqual(readIds(startPage.creditNotes, nextPage.creditNotes), expectedCreditIds.map(row => row.id));
    assert.deepEqual([nextPage.receiptsHaveMore, nextPage.creditNotesHaveMore, nextPage.credited, nextPage.outstanding], [false, false, '102.000000', '898.000000']);
    const offsetPage = await readHistory(new URLSearchParams({ receiptBefore: '2026-12-14T12:30:00.1230030+03:00', receiptBeforeId: lastReceipt.id,
      creditBefore: '2026-12-14T12:30:00.1230030+03:00', creditBeforeId: lastCredit.id }));
    assert.deepEqual([offsetPage.receipts, offsetPage.creditNotes], [nextPage.receipts, nextPage.creditNotes]);
    for (const invalidTime of ['2026-02-30T09:30:00.123Z', '2026-12-14T09:30:00.1230031Z']) {
      const invalidCursor = new URLSearchParams({ receiptBefore: invalidTime, receiptBeforeId: lastReceipt.id });
      await failure(await get(`finance/invoices/${pagedInvoice}?${invalidCursor}`, evidenceFixture.origin), 400, 'billing.invalid');
    }

    // The subtotal covers the complete retained cohort even when only one page is returned; missing rate stays unknown.
    const workloadDate = '2026-12-02';
    const priced = 4000;
    const timeBulk = await db.$executeRaw`
      INSERT INTO "PracticeTimeEntry" (id, "firmId", "clientId", "engagementId", "staffUserId", "gradeAssignmentId", "rateCardId",
        "workDate", minutes, grade, currency, "hourlyRateSnapshot", "chargeOutValueSnapshot")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${clientId}::uuid, ${engagement}::uuid, ${fixtureUser}::uuid,
        ${gradeAssignment}::uuid, ${rateCard}::uuid, ${workloadDate}::date, 15, 'AUDIT_SENIOR', 'QAR', 300, 75
      FROM generate_series(1, ${priced}::integer)`;
    assert.equal(timeBulk, priced);
    await db.practiceTimeEntry.create({ data: {
      firmId, clientId, engagementId: engagement, staffUserId: fixtureUser, gradeAssignmentId: gradeAssignment,
      workDate: new Date(`${workloadDate}T00:00:00Z`), minutes: 10, grade: 'AUDIT_SENIOR', currency: 'QAR',
    } });
    const [workloadTotals] = await db.$queryRaw<{ total: bigint; priced: bigint; minutes: bigint; amount: string }[]>`
      SELECT COUNT(*) AS total, COUNT("hourlyRateSnapshot") AS priced, SUM(minutes) AS minutes,
        SUM("chargeOutValueSnapshot")::text AS amount FROM "PracticeTimeEntry"
      WHERE "firmId" = ${firmId}::uuid AND "engagementId" = ${engagement}::uuid AND "workDate" = ${workloadDate}::date`;
    assert.deepEqual(workloadTotals, { total: 4001n, priced: 4000n, minutes: 60010n, amount: '300000.000000' });
    const cohort = `finance/unbilled-time?from=${workloadDate}&to=${workloadDate}&engagementId=${engagement}&pageSize=10`;
    const started = performance.now();
    const cohortFirst = await ok(await get(cohort, evidenceFixture.origin));
    const cohortLast = await ok(await get(`${cohort}&page=400`, evidenceFixture.origin));
    console.log('Synthetic approved-time paging sample', { rows: Number(workloadTotals.total), twoPagesMs: Math.round(performance.now() - started) });
    assert.deepEqual([cohortFirst.totalEntries, cohortFirst.rows.length, cohortFirst.hasMore,
      cohortLast.totalEntries, cohortLast.rows.length, cohortLast.hasMore], ['4001', 10, true, '4001', 1, false]);
    assert.deepEqual(cohortFirst.subtotals, [
      { currency: 'QAR', bucket: 'REVIEW_REQUIRED', feeBasis: basis, entryCount: '1', minutes: '10', standardValue: null, unavailableValueCount: '1' },
      { currency: 'QAR', bucket: 'UNALLOCATED', feeBasis: basis, entryCount: '4000', minutes: '60000', standardValue: '300000.000000', unavailableValueCount: '0' },
    ]);
    assert.deepEqual(cohortLast.subtotals, cohortFirst.subtotals);

    // Retained six-place rates remain exact in the report's full-cohort subtotal, including across pages.
    const precisionDate = '2026-12-03';
    const precisionRate = '900000000000.000001';
    const precisionStaff = (await db.user.create({ data: { email: 'unbilled-precision-staff@example.test', role: 'PREPARER' } })).id;
    await db.membership.create({ data: { userId: precisionStaff, firmId, clientId, engagementId: engagement, role: 'PREPARER' } });
    const precisionGrade = (await db.practiceStaffGradeAssignment.create({ data: {
      firmId, userId: precisionStaff, grade: 'AUDIT_ASSOCIATE',
      effectiveFrom: new Date(`${precisionDate}T00:00:00Z`), assignedBy: colleague,
    } })).id;
    const precisionCard = (await db.practiceRateCard.create({ data: {
      firmId, grade: 'AUDIT_ASSOCIATE', currency: 'QAR', hourlyRate: precisionRate,
      effectiveFrom: new Date(`${precisionDate}T00:00:00Z`), createdBy: fixtureUser,
    } })).id;
    const seededPrecision = await db.$executeRaw`
      INSERT INTO "PracticeTimeEntry" (id, "firmId", "clientId", "engagementId", "staffUserId", "gradeAssignmentId", "rateCardId",
        "workDate", minutes, grade, currency, "hourlyRateSnapshot", "chargeOutValueSnapshot")
      SELECT gen_random_uuid(), ${firmId}::uuid, ${clientId}::uuid, ${engagement}::uuid, ${precisionStaff}::uuid,
        ${precisionGrade}::uuid, ${precisionCard}::uuid, ${precisionDate}::date, 60, 'AUDIT_ASSOCIATE', 'QAR',
        ${precisionRate}::numeric, ${precisionRate}::numeric FROM generate_series(1, 120)`;
    assert.equal(seededPrecision, 120);
    const [precisionTotals] = await db.$queryRaw<{ amount: string }[]>`
      SELECT SUM("chargeOutValueSnapshot")::text AS amount FROM "PracticeTimeEntry"
      WHERE "firmId" = ${firmId}::uuid AND "engagementId" = ${engagement}::uuid AND "workDate" = ${precisionDate}::date`;
    assert.equal(precisionTotals.amount, '108000000000000.000120');
    const precise = `finance/unbilled-time?from=${precisionDate}&to=${precisionDate}&engagementId=${engagement}&pageSize=10`;
    const preciseFirst = await ok(await get(precise, evidenceFixture.origin));
    const preciseLast = await ok(await get(`${precise}&page=11`, evidenceFixture.origin));
    assert.deepEqual([preciseFirst.totalEntries, preciseFirst.rows.length, preciseFirst.hasMore,
      preciseLast.totalEntries, preciseLast.rows.length, preciseLast.hasMore], ['120', 10, true, '120', 10, false]);
    assert.ok([...preciseFirst.rows, ...preciseLast.rows].every(row => row.standardValue === precisionRate));
    assert.deepEqual(preciseFirst.subtotals, [{
      currency: 'QAR', bucket: 'UNALLOCATED', feeBasis: basis, entryCount: '120', minutes: '7200',
      standardValue: precisionTotals.amount, unavailableValueCount: '0',
    }]);
    assert.deepEqual(preciseLast.subtotals, preciseFirst.subtotals);

    // Calculate each row before accumulating the subtotal, without rounding the multiplication intermediate.
    // The recorded values below are independently checked by the PostgreSQL snapshot guard.
    const roundedRows = [
      { workDate: '2026-12-04', minutes: 30, standardValue: '450000000000.000000' },
      { workDate: '2026-12-05', minutes: 90, standardValue: '1350000000000.000002' },
      { workDate: '2026-12-06', minutes: 1440, standardValue: '21600000000000.000024' },
    ];
    const roundedEntry = (row: typeof roundedRows[number]) => ({
      firmId, clientId, engagementId: engagement, staffUserId: precisionStaff, gradeAssignmentId: precisionGrade,
      rateCardId: precisionCard, workDate: new Date(`${row.workDate}T00:00:00Z`), minutes: row.minutes, grade: 'AUDIT_ASSOCIATE',
      currency: 'QAR', hourlyRateSnapshot: precisionRate, chargeOutValueSnapshot: row.standardValue,
    });
    // The old guard accepted this truncated value after its own final numeric division rounded it again.
    await assert.rejects(db.practiceTimeEntry.create({ data: {
      ...roundedEntry(roundedRows[2]), chargeOutValueSnapshot: '21600000000000.000000',
    } }), /Charge-out snapshot does not match the rate and duration/);
    const retainedValues = await db.practiceTimeEntry.createManyAndReturn({
      data: roundedRows.map(roundedEntry), select: { id: true, chargeOutValueSnapshot: true },
    });
    const persistedValues = new Map(retainedValues.map(row => [row.id, row.chargeOutValueSnapshot?.toFixed(6)]));
    const roundedReport: { rows: { workDate: string; durationMinutes: number; standardValue: string | null;
      bucket: string; timeEntryId: string }[]; subtotals: unknown } = await ok(await get(
      `finance/unbilled-time?from=2026-12-04&to=2026-12-06&engagementId=${engagement}`, evidenceFixture.origin));
    assert.deepEqual(roundedReport.rows.map(row => ({
      workDate: row.workDate, minutes: row.durationMinutes, standardValue: row.standardValue,
    })), roundedRows);
    assert.ok(roundedReport.rows.every(row => row.bucket === 'UNALLOCATED' && row.standardValue === persistedValues.get(row.timeEntryId)));
    assert.deepEqual(roundedReport.subtotals, [{
      currency: 'QAR', bucket: 'UNALLOCATED', feeBasis: basis, entryCount: '3', minutes: '1560',
      standardValue: '23400000000000.000026', unavailableValueCount: '0',
    }]);

    // The invoice list needs one settlement result per selected invoice, not its full receipt history.
    const splitPrefix = 'SYN-WORKBENCH-SPLIT-';
    const many = workbenchDraft(`${splitPrefix}MANY`, account.id, '100.123456');
    const neighbour = workbenchDraft(`${splitPrefix}OTHER`, account.id, '2.000001');
    await db.billingInvoice.createMany({ data: [many, neighbour].map(draft => ({
      ...draft, status: 'POSTED', approvedByUserId: checker, approvedAt: newer, postedAt: newer,
    })) });
    const payments = Array.from({ length: 257 }, (_, index) => ({
      id: randomUUID(), firmId, billingAccountId: account.id, amount: index === 256 ? '0.500001' : '0.060001',
      currency: 'QAR', reference: `Synthetic settlement ${index + 1}`, recordedByUserId: fixtureUser, receivedAt: newer,
    }));
    await db.billingReceipt.createMany({ data: payments });
    const settlementAllocations = payments.map((payment, index) => ({
      id: randomUUID(), firmId, receiptId: payment.id, invoiceId: index === 256 ? neighbour.id : many.id,
      amount: payment.amount, createdAt: newer,
    }));
    await db.billingReceiptAllocation.createMany({ data: settlementAllocations });
    await db.billingReceiptAllocationReversal.createMany({ data: ['0.010000', '0.020000', '0.003000'].map((amount, index) => ({
      id: randomUUID(), firmId, receiptAllocationId: settlementAllocations[0].id, revision: BigInt(index + 1), amount,
      reference: 'Synthetic correction', reason: 'Part of the payment was returned', submittedByUserId: fixtureUser, submittedAt: newer,
      ...(index < 2 ? { status: 'APPROVED', reviewedByUserId: checker, reviewedAt: new Date(newer.getTime() + 1000), reviewReason: 'Independently reconciled' }
        : { status: 'PENDING_REVIEW' }),
    })) });
    await db.billingCreditNote.create({ data: {
      id: randomUUID(), firmId, billingAccountId: account.id, invoiceId: many.id, noteNumber: 'SYN-WORKBENCH-CREDIT',
      currency: 'QAR', amount: '0.123456', reason: 'Synthetic adjustment', createdByUserId: fixtureUser, createdAt: newer,
    } });
    const settlementAmounts = (row: { total: string; credited: string; allocated: string; outstanding: string }) =>
      [row.total, row.credited, row.allocated, row.outstanding];
    const split = await workbenchRead(new URLSearchParams({ number: splitPrefix }));
    assert.equal(split.total, 2);
    assert.deepEqual(settlementAmounts(split.items.find((row: { id: string }) => row.id === many.id)), ['100.123456', '0.123456', '15.330256', '84.669744']);
    assert.deepEqual(settlementAmounts(split.items.find((row: { id: string }) => row.id === neighbour.id)), ['2.000001', '0.000000', '0.500001', '1.500000']);
    assert.deepEqual(settlementAmounts(split.totals[0]), ['102.123457', '0.123456', '15.830257', '86.169744']);
    const justMany = await workbenchRead(new URLSearchParams({ number: many.invoiceNumber }));
    assert.equal(justMany.total, 1);
    assert.deepEqual(settlementAmounts(justMany.items[0]), settlementAmounts(justMany.totals[0]));
    assert.deepEqual(settlementAmounts(justMany.items[0]), settlementAmounts(split.items.find((row: { id: string }) => row.id === many.id)));

    // A revoked finance grant ends finance authority at once.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: { in: ['PRACTICE_MANAGE', 'PRACTICE_POST'] } }, data: { revokedAt: new Date(), revokedBy: colleague } });
    assert.equal(await assessUsd(), null);
    await failure(await get('finance/profile'), 403, 'scope.denied');
    await failure(await post(invoicePath('send')), 403, 'scope.denied');
  } finally {
    await receiptEvidenceApp?.close();
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
