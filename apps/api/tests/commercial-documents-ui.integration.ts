import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

/** The text runs of word/document.xml inside a generated package. */
function documentText(bytes: Buffer) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    const nameLength = bytes.readUInt16LE(at + 28), local = bytes.readUInt32LE(at + 42), size = bytes.readUInt32LE(at + 20);
    if (bytes.subarray(at + 46, at + 46 + nameLength).toString() === 'word/document.xml') {
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const xml = inflateRawSync(bytes.subarray(start, start + size)).toString('utf8');
      return [...xml.matchAll(/<w:t xml:space="preserve">([^<]*)<\/w:t>/g)].map(m => m[1]);
    }
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  throw new Error('no main document part');
}

test('brief quotations and comprehensive proposals are generated once per approved quotation, listed and downloaded by staff', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_documents').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-documents-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, CommercialDocumentDownloadController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Document firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    await db.roleGrant.create({ data: { userId: colleague, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    app = await NestFactory.create((() => {
      class DocumentModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, CommercialDocumentDownloadController], providers: [StaffSessionGuard] })(DocumentModule);
      return DocumentModule;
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
    const download = (id: string, headers: Record<string, string> = { cookie }) => fetch(`${origin}/api/commercial/documents/${id}/download`, { headers });
    const post = (path: string, body?: unknown) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-xsrf-token': jar.get('XSRF-TOKEN')! },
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

    // An accepted discovery opportunity, priced by a firm-wide commercial manager.
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const leadId = randomUUID(), prospectId = randomUUID(), opportunityId = randomUUID();
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Gulf Trading WLL', contactName: 'Noor Haddad', contactEmail: 'noor@gulf.example', status: 'QUALIFIED', createdBy: fixtureUser } });
    await db.client.create({ data: { id: prospectId, firmId, name: 'Gulf Trading WLL', legalName: 'Gulf Trading WLL', commercialStatus: 'PROSPECT' } });
    const scope = 'Audit of the standalone financial statements of Gulf Trading WLL.';
    await db.opportunity.create({ data: {
      id: opportunityId, firmId, leadId, acceptanceClientId: prospectId, discoveryIdentitySha256: 'a'.repeat(64), serviceRoute: 'FinancialStatementAudit',
      entityScope: scope, periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), entityScopeConfirmedByUserId: fixtureUser,
      entityScopeConfirmedAt: new Date(), ownerUserId: fixtureUser, stage: 'DISCOVERY',
    } });
    const prospect = await db.client.findUniqueOrThrow({ where: { id: prospectId } });
    await db.clientAcceptanceDecision.create({ data: {
      id: randomUUID(), firmId, clientId: prospectId, opportunityId, path: 'NEW_CLIENT', generation: prospect.inputGeneration, serviceRoute: 'FinancialStatementAudit',
      decision: 'Accepted', decidedByUserId: colleague, decidedAt: new Date(),
      opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } }), prospect),
    } as never });
    const manager = randomUUID();
    await db.rateCardVersion.create({ data: { id: manager, firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR', ratePerHour: '750', status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });
    const revision = (overrides: Record<string, unknown> = {}) => ({
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope, exclusions: 'Tax filings', deliverables: 'Audit report', dependencies: '',
      fee: '15000', currency: 'QAR', periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Fieldwork in February', ...overrides,
    });
    const { id: proposalId } = await ok(await post(`opportunities/${opportunityId}/proposals`, revision()));
    const priced = (overrides: Record<string, unknown> = {}) => ({
      proposalRevision: '1', revision: '0', complexity: '1.1', risk: '5', discount: '0', nonStandardTerms: false, note: null,
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '10.5', rateCardId: manager }], ...overrides,
    });

    // Before a quotation and a profile exist, every document is blocked and nothing is listed.
    let workspace = await ok(await get(`proposals/${proposalId}/documents`));
    const quotationGate = 'Approve the current quotation and ensure its fee matches the proposal.';
    const profileGate = 'Configure the firm commercial profile before generating documents.';
    assert.deepEqual({ ...workspace, letterBlockers: undefined, terms: undefined }, {
      proposalId, quotationId: null, profileVersion: null, firmName: null, history: null, credentials: null, methodology: null,
      commonBlockers: [quotationGate, profileGate], letterBlockers: undefined, tenderBlockers: [quotationGate, profileGate], documents: [], quotationBlockers: [], terms: undefined, dataPlaceNews: false,
    });
    assert.deepEqual(workspace.letterBlockers, [quotationGate, profileGate, 'Record client commercial acceptance and convert the proposal to a prospect client.',
      'Register the approved Partner signature and official firm seal.', 'Record where client data is kept in Commercial settings.']);
    assert.deepEqual([workspace.terms.status, workspace.terms.documentId, workspace.terms.canRecordAuthorization], ['NOT_GENERATED', null, false]);
    await failure(await get(`proposals/${randomUUID()}/documents`), 403, 'scope.denied');
    assert.equal((await get('proposals/not-a-guid/documents')).status, 404);

    // An approved quotation (no rule is triggered) and a profile whose tender chapters are incomplete.
    const { id: quotationId } = await ok(await post(`proposals/${proposalId}/quotation`, priced()));
    const body = (overrides: Record<string, unknown> = {}) => ({ quotationId, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null, ...overrides });
    await failure(await post(`proposals/${proposalId}/documents/quotation`, body()), 400, 'gate.blocked');
    await ok(await post(`quotations/${quotationId}/submit`), 204);
    await failure(await post(`proposals/${proposalId}/documents/quotation`, body()), 400, 'gate.blocked');
    await db.firmCommercialProfile.create({ data: {
      id: randomUUID(), firmId, version: 1n, legalName: 'Pat & Partners', address: 'West Bay, Doha', contactEmail: 'office@pat.example', contactPhone: '+974 4000 0000',
      accentColorHex: '#0F4C81', closingText: 'We look forward to working with you.', firmHistoryAndRegistrations: 'Founded 2001.', industryCredentials: 'Trading sector.',
      auditMethodology: ' ', createdByUserId: fixtureUser, createdAt: new Date(),
    } });
    workspace = await ok(await get(`proposals/${proposalId}/documents`));
    assert.deepEqual([workspace.quotationId, workspace.profileVersion, workspace.firmName, workspace.commonBlockers], [quotationId, '1', 'Pat & Partners', []]);
    assert.deepEqual(workspace.tenderBlockers, ['Configure reviewed firm history, industry credentials and methodology chapters in Commercial settings.']);

    // Input binding, then the version checks.
    for (const invalid of [body({ reviewed: false }), body({ reviewed: 'true' }), body({ quotationId: 'nope' }), body({ quotationId: '00000000-0000-0000-0000-000000000000' }),
      body({ profileVersion: '0' }), body({ profileVersion: 1 }), body({ profileVersion: '9223372036854775808' }), body({ teamCvs: 'x'.repeat(16001) }),
      body({ timeline: 'x'.repeat(8001) }), body({ timeline: 5 }), []])
      await failure(await post(`proposals/${proposalId}/documents/quotation`, invalid), 400, 'request.invalid');
    await failure(await post(`proposals/${proposalId}/documents/quotation`, body({ profileVersion: '2' })), 400, 'revision.stale');
    await failure(await post(`proposals/${proposalId}/documents/quotation`, body({ quotationId: randomUUID() })), 400, 'revision.stale');
    await failure(await post(`proposals/${randomUUID()}/documents/quotation`, body()), 403, 'scope.denied');

    // Generation is idempotent per quotation version; the stored digest is the digest of the stored bytes.
    const { id: documentId } = await ok(await post(`proposals/${proposalId}/documents/quotation`, body({ quotationId: quotationId.toUpperCase() })));
    assert.deepEqual(await ok(await post(`proposals/${proposalId}/documents/quotation`, body())), { id: documentId });
    assert.deepEqual(await server.generateBriefQuotation(actor(colleague), proposalId, body()), { id: documentId });
    const stored = await db.commercialDocument.findUniqueOrThrow({ where: { id: documentId } });
    const reference = `${proposalId.replaceAll('-', '').slice(0, 8).toUpperCase()}-R1`;
    assert.deepEqual([stored.kind, stored.templateVersion, stored.profileVersion, stored.fileName, stored.quotationVersionId, stored.createdByUserId],
      ['QUOTATION', 'COMMERCIAL-QUOTATION-v1', 1n, `Quotation-${reference}.docx`, quotationId, fixtureUser]);
    assert.equal(stored.sha256Hex, createHash('sha256').update(stored.bytes).digest('hex'));
    const text = documentText(Buffer.from(stored.bytes));
    for (const expected of ['Pat &amp; Partners', 'QUOTATION', reference, 'Gulf Trading WLL (attention Noor Haddad)', 'Service: FinancialStatementAudit',
      'Period: 2026-01-01 to 2026-12-31', 'Fieldwork in February', 'Tax filings', '10.5', '750.00', '7,875.00', 'Subtotal (hours × rate)',
      'Complexity factor × 1.1', '+787.50', 'Risk premium 5%', '+433.12', 'Discount 0%', '0.00', 'Total fee (QAR)', '9,095.62',
      'The agreed fee is 9,095.62 QAR.', '50% (4,547.81 QAR) is payable in advance to activate the engagement and is recorded manually on receipt.', 'We look forward to working with you.'])
      assert.ok(text.includes(expected), `${expected} in ${JSON.stringify(text)}`);
    assert.ok(!text.includes('Client responsibilities and dependencies') && !text.includes('Acceptance'));
    await assert.rejects(db.commercialDocument.update({ where: { id: documentId }, data: { fileName: 'other.docx' } }));
    await assert.rejects(db.commercialDocument.delete({ where: { id: documentId } }));

    workspace = await ok(await get(`proposals/${proposalId}/documents`));
    assert.deepEqual(workspace.documents, [{
      id: documentId, quotationId, kind: 'QUOTATION', templateVersion: 'COMMERCIAL-QUOTATION-v1', profileVersion: '1', fileName: `Quotation-${reference}.docx`,
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sha256: stored.sha256Hex, createdAt: stored.createdAt.toISOString(),
    }]);
    let proposal = await ok(await get(`proposals/${proposalId}`));
    assert.deepEqual([proposal.dispatchPreview.artifactStatus, proposal.dispatchPreview.offerSha256, proposal.dispatchPreview.canQueue], ['CURRENT', stored.sha256Hex, false]);

    // Staff with firm-wide commercial authority download the exact bytes; anything else refuses alike.
    const file = await download(documentId);
    assert.equal(file.status, 200);
    assert.deepEqual([file.headers.get('content-type'), file.headers.get('cache-control'), file.headers.get('x-content-type-options')],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'no-store', 'nosniff']);
    assert.equal(file.headers.get('content-disposition'), `attachment; filename=Quotation-${reference}.docx; filename*=UTF-8''Quotation-${reference}.docx`);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.from(stored.bytes));
    await failure(await download(randomUUID()), 403, 'scope.denied');
    assert.equal((await download('not-a-guid')).status, 404);
    assert.equal((await download(documentId, {})).status, 401);
    assert.equal((await fetch(`${origin}/api/v1/api/commercial/documents/${documentId}/download`, { headers: { cookie } })).status, 404);
    const outsider = randomUUID();
    await db.user.create({ data: { id: outsider, email: 'olly@example.test', displayName: 'Olly Outsider', role: 'APPROVER' } });
    await assert.rejects(server.commercialDocumentDownload({ ...actor(outsider) }, documentId), (error: { getResponse(): { code: string } }) => error.getResponse().code === 'scope.denied');

    // A newer quotation leaves the rendered document stale until it is generated again.
    const { id: second } = await ok(await post(`proposals/${proposalId}/quotation`, priced({ revision: '1', complexity: '1' })));
    await ok(await post(`quotations/${second}/submit`), 204);
    proposal = await ok(await get(`proposals/${proposalId}`));
    assert.deepEqual([proposal.dispatchPreview.artifactStatus, proposal.dispatchPreview.offerSha256], ['STALE_QUOTATION', null]);
    const { id: regenerated } = await ok(await post(`proposals/${proposalId}/documents/quotation`, body({ quotationId: second })));
    assert.notEqual(regenerated, documentId);
    assert.deepEqual((await ok(await get(`proposals/${proposalId}/documents`))).documents.map((d: { quotationId: string }) => d.quotationId).sort(), [quotationId, second].sort());

    // A revision without a timeline cannot render a new brief quotation.
    const { id: untimed } = await ok(await post(`opportunities/${opportunityId}/proposals`, revision({ expectedRevision: '1', timeline: ' ' })));
    const { id: third } = await ok(await post(`proposals/${untimed}/quotation`, priced({ proposalRevision: '2' })));
    await ok(await post(`quotations/${third}/submit`), 204);
    workspace = await ok(await get(`proposals/${untimed}/documents`));
    assert.deepEqual([workspace.quotationBlockers, workspace.documents], [['Add an estimated execution timeline in a new proposal revision before generating a new brief quotation.'], []]);
    await failure(await post(`proposals/${untimed}/documents/quotation`, body({ quotationId: third })), 400, 'gate.blocked');

    // The comprehensive proposal needs reviewed team CVs, a timeline and all three profile chapters.
    const tender = (overrides: Record<string, unknown> = {}) => ({ quotationId: third, profileVersion: '1', reviewed: true, teamCvs: ' Pat Partner, FCA ', timeline: ' Fieldwork in March ', ...overrides });
    await failure(await post(`proposals/${untimed}/documents/tender`, tender({ reviewed: false })), 400, 'request.invalid');
    for (const blankInput of [tender({ teamCvs: ' ' }), tender({ timeline: null }), tender({ teamCvs: undefined })])
      await failure(await post(`proposals/${untimed}/documents/tender`, blankInput), 400, 'commercial.invalid');
    await failure(await post(`proposals/${untimed}/documents/tender`, tender()), 400, 'gate.blocked');
    await db.firmCommercialProfile.create({ data: {
      id: randomUUID(), firmId, version: 2n, legalName: 'Pat & Partners', address: 'West Bay, Doha', contactEmail: 'office@pat.example', contactPhone: '+974 4000 0000',
      accentColorHex: '#0F4C81', closingText: 'We look forward to working with you.', firmHistoryAndRegistrations: 'Founded 2001.', industryCredentials: 'Trading sector.',
      auditMethodology: 'Risk-based audit approach.', createdByUserId: fixtureUser, createdAt: new Date(),
    } });
    await failure(await post(`proposals/${untimed}/documents/tender`, tender()), 400, 'revision.stale');
    await failure(await post(`proposals/${untimed}/documents/tender`, tender({ profileVersion: '2', quotationId: randomUUID() })), 400, 'revision.stale');
    workspace = await ok(await get(`proposals/${untimed}/documents`));
    assert.deepEqual([workspace.profileVersion, workspace.tenderBlockers], ['2', []]);
    const { id: tenderId } = await ok(await post(`proposals/${untimed}/documents/tender`, tender({ profileVersion: '2' })));
    assert.deepEqual(await ok(await post(`proposals/${untimed}/documents/tender`, tender({ profileVersion: '2', teamCvs: 'Pat Partner, FCA' }))), { id: tenderId });
    await failure(await post(`proposals/${untimed}/documents/tender`, tender({ profileVersion: '2', teamCvs: 'Casey Colleague, CPA' })), 400, 'revision.stale');
    const tendered = await db.commercialDocument.findUniqueOrThrow({ where: { id: tenderId } });
    const tenderReference = `${untimed.replaceAll('-', '')}-R1`;
    assert.deepEqual([tendered.kind, tendered.templateVersion, tendered.profileVersion, tendered.fileName, tendered.quotationVersionId],
      ['COMPREHENSIVE_PROPOSAL', 'COMMERCIAL-TENDER-v1', 2n, `ComprehensiveProposal-${tenderReference}.docx`, third]);
    const [inputHash] = server.readDocxCustomProperties(tendered.bytes)!;
    assert.deepEqual({ ...inputHash, value: undefined }, { formatId: '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}', propertyId: 2, name: 'AuditSphereTenderInputSha256', value: undefined });
    assert.match(inputHash.value, /^[0-9a-f]{64}$/);
    const chapters = documentText(Buffer.from(tendered.bytes));
    for (const expected of ['COMPREHENSIVE PROPOSAL', tenderReference, 'Gulf Trading WLL', '1. Firm profile, history and commercial registrations', 'Founded 2001.',
      '2. Assigned Engagement Partner and audit team CVs', 'Pat Partner, FCA', '3. Industry credentials and portfolio evidence', 'Trading sector.',
      '4. Audit methodology', 'Risk-based audit approach.', `Service: FinancialStatementAudit. Scope: ${scope}.`, '5. Fee schedule and deliverables timeline',
      'Period: 2026-01-01 to 2026-12-31. Agreed fee: 9,095.62 QAR.', 'Advance 50%: 4,547.81 QAR; final balance: 4,547.81 QAR.', 'Audit report', 'Fieldwork in March'])
      assert.ok(chapters.includes(expected), `${expected} in ${JSON.stringify(chapters)}`);
    workspace = await ok(await get(`proposals/${untimed}/documents`));
    assert.deepEqual(workspace.documents.map((d: { id: string; kind: string }) => [d.id, d.kind]), [[tenderId, 'COMPREHENSIVE_PROPOSAL']]);

    // A stored proposal whose package no longer carries the reviewed-input hash is unverifiable, so it is never returned.
    await db.$executeRawUnsafe('ALTER TABLE "CommercialDocument" DISABLE TRIGGER USER');
    const bare = Buffer.from(server.renderDocx([{ kind: 'paragraph', runs: [{ text: 'Replaced' }] }]));
    await db.commercialDocument.update({ where: { id: tenderId }, data: { bytes: bare, sha256Hex: createHash('sha256').update(bare).digest('hex') } });
    await db.$executeRawUnsafe('ALTER TABLE "CommercialDocument" ENABLE TRIGGER USER');
    await failure(await post(`proposals/${untimed}/documents/tender`, tender({ profileVersion: '2' })), 400, 'revision.stale');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
