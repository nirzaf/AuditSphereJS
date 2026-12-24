import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { driveWorkprogram } from './integration/workprogram.js';
import { recordEqrApplicability } from './integration/eqr.js';
import { changeClosedFile } from './factories/closed-file.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

function png(width: number, height: number, shade = 0x44): Buffer {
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

// The optional browser journeys start Chromium several times on top of the normal scenario.
const timeout = process.env.RUN_PLAN_RENEWAL_BROWSER === '1' ? 480_000 : 240_000;
test('evidence-derived canonical state evaluator verifies all 11 audit states, drift detection, invalidation and terminal archive lock', { timeout }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_state_derivation')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .start();
  let disconnect: (() => Promise<void>) | undefined;

  try {
    const uri = container.getConnectionUri();
    const browser = process.env.RUN_PLAN_RENEWAL_BROWSER === '1';
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      ...(browser ? { AUTH_PROVIDER: 'development', DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: randomBytes(32).toString('hex') } : {}),
      SERVICE_NAME: 'integration',
      DATABASE_URL: uri,
      MIGRATION_DATABASE_URL: uri,
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const server = await import('@auditsphere/server');
    const {
      db,
      Decimal6,
      CANONICAL_AUDIT_STATES,
      applyLifecycleCommand,
      canonicalStateDerivation,
      permittedCommands,
      approveFirmPostingPolicy,
      issueInvoice,
      recordInvoicePayment,
      issueInvoiceReceipt,
      materialityInputHash,
      materialityPolicyVersion,
      recordAuditOpinion,
      approveReportSignature,
      issueAuditRelease,
      submitAuditWorkprogram,
      approveAuditWorkprogram,
      compileSummaryReviewMemorandum,
      recordPartnerClearance,
    } = server;
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const preparerId = randomUUID();
    const reviewerId = randomUUID();
    const partnerId = browser ? server.fixtureUser : randomUUID();
    const billingId = randomUUID();
    const adminId = randomUUID();
    const past = new Date(Date.now() - 120_000);
    const scope = { firmId, clientId, engagementId };

    await db.firm.create({ data: { id: firmId, name: 'State Derivation Firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'State Derivation Client WLL' } });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Canonical Derivation Audit',
        serviceRoute: 'FinancialStatementAudit',
        state: 'LEAD_INGESTION',
        periodStart: new Date('2026-01-01'),
        periodEnd: new Date('2026-12-31'),
        currency: 'QAR',
        version: 1,
      },
    });
    await db.user.createMany({
      data: [
        { id: preparerId, email: 'prep@derive.test', displayName: 'Preparer User', role: 'PREPARER' },
        { id: reviewerId, email: 'rev@derive.test', displayName: 'Reviewer User', role: 'REVIEWER' },
        { id: partnerId, email: 'partner@derive.test', displayName: 'Partner User', role: 'APPROVER' },
        { id: billingId, email: 'billing@derive.test', displayName: 'Billing User', role: 'BILLING' },
        { id: adminId, email: 'admin@derive.test', displayName: 'Admin User', role: 'ADMIN' },
      ],
    });
    await db.membership.createMany({
      data: [
        { userId: preparerId, ...scope, role: 'PREPARER' },
        { userId: reviewerId, ...scope, role: 'REVIEWER' },
        { userId: partnerId, ...scope, role: 'APPROVER' },
        { userId: billingId, ...scope, role: 'BILLING' },
      ],
    });
    await db.roleGrant.createMany({
      data: [
        { userId: preparerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'lifecycle' },
        { userId: preparerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'read' },
        { userId: preparerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'write' },
        { userId: reviewerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'lifecycle' },
        { userId: reviewerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'read' },
        { userId: reviewerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'write' },
        { userId: reviewerId, capability: 'REVIEW_RESOLVE', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'review' },
        { userId: partnerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: reviewerId, grantedAt: past, reason: 'lifecycle' },
        { userId: partnerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: reviewerId, grantedAt: past, reason: 'read' },
        { userId: partnerId, capability: 'FIELDWORK_WRITE', ...scope, grantedBy: reviewerId, grantedAt: past, reason: 'write' },
        { userId: partnerId, capability: 'REVIEW_RESOLVE', ...scope, grantedBy: reviewerId, grantedAt: past, reason: 'review' },
        { userId: partnerId, capability: 'MATERIALITY_APPROVE', ...scope, grantedBy: reviewerId, grantedAt: past, reason: 'materiality' },
        { userId: partnerId, capability: 'EXTERNAL_COMMUNICATION_SEND', ...scope, grantedBy: reviewerId, grantedAt: past, reason: 'release' },
        { userId: billingId, capability: 'PRACTICE_MANAGE', firmId, grantedBy: partnerId, grantedAt: past, reason: 'billing' },
        { userId: billingId, capability: 'PRACTICE_POST', firmId, grantedBy: partnerId, grantedAt: past, reason: 'post' },
        { userId: billingId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: past, reason: 'activate' },
      ],
    });
    const partnerAssignmentId = randomUUID();
    await db.practiceStaffGradeAssignment.create({
      data: { firmId, userId: partnerId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: partnerId },
    });
    await db.engagementStaffAssignment.create({
      data: {
        id: partnerAssignmentId, ...scope, userId: partnerId, staffingLevel: 'ENGAGEMENT_PARTNER',
        membershipRole: 'APPROVER', assignedAt: past, assignedByUserId: reviewerId,
      },
    });
    await db.practiceAccount.createMany({
      data: [
        { firmId, code: '100', name: 'Cash', kind: 'ASSET' },
        { firmId, code: '120', name: 'Receivables', kind: 'ASSET' },
        { firmId, code: '200', name: 'Deferred revenue', kind: 'LIABILITY' },
      ],
    });
    await db.practicePeriod.create({
      data: { firmId, startsOn: new Date('2000-01-01T00:00:00.000Z'), endsOn: new Date('2100-12-31T00:00:00.000Z') },
    });
    await approveFirmPostingPolicy(billingId, engagementId, {
      policyVersion: 'DERIVE-V1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID(),
    });

    assert.equal(CANONICAL_AUDIT_STATES.length, 11);

    let version = 1;
    const assertBlockedAndDrift = async (
      currentState: (typeof CANONICAL_AUDIT_STATES)[number],
      nextState: (typeof CANONICAL_AUDIT_STATES)[number],
      command: string,
      actorId: string,
      reason?: string,
    ) => {
      const before = await canonicalStateDerivation(engagementId, partnerId);
      assert.equal(before.storedState, currentState, `stored before ${command}`);
      assert.equal(before.derivedState, currentState, `derived before ${command}`);
      assert.equal(before.driftDetected, false, `no drift before ${command}`);
      assert.equal(before.states.find((s) => s.state === currentState)?.exitSatisfied, false, `exit blocked before ${command}`);

      await assert.rejects(
        applyLifecycleCommand(engagementId, actorId, {
          command,
          expectedVersion: version,
          idempotencyKey: randomUUID(),
          ...(reason ? { reason } : {}),
        }),
      );

      // Direct DB column manipulation without evidence MUST trigger driftDetected and leave derivedState held back.
      await db.engagement.update({ where: { id: engagementId }, data: { state: nextState } });
      try {
        const drifted = await canonicalStateDerivation(engagementId, partnerId);
        assert.equal(drifted.storedState, nextState, `drifted stored ${nextState}`);
        assert.equal(drifted.derivedState, currentState, `derived held at ${currentState} despite stored ${nextState}`);
        assert.equal(drifted.driftDetected, true, `driftDetected for ${nextState}`);
      } finally {
        await db.engagement.update({ where: { id: engagementId }, data: { state: currentState } });
      }
    };

    const advanceAndVerify = async (
      nextState: (typeof CANONICAL_AUDIT_STATES)[number],
      command: string,
      actorId: string,
      reason?: string,
    ) => {
      const result = (await applyLifecycleCommand(engagementId, actorId, {
        command,
        expectedVersion: version,
        idempotencyKey: randomUUID(),
        ...(reason ? { reason } : {}),
      })) as { state: string; version: number };
      assert.equal(result.state, nextState, `applied ${command}`);
      version = result.version;
      const after = await canonicalStateDerivation(engagementId, partnerId);
      assert.equal(after.storedState, nextState, `stored after ${command}`);
      assert.equal(after.derivedState, nextState, `derived after ${command}`);
      assert.equal(after.driftDetected, false, `no drift after ${command}`);
      return after;
    };

    // 1. LEAD_INGESTION -> PROPOSAL_GENERATION (OPEN_PROPOSAL)
    await assertBlockedAndDrift('LEAD_INGESTION', 'PROPOSAL_GENERATION', 'OPEN_PROPOSAL', partnerId);
    const proposalId = randomUUID();
    const acceptedService = 'Annual statutory audit · ' + 'A'.repeat(175);
    await db.commercialProposal.create({
      data: {
        id: proposalId, ...scope, service: acceptedService,
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        totalAmount: '50000.00', currency: 'QAR', status: 'DRAFT', revision: 1, createdBy: partnerId,
      },
    });
    await advanceAndVerify('PROPOSAL_GENERATION', 'OPEN_PROPOSAL', partnerId);

    // 2. PROPOSAL_GENERATION -> DUAL_KEY_PENDING (DISPATCH_PROPOSAL)
    await assertBlockedAndDrift('PROPOSAL_GENERATION', 'DUAL_KEY_PENDING', 'DISPATCH_PROPOSAL', partnerId);
    const presentedSnapshot = { revision: 1, service: acceptedService, periodStart: '2026-01-01', periodEnd: '2026-12-31', totalAmount: '50000.00', currency: 'QAR' };
    const termsDigest = sha256(JSON.stringify(presentedSnapshot));
    await db.commercialProposal.update({
      where: { id: proposalId },
      data: { status: 'PRESENTED', presentedSnapshot },
    });
    await advanceAndVerify('DUAL_KEY_PENDING', 'DISPATCH_PROPOSAL', partnerId);

    // 3. DUAL_KEY_PENDING -> ADVANCE_BILLING (ISSUE_ENGAGEMENT_LETTER)
    await assertBlockedAndDrift('DUAL_KEY_PENDING', 'ADVANCE_BILLING', 'ISSUE_ENGAGEMENT_LETTER', partnerId);
    const portalUserId = randomUUID();
    const portalMembershipId = randomUUID();
    const firstSignInId = randomUUID();
    const portalSessionId = randomUUID();
    const oldPortalSessionId = randomUUID();
    const proposalTokenId = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.portalUser.create({ data: { id: portalUserId, email: 'client@derive.test', passwordHash: 'synthetic', mustChangePassword: false, active: true } });
      await tx.portalMembership.create({ data: { id: portalMembershipId, portalUserId, ...scope, version: 1, advanceClearedAt: past } });
      await tx.portalSession.createMany({
        data: [
          { id: oldPortalSessionId, portalUserId, tokenHash: sha256('old-s-drv'), csrfHash: sha256('old-c-drv'), mustChangePassword: true, revokedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) },
          { id: portalSessionId, portalUserId, tokenHash: sha256('new-s-drv'), csrfHash: sha256('new-c-drv'), mustChangePassword: false, expiresAt: new Date(Date.now() + 3_600_000) },
        ],
      });
      await tx.nativePortalPasswordRotation.create({ data: { portalUserId, oldSessionId: oldPortalSessionId, newSessionId: portalSessionId } });
      await tx.portalFirstSignInReceipt.create({ data: { id: firstSignInId, ...scope, portalUserId, membershipId: portalMembershipId, termsVersion: 'v1' } });
      await tx.nativePortalTermsConsent.create({ data: { receiptId: firstSignInId, portalUserId, portalSessionId, membershipVersion: 1, termsDigest: '1'.repeat(64) } });
    });
    await db.portalCredentialToken.create({
      data: {
        id: proposalTokenId, portalUserId, portalMembershipId, tokenHash: sha256('prop-tok-drv'), purpose: 'PROPOSAL_ACCEPTANCE',
        expiresAt: new Date(Date.now() + 86_400_000), consumedAt: past, proposalId, proposalRevision: 1, termsDigest,
      },
    });
    await db.commercialProposal.update({
      where: { id: proposalId },
      data: {
        status: 'ACCEPTED',
        clientResponse: { acceptedByPortalUserId: portalUserId, tokenId: proposalTokenId, acceptedAt: past.toISOString(), revision: 1, termsDigest },
      },
    });
    const acceptanceCase = await db.acceptanceCase.create({
      data: {
        id: randomUUID(), firmId, clientId, engagementId, track: 'NEW_CLIENT', templateVersion: 'CE-1.1',
        answers: {}, status: 'CLEARED', reviewVersion: 1, completedBy: reviewerId, completedAt: past,
        clearedBy: partnerId, clearedAt: new Date(),
      },
    });
    await db.riskClearance.create({
      data: {
        id: randomUUID(), ...scope, acceptanceCaseId: acceptanceCase.id, reviewVersion: 1,
        reason: 'Independent Partner clearance', clearedBy: partnerId, clearedAt: new Date(),
      },
    });
    await advanceAndVerify('ADVANCE_BILLING', 'ISSUE_ENGAGEMENT_LETTER', partnerId);

    // 4. ADVANCE_BILLING -> PORTAL_ACTIVE_PLANNING (ACTIVATE_PORTAL)
    await assertBlockedAndDrift('ADVANCE_BILLING', 'PORTAL_ACTIVE_PLANNING', 'ACTIVATE_PORTAL', billingId);
    const advInvoice = (await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'ADVANCE_50', dueOn: '2026-12-31' })) as { id: string };
    await recordInvoicePayment(billingId, engagementId, advInvoice.id, { amount: '25000.00', method: 'WIRE', reference: 'ADV-PAY-1', receivedOn: '2026-12-19', idempotencyKey: randomUUID() });
    await issueInvoiceReceipt(billingId, engagementId, advInvoice.id, randomUUID());
    await advanceAndVerify('PORTAL_ACTIVE_PLANNING', 'ACTIVATE_PORTAL', billingId);

    // 5. PORTAL_ACTIVE_PLANNING -> FIELDWORK_EXECUTION (START_FIELDWORK)
    await assertBlockedAndDrift('PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'START_FIELDWORK', partnerId);
    const tbDoc = await db.document.create({
      data: { engagementId, key: 'derive/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' },
    });
    const tbImport = await db.tbImport.create({
      data: { ...scope, documentId: tbDoc.id, sha256: 'a'.repeat(64), status: 'FINALIZED', rowCount: 2 },
    });
    const taxonomy = await db.taxonomyVersion.create({
      data: { firmId, name: 'STE-DERIVE', version: 1, status: 'APPROVED', createdBy: reviewerId, approvedBy: partnerId, approvedAt: past },
    });
    const mappingApproval = await db.mappingApproval.create({
      data: { ...scope, importId: tbImport.id, taxonomyVersionId: taxonomy.id, digest: 'b'.repeat(64), rowCount: 2, approvedBy: reviewerId },
    });
    const publication = await db.balancePublication.create({
      data: {
        ...scope, importId: tbImport.id, sequence: 1, currency: 'QAR', rowCount: 2,
        digest: 'b'.repeat(64), publishedBy: reviewerId, mappingApprovalId: mappingApproval.id,
        rows: {
          create: [
            { position: 0, code: '100', name: 'Cash', fsli: 'Cash', current: '2000000', prior: '0' },
            { position: 1, code: '400', name: 'Revenue', fsli: 'Revenue', current: '-2000000', prior: '0' },
          ],
        },
      },
    });
    const approvedMatInputHash = materialityInputHash({
      mappingVersionId: taxonomy.id, datasetDigest: 'b'.repeat(64), kind: 'REVENUE',
      benchmarkAmount: Decimal6.from('2000000'), normalization: [], rawPlanningMateriality: Decimal6.from('20000'),
      planningMateriality: Decimal6.from('20000'), ratePercent: Decimal6.from('1'),
      performancePercent: Decimal6.from('75'), trivialPercent: Decimal6.from('5'),
    });
    await db.materialityAssessment.create({
      data: {
        ...scope, publicationId: publication.id, taxonomyVersionId: taxonomy.id, benchmarkKind: 'REVENUE',
        sourceLineCount: 1, currency: 'QAR', benchmarkAmount: '2000000.000000', planningMateriality: '20000.000000',
        tolerableError: '15000.000000', sadThreshold: '1000.000000', ratePercent: '1.000000',
        performancePercent: '75.000000', trivialPercent: '5.000000', calculatedAt: new Date(Date.now() - 10_000),
        rawPlanningMateriality: '20000', policyVersion: materialityPolicyVersion, inputHash: approvedMatInputHash,
        status: 'APPROVED', calculatedBy: reviewerId, approvedBy: partnerId, approvedAt: new Date(Date.now() - 5_000),
      },
    });
    const { createProgressHttpApp } = await import('../apps/api/tests/progress-http-fixture.js');
    const headers = async (user: string) => {
      const { sessionToken } = await server.createStaffSession(user);
      const token = server.staffXsrfToken(sessionToken);
      return { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + token, 'x-xsrf-token': token, 'content-type': 'application/json' };
    };
    const runBrowser = async (journey: string, origin: string) => {
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
          env: { ...process.env, PLAN_ACTION: journey, PLAN_RENEWAL_ORIGIN: origin, PLAN_RENEWAL_ID: engagementId }, stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Plan renewal browser verification failed')));
      });
    };
    const pinnedVersions: { versionId: string; digest: string; procedures: number }[] = [];
    {
      const http = await createProgressHttpApp(true);
      try {
        if (browser) await runBrowser('procedure-adopt', http.origin);
        else await server.adoptAuditWorkprogram(partnerId, engagementId);
        assert.equal(await db.auditWorkprogramProcedure.count({ where: scope }), 165);
        const maker = randomUUID();
        await db.user.create({ data: { id: maker, email: 'library-maker@derive.test', role: 'APPROVER' } });
        await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: maker, grade: 'ENGAGEMENT_PARTNER',
          effectiveFrom: new Date('2020-01-01'), assignedBy: partnerId } });
        await db.roleGrant.createMany({ data: [maker, partnerId].flatMap(userId =>
          ['NATIVE_CONTROLLED_LIBRARY_READ', 'NATIVE_CONTROLLED_LIBRARY_MANAGE'].map(capability =>
            ({ firmId, userId, capability, grantedAt: past, grantedBy: partnerId, reason: 'Synthetic library fixture' }))) });
        const sourceWording = 'Compare the fictional permit reference to the register.';
        const manifestText = JSON.stringify([{ sectionNumber: 1, sectionTitle: 'Local regulation', ordinal: 1,
          sourceProcedureId: 'LOCAL-PERMIT', sourceWording }, ...Array.from({ length: browser ? 1 : 101 }, (_, index) => ({
          sectionNumber: 2, sectionTitle: 'Local filings', ordinal: index + 1,
          sourceProcedureId: 'LOCAL-FILING-' + (index + 1), sourceWording: 'Inspect the fictional filing register.',
        }))]);
        const [{ digest }] = await db.$queryRaw<{ digest: string }[]>`SELECT public.native_ctl_catalogue_digest(${manifestText}::jsonb) AS digest`;
        const sourceHash = sha256(manifestText);
        await db.nativeControlledCataloguePolicy.create({ data: { id: randomUUID(), firmId,
          programCode: 'NATIVE-INDEPENDENT-PERMITS', reference: 'synthetic-permits', sourceHash, contentDigest: digest,
          effectiveFrom: past, validUntil: new Date(Date.now() + 86400000), manifestText,
          authorizedByUserId: maker, reviewedByUserId: partnerId } });
        const library = '/api/ui/audit/library';
        const work = '/api/ui/engagements/' + engagementId + '/workprogram';
        const send = async (url: string, user: string, body?: object) => fetch(http.origin + url, {
          headers: await headers(user), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        });
        const prepared = await send(library + '/versions/prepare', maker, { sourceHash, version: 'permits-1', reviewed: true, commandId: randomUUID() });
        assert.equal(prepared.status, 200);
        const versionId = (await prepared.json()).value.programVersionId;
        const sectionPath = library + '/' + versionId + '/sections/1';
        const section = await send(sectionPath, partnerId);
        assert.equal(section.status, 200);
        const rowId = (await section.json()).items[0].procedureId;
        const source = { versionId, rowId, section: 1, page: 1, digest, reviewed: true };
        const adopted = await db.auditWorkprogramAdoption.findFirstOrThrow({ where: scope });
        const link = (user: string, patch = {}, count = 165) => send(work + '/procedures/ad-hoc', user, {
          areaCode: 'WF-01', procedureCode: count === 165 ? 'ADHOC-LICENCE-01' : 'ADHOC-REVOKED',
          title: 'Inspect the regulatory licence', duePhase: 'PLANNING_APPROVAL',
          addition: { adoptionId: adopted.id, procedureCount: count, assertion: 'Compliance',
            reason: 'The new branch requires separate clearance.', source: { ...source, ...patch } },
        });
        assert.equal((await link(partnerId)).status, 409, 'draft reference denied');
        const publish = await send(library + '/versions/' + versionId + '/publish', partnerId, {
          expectedContentDigest: digest, publicationReviewReference: 'Permits independent review', reviewed: true, commandId: randomUUID(),
        });
        assert.equal(publish.status, 200);
        assert.equal((await link(reviewerId)).status, 403, 'engagement permission alone cannot reuse firm material');
        for (const patch of [{ rowId: randomUUID() }, { digest: '0'.repeat(64) }, { versionId: randomUUID() }, { page: 2 }])
          assert.equal((await link(partnerId, patch)).status, 409);
        assert.equal((await link(partnerId, { reviewed: false })).status, 400);
        assert.equal(await db.auditWorkprogramProcedure.count({ where: scope }), 165);
        if (browser) await runBrowser('procedure-add', http.origin);
        else assert.equal((await link(partnerId)).status, 200);
        assert.equal(await db.auditWorkprogramProcedure.count({ where: { ...scope, isAdHoc: false } }), 165);
        const extra = await db.auditWorkprogramProcedure.findFirstOrThrow({ where: { ...scope, procedureCode: 'ADHOC-LICENCE-01' } });
        assert.deepEqual([extra.isAdHoc, extra.ordinal, extra.createdByUserId, extra.assertion], [true, 166, partnerId, 'Compliance']);
        assert.deepEqual([extra.libraryVersionId, extra.libraryRowId, extra.libraryDigest], [versionId, rowId, digest]);
        const directInsert = (libraryPage: number) => db.auditWorkprogramProcedure.create({
          data: { ...extra, id: randomUUID(), procedureCode: 'ADHOC-BAD-PIN', ordinal: 167, libraryPage },
        });
        await assert.rejects(directInsert(2), /Current published template required/);
        const audit = await db.auditEvent.findFirstOrThrow({ where: { engagementId, action: 'AUDIT_WORKPROGRAM_ADHOC_ADDED' } });
        assert.deepEqual((audit.payload as { libraryReference: unknown }).libraryReference, source);
        assert.ok(!JSON.stringify(audit.payload).includes(sourceWording));
        // A whole published revision is supplementary. All rows must be reviewed
        // in programme order with separate engagement instructions.
        const second = await send(library + '/versions/prepare', maker, {
          sourceHash, version: 'permits-2', reviewed: true, commandId: randomUUID(),
        });
        assert.equal(second.status, 200);
        const secondId = (await second.json()).value.programVersionId;
        // Exercise a page boundary in PostgreSQL and a short two-section journey in Chromium.
        const templateRows: { rowId: string; title: string; areaCode: string; assertion: string; duePhase: string }[] = [];
        for (const [sectionNumber, page] of (browser ? [[1, 1], [2, 1]] : [[1, 1], [2, 1], [2, 2]])) {
          const response = await send(library + '/' + secondId + '/sections/' + sectionNumber + '?page=' + page, partnerId);
          assert.equal(response.status, 200);
          for (const item of (await response.json()).items as { procedureId: string }[]) {
            templateRows.push({ rowId: item.procedureId, title: 'Check local filing ' + (templateRows.length + 1),
              areaCode: 'WF-20', assertion: 'Completeness', duePhase: 'POST_SIGNING_BEFORE_RELEASE' });
          }
        }
        assert.equal(templateRows.length, browser ? 2 : 102);
        const total = 166 + templateRows.length;
        pinnedVersions.push({ versionId, digest, procedures: 1 }, { versionId: secondId, digest, procedures: templateRows.length });
        const template = { version: 'permits-2', versionId: secondId, digest, rows: templateRows, reason: 'Local filing requirements apply.' };
        const apply = (user: string, patch = {}, count = 166, reviewed = true) => send(work + '/adopt', user, {
          adoptionId: adopted.id, procedureCount: count, reviewed, firmTemplate: { ...template, ...patch },
        });
        assert.equal((await apply(partnerId)).status, 409, 'a draft cannot be applied');
        assert.equal((await send(library + '/versions/' + secondId + '/publish', partnerId, {
          expectedContentDigest: digest, publicationReviewReference: 'Review second edition', reviewed: true, commandId: randomUUID(),
        })).status, 200);
        assert.equal((await apply(preparerId)).status, 403);
        assert.equal((await apply(reviewerId)).status, 403);
        assert.equal((await apply(partnerId, {}, 166, false)).status, 400);
        assert.equal((await apply(partnerId, {}, 165)).status, 409);
        for (const patch of [{ rows: templateRows.slice(1) }, { rows: [...templateRows].reverse() },
          { rows: [...templateRows.slice(0, -1), templateRows[0]] }, { versionId }, { digest: 'b'.repeat(64) }])
          assert.equal((await apply(partnerId, patch)).status, 409);
        assert.equal(await db.auditWorkprogramProcedure.count({ where: scope }), 166);
        const { procedurePlanDigest } = await import('../packages/server/src/modules/fieldwork/public.js');
        const beforeTemplate = await procedurePlanDigest(db, scope);
        if (browser) await runBrowser('procedure-template', http.origin);
        else {
          const concurrent = await Promise.all([apply(partnerId), apply(partnerId)]);
          assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
        }
        assert.notEqual(await procedurePlanDigest(db, scope), beforeTemplate);
        assert.equal((await apply(partnerId, {}, total)).status, 409, 'repeat application cannot duplicate the template');
        const added = await db.auditWorkprogramProcedure.findMany({ where: { ...scope, libraryVersionId: secondId }, orderBy: { ordinal: 'asc' } });
        assert.deepEqual(added.map(p => [p.libraryRowId, p.librarySection, p.libraryPage, p.libraryDigest, p.title, p.additionReason]),
          templateRows.map((r, i) => [r.rowId, i === 0 ? 1 : 2, i > 100 ? 2 : 1, digest, r.title, template.reason]));
        const receipts = await db.auditEvent.findMany({ where: { engagementId, action: 'AUDIT_WORKPROGRAM_FIRM_TEMPLATE_ADDED' } });
        assert.equal(receipts.length, 1);
        assert.ok(!JSON.stringify([added, receipts]).includes(sourceWording));
        await db.roleGrant.updateMany({ where: { firmId, userId: partnerId, capability: 'NATIVE_CONTROLLED_LIBRARY_READ' },
          data: { revokedAt: new Date(), revokedBy: maker } });
        await assert.rejects(directInsert(1), /Current published template required/);
        assert.equal(await db.auditWorkprogramProcedure.count({ where: scope }), total);
        assert.equal((await link(partnerId, {}, total)).status, 403);
        assert.equal((await send(sectionPath, partnerId)).status, 403);
        assert.equal((await apply(partnerId, {}, total)).status, 403);
        const savedStep = await send(work + '/procedures/' + added.at(-1)!.procedureCode, partnerId);
        assert.equal(savedStep.status, 200);
        const linked = await savedStep.json();
        assert.equal(linked.libraryReference.rowId, templateRows.at(-1)!.rowId);
        assert.ok(!JSON.stringify(linked).includes('Inspect the fictional filing register.'));
        const retained = await send(work + '/procedures/ADHOC-LICENCE-01', partnerId);
        assert.equal(retained.status, 200);
        const detail = await retained.json();
        assert.equal(detail.libraryReference.rowId, rowId);
        assert.ok(!JSON.stringify(detail).includes(sourceWording));
        if (browser) {
          await runBrowser('procedure-exclude', http.origin);
          await runBrowser('procedure-restore', http.origin);
          const strategy = await db.auditWorkprogramProcedureEvent.findMany({
            where: { ...scope, procedure: { procedureCode: 'WF-01-09' } }, orderBy: { revision: 'asc' },
          });
          assert.deepEqual(strategy.map(e => [e.revision, e.eventKind, e.status, e.actorUserId, e.rationale]), [
            [1, 'SET_APPLICABILITY', 'NOT_APPLICABLE', partnerId, 'Covered by the group strategy memorandum'],
            [2, 'SET_APPLICABILITY', 'OPEN', partnerId, 'Separate strategy required by the revised scope'],
          ]);
          await runBrowser('procedure-submit', http.origin);
          await server.reviewProcedureWork(reviewerId, engagementId, 'WF-01-01', {
            decision: 'RETURN', rationale: 'Add the register cross-reference',
          });
          await runBrowser('procedure-correct', http.origin);
          await server.reviewProcedureWork(reviewerId, engagementId, 'WF-01-01', {
            decision: 'ACCEPT', rationale: 'Cross-reference verified',
          });
          await server.submitProcedureWork(preparerId, engagementId, 'WF-01-02', {
            workPerformed: 'Checked supporting documentation', evidenceReferences: ['WP-102'], conclusion: 'Agrees to register',
          });
          await runBrowser('procedure-return', http.origin);
          await server.submitProcedureWork(preparerId, engagementId, 'WF-01-02', {
            workPerformed: 'Checked corrected supporting documentation', evidenceReferences: ['WP-102-A'], conclusion: 'Agrees to register',
          });
          await runBrowser('procedure-accept', http.origin);
          for (const code of ['WF-01-01', 'WF-01-02']) {
            const events = await db.auditWorkprogramProcedureEvent.findMany({
              where: { ...scope, procedure: { procedureCode: code } }, orderBy: { revision: 'asc' },
            });
            assert.deepEqual(events.map(e => e.status), ['SUBMITTED', 'RETURNED', 'SUBMITTED', 'REVIEWED']);
            assert.equal(events[3]!.actorUserId, code === 'WF-01-01' ? reviewerId : partnerId);
          }
        }
      } finally { await http.app.close(); }
    }
    await driveWorkprogram(server, { engagementId, preparerId: reviewerId, reviewerId: partnerId, through: 'PLANNING_APPROVAL' });
    {
      const addedEvents = await db.auditWorkprogramProcedureEvent.findMany({
        where: { ...scope, procedure: { procedureCode: 'ADHOC-LICENCE-01' } }, orderBy: { revision: 'asc' },
      });
      assert.deepEqual(addedEvents.map(e => [e.status, e.actorUserId]), [['SUBMITTED', reviewerId], ['REVIEWED', partnerId]]);
    }
    const approveThroughWorkspace = async (initial: boolean, staleDigest: string, currentDigest?: string) => {
      const http = await createProgressHttpApp(true);
      const action = initial ? 'approval' : 'renewal';
      try {
        const planUrl = http.origin + '/api/ui/engagements/' + engagementId + '/audit-plan';
        const partner = await headers(partnerId);
        const reviewer = await headers(reviewerId);
        const readPlan = async (auth: typeof partner) => {
          const response = await fetch(planUrl, { headers: auth });
          assert.equal(response.status, 200);
          assert.equal(response.headers.get('cache-control'), 'no-store');
          const payload = await response.json();
          assert.equal(payload[initial ? 'renewal' : 'initialApproval'], undefined);
          return payload[initial ? 'initialApproval' : 'renewal'];
        };
        assert.equal(await readPlan(reviewer), undefined);
        if (initial) {
          assert.equal(await readPlan(partner), undefined, 'missing team and milestones');
          assert.equal((await (await fetch(planUrl, { headers: partner })).json()).milestonePlan, null);
          const gate = (await server.lifecycleGates(engagementId, partnerId)).commands.find(g => g.command === 'START_FIELDWORK');
          await assert.rejects(applyLifecycleCommand(engagementId, partnerId, {
            command: 'START_FIELDWORK', expectedVersion: version, expectedPlanDigest: gate?.planDigest, idempotencyKey: randomUUID(),
          }), /PLANNING_APPROVAL_MISSING/);
          assert.equal(gate?.ready, false);
          assert.equal(gate?.planDigest, undefined);
          const incomplete = await fetch(planUrl + '/approval', { headers: partner, method: 'POST', body: JSON.stringify({
            expectedVersion: version, expectedPlanDigest: staleDigest, reviewed: true, reason: 'Missing team', idempotencyKey: randomUUID(),
          }) });
          assert.equal(incomplete.status, 409);
          for (const [userId, grade, staffingLevel, membershipRole] of [
            [reviewerId, 'AUDIT_MANAGER', 'AUDIT_MANAGER', 'REVIEWER'], [preparerId, 'AUDIT_ASSOCIATE', 'STAFF_ASSOCIATE', 'PREPARER'],
          ] as const) {
            await db.practiceStaffGradeAssignment.create({ data: { firmId, userId, grade, effectiveFrom: past, assignedBy: partnerId } });
            await db.engagementStaffAssignment.create({ data: { id: randomUUID(), ...scope, userId, staffingLevel, membershipRole,
              assignedAt: past, assignedByUserId: partnerId } });
          }
          assert.equal(await readPlan(partner), undefined, 'a saved schedule is still required');
          await db.engagementMilestonePlan.create({ data: { ...scope, id: randomUUID(), revision: 1n, periodEnd: new Date('2026-12-31'),
            statutoryFilingCutoff: new Date('2027-04-30'), fieldworkStartDate: new Date('2027-01-12'),
            draftReportDate: new Date('2027-02-10'), finalReportDate: new Date('2027-03-01'), archiveDeadlineDate: new Date('2027-04-30'),
            warnings: [], scheduledByUserId: partnerId, scheduledAt: new Date() } });
        }
        const preview = await readPlan(partner);
        if (initial) {
          const saved = (await (await fetch(planUrl, { headers: partner })).json()).milestonePlan;
          assert.equal(saved?.revision, 1);
          assert.equal(saved.draftReportDate, '2027-02-10');
          assert.equal(saved.statutoryFilingCutoff, '2027-04-30');
        }
        const program = (initial ? preview : preview.currentPlan).workprogram;
        const adopted = await db.auditWorkprogramAdoption.findFirstOrThrow({ where: scope, orderBy: { version: 'desc' } });
        assert.deepEqual(program, {
          catalogCode: adopted.catalogCode, catalogVersion: adopted.catalogVersion, catalogSha256: adopted.catalogSha256,
          adoptionVersion: adopted.version, total: await db.auditWorkprogramProcedure.count({ where: { ...scope, adoptionId: adopted.id } }),
          libraries: pinnedVersions,
        });
        assert.ok(!JSON.stringify(preview).includes('Inspect the fictional filing register.'));
        assert.equal(preview.currency, 'QAR');
        assert.equal(preview.balanceCurrency, 'QAR');
        assert.equal(preview.acceptedProposal, null, 'planning authority alone does not disclose commercial scope');
        assert.equal(preview.receiptedService, null, 'planning authority alone does not disclose the earlier service');
        const commercial = { userId: partnerId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: reviewerId, grantedAt: past };
        const limited = await db.roleGrant.create({ data: { ...commercial, clientId } });
        const restricted = await readPlan(partner);
        assert.equal(restricted.acceptedProposal, null, 'client grant is insufficient');
        assert.equal(restricted.receiptedService, null);
        await db.roleGrant.update({ where: { id: limited.id }, data: { revokedAt: new Date(), revokedBy: reviewerId } });
        const full = await db.roleGrant.create({ data: commercial });
        const permitted = await readPlan(partner);
        const issued = await db.engagementLetterRecord.findFirstOrThrow({ where: { ...scope, proposalId } });
        assert.deepEqual(permitted.receiptedService, { service: acceptedService, issuedAt: issued.issuedAt.toISOString() });
        assert.equal(permitted.expectedPlanDigest, preview.expectedPlanDigest, 'authority changes visibility only');
        if (initial) {
          await assert.rejects(applyLifecycleCommand(engagementId, partnerId, {
            command: 'START_FIELDWORK', expectedVersion: version, idempotencyKey: randomUUID(),
          }), /Planning inputs changed/);
          assert.equal(preview.reportingProfile, null);
          assert.equal(preview.mandate, 'RECEIPTED_PROPOSAL');
          assert.equal(preview.reviewedProcedures, 10);
          assert.equal(preview.team.length, 3);
          assert.equal(preview.filingCutoff, '2027-04-30');
        } else {
          assert.deepEqual(permitted.acceptedProposal, { revision: '1', serviceProfileId: 'standard', scope: 'FY2026 FSA',
            deliverables: 'Audit report', exclusions: 'None', timeline: '', dependencies: 'TB & GL',
            letter: { documentId: letterDocId, letterSha256: letterSha, amended: false, authorizedAt: t3.toISOString(),
              dispatchedAt: t3.toISOString(), dispatchChannel: 'EMAIL', acceptedAt: t4.toISOString(), acceptanceChannel: 'EMAIL' } });
          const download = http.origin + '/api/commercial/documents/' + permitted.acceptedProposal.letter.documentId + '/download';
          const bytes = await fetch(download, { headers: partner });
          assert.equal(bytes.status, 200);
          assert.equal(bytes.headers.get('cache-control'), 'no-store');
          assert.equal(sha256(Buffer.from(await bytes.arrayBuffer())), letterSha);
          await db.roleGrant.update({ where: { id: full.id }, data: { revokedAt: new Date(), revokedBy: reviewerId } });
          const revoked = await readPlan(partner);
          assert.equal(revoked.acceptedProposal, null, 'revocation removes scope from the next read');
          assert.equal(revoked.receiptedService, null);
          assert.equal((await fetch(download, { headers: partner })).status, 403, 'a copied link cannot outlive authority');
          assert.deepEqual(preview.sections, ['scope', 'reporting', 'terms', 'materiality']);
          assert.equal(preview.serviceProfileId, 'Revised annual audit');
          assert.equal(preview.currentPlan.team.length, 3);
          assert.equal(preview.currentPlan.reviewedProcedures, 10);
          assert.equal(preview.currentPlan.filingCutoff, '2027-04-30');
          assert.equal(preview.reportingProfile.id, nextProfile);
          assert.equal(preview.reportingProfile.edition, '2026 revised');
          assert.ok(!JSON.stringify(preview).includes('Synthetic review reference'));
          assert.deepEqual(preview.previousScope, { currency: 'QAR', serviceProfileId: null, periodStart: '2026-01-01', periodEnd: '2026-12-31' });
          assert.equal(preview.expectedPlanDigest, currentDigest);
        }
        const body = { expectedVersion: preview.expectedVersion, expectedPlanDigest: preview.expectedPlanDigest,
          reason: initial ? 'Reviewed initial assignment and work' : 'Reviewed replacement thresholds and accepted letter for this audit period', reviewed: true, idempotencyKey: randomUUID() };
        if (initial) {
          // A newer inconsistent activation must not inherit an earlier valid review, even without a reporting profile.
          const discard = new Error('discard inconsistent portal references');
          await assert.rejects(db.$transaction(async tx => {
            const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
            const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
            const portal = await tx.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'ACTIVATE_PORTAL' } });
            let sequence = current.version;
            for (const key of ['advanceReceiptId', 'advanceInvoiceId', 'key2ClearanceId', 'advanceProposalId', 'key1ProposalId']) {
              await tx.engagementTransition.create({ data: { ...portal, id: randomUUID(), version: ++sequence,
                evidence: { ...portal.evidence as Record<string, string>, [key]: randomUUID() } } });
              const gate = await evaluateEvidence(tx, current, 'START_FIELDWORK', partnerId);
              assert.equal(gate.unmet[0]?.code, 'CLIENT_ACCEPTANCE_STALE', key);
              assert.equal(gate.planDigest, undefined);
              assert.equal(gate.initialReview, undefined);
            }
            const idempotencyKey = randomUUID();
            await assert.rejects(applyLifecycleCommand(engagementId, partnerId, {
              command: 'START_FIELDWORK', expectedVersion: body.expectedVersion, expectedPlanDigest: body.expectedPlanDigest,
              reason: body.reason, idempotencyKey,
            }, new server.UnitOfWork(tx)), /CLIENT_ACCEPTANCE_STALE/);
            assert.equal(await tx.commandReceipt.count({ where: { key: idempotencyKey } }), 0);
            assert.equal(await tx.engagementTransition.count({ where: { engagementId, command: 'START_FIELDWORK' } }), 0);
            throw discard;
          }, { timeout: 20000 }), error => error === discard);
        }
        const post = (auth: Record<string, string>, changes = {}) => fetch(planUrl + '/' + action, {
          headers: auth, method: 'POST', body: JSON.stringify({ ...body, ...changes }),
        });
        assert.equal((await post({ cookie: partner.cookie, 'content-type': 'application/json' })).status, 403);
        assert.equal((await post(reviewer)).status, 403);
        assert.equal((await post(partner, { reviewed: false })).status, 400);
        assert.equal((await post(partner, { expectedPlanDigest: staleDigest })).status, 409);
        if (initial && !browser) {
          await db.roleGrant.update({ where: { id: full.id }, data: { revokedAt: new Date(), revokedBy: reviewerId } });
          assert.equal((await readPlan(partner)).receiptedService, null);
        }
        if (browser) {
          await runBrowser(action, http.origin);
          if (initial) await db.roleGrant.update({ where: { id: full.id }, data: { revokedAt: new Date(), revokedBy: reviewerId } });
        } else {
          const response = await post(partner);
          assert.equal(response.status, 200);
          const renewed = await response.json();
          assert.deepEqual(renewed, { state: 'FIELDWORK_EXECUTION', version: version + 1 });
          assert.deepEqual(await (await post(partner)).json(), renewed);
          if (initial) {
            const discardRevocation = new Error('discard revoked Partner assignment');
            await assert.rejects(db.$transaction(async tx => {
              await tx.engagementStaffAssignment.update({ where: { id: partnerAssignmentId },
                data: { revokedAt: new Date(), revokedByUserId: reviewerId } });
              await assert.rejects(applyLifecycleCommand(engagementId, partnerId, {
                command: 'START_FIELDWORK', expectedVersion: body.expectedVersion, expectedPlanDigest: body.expectedPlanDigest,
                reason: body.reason, idempotencyKey: body.idempotencyKey,
              }, new server.UnitOfWork(tx)), /effective engagement Partner/);
              throw discardRevocation;
            }), error => error === discardRevocation);
          }
        }
        assert.equal(await readPlan(partner), undefined);
        version += 1;
        const url = planUrl + '/reporting-profile';
        const load = async (auth: typeof partner) => {
          const response = await fetch(url, { headers: auth });
          assert.equal(response.status, 200);
          assert.equal(response.headers.get('cache-control'), 'no-store');
          const view = await response.json();
          assert.equal(view.engagementId, engagementId);
          assert.ok(!JSON.stringify(view).includes('Synthetic review reference'));
          return view;
        };
        const save = (auth: Record<string, string>, expectedDigest: string, input: object) => fetch(url, {
          method: 'POST', headers: auth, body: JSON.stringify({ expectedDigest, confirmed: true, ...input }),
        });
        if (initial) {
          const first = await load(reviewer);
          assert.equal(first.profile, null);
          const discardIncomplete = new Error('discard incomplete portal evidence');
          await assert.rejects(db.$transaction(async tx => {
            const { evaluateEvidence, requireCurrentCompletionPlan } = await import('../packages/server/src/modules/governance/lifecycle.js');
            const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
            const portal = await tx.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'ACTIVATE_PORTAL' } });
            await tx.engagementTransition.create({ data: { ...portal, id: randomUUID(), version: current.version + 1, evidence: {} } });
            for (const [command, actor] of [['REAPPROVE_PLAN', partnerId], ['SUBMIT_FOR_REVIEW', preparerId],
              ['APPROVE_MANAGER_REVIEW', reviewerId]] as const) {
              const gate = await evaluateEvidence(tx, current, command, actor);
              assert.equal(gate.unmet[0]?.code, 'CLIENT_ACCEPTANCE_STALE', command);
              assert.equal(gate.planDigest, undefined);
              assert.equal(gate.submissionReview, undefined);
            }
            await assert.rejects(requireCurrentCompletionPlan(tx, current, partnerId), /PLANNING_IMPACT_REVIEW_REQUIRED/);
            throw discardIncomplete;
          }, { timeout: 20000 }), error => error === discardIncomplete);
          const draft = { action: 'CREATE', framework: 'Earlier audit', edition: '2026', periodRule: 'Annual',
            accountingMethod: 'Accrual', reviewHierarchy: 'Manager and Partner', templateFamily: 'Annual report' };
          await db.engagement.update({ where: { id: engagementId }, data: { currency: 'USD' } });
          try {
            const gates = (await server.lifecycleGates(engagementId, partnerId)).commands;
            const impact = gates.find(g => g.command === 'REAPPROVE_PLAN');
            assert.deepEqual(impact?.changedPlanSections, ['scope'], 'currency change requires scope review');
            const changed = await (await fetch(planUrl, { headers: partner })).json();
            assert.equal(changed.renewal.previousScope.currency, 'QAR');
            assert.equal(changed.renewal.currency, 'USD');
            assert.equal(changed.renewal.balanceCurrency, 'QAR');
            const discardRenewal = new Error('discard temporary currency renewal');
            await assert.rejects(db.$transaction(async tx => {
              const request = { command: 'REAPPROVE_PLAN' as const, expectedVersion: changed.renewal.expectedVersion,
                expectedPlanDigest: changed.renewal.expectedPlanDigest, reason: 'Reviewed trial balance and currency change',
                idempotencyKey: randomUUID() };
              const unit = new server.UnitOfWork(tx);
              await tx.engagement.update({ where: { id: engagementId }, data: { currency: 'EUR' } });
              await assert.rejects(applyLifecycleCommand(engagementId, partnerId, request, unit), /Planning inputs changed/);
              await tx.engagement.update({ where: { id: engagementId }, data: { currency: 'USD' } });
              await applyLifecycleCommand(engagementId, partnerId, request, unit);
              const transition = await tx.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'REAPPROVE_PLAN' } });
              assert.equal((transition.evidence as { planningApproval: { currency: string } }).planningApproval.currency, 'USD');
              throw discardRenewal;
            }, { timeout: 20000 }), error => error === discardRenewal);
            if (browser) await runBrowser('currency', http.origin);
            const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
            const current = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
            const submission = await evaluateEvidence(db, current, 'SUBMIT_FOR_REVIEW', preparerId);
            assert.equal(submission.unmet[0]?.code, 'PLANNING_IMPACT_REVIEW_REQUIRED');
            assert.equal((await save(reviewer, first.expectedDigest, draft)).status, 409);
          } finally {
            await db.engagement.update({ where: { id: engagementId }, data: { currency: 'QAR' } });
          }
          assert.equal((await save(reviewer, first.expectedDigest, draft)).status, 200);
          const legacy = await db.auditReportingProfile.findFirstOrThrow({ where: scope });
          assert.equal(legacy.activationId, null);
          assert.equal(legacy.issuedLetterId, (await db.engagementLetterRecord.findFirstOrThrow({ where: scope })).id);
          await assert.rejects(db.auditReportingProfile.create({ data: { ...legacy, id: randomUUID(), revision: 2,
            issuedLetterId: randomUUID() } }), { code: 'P2003' });
          await assert.rejects(db.auditReportingProfile.create({ data: { ...legacy, id: randomUUID(), revision: 2,
            issuedLetterId: null } }), /audit_profile_one_source/);
          const approve = { action: 'RECORD_APPROVAL', evidenceReference: 'Synthetic review reference' };
          assert.equal((await save(reviewer, (await load(reviewer)).expectedDigest, approve)).status, 409);
          assert.equal(await readPlan(partner), undefined);
          assert.equal((await save(partner, (await load(partner)).expectedDigest, approve)).status, 200);
          const changed = await (await fetch(planUrl, { headers: partner })).json();
          assert.equal(changed.initialApproval, undefined);
          assert.equal(changed.renewal.reportingProfile.id, legacy.id);
          assert.deepEqual(changed.renewal.sections, ['reporting']);
          const discard = new Error('discard mismatched activation evidence');
          await assert.rejects(db.$transaction(async tx => {
            const portal = await tx.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'ACTIVATE_PORTAL' } });
            await tx.engagementTransition.create({ data: { ...portal, id: randomUUID(), version: version + 1,
              evidence: { ...portal.evidence as Record<string, string>, advanceReceiptId: randomUUID() } } });
            const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
            const invalid = await evaluateEvidence(tx, await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } }),
              'REAPPROVE_PLAN', partnerId);
            assert.deepEqual(invalid.reportingBlocker, { revision: 1, reason: 'SCOPE_MISMATCH' });
            assert.equal(invalid.planDigest, undefined);
            throw discard;
          }), error => error === discard);
        } else {
          // Revision 4 is replaced before it earns independent approval. Compare to 3.
          const preparer = await headers(preparerId);
          assert.equal((await fetch(url, { headers: preparer })).status, 403);
          assert.equal((await fetch(url.replace(engagementId, randomUUID()), { headers: partner })).status, 403);
          const before = await load(partner);
          assert.equal(before.profile.status, 'REVIEWED');
          const draft = { action: 'CREATE', framework: profile.framework, edition: 'Unapproved draft', periodRule: profile.periodRule,
            accountingMethod: profile.accountingMethod, reviewHierarchy: profile.reviewHierarchy, templateFamily: profile.templateFamily };
          assert.equal((await save(preparer, before.expectedDigest, draft)).status, 403);
          assert.equal((await save({ cookie: partner.cookie, 'content-type': 'application/json' }, before.expectedDigest, draft)).status, 403);
          assert.equal((await save(partner, before.expectedDigest, { ...draft, confirmed: false })).status, 400);
          assert.equal((await save(partner, before.expectedDigest, { ...draft, edition: before.profile.edition })).status, 409);
          assert.equal((await save(reviewer, before.expectedDigest, draft)).status, 409);
          if (browser) await runBrowser('profile-create', http.origin);
          else assert.equal((await save(partner, before.expectedDigest, draft)).status, 200);
          assert.equal((await save(partner, before.expectedDigest, draft)).status, 409);
          const own = await load(partner);
          assert.equal(own.profile.status, 'AWAITING_OTHER_REVIEWER');
          const approve = { action: 'RECORD_APPROVAL', evidenceReference: 'Synthetic review reference' };
          assert.equal((await save(partner, own.expectedDigest, approve)).status, 409);
          const blocked = await (await fetch(planUrl, { headers: partner })).json();
          assert.deepEqual(blocked.reportingBlocker, { revision: 4, reason: 'INDEPENDENT_REVIEW' });
          assert.equal(blocked.renewal, undefined);
          assert.ok(!JSON.stringify(blocked).includes('Unapproved draft'));
          assert.equal((await (await fetch(planUrl, { headers: reviewer })).json()).reportingBlocker, undefined);
          assert.equal((await post(partner, { expectedVersion: version, idempotencyKey: randomUUID() })).status, 409);
          if (browser) await runBrowser('profile-pending', http.origin);
          const pending = await load(reviewer);
          assert.equal(pending.profile.status, 'REVIEW_REQUIRED');
          const revised = { ...draft, edition: '2026 final', templateFamily: 'Updated annual audit' };
          assert.equal((await save(reviewer, pending.expectedDigest, revised)).status, 200);
          assert.equal((await save(reviewer, pending.expectedDigest, approve)).status, 409);
          const current = await load(partner);
          assert.equal(current.profile.revision, 5);
          assert.equal(current.profile.status, 'REVIEW_REQUIRED');
          for (const stage of ['RELEASED', 'LIVE_EVIDENCE', 'METHOD_OWNER_APPROVAL'])
            assert.equal((await save(partner, current.expectedDigest, { ...approve, stage })).status, 400);
          assert.equal((await save(partner, current.expectedDigest, { ...approve, evidenceReference: ' ' })).status, 400);
          const authorView = await load(reviewer);
          if (browser) await runBrowser('profile-accept', http.origin);
          else assert.equal((await save(partner, current.expectedDigest, approve)).status, 200);
          assert.equal((await save(partner, current.expectedDigest, approve)).status, 409);
          assert.equal((await save(reviewer, authorView.expectedDigest, draft)).status, 409);
          assert.equal((await load(partner)).profile.status, 'REVIEWED');
          const replacement = (await db.auditReportingProfile.findFirstOrThrow({ where: { ...scope, revision: 5 } })).id;
          const change = await readPlan(partner);
          assert.deepEqual(change.sections, ['reporting']);
          assert.deepEqual(change.previousReportingProfile, preview.reportingProfile);
          assert.equal(change.reportingProfile.id, replacement);
          assert.ok(!JSON.stringify(change).includes('Synthetic review reference'));
          assert.equal(await readPlan(reviewer), undefined);
          if (browser) await runBrowser('profile-change', http.origin);
          else assert.equal((await post(partner, { expectedVersion: version, expectedPlanDigest: change.expectedPlanDigest,
            idempotencyKey: randomUUID(), reason: 'Reviewed the revised edition and template family' })).status, 200);
          version += 1;
          assert.equal(await readPlan(partner), undefined);
        }
      } finally {
        await http.app.close();
      }
    };
    await approveThroughWorkspace(true, '0'.repeat(64));
    const started = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(started.storedState, 'FIELDWORK_EXECUTION');
    assert.equal(started.derivedState, 'FIELDWORK_EXECUTION');
    assert.equal(started.driftDetected, false);
    const starts = await db.engagementTransition.findMany({ where: { engagementId, command: 'START_FIELDWORK' } });
    assert.equal(starts.length, 1);
    assert.equal((starts[0]!.evidence as { partnerStaffAssignmentId: string }).partnerStaffAssignmentId, partnerAssignmentId);
    assert.equal((starts[0]!.evidence as { planningApproval: { currency: string } }).planningApproval.currency, 'QAR');
    const mandate = (starts[0]!.evidence as { planningApproval: { receiptedProposal: { proposalId: string; invoiceId: string } } }).planningApproval.receiptedProposal;
    assert.equal(mandate.proposalId, proposalId);
    assert.equal(mandate.invoiceId, advInvoice.id);

    const discardManagerChange = new Error('discard manager departure');
    await assert.rejects(db.$transaction(async tx => {
      const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
      await tx.engagementStaffAssignment.updateMany({ where: { ...scope, userId: reviewerId },
        data: { revokedAt: new Date(), revokedByUserId: partnerId } });
      const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
      for (const command of ['REAPPROVE_PLAN', 'SUBMIT_FOR_REVIEW'] as const) {
        const check = await evaluateEvidence(tx, current, command, command === 'REAPPROVE_PLAN' ? partnerId : preparerId);
        assert.equal(check.unmet[0]?.code, 'PLANNING_APPROVAL_MISSING');
        assert.equal(check.planDigest, undefined);
      }
      throw discardManagerChange;
    }, { timeout: 20000 }), error => error === discardManagerChange);

    // Post-approval invalidation check: an unapproved newer materiality assessment pulls derivedState back!
    const draftMat = await db.materialityAssessment.create({
      data: {
        ...scope, publicationId: publication.id, taxonomyVersionId: taxonomy.id, benchmarkKind: 'REVENUE',
        sourceLineCount: 1, currency: 'QAR', benchmarkAmount: '2000000.000000', planningMateriality: '20000.000000',
        tolerableError: '15000.000000', sadThreshold: '1000.000000', ratePercent: '1.000000',
        performancePercent: '75.000000', trivialPercent: '5.000000', calculatedAt: new Date(),
        rawPlanningMateriality: '20000', policyVersion: materialityPolicyVersion, inputHash: approvedMatInputHash,
        status: 'DRAFT', calculatedBy: reviewerId,
      },
    });
    const invalidated = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(invalidated.storedState, 'FIELDWORK_EXECUTION');
    assert.equal(invalidated.derivedState, 'PORTAL_ACTIVE_PLANNING');
    assert.equal(invalidated.driftDetected, true);
    await db.materialityAssessment.update({
      where: { id: draftMat.id },
      data: { status: 'APPROVED', approvedBy: partnerId, approvedAt: new Date() },
    });
    const restoredAfterReapproval = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(restoredAfterReapproval.derivedState, 'FIELDWORK_EXECUTION');
    assert.equal(restoredAfterReapproval.driftDetected, false);

    // Recalculating the same amount still creates a distinct decision. It must
    // not silently replace the Partner's versioned approval at submission.
    const reviewGate = async () => (await server.lifecycleGates(engagementId, partnerId)).commands.find(g => g.command === 'REAPPROVE_PLAN');
    const materialityChange = await reviewGate();
    assert.deepEqual(materialityChange?.changedPlanSections, ['reporting', 'materiality']);
    assert.ok(materialityChange?.planDigest);
    const renewal = { command: 'REAPPROVE_PLAN', expectedVersion: version, idempotencyKey: randomUUID(),
      reason: 'Reviewed replacement thresholds and accepted letter for this audit period' };
    const acceptanceDecisionId = randomUUID();
    const activationId = randomUUID();
    await db.clientAcceptanceDecision.create({
      data: {
        id: acceptanceDecisionId, ...scope, decision: 'Accepted', serviceRoute: 'FinancialStatementAudit',
        generation: BigInt(1), path: 'NEW_CLIENT', rationale: 'Accepted', evaluationTemplateVersion: 'CE-1.1',
        evaluationSnapshotDigest: 'c'.repeat(64), decidedByUserId: partnerId, decidedAt: past,
      },
    });
    await db.engagementActivation.create({
      data: {
        id: activationId, ...scope, actorId: partnerId, actorGeneration: '1', requestId: randomUUID(),
        requestHash: 'd'.repeat(64), reviewBasis: 'e'.repeat(64), acceptanceDecisionId, acceptancePath: 'NEW_CLIENT',
        clientGeneration: BigInt(1), engagementGeneration: 1, resultGeneration: 2, activatedAt: past, evidence: {},
      },
    });
    const { evaluateEvidence } = await import('../packages/server/src/modules/governance/lifecycle.js');
    const superseded = await db.$transaction(async tx => evaluateEvidence(tx,
      await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } }), 'REAPPROVE_PLAN', partnerId));
    assert.deepEqual(superseded.reportingBlocker, { revision: 1, reason: 'SCOPE_MISMATCH' });
    const profileActor = async (userId: string) => {
      const actor = await server.resolveStaffSession((await server.createStaffSession(userId)).sessionToken);
      assert.ok(actor);
      return actor;
    };
    const manager = await profileActor(reviewerId);
    const partnerActor = await profileActor(partnerId);
    const profile = { action: 'CREATE', expectedVersion: version, expectedRevision: 1,
      framework: 'Synthetic audit framework', edition: '2026', periodRule: 'Annual 2026',
      accountingMethod: 'Accrual', reviewHierarchy: 'Manager then Partner', templateFamily: 'Synthetic annual audit' };
    const record = server.recordAuditReportingProfile;
    const status = (expected: number) => (e: unknown) =>
      e instanceof Error && 'getStatus' in e && typeof e.getStatus === 'function' && e.getStatus() === expected;
    await assert.rejects(record(await profileActor(preparerId), engagementId, profile), status(403));
    await assert.rejects(record(manager, randomUUID(), profile), status(403));
    await assert.rejects(record(manager, engagementId, { ...profile, edition: ' ' }), status(400));
    await assert.rejects(record(manager, engagementId, { ...profile, expectedVersion: version - 1 }), status(409));
    const attempts = await Promise.allSettled([record(manager, engagementId, profile), record(manager, engagementId, profile)]);
    const success = attempts.find(r => r.status === 'fulfilled');
    const refused = attempts.find(r => r.status === 'rejected');
    assert.ok(success && refused && status(409)(refused.reason));
    const profileId = success.value;
    await assert.rejects(record(manager, engagementId, profile), status(409));
    const approval = { action: 'ACCEPT', profileId, stage: 'METHOD_OWNER_APPROVAL', evidenceReference: 'Synthetic review reference' };
    await assert.rejects(record(manager, engagementId, approval), status(409));
    await assert.rejects(record(manager, engagementId, { ...approval, stage: 'RELEASED' }), status(409));
    await assert.rejects(db.auditReportingDecision.create({ data: { profileId, stage: 'RELEASED',
      evidenceReference: 'Self-review', actorId: reviewerId } }), /independent approval/);
    await assert.rejects(record(partnerActor, engagementId, { ...approval, evidenceReference: '' }), status(400));
    assert.equal(await record(partnerActor, engagementId, approval), profileId);
    await assert.rejects(record(partnerActor, engagementId, approval), status(409));
    const saved = await db.auditReportingProfile.findUniqueOrThrow({ where: { id: profileId }, include: { decisions: true } });
    assert.deepEqual([saved.activationId, saved.currency, saved.revision, saved.creatorId, saved.decisions.length,
      saved.decisions[0]?.actorId], [activationId, 'QAR', 2, reviewerId, 1, partnerId]);
    const originalProfile = await db.auditReportingProfile.findUniqueOrThrow({ where: { id: profileId } });
    await assert.rejects(db.auditReportingProfile.create({ data: {
      ...originalProfile, id: randomUUID(), revision: 3, clientId: randomUUID(),
    } }), { code: 'P2003' });
    await assert.rejects(db.auditReportingProfile.update({ where: { id: profileId }, data: { edition: 'changed' } }), /append-only/);
    await assert.rejects(db.auditReportingDecision.delete({ where: { id: saved.decisions[0]!.id } }), /append-only/);
    // Missing accepted commercial engagement letter terms MUST pull derivedState back to PORTAL_ACTIVE_PLANNING.
    const missingTerms = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(missingTerms.storedState, 'FIELDWORK_EXECUTION');
    assert.equal(missingTerms.derivedState, 'PORTAL_ACTIVE_PLANNING');
    assert.equal(missingTerms.driftDetected, true);
    assert.ok(missingTerms.states.find((s) => s.state === 'PORTAL_ACTIVE_PLANNING')?.unmet.some((u) => u.code === 'CLIENT_ACCEPTANCE_STALE'));

    // Seed the genuine commercial Engagement Letter acceptance chain so all 11 states satisfy exit predicates simultaneously.
    const specimenPng = new Uint8Array(png(220, 64));
    const signatureSpecimenId = randomUUID();
    await db.signatureSpecimen.create({
      data: {
        id: signatureSpecimenId, firmId, userId: partnerId, pngContent: specimenPng, sha256: sha256(specimenPng),
        widthPixels: 220, heightPixels: 64, registeredAt: past,
      },
    });
    const sealPng = new Uint8Array(png(120, 120));
    const firmSealSpecimenId = randomUUID();
    await db.firmSealSpecimen.create({
      data: {
        id: firmSealSpecimenId, firmId, version: BigInt(1), pngContent: sealPng, sha256: sha256(sealPng),
        registeredByUserId: partnerId, registeredAt: past,
      },
    });
    const roundTrip = (at: Date) => `${at.toISOString().slice(0, 23)}0000+00:00`;
    const mdContactId = randomUUID();
    const mdRoutingId = randomUUID();
    const leadId = randomUUID();
    const opportunityId = randomUUID();
    const oppProposalId = randomUUID();
    const quotationId = randomUUID();
    const quotationDocId = randomUUID();
    const oppNotificationId = randomUUID();
    const letterDocId = randomUUID();
    const letterDispatchId = randomUUID();
    const t0 = new Date(Date.now() - 60_000);
    const t1 = new Date(Date.now() - 50_000);
    const t2 = new Date(Date.now() - 40_000);
    const t3 = new Date(Date.now() - 30_000);
    const t4 = new Date(Date.now() - 20_000);
    const t5 = new Date(Date.now() - 10_000);
    const quoteBytes = Buffer.from('%PDF-1.7\n% quotation\n%%EOF\n', 'ascii');
    const quoteSha = sha256(quoteBytes);
    const letterBytes = Buffer.from('%PDF-1.7\n% engagement letter\n%%EOF\n', 'ascii');
    const letterSha = sha256(letterBytes);

    await db.clientContact.create({
      data: {
        id: mdContactId, firmId, clientId, name: 'Managing Director', email: 'md@derive.test',
        role: 'MANAGING_DIRECTOR', isPrimary: true, clientPrimary: true, isActive: true, createdBy: partnerId, createdAt: t0,
      },
    });
    await db.clientContactRouting.create({
      data: {
        id: mdRoutingId, firmId, clientId, clientContactId: mdContactId, purpose: 'COMMERCIAL',
        isPrimaryForPurpose: true, createdBy: partnerId, createdAt: t0,
      },
    });
    await db.lead.create({
      data: { id: leadId, firmId, source: 'EMAIL', legalName: 'State Derivation Client WLL', createdBy: partnerId, createdAt: t0 },
    });
    await db.opportunity.create({
      data: {
        id: opportunityId, firmId, leadId, practiceClientId: clientId, serviceRoute: 'FinancialStatementAudit',
        entityScope: 'FY2026 Audit', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'),
        createdAt: t0,
      },
    });
    await db.opportunityProposal.create({
      data: {
        id: oppProposalId, firmId, opportunityId, practiceClientId: clientId, revision: BigInt(1),
        status: 'ACCEPTED', serviceProfileId: 'standard', scope: 'FY2026 FSA', exclusions: 'None',
        deliverables: 'Audit report', dependencies: 'TB & GL', fee: '50000.00', currency: 'QAR',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), createdAt: t0,
        sentAt: t1, sentOfferSha256: quoteSha, responseAt: t2, responseOfferSha256: quoteSha,
        respondentName: 'Managing Director', respondentEmail: 'md@derive.test',
        responseEvidenceReference: 'EMAIL-ACCEPT-001', responseChannel: 'EMAIL', responseReason: null,
      },
    });
    await db.quotationVersion.create({
      data: {
        id: quotationId, firmId, proposalId: oppProposalId, revision: BigInt(1), currency: 'QAR',
        lines: [{ role: 'Engagement Partner', activity: 'Audit', hours: '10', rate: '5000.00', amount: '50000.00' }],
        complexityFactor: '1', riskPremiumPercent: '0', discountPercent: '0', nonStandardTerms: false,
        baseAmount: '50000.00', complexityAmount: '0', riskPremiumAmount: '0', discountAmount: '0',
        fee: '50000.00', inputHash: '1'.repeat(64), status: 'APPROVED', requiredApprovals: [],
        createdByUserId: partnerId, createdAt: t0, approvedAt: t0,
      },
    });
    await db.commercialDocument.create({
      data: {
        id: quotationDocId, firmId, proposalId: oppProposalId, quotationVersionId: quotationId,
        kind: 'QUOTATION', templateVersion: 'v1', profileVersion: BigInt(1), fileName: 'quote.pdf',
        contentType: 'application/pdf', bytes: quoteBytes, sha256Hex: quoteSha, createdByUserId: partnerId, createdAt: t0,
      },
    });
    await db.commercialNotification.create({
      data: {
        id: oppNotificationId, firmId, kind: 'PROPOSAL', proposalId: oppProposalId, practiceClientId: clientId,
        quotationVersionId: quotationId, documentId: quotationDocId, offerSha256: quoteSha,
        recipientContactId: mdContactId, recipientRoutingId: mdRoutingId, recipientAuthorityBasis: 'CLIENT_COMMERCIAL_ROUTING',
        recipient: 'md@derive.test', subject: 'Proposal', body: 'Attached proposal', deliveryState: 'DELIVERED',
        createdAt: t1, deliveredAt: t1,
      },
    });
    await db.proposalResponseRecord.create({
      data: {
        id: randomUUID(), firmId, proposalId: oppProposalId, commercialNotificationId: oppNotificationId,
        decision: 'ACCEPTED', offerSha256: quoteSha, dispatchRecipient: 'md@derive.test',
        recipientContactId: mdContactId, recipientRoutingId: mdRoutingId, authorityBasis: 'CLIENT_COMMERCIAL_ROUTING',
        respondentName: 'Managing Director', respondentEmail: 'md@derive.test',
        evidenceReference: 'EMAIL-ACCEPT-001', channel: 'EMAIL', reason: null,
        recordedByUserId: partnerId, recordedAt: t2,
      },
    });
    await db.commercialDocument.create({
      data: {
        id: letterDocId, firmId, proposalId: oppProposalId, quotationVersionId: quotationId,
        kind: 'ENGAGEMENT_LETTER', templateVersion: 'v1', profileVersion: BigInt(1), fileName: 'letter.pdf',
        contentType: 'application/pdf', bytes: letterBytes, sha256Hex: letterSha,
        createdByUserId: partnerId, createdAt: t2, acceptanceDecisionId, commercialAcceptedAt: t2,
        signatureSpecimenId, firmSealSpecimenId,
      },
    });
    await db.engagementLetterAuthorization.create({
      data: {
        id: randomUUID(), firmId, commercialDocumentId: letterDocId, letterSha256: letterSha,
        authorizedByUserId: partnerId, authorizedAt: t3,
        requestHash: sha256(JSON.stringify({ actorId: partnerId, documentId: letterDocId, sha256: letterSha })),
      },
    });
    await db.correspondenceDispatchRecord.create({
      data: {
        id: letterDispatchId, firmId, clientId, engagementId, purpose: 'COMMERCIAL',
        recipientContactId: mdContactId, recipientRoutingId: mdRoutingId, recipientAuthorityBasis: 'CLIENT_COMMERCIAL_ROUTING',
        recipientName: 'Managing Director', recipientEmail: 'md@derive.test',
        documentType: 'ENGAGEMENT_LETTER', documentReference: letterDocId, documentRevision: BigInt(1),
        documentSha256: letterSha, wasOverridden: false, dispatchedByUserId: partnerId, dispatchedAt: t3,
        dispatchChannel: 'EMAIL', dispatchEvidenceReference: 'DISPATCH-EL-001',
      },
    });
    await db.engagementLetterAcceptance.create({
      data: {
        id: randomUUID(), firmId, clientId, commercialDocumentId: letterDocId, dispatchRecordId: letterDispatchId,
        respondentContactId: mdContactId, letterSha256: letterSha,
        respondentName: 'Managing Director', respondentEmail: 'md@derive.test',
        respondentAuthorityBasis: 'CLIENT_COMMERCIAL_ROUTING', evidenceReference: 'ACCEPT-EL-001',
        channel: 'EMAIL', acceptedAt: t4, recordedByUserId: partnerId, recordedAt: t5,
        requestHash: sha256(JSON.stringify({
          actorId: partnerId, dispatchId: letterDispatchId, sha256: letterSha,
          channel: 'EMAIL', evidenceReference: 'ACCEPT-EL-001', acceptedAt: roundTrip(t4),
        })),
      },
    });
    const firstProfileReview = await reviewGate();
    assert.ok(firstProfileReview?.planDigest);
    const nextProfile = await record(manager, engagementId, { ...profile, expectedRevision: 2, edition: '2026 revised' });
    await assert.rejects(record(partnerActor, engagementId, { ...approval, stage: 'RELEASED' }), status(409));
    assert.equal((await reviewGate())?.unmet[0]?.code, 'PLANNING_APPROVAL_MISSING');
    await assert.rejects(applyLifecycleCommand(engagementId, partnerId,
      { ...renewal, expectedPlanDigest: firstProfileReview.planDigest }), /PLANNING_APPROVAL_MISSING/);
    assert.equal(await record(partnerActor, engagementId, { ...approval, profileId: nextProfile }), nextProfile);
    const termsChange = await reviewGate();
    assert.ok(termsChange?.planDigest);
    assert.notEqual(termsChange.planDigest, firstProfileReview.planDigest);
    await assert.rejects(applyLifecycleCommand(engagementId, partnerId,
      { ...renewal, expectedPlanDigest: firstProfileReview.planDigest }), /Planning inputs changed/);
    assert.deepEqual(termsChange?.changedPlanSections, ['reporting', 'terms', 'materiality']);
    await assert.rejects(applyLifecycleCommand(engagementId, partnerId,
      { ...renewal, expectedPlanDigest: materialityChange.planDigest }), /Planning inputs changed/);
    await db.engagement.update({ where: { id: engagementId }, data: { serviceProfileId: 'Revised annual audit' } });
    const scopeChange = await reviewGate();
    assert.deepEqual(scopeChange?.changedPlanSections, ['scope', 'reporting', 'terms', 'materiality']);
    assert.ok(termsChange?.planDigest);
    assert.notEqual(scopeChange?.planDigest, termsChange.planDigest);
    await approveThroughWorkspace(false, termsChange.planDigest, scopeChange?.planDigest);
    const decisions = await db.engagementTransition.findMany({ where: { engagementId, command: 'REAPPROVE_PLAN' }, orderBy: { version: 'asc' } });
    assert.equal(decisions.length, 2);
    const decision = decisions[0]!;
    const replacement = decisions[1]!.evidence as { previousApprovalId: string; planningApproval: { reportingProfile: { revision: number } } };
    assert.equal(replacement.previousApprovalId, decision.id);
    assert.equal(replacement.planningApproval.reportingProfile.revision, 5);
    assert.deepEqual((decision.evidence as { planningApproval: { activation: unknown } }).planningApproval.activation,
      { id: activationId, acceptanceDecisionId, acceptancePath: 'NEW_CLIENT', reviewBasis: 'e'.repeat(64) });
    const approvedProfile = (decision.evidence as { planningApproval: { reportingProfile: { id: string; approvalId: string } } }).planningApproval.reportingProfile;
    assert.equal(approvedProfile.id, nextProfile);
    assert.equal(approvedProfile.approvalId, (await db.auditReportingDecision.findFirstOrThrow({ where: { profileId: nextProfile } })).id);
    const approvedTerms = (decision.evidence as { planningApproval: { acceptedLetter: { documentId: string; letterSha256: string; offer: unknown } } }).planningApproval.acceptedLetter;
    assert.deepEqual(approvedTerms.offer, { revision: '1', sha256: quoteSha });
    assert.ok(!JSON.stringify(decision.evidence).includes('FY2026 FSA'));
    assert.deepEqual([approvedTerms.documentId, approvedTerms.letterSha256], [letterDocId, letterSha]);
    assert.equal((await reviewGate())?.unmet[0]?.code, 'PLANNING_UNCHANGED');

    // Linking the same accepted offer later still changes the mandate under review.
    const feeLink = {
      id: randomUUID(), firmId, practiceClientId: clientId, engagementId, proposalId: oppProposalId,
      quotationVersionId: quotationId, currency: 'QAR', agreedFee: '50000.00', advancePercent: '50',
      createdByUserId: partnerId, createdAt: t5,
    };
    // The proposal, quotation and total match even when the currency or advance split differs.
    for (const mismatch of [{ currency: 'USD' }, { advancePercent: '49.9999' }, { advancePercent: '50.0001' }]) {
      const discardTerms = new Error('discard inconsistent fee terms');
      await assert.rejects(db.$transaction(async tx => {
        const agreement = await tx.engagementFeeAgreement.create({ data: { ...feeLink, ...mismatch } });
        assert.equal(await server.hasAcceptedTermsForFeeAgreement(tx, agreement), false, JSON.stringify(mismatch));
        const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
        for (const [command, actor] of [['START_FIELDWORK', partnerId], ['REAPPROVE_PLAN', partnerId],
          ['SUBMIT_FOR_REVIEW', preparerId], ['APPROVE_MANAGER_REVIEW', reviewerId]] as const) {
          const check = await evaluateEvidence(tx, current, command, actor);
          assert.equal(check.unmet[0]?.code, 'CLIENT_ACCEPTANCE_STALE', command);
          assert.equal(check.planDigest, undefined);
          assert.equal(check.values['planningApproval'], undefined);
        }
        const { requireCurrentCompletionPlan } = await import('../packages/server/src/modules/governance/lifecycle.js');
        await assert.rejects(requireCurrentCompletionPlan(tx, current, partnerId), /PLANNING_IMPACT_REVIEW_REQUIRED/);
        throw discardTerms;
      }, { timeout: 20000 }), error => error === discardTerms);
    }

    // A correct percentage and total do not establish the actual milestone split.
    for (const [advance, balance] of [['24999.999999', '25000.000001'], ['25000', '24999.999999'], ['25000', null]] as const) {
      const discard = new Error('discard inconsistent milestones');
      await assert.rejects(db.$transaction(async tx => {
        const termsOnly = await tx.engagementFeeAgreement.create({ data: feeLink });
        const milestone = { firmId, agreementId: feeLink.id, createdAt: t5 };
        await tx.feeMilestone.create({ data: { ...milestone, id: randomUUID(), kind: 'ADVANCE', amount: advance } });
        if (balance) await tx.feeMilestone.create({ data: { ...milestone, id: randomUUID(), kind: 'BALANCE', amount: balance } });
        const agreement = await tx.engagementFeeAgreement.findUniqueOrThrow({ where: { id: feeLink.id }, include: { milestones: true } });
        assert.equal(await server.hasAcceptedTermsForFeeAgreement(tx, agreement), false, JSON.stringify({ advance, balance }));
        assert.equal(await server.hasAcceptedTermsForFeeAgreement(tx, termsOnly), false);
        const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
        const plan = await evaluateEvidence(tx, current, 'REAPPROVE_PLAN', partnerId);
        assert.equal(plan.unmet[0]?.code, 'CLIENT_ACCEPTANCE_STALE');
        assert.equal(plan.planDigest, undefined);
        throw discard;
      }), error => error === discard);
    }

    const discardLink = new Error('discard fee link');
    await assert.rejects(db.$transaction(async tx => {
      const agreement = await tx.engagementFeeAgreement.create({ data: feeLink });
      assert.equal(await server.hasAcceptedTermsForFeeAgreement(tx, agreement), true);
      const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
      const mismatched = await evaluateEvidence(tx, { ...current, currency: 'USD' }, 'REAPPROVE_PLAN', partnerId);
      assert.deepEqual(mismatched.reportingBlocker, { revision: 5, reason: 'SCOPE_MISMATCH' });
      assert.equal(mismatched.planDigest, undefined);
      const change = await evaluateEvidence(tx, current, 'REAPPROVE_PLAN', partnerId);
      assert.deepEqual(change.changedPlanSections, ['terms']);
      const snapshot = change.values['planningApproval'] as { acceptedLetter: { feeAgreementId: string } };
      assert.equal(snapshot.acceptedLetter.feeAgreementId, agreement.id);
      const submission = await evaluateEvidence(tx, current, 'SUBMIT_FOR_REVIEW', preparerId);
      assert.equal(submission.unmet[0]?.code, 'PLANNING_IMPACT_REVIEW_REQUIRED');
      throw discardLink;
    }, { timeout: 20000 }), error => error === discardLink);

    // 6. FIELDWORK_EXECUTION -> MANAGERIAL_REVIEW (SUBMIT_FOR_REVIEW)
    await assertBlockedAndDrift('FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'SUBMIT_FOR_REVIEW', preparerId);
    const fieldworkWp = await driveWorkprogram(server, { engagementId, preparerId: reviewerId, reviewerId: partnerId, through: 'FIELDWORK_SUBMISSION' });
    const program = {
      programCode: fieldworkWp.catalogCode,
      programVersion: fieldworkWp.catalogVersion,
      totalApplicableCount: fieldworkWp.applicableCount,
      submittedProcedureCount: fieldworkWp.drivenCount,
    };
    // The ordinary lifecycle command still requires the saved submission.
    await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, {
      command: 'SUBMIT_FOR_REVIEW', expectedVersion: version, idempotencyKey: randomUUID(),
    }), /WORKPROGRAM_SUBMISSIONS_MISSING/);
    const firstHttp = await createProgressHttpApp(true);
    try {
      const url = firstHttp.origin + '/api/ui/engagements/' + engagementId + '/audit-plan';
      const preparer = await headers(preparerId);
      const preview = async () => {
        const response = await fetch(url, { headers: preparer });
        assert.equal(response.status, 200);
        return (await response.json()).fieldwork.submission;
      };
      const first = await preview();
      assert.deepEqual(first.pendingProgram, { programCode: program.programCode, programVersion: program.programVersion });
      assert.equal(first.submissionVersion, 1);
      assert.equal(first.submittedProcedures, program.totalApplicableCount);
      const key = randomUUID();
      const send = (auth: Record<string, string>, expectedPlanDigest: string, patch = {}) =>
        fetch(url + '/submission', { method: 'POST', headers: auth, body: JSON.stringify({
          expectedPlanDigest, expectedVersion: version, idempotencyKey: key, reviewed: true, ...patch,
        }) });
      assert.equal((await send(preparer, first.expectedPlanDigest, { submittedProcedureCount: 122 })).status, 400);
      assert.equal((await send(await headers(billingId), first.expectedPlanDigest)).status, 403);
      assert.equal((await send(await headers(reviewerId), first.expectedPlanDigest)).status, 409);
      await server.submitProcedureWork(reviewerId, engagementId, 'WF-02-03', {
        workPerformed: 'Rechecked cash reconciliation', evidenceReferences: ['WP-WF-02-03'], conclusion: 'Agrees to source',
      });
      await server.reviewProcedureWork(partnerId, engagementId, 'WF-02-03', {
        decision: 'ACCEPT', rationale: 'Rechecked current evidence and conclusion',
      });
      assert.equal((await send(preparer, first.expectedPlanDigest)).status, 409);
      assert.equal(await db.auditWorkprogramSubmission.count({ where: scope }), 0);
      assert.equal(await db.commandReceipt.count({ where: { key } }), 0);
      const current = await preview();
      assert.notEqual(current.expectedPlanDigest, first.expectedPlanDigest);
      // Prove a failure after both writes also rolls back the audit and replay receipt.
      const discard = new Error('discard complete handoff');
      await assert.rejects(db.$transaction(async tx => {
        await applyLifecycleCommand(engagementId, preparerId, {
          command: 'SUBMIT_FOR_REVIEW', expectedVersion: version, idempotencyKey: key, expectedPlanDigest: current.expectedPlanDigest,
        }, new server.UnitOfWork(tx), { staffSubmission: true });
        assert.equal(await tx.auditWorkprogramSubmission.count({ where: scope }), 1);
        assert.equal(await tx.commandReceipt.count({ where: { key } }), 1);
        throw discard;
      }, { timeout: 20000 }), error => error === discard);
      assert.equal(await db.auditWorkprogramSubmission.count({ where: scope }), 0);
      assert.equal(await db.commandReceipt.count({ where: { key } }), 0);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_WORKPROGRAM_SUBMITTED' } }), 0);
      assert.equal(await db.engagementTransition.count({ where: { engagementId, command: 'SUBMIT_FOR_REVIEW' } }), 0);
      if (browser) await runBrowser('first-submission', firstHttp.origin);
      else for (let attempt = 0; attempt < 2; attempt++) {
        const response = await send(preparer, current.expectedPlanDigest);
        assert.equal(response.status, 200, await response.clone().text());
        assert.deepEqual(await response.json(), { state: 'MANAGERIAL_REVIEW', version: version + 1 });
      }
      version++;
      const records = await db.auditWorkprogramSubmission.findMany({ where: scope });
      assert.equal(records.length, 1);
      assert.equal(records[0]!.submittedByUserId, browser ? partnerId : preparerId);
      const row = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'SUBMIT_FOR_REVIEW', version: version - 1 } });
      assert.equal((row.evidence as { workprogramSubmissionId: string }).workprogramSubmissionId, records[0]!.id);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_WORKPROGRAM_SUBMITTED' } }), 1);
      const after = await canonicalStateDerivation(engagementId, partnerId);
      assert.equal(after.storedState, 'MANAGERIAL_REVIEW');
      assert.equal(after.derivedState, 'MANAGERIAL_REVIEW');
      assert.equal(after.driftDetected, false);
    } finally { await firstHttp.app.close(); }

    // A real post-submission schedule change requires rework and a fresh Partner decision.
    const schedule = await db.engagementMilestonePlan.findFirstOrThrow({ where: scope });
    await db.engagementMilestonePlan.create({ data: { ...schedule, id: randomUUID(), warnings: [],
      revision: 2n, draftReportDate: new Date('2027-02-12'), scheduledAt: new Date() } });
    const http = await createProgressHttpApp(true);
    try {
      const url = http.origin + '/api/ui/engagements/' + engagementId + '/audit-plan';
      const partner = await headers(partnerId), reviewer = await headers(reviewerId), preparer = await headers(preparerId);
      const read = async (auth: typeof partner) => {
        const result = await fetch(url, { headers: auth });
        assert.equal(result.status, 200);
        assert.equal(result.headers.get('cache-control'), 'no-store');
        return result.json();
      };
      const body = { expectedVersion: version, idempotencyKey: randomUUID(), reason: 'Check the revised draft date', reviewed: true };
      const post = (auth: Record<string, string>, patch = {}) => fetch(url + '/rework', {
        method: 'POST', headers: auth, body: JSON.stringify({ ...body, ...patch }),
      });
      assert.deepEqual((await read(reviewer)).rework, { expectedVersion: version, sections: ['milestones'] });
      assert.deepEqual((await read(partner)).rework, { expectedVersion: version, sections: ['milestones'] });
      const preparerPlan = await read(preparer);
      assert.equal(preparerPlan.rework, null);
      assert.equal(preparerPlan.milestonePlan?.revision, 2);
      assert.equal(preparerPlan.milestonePlan.draftReportDate, '2027-02-12');
      assert.equal(preparerPlan.milestonePlan.canConfigure, false);
      assert.equal((await post(preparer)).status, 403);
      assert.equal((await post({ cookie: reviewer.cookie, 'content-type': 'application/json' })).status, 403);
      for (const patch of [{ reviewed: false }, { reason: ' ' }, { command: 'APPROVE_MANAGER_REVIEW' }])
        assert.equal((await post(reviewer, patch)).status, 400);
      assert.equal((await post(reviewer, { expectedVersion: version - 1 })).status, 409);
      assert.equal(await db.commandReceipt.count({ where: { key: body.idempotencyKey } }), 0);
      assert.equal((await fetch(url.replace(engagementId, randomUUID()) + '/rework', {
        method: 'POST', headers: reviewer, body: JSON.stringify(body),
      })).status, 403);
      if (browser) await runBrowser('rework', http.origin);
      else {
        const hold = await db.engagementHold.create({ data: { ...scope, id: randomUUID(),
          kind: 'LEGAL', reason: 'Synthetic hold', createdAt: new Date() } });
        assert.deepEqual((await read(reviewer)).rework, { expectedVersion: version, sections: null });
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await post(reviewer);
          assert.equal(result.status, 200);
          assert.deepEqual(await result.json(), { state: 'FIELDWORK_EXECUTION', version: version + 1 });
        }
        assert.equal((await post(reviewer, { reason: 'Different reason' })).status, 409);
        assert.equal((await db.engagementHold.findUniqueOrThrow({ where: { id: hold.id } })).releasedAt, null);
        assert.equal((await read(partner)).renewal, undefined);
        await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
      }
      version++;
      const returns = await db.engagementTransition.findMany({ where: { engagementId, command: 'RETURN_FOR_REWORK' } });
      assert.equal(returns.length, 1);
      assert.equal(returns[0]!.actorId, browser ? partnerId : reviewerId);
      assert.equal(returns[0]!.reason, body.reason);
      const result = await read(partner);
      assert.equal(result.rework, null);
      assert.deepEqual((await read(preparer)).fieldwork, { returnReason: body.reason, renewed: false, submission: null });
      assert.deepEqual(result.renewal.sections, ['milestones']);
      assert.equal(result.renewal.currentPlan.draftReport, '2027-02-12');
      assert.equal((await post(reviewer, { expectedVersion: version, idempotencyKey: randomUUID() })).status, 409);
      await applyLifecycleCommand(engagementId, partnerId, { command: 'REAPPROVE_PLAN', expectedVersion: version,
        expectedPlanDigest: result.renewal.expectedPlanDigest, reason: 'Reviewed revised schedule', idempotencyKey: randomUUID() });
      version++;
      const ready = (await read(preparer)).fieldwork;
      assert.equal(ready.returnReason, body.reason);
      assert.equal(ready.renewed, true);
      assert.equal(ready.submission.submittedProcedures, fieldworkWp.drivenCount);
      const key = randomUUID();
      const submit = (auth: Record<string, string>, digest: string, patch = {}) => fetch(url + '/submission', {
        method: 'POST', headers: auth, body: JSON.stringify({ expectedVersion: version, idempotencyKey: key,
          expectedPlanDigest: digest, reviewed: true, ...patch }),
      });
      const stale = ready.submission.expectedPlanDigest;
      assert.equal((await submit({ cookie: preparer.cookie, 'content-type': 'application/json' }, stale)).status, 403);
      assert.equal((await submit(await headers(billingId), stale)).status, 403);
      assert.equal((await submit(reviewer, stale)).status, 409);
      assert.equal((await submit(preparer, stale, { reviewed: false })).status, 400);
      assert.equal((await submit(preparer, stale, { command: 'APPROVE_MANAGER_REVIEW' })).status, 400);
      assert.equal((await submit(preparer, stale, { expectedVersion: version - 1 })).status, 409);
      await submitAuditWorkprogram(preparerId, engagementId, program);
      assert.equal((await submit(preparer, stale)).status, 409);
      assert.equal(await db.commandReceipt.count({ where: { key } }), 0);
      const current = (await read(preparer)).fieldwork.submission;
      assert.equal(current.expectedVersion, version);
      assert.notEqual(current.expectedPlanDigest, stale);
      assert.equal(current.submissionVersion, ready.submission.submissionVersion + 1);
      if (browser) await runBrowser('submission', http.origin);
      else {
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await submit(preparer, current.expectedPlanDigest);
          assert.equal(response.status, 200);
          assert.deepEqual(await response.json(), { state: 'MANAGERIAL_REVIEW', version: version + 1 });
        }
        assert.equal((await submit(preparer, stale)).status, 409);
      }
      version++;
      assert.equal((await read(preparer)).fieldwork, null);
      const history = await db.engagementTransition.findMany({ where: { engagementId, command: 'SUBMIT_FOR_REVIEW' }, orderBy: { version: 'asc' } });
      assert.equal(history.length, 2);
      assert.equal(history[1]!.actorId, browser ? partnerId : preparerId);
      const evidence = history[1]!.evidence as { submissionReviewDigest: string; workprogramSubmissionId: string };
      assert.match(evidence.submissionReviewDigest, /^[a-f0-9]{64}$/);
      assert.equal(evidence.workprogramSubmissionId, (await db.auditWorkprogramSubmission.findFirstOrThrow({
        where: { ...scope, version: current.submissionVersion },
      })).id);
    } finally {
      await http.app.close();
    }
    const scheduleApproval = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'REAPPROVE_PLAN' },
      orderBy: { version: 'desc' } });
    assert.equal((scheduleApproval.evidence as { previousApprovalId: string }).previousApprovalId, decisions[1]!.id);
    const resubmitted = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(resubmitted.storedState, 'MANAGERIAL_REVIEW');
    assert.equal(resubmitted.derivedState, 'MANAGERIAL_REVIEW');
    assert.equal(resubmitted.driftDetected, false);

    // 7. MANAGERIAL_REVIEW -> PARTNER_APPROVAL (APPROVE_MANAGER_REVIEW)
    await assertBlockedAndDrift('MANAGERIAL_REVIEW', 'PARTNER_APPROVAL', 'APPROVE_MANAGER_REVIEW', reviewerId);
    await driveWorkprogram(server, { engagementId, preparerId: reviewerId, reviewerId: partnerId, through: 'PRE_SIGNING_REVIEW' });
    await approveAuditWorkprogram(reviewerId, engagementId, {
      rationale: 'Independent Manager approval of fieldwork workprogram.',
    });
    const lateStep = { areaCode: 'WF-01', procedureCode: 'ADHOC-LATE', title: 'Inspect late evidence', duePhase: 'PRE_SIGNING_REVIEW' };
    const adoptedProgram = await db.auditWorkprogramAdoption.findFirstOrThrow({ where: scope, orderBy: { version: 'desc' } });
    const addition = { adoptionId: adoptedProgram.id, procedureCount: await db.auditWorkprogramProcedure.count({ where: scope }),
      assertion: 'Existence', reason: 'New evidence after approval' };
    for (const payload of [lateStep, { ...lateStep, addition }])
      await assert.rejects(server.addAdHocProcedure(partnerId, engagementId, payload), /Return to planning or fieldwork/);
    assert.equal(await db.auditWorkprogramProcedure.count({ where: scope }), addition.procedureCount);
    const srm = await compileSummaryReviewMemorandum(reviewerId, engagementId, {
      recommendations: 'No unresolved material misstatements noted.',
    });
    await recordPartnerClearance(partnerId, engagementId, {
      srmId: srm.id,
      keyRiskAreasComment: 'Key risks addressed.',
      notesComment: 'Ready for Partner sign-off.',
      criticalConfirmationsCleared: true,
    });
    // Each late change is isolated from the subsequent successful approval.
    for (const change of ['milestones', 'scope', 'amendment', 'agreement'] as const) {
      const discard = new Error('discard late ' + change);
      await assert.rejects(db.$transaction(async tx => {
        if (change === 'milestones') {
          const schedule = await tx.engagementMilestonePlan.findFirstOrThrow({ where: scope, orderBy: { revision: 'desc' } });
          await tx.engagementMilestonePlan.create({ data: { ...schedule, id: randomUUID(), warnings: [],
            revision: schedule.revision + 1n, draftReportDate: new Date('2027-02-11'), scheduledAt: new Date() } });
        } else if (change === 'scope') {
          await tx.engagement.update({ where: { id: engagementId }, data: { serviceProfileId: 'Revised audit scope' } });
        } else if (change === 'amendment') {
          const original = await tx.commercialDocument.findUniqueOrThrow({ where: { id: letterDocId } });
          const bytes = Buffer.from('%PDF-1.7\n% amended terms\n%%EOF\n', 'ascii');
          await tx.commercialDocument.create({ data: {
            ...original, id: randomUUID(), bytes, sha256Hex: sha256(bytes), createdAt: new Date(t5.getTime() + 1000),
            supersedesDocumentId: original.id, amendmentReason: 'Revised scope during managerial review',
          } });
        } else {
          await tx.engagementFeeAgreement.create({ data: feeLink });
        }
        const before = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
        const preview = await evaluateEvidence(tx, before, 'APPROVE_MANAGER_REVIEW', reviewerId);
        assert.equal(preview.unmet[0]?.code, change === 'amendment' ? 'CLIENT_ACCEPTANCE_STALE' : 'PLANNING_IMPACT_REVIEW_REQUIRED');
        assert.equal(preview.values.planningApprovalId, undefined);
        const unit = new server.UnitOfWork(tx);
        const idempotencyKey = randomUUID();
        await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, {
          command: 'APPROVE_MANAGER_REVIEW', expectedVersion: version, idempotencyKey,
        }, unit), change === 'amendment' ? /CLIENT_ACCEPTANCE_STALE/ : /PLANNING_IMPACT_REVIEW_REQUIRED/);
        assert.equal(await tx.commandReceipt.count({ where: { key: idempotencyKey } }), 0);
        await applyLifecycleCommand(engagementId, reviewerId, {
          command: 'RETURN_FOR_REWORK', expectedVersion: version, idempotencyKey: randomUUID(),
          reason: 'Review changed plan with the engagement Partner',
        }, unit);
        const returned = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
        assert.equal(returned.state, 'FIELDWORK_EXECUTION');
        if (change === 'milestones' || change === 'scope') {
          const impact = await evaluateEvidence(tx, returned, 'REAPPROVE_PLAN', partnerId);
          assert.deepEqual(impact.changedPlanSections, [change]);
          assert.ok(impact.planDigest);
          await applyLifecycleCommand(engagementId, partnerId, { command: 'REAPPROVE_PLAN', expectedVersion: returned.version,
            expectedPlanDigest: impact.planDigest, reason: 'Reviewed changed ' + change, idempotencyKey: randomUUID() }, unit);
          const renewed = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
          assert.equal((await evaluateEvidence(tx, renewed, 'REAPPROVE_PLAN', partnerId)).unmet[0]?.code, 'PLANNING_UNCHANGED');
        }
        throw discard;
      }, { timeout: 20000 }), error => error === discard);
    }
    await advanceAndVerify('PARTNER_APPROVAL', 'APPROVE_MANAGER_REVIEW', reviewerId);

    const managerDecision = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'APPROVE_MANAGER_REVIEW' } });
    assert.equal((managerDecision.evidence as { planningApprovalId: string }).planningApprovalId, scheduleApproval.id);

    // 8. PARTNER_APPROVAL -> DELIVERABLE_RELEASE (AUTHORIZE_FINAL_REPORT)
    await assertBlockedAndDrift('PARTNER_APPROVAL', 'DELIVERABLE_RELEASE', 'AUTHORIZE_FINAL_REPORT', partnerId);
    const withChangedScope = async (check: () => Promise<void>) => {
      const original = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
      await db.engagement.update({ where: { id: engagementId }, data: { serviceProfileId: 'Unreviewed service amendment' } });
      try {
        await check();
      } finally {
        await db.engagement.update({ where: { id: engagementId }, data: { serviceProfileId: original.serviceProfileId } });
      }
    };
    const stalePlan = /PLANNING_IMPACT_REVIEW_REQUIRED/;
    const checkTransition = async (command: 'AUTHORIZE_FINAL_REPORT' | 'RELEASE_FINAL_PACKAGE') => {
      const workspace = await server.getAuditCompletionWorkspace(partnerId, engagementId);
      const impact = workspace.gates.find(g => g.name === 'Partner plan impact review');
      assert.equal(impact?.status, 'STALE');
      assert.match(impact?.detail ?? '', /engagement scope/i);
      assert.doesNotMatch(impact?.detail ?? '', /Unreviewed service amendment|milestone schedule/i);
      assert.equal(workspace.reportSigning.message, impact?.detail);
      assert.equal(workspace.canPrepareRelease, false);
      assert.deepEqual(workspace.opinionTypes, []);
      assert.equal(workspace.reportSigning.ready, false);
      assert.match(workspace.bundles.blockers[0]!, /Partner impact review/);
      const gate = (await server.lifecycleGates(engagementId, partnerId)).commands.find(c => c.command === command);
      assert.equal(gate?.unmet[0]?.code, 'PLANNING_IMPACT_REVIEW_REQUIRED');
      assert.equal(gate?.unmet[0]?.message, impact?.detail);
      const idempotencyKey = randomUUID();
      await assert.rejects(applyLifecycleCommand(engagementId, partnerId, {
        command, expectedVersion: version, idempotencyKey,
      }), stalePlan);
      assert.equal(await db.commandReceipt.count({ where: { key: idempotencyKey } }), 0);
      assert.equal(await db.engagementTransition.count({ where: { engagementId, command } }), 0);
    };
    // Compare multiple changes under Partner review, then invalidate the accepted terms.
    // Once a reliable comparison is impossible, do not suggest a partial list of changed sections.
    const discardComparison = new Error('discard comparison fixture');
    await assert.rejects(db.$transaction(async tx => {
      const amended = await tx.engagement.update({ where: { id: engagementId }, data: { serviceProfileId: 'Private amendment' } });
      const schedule = await tx.engagementMilestonePlan.findFirstOrThrow({ where: scope, orderBy: { revision: 'desc' } });
      await tx.engagementMilestonePlan.create({ data: { ...schedule, id: randomUUID(), warnings: [],
        revision: schedule.revision + 1n, draftReportDate: new Date('2027-02-11'), scheduledAt: new Date() } });
      const reason = async () => (await evaluateEvidence(tx, amended, 'AUTHORIZE_FINAL_REPORT', partnerId))
        .unmet.find(item => item.code === 'PLANNING_IMPACT_REVIEW_REQUIRED')?.message ?? '';
      const detail = await reason();
      assert.match(detail, /engagement scope.*milestone schedule/);
      assert.doesNotMatch(detail, /Private amendment/);
      const original = await tx.commercialDocument.findUniqueOrThrow({ where: { id: letterDocId } });
      const bytes = Buffer.from('%PDF-1.7\n% changed letter\n%%EOF\n', 'ascii');
      await tx.commercialDocument.create({ data: {
        ...original, id: randomUUID(), bytes, sha256Hex: sha256(bytes), createdAt: new Date(t5.getTime() + 1000),
        supersedesDocumentId: original.id, amendmentReason: 'Updated terms during Partner review',
      } });
      const incomplete = await reason();
      assert.match(incomplete, /could not be verified/);
      assert.doesNotMatch(incomplete, /milestone schedule|engagement scope|Updated terms/);
      throw discardComparison;
    }, { timeout: 20000 }), error => error === discardComparison);

    const opinionInput = {
      opinionType: 'UNMODIFIED',
      basisOfOpinion: 'Financial statements present fairly under the approved materiality basis.',
    };
    await withChangedScope(async () => {
      if (browser) {
        const http = await createProgressHttpApp(true);
        try { await runBrowser('stale-plan', http.origin); } finally { await http.app.close(); }
      }
      await assert.rejects(recordAuditOpinion(partnerId, engagementId, opinionInput), stalePlan);
      assert.equal(await db.auditOpinionRecord.count({ where: scope }), 0);
    });
    const opinion = await recordAuditOpinion(partnerId, engagementId, opinionInput);
    await recordEqrApplicability(server, { engagementId, partnerId });
    const signatureInput = {
      opinionRecordId: opinion.id,
      expectedReportSha256: opinion.reportDigest,
      requestKey: randomUUID(),
    };
    await withChangedScope(async () => {
      await assert.rejects(approveReportSignature(partnerId, engagementId, signatureInput), stalePlan);
      assert.equal(await db.auditReportSignatureApproval.count({ where: scope }), 0);
    });
    const earlierApproval = await approveReportSignature(partnerId, engagementId, signatureInput);
    // A plan change after managerial approval blocks signing until the Partner sends the work back and renews the plan.
    const beforeReturn = await db.engagementMilestonePlan.findFirstOrThrow({ where: scope, orderBy: { revision: 'desc' } });
    await db.engagementMilestonePlan.create({ data: { ...beforeReturn, id: randomUUID(), warnings: [],
      revision: beforeReturn.revision + 1n, draftReportDate: new Date('2027-02-13'), scheduledAt: new Date() } });
    await assert.rejects(recordAuditOpinion(partnerId, engagementId, opinionInput), /milestone schedule.*Return the engagement to fieldwork/);
    const returnHttp = await createProgressHttpApp(true);
    try {
      const url = returnHttp.origin + '/api/ui/engagements/' + engagementId + '/audit-plan';
      const partner = await headers(partnerId), reviewer = await headers(reviewerId);
      const rework = async (auth: typeof partner) => (await (await fetch(url, { headers: auth })).json()).rework;
      assert.equal(await rework(reviewer), null);
      assert.deepEqual(await rework(partner), { expectedVersion: version, sections: ['milestones'] });
      const body = JSON.stringify({ expectedVersion: version, idempotencyKey: randomUUID(), reason: 'The draft report date moved', reviewed: true });
      const post = (auth: typeof partner) => fetch(url + '/rework', { method: 'POST', headers: auth, body });
      assert.equal((await post(reviewer)).status, 403);
      await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, { command: 'RETURN_FOR_REWORK', expectedVersion: version,
        idempotencyKey: randomUUID(), reason: 'Not the Partner' }), /engagement Partner assignment/);
      if (browser) await runBrowser('partner-return', returnHttp.origin);
      else for (let attempt = 0; attempt < 2; attempt++) {
        const response = await post(partner);
        assert.equal(response.status, 200, await response.clone().text());
        assert.deepEqual(await response.json(), { state: 'FIELDWORK_EXECUTION', version: version + 1 });
      }
    } finally { await returnHttp.app.close(); }
    version++;
    const reopened = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(reopened.storedState, 'FIELDWORK_EXECUTION');
    assert.equal(reopened.derivedState, 'FIELDWORK_EXECUTION');
    assert.equal(reopened.driftDetected, false);
    const evaluate = async (command: 'REAPPROVE_PLAN' | 'AUTHORIZE_FINAL_REPORT') =>
      evaluateEvidence(db, await db.engagement.findUniqueOrThrow({ where: { id: engagementId } }), command, partnerId);
    const late = await evaluate('REAPPROVE_PLAN');
    assert.deepEqual(late.changedPlanSections, ['milestones']);
    version = ((await applyLifecycleCommand(engagementId, partnerId, { command: 'REAPPROVE_PLAN', expectedVersion: version,
      expectedPlanDigest: late.planDigest, reason: 'Reviewed the later draft date', idempotencyKey: randomUUID() })) as { version: number }).version;
    let lastApproval = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'REAPPROVE_PLAN' }, orderBy: { version: 'desc' } });
    assert.notEqual(lastApproval.id, scheduleApproval.id);
    await advanceAndVerify('MANAGERIAL_REVIEW', 'SUBMIT_FOR_REVIEW', preparerId);
    await advanceAndVerify('PARTNER_APPROVAL', 'APPROVE_MANAGER_REVIEW', reviewerId);
    // The earlier opinion and its signature stay on file but no longer authorize the report.
    assert.equal((await evaluate('AUTHORIZE_FINAL_REPORT')).unmet[0]?.code, 'REPORT_OPINION_MISSING');
    assert.equal((await server.getAuditCompletionWorkspace(partnerId, engagementId)).opinion, null);
    await assert.rejects(approveReportSignature(partnerId, engagementId, { ...signatureInput, requestKey: randomUUID() }), /REPORT_OPINION_MISSING/);
    const secondOpinion = await recordAuditOpinion(partnerId, engagementId, opinionInput);
    assert.equal(secondOpinion.version, opinion.version + 1);
    assert.equal((await evaluate('AUTHORIZE_FINAL_REPORT')).unmet[0]?.code, 'PARTNER_IMAGE_APPROVAL_MISSING');
    Object.assign(signatureInput, { opinionRecordId: secondOpinion.id, expectedReportSha256: secondOpinion.reportDigest, requestKey: randomUUID() });
    let signatureApproval = await approveReportSignature(partnerId, engagementId, signatureInput);
    assert.notEqual(signatureApproval.id, earlierApproval.id);
    assert.equal(await db.auditReportSignatureApproval.count({ where: scope }), 2);
    await withChangedScope(async () => {
      assert.equal((await approveReportSignature(partnerId, engagementId, signatureInput)).id, signatureApproval.id);
      await checkTransition('AUTHORIZE_FINAL_REPORT');
    });
    await advanceAndVerify('DELIVERABLE_RELEASE', 'AUTHORIZE_FINAL_REPORT', partnerId);

    // A plan change after authorization blocks delivery. While nothing was delivered, the Partner withdraws the report.
    const { statementsReleasedAt } = await import('../packages/server/src/modules/governance/partner-authority.js');
    const withdrawnSignature = signatureApproval;
    assert.ok(await db.$transaction(tx => statementsReleasedAt(tx, engagementId)));
    const beforeWithdrawal = await db.engagementMilestonePlan.findFirstOrThrow({ where: scope, orderBy: { revision: 'desc' } });
    await db.engagementMilestonePlan.create({ data: { ...beforeWithdrawal, id: randomUUID(), warnings: [],
      revision: beforeWithdrawal.revision + 1n, draftReportDate: new Date('2027-02-14'), scheduledAt: new Date() } });
    await assert.rejects(issueAuditRelease(partnerId, engagementId, { signatureApprovalId: withdrawnSignature.id,
      expectedSignedReportSha256: withdrawnSignature.signedReportSha256, requestKey: randomUUID() }), /milestone schedule.*Withdraw it from the audit plan/);
    const withdrawalHttp = await createProgressHttpApp(true);
    try {
      const url = withdrawalHttp.origin + '/api/ui/engagements/' + engagementId + '/audit-plan';
      const partner = await headers(partnerId), reviewer = await headers(reviewerId);
      const rework = async (auth: typeof partner) => (await (await fetch(url, { headers: auth })).json()).rework;
      assert.equal(await rework(reviewer), null);
      assert.deepEqual(await rework(partner), { expectedVersion: version, sections: ['milestones'], withdrawsReport: true });
      const post = (auth: typeof partner, idempotencyKey: string) => fetch(url + '/rework', { method: 'POST', headers: auth,
        body: JSON.stringify({ expectedVersion: version, idempotencyKey, reason: 'The draft report date moved again', reviewed: true }) });
      assert.equal((await post(reviewer, randomUUID())).status, 403);
      await assert.rejects(applyLifecycleCommand(engagementId, reviewerId, { command: 'RETURN_FOR_REWORK', expectedVersion: version,
        idempotencyKey: randomUUID(), reason: 'Not the Partner' }), /engagement Partner assignment/);
      if (browser) await runBrowser('report-withdrawal', withdrawalHttp.origin);
      else {
        const key = randomUUID();
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await post(partner, key);
          assert.equal(response.status, 200, await response.clone().text());
          assert.deepEqual(await response.json(), { state: 'FIELDWORK_EXECUTION', version: version + 1 });
        }
      }
    } finally { await withdrawalHttp.app.close(); }
    version++;
    assert.equal(await db.$transaction(tx => statementsReleasedAt(tx, engagementId)), null);
    const withdrawn = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(withdrawn.derivedState, 'FIELDWORK_EXECUTION');
    assert.equal(withdrawn.driftDetected, false);
    const afterWithdrawal = await evaluate('REAPPROVE_PLAN');
    assert.deepEqual(afterWithdrawal.changedPlanSections, ['milestones']);
    version = ((await applyLifecycleCommand(engagementId, partnerId, { command: 'REAPPROVE_PLAN', expectedVersion: version,
      expectedPlanDigest: afterWithdrawal.planDigest, reason: 'Reviewed the new draft date', idempotencyKey: randomUUID() })) as { version: number }).version;
    lastApproval = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'REAPPROVE_PLAN' }, orderBy: { version: 'desc' } });
    await advanceAndVerify('MANAGERIAL_REVIEW', 'SUBMIT_FOR_REVIEW', preparerId);
    await advanceAndVerify('PARTNER_APPROVAL', 'APPROVE_MANAGER_REVIEW', reviewerId);
    // The withdrawn report stays on file and cannot be authorized or delivered again.
    assert.equal((await evaluate('AUTHORIZE_FINAL_REPORT')).unmet[0]?.code, 'REPORT_OPINION_MISSING');
    const thirdOpinion = await recordAuditOpinion(partnerId, engagementId, opinionInput);
    signatureApproval = await approveReportSignature(partnerId, engagementId, { ...signatureInput, opinionRecordId: thirdOpinion.id,
      expectedReportSha256: thirdOpinion.reportDigest, requestKey: randomUUID() });
    assert.equal(await db.auditReportSignatureApproval.count({ where: scope }), 3);
    await advanceAndVerify('DELIVERABLE_RELEASE', 'AUTHORIZE_FINAL_REPORT', partnerId);
    assert.ok(await db.$transaction(tx => statementsReleasedAt(tx, engagementId)));

    // 9. DELIVERABLE_RELEASE -> COMPLIANCE_COUNTDOWN (RELEASE_FINAL_PACKAGE)
    await assertBlockedAndDrift('DELIVERABLE_RELEASE', 'COMPLIANCE_COUNTDOWN', 'RELEASE_FINAL_PACKAGE', partnerId);
    await driveWorkprogram(server, { engagementId, preparerId: reviewerId, reviewerId: partnerId, through: 'POST_SIGNING_BEFORE_RELEASE' });
    await issueInvoice(billingId, engagementId, { idempotencyKey: randomUUID(), kind: 'FINAL_50', dueOn: '2027-01-15' });
    // Even at delivery, a different period cannot rely on earlier client terms.
    await db.engagement.update({ where: { id: engagementId }, data: { periodStart: new Date('2026-01-02') } });
    try {
      const staleTerms = await canonicalStateDerivation(engagementId, partnerId);
      assert.equal(staleTerms.storedState, 'DELIVERABLE_RELEASE');
      assert.equal(staleTerms.derivedState, 'PORTAL_ACTIVE_PLANNING');
      assert.equal(staleTerms.driftDetected, true);
      assert.ok(staleTerms.states.find(s => s.state === 'PORTAL_ACTIVE_PLANNING')?.unmet.some(u => u.code === 'CLIENT_ACCEPTANCE_STALE'));
    } finally {
      await db.engagement.update({ where: { id: engagementId }, data: { periodStart: new Date('2026-01-01') } });
    }
    const repPolicyId = randomUUID();
    const mandateId = randomUUID();
    const draftId = randomUUID();
    const disclosureId = randomUUID();
    const ackId = randomUUID();
    const certId = randomUUID();
    const certReviewId = randomUUID();
    const staffChangeId = randomUUID();
    const scanPolicyId = randomUUID();
    const scanId = randomUUID();
    const scanVerificationId = randomUUID();
    const templateText = 'Management representation letter template for synthetic 11-state canonical derivation verification integration test.';
    const templateSha256 = sha256(templateText);
    const draftContent = Buffer.alloc(240, 0x44);
    const draftSha256 = sha256(draftContent);
    const scanPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nSigned\n%%EOF\n', 'utf8');
    const scanSha256 = sha256(scanPdf);
    await db.nativeRepresentationPolicy.create({
      data: {
        id: repPolicyId, ...scope, activationId, templateText, templateSha256, templateVersion: 'LOCAL-REPRESENTATION-V1',
        approvalReference: 'REP-POLICY-001', approvalEvidenceSha256: '2'.repeat(64), authoredByUserId: reviewerId, approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3_600_000), validUntil: new Date(Date.now() + 86_400_000),
      },
    });
    await db.nativeRepresentationMandate.create({
      data: {
        id: mandateId, ...scope, policyId: repPolicyId, membershipId: portalMembershipId, membershipVersion: 1,
        portalUserId, termsReceiptId: firstSignInId, termsDigest: '1'.repeat(64), authorityReference: 'BOARD-DRV-001',
        authorityEvidenceSha256: '3'.repeat(64), approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3_600_000), validUntil: new Date(Date.now() + 86_400_000),
      },
    });
    await db.nativeRepresentationDraft.create({
      data: {
        id: draftId, ...scope, policyId: repPolicyId, activationId, version: 1, artifactDate: new Date('2026-12-18'),
        templateSha256, sourceDigest: '4'.repeat(64), sourceModel: { synthetic: true }, artifactSha256: draftSha256, content: draftContent,
        fileName: `representation-letter-${draftId}-v1.docx`, actorUserId: reviewerId, actorSessionId: randomUUID(), actorEpoch: BigInt(1),
        requestId: draftId, reviewBasis: '5'.repeat(64), requestHash: '6'.repeat(64), receipt: { draftId }, createdAt: past,
      },
    });
    await db.nativeRepresentationDisclosure.create({
      data: {
        id: disclosureId, ...scope, draftId, mandateId, membershipId: portalMembershipId, membershipVersion: 1,
        portalUserId, termsReceiptId: firstSignInId, artifactSha256: draftSha256, sourceDigest: '4'.repeat(64),
        actorUserId: reviewerId, actorSessionId: randomUUID(), actorEpoch: BigInt(1), requestId: disclosureId,
        reviewBasis: '7'.repeat(64), requestHash: '8'.repeat(64), receipt: { disclosureId }, createdAt: past,
      },
    });
    await db.nativeRepresentationAcknowledgement.create({
      data: { id: ackId, ...scope, reviewId: disclosureId, portalUserId, portalSessionId, artifactSha256: draftSha256, reviewed: true, createdAt: past },
    });
    await db.staffCertification.create({
      data: { id: certId, firmId, userId: partnerId, name: 'CPA', issuer: 'QFCRA', recordedAt: past, recordedByUserId: reviewerId },
    });
    await db.staffCertificationReview.create({
      data: {
        id: certReviewId, firmId, certificationId: certId, revision: BigInt(1), requestId: randomUUID(), requestDigest: '9'.repeat(64),
        subjectUserId: partnerId, sourceName: 'CPA', sourceIssuer: 'QFCRA', sourceRecordedAt: past, sourceRecordedByUserId: reviewerId,
        sourceDigest: 'a'.repeat(64), decision: 'VERIFIED', reviewedByUserId: adminId, reviewedAt: past, evidenceReference: 'CERT-DRV', reason: 'Verified',
      },
    });
    await db.engagementStaffingChange.create({
      data: {
        id: staffChangeId, firmId, engagementId, assignmentId: partnerAssignmentId, targetUserId: partnerId, actorId: reviewerId,
        actorGeneration: '1', requestId: randomUUID(), action: 'ASSIGN', requestHash: 'b'.repeat(64), reviewBasis: 'c'.repeat(64), previewJson: '{}', createdAt: past,
      },
    });
    await db.nativeRepresentationScanPolicy.create({
      data: {
        id: scanPolicyId, ...scope, representationPolicyId: repPolicyId, mandateId, assignmentId: partnerAssignmentId,
        assignmentReceiptId: staffChangeId, certificationId: certId, certificationReviewId: certReviewId, certificationSourceDigest: 'a'.repeat(64),
        authorizedSignatory: 'Authorized Client Signatory', signatoryAuthorityDigest: '3'.repeat(64), approvedByUserId: partnerId,
        validFrom: new Date(Date.now() - 3_600_000), validUntil: new Date(Date.now() + 86_400_000),
      },
    });
    await db.nativeRepresentationScan.create({
      data: {
        id: scanId, ...scope, policyId: scanPolicyId, deliverableId: draftId, reviewId: disclosureId, acknowledgementId: ackId,
        mandateId, membershipId: portalMembershipId, membershipVersion: 1, consentReceiptId: firstSignInId,
        actorPortalUserId: portalUserId, actorPortalSessionId: portalSessionId, letterSha256: draftSha256, sourceDigest: '4'.repeat(64),
        scanSha256, signatory: 'Authorized Client Signatory', content: scanPdf, uploadedAt: past,
      },
    });
    await db.nativeRepresentationScanVerification.create({
      data: {
        id: scanVerificationId, ...scope, scanId, policyId: scanPolicyId, assignmentId: partnerAssignmentId, assignmentReceiptId: staffChangeId,
        certificationId: certId, certificationReviewId: certReviewId, actorUserId: partnerId, actorSessionId: randomUUID(), actorEpoch: BigInt(0),
        letterSha256: draftSha256, scanSha256, signatoryAuthorityDigest: '3'.repeat(64),
        reason: 'Partner verified signed management representation scan', reviewed: true,
        verifiedAt: new Date(), receipt: { verificationId: scanVerificationId },
      },
    });
    const releaseInput = { signatureApprovalId: signatureApproval.id,
      expectedSignedReportSha256: signatureApproval.signedReportSha256, requestKey: randomUUID() };
    await withChangedScope(async () => {
      await assert.rejects(issueAuditRelease(partnerId, engagementId, releaseInput), stalePlan);
      assert.equal(await db.auditDeliverableRelease.count({ where: scope }), 0);
    });
    await assert.rejects(issueAuditRelease(partnerId, engagementId, { signatureApprovalId: withdrawnSignature.id,
      expectedSignedReportSha256: withdrawnSignature.signedReportSha256, requestKey: randomUUID() }), /FINAL_BUNDLE_MISSING/);
    const release = await issueAuditRelease(partnerId, engagementId, releaseInput);
    // Once the bundle is issued the client has the report: it can no longer be withdrawn.
    await assert.rejects(applyLifecycleCommand(engagementId, partnerId, { command: 'RETURN_FOR_REWORK', expectedVersion: version,
      idempotencyKey: randomUUID(), reason: 'Too late' }), /REPORT_ALREADY_DELIVERED/);
    await withChangedScope(async () => {
      assert.equal((await issueAuditRelease(partnerId, engagementId, releaseInput)).id, release.id);
      await checkTransition('RELEASE_FINAL_PACKAGE');
    });
    const archiveId = randomUUID();
    await db.recordsArchive.create({
      data: {
        id: archiveId, ...scope, releaseId: release.id, profileId: 'FSA_STATUTORY_ARCHIVE',
        profileVersion: 1, status: 'REVIEWED', createdByUserId: partnerId, createdAt: new Date(),
      },
    });
    await advanceAndVerify('COMPLIANCE_COUNTDOWN', 'RELEASE_FINAL_PACKAGE', partnerId);

    const completed = await db.engagementTransition.findMany({ where: { engagementId,
      command: { in: ['AUTHORIZE_FINAL_REPORT', 'RELEASE_FINAL_PACKAGE'] } }, orderBy: { version: 'asc' } });
    // The first authorization belongs to the withdrawn report and keeps the plan it was given under.
    assert.equal(completed.length, 3);
    for (const step of completed.filter(row => row.createdAt > lastApproval.createdAt))
      assert.equal((step.evidence as { planningApprovalId: string }).planningApprovalId, lastApproval.id);

    // 10. COMPLIANCE_COUNTDOWN -> ARCHIVED_READ_ONLY (LOCK_ARCHIVE)
    // Secondary SharePoint observation stays separate and NEVER inferred from the 60-day timer.
    const countdownOverdue = await canonicalStateDerivation(engagementId, partnerId, new Date(Date.now() + 90 * 86_400_000));
    assert.equal(countdownOverdue.derivedState, 'COMPLIANCE_COUNTDOWN');
    assert.equal(countdownOverdue.secondarySharePointObservation.status, 'NOT_CONFIGURED');
    assert.equal(countdownOverdue.secondarySharePointObservation.inferredFromTimer, false);
    assert.equal(countdownOverdue.archiveLock.locked, false);
    assert.equal(countdownOverdue.archiveLock.deadline?.overdue, true);

    await db.engagement.update({ where: { id: engagementId }, data: { state: 'ARCHIVED_READ_ONLY' } });
    try {
      const driftedArchive = await canonicalStateDerivation(engagementId, partnerId);
      assert.equal(driftedArchive.derivedState, 'COMPLIANCE_COUNTDOWN');
      assert.equal(driftedArchive.driftDetected, true);
    } finally {
      await changeClosedFile(db, tx => tx.engagement.update({ where: { id: engagementId }, data: { state: 'COMPLIANCE_COUNTDOWN' } }));
    }

    // Commit early archive lock -> ARCHIVED_READ_ONLY
    await advanceAndVerify('ARCHIVED_READ_ONLY', 'LOCK_ARCHIVE', partnerId, 'Partner early compliance lock after complete file assembly');
    assert.deepEqual(permittedCommands('ARCHIVED_READ_ONLY'), []);
    assert.equal((await db.recordsArchive.findUniqueOrThrow({ where: { id: archiveId } })).status, 'FROZEN');

    // 11. Terminal ARCHIVED_READ_ONLY + linked amendment leaves original archive FROZEN
    await db.auditArchiveAmendment.create({
      data: { id: randomUUID(), ...scope, requestedByUserId: reviewerId, reason: 'Supplementary regulatory index note' },
    });
    const terminal = await canonicalStateDerivation(engagementId, partnerId);
    assert.equal(terminal.storedState, 'ARCHIVED_READ_ONLY');
    assert.equal(terminal.derivedState, 'ARCHIVED_READ_ONLY');
    assert.equal(terminal.driftDetected, false);
    assert.equal(terminal.archiveLock.locked, true);
    assert.equal(terminal.archiveLock.frozenArchiveCount, 1);
    assert.equal(terminal.archiveLock.unfrozenArchiveCount, 0);
    assert.equal(terminal.archiveLock.amendmentCount, 1);
    assert.equal(terminal.secondarySharePointObservation.status, 'NOT_CONFIGURED');
    assert.equal(terminal.secondarySharePointObservation.inferredFromTimer, false);
    // Replay inconsistent historical rows in isolation. The latest lock must identify this release.
    const lock = await db.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'LOCK_ARCHIVE' } });
    const rollback = new Error('discard inconsistent historical lock');
    const finalRelease = completed.find(step => step.command === 'RELEASE_FINAL_PACKAGE')!;
    for (const [evidence, lockVersion] of [
      [{}, lock.version + 1],
      [{ finalReleaseTransitionId: randomUUID() }, lock.version + 1],
      [{ finalReleaseTransitionId: finalRelease.id }, finalRelease.version],
    ] as const) {
      await assert.rejects(db.$transaction(async tx => {
        await tx.engagementTransition.create({ data: { ...lock, id: randomUUID(), evidence,
          version: lockVersion, createdAt: new Date(lock.createdAt.getTime() + 1000) } });
        const inconsistent = await server.evaluateCanonicalStateDerivation(tx, engagementId, partnerId);
        assert.equal(inconsistent.archiveLock.locked, false);
        assert.equal(inconsistent.derivedState, 'COMPLIANCE_COUNTDOWN');
        assert.equal(inconsistent.driftDetected, true);
        assert.equal(inconsistent.states.find(row => row.state === 'COMPLIANCE_COUNTDOWN')?.exitSatisfied, false);
        throw rollback;
      }), error => error === rollback);
    }
    assert.equal(terminal.states.length, 11);
    for (const s of terminal.states) {
      assert.equal(s.exitSatisfied, true, `expected ${s.state} exitSatisfied`);
    }
  } finally {
    await disconnect?.();
    await container.stop();
  }
});
