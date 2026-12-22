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
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

test('[AC-20] [AC-21] Slice 7 fieldwork procedures (ad-hoc edit, tailor, evidence), subsequent-match & schedule-intake lifecycle', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_fieldwork_proc_intake')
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
      DEV_AUTH_TOKEN: 'fieldwork-intake-token',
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
      WorkprogramUiController,
      FieldworkProgramUiController,
      FieldworkProceduresAndIntakeUiController,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    @Module({
      controllers: [
        StaffSessionController,
        StaffSignInController,
        WorkprogramUiController,
        FieldworkProgramUiController,
        FieldworkProceduresAndIntakeUiController,
      ],
      providers: [StaffSessionGuard],
    })
    class FieldworkSlice7TestModule {}

    app = await NestFactory.create<NestFastifyApplication>(FieldworkSlice7TestModule, createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    process.env.WEB_ORIGIN = origin;

    // Seed firm, client, engagement, preparer & reviewer
    const firmId = randomUUID();
    const clientId = randomUUID();
    const engagementId = randomUUID();
    const preparerId = randomUUID();
    const reviewerId = randomUUID();
    const now = new Date();

    const pastGrant = new Date(now.getTime() - 60_000);
    await db.firm.create({ data: { id: firmId, name: 'Slice 7 Audit Firm LLC' } });
    await db.user.createMany({
      data: [
        { id: preparerId, email: 'prep7@firm.test', displayName: 'Preparer Seven', role: 'PREPARER', active: true },
        { id: reviewerId, email: 'rev7@firm.test', displayName: 'Reviewer Seven', role: 'REVIEWER', active: true },
      ],
    });
    await db.client.create({
      data: { id: clientId, firmId, name: 'Al Rayyan Trading W.L.L.', status: 'ACTIVE' },
    });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Statutory Audit',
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
    const caps = ['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND', 'FIELDWORK_WRITE', 'FIELDWORK_FINALIZE', 'REVIEW_RESOLVE'];
    for (const userId of [preparerId, reviewerId]) {
      await db.roleGrant.create({
        data: { firmId, userId, capability: 'PRACTICE_READ', grantedBy: reviewerId, grantedAt: pastGrant, reason: 'session' },
      });
      for (const capability of caps) {
        if (userId === preparerId && (capability === 'REVIEW_RESOLVE' || capability === 'FIELDWORK_FINALIZE')) continue;
        await db.roleGrant.create({
          data: { firmId, clientId, engagementId, userId, capability, grantedBy: reviewerId, grantedAt: pastGrant, reason: 'slice7' },
        });
      }
    }

    async function signIn(userId: string) {
      const issued = await createStaffSession(userId, now);
      const xsrf = staffXsrfToken(issued.sessionToken);
      const headers = {
        cookie: `${STAFF_SESSION_COOKIE}=${issued.sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
        'x-xsrf-token': xsrf,
        origin,
      };
      return { headers };
    }

    const prepAuth = await signIn(preparerId);
    const revAuth = await signIn(reviewerId);

    const api = async (method: 'GET' | 'POST' | 'PUT', url: string, auth: { headers: Record<string, string> }, payload?: unknown) => {
      const res = await fetch(`${origin}${url}`, {
        method,
        headers: { ...auth.headers, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });
      const text = await res.text();
      const body = text ? JSON.parse(text) : null;
      return { status: res.status, body };
    };

    // 1. Adopt workprogram (reviewer/approver) & insert an ad-hoc procedure, then test PUT ad-hoc/:procedureId + POST tailor + POST evidence
    const adoptRes = await api('POST', `/api/ui/engagements/${engagementId}/fieldwork/program`, revAuth, {});
    assert.equal(adoptRes.status, 200);

    const adHocRes = await api('POST', `/api/ui/engagements/${engagementId}/fieldwork/ad-hoc`, prepAuth, {
      areaCode: 'WF-03',
      procedureCode: 'ADHOC-AR-99',
      title: 'Inspect major customer credit memo approvals',
      duePhase: 'FIELDWORK_SUBMISSION',
    });
    assert.equal(adHocRes.status, 200);
    const adHocId = adHocRes.body.id as string;

    const editAdHoc = await api(
      'PUT',
      `/api/ui/engagements/${engagementId}/fieldwork/ad-hoc/${adHocId}`,
      prepAuth,
      { wording: 'Inspect 100% of post-year-end customer credit memos exceeding QAR 50,000.' },
    );
    assert.equal(editAdHoc.status, 200);
    assert.equal(editAdHoc.body.value.definitionRevision, 2);
    assert.equal(editAdHoc.body.value.sourceProcedureId, 'ADHOC-AR-99');

    // Standard procedure cannot be edited via ad-hoc route
    const stdProc = await db.auditWorkprogramProcedure.findFirstOrThrow({
      where: { engagementId, isAdHoc: false },
      orderBy: { ordinal: 'asc' },
    });
    const badAdHoc = await api(
      'PUT',
      `/api/ui/engagements/${engagementId}/fieldwork/ad-hoc/${stdProc.id}`,
      prepAuth,
      { wording: 'Attempted overwrite of canonical procedure' },
    );
    assert.equal(badAdHoc.status, 409);

    // 2. Tailor canonical procedure with idempotency & stale revision check
    const tailorCmdId = randomUUID();
    const tailorPayload = {
      title: 'Tailored: ' + stdProc.title,
      customWording: 'Perform tailored risk assessment covering QAR FX exposure and related-party balances.',
      rationale: 'Entity operates multi-currency trade receivables requiring explicit FX coverage.',
      expectedDefinitionRevision: 1,
      commandId: tailorCmdId,
    };
    const tailor1 = await api('POST', `/api/ui/procedures/${stdProc.id}/tailor`, prepAuth, tailorPayload);
    assert.equal(tailor1.status, 200);
    assert.equal(tailor1.body.value.definitionRevision, 2);
    assert.equal(tailor1.body.value.commandId, tailorCmdId);

    // Exact idempotent replay succeeds with identical tailoringId
    const tailorReplay = await api('POST', `/api/ui/procedures/${stdProc.id}/tailor`, prepAuth, tailorPayload);
    assert.equal(tailorReplay.status, 200);
    assert.equal(tailorReplay.body.value.tailoringId, tailor1.body.value.tailoringId);

    // Conflict replay with same commandId and different wording -> 409
    const tailorConflict = await api('POST', `/api/ui/procedures/${stdProc.id}/tailor`, prepAuth, {
      ...tailorPayload,
      customWording: 'Different wording under reused commandId',
    });
    assert.equal(tailorConflict.status, 409);

    // Stale expectedDefinitionRevision -> 409 generation.stale
    const tailorStale = await api('POST', `/api/ui/procedures/${stdProc.id}/tailor`, prepAuth, {
      ...tailorPayload,
      commandId: randomUUID(),
      expectedDefinitionRevision: 1,
    });
    assert.equal(tailorStale.status, 409);
    assert.equal(tailorStale.body.code, 'generation.stale');

    // 3. Link evidence upload session to procedure
    const uploadSessionId = randomUUID();
    const evidenceDocId = randomUUID();
    const evidenceVersionId = randomUUID();
    const evidenceHash = sha256('signed-confirmation-letter-pdf-bytes');
    const storageKey = `${engagementId}/${uploadSessionId}`;
    await db.document.create({
      data: {
        id: evidenceDocId,
        engagementId,
        key: storageKey,
        sha256: evidenceHash,
        filename: 'ar-confirmation-01.pdf',
        category: '03_Fieldwork & Testing',
      },
    });
    await db.documentVersion.create({
      data: {
        id: evidenceVersionId,
        engagementId,
        documentId: evidenceDocId,
        sequence: 1,
        provider: 'local-s3',
        storageReference: storageKey,
        versionId: 'v1',
        sha256: evidenceHash,
        sizeBytes: 2048,
        createdBy: preparerId,
      },
    });
    await db.documentUploadSession.create({
      data: {
        id: uploadSessionId,
        firmId,
        clientId,
        engagementId,
        actorId: preparerId,
        category: '03_Fieldwork & Testing',
        originalFilename: 'ar-confirmation-01.pdf',
        declaredContentType: 'application/pdf',
        declaredSizeBytes: 2048,
        maxSizeBytes: 15_000_000,
        status: 'FINALIZED',
        storageKey,
        storageReference: storageKey,
        actualSha256: evidenceHash,
        actualSizeBytes: 2048,
        documentId: evidenceDocId,
        documentVersionId: evidenceVersionId,
        expiresAt: new Date(now.getTime() + 3600_000),
        uploadedAt: now,
        finalizedAt: now,
      },
    });
    const evLink = await api('POST', `/api/ui/procedures/${stdProc.id}/evidence`, prepAuth, {
      uploadIntentId: uploadSessionId,
      note: 'Signed confirmation received directly from counterparty.',
    });
    assert.equal(evLink.status, 200);
    assert.equal(evLink.body.value.uploadIntentId, uploadSessionId);
    assert.equal(evLink.body.value.contentSha256, evidenceHash);

    // Duplicate evidence link -> 409
    const evDup = await api('POST', `/api/ui/procedures/${stdProc.id}/evidence`, prepAuth, {
      uploadIntentId: uploadSessionId,
      note: 'Duplicate link',
    });
    assert.equal(evDup.status, 409);

    // 4. Seed Period + Accepted TB Decision + NativeTbSampleItem for subsequent-match & schedule-intake
    const periodId = randomUUID();
    const bgOpId = randomUUID();
    const datasetId = randomUUID();
    const datasetRowId = randomUUID();
    const decisionId = randomUUID();
    const entityKey = 'AL-RAYYAN-MAIN';

    await db.clientReportingPeriod.create({
      data: {
        id: periodId,
        firmId,
        clientId,
        periodCode: 'FY2026',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        currency: 'QAR',
        basis: 'ACCRUAL',
        status: 'ACTIVE',
        revision: 2n,
        createdByUserId: preparerId,
        createdAt: now,
      },
    });
    const tbCsvText = [
      'AccountCode,AccountName,Amount,Currency',
      '1200,Trade Receivables,125.000000,QAR',
      '4000,Revenue,-125.000000,QAR',
    ].join('\n');
    const tbCsvHash = sha256(tbCsvText);
    const tbNormDigest = sha256('tb-norm');
    await db.$transaction(async (tx) => {
      await tx.backgroundOperation.create({
        data: {
          id: bgOpId,
          firmId,
          clientId,
          engagementId,
          type: 'ValidateTrialBalance.v1',
          state: 'QUEUED',
        },
      });
      await tx.periodDataset.create({
        data: {
          id: datasetId,
          firmId,
          clientId,
          engagementId,
          periodId,
          operationId: bgOpId,
          revision: 1n,
          sourceFileSha256: tbCsvHash,
          rawFileSha256Hex: tbCsvHash,
          normalizedDatasetDigest: tbNormDigest,
          digestVersion: 'tb-csv-normalized.v3',
          sourceLayout: 'SIGNED_NET',
          importProfileVersion: 'tb-signed-net.v1',
          reviewRevision: sha256('tb-rev'),
          periodRevision: sha256('period-rev-2'),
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
          {
            id: datasetRowId,
            datasetId,
            sourceLine: 2,
            entity: entityKey,
            accountCode: '1200',
            accountName: 'Trade Receivables',
            amount: '125.000000',
            currency: 'QAR',
          },
          {
            id: randomUUID(),
            datasetId,
            sourceLine: 3,
            entity: entityKey,
            accountCode: '4000',
            accountName: 'Revenue',
            amount: '-125.000000',
            currency: 'QAR',
          },
        ],
      });
      await tx.periodDataset.update({
        where: { id: datasetId },
        data: { importState: 'SEALED' },
      });
      await tx.backgroundOperation.update({
        where: { id: bgOpId },
        data: {
          state: 'COMPLETED',
          completedAt: now,
          result: {
            datasetId,
            revision: '1',
            digest: tbNormDigest,
            validationStatus: 'Accepted',
            balanced: true,
          },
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
        periodId,
        currency: 'QAR',
        entity: entityKey,
        sourceIdentityHash: tbNormDigest,
        reviewRevision: sha256('tb-rev'),
        evidenceReference: 'WP-TB-ACCEPT-01',
        acceptedByUserId: reviewerId,
        generation: 1n,
        createdAt: now,
      },
    });

    // Seed NativeTbSampleItem via minimal EngagementActivation + NativeTbScheduleEvent (disable trigger? No, let's check if NativeTbSampleItem has trigger -> insert directly using SQL or check constraints)
    const activationId = randomUUID();
    const acceptanceDecisionId = randomUUID();
    await db.clientAcceptanceDecision.create({
      data: {
        id: acceptanceDecisionId,
        firmId,
        clientId,
        engagementId,
        decision: 'Accepted',
        serviceRoute: 'FinancialStatementAudit',
        generation: 1n,
        path: 'NEW_CLIENT',
        decidedByUserId: reviewerId,
        decidedAt: now,
      },
    });
    await db.engagementActivation.create({
      data: {
        id: activationId,
        firmId,
        clientId,
        engagementId,
        actorId: reviewerId,
        actorGeneration: '1',
        requestId: randomUUID(),
        requestHash: sha256('act-req'),
        reviewBasis: sha256('act-basis'),
        acceptanceDecisionId,
        acceptancePath: 'NEW_CLIENT',
        clientGeneration: 1n,
        engagementGeneration: 1,
        resultGeneration: 2,
        activatedAt: now,
        evidence: {},
      },
    });

    const prepSchedEventId = randomUUID();
    const selectionId = randomUUID();
    const manualProcDefId = randomUUID();
    const sampleItemId = randomUUID();
    // Seed NativeTbScheduleEvent & NativeTbSampleItem fixture rows cleanly in ephemeral test container:
    await db.$executeRawUnsafe('ALTER TABLE "NativeManualProcedureDefinition" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "NativeTbScheduleEvent" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "NativeTbSampleItem" DISABLE TRIGGER USER');
    await db.nativeManualProcedureDefinition.create({
      data: {
        id: manualProcDefId,
        firmId,
        clientId,
        engagementId,
        activationId,
        engagementVersion: 1,
        inputGeneration: 1n,
        revision: 1,
        code: 'MANUAL-AR-01',
        title: 'AR Key Item Selection',
        wording: 'Select key receivable balances for subsequent settlement testing.',
        rationale: 'Fixture manual procedure',
        actorUserId: preparerId,
        actorSessionId: randomUUID(),
        actorEpoch: 1n,
        requestId: randomUUID(),
        reviewed: true,
        reviewBasis: sha256('man-basis'),
        intentHash: sha256('man-intent'),
        contentHash: sha256('man-content'),
      },
    });
    await db.nativeTbScheduleEvent.create({
      data: {
        id: prepSchedEventId,
        firmId,
        clientId,
        engagementId,
        activationId,
        scheduleId: prepSchedEventId,
        actorUserId: preparerId,
        actorSessionId: randomUUID(),
        actorEpoch: 1n,
        requestId: randomUUID(),
        action: 'PREPARE',
        expectedRevision: 0n,
        fields: {},
        reviewed: true,
        reviewBasis: sha256('tb-prep-basis'),
        requestHash: sha256('tb-prep-req'),
        sourceDigest: sha256('tb-src'),
      },
    });
    await db.nativeTbScheduleEvent.create({
      data: {
        id: selectionId,
        firmId,
        clientId,
        engagementId,
        activationId,
        scheduleId: prepSchedEventId,
        procedureId: manualProcDefId,
        selectionId,
        actorUserId: preparerId,
        actorSessionId: randomUUID(),
        actorEpoch: 1n,
        requestId: randomUUID(),
        action: 'SAMPLE',
        expectedRevision: 2n,
        fields: {},
        reviewed: true,
        reviewBasis: sha256('tb-basis'),
        requestHash: sha256('tb-req'),
        sourceDigest: sha256('tb-src'),
      },
    });
    await db.nativeTbSampleItem.create({
      data: {
        id: sampleItemId,
        firmId,
        clientId,
        engagementId,
        selectionId,
        sourceRowId: datasetRowId,
        ordinal: 1,
        stableRowId: 'row-ar-01',
        signedAmount: '125.000000',
        cumulativeAbsoluteAmount: '125.000000',
        currency: 'QAR',
        inclusionReason: 'KEY_ITEM',
      },
    });
    await db.$executeRawUnsafe('ALTER TABLE "NativeTbSampleItem" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "NativeTbScheduleEvent" ENABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "NativeManualProcedureDefinition" ENABLE TRIGGER USER');

    // Subsequent-match revision 1: partial match (40.00 of 125.00)
    const sub1 = await api('POST', `/api/ui/selection-items/${sampleItemId}/subsequent-match`, prepAuth, {
      matchedAmount: '40.00',
      subsequentSourceReference: 'QNB Bank Statement 2027-01-12 Ref#8821',
      subsequentDate: '2027-01-12',
      evidenceReference: 'WP-AR-SUB-01',
      unmatchedReason: 'Second installment due 2027-02-01',
      expectedRevision: 0,
    });
    assert.equal(sub1.status, 200);
    assert.equal(sub1.body.value.subsequentState, 'PARTIALLY_MATCHED');
    assert.equal(sub1.body.value.matchedAmount, '40.000000');
    assert.equal(sub1.body.value.subsequentRevision, 1);

    // Stale expectedRevision: 0 -> 409
    const subStale = await api('POST', `/api/ui/selection-items/${sampleItemId}/subsequent-match`, prepAuth, {
      matchedAmount: '125.00',
      subsequentSourceReference: 'QNB Bank Statement 2027-02-01 Ref#9010',
      subsequentDate: '2027-02-01',
      evidenceReference: 'WP-AR-SUB-02',
      unmatchedReason: null,
      expectedRevision: 0,
    });
    assert.equal(subStale.status, 409);

    // Revision 2: full match (125.00 of 125.00)
    const sub2 = await api('POST', `/api/ui/selection-items/${sampleItemId}/subsequent-match`, prepAuth, {
      matchedAmount: '125.000000',
      subsequentSourceReference: 'QNB Bank Statement 2027-02-01 Ref#9010',
      subsequentDate: '2027-02-01',
      evidenceReference: 'WP-AR-SUB-02',
      unmatchedReason: null,
      expectedRevision: 1,
    });
    assert.equal(sub2.status, 200);
    assert.equal(sub2.body.value.subsequentState, 'MATCHED');
    assert.equal(sub2.body.value.subsequentRevision, 2);

    // 5-15. Schedule Intake: seed accepted PBC CSV listing receipt
    const pbcReceiptId = randomUUID();
    const csvText = [
      'AccountCode,Description,SignedAmount,Currency,StableRowId,TransactionDate',
      '1200,Invoice INV-1001 Alpha Trading,75.00,QAR,inv-1001,2026-12-10',
      '1200,Invoice INV-1002 Beta Logistics,50.00,QAR,inv-1002,2026-12-20',
    ].join('\n');
    const csvBytes = Buffer.from(csvText, 'utf8');
    await db.fieldworkScheduleSourceReceipt.create({
      data: {
        id: pbcReceiptId,
        firmId,
        clientId,
        engagementId,
        fileName: 'receivables-listing.csv',
        byteCount: csvBytes.byteLength,
        contentSha256: sha256(csvBytes),
        entityScope: entityKey,
        periodStart: new Date('2026-01-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-31T00:00:00.000Z'),
        contentBytes: csvBytes,
        acceptedByUserId: reviewerId,
        acceptedAt: now,
      },
    });

    // 5. GET schedule-intake/options
    const optsRes = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/options?pbcOffset=0&trialBalanceOffset=0&limit=25`,
      prepAuth,
    );
    assert.equal(optsRes.status, 200);
    assert.equal(optsRes.body.pbcSources.length, 1);
    assert.equal(optsRes.body.pbcSources[0].receiptId, pbcReceiptId);
    assert.equal(optsRes.body.trialBalances.length, 1);
    assert.equal(optsRes.body.trialBalances[0].decisionId, decisionId);

    // 6. GET pbc/:receiptId/headers
    const headersRes = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/pbc/${pbcReceiptId}/headers`,
      prepAuth,
    );
    assert.equal(headersRes.status, 200);
    assert.equal(headersRes.body.profileVersion, 'audit-client-listing-csv.v1');
    assert.deepEqual(headersRes.body.headers, ['AccountCode', 'Description', 'SignedAmount', 'Currency', 'StableRowId', 'TransactionDate']);

    // 7. GET trial-balances/:decisionId/accounts
    const acctsRes = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/trial-balances/${decisionId}/accounts?sourceDate=2026-12-31&offset=0&limit=100`,
      prepAuth,
    );
    assert.equal(acctsRes.status, 200);
    assert.equal(acctsRes.body.items.length, 2);
    assert.equal(acctsRes.body.items[0].accountCode, '1200');
    assert.equal(acctsRes.body.items[0].balance, '125.000000');

    // 8. POST capture/preview
    const captureRequestId = randomUUID();
    const captureFields = {
      pbcAcceptanceReceiptId: pbcReceiptId,
      acceptedSourceDecisionId: decisionId,
      sourceDate: '2026-12-31',
      columns: {
        accountCode: 'AccountCode',
        description: 'Description',
        signedAmount: 'SignedAmount',
        currency: 'Currency',
        stableRowId: 'StableRowId',
        transactionDate: 'TransactionDate',
        postingDate: null,
        deliveryDate: null,
        serviceDate: null,
      },
      selectedControlAccountCodes: ['1200'],
    };
    const capPreviewRes = await api(
      'POST',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/capture/preview`,
      prepAuth,
      { requestId: captureRequestId, fields: captureFields },
    );
    assert.equal(capPreviewRes.status, 200);
    const capPreview = capPreviewRes.body.value;
    assert.equal(capPreview.rowCount, '2');
    assert.equal(capPreview.signedTotal, '125.000000');
    assert.equal(capPreview.closingControl, '125.000000');
    assert.equal(capPreview.residual, '0.000000');
    assert.equal(capPreview.allAccountsReconciled, true);
    assert.equal(capPreview.hasCompleteListingCoverage, true);

    // 9. POST capture/actions + idempotent retry + conflict check
    const capActionBody = {
      requestId: captureRequestId,
      fields: captureFields,
      expectedManifestHash: capPreview.manifestHash,
      expectedInputGeneration: capPreview.inputGeneration,
      expectedPeriodRevision: capPreview.periodRevision,
      expectedRequestHash: capPreview.requestHash,
      reviewed: true,
    };
    const capActionRes = await api(
      'POST',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/capture/actions`,
      prepAuth,
      capActionBody,
    );
    assert.equal(capActionRes.status, 200);
    const scheduleId = capActionRes.body.value.receipt.scheduleId as string;
    assert.equal(capActionRes.body.value.receipt.status, 'RECONCILED');

    const capReplayRes = await api(
      'POST',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/capture/actions`,
      prepAuth,
      capActionBody,
    );
    assert.equal(capReplayRes.status, 200);
    assert.equal(capReplayRes.body.value.receiptHash, capActionRes.body.value.receiptHash);

    // 10. GET capture/receipts/:requestId
    const capLookup = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/capture/receipts/${captureRequestId}?requestHash=${capPreview.requestHash}`,
      prepAuth,
    );
    assert.equal(capLookup.status, 200);
    assert.equal(capLookup.body.found, true);
    assert.equal(capLookup.body.receipt.receipt.scheduleId, scheduleId);

    const capMissing = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/capture/receipts/${randomUUID()}?requestHash=${capPreview.requestHash}`,
      prepAuth,
    );
    assert.equal(capMissing.status, 200);
    assert.equal(capMissing.body.found, false);

    // 11. GET review-candidates (reviewer only; preparer denied 403)
    const prepCandidates = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/review-candidates?offset=0&limit=25`,
      prepAuth,
    );
    assert.equal(prepCandidates.status, 403);

    const revCandidates = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/review-candidates?offset=0&limit=25`,
      revAuth,
    );
    assert.equal(revCandidates.status, 200);
    assert.equal(revCandidates.body.items.length, 1);
    assert.equal(revCandidates.body.items[0].scheduleId, scheduleId);

    // 13. POST review/preview
    const reviewRequestId = randomUUID();
    const reviewFields = {
      action: 'APPROVE' as const,
      reason: 'Agreed listing totals to accepted FY2026 TB control account 1200.',
      evidenceReference: 'WP-AR-LEAD-01',
    };
    const revPreviewRes = await api(
      'POST',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/schedules/${scheduleId}/review/preview`,
      revAuth,
      { requestId: reviewRequestId, fields: reviewFields },
    );
    assert.equal(revPreviewRes.status, 200);
    const revPreview = revPreviewRes.body.value;
    assert.equal(revPreview.canApprove, true);
    assert.equal(revPreview.sourceCurrent, true);
    assert.equal(revPreview.source.rowCount, 2);

    // 12. GET review/source-rows (exact captureHash required)
    const badHashRows = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/schedules/${scheduleId}/review/source-rows?captureHash=${'e'.repeat(64)}&offset=0&limit=50`,
      revAuth,
    );
    assert.equal(badHashRows.status, 409);

    const sourceRowsRes = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/schedules/${scheduleId}/review/source-rows?captureHash=${revPreview.captureHash}&offset=0&limit=50`,
      revAuth,
    );
    assert.equal(sourceRowsRes.status, 200);
    assert.equal(sourceRowsRes.body.totalRows, 2);
    assert.equal(sourceRowsRes.body.items.length, 2);
    assert.equal(sourceRowsRes.body.items[0].stableRowId, 'inv-1001');
    assert.equal(sourceRowsRes.body.items[0].sourceLineNumber, 2);

    // 14. POST review/actions (independent reviewer approves; idempotent replay matches; second review conflicts)
    const revActionBody = {
      requestId: reviewRequestId,
      expectedCaptureHash: revPreview.captureHash,
      expectedInputGeneration: revPreview.inputGeneration,
      expectedReviewBasis: revPreview.reviewBasis,
      fields: reviewFields,
      expectedRequestHash: revPreview.requestHash,
      reviewed: true,
    };
    const revActionRes = await api(
      'POST',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/schedules/${scheduleId}/review/actions`,
      revAuth,
      revActionBody,
    );
    assert.equal(revActionRes.status, 200);
    assert.equal(revActionRes.body.value.receipt.status, 'APPROVED');
    assert.ok(revActionRes.body.value.receipt.reviewId);

    const revReplay = await api(
      'POST',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/schedules/${scheduleId}/review/actions`,
      revAuth,
      revActionBody,
    );
    assert.equal(revReplay.status, 200);
    assert.equal(revReplay.body.value.receiptHash, revActionRes.body.value.receiptHash);

    // 15. GET review/receipts/:requestId & verify review-candidates is now empty
    const revLookup = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/review/receipts/${reviewRequestId}?requestHash=${revPreview.requestHash}`,
      revAuth,
    );
    assert.equal(revLookup.status, 200);
    assert.equal(revLookup.body.found, true);
    assert.equal(revLookup.body.receipt.receipt.reviewId, revActionRes.body.value.receipt.reviewId);

    const revCandidatesAfter = await api(
      'GET',
      `/api/ui/engagements/${engagementId}/fieldwork/schedule-intake/review-candidates?offset=0&limit=25`,
      revAuth,
    );
    assert.equal(revCandidatesAfter.status, 200);
    assert.equal(revCandidatesAfter.body.items.length, 0);

    // [AC-20] Other supported schedule kinds (bank, payables, fixed assets, inventory), an
    // unresolved one-micro-unit difference preserved through independent review, and the exact
    // reconciliation amount returned at every layer independent of any threshold or colour.
    const operationalAccounts = [
      { accountCode: '1010', accountName: 'Cash at bank', amount: '80.000000' },
      { accountCode: '1300', accountName: 'Inventory', amount: '30.000000' },
      { accountCode: '1500', accountName: 'Fixed assets', amount: '40.000000' },
      { accountCode: '2100', accountName: 'Trade payables', amount: '-70.000000' },
      { accountCode: '4000', accountName: 'Revenue', amount: '-80.000000' },
    ];
    const secondDatasetId = randomUUID();
    const secondDecisionId = randomUUID();
    const secondOperationId = randomUUID();
    const secondDatasetCsv = ['AccountCode,AccountName,Amount,Currency',
      ...operationalAccounts.map(account => [account.accountCode, account.accountName, account.amount, 'QAR'].join(','))
    ].join('\n');
    const secondDatasetFileSha = sha256(secondDatasetCsv);
    const secondDatasetDigest = sha256('tb-norm-operational-accounts-v2');
    const secondDatasetReview = sha256('tb-operational-review-v2');
    await db.$transaction(async tx => {
      await tx.backgroundOperation.create({ data: { id: secondOperationId, firmId, clientId, engagementId,
        type: 'ValidateTrialBalance.v1', state: 'QUEUED' } });
      await tx.periodDataset.create({ data: {
        id: secondDatasetId, firmId, clientId, engagementId, periodId, operationId: secondOperationId, revision: 1n,
        sourceFileSha256: secondDatasetFileSha, rawFileSha256Hex: secondDatasetFileSha,
        normalizedDatasetDigest: secondDatasetDigest, digestVersion: 'tb-csv-normalized.v3', sourceLayout: 'SIGNED_NET',
        importProfileVersion: 'tb-signed-net.v1', reviewRevision: secondDatasetReview, periodRevision: sha256('period-rev-2'),
        importState: 'LOADING', canonicalCsv: secondDatasetCsv, formulaEvidence: [], currency: 'QAR',
        rowCount: operationalAccounts.length, importedAt: now, importedByUserId: preparerId } });
      await tx.periodDatasetRow.createMany({ data: operationalAccounts.map((account, index) => ({
        id: randomUUID(), datasetId: secondDatasetId, sourceLine: index + 2, entity: entityKey,
        accountCode: account.accountCode, accountName: account.accountName, amount: account.amount, currency: 'QAR' })) });
      await tx.periodDataset.update({ where: { id: secondDatasetId }, data: { importState: 'SEALED' } });
      await tx.backgroundOperation.update({ where: { id: secondOperationId }, data: { state: 'COMPLETED', completedAt: now,
        result: { datasetId: secondDatasetId, revision: '1', digest: secondDatasetDigest,
          validationStatus: 'Accepted', balanced: true } } });
    });
    await db.periodSourceDecision.create({ data: {
      id: secondDecisionId, firmId, clientId, engagementId, datasetId: secondDatasetId, periodId, currency: 'QAR',
      entity: entityKey, sourceIdentityHash: secondDatasetDigest, reviewRevision: secondDatasetReview,
      evidenceReference: 'WP-TB-ACCEPT-02', acceptedByUserId: reviewerId, generation: 2n, createdAt: now } });

    const listingColumns = { accountCode: 'AccountCode', description: 'Description', signedAmount: 'SignedAmount',
      currency: 'Currency', stableRowId: 'StableRowId', transactionDate: 'TransactionDate', postingDate: null,
      deliveryDate: null, serviceDate: null };
    const seedListing = async (fileName: string, csv: string) => {
      const bytes = Buffer.from(csv, 'utf8');
      const id = randomUUID();
      await db.fieldworkScheduleSourceReceipt.create({ data: { id, firmId, clientId, engagementId, fileName,
        byteCount: bytes.byteLength, contentSha256: sha256(bytes), entityScope: entityKey,
        periodStart: new Date('2026-01-01T00:00:00.000Z'), periodEnd: new Date('2026-12-31T00:00:00.000Z'),
        contentBytes: bytes, acceptedByUserId: reviewerId, acceptedAt: now } });
      return id;
    };
    const captureListing = async (fileName: string, csv: string, accountCodes: string[]) => {
      const receiptId = await seedListing(fileName, csv);
      const fields = { pbcAcceptanceReceiptId: receiptId, acceptedSourceDecisionId: secondDecisionId,
        sourceDate: '2026-12-31', columns: listingColumns, selectedControlAccountCodes: accountCodes };
      const requestId = randomUUID();
      const previewResponse = await api('POST',
        '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/capture/preview', prepAuth, { requestId, fields });
      assert.equal(previewResponse.status, 200, JSON.stringify(previewResponse.body));
      const preview = previewResponse.body.value;
      const actionResponse = await api('POST',
        '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/capture/actions', prepAuth,
        { requestId, fields, expectedManifestHash: preview.manifestHash, expectedInputGeneration: preview.inputGeneration,
          expectedPeriodRevision: preview.periodRevision, expectedRequestHash: preview.requestHash, reviewed: true });
      assert.equal(actionResponse.status, 200, JSON.stringify(actionResponse.body));
      return { receiptId, requestId, preview, receipt: actionResponse.body.value.receipt,
        receiptHash: actionResponse.body.value.receiptHash as string };
    };
    const scheduleReview = async (scheduleId: string, action: 'APPROVE' | 'RETURN', reason: string) => {
      const requestId = randomUUID();
      const fields = { action, reason, evidenceReference: 'WP-SCHEDULE-REVIEW-02' };
      const previewResponse = await api('POST',
        '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/schedules/' + scheduleId + '/review/preview',
        revAuth, { requestId, fields });
      assert.equal(previewResponse.status, 200, JSON.stringify(previewResponse.body));
      const preview = previewResponse.body.value;
      const actionResponse = await api('POST',
        '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/schedules/' + scheduleId + '/review/actions',
        revAuth, { requestId, expectedCaptureHash: preview.captureHash, expectedInputGeneration: preview.inputGeneration,
          expectedReviewBasis: preview.reviewBasis, fields, expectedRequestHash: preview.requestHash, reviewed: true });
      assert.equal(actionResponse.status, 200, JSON.stringify(actionResponse.body));
      return { requestId, preview, receipt: actionResponse.body.value.receipt };
    };

    const listingHeader = 'AccountCode,Description,SignedAmount,Currency,StableRowId,TransactionDate';
    const bankListing = await captureListing('bank-schedules.csv', [listingHeader,
      '1010,Confirmed bank statement closing balance,80.000000,QAR,bank-row-01,2026-12-31'].join('\n'), ['1010']);
    assert.deepEqual([bankListing.preview.rowCount, bankListing.preview.signedTotal, bankListing.preview.closingControl,
      bankListing.preview.residual, bankListing.preview.allAccountsReconciled, bankListing.preview.hasCompleteListingCoverage],
      ['1', '80.000000', '80.000000', '0.000000', true, true]);
    assert.deepEqual(bankListing.preview.accounts.map((account: { accountCode: string; listingAmount: string;
      trialBalanceAmount: string; difference: string }) => [account.accountCode, account.listingAmount,
      account.trialBalanceAmount, account.difference]), [['1010', '80.000000', '80.000000', '0.000000']]);
    assert.deepEqual([bankListing.receipt.status, bankListing.receipt.residual], ['RECONCILED', '0.000000']);

    const payablesListing = await captureListing('payables-schedules.csv', [listingHeader,
      '2100,Supplier statement closing balance,-70.000001,QAR,payables-row-01,2026-12-31'].join('\n'), ['2100']);
    assert.deepEqual([payablesListing.preview.rowCount, payablesListing.preview.signedTotal,
      payablesListing.preview.closingControl, payablesListing.preview.residual,
      payablesListing.preview.allAccountsReconciled, payablesListing.preview.hasCompleteListingCoverage],
      ['1', '-70.000001', '-70.000000', '-0.000001', false, true]);
    assert.deepEqual(payablesListing.preview.accounts.map((account: { accountCode: string; listingAmount: string;
      trialBalanceAmount: string; difference: string }) => [account.accountCode, account.listingAmount,
      account.trialBalanceAmount, account.difference]), [['2100', '-70.000001', '-70.000000', '-0.000001']]);
    assert.deepEqual([payablesListing.receipt.status, payablesListing.receipt.residual], ['UNRECONCILED', '-0.000001']);

    const assetsListing = await captureListing('fixed-assets-schedules.csv', [listingHeader,
      '1500,Fixed asset register closing balance,40.000000,QAR,assets-row-01,2026-12-31'].join('\n'), ['1500']);
    assert.deepEqual([assetsListing.preview.signedTotal, assetsListing.preview.closingControl,
      assetsListing.preview.residual, assetsListing.preview.allAccountsReconciled], ['40.000000', '40.000000', '0.000000', true]);
    assert.equal(assetsListing.receipt.status, 'RECONCILED');
    const inventoryListing = await captureListing('inventory-schedules.csv', [listingHeader,
      '1300,Inventory count valuation closing balance,30.000000,QAR,inventory-row-01,2026-12-31'].join('\n'), ['1300']);
    assert.deepEqual([inventoryListing.preview.signedTotal, inventoryListing.preview.closingControl,
      inventoryListing.preview.residual, inventoryListing.preview.allAccountsReconciled], ['30.000000', '30.000000', '0.000000', true]);
    assert.equal(inventoryListing.receipt.status, 'RECONCILED');

    const operationalScheduleIds = [bankListing.receipt.scheduleId, payablesListing.receipt.scheduleId,
      assetsListing.receipt.scheduleId, inventoryListing.receipt.scheduleId];
    const newCandidates = await api('GET',
      '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/review-candidates?offset=0&limit=25', revAuth);
    assert.equal(newCandidates.status, 200);
    assert.equal(newCandidates.body.items.length, 4);
    assert.deepEqual(new Set(newCandidates.body.items.map((item: { scheduleId: string }) => item.scheduleId)),
      new Set(operationalScheduleIds));

    const bankReview = await scheduleReview(bankListing.receipt.scheduleId, 'APPROVE',
      'Independently agreed the bank listing to trial balance control account 1010.');
    assert.deepEqual([bankReview.preview.canApprove, bankReview.preview.sourceCurrent, bankReview.preview.source.residual,
      bankReview.preview.source.accounts[0].difference, bankReview.receipt.status], [true, true, '0.000000', '0.000000', 'APPROVED']);
    const assetsReview = await scheduleReview(assetsListing.receipt.scheduleId, 'APPROVE',
      'Independently agreed the fixed asset register to trial balance control account 1500.');
    assert.equal(assetsReview.receipt.status, 'APPROVED');
    const inventoryReview = await scheduleReview(inventoryListing.receipt.scheduleId, 'APPROVE',
      'Independently agreed the inventory listing to trial balance control account 1300.');
    assert.equal(inventoryReview.receipt.status, 'APPROVED');

    // The one-micro-unit difference is far below any threshold, yet the exact amount is shown and
    // the reviewer cannot approve it; the difference remains after an independent return.
    const payablesReviewFields = { action: 'APPROVE' as const,
      reason: 'Attempt to approve a payables listing with an unresolved difference.',
      evidenceReference: 'WP-SCHEDULE-REVIEW-02' };
    const payablesReviewRequestId = randomUUID();
    const payablesReviewPreviewResponse = await api('POST',
      '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/schedules/' +
      payablesListing.receipt.scheduleId + '/review/preview', revAuth,
      { requestId: payablesReviewRequestId, fields: payablesReviewFields });
    assert.equal(payablesReviewPreviewResponse.status, 200, JSON.stringify(payablesReviewPreviewResponse.body));
    const payablesReviewPreview = payablesReviewPreviewResponse.body.value;
    assert.deepEqual([payablesReviewPreview.canApprove, payablesReviewPreview.sourceCurrent, payablesReviewPreview.status,
      payablesReviewPreview.source.residual, payablesReviewPreview.source.allAccountsReconciled,
      payablesReviewPreview.source.accounts[0].difference, payablesReviewPreview.source.accounts[0].listingAmount,
      payablesReviewPreview.source.accounts[0].trialBalanceAmount],
      [false, true, 'UNRECONCILED', '-0.000001', false, '-0.000001', '-70.000001', '-70.000000']);
    assert.ok(JSON.stringify(payablesReviewPreview).includes('-0.000001'),
      'the exact unresolved difference must remain in the display payload');
    const payablesApproveRefusal = await api('POST',
      '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/schedules/' +
      payablesListing.receipt.scheduleId + '/review/actions', revAuth,
      { requestId: payablesReviewRequestId, expectedCaptureHash: payablesReviewPreview.captureHash,
        expectedInputGeneration: payablesReviewPreview.inputGeneration,
        expectedReviewBasis: payablesReviewPreview.reviewBasis, fields: payablesReviewFields,
        expectedRequestHash: payablesReviewPreview.requestHash, reviewed: true });
    assert.equal(payablesApproveRefusal.status, 409);
    assert.equal(payablesApproveRefusal.body.code, 'state.conflict');
    const payablesReturnReason = 'Unresolved QAR 0.000001 trade payables difference remains; return for evidence.';
    const payablesReturn = await scheduleReview(payablesListing.receipt.scheduleId, 'RETURN', payablesReturnReason);
    assert.equal(payablesReturn.receipt.status, 'RETURNED');
    assert.deepEqual([payablesReturn.receipt.residual, payablesReturn.receipt.signedTotal,
      payablesReturn.receipt.closingControl], ['-0.000001', '-70.000001', '-70.000000']);
    const retainedPayables = await db.fieldworkScheduleIntake.findUniqueOrThrow({
      where: { id: payablesListing.receipt.scheduleId } });
    assert.deepEqual([retainedPayables.status, retainedPayables.allAccountsReconciled,
      retainedPayables.residual.toFixed(6), retainedPayables.signedTotal.toFixed(6),
      retainedPayables.closingControl.toFixed(6)], ['UNRECONCILED', false, '-0.000001', '-70.000001', '-70.000000']);
    assert.equal((retainedPayables.accountsJson as Array<{ difference: string }>)[0].difference, '-0.000001');
    const payablesReviewRow = await db.fieldworkScheduleIntakeReview.findFirstOrThrow({
      where: { scheduleId: payablesListing.receipt.scheduleId } });
    assert.deepEqual([payablesReviewRow.action, payablesReviewRow.actorUserId, payablesReviewRow.reason,
      payablesReviewRow.evidenceReference], ['RETURN', reviewerId, payablesReturnReason, 'WP-SCHEDULE-REVIEW-02']);
    const postReturnPreviewResponse = await api('POST',
      '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/schedules/' +
      payablesListing.receipt.scheduleId + '/review/preview', revAuth,
      { requestId: randomUUID(), fields: { action: 'APPROVE', reason: 'Read the difference after return.',
        evidenceReference: 'WP-SCHEDULE-REVIEW-02' } });
    assert.equal(postReturnPreviewResponse.status, 200);
    const postReturnPreview = postReturnPreviewResponse.body.value;
    assert.deepEqual([postReturnPreview.status, postReturnPreview.canApprove, postReturnPreview.source.residual,
      postReturnPreview.source.accounts[0].difference, postReturnPreview.existingReviewId !== null],
      ['RETURNED', false, '-0.000001', '-0.000001', true]);
    assert.ok(JSON.stringify(postReturnPreview).includes('-0.000001'));

    const operationalSchedules = await db.fieldworkScheduleIntake.findMany({
      where: { engagementId, acceptedSourceDecisionId: secondDecisionId } });
    assert.equal(operationalSchedules.length, 4);
    assert.deepEqual(operationalSchedules.filter(schedule => schedule.status === 'UNRECONCILED')
      .map(schedule => schedule.fileName), ['payables-schedules.csv']);
    assert.equal(await db.fieldworkScheduleIntakeReview.count({ where: { engagementId,
      scheduleId: { in: operationalScheduleIds } } }), 4);
    const candidatesAfterNewReviews = await api('GET',
      '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/review-candidates?offset=0&limit=25', revAuth);
    assert.equal(candidatesAfterNewReviews.status, 200);
    assert.equal(candidatesAfterNewReviews.body.items.length, 0);

    // [AC-21] A listing that repeats a sampling-unit row identity is refused at the API, not only
    // in the pure sampling engine; no schedule is retained from the refused capture.
    const duplicateReceiptId = await seedListing('duplicate-row-identity.csv', [listingHeader,
      '1010,First cash disclosure,40.000000,QAR,duplicate-unit-01,2026-12-31',
      '1010,Second cash disclosure,40.000000,QAR,duplicate-unit-01,2026-12-31'].join('\n'));
    const duplicateCapture = await api('POST',
      '/api/ui/engagements/' + engagementId + '/fieldwork/schedule-intake/capture/preview', prepAuth,
      { requestId: randomUUID(), fields: { pbcAcceptanceReceiptId: duplicateReceiptId,
        acceptedSourceDecisionId: secondDecisionId, sourceDate: '2026-12-31', columns: listingColumns,
        selectedControlAccountCodes: ['1010'] } });
    assert.equal(duplicateCapture.status, 400);
    assert.equal(duplicateCapture.body.code, 'request.invalid');
    assert.match(duplicateCapture.body.message, /Duplicate row identity/);
    assert.equal(await db.fieldworkScheduleIntake.count({ where: { pbcAcceptanceReceiptId: duplicateReceiptId } }), 0);

    // Simulate a retained release stage without a verifiable authorization transition.
    await db.engagement.update({ where: { id: engagementId }, data: { state: 'DELIVERABLE_RELEASE' } });
    const fieldwork = `/api/ui/engagements/${engagementId}/fieldwork`;
    const tailorPath = `/api/ui/procedures/${stdProc.id}/tailor`;
    const capturePath = fieldwork + '/schedule-intake/capture/actions';
    const reviewPath = fieldwork + `/schedule-intake/schedules/${scheduleId}/review/actions`;
    assert.deepEqual(await api('POST', tailorPath, prepAuth, tailorPayload), tailorReplay);
    assert.deepEqual(await api('POST', capturePath, prepAuth, capActionBody), capReplayRes);
    assert.deepEqual(await api('POST', reviewPath, revAuth, revActionBody), revReplay);
    const denied = (result: Awaited<ReturnType<typeof api>>) => {
      assert.equal(result.status, 409);
      assert.equal(result.body.code, 'protected-state.denied');
    };
    denied(await api('PUT', fieldwork + '/ad-hoc/' + adHocId, prepAuth, { wording: 'Late revision' }));
    denied(await api('POST', tailorPath, prepAuth, {
      ...tailorPayload, commandId: randomUUID(), expectedDefinitionRevision: 2,
    }));
    denied(await api('POST', `/api/ui/procedures/${adHocId}/evidence`, prepAuth, { uploadIntentId: uploadSessionId }));
    denied(await api('POST', `/api/ui/selection-items/${sampleItemId}/subsequent-match`, prepAuth, {
      matchedAmount: '125.000000', subsequentSourceReference: 'Late follow-up',
      evidenceReference: 'WP-AR-SUB-03', expectedRevision: 2,
    }));
    denied(await api('POST', capturePath, prepAuth, { ...capActionBody, requestId: randomUUID() }));
    denied(await api('POST', reviewPath, revAuth, { ...revActionBody, requestId: randomUUID() }));
    assert.equal(await db.auditProcedureEvidence.count({ where: { engagementId, procedureId: adHocId } }), 0);
    assert.equal(await db.auditSelectionSubsequentMatch.count({ where: { engagementId, selectionItemId: sampleItemId } }), 2);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
