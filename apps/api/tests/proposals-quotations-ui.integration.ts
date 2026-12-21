import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('proposals are revised, priced by versioned quotations, approved and reviewed in the source wire shape', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_proposals').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-proposals-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db, fixtureUser, opportunityBasisSha256, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), colleague = randomUUID(), third = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Proposal firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: colleague, email: 'casey@example.test', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.user.create({ data: { id: third, email: 'tara@example.test', displayName: 'Tara Third', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    for (const userId of [colleague, third])
      await db.roleGrant.create({ data: { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });

    app = await NestFactory.create((() => {
      class ProposalModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(ProposalModule);
      return ProposalModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-xsrf-token': jar.get('XSRF-TOKEN')! },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const problem = await response.json();
      assert.equal(problem.code, code);
      if (message !== undefined) assert.equal(problem.message, message);
    };
    const ok = async (response: Response, status = 200) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return status === 204 ? null : response.json();
    };
    const refused = async (work: Promise<unknown>, code: string) => {
      await assert.rejects(work, (error: { getResponse(): unknown }) => { assert.equal((error.getResponse() as { code: string }).code, code); return true; });
    };

    // A discovery opportunity on a prospect client, as the lead workbench records it.
    const leadId = randomUUID(), prospectId = randomUUID(), opportunityId = randomUUID();
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Gulf Trading WLL', contactName: ' Noor Haddad ', contactEmail: 'noor@gulf.example', status: 'QUALIFIED', createdBy: fixtureUser } });
    await db.client.create({ data: { id: prospectId, firmId, name: 'Gulf Trading WLL', legalName: 'Gulf Trading WLL', commercialStatus: 'PROSPECT' } });
    const scope = 'Audit of the standalone financial statements of Gulf Trading WLL.';
    await db.opportunity.create({ data: {
      id: opportunityId, firmId, leadId, acceptanceClientId: prospectId, discoveryIdentitySha256: 'a'.repeat(64), serviceRoute: 'FinancialStatementAudit',
      entityScope: scope, periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), entityScopeConfirmedByUserId: fixtureUser,
      entityScopeConfirmedAt: new Date(), ownerUserId: fixtureUser, stage: 'DISCOVERY',
    } });
    const manager = randomUUID(), associate = randomUUID();
    for (const [id, role, rate] of [[manager, 'Audit Manager', '750'], [associate, 'Audit Associate', '200']] as const)
      await db.rateCardVersion.create({ data: { id, firmId, version: 1n, role, activity: 'General', currency: 'QAR', ratePerHour: rate, status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });

    const revision = (overrides: Record<string, unknown> = {}) => ({
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: ` ${scope} `, exclusions: '', deliverables: 'Audit report', dependencies: '',
      fee: '15000', currency: 'qar', periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Fieldwork in February', ...overrides,
    });

    // Firm-wide commercial authority is required; every revise refusal but an idempotency conflict is a 400.
    await failure(await post(`opportunities/${opportunityId}/proposals`, revision()), 400, 'scope.denied');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide' } });
    for (const body of [revision({ fee: '1e3' }), revision({ fee: ' 5' }), revision({ fee: 15000 }), revision({ expectedRevision: '-1' }),
      revision({ currency: 'QA' }), revision({ exclusions: null }), revision({ scope: '  ' }), revision({ requestId: 'nope' }),
      revision({ requestId: '00000000-0000-0000-0000-000000000000' }), revision({ timeline: 'x'.repeat(4001) })])
      await failure(await post(`opportunities/${opportunityId}/proposals`, body), 400, 'request.invalid');
    for (const body of [revision({ currency: 'Q4R' }), revision({ fee: '1.0000001' }), revision({ fee: '10000000000000' }),
      revision({ periodStart: '2026-13-01' }), revision({ periodStart: '2027-01-01' })])
      await failure(await post(`opportunities/${opportunityId}/proposals`, body), 400, 'crm.invalid');
    // Pricing waits for a current unconditional acceptance of this exact opportunity.
    const acceptanceRequired = 'A current unconditional Partner acceptance or continuance decision for this exact opportunity is required before proposal preparation.';
    await failure(await post(`opportunities/${opportunityId}/proposals`, revision()), 400, 'gate.blocked', acceptanceRequired);
    // A reviewed Partner decline must block commercial preparation on the exact opportunity.
    const declinedClient = await db.client.create({ data: {
      firmId, name: 'Synthetic declined prospect', legalName: 'Synthetic declined prospect', commercialStatus: 'PROSPECT',
    } });
    const declinedLead = await db.lead.create({ data: {
      firmId, source: 'EMAIL', legalName: declinedClient.name, contactName: 'Test Contact', contactEmail: 'contact@example.test',
      status: 'QUALIFIED', createdBy: fixtureUser,
    } });
    const declinedOpportunity = await db.opportunity.create({ data: {
      id: randomUUID(), firmId, leadId: declinedLead.id, acceptanceClientId: declinedClient.id, discoveryIdentitySha256: 'b'.repeat(64),
      serviceRoute: 'FinancialStatementAudit', entityScope: scope, periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
      entityScopeConfirmedByUserId: fixtureUser, entityScopeConfirmedAt: new Date(), ownerUserId: fixtureUser, stage: 'DISCOVERY',
    } });
    await db.roleGrant.create({ data: {
      userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: declinedClient.id, grantedBy: fixtureUser, reason: 'assessment visibility',
    } });
    const assessment = `clients/${declinedClient.id}/assessment`;
    const decisionRequestId = randomUUID();
    const fields = {
      kind: 'DECISION', generation: declinedClient.inputGeneration.toString(), revision: null, questionCode: null, answer: null,
      answerState: 'ANSWERED', applicabilityReason: null, evidence: null, area: null, specialist: null, reviewId: null, status: null,
      expectedStatus: null, conditions: null, serviceRoute: declinedOpportunity.serviceRoute, decision: 'Declined',
      rationale: 'Synthetic independence concern.', engagementId: null, opportunityId: declinedOpportunity.id,
    };
    const reviewRequest = { requestId: decisionRequestId, fields };
    await failure(await post(assessment + '/preview', reviewRequest), 403, 'scope.denied');
    await db.roleGrant.create({ data: {
      userId: fixtureUser, capability: 'RISK_PARTNER_CLEAR', firmId, clientId: declinedClient.id, grantedBy: fixtureUser, reason: 'Partner decision',
    } });
    const { value: declinePreview } = await ok(await post(assessment + '/preview', reviewRequest));
    await ok(await post(assessment + '/commands', {
      ...reviewRequest, reviewBasis: declinePreview.reviewBasis, requestHash: declinePreview.requestHash, reviewed: true,
    }));
    const recordedDecline = await db.clientAcceptanceDecision.findFirstOrThrow({ where: { opportunityId: declinedOpportunity.id } });
    assert.deepEqual([recordedDecline.decision, recordedDecline.decidedByUserId, recordedDecline.opportunityBasisSha256],
      ['Declined', fixtureUser, opportunityBasisSha256(declinedOpportunity, declinedClient)]);
    const declinedWorkspace = await ok(await get(`leads/${declinedLead.id}`));
    assert.deepEqual(declinedWorkspace.opportunities.map((opportunity: Record<string, unknown>) =>
      [opportunity.id, opportunity.acceptanceStatus, opportunity.canPrepareCommercial]),
    [[declinedOpportunity.id, 'DECLINED', false]]);
    await failure(await post(`opportunities/${declinedOpportunity.id}/proposals`, revision({ requestId: randomUUID() })),
      400, 'gate.blocked', acceptanceRequired);
    assert.equal(await db.opportunityProposal.count({ where: { opportunityId: declinedOpportunity.id } }), 0);
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: declinedOpportunity.id } })).stage, 'DISCOVERY');

    const prospect = await db.client.findUniqueOrThrow({ where: { id: prospectId } });
    await db.clientAcceptanceDecision.create({ data: {
      id: randomUUID(), firmId, clientId: prospectId, opportunityId, path: 'NEW_CLIENT', generation: prospect.inputGeneration, serviceRoute: 'FinancialStatementAudit',
      decision: 'Accepted', decidedByUserId: colleague, decidedAt: new Date(),
      opportunityBasisSha256: opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } }), prospect),
    } as never });
    await failure(await post(`opportunities/${opportunityId}/proposals`, revision({ scope: 'Another scope' })), 400, 'revision.stale');
    await failure(await post(`opportunities/${opportunityId}/proposals`, revision({ periodEnd: '2026-12-30' })), 400, 'revision.stale');
    await failure(await post(`opportunities/${opportunityId}/proposals`, revision({ expectedRevision: '1' })), 400, 'revision.stale');

    // An idempotent first revision: a replay returns it, different terms under the same identity conflict.
    const requestId = randomUUID();
    const { id: proposalId } = await ok(await post(`opportunities/${opportunityId}/proposals`, revision({ requestId })));
    assert.equal(proposalId, requestId);
    assert.deepEqual(await ok(await post(`opportunities/${opportunityId}/proposals`, revision({ requestId, fee: '15000.000' }))), { id: requestId });
    await failure(await post(`opportunities/${opportunityId}/proposals`, revision({ requestId, fee: '15001' })), 409, 'idempotency.conflict');
    const stored = await db.opportunityProposal.findUniqueOrThrow({ where: { id: proposalId } });
    assert.equal(stored.createRequestHash, server.proposalRequestHash(actor(fixtureUser), opportunityId, {
      expectedRevision: 0n, serviceProfile: 'IFRS audit', scope, exclusions: '', deliverables: 'Audit report', dependencies: '',
      fee: { whole: '15000', fraction: '' }, currency: 'qar', periodStart: '2026-01-01', periodEnd: '2026-12-31', requestId, timeline: 'Fieldwork in February',
    }, '15000.000000'));
    assert.deepEqual([stored.scope, stored.currency, stored.fee.toFixed(6), stored.timeline], [scope, 'QAR', '15000.000000', 'Fieldwork in February']);
    const opportunity = await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } });
    assert.deepEqual([opportunity.stage, opportunity.expectedFee?.toFixed(2), opportunity.currency], ['PROPOSAL', '15000.00', 'QAR']);

    let proposal = await ok(await get(`proposals/${proposalId}`));
    assert.deepEqual({ ...proposal, versions: undefined, dispatchPreview: undefined }, {
      id: proposalId, opportunityId, leadName: 'Gulf Trading WLL', serviceRoute: 'FinancialStatementAudit', entityScope: scope, stage: 'PROPOSAL',
      revision: '1', status: 'DRAFT', serviceProfile: 'IFRS audit', scope, exclusions: '', deliverables: 'Audit report', dependencies: '', fee: '15000.000000',
      currency: 'QAR', periodStart: '2026-01-01', periodEnd: '2026-12-31', responseReason: null, clientId: null, canApprove: false, ownerName: 'Pat Partner',
      authorName: 'Pat Partner', reviewerName: 'Not recorded', approvedAt: null, sentAt: null, responseAt: null, supersedesId: null, sentOfferSha256: null,
      dispatchState: null, dispatchedAt: null, dispatchRecipient: null, responseOfferSha256: null, respondentName: null, respondentEmail: null,
      responseEvidenceReference: null, versions: undefined, responseChannel: null, timeline: 'Fieldwork in February', responseAuthorityBasis: null,
      responseRecordedByName: null, dispatchPreview: undefined,
    });
    assert.deepEqual(proposal.versions.map((v: { revision: string; status: string; fee: string }) => [v.revision, v.status, v.fee]), [['1', 'DRAFT', '15000.000000']]);
    assert.deepEqual({ ...proposal.dispatchPreview, resolvedAsOf: undefined }, {
      purpose: 'COMMERCIAL', resolutionStatus: 'RESOLVED', recipientName: 'Noor Haddad', recipientEmail: 'noor@gulf.example', authorityBasis: 'PROSPECT_PRIMARY_CONTACT',
      resolvedAsOf: undefined, quotationStatus: 'MISSING', quotationValidUntil: null, artifactStatus: 'NOT_GENERATED', offerSha256: null, canQueue: false,
      message: 'The quotation state is missing. The rendered quotation state is not generated. The proposal must pass independent internal review before dispatch.',
    });
    await failure(await get(`proposals/${randomUUID()}`), 403, 'scope.denied');
    assert.equal((await get('proposals/not-a-guid')).status, 404);
    const lead = await ok(await get(`leads/${leadId}`));
    assert.deepEqual([lead.opportunities[0].proposalId, lead.opportunities[0].revision], [proposalId, '1']);
    assert.deepEqual(lead.history.map((h: { action: string; fromState: string | null; toState: string }) => [h.action, h.fromState, h.toState]),
      [['PROPOSAL_REVISION_CREATED', null, 'DRAFT']]);

    // The quotation workspace lists the latest approved rates, sorted ignoring case.
    let quotation = await ok(await get(`proposals/${proposalId}/quotation`));
    assert.deepEqual(quotation, {
      proposalId, proposalRevision: '1', currency: 'QAR', editable: true, versions: [],
      rates: [{ id: associate, role: 'Audit Associate', activity: 'General', rate: '200.000000' }, { id: manager, role: 'Audit Manager', activity: 'General', rate: '750.000000' }],
    });
    const priced = (overrides: Record<string, unknown> = {}) => ({
      proposalRevision: '1', revision: '0', complexity: '1', risk: '0', discount: '15', nonStandardTerms: false, note: null,
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '010.50', rateCardId: manager }, { role: 'Audit Associate', activity: 'General', hours: '20', rateCardId: associate }],
      ...overrides,
    });
    const preview = await ok(await post(`proposals/${proposalId}/quotation/preview`, priced()));
    assert.deepEqual(preview, {
      baseAmount: '11875.00', complexityAmount: '0.00', riskPremiumAmount: '0.00', discountAmount: '1781.25', fee: '10093.75',
      lines: [
        { role: 'Audit Associate', activity: 'General', hours: '20', rate: '200.000000', amount: '4000.00', rateCardId: associate },
        { role: 'Audit Manager', activity: 'General', hours: '10.50', rate: '750.000000', amount: '7875.00', rateCardId: manager },
      ],
    });
    await failure(await post(`proposals/${proposalId}/quotation/preview`, priced({ revision: '1' })), 400, 'revision.stale');
    await failure(await post(`proposals/${proposalId}/quotation/preview`, priced({ lines: [{ role: 'audit manager', activity: 'General', hours: '1', rateCardId: manager }] })), 400, 'revision.stale');
    for (const body of [priced({ complexity: '1.00001' }), priced({ lines: [{ role: 'Audit Manager', activity: 'General', hours: '1.0000001', rateCardId: manager }] }),
      priced({ lines: [{ role: 'Audit Manager', activity: 'General', hours: '0', rateCardId: manager }] }), priced({ complexity: '3.5' })])
      await failure(await post(`proposals/${proposalId}/quotation/preview`, body), 400, 'quotation.invalid');
    for (const body of [priced({ lines: [] }), priced({ complexity: '' }), priced({ discount: '-1' }), priced({ revision: 'one' }), priced({ note: 'x'.repeat(2001) }),
      priced({ lines: [{ role: 'Audit Manager', activity: 'General', hours: '1', rateCardId: '00000000-0000-0000-0000-000000000000' }] })])
      await failure(await post(`proposals/${proposalId}/quotation`, body), 400, 'request.invalid');
    await failure(await post(`proposals/${proposalId}/quotation`, priced({ nonStandardTerms: true, note: '  ' })), 400, 'quotation.invalid');
    await failure(await post(`proposals/${proposalId}/quotation`, priced({ lines: [{ role: 'Audit Manager', activity: 'General', hours: '1', rateCardId: associate }] })), 400, 'revision.stale');

    // The largest representable cent-rounded amount is valid. A final fee or a retained subtotal outside the
    // numeric(19,6) range must be refused consistently, even when a discount brings the net fee back in bounds.
    const boundaryRate = randomUUID();
    await db.rateCardVersion.create({ data: { id: boundaryRate, firmId, version: 1n, role: 'Boundary Reviewer', activity: 'General',
      currency: 'QAR', ratePerHour: '9999999999999.99', status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(),
      approvedByUserId: fixtureUser, approvedAt: new Date() } });
    const boundary = (hours: string, adjustment: Record<string, string> = {}) => priced({ discount: '0',
      lines: [{ role: 'Boundary Reviewer', activity: 'General', hours, rateCardId: boundaryRate }], ...adjustment });
    assert.equal((await ok(await post(`proposals/${proposalId}/quotation/preview`, boundary('1')))).fee, '9999999999999.99');
    const invalidAmounts = [boundary('1', { risk: '1' }), boundary('2', { discount: '50' })];
    const outcomes = [];
    for (const body of invalidAmounts) for (const path of [`proposals/${proposalId}/quotation/preview`, `proposals/${proposalId}/quotation`]) {
      const response = await post(path, body);
      const result = await response.json();
      outcomes.push([response.status, result.code, result.message]);
    }
    const amountRefused = [400, 'quotation.invalid', 'The calculated quotation amounts exceed the supported currency range.'];
    assert.deepEqual(outcomes, [amountRefused, amountRefused, amountRefused, amountRefused]);
    assert.equal(await db.quotationVersion.count({ where: { firmId, proposalId } }), 0);
    assert.equal((await db.opportunityProposal.findUniqueOrThrow({ where: { id: proposalId } })).fee.toFixed(6), '15000.000000');
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } })).expectedFee?.toFixed(6), '15000.000000');

    // Saving records an immutable revision and reprices the draft proposal; an identical save is idempotent.
    const { id: first } = await ok(await post(`proposals/${proposalId}/quotation`, priced()));
    assert.deepEqual(await ok(await post(`proposals/${proposalId}/quotation`, priced())), { id: first });
    assert.equal((await db.opportunityProposal.findUniqueOrThrow({ where: { id: proposalId } })).fee.toFixed(6), '10093.750000');
    quotation = await ok(await get(`proposals/${proposalId}/quotation`));
    assert.deepEqual({ ...quotation.versions[0], amounts: undefined, rules: undefined }, {
      id: first, revision: '1', status: 'DRAFT', complexity: '1.000000', risk: '0.000000', discount: '15.000000', nonStandardTerms: false, note: null,
      validUntil: null, approvalsStand: false, expired: false, amounts: undefined, rules: undefined,
    });
    assert.equal(quotation.versions[0].amounts.fee, '10093.750000');
    assert.deepEqual(quotation.versions[0].amounts.lines.map((l: { hours: string; amount: string }) => [l.hours, l.amount]), [['20', '4000.00'], ['10.50', '7875.00']]);
    assert.deepEqual(quotation.versions[0].rules, [{
      key: 'DEFAULT:DISCOUNT', role: 'Partner', requirement: 'Discount 15% exceeds the default 10% (no rule configured).', approved: false, canApprove: false,
      approvedBy: null, approvedAt: null, reason: null, approvalId: null, canRevoke: false, revokedAt: null, revocationReason: null,
    }]);

    // Approval needs a submitted revision and someone other than its preparer.
    await refused(server.approveQuotation(actor(colleague), first, { ruleKey: 'DEFAULT:DISCOUNT', reason: 'Strategic client' }), 'protected-state.denied');
    assert.equal(await ok(await post(`quotations/${first}/submit`), 204), null);
    assert.equal(await ok(await post(`quotations/${first}/submit`), 204), null);
    await failure(await post(`quotations/${first}/approve`, { ruleKey: 'DEFAULT:DISCOUNT', reason: 'Strategic client' }), 400, 'protected-state.denied');
    await failure(await post(`quotations/${first}/approve`, { ruleKey: 'DEFAULT:DISCOUNT', reason: ' abc ' }), 400, 'quotation.invalid');
    await failure(await post(`quotations/${first}/approve`, { ruleKey: 'OTHER', reason: 'Strategic client' }), 403, 'scope.denied');
    await failure(await post(`quotations/${first}/approve`, { ruleKey: '', reason: 'Strategic client' }), 400, 'request.invalid');
    await server.approveQuotation(actor(colleague), first, { ruleKey: 'DEFAULT:DISCOUNT', reason: ' Strategic client ' });
    const approved = await db.quotationVersion.findUniqueOrThrow({ where: { id: first } });
    assert.deepEqual([approved.status, approved.validUntil], ['APPROVED', null]);
    quotation = await ok(await get(`proposals/${proposalId}/quotation`));
    const rule = quotation.versions[0].rules[0];
    assert.deepEqual([rule.approved, rule.approvedBy, rule.reason, rule.canRevoke, quotation.versions[0].approvalsStand], [true, colleague, 'Strategic client', true, true]);

    // The preparer cannot review; a revoked approval blocks review until another approval stands.
    await failure(await post(`proposals/${proposalId}/review`), 400, 'protected-state.denied');
    await refused(server.revokeQuotationApproval(actor(colleague), rule.approvalId, { reason: 'Own approval' }), 'protected-state.denied');
    await failure(await post(`quotations/approvals/${rule.approvalId}/revoke`, { reason: 'abc' }), 400, 'request.invalid');
    assert.equal(await ok(await post(`quotations/approvals/${rule.approvalId}/revoke`, { reason: 'Discount withdrawn' }), 204), null);
    assert.equal(await ok(await post(`quotations/approvals/${rule.approvalId}/revoke`, { reason: 'Discount withdrawn' }), 204), null);
    proposal = await ok(await get(`proposals/${proposalId}`));
    assert.equal(proposal.dispatchPreview.quotationStatus, 'APPROVAL_REVOKED');
    await refused(server.reviewProposal(actor(colleague), proposalId), 'gate.blocked');
    quotation = await ok(await get(`proposals/${proposalId}/quotation`));
    assert.deepEqual([quotation.versions[0].rules[0].approved, quotation.versions[0].rules[0].revocationReason, quotation.versions[0].approvalsStand], [false, 'Discount withdrawn', false]);
    await server.approveQuotation(actor(third), first, { ruleKey: 'DEFAULT:DISCOUNT', reason: 'Approved again' });
    await server.reviewProposal(actor(colleague), proposalId);
    await server.reviewProposal(actor(colleague), proposalId);
    proposal = await ok(await get(`proposals/${proposalId}`));
    assert.deepEqual([proposal.status, proposal.reviewerName, proposal.canApprove, proposal.dispatchPreview.quotationStatus], ['INTERNAL_REVIEW', 'Casey Colleague', false, 'NO_EXPIRY']);
    assert.equal(proposal.dispatchPreview.message, 'The rendered quotation state is not generated.');
    await failure(await post(`proposals/${proposalId}/quotation`, priced({ discount: '5' })), 400, 'protected-state.denied');
    quotation = await ok(await get(`proposals/${proposalId}/quotation`));
    assert.equal(quotation.editable, false);
    await failure(await post(`proposals/${proposalId}/quotation/preview`, priced()), 400, 'revision.stale');

    // A second revision supersedes the reviewed one and records the state it left.
    const { id: second } = await ok(await post(`opportunities/${opportunityId}/proposals`, revision({ expectedRevision: '1', fee: '12000.5' })));
    assert.equal((await db.opportunityProposal.findUniqueOrThrow({ where: { id: proposalId } })).status, 'SUPERSEDED');
    const history = (await ok(await get(`leads/${leadId}`))).history.map((h: { action: string; fromState: string | null; toState: string }) => [h.action, h.fromState, h.toState]);
    assert.deepEqual(history, [['PROPOSAL_REVISION_CREATED', null, 'DRAFT'], ['PROPOSAL_REVIEWED', 'DRAFT', 'INTERNAL_REVIEW'], ['PROPOSAL_REVISION_CREATED', 'INTERNAL_REVIEW', 'DRAFT']]);

    // D-P12: with a Manager band and a Partner terms rule, one approver may satisfy only one matrix role.
    for (const [kind, thresholdPercent, requiredRole] of [['DISCOUNT_OVER_PERCENT', '10', 'Manager'], ['NON_STANDARD_TERMS', null, 'Partner']] as const)
      await db.commercialApprovalRule.create({ data: { id: randomUUID(), firmId, kind, thresholdPercent, requiredRole, version: 1n, createdByUserId: fixtureUser, createdAt: new Date() } });
    const { id: terms } = await ok(await post(`proposals/${second}/quotation`, priced({ proposalRevision: '2', nonStandardTerms: true, note: ' Extended payment terms ' })));
    await ok(await post(`quotations/${terms}/submit`), 204);
    const requirements = (await db.quotationVersion.findUniqueOrThrow({ where: { id: terms } })).requiredApprovals as { ruleKey: string; role: string }[];
    assert.deepEqual(requirements.map(r => r.role), ['Manager', 'Partner']);
    await server.approveQuotation(actor(colleague), terms, { ruleKey: requirements[0].ruleKey, reason: 'Band approved' });
    await refused(server.approveQuotation(actor(colleague), terms, { ruleKey: requirements[1].ruleKey, reason: 'Terms approved' }), 'protected-state.denied');
    const colleagueView = await server.quotationWorkspace(actor(colleague), second);
    assert.deepEqual(colleagueView.versions[0].rules.map(r => [r.role, r.approved, r.canApprove]), [['Manager', true, false], ['Partner', false, false]]);
    const thirdView = await server.quotationWorkspace(actor(third), second);
    assert.deepEqual(thirdView.versions[0].rules.map(r => [r.role, r.canApprove]), [['Manager', false], ['Partner', true]]);
    assert.equal((await db.quotationVersion.findUniqueOrThrow({ where: { id: terms } })).status, 'PENDING_APPROVAL');
    await server.approveQuotation(actor(third), terms, { ruleKey: requirements[1].ruleKey, reason: 'Terms approved' });
    assert.equal((await db.quotationVersion.findUniqueOrThrow({ where: { id: terms } })).status, 'APPROVED');

    // An approved pricing policy bounds the next quotation and sets its validity window.
    await db.firmPricingPolicy.create({ data: { id: randomUUID(), firmId, version: 1n, currency: 'QAR', maxDiscountPercent: '12', validityDays: 30, status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date(), approvalReason: 'Pricing committee' } });
    await failure(await post(`proposals/${second}/quotation`, priced({ proposalRevision: '2', revision: '1', discount: '13' })), 400, 'quotation.limit');
    const { id: plain } = await ok(await post(`proposals/${second}/quotation`, priced({ proposalRevision: '2', revision: '1', discount: '0' })));
    await ok(await post(`quotations/${plain}/submit`), 204);
    const windowed = await db.quotationVersion.findUniqueOrThrow({ where: { id: plain } });
    assert.equal(windowed.status, 'APPROVED');
    assert.ok(windowed.validUntil && Math.abs(windowed.validUntil.getTime() - windowed.approvedAt!.getTime() - 30 * 86_400_000) < 1000);
    assert.equal((await db.quotationVersion.findUniqueOrThrow({ where: { id: terms } })).status, 'SUPERSEDED');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
