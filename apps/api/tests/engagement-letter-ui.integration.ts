import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync, inflateRawSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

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

/** The names of the parts inside a generated package. */
function partNames(bytes: Buffer) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = bytes.readUInt32LE(end + 16);
  const names: string[] = [];
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    const nameLength = bytes.readUInt16LE(at + 28);
    names.push(bytes.subarray(at + 46, at + 46 + nameLength).toString());
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return names;
}

test('a firm-wide Partner generates one signed and sealed engagement letter from the exact accepted offer under current risk clearance', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_engagement_letters').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-engagement-letter-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Engagement letter firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    for (const userId of [fixtureUser, colleague])
      await db.roleGrant.create({ data: { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    app = await NestFactory.create((() => {
      class EngagementLetterModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(EngagementLetterModule);
      return EngagementLetterModule;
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



    const letterPath = (proposalId: string) => `proposals/${proposalId}/documents/letter`;
    const generate = (proposalId: string, body: unknown, xsrf = true) => post(letterPath(proposalId), body, xsrf);
    const input = (quotationId: string) => ({ quotationId, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null });
    const blockers = async (proposalId: string) => (await ok(await get(`proposals/${proposalId}/documents`))).letterBlockers as string[];

    // An accepted, sent proposal for the prospect the Partner cleared.
    const gulf = await pricedProposal('Gulf Trading WLL', { contactName: 'Noor Haddad', contactEmail: 'noor@gulf.example' });
    await server.reviewProposal(actor(colleague), gulf.proposalId);
    await render(gulf.proposalId, gulf.quotationId);
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'gate.blocked');
    await ok(await post(`proposals/${gulf.proposalId}/sent`), 204);
    const offer = (await db.commercialNotification.findFirstOrThrow({ where: { proposalId: gulf.proposalId } })).offerSha256!;
    await ok(await post(`proposals/${gulf.proposalId}/response`, {
      decision: 'ACCEPTED', channel: 'EMAIL', offerSha256: offer, respondentName: 'Noor Haddad', respondentEmail: 'noor@gulf.example', evidenceReference: 'Signed email',
    }), 204);
    // Before conversion the letter has no client.
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'gate.blocked');
    await db.clientContact.create({ data: { firmId, clientId: gulf.clientId, name: 'Noor Haddad', email: 'noor@gulf.example', contactRole: 'Finance Director', clientPrimary: true, createdBy: fixtureUser } });
    const conversion = `proposals/${gulf.proposalId}/client-conversion`;
    const preview = (await ok(await post(`${conversion}/preview`, { requestId: randomUUID(), fields: { legalName: 'Gulf Trading WLL', commercialName: null, registrationNumber: null, jurisdiction: null, restrictedProfile: null } }))).value;
    await ok(await post(conversion, { requestId: preview.requestId, fields: preview.fields, reviewBasis: preview.reviewBasis, requestHash: preview.requestHash, reviewed: true }));

    // Everything is in place except the Partner's signature, the firm seal and the place of client data.
    const register = 'Register the approved Partner signature and official firm seal.', dataPlace = 'Record where client data is kept in Commercial settings.';
    assert.deepEqual(await blockers(gulf.proposalId), [register, dataPlace]);
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'gate.blocked');
    await server.registerSignature(actor(fixtureUser), png(240, 80));
    assert.deepEqual(await blockers(gulf.proposalId), [register, dataPlace]);
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'gate.blocked');
    const sealPng = png(120, 120, { shade: 0x30 });
    await server.registerFirmSeal(actor(fixtureUser), sealPng);
    assert.deepEqual(await blockers(gulf.proposalId), [dataPlace]);
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'gate.blocked');
    await db.clientDataPlace.create({ data: { firmId, version: 1, outsideQatar: false, place: 'Doha, Qatar', provider: 'Own server room', approvedBy: fixtureUser, approvedAt: new Date() } });
    assert.deepEqual(await blockers(gulf.proposalId), []);

    // The request is validated and bound to the current quotation and profile, and needs the request token.
    for (const invalid of [{ ...input(gulf.quotationId), reviewed: false }, { ...input(gulf.quotationId), quotationId: 'nope' }, { ...input(gulf.quotationId), profileVersion: '0' }, {}, []])
      await failure(await generate(gulf.proposalId, invalid), 400, 'request.invalid');
    await failure(await generate(gulf.proposalId, input(gulf.quotationId), false), 403, 'csrf.invalid');
    await failure(await generate(gulf.proposalId, input(randomUUID())), 400, 'revision.stale');
    await failure(await generate(gulf.proposalId, { ...input(gulf.quotationId), profileVersion: '2' }), 400, 'revision.stale');
    await failure(await generate(randomUUID(), input(gulf.quotationId)), 403, 'scope.denied');
    assert.equal((await generate('not-a-guid', input(gulf.quotationId))).status, 404);

    // The acceptance must still be the immutable response to the exact dispatched offer.
    await db.$executeRawUnsafe('ALTER TABLE "OpportunityProposal" DISABLE TRIGGER USER');
    await db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { respondentName: 'Someone Else' } });
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'generation.stale');
    await db.opportunityProposal.update({ where: { id: gulf.proposalId }, data: { respondentName: 'Noor Haddad' } });
    await db.$executeRawUnsafe('ALTER TABLE "OpportunityProposal" ENABLE TRIGGER USER');
    assert.equal(await db.commercialDocument.count({ where: { kind: 'ENGAGEMENT_LETTER' } }), 0);
    assert.equal(await db.engagementFeeAgreement.count(), 0);

    const created = await ok(await generate(gulf.proposalId, input(gulf.quotationId)));
    const letter = await db.commercialDocument.findFirstOrThrow({ where: { proposalId: gulf.proposalId, kind: 'ENGAGEMENT_LETTER' } });
    assert.deepEqual(created, { id: letter.id });
    const proposal = await db.opportunityProposal.findUniqueOrThrow({ where: { id: gulf.proposalId } });
    const decision = await db.clientAcceptanceDecision.findFirstOrThrow({ where: { clientId: gulf.clientId } });
    const specimen = await db.signatureSpecimen.findFirstOrThrow({ where: { userId: fixtureUser, revokedAt: null } });
    const seal = await db.firmSealSpecimen.findFirstOrThrow({ where: { firmId } });
    const reference = `${gulf.proposalId.replaceAll('-', '').slice(0, 8).toUpperCase()}-R1`;
    assert.deepEqual(
      [letter.quotationVersionId, letter.templateVersion, letter.profileVersion, letter.fileName, letter.createdByUserId,
        letter.acceptanceDecisionId, letter.commercialAcceptedAt?.getTime(), letter.signatureSpecimenId, letter.firmSealSpecimenId, letter.sha256Hex],
      [gulf.quotationId, 'EL-STATUTORY-AUDIT-ISA210-v1', 1n, `EngagementLetter-${reference}.docx`, fixtureUser,
        decision.id, proposal.responseAt!.getTime(), specimen.id, seal.id, sha256(letter.bytes)]);
    const bytes = Buffer.from(letter.bytes);
    assert.ok(partNames(bytes).includes('word/media/image1.png') && partNames(bytes).includes('word/media/image2.png'));
    const text = documentText(bytes);
    for (const expected of ['Pat &amp; Partners', 'ENGAGEMENT LETTER', `Reference: ${reference}`, 'To: Gulf Trading WLL (attention Noor Haddad)',
      'Statutory audit engagement — ISA 210', 'We are pleased to confirm the terms on which Pat &amp; Partners will act for Gulf Trading WLL.',
      'Service: FinancialStatementAudit', 'Period: 2026-01-01 to 2026-12-31', 'Firm contact', 'West Bay, Doha', 'Reviewed engagement terms',
      'We look forward to working with you.', 'Total agreed fee: 9,095.62 QAR.', '50% (4,547.81 QAR) is payable in advance to activate the engagement and is recorded manually on receipt.',
      'For the client: ________________________   Date: __________', 'Engagement Partner', 'Pat Partner, Engagement Partner', 'Official firm seal'])
      assert.ok(text.includes(expected), `${expected} in ${JSON.stringify(text)}`);
    assert.ok(!text.some(t => t.includes('unsigned draft') || t.includes('Where your information is kept')));

    // Generating the letter ensured the fee agreement, which now waits on the client's acceptance of the terms.
    const agreement = await db.engagementFeeAgreement.findFirstOrThrow({ where: { proposalId: gulf.proposalId } });
    assert.equal(agreement.quotationVersionId, gulf.quotationId);
    assert.equal((await ok(await get(`proposals/${gulf.proposalId}/fee-agreement`))).advancePreparation.state, 'AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE');
    const workspace = await ok(await get(`proposals/${gulf.proposalId}/documents`));
    assert.equal(workspace.documents.filter((d: { kind: string }) => d.kind === 'ENGAGEMENT_LETTER').length, 1);
    assert.equal(workspace.terms.status, 'GENERATED');

    // Asking again returns the same letter; a replaced signature does not change an issued letter.
    assert.deepEqual(await ok(await generate(gulf.proposalId, input(gulf.quotationId))), { id: letter.id });
    await server.registerSignature(actor(fixtureUser), png(260, 90));
    assert.deepEqual(await ok(await generate(gulf.proposalId, input(gulf.quotationId))), { id: letter.id });
    assert.equal(await db.commercialDocument.count({ where: { kind: 'ENGAGEMENT_LETTER' } }), 1);
    assert.equal(await db.engagementFeeAgreement.count(), 1);

    // The database refuses a letter that does not carry its acceptance, signature and seal evidence.
    await assert.rejects(db.commercialDocument.create({ data: {
      id: randomUUID(), firmId, proposalId: gulf.proposalId, quotationVersionId: gulf.quotationId, kind: 'ENGAGEMENT_LETTER', templateVersion: 'x', profileVersion: 1n,
      fileName: 'x.docx', contentType: letter.contentType, bytes: new Uint8Array(letter.bytes), sha256Hex: letter.sha256Hex, createdByUserId: fixtureUser, createdAt: new Date(),
    } }));
    // Nor one signed with a revoked specimen or another person's.
    await assert.rejects(db.commercialDocument.create({ data: {
      id: randomUUID(), firmId, proposalId: gulf.proposalId, quotationVersionId: gulf.quotationId, kind: 'ENGAGEMENT_LETTER', templateVersion: 'x', profileVersion: 1n,
      fileName: 'y.docx', contentType: letter.contentType, bytes: new Uint8Array(letter.bytes), sha256Hex: letter.sha256Hex, createdByUserId: fixtureUser, createdAt: new Date(),
      acceptanceDecisionId: decision.id, commercialAcceptedAt: proposal.responseAt, signatureSpecimenId: specimen.id, firmSealSpecimenId: seal.id,
    } }), /current signature specimen/);

    // A later risk clearance makes the issued letter history: generating again is refused rather than reissued.
    await db.clientAcceptanceDecision.create({ data: {
      id: randomUUID(), firmId, clientId: gulf.clientId, opportunityId: gulf.opportunityId, path: 'NEW_CLIENT', generation: decision.generation, serviceRoute: 'FinancialStatementAudit',
      decision: 'Accepted', decidedByUserId: colleague, decidedAt: new Date(Date.now() + 1000), opportunityBasisSha256: decision.opportunityBasisSha256,
    } as never });
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'generation.stale');

    // Only a current firm-wide Partner may generate a letter.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 403, 'scope.denied');
    assert.equal(await db.commercialDocument.count({ where: { kind: 'ENGAGEMENT_LETTER' } }), 1);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
