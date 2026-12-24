import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { Capability } from '@auditsphere/server';
import { prerequisiteEvidence } from './question-evidence-fixture.js';
import { startedApi } from './route-inventory.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const serviceRoute = 'FinancialStatementAudit';

function png(width: number, height: number, shade: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8), sum = Buffer.alloc(4);
    head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii');
    sum.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13), raw = Buffer.alloc(height * (1 + width * 4), shade);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  for (let row = 0; row < height; row++) raw[row * (1 + width * 4)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export type YearlyClient = Awaited<ReturnType<typeof open>>;
export type YearlyEngagement = Awaited<ReturnType<YearlyClient['year']>>;

/** A small firm and one of its audit clients, over several years, through the real application with every guard in place. */
export async function withYearlyClient(run: (firm: YearlyClient) => Promise<void>) {
  const closing: Array<() => Promise<unknown>> = [];
  try { await run(await open(closing)); } finally { for (const step of closing.reverse()) await step(); }
}

async function open(closing: Array<() => Promise<unknown>>) {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_yearly_client').withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex')).start();
  closing.push(() => container.stop());
  const uri = container.getConnectionUri();
  const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
    AUTH_PROVIDER: 'development', DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'yearly-client-token' };
  execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
  Object.assign(process.env, env);
  const server = await import('@auditsphere/server');
  const { db } = server;
  closing.push(() => db.$disconnect());
  const { app } = await startedApi();
  closing.push(() => app.close());
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;

  const ok = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return status === 204 ? null : response.json();
  };
  const failure = async (response: Response, status: number, code: string, message?: string) => {
    assert.equal(response.status, status, await response.clone().text());
    const refusal = await response.json();
    assert.equal(refusal.code, code);
    if (message !== undefined) assert.equal(refusal.message, message);
  };

  const firmId = randomUUID();
  await db.firm.create({ data: { id: firmId, name: 'Pat & Partners' } });
  const emailOf = (name: string) => `${name.split(' ')[0]!.toLowerCase()}@pat.example`;
  /** Somebody with exactly these firm-wide rights, for tests about the rights themselves. */
  async function staff(name: string, role: 'APPROVER' | 'REVIEWER' | 'PREPARER' | 'BILLING' | 'ADMIN', capabilities: Capability[]) {
    const id = randomUUID();
    await db.user.create({ data: { id, email: emailOf(name), displayName: name, role } });
    await db.roleGrant.createMany({ data: capabilities.map(capability => ({ userId: id, capability, firmId, grantedBy: id, reason: 'firm-wide' })) });
    return signedIn(id, name);
  }
  async function signedIn(id: string, name: string) {
    const email = emailOf(name), { sessionToken } = await server.createStaffSession(id);
    const token = server.staffXsrfToken(sessionToken);
    const headers = { cookie: `auditsphere_session=${sessionToken}; XSRF-TOKEN=${token}`, 'x-xsrf-token': token };
    return {
      id, actor: { sessionId: randomUUID(), userId: id, firmId, generation: '1', staff: true as const, displayName: name, email },
      get: (path: string) => fetch(`${origin}/api/ui/${path}`, { headers }),
      post: (path: string, body?: unknown) => fetch(`${origin}/api/ui/${path}`, { method: 'POST',
        ...(body instanceof FormData ? { body, headers } : body === undefined ? { headers } : { body: JSON.stringify(body), headers: { ...headers, 'content-type': 'application/json' } }) }),
    };
  }
  // The installation creates the first administrator. They bring in everybody else through the application.
  const administrator = await staff('Ada Admin', 'ADMIN', ['ENGAGEMENT_READ']);
  type Role = 'Partner' | 'Manager' | 'Senior' | 'Staff' | 'FinanceManager' | 'FinanceReviewer' | 'QualityPartner' | 'Administrator';
  async function giveRole(userId: string, role: Role) {
    const request = { userId, role, scopeKind: 'FIRM_WIDE', clientId: null, engagementId: null, groupId: null, replacesGrantId: null, effectiveFrom: null, expiresAt: null,
      reason: `${role} of the firm`, confirmScopeExpansion: false };
    const { review, digest } = (await ok(await administrator.post('administration/access/preview', request))).value;
    assert.deepEqual(review.blockingReasons, []);
    await ok(await administrator.post('administration/access/assign', { request: { ...request, confirmScopeExpansion: true }, reviewDigest: digest, reviewed: true }));
  }
  const directory = randomUUID();
  async function hire(name: string, role: Role) {
    const { userId } = (await ok(await administrator.post('administration/access/bind-manual', { tenantId: directory, subject: randomUUID(), email: emailOf(name), displayName: name,
      userKind: 'Staff', source: 'APPROVED_ROSTER' }))).value;
    await giveRole(userId, role);
    return signedIn(userId, name);
  }
  const partner = await hire('Pat Partner', 'Partner');
  const colleague = await hire('Casey Colleague', 'Partner');
  const finance = await hire('Fay Finance', 'FinanceManager');
  const checker = await hire('Chris Checker', 'FinanceReviewer');

  // An Engagement Partner needs a certification that an administrator checked.
  const certificate = { id: randomUUID(), firmId, userId: partner.id, name: 'ACCA', issuer: 'ACCA', expiresOn: null, recordedAt: new Date('2026-01-02T00:00:00Z'), recordedByUserId: partner.id };
  await db.staffCertification.create({ data: certificate });
  await db.staffCertificationReview.create({ data: {
    id: randomUUID(), firmId, certificationId: certificate.id, revision: 1n, requestId: randomUUID(), requestDigest: 'a'.repeat(64), subjectUserId: partner.id,
    sourceName: certificate.name, sourceIssuer: certificate.issuer, sourceExpiresOn: null, sourceRecordedAt: certificate.recordedAt, sourceRecordedByUserId: partner.id,
    sourceDigest: server.certificationSourceDigest(certificate), decision: 'VERIFIED', reviewedByUserId: administrator.id, reviewedAt: new Date('2026-01-03T00:00:00Z'),
    evidenceReference: 'Register extract', reason: 'Checked against the register',
  } });

  const rateCardId = randomUUID();
  await db.rateCardVersion.create({ data: { id: rateCardId, firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR', ratePerHour: '1000',
    status: 'APPROVED', createdByUserId: colleague.id, createdAt: new Date(), approvedByUserId: partner.id, approvedAt: new Date() } });
  await db.clientDataPlace.create({ data: { firmId, version: 1, outsideQatar: false, place: 'Doha, Qatar', provider: 'Own server room', approvedBy: partner.id, approvedAt: new Date() } });
  await db.firmCommercialProfile.create({ data: {
    id: randomUUID(), firmId, version: 1n, legalName: 'Pat & Partners', address: 'West Bay, Doha', contactEmail: 'office@pat.example', contactPhone: '+974 4000 0000',
    accentColorHex: '#0F4C81', closingText: 'We look forward to working with you.', firmHistoryAndRegistrations: 'Founded 2001.', industryCredentials: 'Trading sector.',
    auditMethodology: 'Risk-based.', createdByUserId: partner.id, createdAt: new Date(),
  } });
  await server.registerSignature(partner.actor, png(240, 80, 0x7f));
  await server.registerFirmSeal(partner.actor, png(120, 120, 0x30));
  const profile = (await ok(await finance.post('finance/profile', { functionalCurrency: 'QAR', profileKind: 'TEST' }))).value;
  await server.approveFinanceProfile(checker.actor, profile.id, { expectedRevision: 1, expectedDraftBasisSha256: profile.draftBasisSha256 });

  const leadId = randomUUID(), legalName = 'Gulf Trading WLL';
  await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName, contactName: 'Noor Haddad', contactEmail: 'noor@gulf.example',
    status: 'QUALIFIED', createdBy: partner.id } });
  let clientId = '';

  /** Discovery of one year's audit. The first one creates the client with the lead's contact as its primary contact. */
  async function opportunity(periodStart: string, periodEnd: string): Promise<string> {
    const { id } = await ok(await partner.post(`leads/${leadId}/opportunities`, {
      requestId: randomUUID(), serviceRoute, entityScope: `Audit of ${legalName}.`, periodStart, periodEnd, prospectiveLegalName: legalName,
      prospectiveRegistrationNumber: null, prospectiveJurisdiction: null, entityScopeConfirmed: true,
    }));
    if (!clientId) {
      clientId = (await db.opportunity.findUniqueOrThrow({ where: { id } })).acceptanceClientId!;
      await signatory();
    }
    return id;
  }

  async function contact(name: string, email: string, role: string): Promise<string> {
    const creation = `clients/${clientId}/contact-creation`;
    const added = { requestId: randomUUID(), reviewBasis: (await ok(await partner.get(creation))).reviewBasis, fields: { name, email, role, primary: false } };
    const { requestHash } = (await ok(await partner.post(`${creation}/preview`, added))).value;
    return (await ok(await partner.post(creation, { ...added, reviewed: true, expectedRequestHash: requestHash }))).value.contactId;
  }

  /** The person who signs for the client: a contact, the evidence of their authority, and the route letters take. */
  async function signatory() {
    const contactId = await contact('Mona Saleh', 'mona@gulf.example', 'Managing Director');
    const maintenance = `clients/${clientId}/contacts/${contactId}/maintenance`;
    const { reviewBasis, contact: person } = await ok(await partner.get(maintenance));
    const changed = { requestId: randomUUID(), reviewBasis, contact: { ...person, signatoryAuthority: 'Board resolution 2026/04' } };
    const { requestHash } = (await ok(await partner.post(`${maintenance}/preview`, changed))).value;
    await ok(await partner.post(maintenance, { ...changed, reviewed: true, expectedRequestHash: requestHash }));
    await ok(await partner.post(`clients/${clientId}/routings`, { clientContactId: contactId, purpose: 'COMMERCIAL', isPrimaryForPurpose: true }));
  }

  /** The number of the client's current evaluation, as its page shows it. */
  const evaluationNumber = async (): Promise<string> => (await ok(await partner.get(`clients/${clientId}/assessment`))).checklist.generation;

  /** One reviewed action on the client's current evaluation. */
  async function evaluation(fields: Record<string, unknown>) {
    const request = { requestId: randomUUID(), fields: { generation: await evaluationNumber(), serviceRoute, ...fields } };
    const { requestHash, reviewBasis } = (await ok(await partner.post(`clients/${clientId}/assessment/preview`, request))).value;
    return (await ok(await partner.post(`clients/${clientId}/assessment/commands`, { ...request, requestHash, reviewBasis, reviewed: true }))).value;
  }

  type Target = { opportunityId: string } | { engagementId: string };
  /** Evaluates the client for one opportunity or one engagement, with the documents the questionnaire asks for. */
  async function evaluate(target: Target) {
    const returning = await db.clientAcceptanceDecision.count({ where: { clientId, decision: 'Accepted' } }) > 0;
    if (returning) await evaluation({ kind: 'CONTINUANCE', ...('opportunityId' in target ? target : { serviceRoute: null }) });
    const generation = BigInt(await evaluationNumber()), bank = returning ? 'RV' : 'CE';
    // The uploads themselves have their own suite; seeding them saves 24 requests for each year.
    await db.acceptanceQuestionEvidence.createMany({ data: server.acceptanceQuestionBanks[bank].filter(question => question.requiresEvidence)
      .map(question => ({ ...prerequisiteEvidence(firmId, clientId, partner.id, question.code), bank, generation })) });
  }
  const decide = (target: Target, decision: 'Accepted' | 'Declined') => evaluation({ kind: 'DECISION', decision, rationale: 'Reviewed with the documents on file.', ...target });
  async function accept(target: Target) { await evaluate(target); await decide(target, 'Accepted'); }

  /** From an accepted opportunity to a client who accepted the offer and became a client of the firm. */
  async function proposal(opportunityId: string, periodStart: string, periodEnd: string) {
    const { id: proposalId } = await ok(await partner.post(`opportunities/${opportunityId}/proposals`, {
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: `Audit of ${legalName}.`, exclusions: 'Tax filings', deliverables: 'Audit report', dependencies: '',
      fee: '20000', currency: 'QAR', periodStart, periodEnd, timeline: 'Fieldwork in February',
    }));
    const { id: quotationId } = await ok(await partner.post(`proposals/${proposalId}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1', risk: '0', discount: '0', nonStandardTerms: false, note: null,
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '20', rateCardId }],
    }));
    await ok(await partner.post(`quotations/${quotationId}/submit`), 204);
    await server.reviewProposal(colleague.actor, proposalId);
    const documentInput = { quotationId, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null };
    await ok(await partner.post(`proposals/${proposalId}/documents/quotation`, documentInput));
    await ok(await partner.post(`proposals/${proposalId}/sent`), 204);
    const { offerSha256 } = await db.commercialNotification.findFirstOrThrow({ where: { proposalId } });
    await ok(await partner.post(`proposals/${proposalId}/response`, {
      decision: 'ACCEPTED', channel: 'EMAIL', offerSha256, respondentName: 'Noor Haddad', respondentEmail: 'noor@gulf.example', evidenceReference: 'Signed email',
    }), 204);
    const conversion = `proposals/${proposalId}/client-conversion`;
    const fields = { legalName, commercialName: null, registrationNumber: null, jurisdiction: null, restrictedProfile: null };
    const { requestId, reviewBasis, requestHash } = (await ok(await partner.post(`${conversion}/preview`, { requestId: randomUUID(), fields }))).value;
    await ok(await partner.post(conversion, { requestId, fields, reviewBasis, requestHash, reviewed: true }));
    return { proposalId, documentInput };
  }

  /** The engagement letter: signed by the Partner, sent, signed by the client and checked against the received PDF. */
  async function letter(proposalId: string, documentInput: object) {
    const { id: letterId } = await ok(await partner.post(`proposals/${proposalId}/documents/letter`, documentInput));
    const { sha256Hex: letterSha256 } = await db.commercialDocument.findUniqueOrThrow({ where: { id: letterId } });
    const base = `proposals/${proposalId}/documents/${letterId}`;
    await ok(await partner.post(`${base}/authorization`, { letterSha256, reviewed: true }));
    const { id: dispatchRecordId } = await ok(await partner.post(`${base}/dispatch`, { letterSha256, channel: 'EMAIL', evidenceReference: 'Sent from the partner mailbox', reviewed: true }));
    const { dispatchedAt } = await db.correspondenceDispatchRecord.findUniqueOrThrow({ where: { id: dispatchRecordId } });
    const acceptedAt = new Date(Math.max(Date.now(), dispatchedAt.getTime()) + 5).toISOString();
    await new Promise(done => setTimeout(done, 20));
    const { id: acceptanceId } = await ok(await partner.post(`${base}/acceptance`, {
      dispatchRecordId, letterSha256, channel: 'SIGNED_LETTER', evidenceReference: 'Signed letter received by courier', acceptedAt, reviewed: true }));
    const signed = prerequisiteEvidence(firmId, clientId, partner.id, `signed by Mona Saleh, ${letterId}`).content;
    const form = new FormData();
    form.append('file', new Blob([signed], { type: 'application/pdf' }), 'signed-letter.pdf');
    form.append('letterSha256', letterSha256);
    const { id: pdfId } = await ok(await partner.post(`${base}/acceptance/${acceptanceId}/signed-pdf`, form));
    await ok(await partner.post(`${base}/acceptance/${acceptanceId}/signed-pdfs/${pdfId}/verification`, {
      letterSha256, pdfSha256: sha256(signed), reason: 'Signature matches the board resolution on file.', reviewed: true }));
    return letterId as string;
  }

  /** Finance invoices the advance, a second person approves it, and the client pays it in full. */
  async function advance(agreementId: string) {
    const agreement = await db.engagementFeeAgreement.findUniqueOrThrow({ where: { id: agreementId }, include: { milestones: true } });
    const { id: invoiceId } = await ok(await finance.post(`fee-agreements/${agreement.id}/advance-invoice`, { reviewed: true }));
    await ok(await finance.post(`finance/invoices/${invoiceId}/submit`));
    await server.approveInvoice(checker.actor, invoiceId);
    await ok(await finance.post(`finance/invoices/${invoiceId}/post`));
    // The client pays the invoice with its VAT, not the agreed amount.
    const amount = (await db.billingInvoice.findUniqueOrThrow({ where: { id: invoiceId } })).total.toFixed(2);
    const paid = await ok(await finance.post(`fee-agreements/${agreement.id}/advance-payment`, {
      amount, reference: `TT-${agreement.id.slice(0, 8)}`, reviewed: true, receivedAt: new Date(Date.now() - 1000).toISOString() }));
    assert.equal(paid.paid, true);
  }

  /** The engagement of one period, which starts without a team. */
  async function createEngagement(periodStart: string, periodEnd: string): Promise<string> {
    const creation = `clients/${clientId}/engagement-creation`;
    const request = { requestId: randomUUID(), reviewBasis: (await ok(await partner.get(creation))).reviewBasis,
      fields: { serviceRoute, serviceProfile: 'standard', periodStart, periodEnd } };
    const { requestHash } = (await ok(await partner.post(`${creation}/preview`, request))).value;
    return (await ok(await partner.post(creation, { ...request, reviewed: true, expectedRequestHash: requestHash }))).value.engagementId;
  }

  /** The Partner cannot choose themself, so the colleague makes them the Engagement Partner. */
  async function appoint(engagementId: string) {
    const { candidates } = await ok(await colleague.get(`engagements/${engagementId}/partner`));
    assert.deepEqual(candidates, [{ userId: partner.id, name: partner.actor.displayName, problem: null }]);
    await ok(await colleague.post(`engagements/${engagementId}/staffing`, { userId: partner.id, level: 'ENGAGEMENT_PARTNER', reviewedClientSiteAccess: true }));
  }

  async function activate(engagementId: string) {
    const review = `engagements/${engagementId}/activation-review`;
    const { reviewBasis, eligible, blockers } = await ok(await partner.get(review));
    assert.ok(eligible, JSON.stringify(blockers));
    const intent = { requestId: randomUUID(), reviewBasis };
    const { requestHash } = (await ok(await partner.post(`${review}/preview`, intent))).value;
    const command = { ...intent, reviewed: true, expectedRequestHash: requestHash };
    const { value } = await ok(await partner.post(review, command));
    // The answer may get lost, so the same request can come again. It gives the same outcome and does nothing twice.
    assert.deepEqual((await ok(await partner.post(review, command))).value, value);
    return value;
  }

  /**
   * The whole way from discovery to an active engagement. A returning client is evaluated for the opportunity and again
   * for the engagement, so there the engagement exists, and the fee agreement names it, before the letter and the advance.
   * The callback sees the new engagement before it has a team.
   */
  async function year(periodStart: string, periodEnd: string, unstaffed = async (_engagementId: string) => {}) {
    const opportunityId = await opportunity(periodStart, periodEnd);
    const returning = await db.engagement.count({ where: { clientId } }) > 0;
    await accept({ opportunityId });
    const { proposalId, documentInput } = await proposal(opportunityId, periodStart, periodEnd);
    let engagementId = '';
    const start = async () => { engagementId = await createEngagement(periodStart, periodEnd); await unstaffed(engagementId); await appoint(engagementId); };
    if (returning) { await start(); await accept({ engagementId }); }
    const letterId = await letter(proposalId, documentInput);
    const { id: agreementId } = await db.engagementFeeAgreement.findFirstOrThrow({ where: { proposalId } });
    const link = async () => ok(await partner.post(`fee-agreements/${agreementId}/engagement`, { engagementId, reviewed: true }), 204);
    if (returning) await link();
    await advance(agreementId);
    if (!returning) { await start(); await link(); }
    await activate(engagementId);
    return { opportunityId, proposalId, letterId, agreementId, engagementId };
  }

  return {
    server, db, app, origin, firmId, legalName, staff, hire, giveRole, partner, colleague, finance, checker, administrator, ok, failure,
    clientId: () => clientId, contact, opportunity, evaluate, decide, accept, proposal, letter, advance, createEngagement, appoint, activate, year,
  };
}
