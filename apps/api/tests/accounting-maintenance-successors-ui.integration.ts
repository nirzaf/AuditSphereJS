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
import { packageRequestHash } from '../../../packages/server/src/modules/reporting/package-request.js';
import { requiredPackageChecks } from '../../../packages/server/src/modules/reporting/package-validation.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

test('[AC-16] Slice 8 accounting period maintenance, opening bridges, restatements & operational opening successors', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_accounting_slice8')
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
      DEV_AUTH_TOKEN: 'accounting-slice8-token',
      AUTH_PROVIDER: 'development',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const {
      db,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      AccountingMaintenanceAndSuccessorsUiController,
      PERIOD_UI_CONTROLLERS,
      FinancialPackageController,
      calculatePendingPackages,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    @Module({
      controllers: [
        StaffSessionController,
        StaffSignInController,
        AccountingMaintenanceAndSuccessorsUiController,
        ...PERIOD_UI_CONTROLLERS,
        FinancialPackageController,
      ],
      providers: [StaffSessionGuard],
    })
    class AccountingSlice8TestModule {}

    app = await NestFactory.create<NestFastifyApplication>(AccountingSlice8TestModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    process.env.WEB_ORIGIN = origin;

    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const preparerId = randomUUID();
    const reviewerId = randomUUID();
    const now = new Date();
    const pastGrant = new Date(now.getTime() - 60_000);

    await db.firm.create({ data: { id: firmId, name: 'Slice 8 Accounting Firm' } });
    await db.user.createMany({
      data: [
        { id: preparerId, email: 'prep8@firm.test', displayName: 'Preparer Eight', role: 'PREPARER', active: true },
        { id: reviewerId, email: 'rev8@firm.test', displayName: 'Reviewer Eight', role: 'REVIEWER', active: true },
      ],
    });
    await db.client.create({
      data: { id: clientId, firmId, name: 'Doha Marine Services W.L.L.', status: 'ACTIVE' },
    });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2025/2026 Accounting & Audit',
        serviceRoute: 'FinancialStatementAudit',
        state: 'FIELDWORK_EXECUTION',
        version: 1,
      },
    });
    await db.membership.createMany({
      data: [
        { firmId, clientId, engagementId, userId: preparerId, role: 'PREPARER' },
        { firmId, clientId, engagementId, userId: reviewerId, role: 'REVIEWER' },
      ],
    });
    for (const userId of [preparerId, reviewerId]) {
      await db.roleGrant.create({
        data: { firmId, userId, capability: 'PRACTICE_READ', grantedBy: reviewerId, grantedAt: pastGrant, reason: 'session' },
      });
      await db.roleGrant.create({
        data: { firmId, clientId, engagementId, userId, capability: 'ENGAGEMENT_READ', grantedBy: reviewerId, grantedAt: pastGrant, reason: 'read' },
      });
      await db.roleGrant.create({
        data: { firmId, clientId, engagementId, userId, capability: 'ADJUSTMENT_MANAGE', grantedBy: reviewerId, grantedAt: pastGrant, reason: 'manage' },
      });
      if (userId === reviewerId) {
        await db.roleGrant.create({
          data: { firmId, clientId, engagementId, userId, capability: 'ADJUSTMENT_POST', grantedBy: reviewerId, grantedAt: pastGrant, reason: 'review' },
        });
      }
    }

    async function signIn(userId: string) {
      const issued = await createStaffSession(userId, now);
      const xsrf = staffXsrfToken(issued.sessionToken);
      return {
        headers: {
          cookie: `${STAFF_SESSION_COOKIE}=${issued.sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
          'x-xsrf-token': xsrf,
          origin,
        },
      };
    }

    const prepAuth = await signIn(preparerId);
    const revAuth = await signIn(reviewerId);

    const api = async (method: 'GET' | 'POST', url: string, auth: { headers: Record<string, string> }, payload?: unknown) => {
      const res = await fetch(`${origin}${url}`, {
        method,
        headers: { ...auth.headers, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };

    // Seed CLOSED FY2025 period + balanced sealed PeriodDataset + PeriodSourceDecision + 2 immutable FinancialPackages
    const priorPeriodId = randomUUID();
    const datasetId = randomUUID();
    const decisionId = randomUUID();
    const bgOpTb = randomUUID();
    const entityKey = 'DOHA-MARINE-HQ';
    const tbCsvText = [
      'AccountCode,AccountName,Amount,Currency',
      '1200,Trade Receivables,250.000000,QAR',
      '2100,Trade Payables,-250.000000,QAR',
    ].join('\n');
    const tbCsvHash = sha256(tbCsvText);
    const tbNormDigest = sha256('slice8-tb-norm');

    await db.clientReportingPeriod.create({
      data: {
        id: priorPeriodId,
        firmId,
        clientId,
        periodCode: 'FY2025',
        startDate: new Date('2025-01-01T00:00:00.000Z'),
        endDate: new Date('2025-12-31T00:00:00.000Z'),
        currency: 'QAR',
        basis: 'IFRS',
        status: 'ACTIVE',
        revision: 1n,
        createdByUserId: preparerId,
        createdAt: now,
      },
    });
    await db.$transaction(async (tx) => {
      await tx.backgroundOperation.create({
        data: { id: bgOpTb, firmId, clientId, engagementId, type: 'ValidateTrialBalance.v1', state: 'QUEUED' },
      });
      await tx.periodDataset.create({
        data: {
          id: datasetId,
          firmId,
          clientId,
          engagementId,
          periodId: priorPeriodId,
          operationId: bgOpTb,
          revision: 1n,
          sourceFileSha256: tbCsvHash,
          rawFileSha256Hex: tbCsvHash,
          normalizedDatasetDigest: tbNormDigest,
          digestVersion: 'tb-csv-normalized.v3',
          sourceLayout: 'SIGNED_NET',
          importProfileVersion: 'tb-signed-net.v1',
          reviewRevision: sha256('s8-rev'),
          periodRevision: sha256('s8-p-rev'),
          importState: 'LOADING',
          canonicalCsv: tbCsvText,
          formulaEvidence: [],
          currency: 'QAR',
          rowCount: 2,
          importedAt: now,
          importedByUserId: preparerId,
        },
      });
      await tx.periodDatasetRow.createMany({
        data: [
          { id: randomUUID(), datasetId, sourceLine: 2, entity: entityKey, accountCode: '1200', accountName: 'Trade Receivables', amount: '250.000000', currency: 'QAR' },
          { id: randomUUID(), datasetId, sourceLine: 3, entity: entityKey, accountCode: '2100', accountName: 'Trade Payables', amount: '-250.000000', currency: 'QAR' },
        ],
      });
      await tx.periodDataset.update({ where: { id: datasetId }, data: { importState: 'SEALED' } });
      await tx.backgroundOperation.update({
        where: { id: bgOpTb },
        data: {
          state: 'COMPLETED',
          completedAt: now,
          result: { datasetId, revision: '1', digest: tbNormDigest, validationStatus: 'Accepted', balanced: true },
        },
      });
    });
    await db.periodSourceDecision.create({
      data: {
        id: decisionId,
        firmId,
        clientId,
        engagementId,
        datasetId,
        periodId: priorPeriodId,
        currency: 'QAR',
        entity: entityKey,
        sourceIdentityHash: tbNormDigest,
        reviewRevision: sha256('s8-rev'),
        evidenceReference: 'WP-TB-2025',
        acceptedByUserId: reviewerId,
        generation: 1n,
        createdAt: now,
      },
    });

    // Seed Chart, Taxonomy, Mapping, Snapshot & 2 FinancialPackages for FY2025, then mark FY2025 CLOSED (rev 2)
    const chartId = randomUUID();
    const taxonomyId = randomUUID();
    const mappingId = randomUUID();
    const planId = randomUUID();
    const pkgOp1 = randomUUID();
    const pkgOp2 = randomUUID();
    const pkgId1 = randomUUID();
    const pkgId2 = randomUUID();
    const pkgHash1 = sha256('fy2025-package-v1');
    const pkgHash2 = sha256('fy2025-package-v2-restated');

    await db.clientLedgerChart.create({
      data: {
        id: chartId,
        firmId,
        clientId,
        version: 1,
        sourceScope: 'EXTERNAL_SOURCE',
        effectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
        status: 'DRAFT',
        createdByUserId: preparerId,
        createdAt: now,
      },
    });
    await db.taxonomyVersion.create({
      data: {
        id: taxonomyId,
        firmId,
        name: 'IFRS Qatar 2025',
        version: 1,
        status: 'DRAFT',
        createdBy: preparerId,
      },
    });
    await db.taxonomyLine.createMany({ data: [
      { taxonomyVersionId: taxonomyId, code: 'ASSETS-AR', label: 'Trade receivables', statementSection: 'ASSETS', sortOrder: 1 },
      { taxonomyVersionId: taxonomyId, code: 'LIAB-TP', label: 'Trade payables', statementSection: 'LIABILITIES', sortOrder: 2 },
    ] });
    await db.taxonomyVersion.update({ where: { id: taxonomyId }, data: { status: 'APPROVED', approvedBy: reviewerId, approvedAt: now } });
    await db.$executeRawUnsafe('ALTER TABLE "PeriodMapping" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustmentPlan" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustedSnapshot" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "FinancialPackageBuild" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "FinancialPackage" DISABLE TRIGGER USER');
    await db.periodMapping.create({
      data: {
        id: mappingId,
        firmId,
        clientId,
        engagementId,
        decisionId,
        chartId,
        taxonomyId,
        version: 1,
        generation: 1n,
        requestId: randomUUID(),
        requestHash: sha256('map-req'),
        reviewRevision: sha256('map-rev'),
        createdByUserId: preparerId,
        createdAt: now,
        allocationCount: 2,
      },
    });
    await db.periodMappingAllocation.createMany({ data: [
      { mappingId, sourceAccountCode: '1200', destinationCode: 'ASSETS-AR', statementSection: 'ASSETS',
        fraction: '1.000000', rationale: 'Trade receivables', residualPolicy: 'LAST_DESTINATION' },
      { mappingId, sourceAccountCode: '2100', destinationCode: 'LIAB-TP', statementSection: 'LIABILITIES',
        fraction: '1.000000', rationale: 'Trade payables', residualPolicy: 'LAST_DESTINATION' },
    ] });
    await db.adjustmentPlan.create({
      data: {
        id: planId,
        firmId,
        clientId,
        engagementId,
        actorId: preparerId,
        actorEpoch: '1',
        requestId: randomUUID(),
        requestHash: sha256('plan-req'),
        reviewBasis: sha256('plan-rev'),
        reason: 'Fixture adjustment plan',
        evidenceReference: 'WP-PLAN-01',
        createdAt: now,
        decisionId,
        members: [],
      },
    });
    await db.adjustedSnapshot.create({
      data: {
        id: randomUUID(),
        firmId,
        clientId,
        engagementId,
        actorId: reviewerId,
        actorEpoch: '1',
        requestId: randomUUID(),
        requestHash: sha256('snap-req'),
        reviewBasis: sha256('snap-rev'),
        reason: 'Fixture snapshot',
        evidenceReference: 'WP-SNAP-01',
        createdAt: now,
        planId,
        membershipDigest: sha256('snap-members'),
        resultHash: sha256('1200|250.000000\n2100|-250.000000'),
        debits: '250.000000',
        credits: '250.000000',
        appliedCount: 0,
        balances: [{ accountCode: '1200', amount: '250.000000' }, { accountCode: '2100', amount: '-250.000000' }],
      },
    });
    for (const [opId, pkgId, calcHash, gen] of [
      [pkgOp1, pkgId1, pkgHash1, 1n],
      [pkgOp2, pkgId2, pkgHash2, 2n],
    ] as const) {
      const request = { mappingVersionId: mappingId, adjustmentPlanId: planId, framework: 'IFRS',
        periodStart: '2025-01-01', periodEnd: '2025-12-31', templateVersion: 'financial-statement-v1' };
      await db.backgroundOperation.create({
        data: { id: opId, firmId, clientId, engagementId, type: 'BuildFinancialPackage.v1', state: 'COMPLETED', completedAt: now,
          result: { id: pkgId, calculationHash: calcHash } },
      });
      await db.financialPackageBuild.create({
        data: {
          operationId: opId,
          firmId,
          clientId,
          engagementId,
          actorId: preparerId,
          mappingId,
          planId,
          generation: gen,
          requestHash: packageRequestHash(request),
          request,
        },
      });
      await db.financialPackage.create({
        data: {
          id: pkgId,
          operationId: opId,
          calculationHash: calcHash,
          currency: 'QAR',
          lines: [{ code: '1200', amount: '250.000000' }],
          statementTotals: [{ section: 'ASSETS', total: '250.000000' }],
          validations: requiredPackageChecks.map(code => ({ code, passed: true })),
          supplementaryHash: sha256('slice8-supplementary-' + pkgId),
          cashFlow: [],
        },
      });
    }
    // The seeded mapping and chart are now genuine package/comparative inputs.
    await db.clientLedgerAccount.create({ data: { id: randomUUID(), firmId, clientId, chartId,
      stableIdentity: '1200', accountCode: '1200', accountName: 'Trade Receivables', accountType: 'ASSET',
      normalBalance: 'DEBIT', isPosting: true, status: 'ACTIVE', createdByUserId: preparerId, createdAt: now } });
    await db.clientLedgerChart.update({ where: { id: chartId }, data: { status: 'APPROVED', publishedAt: now,
      publishedByUserId: reviewerId, publicationDigest: sha256('slice8-chart-publication') } });
    await db.periodMappingReview.create({ data: { mappingId, reviewedByUserId: reviewerId, reviewedAt: now,
      reviewRevision: sha256('map-rev') } });
    await db.$executeRawUnsafe('ALTER TABLE "FinancialPackage" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "FinancialPackageBuild" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustedSnapshot" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustmentPlan" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "PeriodMapping" ENABLE TRIGGER USER');

    await db.clientReportingPeriod.update({
      where: { id: priorPeriodId },
      data: { status: 'CLOSED', revision: 2n },
    });

    // 1 & 2. GET period-maintenance/clients/:id and /context
    const ctx1 = await api('GET', `/api/ui/accounting/period-maintenance/clients/${clientId}`, prepAuth);
    assert.equal(ctx1.status, 200);
    assert.equal(ctx1.body.periods.length, 1);
    assert.equal(ctx1.body.periods[0].packages.length, 2);

    const ctx2 = await api('GET', `/api/ui/accounting/period-maintenance/clients/${clientId}/context`, prepAuth);
    assert.equal(ctx2.status, 200);
    assert.equal(ctx2.body.periods[0].periodCode, 'FY2025');
    assert.equal(ctx2.body.restatements.length, 0);
    // Source PeriodMaintenanceQuery.OverviewAsync: every scoped period and restatement, "—" without a predecessor.
    const overview = (auth: { headers: Record<string, string> }) => api('GET', '/api/ui/accounting/period-maintenance', auth);
    const ov0 = await overview(prepAuth);
    assert.equal(ov0.status, 200, JSON.stringify(ov0.body));
    assert.deepEqual(ov0.body.clients, [{ id: clientId, name: 'Doha Marine Services W.L.L.' }]);
    assert.deepEqual(ov0.body.periods.map((p: { periodCode: string; status: string; revision: number; priorPeriodCode: string }) =>
      [p.periodCode, p.status, p.revision, p.priorPeriodCode]), [['FY2025', 'CLOSED', 2, '\u2014']]);
    assert.deepEqual(ov0.body.restatements, []);
    assert.equal((await api('GET', '/api/ui/accounting/period-maintenance?clientId=' + clientId, prepAuth)).status, 400);
    assert.equal((await api('GET', '/api/ui/accounting/period-maintenance', { headers: { origin } })).status, 401);
    // Read-only engagement access without preparation or review authority does not reach period maintenance.
    const readerId = randomUUID();
    await db.user.create({ data: { id: readerId, email: 'read8@firm.test', displayName: 'Reader Eight', role: 'PREPARER', active: true } });
    await db.membership.create({ data: { firmId, clientId, engagementId, userId: readerId, role: 'PREPARER' } });
    await db.roleGrant.createMany({ data: [
      { firmId, userId: readerId, capability: 'PRACTICE_READ', grantedBy: reviewerId, grantedAt: pastGrant, reason: 'session' },
      { firmId, clientId, engagementId, userId: readerId, capability: 'ENGAGEMENT_READ', grantedBy: reviewerId, grantedAt: pastGrant, reason: 'read' },
    ] });
    const readerDenied = await overview(await signIn(readerId));
    assert.equal(readerDenied.status, 403);
    assert.equal(readerDenied.body.code, 'scope.denied');
    // AC-16 package inputs: before any restatement both validated FY2025 packages are candidate comparatives.
    const packageInputs = () => api('GET', `/api/ui/engagements/${engagementId}/financial-package-inputs`, prepAuth);
    const comparativesBefore = await packageInputs();
    assert.equal(comparativesBefore.status, 200);
    assert.deepEqual(comparativesBefore.body.comparatives.map((c: { id: string }) => c.id).sort(), [pkgId1, pkgId2].sort());
    assert.equal(comparativesBefore.body.comparatives.every((c: { restated: boolean }) => c.restated === false), true);

    // 11. GET clients/:id/periods/:periodId/sources
    const sourcesRes = await api('GET', `/api/ui/accounting/clients/${clientId}/periods/${priorPeriodId}/sources`, prepAuth);
    assert.equal(sourcesRes.status, 200);
    assert.equal(sourcesRes.body.periodId, priorPeriodId);
    assert.equal(sourcesRes.body.revision, '2');
    assert.equal(sourcesRes.body.items.length, 2);

    // The screens read the state of the action before each preview.
    const stateOf = (auth: { headers: Record<string, string> }, query: string) => api('GET', `/api/ui/accounting/period-maintenance/clients/${clientId}/state?${query}`, auth);
    for (const action of ['ROLL_FORWARD', 'CREATE_RESTATEMENT']) {
      const { status, body: { reviewBasis, ...state } } = await stateOf(prepAuth, `action=${action}&periodId=${priorPeriodId}`);
      assert.equal(status, 200);
      assert.match(reviewBasis, /^[a-f0-9]{64}$/);
      assert.deepEqual(state, { clientId, action, periodId: priorPeriodId, restatementId: null, canProceed: true, blockers: [] });
    }
    assert.equal((await stateOf(prepAuth, `action=ROLL_FORWARD&periodId=${randomUUID()}`)).status, 403);
    assert.equal((await stateOf(prepAuth, `action=APPROVE_RESTATEMENT&restatementId=${randomUUID()}`)).status, 403);

    // 3, 4, 5. Period maintenance ROLL_FORWARD preview -> actions -> idempotent replay -> receipt lookup
    const rfReqId = randomUUID();
    const rfReviewBasis = sha256('rf-review-basis');
    const rfIntent = {
      requestId: rfReqId,
      reviewBasis: rfReviewBasis,
      action: 'ROLL_FORWARD',
      rollForward: {
        clientId,
        priorPeriodId,
        periodCode: 'FY2026',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        basis: 'IFRS',
        currency: 'QAR',
        sourceHash: pkgHash1,
        priorClosingAmount: '250.00',
        currentOpeningAmount: '250.000000',
        evidenceReference: 'WP-RF-2026',
        sourcePackageId: pkgId1,
        expectedPriorRevision: 2,
      },
      restatement: null,
      restatementId: null,
      reviewed: false,
      expectedRequestHash: null,
    };
    const rfPreview = await api('POST', `/api/ui/accounting/period-maintenance/clients/${clientId}/preview`, prepAuth, rfIntent);
    assert.equal(rfPreview.status, 200);
    assert.equal(rfPreview.body.value.state.canProceed, true);
    assert.equal(rfPreview.body.value.approvalDetail, null);

    const rfActionPayload = {
      ...rfPreview.body.value.canonicalInput,
      reviewed: true,
      expectedRequestHash: rfPreview.body.value.requestHash,
    };
    const rfExec = await api('POST', `/api/ui/accounting/period-maintenance/clients/${clientId}/actions`, prepAuth, rfActionPayload);
    assert.equal(rfExec.status, 200);
    assert.equal(rfExec.body.value.result.status, 'DRAFT');
    const successorPeriodId = rfExec.body.value.result.periodId as string;
    assert.notEqual(successorPeriodId, priorPeriodId);

    // Idempotent retry
    const rfReplay = await api('POST', `/api/ui/accounting/period-maintenance/clients/${clientId}/actions`, prepAuth, rfActionPayload);
    assert.equal(rfReplay.status, 200);
    assert.equal(rfReplay.body.value.id, rfExec.body.value.id);

    // Receipt lookup
    const rfReceipt = await api(
      'GET',
      `/api/ui/accounting/period-maintenance/clients/${clientId}/receipts/${rfReqId}?requestHash=${rfPreview.body.value.requestHash}`,
      prepAuth,
    );
    assert.equal(rfReceipt.status, 200);
    assert.equal(rfReceipt.body.found, true);
    assert.equal(rfReceipt.body.receipt.result.periodId, successorPeriodId);

    // 12. POST clients/:id/opening-bridges/:bridgeId/approve (self-review 409, reviewer 200)
    const bridge = await db.clientPeriodRollforwardReceipt.findUniqueOrThrow({ where: { successorPeriodId } });
    assert.equal(bridge.residual.toFixed(6), '0.000000');
    assert.equal(bridge.status, 'RECONCILED');
    const bridgeSelf = await api(
      'POST',
      `/api/ui/accounting/clients/${clientId}/opening-bridges/${bridge.id}/approve`,
      prepAuth,
      { sourceHash: bridge.sourceHash, reviewed: true, priorRevision: '2', reason: null },
    );
    assert.equal(bridgeSelf.status, 403); // preparer lacks review authority

    const bridgeOk = await api(
      'POST',
      `/api/ui/accounting/clients/${clientId}/opening-bridges/${bridge.id}/approve`,
      revAuth,
      { sourceHash: bridge.sourceHash, reviewed: true, priorRevision: '2', reason: null },
    );
    assert.equal(bridgeOk.status, 200);
    assert.equal(bridgeOk.body.value.status, 'APPROVED');

    // 3, 4 (CREATE_RESTATEMENT & APPROVE_RESTATEMENT via period-maintenance)
    const crReqId = randomUUID();
    const crBasis = sha256('cr-basis');
    const crIntent = {
      requestId: crReqId,
      reviewBasis: crBasis,
      action: 'CREATE_RESTATEMENT',
      rollForward: null,
      restatement: {
        clientId,
        periodId: priorPeriodId,
        originalPackageId: pkgId1,
        revisedPackageId: pkgId2,
        revisedBasis: 'IFRS-2025-RESTATED',
        reason: 'IAS 8 prior-period classification adjustment.',
        evidenceReference: 'WP-IAS8-01',
        changeType: 'RESTATED_ERROR',
        affectedPeriods: 'FY2025',
      },
      restatementId: null,
      reviewed: false,
      expectedRequestHash: null,
    };
    const crPrev = await api('POST', `/api/ui/accounting/period-maintenance/clients/${clientId}/preview`, prepAuth, crIntent);
    assert.equal(crPrev.status, 200);
    assert.equal(crPrev.body.value.state.canProceed, true);

    const crExec = await api('POST', `/api/ui/accounting/period-maintenance/clients/${clientId}/actions`, prepAuth, {
      ...crPrev.body.value.canonicalInput,
      reviewed: true,
      expectedRequestHash: crPrev.body.value.requestHash,
    });
    assert.equal(crExec.status, 200);
    assert.equal(crExec.body.value.result.status, 'SUBMITTED');
    const restatementId1 = crExec.body.value.result.restatementId as string;
    type OverviewRestatement = { id: string; periodCode: string; status: string; canReview: boolean };
    const restatementRow = async (auth: { headers: Record<string, string> }) => {
      const view = await overview(auth);
      assert.equal(view.status, 200, JSON.stringify(view.body));
      return (view.body.restatements as OverviewRestatement[]).find((r) => r.id === restatementId1);
    };
    // Only an independent reviewer may review a submitted restatement; its preparer may not.
    assert.deepEqual(await restatementRow(revAuth), { ...(await restatementRow(revAuth))!, periodCode: 'FY2025', status: 'SUBMITTED', canReview: true });
    assert.equal((await restatementRow(prepAuth))?.canReview, false);

    const approvalState = await stateOf(revAuth, `action=APPROVE_RESTATEMENT&restatementId=${restatementId1}`);
    assert.deepEqual([approvalState.status, approvalState.body.periodId, approvalState.body.restatementId, approvalState.body.canProceed], [200, priorPeriodId, restatementId1, true]);
    assert.equal((await stateOf(prepAuth, `action=APPROVE_RESTATEMENT&restatementId=${restatementId1}`)).status, 403);

    const arReqId = randomUUID();
    const arBasis = sha256('ar-basis');
    const arIntent = {
      requestId: arReqId,
      reviewBasis: arBasis,
      action: 'APPROVE_RESTATEMENT',
      rollForward: null,
      restatement: null,
      restatementId: restatementId1,
      reviewed: false,
      expectedRequestHash: null,
    };
    const arPrev = await api('POST', `/api/ui/accounting/period-maintenance/clients/${clientId}/preview`, revAuth, arIntent);
    assert.equal(arPrev.status, 200);
    assert.equal(arPrev.body.value.state.canProceed, true);
    assert.equal(arPrev.body.value.approvalDetail.restatementId, restatementId1);

    const arExec = await api('POST', `/api/ui/accounting/period-maintenance/clients/${clientId}/actions`, revAuth, {
      ...arPrev.body.value.canonicalInput,
      reviewed: true,
      expectedRequestHash: arPrev.body.value.requestHash,
    });
    assert.equal(arExec.status, 200);
    assert.equal(arExec.body.value.result.status, 'APPROVED');
    const approvedRow = await restatementRow(revAuth);
    assert.deepEqual([approvedRow?.status, approvedRow?.canReview], ['APPROVED', false]);
    const rolled = (await overview(prepAuth)).body.periods as { periodCode: string; priorPeriodCode: string }[];
    assert.deepEqual(rolled.find((p) => p.periodCode === 'FY2026')?.priorPeriodCode, 'FY2025');

    // 13 & 14. Direct POST clients/:id/restatements & POST restatements/:id/approve
    const directRest = await api('POST', `/api/ui/accounting/clients/${clientId}/restatements`, prepAuth, {
      periodId: priorPeriodId,
      originalPackageId: pkgId1,
      revisedPackageId: pkgId2,
      revisedBasis: 'IFRS-2025-RECLASS',
      reason: 'Reclassification disclosure alignment.',
      evidenceReference: 'WP-IAS8-02',
      changeType: 'RECLASSIFIED',
      affectedPeriods: 'FY2025',
    });
    assert.equal(directRest.status, 200);
    const restatementId2 = directRest.body.value.id as string;

    const directAppSelf = await api('POST', `/api/ui/accounting/restatements/${restatementId2}/approve`, prepAuth, {
      rationale: 'Self approval attempt',
    });
    assert.equal(directAppSelf.status, 403);

    const directAppOk = await api('POST', `/api/ui/accounting/restatements/${restatementId2}/approve`, revAuth, {
      rationale: 'Independently reviewed and approved.',
      reviewed: true,
    });
    assert.equal(directAppOk.status, 200);
    assert.equal(directAppOk.body.value.status, 'APPROVED');
    // AC-16 comparative evidence: the approved restatement supersedes pkgId1; only the restated pkgId2
    // remains selectable and carries its restatement identity. A superseded selection is refused and
    // the restated package validates with its restatement binding.
    const comparativesAfter = await packageInputs();
    assert.equal(comparativesAfter.status, 200);
    assert.deepEqual(comparativesAfter.body.comparatives.map((c: { id: string }) => c.id), [pkgId2]);
    assert.equal(comparativesAfter.body.comparatives[0].restated, true);
    assert.ok([restatementId1, restatementId2].includes(comparativesAfter.body.comparatives[0].restatementId));
    assert.ok(['IFRS-2025-RESTATED', 'IFRS-2025-RECLASS'].includes(comparativesAfter.body.comparatives[0].restatementBasis));
    const { comparativeSource } = await import('../../../packages/server/src/modules/reporting/package-comparative.js');
    const comparativeRequest = (packageId: string, periodStart: string, periodEnd: string) => ({
      mappingVersionId: mappingId, adjustmentPlanId: planId, framework: 'IFRS', periodStart, periodEnd,
      templateVersion: 'financial-statement-v1',
      supplementaryInformation: { comparative: { packageId, basis: 'AS_REPORTED', evidenceReference: 'Restated prior close evidence' } },
    }) as never;
    const comparativeScope = { firmId, clientId, engagementId };
    await assert.rejects(comparativeSource(db, comparativeScope, preparerId,
      comparativeRequest(pkgId1, '2026-01-01', '2026-12-31'), 'QAR'), /superseded by an approved restatement/i);
    const restatedSource = await comparativeSource(db, comparativeScope, preparerId,
      comparativeRequest(pkgId2, '2026-01-01', '2026-12-31'), 'QAR');
    assert.equal(restatedSource?.id, pkgId2);
    assert.ok(restatedSource?.restatement?.id === restatementId1 || restatedSource?.restatement?.id === restatementId2);
    assert.ok(restatedSource?.restatement?.evidenceReference);
    // AC-16: complete the FY2026 package/comparative chain so a real package can be built from the
    // restated FY2025 comparative and the reconciled FY2026 opening bridge (prior closing 250, opening 250).
    const fy26DatasetId = randomUUID();
    const fy26DecisionId = randomUUID();
    const fy26MappingId = randomUUID();
    const fy26PlanId = randomUUID();
    const fy26ValidationOp = randomUUID();
    const fy26CsvText = tbCsvText.replace('Trade Receivables', 'Trade Receivables 2026');
    const fy26Hash = sha256(fy26CsvText);
    await db.$transaction(async (tx) => {
      await tx.backgroundOperation.create({ data: { id: fy26ValidationOp, firmId, clientId, engagementId,
        type: 'ValidateTrialBalance.v1', state: 'QUEUED' } });
      await tx.periodDataset.create({ data: { id: fy26DatasetId, firmId, clientId, engagementId, periodId: successorPeriodId,
        operationId: fy26ValidationOp, revision: 1n, sourceFileSha256: fy26Hash, rawFileSha256Hex: fy26Hash,
        normalizedDatasetDigest: fy26Hash, digestVersion: 'tb-csv-normalized.v3', sourceLayout: 'SIGNED_NET',
        importProfileVersion: 'tb-signed-net.v1', reviewRevision: sha256('s8-rev'), periodRevision: sha256('s8-p-rev'),
        importState: 'LOADING', canonicalCsv: fy26CsvText, formulaEvidence: [], currency: 'QAR', rowCount: 2,
        importedAt: now, importedByUserId: preparerId } });
      await tx.periodDatasetRow.createMany({ data: [
        { id: randomUUID(), datasetId: fy26DatasetId, sourceLine: 2, entity: entityKey, accountCode: '1200', accountName: 'Trade Receivables', amount: '250.000000', currency: 'QAR' },
        { id: randomUUID(), datasetId: fy26DatasetId, sourceLine: 3, entity: entityKey, accountCode: '2100', accountName: 'Trade Payables', amount: '-250.000000', currency: 'QAR' },
      ] });
      await tx.periodDataset.update({ where: { id: fy26DatasetId }, data: { importState: 'SEALED' } });
      await tx.backgroundOperation.update({ where: { id: fy26ValidationOp }, data: { state: 'COMPLETED', completedAt: now,
        result: { datasetId: fy26DatasetId, revision: '1', digest: fy26Hash, validationStatus: 'Accepted', balanced: true } } });
    });
    await db.periodSourceDecision.create({ data: { id: fy26DecisionId, firmId, clientId, engagementId,
      datasetId: fy26DatasetId, periodId: successorPeriodId, currency: 'QAR', entity: entityKey,
      sourceIdentityHash: fy26Hash, reviewRevision: sha256('s8-rev'), evidenceReference: 'WP-TB-2026',
      acceptedByUserId: reviewerId, generation: 2n, createdAt: now } });
    await db.$executeRawUnsafe('ALTER TABLE "PeriodMapping" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustmentPlan" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustedSnapshot" DISABLE TRIGGER USER');
    await db.periodMapping.create({ data: { id: fy26MappingId, firmId, clientId, engagementId, decisionId: fy26DecisionId,
      chartId, taxonomyId, version: 2, generation: 2n, requestId: randomUUID(), requestHash: sha256('map2-req'),
      reviewRevision: sha256('map2-rev'), createdByUserId: preparerId, createdAt: now, allocationCount: 2 } });
    await db.periodMappingAllocation.createMany({ data: [
      { mappingId: fy26MappingId, sourceAccountCode: '1200', destinationCode: 'ASSETS-AR', statementSection: 'ASSETS',
        fraction: '1.000000', rationale: 'Trade receivables', residualPolicy: 'LAST_DESTINATION' },
      { mappingId: fy26MappingId, sourceAccountCode: '2100', destinationCode: 'LIAB-TP', statementSection: 'LIABILITIES',
        fraction: '1.000000', rationale: 'Trade payables', residualPolicy: 'LAST_DESTINATION' },
    ] });
    await db.adjustmentPlan.create({ data: { id: fy26PlanId, firmId, clientId, engagementId, actorId: preparerId,
      actorEpoch: '1', requestId: randomUUID(), requestHash: sha256('plan2-req'), reviewBasis: sha256('plan2-rev'),
      reason: 'FY2026 fixture adjustment plan', evidenceReference: 'WP-PLAN-2026', createdAt: now,
      decisionId: fy26DecisionId, members: [] } });
    await db.adjustedSnapshot.create({ data: { id: randomUUID(), firmId, clientId, engagementId, actorId: reviewerId,
      actorEpoch: '1', requestId: randomUUID(), requestHash: sha256('snap2-req'), reviewBasis: sha256('snap2-rev'),
      reason: 'FY2026 fixture snapshot', evidenceReference: 'WP-SNAP-2026', createdAt: now, planId: fy26PlanId,
      membershipDigest: sha256('snap2-members'), resultHash: sha256('1200|250.000000\n2100|-250.000000'),
      debits: '250.000000', credits: '250.000000', appliedCount: 0,
      balances: [{ accountCode: '1200', amount: '250.000000' }, { accountCode: '2100', amount: '-250.000000' }] } });
    await db.periodMappingReview.create({ data: { mappingId: fy26MappingId, reviewedByUserId: reviewerId,
      reviewedAt: now, reviewRevision: sha256('map2-rev') } });
    await db.$executeRawUnsafe('ALTER TABLE "PeriodMapping" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustmentPlan" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "AdjustedSnapshot" ENABLE TRIGGER USER');
    // The FY2026 opening bridge (roll-forward to FY2026) reconciles prior closing 250.00 to opening 250.00.
    assert.equal(restatedSource?.openingBridge?.status, 'RECONCILED');
    const packageSchedules = (packageId: string) => ({
      cashBeginning: '250.000000', cashEnding: '250.000000', cashAccountCodes: ['1200'],
      openingCashEvidenceReferences: ['WP-CASH-OPEN'], closingCashEvidenceReferences: ['WP-CASH-CLOSE'],
      cashFlowLines: [{ section: 'OPERATING', description: 'Opening cash in the fixture', amount: '0', isNonCash: false,
        movementDate: '2026-06-30', activityCode: 'OPEN', sourceReferences: ['WP-CASH-1'],
        classificationRationale: 'Opening cash only' }],
      disclosures: [{ code: 'DISC-1', response: 'Fixture disclosure response', notApplicable: false }],
      equityLines: [{ lineCode: 'EQ', description: 'Opening equity', openingAmount: '0', profitOrLossAmount: '0',
        ociAmount: '0', capitalMovementAmount: '0', dividendsAmount: '0', closingAmount: '0', evidenceReference: 'WP-EQ-1' }],
      comparative: { packageId, basis: 'AS_REPORTED', evidenceReference: 'Restated FY2025 comparative' },
    });
    const packageBuildBody = (packageId: string) => ({
      mappingVersionId: fy26MappingId, adjustmentPlanId: fy26PlanId, framework: 'IFRS',
      periodStart: '2026-01-01', periodEnd: '2026-12-31', templateVersion: 'financial-statement-v1',
      supplementaryInformation: packageSchedules(packageId),
    });
    const supersededBuild = await api('POST', '/api/ui/accounting/packages/builds', prepAuth, packageBuildBody(pkgId1));
    assert.equal(supersededBuild.status, 400, JSON.stringify(supersededBuild.body));
    assert.match(JSON.stringify(supersededBuild.body), /superseded by an approved restatement/i);
    const buildRes = await api('POST', '/api/ui/accounting/packages/builds', prepAuth, packageBuildBody(pkgId2));
    assert.equal(buildRes.status, 200, JSON.stringify(buildRes.body));
    const buildOperationId = buildRes.body.value as string;
    assert.equal(await calculatePendingPackages(), 1);
    const buildStatus = await api('GET', `/api/ui/engagements/${engagementId}/financial-package-builds/${buildOperationId}`, prepAuth);
    assert.equal(buildStatus.status, 200);
    assert.equal(buildStatus.body.status, 'COMPLETED');
    const builtPackageId = buildStatus.body.packageId as string;
    assert.ok(builtPackageId);
    const builtDetail = await api('GET', `/api/ui/accounting/packages/${builtPackageId}`, prepAuth);
    assert.equal(builtDetail.status, 200);
    assert.equal(builtDetail.body.comparativePackageId, pkgId2);
    assert.equal(builtDetail.body.comparativeRestatement.id, restatedSource?.restatement?.id);
    assert.equal(builtDetail.body.comparativeRestatement.revisedBasis, restatedSource?.restatement?.revisedBasis);
    assert.equal(builtDetail.body.comparativeRestatement.evidenceReference, restatedSource?.restatement?.evidenceReference);
    assert.equal(builtDetail.body.comparativeOpeningBridge.id, restatedSource?.openingBridge?.id);
    assert.equal(builtDetail.body.comparativeOpeningBridge.status, 'RECONCILED');
    assert.match(String(builtDetail.body.calculationHash), /^[a-f0-9]{64}$/);
    assert.match(String(builtDetail.body.supplementaryHash), /^[a-f0-9]{64}$/);
    assert.ok(builtDetail.body.validations.some((v: { code: string; passed: boolean }) => v.code === 'COMPARATIVE_BOUND' && v.passed));
    assert.equal(builtDetail.body.status, 'REVIEW_REQUIRED');
    const lineageCheck = builtDetail.body.validations.find((v: { code: string }) => v.code === 'CASH_FLOW_SOURCE_LINEAGE');
    assert.equal(lineageCheck?.passed, false);

    // 6-10. Operational Opening Successors (catalog -> preview -> create -> view -> approve)
    const catRes = await api(
      'GET',
      `/api/ui/accounting/clients/${clientId}/operational-opening-successors/catalog/${successorPeriodId}?page=0&pageSize=5`,
      prepAuth,
    );
    assert.equal(catRes.status, 200);
    assert.equal(catRes.body.origin, 'NONE');
    assert.equal(catRes.body.canPrepare, true);
    assert.equal(catRes.body.sources.length, 1);
    assert.equal(catRes.body.sources[0].eligible, true);

    const succReqId = randomUUID();
    const succPreviewPayload = {
      requestId: succReqId,
      clientId,
      engagementId,
      periodId: successorPeriodId,
      expectedPeriodRevision: catRes.body.periodRevision,
      priorPeriodId,
      expectedPriorPeriodRevision: catRes.body.priorPeriodRevision,
      nativeTrialBalanceDatasetId: datasetId,
      expectedSourceIdentityHash: tbNormDigest,
      evidenceReference: 'WP-OPEN-2026',
      reviewed: false,
    };
    const succPrevRes = await api(
      'POST',
      `/api/ui/accounting/clients/${clientId}/operational-opening-successors/preview`,
      prepAuth,
      succPreviewPayload,
    );
    assert.equal(succPrevRes.status, 200);
    const succPrev = succPrevRes.body.value;
    assert.equal(succPrev.ready, true);
    assert.equal(succPrev.lines.length, 2);
    assert.equal(succPrev.controls.length, 2);

    const succCreatePayload = {
      ...succPreviewPayload,
      reviewBasis: succPrev.reviewBasis,
      reviewed: true,
    };
    const succCreateRes = await api(
      'POST',
      `/api/ui/accounting/clients/${clientId}/operational-opening-successors/create`,
      prepAuth,
      succCreatePayload,
    );
    assert.equal(succCreateRes.status, 200);
    const openingId = succCreateRes.body.value.openingId as string;

    // Idempotent create retry
    const succCreateReplay = await api(
      'POST',
      `/api/ui/accounting/clients/${clientId}/operational-opening-successors/create`,
      prepAuth,
      succCreatePayload,
    );
    assert.equal(succCreateReplay.status, 200);
    assert.equal(succCreateReplay.body.value.openingId, openingId);

    // GET view
    const succViewRes = await api(
      'GET',
      `/api/ui/accounting/clients/${clientId}/operational-opening-successors/${openingId}`,
      revAuth,
    );
    assert.equal(succViewRes.status, 200);
    assert.equal(succViewRes.body.isCurrent, true);
    assert.equal(succViewRes.body.opening.id, openingId);
    assert.equal(succViewRes.body.opening.approvedByUserId, null);

    // POST approve
    const succAppReqId = randomUUID();
    const succAppRes = await api(
      'POST',
      `/api/ui/accounting/clients/${clientId}/operational-opening-successors/${openingId}/approve`,
      revAuth,
      {
        requestId: succAppReqId,
        clientId,
        engagementId,
        openingId,
        expectedPeriodRevision: succViewRes.body.opening.periodRevision,
        expectedOpeningManifestHash: succViewRes.body.opening.manifestSha256,
        expectedSuccessorProofHash: succViewRes.body.proofHash,
        reviewed: true,
      },
    );
    assert.equal(succAppRes.status, 200);
    assert.equal(succAppRes.body.value.status, 'APPROVED');

    const succViewAfter = await api(
      'GET',
      `/api/ui/accounting/clients/${clientId}/operational-opening-successors/${openingId}`,
      revAuth,
    );
    assert.equal(succViewAfter.status, 200);
    assert.equal(succViewAfter.body.opening.approvedByUserId, reviewerId);

    // AC-16: a differing opening is preserved as an UNEXPLAINED residual; approval is refused
    // until it is reconciled, rather than silently substituting the prior closing balance.
    const differencePriorId = randomUUID();
    await db.clientReportingPeriod.create({
      data: {
        id: differencePriorId,
        firmId,
        clientId,
        periodCode: 'FY2027',
        startDate: new Date('2027-01-01T00:00:00.000Z'),
        endDate: new Date('2027-12-31T00:00:00.000Z'),
        currency: 'QAR',
        basis: 'IFRS',
        status: 'CLOSED',
        revision: 1n,
        createdByUserId: preparerId,
        createdAt: now,
      },
    });
    const differenceRequestId = randomUUID();
    const differenceIntent = {
      requestId: differenceRequestId,
      reviewBasis: sha256('rf-difference-review-basis'),
      action: 'ROLL_FORWARD',
      rollForward: {
        clientId,
        priorPeriodId: differencePriorId,
        periodCode: 'FY2028',
        startDate: '2028-01-01',
        endDate: '2028-12-31',
        basis: 'IFRS',
        currency: 'QAR',
        sourceHash: sha256('ac16-opening-difference-source'),
        priorClosingAmount: '100.00',
        currentOpeningAmount: '125.50',
        evidenceReference: 'WP-RF-2028-DIFF',
        sourcePackageId: null,
        expectedPriorRevision: 1,
      },
      restatement: null,
      restatementId: null,
      reviewed: false,
      expectedRequestHash: null,
    };
    const differencePreview = await api(
      'POST',
      `/api/ui/accounting/period-maintenance/clients/${clientId}/preview`,
      prepAuth,
      differenceIntent,
    );
    assert.equal(differencePreview.status, 200);
    assert.equal(differencePreview.body.value.state.canProceed, true);
    const differenceExec = await api(
      'POST',
      `/api/ui/accounting/period-maintenance/clients/${clientId}/actions`,
      prepAuth,
      {
        ...differencePreview.body.value.canonicalInput,
        reviewed: true,
        expectedRequestHash: differencePreview.body.value.requestHash,
      },
    );
    assert.equal(differenceExec.status, 200);
    const differencePeriodId = differenceExec.body.value.result.periodId as string;
    const differenceBridge = await db.clientPeriodRollforwardReceipt.findUniqueOrThrow({
      where: { successorPeriodId: differencePeriodId },
    });
    assert.equal(differenceBridge.residual.toFixed(6), '25.500000');
    assert.equal(differenceBridge.status, 'UNEXPLAINED');
    const differenceApproval = await api(
      'POST',
      `/api/ui/accounting/clients/${clientId}/opening-bridges/${differenceBridge.id}/approve`,
      revAuth,
      { sourceHash: differenceBridge.sourceHash, reviewed: true, priorRevision: '1', reason: null },
    );
    assert.equal(differenceApproval.status, 409);
    assert.equal(differenceApproval.body.code, 'gate.blocked');
    assert.match(differenceApproval.body.message, /unexplained opening balance residual/i);
    assert.equal(await db.clientOpeningBridgeReview.count({ where: { bridgeId: differenceBridge.id } }), 0);
    // AC-16: the accounting workspace read exposes retained opening bridges with residual/status and
    // a review state derived from the retained review chain and the current prior-period basis.
    for (const userId of [preparerId, reviewerId]) {
      await db.roleGrant.create({ data: { firmId, clientId, userId, capability: 'FIELDWORK_WRITE',
        grantedBy: reviewerId, grantedAt: pastGrant, reason: 'opening bridge workspace read' } });
    }
    const wsPrep = await api('GET', `/api/ui/accounting/clients/${clientId}`, prepAuth);
    assert.equal(wsPrep.status, 200);
    const wsRev = await api('GET', `/api/ui/accounting/clients/${clientId}`, revAuth);
    assert.equal(wsRev.status, 200);
    assert.equal(wsRev.body.canReviewOpening, true);
    assert.equal(wsPrep.body.canReviewOpening, false);
    assert.equal(wsRev.body.openingBridges.length, 2);
    const listedDifference = wsRev.body.openingBridges.find((b: { id: string }) => b.id === differenceBridge.id);
    assert.ok(listedDifference);
    assert.deepEqual([listedDifference.periodId, listedDifference.priorPeriodId, listedDifference.status,
      listedDifference.priorClosing, listedDifference.currentOpening, listedDifference.residual,
      listedDifference.current, listedDifference.canReview, listedDifference.approvedBy, listedDifference.currentReviewId],
      [differencePeriodId, differencePriorId, 'UNEXPLAINED', '100.000000', '125.500000', '25.500000', false, false, null, null]);
    assert.match(listedDifference.reviewBlocker, /unexplained opening balance residual/i);
    const listedApproved = wsRev.body.openingBridges.find((b: { id: string }) => b.id === bridge.id);
    assert.ok(listedApproved);
    assert.equal(listedApproved.status, 'RECONCILED');
    assert.equal(listedApproved.residual, '0.000000');
    assert.equal(listedApproved.priorRevision, '2');
    assert.equal(listedApproved.approvedBy, reviewerId);
    assert.ok(listedApproved.approvedAt);
    // The approved FY2025 restatement supersedes the source package the FY2026 opening was tied to:
    // the retained review is no longer current and the reviewer can revalidate against the restated close.
    assert.equal(listedApproved.current, false);
    assert.equal(listedApproved.canReview, true);
    assert.equal(listedApproved.currentReviewId, null);
    assert.match(listedApproved.reviewBlocker, /restated/i);
    assert.equal(wsPrep.body.openingBridges.find((b: { id: string }) => b.id === bridge.id).canReview, false);
    // AC-16: FY2028 has a 25.500000 UNEXPLAINED opening bridge; a comparative for that period is refused
    // until the opening residual is reconciled, so bridged figures are never silently substituted.
    await assert.rejects(comparativeSource(db, comparativeScope, preparerId,
      comparativeRequest(pkgId2, '2028-01-01', '2028-12-31'), 'QAR'), /unexplained opening balance residual/i);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
