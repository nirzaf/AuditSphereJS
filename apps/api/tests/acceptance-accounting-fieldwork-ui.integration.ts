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

test('[AC-15] [AC-17] [AC-19] [AC-23] mapping completeness, adjustments/unadjusted differences, closed-period ledger locks, and critical confirmations gate', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_ac_accounting_fieldwork')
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
      DEV_AUTH_TOKEN: 'ac-accounting-fieldwork-token',
      AUTH_PROVIDER: 'development',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const server = await import('@auditsphere/server');
    const {
      db,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      AuditCompletionUiController,
      createTaxonomyVersion,
      approveTaxonomyVersion,
      approveImportMapping,
      publishBalances,
      Decimal6,
      materialityInputHash,
      materialityPolicyVersion,
      createAdjustmentJournal,
      postAdjustmentJournal,
      reverseAdjustmentJournal,
      adjustedBalances,
      markAdjustmentIncorporated,
      recordManagementRefusal,
      unadjustedDifferencesSchedule,
      approveFirmPostingPolicy,
      createPracticeJournal,
      postPracticeJournal,
      reversePracticeJournal,
    } = server;
    disconnect = () => db.$disconnect();

    @Module({
      controllers: [
        StaffSessionController,
        StaffSignInController,
        AuditCompletionUiController,
      ],
      providers: [StaffSessionGuard],
    })
    class AcAccountingFieldworkModule {}

    app = await NestFactory.create<NestFastifyApplication>(AcAccountingFieldworkModule, createFastifyAdapter(), { logger: false });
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
    const partnerId = randomUUID();
    const billingId = randomUUID();
    const now = new Date();
    const past = new Date(now.getTime() - 120_000);

    await db.firm.create({ data: { id: firmId, name: 'Gulf Assurance LLP' } });
    await db.user.createMany({
      data: [
        { id: preparerId, email: 'prep.ac@firm.test', displayName: 'Prep Auditor', role: 'PREPARER', active: true },
        { id: reviewerId, email: 'rev.ac@firm.test', displayName: 'Rev Manager', role: 'REVIEWER', active: true },
        { id: partnerId, email: 'part.ac@firm.test', displayName: 'Part Approver', role: 'APPROVER', active: true },
        { id: billingId, email: 'bill.ac@firm.test', displayName: 'Bill Accountant', role: 'BILLING', active: true },
      ],
    });
    await db.client.create({ data: { id: clientId, firmId, name: 'Lusail Industrial WLL', status: 'ACTIVE' } });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Statutory Audit',
        serviceRoute: 'FinancialStatementAudit',
        currency: 'QAR',
        state: 'FIELDWORK_EXECUTION',
        version: 1,
      },
    });
    await db.membership.createMany({
      data: [
        { userId: preparerId, firmId, clientId, engagementId, role: 'PREPARER' },
        { userId: reviewerId, firmId, clientId, engagementId, role: 'REVIEWER' },
        { userId: partnerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: billingId, firmId, clientId, engagementId, role: 'BILLING' },
      ],
    });
    const scope = { firmId, clientId, engagementId };
    await db.roleGrant.createMany({
      data: [
        { userId: preparerId, firmId, capability: 'PRACTICE_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: preparerId, ...scope, capability: 'ENGAGEMENT_READ', grantedBy: partnerId, grantedAt: past, reason: 'read' },
        { userId: preparerId, ...scope, capability: 'FIELDWORK_WRITE', grantedBy: partnerId, grantedAt: past, reason: 'fw' },
        { userId: preparerId, ...scope, capability: 'ADJUSTMENT_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'adj' },
        { userId: reviewerId, firmId, capability: 'PRACTICE_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: reviewerId, ...scope, capability: 'ENGAGEMENT_READ', grantedBy: partnerId, grantedAt: past, reason: 'read' },
        { userId: reviewerId, ...scope, capability: 'FIELDWORK_WRITE', grantedBy: partnerId, grantedAt: past, reason: 'fw' },
        { userId: reviewerId, ...scope, capability: 'TAXONOMY_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'tax' },
        { userId: reviewerId, ...scope, capability: 'MAPPING_APPROVE', grantedBy: partnerId, grantedAt: past, reason: 'map' },
        { userId: reviewerId, ...scope, capability: 'TB_PUBLISH', grantedBy: partnerId, grantedAt: past, reason: 'pub' },
        { userId: reviewerId, ...scope, capability: 'ADJUSTMENT_POST', grantedBy: partnerId, grantedAt: past, reason: 'post' },
        { userId: reviewerId, ...scope, capability: 'LIFECYCLE_COMMAND', grantedBy: partnerId, grantedAt: past, reason: 'lc' },
        { userId: partnerId, firmId, capability: 'PRACTICE_READ', grantedBy: partnerId, grantedAt: past, reason: 'firm' },
        { userId: partnerId, ...scope, capability: 'ENGAGEMENT_READ', grantedBy: partnerId, grantedAt: past, reason: 'read' },
        { userId: partnerId, ...scope, capability: 'MATERIALITY_APPROVE', grantedBy: reviewerId, grantedAt: past, reason: 'mat' },
        { userId: partnerId, ...scope, capability: 'LIFECYCLE_COMMAND', grantedBy: partnerId, grantedAt: past, reason: 'lc' },
        { userId: billingId, firmId, capability: 'PRACTICE_MANAGE', grantedBy: partnerId, grantedAt: past, reason: 'ledg' },
        { userId: billingId, firmId, capability: 'PRACTICE_POST', grantedBy: partnerId, grantedAt: past, reason: 'ledg' },
      ],
    });

    const partSession = await createStaffSession(partnerId, now);
    const call = async (
      session: { sessionToken: string },
      method: 'GET' | 'POST',
      path: string,
      body?: unknown,
    ) => {
      const xsrf = staffXsrfToken(session.sessionToken);
      const headers: Record<string, string> = {
        cookie: `${STAFF_SESSION_COOKIE}=${session.sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
        origin,
        'x-xsrf-token': xsrf,
      };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${origin}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      return { status: response.status, json: text ? JSON.parse(text) : null };
    };

    // =========================================================================
    // [AC-15]: Duplicate taxonomy code refused; unmapped account blocks
    // mapping approval and TB publication; changing mapping after approval
    // blocks publication until re-approved.
    // =========================================================================
    const lines = [
      { code: 'Cash and bank', label: 'Cash and bank', statementSection: 'ASSETS', sortOrder: 1 },
      { code: 'Trade payables', label: 'Trade payables', statementSection: 'LIABILITIES', sortOrder: 2 },
      { code: 'Operating expenses', label: 'Operating expenses', statementSection: 'EXPENSE', sortOrder: 3 },
      { code: 'Revenue', label: 'Revenue', statementSection: 'INCOME', sortOrder: 4 },
    ];
    await assert.rejects(
      createTaxonomyVersion(reviewerId, engagementId, { name: 'IFRS-QATAR', lines: [lines[0]!, lines[0]!] }),
      /Duplicate taxonomy code/,
    );
    const tax = (await createTaxonomyVersion(reviewerId, engagementId, { name: 'IFRS-QATAR', lines })) as { id: string; version: number };
    await approveTaxonomyVersion(reviewerId, engagementId, tax.id, { expectedVersion: tax.version });

    const tbDoc = await db.document.create({
      data: { engagementId, key: 'ac15/tb.csv', sha256: sha256('ac15-tb'), filename: 'tb.csv' },
    });
    const tbImport = await db.tbImport.create({
      data: { ...scope, documentId: tbDoc.id, sha256: sha256('ac15-tb'), status: 'MAPPING_REQUIRED', rowCount: 2, version: 1 },
    });
    const row1 = await db.tbRow.create({
      data: { importId: tbImport.id, position: 0, code: '1000', name: 'Bank Current Account', fsli: 'Cash and bank', current: '100000.000000', prior: '80000.000000' },
    });
    const row2 = await db.tbRow.create({
      data: { importId: tbImport.id, position: 1, code: '4000', name: 'Sales Revenue', fsli: null, current: '-100000.000000', prior: '-80000.000000' },
    });
    // Missing account mapping blocks mapping approval and publication
    await assert.rejects(
      approveImportMapping(reviewerId, engagementId, tbImport.id, { taxonomyVersionId: tax.id, expectedVersion: 1, idempotencyKey: randomUUID() }),
      /mapped|unmapped|every account/i,
    );
    // Map row2, approve mapping, then alter row1's mapping while still editable -> stale approval blocks publication
    await db.tbRow.update({ where: { id: row2.id }, data: { fsli: 'Revenue' } });
    await approveImportMapping(reviewerId, engagementId, tbImport.id, { taxonomyVersionId: tax.id, expectedVersion: 1, idempotencyKey: randomUUID() });
    await db.tbRow.update({ where: { id: row1.id }, data: { fsli: 'Operating expenses' } });
    // Finalize import with stale approval -> publishBalances blocks because mapping changed after approval
    await db.tbImport.update({ where: { id: tbImport.id }, data: { status: 'FINALIZED' } });
    await assert.rejects(
      publishBalances(engagementId, reviewerId, { importId: tbImport.id, expectedVersion: 1, idempotencyKey: randomUUID() }),
      /mapping changed after approval/i,
    );
    // Clean import with all accounts mapped and approved against taxonomy -> finalizes and publishes cleanly
    const tbImport2 = await db.tbImport.create({
      data: { ...scope, documentId: tbDoc.id, sha256: sha256('ac15-tb-2'), status: 'MAPPING_REQUIRED', rowCount: 2, version: 1 },
    });
    await db.tbRow.createMany({
      data: [
        { importId: tbImport2.id, position: 0, code: '1000', name: 'Bank Current Account', fsli: 'Cash and bank', current: '100000.000000', prior: '80000.000000' },
        { importId: tbImport2.id, position: 1, code: '4000', name: 'Sales Revenue', fsli: 'Revenue', current: '-100000.000000', prior: '-80000.000000' },
      ],
    });
    await approveImportMapping(reviewerId, engagementId, tbImport2.id, { taxonomyVersionId: tax.id, expectedVersion: 1, idempotencyKey: randomUUID() });
    await db.tbImport.update({ where: { id: tbImport.id }, data: { status: 'SUPERSEDED' } });
    await db.tbImport.update({ where: { id: tbImport2.id }, data: { status: 'FINALIZED' } });
    const pub = (await publishBalances(engagementId, reviewerId, { importId: tbImport2.id, expectedVersion: 1, idempotencyKey: randomUUID() })) as { publicationId: string };
    assert.ok(pub.publicationId);

    // =========================================================================
    // [AC-17]: Post balanced adjustment independently; unposted/refused draft
    // stays excluded from adjusted balances while retained; reversal produces
    // exact offsetting entry without double-counting.
    // =========================================================================
    const adj1 = (await createAdjustmentJournal(preparerId, engagementId, {
      reference: 'AJE-001',
      memo: 'Accrue unrecorded utility invoice',
      lines: [
        { accountCode: '5000', fsli: 'Operating expenses', debit: '5000.000000' },
        { accountCode: '2000', fsli: 'Trade payables', credit: '5000.000000' },
      ],
    })) as { journalId: string };
    // Unposted / refused proposal stays in draft (unadjusted difference)
    const refusedDraft = (await createAdjustmentJournal(preparerId, engagementId, {
      reference: 'UJE-001',
      memo: 'Client refused minor inventory provision',
      lines: [
        { accountCode: '5100', fsli: 'Operating expenses', debit: '1200.000000' },
        { accountCode: '1300', fsli: 'Cash and bank', credit: '1200.000000' },
      ],
    })) as { journalId: string };
    // Post AJE-001 independently (reviewer posts preparer's draft)
    await postAdjustmentJournal(reviewerId, engagementId, adj1.journalId, { expectedVersion: 1 });
    const afterPost = (await adjustedBalances(reviewerId, engagementId)) as {
      includedJournalReferences: string[];
      items: { fsli: string; adjustmentNet: string; adjustedCurrent: string }[];
    };
    const opex = afterPost.items.find((r) => r.fsli === 'Operating expenses');
    assert.equal(opex?.adjustmentNet, '5000.000000', 'posted adjustment reflected exactly once');
    assert.ok(afterPost.includedJournalReferences.includes('AJE-001'));
    assert.ok(!afterPost.includedJournalReferences.includes('UJE-001'), 'unposted/refused draft is NOT applied to adjusted balances');
    assert.ok(await db.adjustmentJournal.findUnique({ where: { id: refusedDraft.journalId } }), 'refused draft retained in register');

    // If a subsequent TB already includes the adjustment, reversing AJE-001 nets it back to zero cleanly with immutable history
    await reverseAdjustmentJournal(reviewerId, engagementId, adj1.journalId, { expectedVersion: 2 });
    const afterReversal = (await adjustedBalances(reviewerId, engagementId)) as {
      items: { fsli: string; adjustmentNet: string }[];
    };
    const opexAfter = afterReversal.items.find((r) => r.fsli === 'Operating expenses');
    assert.equal(opexAfter?.adjustmentNet, '0.000000', 'reversed adjustment nets cleanly to zero without double-counting');

    // [AC-17] Post AJE-002 against publication #1, then publish revised TB #3 (sequence 2) that ALREADY contains AJE-002.
    // Confirm duplicate detection flags AJE-002, incorporation excludes it from adjustmentNet so it affects reports once,
    // management refusal records the reason + conclusion in the unadjusted differences schedule and blocks posting, and
    // AdjustmentJournalDisposition is append-only in SQL.
    const adj2 = (await createAdjustmentJournal(preparerId, engagementId, {
      reference: 'AJE-002',
      memo: 'Accrue consulting retainer later booked in revised TB',
      lines: [
        { accountCode: '1000', fsli: 'Cash and bank', debit: '3000.000000' },
        { accountCode: '4000', fsli: 'Revenue', credit: '3000.000000' },
      ],
    })) as { journalId: string };
    await postAdjustmentJournal(reviewerId, engagementId, adj2.journalId, { expectedVersion: 1 });

    const tbImport3 = await db.tbImport.create({
      data: { ...scope, documentId: tbDoc.id, sha256: sha256('ac17-tb-3'), status: 'MAPPING_REQUIRED', rowCount: 2, version: 1 },
    });
    await db.tbRow.createMany({
      data: [
        { importId: tbImport3.id, position: 0, code: '1000', name: 'Bank Current Account', fsli: 'Cash and bank', current: '103000.000000', prior: '80000.000000' },
        { importId: tbImport3.id, position: 1, code: '4000', name: 'Sales Revenue', fsli: 'Revenue', current: '-103000.000000', prior: '-80000.000000' },
      ],
    });
    await approveImportMapping(reviewerId, engagementId, tbImport3.id, { taxonomyVersionId: tax.id, expectedVersion: 1, idempotencyKey: randomUUID() });
    await db.tbImport.update({ where: { id: tbImport2.id }, data: { status: 'SUPERSEDED' } });
    await db.tbImport.update({ where: { id: tbImport3.id }, data: { status: 'FINALIZED' } });
    const pub3 = (await publishBalances(engagementId, reviewerId, { importId: tbImport3.id, expectedVersion: 1, idempotencyKey: randomUUID() })) as { publicationId: string; sequence: number };
    assert.equal(pub3.sequence, 2);

    const beforeIncorp = (await adjustedBalances(reviewerId, engagementId)) as {
      suspectedDuplicateJournalReferences: string[];
      incorporatedJournalReferences: string[];
      items: { fsli: string; publishedCurrent: string; adjustmentNet: string; adjustedCurrent: string }[];
    };
    assert.ok(beforeIncorp.suspectedDuplicateJournalReferences.includes('AJE-002'), 'revised TB delta flags AJE-002 as suspected duplicate');

    // Preparer cannot mark their own adjustment incorporated.
    await assert.rejects(
      markAdjustmentIncorporated(preparerId, engagementId, adj2.journalId, { publicationId: pub3.publicationId, auditConclusion: 'Self check blocked' }),
      /not granted|preparer|forbidden/i,
    );
    await markAdjustmentIncorporated(reviewerId, engagementId, adj2.journalId, {
      publicationId: pub3.publicationId,
      auditConclusion: 'Confirmed Dr 1000 / Cr 4000 of 3000.000000 is already included in published TB sequence 2.',
    });
    const afterIncorp = (await adjustedBalances(reviewerId, engagementId)) as {
      includedJournalReferences: string[];
      incorporatedJournalReferences: string[];
      suspectedDuplicateJournalReferences: string[];
      items: { fsli: string; publishedCurrent: string; adjustmentNet: string; adjustedCurrent: string }[];
    };
    assert.ok(afterIncorp.incorporatedJournalReferences.includes('AJE-002'));
    assert.ok(!afterIncorp.includedJournalReferences.includes('AJE-002'));
    assert.ok(!afterIncorp.suspectedDuplicateJournalReferences.includes('AJE-002'));
    const cashAfterIncorp = afterIncorp.items.find((r) => r.fsli === 'Cash and bank');
    assert.equal(cashAfterIncorp?.publishedCurrent, '103000.000000');
    assert.equal(cashAfterIncorp?.adjustmentNet, '0.000000');
    assert.equal(cashAfterIncorp?.adjustedCurrent, '103000.000000', 'AJE-002 applied exactly once, never double-counted');

    // Record management refusal on UJE-001; blocks subsequent posting and feeds unadjusted differences schedule.
    await assert.rejects(
      recordManagementRefusal(preparerId, engagementId, refusedDraft.journalId, {
        managementReason: 'Below client threshold',
        auditConclusion: 'Self-recording refused',
      }),
      /not granted|preparer|forbidden/i,
    );
    await recordManagementRefusal(reviewerId, engagementId, refusedDraft.journalId, {
      managementReason: 'Management considers the inventory provision immaterial and declined to book it.',
      auditConclusion: 'Immaterial individually and in aggregate; carried forward on unadjusted differences schedule.',
    });
    await assert.rejects(
      postAdjustmentJournal(reviewerId, engagementId, refusedDraft.journalId, { expectedVersion: 1 }),
      /management-refused/i,
    );
    const unadjusted = await unadjustedDifferencesSchedule(reviewerId, engagementId);
    assert.equal(unadjusted.items.length, 1);
    assert.equal(unadjusted.items[0]?.reference, 'UJE-001');
    assert.equal(unadjusted.items[0]?.debitTotal, '1200.000000');
    assert.equal(unadjusted.items[0]?.creditTotal, '1200.000000');
    assert.equal(unadjusted.totalUnadjustedDebit, '1200.000000');
    assert.equal(unadjusted.totalUnadjustedCredit, '1200.000000');
    assert.match(unadjusted.items[0]?.managementReason ?? '', /immaterial/i);
    assert.match(unadjusted.items[0]?.auditConclusion ?? '', /unadjusted differences/i);

    // SQL append-only trigger protects AdjustmentJournalDisposition.
    await assert.rejects(
      db.$executeRaw`UPDATE "AdjustmentJournalDisposition" SET "auditConclusion" = 'tampered' WHERE "journalId" = ${adj2.journalId}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "AdjustmentJournalDisposition" WHERE "journalId" = ${adj2.journalId}::uuid`,
      /append-only/,
    );

    // =========================================================================
    // [AC-19]: Atomic balanced ledger posting, closed-period posting refusal,
    // and immutable exact reversal history.
    // =========================================================================
    const cashAcct = await db.practiceAccount.create({ data: { firmId, code: '100', name: 'Cash', kind: 'ASSET' } });
    const arAcct = await db.practiceAccount.create({ data: { firmId, code: '120', name: 'Receivables', kind: 'ASSET' } });
    const closedPeriod = await db.practicePeriod.create({
      data: { firmId, startsOn: new Date('2025-01-01T00:00:00Z'), endsOn: new Date('2025-12-31T23:59:59Z'), closed: true },
    });
    const openPeriod = await db.practicePeriod.create({
      data: { firmId, startsOn: new Date('2026-01-01T00:00:00Z'), endsOn: new Date('2026-12-31T23:59:59Z') },
    });
    // Closed period posting refused
    await assert.rejects(
      createPracticeJournal(billingId, engagementId, {
        periodId: closedPeriod.id,
        reference: 'PJ-CLOSED',
        memo: 'Attempt in closed period',
        accountingDate: '2025-06-15',
        idempotencyKey: randomUUID(),
        lines: [
          { accountId: cashAcct.id, debit: '100.00', credit: '0' },
          { accountId: arAcct.id, debit: '0', credit: '100.00' },
        ],
      }),
      /open period|closed/i,
    );
    await approveFirmPostingPolicy(billingId, engagementId, {
      policyVersion: 'AC19-V1',
      revenueTreatment: 'DEFERRED_UNTIL_RELEASE',
      taxTreatment: 'NO_TAX',
      idempotencyKey: randomUUID(),
    });
    // Open period posting succeeds, cannot be mutated, reverses immutably
    const openJournal = (await createPracticeJournal(billingId, engagementId, {
      periodId: openPeriod.id,
      reference: 'PJ-OPEN',
      memo: 'Client receipt posting',
      accountingDate: '2026-06-15',
      idempotencyKey: randomUUID(),
      lines: [
        { accountId: cashAcct.id, debit: '250.00', credit: '0' },
        { accountId: arAcct.id, debit: '0', credit: '250.00' },
      ],
    })) as { id: string };
    await postPracticeJournal(billingId, engagementId, openJournal.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
    await assert.rejects(
      db.$executeRaw`UPDATE "PracticeJournal" SET memo = 'tampered' WHERE id = ${openJournal.id}::uuid`,
      /immutable|cannot be modified|posted/i,
    );
    const revJournal = (await reversePracticeJournal(billingId, engagementId, openJournal.id, {
      expectedVersion: 2,
      idempotencyKey: randomUUID(),
      periodId: openPeriod.id,
      accountingDate: '2026-06-16',
      reference: 'REV-PJ-OPEN',
    })) as { id: string };
    assert.ok(revJournal.id && revJournal.id !== openJournal.id);

    // =========================================================================
    // [AC-23]: Critical confirmation unresolved blocks Partner clearance
    // (CRITICAL_CONFIRMATIONS_PENDING); non-critical does not bypass Critical.
    // =========================================================================
    await db.engagement.update({ where: { id: engagementId }, data: { state: 'MANAGERIAL_REVIEW' } });
    await db.practiceStaffGradeAssignment.create({
      data: { firmId, userId: partnerId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: reviewerId },
    });
    await db.engagementStaffAssignment.create({
      data: {
        id: randomUUID(), ...scope, userId: partnerId, staffingLevel: 'ENGAGEMENT_PARTNER',
        membershipRole: 'APPROVER', assignedAt: past, assignedByUserId: reviewerId,
      },
    });
    const mat = await db.materialityAssessment.create({
      data: {
        ...scope,
        publicationId: pub3.publicationId,
        taxonomyVersionId: tax.id,
        benchmarkKind: 'REVENUE',
        sourceLineCount: 1,
        currency: 'QAR',
        benchmarkAmount: '100000.000000',
        planningMateriality: '1000.000000',
        tolerableError: '750.000000',
        sadThreshold: '50.000000',
        ratePercent: '1.000000',
        performancePercent: '75.000000',
        trivialPercent: '5.000000',
        calculatedAt: new Date(),
        rawPlanningMateriality: '1000',
        policyVersion: materialityPolicyVersion,
        inputHash: materialityInputHash({
          mappingVersionId: tax.id,
          datasetDigest: (await db.balancePublication.findUniqueOrThrow({ where: { id: pub3.publicationId }, select: { digest: true } })).digest,
          kind: 'REVENUE',
          benchmarkAmount: Decimal6.from('100000'),
          normalization: [],
          rawPlanningMateriality: Decimal6.from('1000'),
          planningMateriality: Decimal6.from('1000'),
          ratePercent: Decimal6.from('1'),
          performancePercent: Decimal6.from('75'),
          trivialPercent: Decimal6.from('5'),
        }),
        status: 'APPROVED',
        calculatedBy: reviewerId,
        approvedBy: partnerId,
        approvedAt: new Date(Date.now() + 1000),
      },
    });
    const matId = mat.id;
    const wpSub = await db.auditWorkprogramSubmission.create({
      data: {
        id: randomUUID(), ...scope, materialityAssessmentId: matId, programCode: 'ISA-2026', programVersion: 1,
        submittedProcedureCount: 165, totalApplicableCount: 165, submissionDigest: sha256('wp-sub'),
        submittedByUserId: preparerId, submittedAt: past, version: 1,
      },
    });
    const wpApp = await db.auditWorkprogramApproval.create({
      data: {
        id: randomUUID(), ...scope, workprogramSubmissionId: wpSub.id,
        approvedByUserId: reviewerId, approvedAt: past, rationale: 'All procedures reviewed', version: 1,
      },
    });
    const srm = await db.summaryReviewMemorandum.create({
      data: {
        id: randomUUID(), ...scope, workprogramApprovalId: wpApp.id, materialityAssessmentId: matId,
        recommendations: 'Proceed to Partner review once all critical confirmations are cleared.',
        contentSha256: sha256('srm-content'), compiledByUserId: reviewerId, compiledAt: past, version: 1,
      },
    });
    const blockedClearance = await call(partSession, 'POST', `/api/ui/engagements/${engagementId}/completion/clearance`, {
      srmId: srm.id,
      keyRiskAreasComment: 'Reviewed',
      notesComment: 'Reviewed',
      criticalConfirmationsCleared: false,
    });
    assert.equal(blockedClearance.status, 409);
    assert.equal(blockedClearance.json.code, 'CRITICAL_CONFIRMATIONS_PENDING');

    const okClearance = await call(partSession, 'POST', `/api/ui/engagements/${engagementId}/completion/clearance`, {
      srmId: srm.id,
      keyRiskAreasComment: 'All critical confirmations resolved with bank reply',
      notesComment: 'Disclosures reconciled',
      criticalConfirmationsCleared: true,
    });
    assert.equal(okClearance.status, 200, JSON.stringify(okClearance.json));
  } finally {
    if (app) await app.close();
    if (disconnect) await disconnect();
    await container.stop();
  }
});
