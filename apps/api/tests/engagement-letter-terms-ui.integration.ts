import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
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

test('[AC-03] a Partner authorizes, dispatches and records the client\'s signed acceptance of one exact engagement letter', { timeout: process.platform === 'win32' ? 360_000 : 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_engagement_terms').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-engagement-terms-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, PortfolioUiController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Engagement letter firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    for (const userId of [fixtureUser, colleague])
      await db.roleGrant.create({ data: { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class EngagementLetterModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, PortfolioUiController], providers: [StaffSessionGuard] })(EngagementLetterModule);
      return EngagementLetterModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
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
    await db.clientDataPlace.create({ data: { firmId, version: 1, outsideQatar: false, place: 'Doha, Qatar', provider: 'Own server room', approvedBy: fixtureUser, approvedAt: new Date() } });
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

    // The readiness projection must use the exact 2026 offer before the agreement has been created.
    const period = { serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31') };
    // A newer clearance for another opportunity must not unlock this offer.
    // Both opportunities have the same firm, client, service and period.
    const prospect = await db.client.findUniqueOrThrow({ where: { id: gulf.clientId } });
    const otherLead = await db.lead.create({ data: {
      id: randomUUID(), firmId, source: 'EMAIL', legalName: prospect.name, status: 'QUALIFIED', createdBy: fixtureUser,
    } });
    const otherOffer = await db.opportunity.create({ data: {
      id: randomUUID(), firmId, leadId: otherLead.id, acceptanceClientId: gulf.clientId, discoveryIdentitySha256: 'b'.repeat(64),
      serviceRoute: period.serviceRoute, periodStart: period.periodStart, periodEnd: period.periodEnd, entityScope: 'Separate assignment',
      entityScopeConfirmedByUserId: fixtureUser, entityScopeConfirmedAt: new Date(), ownerUserId: fixtureUser, stage: 'DISCOVERY',
    } });
    const clearOffer = async (opportunityId: string) => db.clientAcceptanceDecision.create({ data: {
      id: randomUUID(), firmId, clientId: gulf.clientId, opportunityId, path: 'NEW_CLIENT', generation: prospect.inputGeneration,
      serviceRoute: period.serviceRoute, decision: 'Accepted', decidedByUserId: colleague, decidedAt: new Date(),
      opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } }), prospect),
    } });
    const clearanceBlocker = 'Complete the current acceptance checklist and record unconditional Partner risk clearance for this service.';
    await clearOffer(otherOffer.id);
    assert.ok((await blockers(gulf.proposalId)).includes(clearanceBlocker), 'before the engagement exists');
    await clearOffer(gulf.opportunityId);
    assert.ok(!(await blockers(gulf.proposalId)).includes(clearanceBlocker));

    const current = await db.engagement.create({ data: { firmId, clientId: gulf.clientId, name: 'Current audit', ...period } });
    const readinessPath = `engagements/${current.id}/onboarding-readiness`;
    const readiness = async () => ok(await get(readinessPath));
    const otherFirm = await db.firm.create({ data: { id: randomUUID(), name: 'Separate firm' } });
    const otherClient = await db.client.create({ data: { firmId: otherFirm.id, name: 'Separate client' } });
    const foreign = await db.engagement.create({ data: { firmId: otherFirm.id, clientId: otherClient.id, name: 'Separate audit', ...period } });
    await failure(await get(`engagements/${foreign.id}/onboarding-readiness`), 403, 'scope.denied');
    const noSeal = await readiness();
    assert.deepEqual([noSeal.clientApproval.status, noSeal.partnerRisk.status, noSeal.partnerRisk.decidedByName,
      noSeal.engagementLetter.status, noSeal.canGenerateLetter, noSeal.advancePayment.status],
      ['CURRENT', 'CURRENT', 'Casey Colleague', 'NOT_ELIGIBLE', false, 'NO_AGREEMENT']);

    // Everything is in place except the Partner's signature and the firm seal.
    const register = 'Register the approved Partner signature and official firm seal.';
    assert.deepEqual(await blockers(gulf.proposalId), [register]);
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'gate.blocked');
    await server.registerSignature(actor(fixtureUser), png(240, 80));
    assert.deepEqual(await blockers(gulf.proposalId), [register]);
    await failure(await generate(gulf.proposalId, input(gulf.quotationId)), 400, 'gate.blocked');
    await server.registerFirmSeal(actor(fixtureUser), png(120, 120, { shade: 0x30 }));
    assert.deepEqual(await blockers(gulf.proposalId), []);
    const checkLetterAction = async (action: 'letter-blocked' | 'letter-cleared') => {
      if (process.env.RUN_LETTER_SCOPE_BROWSER !== '1') return;
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
          env: { ...process.env, RUN_PLAN_RENEWAL_BROWSER: '1', PLAN_ACTION: action, PLAN_RENEWAL_ORIGIN: origin,
            PLAN_RENEWAL_ID: current.id, PLAN_PROPOSAL: gulf.proposalId }, stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Letter clearance browser verification failed')));
      });
    };
    await clearOffer(otherOffer.id);
    const unrelated = await readiness();
    const wrongBlockers = await blockers(gulf.proposalId);
    const deniedLetter = await generate(gulf.proposalId, input(gulf.quotationId));
    assert.deepEqual([unrelated.partnerRisk.status, unrelated.canGenerateLetter, wrongBlockers.length, deniedLetter.status],
      ['STALE', false, 1, 400]);
    await failure(deniedLetter, 400, 'gate.blocked');
    assert.equal(await db.commercialDocument.count({ where: { proposalId: gulf.proposalId, kind: 'ENGAGEMENT_LETTER' } }), 0);
    await checkLetterAction('letter-blocked');
    const matching = await clearOffer(gulf.opportunityId);
    const issuable = await readiness();
    assert.deepEqual([issuable.engagementLetter.status, issuable.canGenerateLetter, issuable.activation.status],
      ['ELIGIBLE', true, 'BLOCKED']);
    assert.equal(issuable.nextActions[0].key, 'OPEN_LETTER');
    await checkLetterAction('letter-cleared');
    const { id: letterId } = await ok(await generate(gulf.proposalId, input(gulf.quotationId)));
    const letter = await db.commercialDocument.findFirstOrThrow({ where: { id: letterId } });
    assert.equal(letter.acceptanceDecisionId, matching.id);
    const letterSha256 = letter.sha256Hex;
    const { engagementLetterTermsState, planningProposal } = await import('../../../packages/server/src/modules/commercial/public.js');
    const planningTerms = () => engagementLetterTermsState(db, current);
    assert.equal(await engagementLetterTermsState(db, { ...current, clientId: randomUUID() }), 'absent');
    const base = `proposals/${gulf.proposalId}/documents/${letterId}`;
    const terms = async () => (await ok(await get(`proposals/${gulf.proposalId}/documents`))).terms;

    // A generated letter waits for the Partner's authorization of its exact bytes.
    let view = await terms();
    const generated = await readiness();
    assert.deepEqual([generated.engagementLetter.status, generated.engagementLetter.documentId, generated.canGenerateLetter],
      ['TERMS_UNACCEPTED', letterId, false]);
    assert.deepEqual([view.status, view.documentId, view.documentSha256, view.canRecordAuthorization, view.canRecordDispatch, view.blocker],
      ['GENERATED', letterId, letterSha256, true, false, 'A Partner must authorize this exact generated letter before dispatch.']);
    for (const invalid of [{ letterSha256, reviewed: false }, { letterSha256: 'abc', reviewed: true }, { reviewed: true }, []])
      await failure(await post(`${base}/authorization`, invalid), 400, 'request.invalid');
    await failure(await post(`${base}/authorization`, { letterSha256, reviewed: true }, false), 403, 'csrf.invalid');
    await failure(await post(`${base}/authorization`, { letterSha256: 'f'.repeat(64), reviewed: true }), 400, 'generation.stale');
    await failure(await post(`proposals/${randomUUID()}/documents/${letterId}/authorization`, { letterSha256, reviewed: true }), 403, 'scope.denied');
    await failure(await post(`proposals/${gulf.proposalId}/documents/${randomUUID()}/authorization`, { letterSha256, reviewed: true }), 400, 'generation.stale');
    assert.equal((await post(`proposals/${gulf.proposalId}/documents/nope/authorization`, { letterSha256, reviewed: true })).status, 404);
    const { id: authorizationId } = await ok(await post(`${base}/authorization`, { letterSha256, reviewed: true }));
    assert.deepEqual(await ok(await post(`${base}/authorization`, { letterSha256: letterSha256.toUpperCase(), reviewed: true })), { id: authorizationId });

    // Dispatch goes only to the client's designated commercial signatory. Once the client has a team, only its people send.
    const dispatch = (body: Record<string, unknown>) => post(`${base}/dispatch`, { letterSha256, channel: 'EMAIL', evidenceReference: 'Sent from the partner mailbox', reviewed: true, ...body });
    const engagement = (await db.engagement.create({ data: { firmId, clientId: gulf.clientId, name: 'Next year audit', serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard', periodStart: new Date('2027-01-01T00:00:00Z'), periodEnd: new Date('2027-12-31T00:00:00Z') } })).id;
    const join = (userId: string) => db.membership.create({ data: { userId, firmId, clientId: gulf.clientId, engagementId: engagement, role: 'APPROVER' } });
    await join(colleague);
    await failure(await dispatch({}), 403, 'scope.denied');
    await join(fixtureUser);
    view = await terms();
    assert.deepEqual([view.status, view.authorizationEvidenceId, view.canRecordDispatch], ['PARTNER_AUTHORIZED', authorizationId, false]);
    await failure(await dispatch({}), 400, 'gate.blocked');
    const unsigned = (await db.clientContact.create({ data: { firmId, clientId: gulf.clientId, name: 'Omar Haddad', email: 'omar@gulf.example', contactRole: 'Owner', createdBy: fixtureUser } })).id;
    const unsignedRoute = (await db.clientContactRouting.create({ data: { firmId, clientId: gulf.clientId, clientContactId: unsigned, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: fixtureUser } })).id;
    await failure(await dispatch({}), 400, 'gate.blocked');
    assert.equal((await terms()).canRecordDispatch, false);
    await db.clientContactRouting.update({ where: { id: unsignedRoute }, data: { revokedAt: new Date(), revokedBy: fixtureUser, revocationReason: 'No signing authority' } });
    const mona = (await db.clientContact.create({ data: { firmId, clientId: gulf.clientId, name: 'Mona Saleh', email: 'mona@gulf.example', contactRole: 'Finance Director', signatoryAuthority: 'Board resolution 2026/04', createdBy: fixtureUser } })).id;
    const routing = (await db.clientContactRouting.create({ data: { firmId, clientId: gulf.clientId, clientContactId: mona, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: fixtureUser } })).id;
    view = await terms();
    assert.deepEqual([view.status, view.recipientName, view.recipientEmail, view.recipientAuthorityBasis, view.canRecordDispatch],
      ['PARTNER_AUTHORIZED', 'Mona Saleh', 'mona@gulf.example', 'Board resolution 2026/04', true]);
    for (const invalid of [{ channel: 'FAX' }, { channel: '' }, { evidenceReference: ' ' }, { evidenceReference: 'x'.repeat(1001) }, { reviewed: false }, { letterSha256: 'a'.repeat(63) }])
      await failure(await dispatch(invalid), 400, 'request.invalid');
    const { id: dispatchId } = await ok(await dispatch({ channel: ' email ' }));
    assert.deepEqual(await ok(await dispatch({})), { id: dispatchId });
    await failure(await dispatch({ evidenceReference: 'Another mailbox' }), 400, 'idempotency.conflict');
    const record = await db.correspondenceDispatchRecord.findUniqueOrThrow({ where: { id: dispatchId } });
    assert.deepEqual(
      [record.clientId, record.engagementId, record.purpose, record.recipientContactId, record.recipientRoutingId, record.recipientAuthorityBasis, record.recipientName,
        record.recipientEmail, record.documentType, record.documentReference, record.documentRevision, record.documentSha256, record.wasOverridden, record.dispatchChannel],
      [gulf.clientId, null, 'COMMERCIAL', mona, routing, 'Board resolution 2026/04', 'Mona Saleh', 'mona@gulf.example', 'ENGAGEMENT_LETTER', letterId, 1n, letterSha256, false, 'EMAIL']);
    view = await terms();
    assert.deepEqual([view.status, view.dispatchRecordId, view.dispatchChannel, view.canRecordAcceptance], ['DISPATCHED', dispatchId, 'EMAIL', true]);

    // The response is the dispatched signatory's, recorded no earlier than the dispatch and never in the future.
    const acceptedAt = new Date(Math.max(Date.now(), record.dispatchedAt.getTime()) + 5).toISOString();
    await new Promise(done => setTimeout(done, 20));
    const accept = (body: Record<string, unknown>) => post(`${base}/acceptance`, {
      dispatchRecordId: dispatchId, letterSha256, channel: 'SIGNED_LETTER', evidenceReference: 'Signed letter received by courier', acceptedAt, reviewed: true, ...body,
    });
    for (const invalid of [{ channel: 'FAX' }, { acceptedAt: 'yesterday' }, { acceptedAt: new Date(Date.now() + 3_600_000).toISOString() }, { dispatchRecordId: 'nope' }, { reviewed: false }])
      await failure(await accept(invalid), 400, 'request.invalid');
    await failure(await accept({ acceptedAt: new Date(record.dispatchedAt.getTime() - 60_000).toISOString() }), 400, 'generation.stale');
    await failure(await accept({ dispatchRecordId: randomUUID() }), 400, 'generation.stale');
    const { id: acceptanceId } = await ok(await accept({}));
    assert.deepEqual(await ok(await accept({})), { id: acceptanceId });
    await failure(await accept({ evidenceReference: 'Something else' }), 400, 'idempotency.conflict');
    const acceptance = await db.engagementLetterAcceptance.findUniqueOrThrow({ where: { id: acceptanceId } });
    assert.deepEqual([acceptance.respondentContactId, acceptance.respondentName, acceptance.respondentEmail, acceptance.respondentAuthorityBasis, acceptance.channel],
      [mona, 'Mona Saleh', 'mona@gulf.example', 'Board resolution 2026/04', 'SIGNED_LETTER']);

    // A signed-letter response stands only once a Partner verifies the retained signed PDF.
    const agreement = await db.engagementFeeAgreement.findFirstOrThrow({ where: { proposalId: gulf.proposalId } });
    assert.equal(await server.hasAcceptedTermsForFeeAgreement(db, agreement), false);
    assert.equal((await readiness()).engagementLetter.status, 'TERMS_UNACCEPTED');
    const advance = async () => (await ok(await get(`proposals/${gulf.proposalId}/fee-agreement`))).advancePreparation.state;
    assert.equal(await advance(), 'AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE');
    view = await terms();
    assert.deepEqual([view.status, view.acceptanceEvidenceId, view.signedPdfEvidence, view.canUploadSignedPdf, view.canVerifySignedPdf],
      ['SIGNED_PDF_PENDING', acceptanceId, [], true, false]);
    const pdfPath = `${base}/acceptance/${acceptanceId}/signed-pdf`;
    const upload = (bytes: Buffer | null, { sha = letterSha256, name = 'signed-letter.pdf', xsrf = true, extra = false } = {}) => {
      const form = new FormData();
      if (bytes) form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), name);
      form.append('letterSha256', sha);
      if (extra) form.append('note', 'x');
      return fetch(`${origin}/api/ui/${pdfPath}`, { method: 'POST', body: form, headers: { cookie, ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) } });
    };
    const signed = syntheticPdf('signed by Mona Saleh'), rescanned = syntheticPdf('rescanned copy');
    await failure(await upload(signed, { xsrf: false }), 403, 'csrf.invalid');
    await failure(await upload(Buffer.from('%PDF-1.7 not really a pdf')), 400, 'request.invalid');
    await failure(await upload(signed, { name: 'signed.docx' }), 400, 'request.invalid');
    await failure(await upload(signed, { extra: true }), 400, 'request.invalid');
    await failure(await upload(null), 400, 'request.invalid');
    await failure(await upload(Buffer.alloc(10 * 1024 * 1024 + 1, 0x25)), 400, 'request.invalid');
    await failure(await upload(signed, { sha: 'e'.repeat(64) }), 409, 'generation.stale');
    const json = await fetch(`${origin}/api/ui/${pdfPath}`, { method: 'POST', body: '{}', headers: { cookie, 'content-type': 'application/json', 'x-xsrf-token': jar.get('XSRF-TOKEN')! } });
    await failure(json, 400, 'request.invalid');
    const { id: firstPdf } = await ok(await upload(signed));
    assert.deepEqual(await ok(await upload(signed)), { id: firstPdf });
    const { id: secondPdf } = await ok(await upload(rescanned, { name: 'C:\\scans\\rescan.pdf' }));
    assert.equal((await db.engagementLetterSignedPdf.findUniqueOrThrow({ where: { id: secondPdf } })).fileName, 'rescan.pdf');
    view = await terms();
    assert.deepEqual([view.status, view.signedPdfEvidence.length, view.canVerifySignedPdf], ['SIGNED_PDF_PENDING', 2, true]);

    const verify = (pdfId: string, body: Record<string, unknown>) => post(`${base}/acceptance/${acceptanceId}/signed-pdfs/${pdfId}/verification`, {
      letterSha256, pdfSha256: sha256(signed), reason: 'Signature matches the board resolution on file.', reviewed: true, ...body,
    });
    await failure(await verify(firstPdf, { reason: 'too short' }), 400, 'request.invalid');
    await failure(await verify(firstPdf, { reviewed: false }), 400, 'request.invalid');
    await failure(await verify(firstPdf, { pdfSha256: sha256(rescanned) }), 409, 'generation.stale');
    assert.equal((await terms()).editableTerms, undefined);
    assert.equal(await planningTerms(), 'not-accepted', 'an unverified signed PDF cannot supply planning evidence');
    const { id: verificationId } = await ok(await verify(firstPdf, {}));
    assert.deepEqual(await ok(await verify(firstPdf, {})), { id: verificationId });
    await failure(await verify(secondPdf, { pdfSha256: sha256(rescanned) }), 409, 'idempotency.conflict');
    await failure(await upload(syntheticPdf('late third copy')), 400, 'protected-state.denied');

    view = await terms();
    assert.deepEqual([view.status, view.channel, view.signedPdfEvidence.map((e: { id: string; verifiedByUserId: string }) => [e.id, e.verifiedByUserId])],
      ['ACCEPTED', 'SIGNED_LETTER', [[firstPdf, fixtureUser]]]);
    assert.equal(await server.hasAcceptedTermsForFeeAgreement(db, agreement), true);
    assert.deepEqual(view.editableTerms, { scope: 'Audit of Gulf Trading WLL.', deliverables: 'Audit report', timeline: 'Fieldwork in February',
      exclusions: 'Tax filings', dependencies: '' });
    const signedPdf = { signedPdfId: firstPdf, verificationId, sha256: sha256(signed),
      verifiedAt: (await db.engagementLetterSignedPdfVerification.findUniqueOrThrow({ where: { id: verificationId } })).verifiedAt.toISOString() };
    assert.deepEqual(await planningTerms(), { proposalId: gulf.proposalId, offer: { revision: '1', sha256: offer }, documentId: letterId, decisionId: letter.acceptanceDecisionId,
      letterSha256, acceptanceId, dispatchId, signedPdf });
    // A fee agreement can only be linked once. Roll each case back to preserve the unlinked fixture.
    for (const target of [engagement, current.id]) {
      const rollback = new Error('discard planning agreement');
      await assert.rejects(db.$transaction(async tx => {
        await tx.engagementFeeAgreement.update({ where: { id: agreement.id }, data: { engagementId: target } });
        const scoped = await engagementLetterTermsState(tx, current);
        if (target !== current.id) assert.equal(scoped, 'not-accepted', 'another engagement owns the agreement');
        else assert.deepEqual(scoped, { proposalId: gulf.proposalId, offer: { revision: '1', sha256: offer }, documentId: letterId, decisionId: letter.acceptanceDecisionId,
          letterSha256, acceptanceId, dispatchId, signedPdf, feeAgreementId: agreement.id, quotationVersionId: agreement.quotationVersionId });
        throw rollback;
      }), error => error === rollback);
    }
    // The server remembers that this PDF opens, but still confirms the stored bytes on every check.
    const undo = new Error('restore the signed PDF');
    await assert.rejects(db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      await tx.engagementLetterSignedPdf.update({ where: { id: firstPdf }, data: { content: new Uint8Array(rescanned) } });
      assert.equal(await server.hasAcceptedTermsForFeeAgreement(tx, agreement), false);
      throw undo;
    }), error => error === undo);
    assert.equal(await server.hasAcceptedTermsForFeeAgreement(db, agreement), true);
    const verified = await readiness();
    assert.deepEqual([verified.engagementLetter.status, verified.advancePayment.status, verified.activation.status],
      ['ISSUED', 'NOT_LINKED', 'BLOCKED']);
    assert.equal(await advance(), 'PENDING_AUTOMATION_DISABLED');

    // The retained PDF downloads as exactly the uploaded bytes; anything else reads as out of scope.
    const download = await get(`${base}/acceptance/${acceptanceId}/signed-pdfs/${firstPdf}`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/pdf');
    assert.equal(download.headers.get('cache-control'), 'no-store');
    assert.match(download.headers.get('content-disposition') ?? '', /^attachment; filename=signed-letter\.pdf/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), signed);
    await failure(await get(`${base}/acceptance/${acceptanceId}/signed-pdfs/${randomUUID()}`), 403, 'scope.denied');

    // The evidence is append-only.
    await assert.rejects(db.engagementLetterAcceptance.update({ where: { id: acceptanceId }, data: { evidenceReference: 'Edited' } }));
    await assert.rejects(db.engagementLetterSignedPdfVerification.deleteMany({ where: { id: verificationId } }));
    await assert.rejects(db.correspondenceDispatchRecord.update({ where: { id: dispatchId }, data: { recipientEmail: 'other@gulf.example' } }));

    // [AC-03] A materially amended letter is a new linked immutable version: accepted v1 remains historical
    // evidence for v1 only, while current terms need their own authorization, dispatch and client agreement.
    const amendmentReason = 'Client agreed an expanded inventory scope after the original letter was signed.';
    const amendment = await post(`${base}/amendment`, {
      letterSha256, reason: amendmentReason,
      changes: { scope: 'Statutory audit of Gulf Trading WLL with agreed-upon inventory procedures.', deliverables: 'Audit report and inventory procedures report',
        exclusions: '', dependencies: 'Inventory <ledger> & "count"\nDeliverables' },
    });
    assert.equal(amendment.status, 200, await amendment.clone().text());
    const { id: amendedId } = await amendment.json();
    assert.notEqual(amendedId, letterId);
    const amendedDocument = await db.commercialDocument.findUniqueOrThrow({ where: { id: amendedId } });
    const originalDocument = await db.commercialDocument.findUniqueOrThrow({ where: { id: letterId } });
    assert.deepEqual(
      [amendedDocument.kind, amendedDocument.proposalId, amendedDocument.quotationVersionId, amendedDocument.supersedesDocumentId, amendedDocument.amendmentReason],
      ['ENGAGEMENT_LETTER', gulf.proposalId, gulf.quotationId, letterId, amendmentReason],
    );
    assert.notEqual(amendedDocument.sha256Hex, letterSha256);
    assert.equal(originalDocument.sha256Hex, letterSha256, 'the superseded letter bytes are unchanged');
    assert.equal(originalDocument.supersedesDocumentId, null);
    // v1 evidence stays exactly as recorded: one acceptance, one authorization, one dispatch for that exact letter only.
    assert.equal(await db.engagementLetterAcceptance.count({ where: { commercialDocumentId: letterId } }), 1);
    assert.equal(await db.engagementLetterAuthorization.count({ where: { commercialDocumentId: letterId } }), 1);
    assert.equal(await db.correspondenceDispatchRecord.count({ where: { documentReference: letterId } }), 1);
    assert.equal(await db.engagementLetterAcceptance.count({ where: { commercialDocumentId: amendedId } }), 0);

    // Readiness and the fee agreement must not present v1's acceptance as the current amended terms.
    view = await terms();
    assert.deepEqual([view.status, view.documentId, view.documentSha256], ['GENERATED', amendedId, amendedDocument.sha256Hex]);
    assert.equal((await readiness()).engagementLetter.status, 'TERMS_UNACCEPTED');
    assert.equal(await server.hasAcceptedTermsForFeeAgreement(db, agreement), false);
    assert.equal(await advance(), 'AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE');

    // Protected commencement (START_FIELDWORK) is blocked while the amended terms are unaccepted.
    await db.engagement.update({ where: { id: current.id }, data: { state: 'PORTAL_ACTIVE_PLANNING' } });
    const startFieldworkGate = async () => (await server.lifecycleGates(current.id)).commands.find((c: { command: string }) => c.command === 'START_FIELDWORK');
    assert.equal(await planningTerms(), 'not-accepted', 'an amended letter cannot borrow the original acceptance');
    const blockedGate = await startFieldworkGate();
    assert.ok(blockedGate?.unmet.some((u: { code: string }) => u.code === 'CLIENT_ACCEPTANCE_STALE'), 'unaccepted amended terms block protected commencement');

    // Renewed agreement for the amended letter: fresh authorization, dispatch and client acceptance under the new digest.
    const amendedBase = `proposals/${gulf.proposalId}/documents/${amendedId}`;
    const amendedSha = amendedDocument.sha256Hex;
    assert.equal((await post(`${amendedBase}/authorization`, { letterSha256: amendedSha, reviewed: true })).status, 200);
    const amendedDispatch = await post(`${amendedBase}/dispatch`, {
      letterSha256: amendedSha, channel: 'EMAIL', evidenceReference: 'Amended letter sent by the Engagement Partner', reviewed: true,
    });
    assert.equal(amendedDispatch.status, 200, await amendedDispatch.clone().text());
    const { id: amendedDispatchId } = await amendedDispatch.json();
    const amendedDispatchRow = await db.correspondenceDispatchRecord.findUniqueOrThrow({ where: { id: amendedDispatchId } });
    const amendedAcceptedAt = new Date(Math.max(Date.now(), amendedDispatchRow.dispatchedAt.getTime()) + 5).toISOString();
    await new Promise(done => setTimeout(done, 20));
    const amendedAcceptance = await post(`${amendedBase}/acceptance`, {
      dispatchRecordId: amendedDispatchId, letterSha256: amendedSha, channel: 'EMAIL',
      evidenceReference: 'Client email agreeing to the amended terms', acceptedAt: amendedAcceptedAt, reviewed: true,
    });
    assert.equal(amendedAcceptance.status, 200, await amendedAcceptance.clone().text());
    assert.deepEqual(await planningTerms(), { proposalId: gulf.proposalId, offer: { revision: '1', sha256: offer }, documentId: amendedId, decisionId: amendedDocument.acceptanceDecisionId,
      letterSha256: amendedSha, acceptanceId: (await amendedAcceptance.json()).id, dispatchId: amendedDispatchId });
    assert.equal((await terms()).status, 'ACCEPTED');
    assert.equal((await readiness()).engagementLetter.status, 'ISSUED');
    assert.equal(await server.hasAcceptedTermsForFeeAgreement(db, agreement), true);
    assert.equal((await startFieldworkGate())?.unmet.some((u: { code: string }) => u.code === 'CLIENT_ACCEPTANCE_STALE'), false,
      'the amended terms gate clears once the amended letter is accepted');
    assert.equal(await db.engagementLetterAcceptance.count({ where: { commercialDocumentId: letterId } }), 1, 'v1 acceptance history remains');

    const amendedTerms = await planningTerms();
    assert.ok(typeof amendedTerms === 'object');
    const amendmentPreview = await planningProposal(db, actor(fixtureUser), gulf.clientId, amendedTerms);
    assert.equal(amendmentPreview?.letter.amended, true);
    assert.deepEqual((await terms()).editableTerms, amendmentPreview.letter.amendedTerms);
    assert.deepEqual(amendmentPreview?.letter.amendedTerms, {
      scope: 'Statutory audit of Gulf Trading WLL with agreed-upon inventory procedures.',
      deliverables: 'Audit report and inventory procedures report', exclusions: null, timeline: 'Fieldwork in February',
      dependencies: 'Inventory <ledger> & "count"\nDeliverables',
    });
    await failure(await post(`${amendedBase}/amendment`, { letterSha256: amendedSha, reason: amendmentReason,
      changes: { exclusions: '', deliverables: 'Audit report and inventory procedures report' } }), 400, 'request.invalid');
    assert.equal(amendmentPreview?.letter.documentId, amendedId);
    assert.equal(amendmentPreview?.letter.letterSha256, amendedSha);
    assert.equal(await planningProposal(db, actor(fixtureUser), gulf.clientId, { ...amendedTerms, dispatchId }), null);
    assert.equal(await planningProposal(db, actor(fixtureUser), randomUUID(), amendedTerms), null);

    // Retained correspondence dated before authorization cannot establish current terms.
    const next = await ok(await post(`${amendedBase}/amendment`, {
      letterSha256: amendedSha, reason: 'Revised inventory deliverables for the client.', changes: { deliverables: 'Updated inventory report' },
    }));
    const newer = await db.commercialDocument.findUniqueOrThrow({ where: { id: next.id } });
    const xml = server.unzip(newer.bytes)?.get('word/document.xml')?.toString('utf8');
    assert.ok(xml);
    assert.ok(xml.includes('Statutory audit of Gulf Trading WLL with agreed-upon inventory procedures.'), 'retain the accepted amended scope');
    assert.ok(xml.includes('Updated inventory report'));
    assert.ok(xml.includes('Inventory &lt;ledger&gt; &amp; &quot;count&quot;\nDeliverables'));
    assert.ok(!xml.includes('Tax filings'), 'a removed exclusion must stay removed');
    assert.ok(!xml.includes('Audit report and inventory procedures report'));
    assert.equal(newer.supersedesDocumentId, amendedDocument.id);
    assert.equal((await db.commercialDocument.findUniqueOrThrow({ where: { id: amendedId } })).sha256Hex, amendedSha);
    const nextBase = `proposals/${gulf.proposalId}/documents/${newer.id}`;
    await ok(await post(`${nextBase}/authorization`, { letterSha256: newer.sha256Hex, reviewed: true }));
    const earlyDispatch = await db.correspondenceDispatchRecord.create({ data: { ...amendedDispatchRow, id: randomUUID(),
      documentReference: newer.id, documentSha256: newer.sha256Hex, dispatchedAt: amendedDispatchRow.dispatchedAt } });
    assert.equal((await terms()).status, 'STALE');
    await failure(await post(`${nextBase}/dispatch`, { letterSha256: newer.sha256Hex, channel: earlyDispatch.dispatchChannel,
      evidenceReference: earlyDispatch.dispatchEvidenceReference, reviewed: true }), 400, 'generation.stale');
    await failure(await post(`${nextBase}/acceptance`, { letterSha256: newer.sha256Hex, dispatchRecordId: earlyDispatch.id,
      acceptedAt: new Date().toISOString(), channel: 'EMAIL', evidenceReference: 'Client response', reviewed: true }), 400, 'generation.stale');
    assert.equal(await planningTerms(), 'not-accepted');
    assert.equal(await db.engagementLetterAcceptance.count({ where: { commercialDocumentId: newer.id } }), 0);

    // Only a current firm-wide Partner records terms evidence.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await post(`${base}/authorization`, { letterSha256, reviewed: true }), 403, 'scope.denied');
    assert.equal((await terms().catch(() => null)), null);
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: gulf.clientId,
      engagementId: current.id, grantedBy: colleague, reason: 'Limited to the current audit' } });
    await failure(await get(readinessPath), 403, 'scope.denied');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
