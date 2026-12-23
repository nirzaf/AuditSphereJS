import { acceptPresentedProposalFixture } from './factories/proposal-client.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const key = () => randomUUID();
type CommandResult = { id: string; kind?: string; status?: string; revision?: number; number?: number; amount?: string; proposalId?: string; proposalRevision?: number; contractFee?: string; dueOn?: string };
const asRecord = (value: unknown): CommandResult => { assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'command returned no record'); return value as CommandResult; };

test('[AC-54] the commercial onboarding spine enforces the dual-key and advance gates end to end', { timeout: process.platform === 'win32' ? 360_000 : 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('commercial').withUsername('owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, UnitOfWork, createProposal, presentProposal, acceptProposal, createAcceptanceCase, recordAcceptanceAnswer, completeAcceptanceReview, clearAcceptanceCase, recordRiskClearance, dualKeyStatus, approveFirmPostingPolicy, issueInvoice, voidInvoice, listInvoices, recordInvoicePayment, issueInvoiceReceipt, applyLifecycleCommand, databasePool } = await import('@auditsphere/server');
    try {
      const firmId = randomUUID(), clientId = randomUUID(), engagementId = randomUUID(), userId = randomUUID(), partnerId = randomUUID(), billingId = randomUUID();
      await db.user.createMany({ data: [
        { id: userId, email: 'commercial@test.local', role: 'APPROVER' },
        { id: partnerId, email: 'partner@test.local', role: 'APPROVER' },
        { id: billingId, email: 'billing@test.local', role: 'BILLING' },
      ] });
      await db.firm.create({ data: { id: firmId, name: 'Onboarding firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Onboarding client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Onboarding engagement' } });
      await db.membership.createMany({ data: [
        { userId: userId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: partnerId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: billingId, firmId, clientId, engagementId, role: 'BILLING' },
      ] });
      await db.roleGrant.createMany({ data: [
        { userId, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: userId },
        { userId, capability: 'LIFECYCLE_COMMAND', firmId, grantedBy: userId },
        { userId: billingId, capability: 'PRACTICE_MANAGE', firmId, grantedBy: billingId },
        { userId: billingId, capability: 'PRACTICE_POST', firmId, grantedBy: billingId },
        { userId: billingId, capability: 'LIFECYCLE_COMMAND', firmId, grantedBy: billingId },
        { userId: partnerId, capability: 'RISK_PARTNER_CLEAR', firmId, grantedBy: userId },
        { userId: partnerId, capability: 'LIFECYCLE_COMMAND', firmId, grantedBy: userId },
      ] });
      const lifecycle = async (command: string, actor = userId) => {
        const engagement = await db.engagement.findUniqueOrThrow({ where: { id: engagementId }, select: { version: true } });
        return applyLifecycleCommand(engagementId, actor, { command, expectedVersion: engagement.version, idempotencyKey: key() });
      };

      // LEAD_INGESTION refuses commercial transitions without a proposal.
      await assert.rejects(lifecycle('OPEN_PROPOSAL'), /Draft a commercial proposal/);
      const proposal = asRecord(await createProposal(userId, engagementId, { idempotencyKey: key(), service: 'External statutory audit', periodStart: '2025-01-01', periodEnd: '2025-12-31', totalAmount: '120000.02' }));
      await assert.rejects(lifecycle('OPEN_PROPOSAL', billingId), /authorized staff role/i, 'billing authority does not confer partner proposal authority');
      await lifecycle('OPEN_PROPOSAL');
      assert.equal((await db.engagement.findUnique({ where: { id: engagementId } }))?.state, 'PROPOSAL_GENERATION');

      // Dispatch requires a presented revision; presenting pins the snapshot.
      await assert.rejects(lifecycle('DISPATCH_PROPOSAL'), /Present a proposal revision/);
      await assert.rejects(presentProposal(userId, engagementId, proposal.id, { idempotencyKey: key(), expectedVersion: 2 }), /Proposal changed; reload before presenting/);
      await presentProposal(userId, engagementId, proposal.id, { idempotencyKey: key(), expectedVersion: 1 });
      await lifecycle('DISPATCH_PROPOSAL');

      // INV-001: the letter is blocked with only one key, in either order.
      await assert.rejects(lifecycle('ISSUE_ENGAGEMENT_LETTER', billingId), /authorized staff role/i, 'billing staff cannot issue the partner engagement-letter gate');
      await assert.rejects(lifecycle('ISSUE_ENGAGEMENT_LETTER', partnerId), /Key 1 is missing/);
      await assert.rejects(acceptProposal(userId, engagementId, proposal.id, { idempotencyKey: key(), expectedVersion: 2, evidenceRef: 'signed-acceptance.pdf' }), /Only the authenticated client/);
      await acceptPresentedProposalFixture(userId, engagementId, proposal.id);
      await assert.rejects(lifecycle('ISSUE_ENGAGEMENT_LETTER', userId), /Key 2 is missing/);
      await assert.rejects(recordRiskClearance(userId, engagementId, { idempotencyKey: key(), reason: 'Partner clearance attempted without the authority.' }), /not granted/);
      await createAcceptanceCase(userId, engagementId, { idempotencyKey: key(), track: 'NEW_CLIENT' });
      await recordAcceptanceAnswer(userId, engagementId, { idempotencyKey: key(), questionId: 'ubo', answer: 'Holding family office', evidenceRef: 'ubo-register.pdf' });
      await recordAcceptanceAnswer(userId, engagementId, { idempotencyKey: key(), questionId: 'aml', answer: 'Cleared', evidenceRef: 'aml-check.pdf' });
      await recordAcceptanceAnswer(userId, engagementId, { idempotencyKey: key(), questionId: 'integrity', answer: 'No adverse findings' });
      await recordAcceptanceAnswer(userId, engagementId, { idempotencyKey: key(), questionId: 'independence', answer: 'Confirmed', evidenceRef: 'independence.pdf' });
      await completeAcceptanceReview(userId, engagementId);
      await clearAcceptanceCase(partnerId, engagementId, { idempotencyKey: key(), reason: 'ISA 220 acceptance complete; independence confirmed.' });
      const status = await dualKeyStatus(engagementId);
      assert.equal(status.key1Status, 'RECORDED'); assert.equal(status.key2Status, 'RECORDED'); assert.equal(status.letterIssued, false);
      await lifecycle('ISSUE_ENGAGEMENT_LETTER', partnerId);
      const letter = await db.engagementLetterRecord.findUnique({ where: { engagementId } });
      assert.match(letter?.letterText ?? '', /ENGAGEMENT LETTER \(ISA 210\)/);
      assert.match(letter?.letterText ?? '', /120000\.02 QAR/);
      // The issued letter is immutable at the database boundary.
      await assert.rejects(db.$executeRawUnsafe(`UPDATE "EngagementLetterRecord" SET "letterText" = 'tampered'`), /Issued commercial records are immutable/);

      // Invoice recognition fails closed unless the firm has provisioned the required chart
      // and an open accounting period. The eventual approval is an explicit firm decision.
      const receivableAccount = await db.practiceAccount.create({ data: { firmId, code: '120', name: 'Client receivables', kind: 'ASSET' } });
      const deferredFeeAccount = await db.practiceAccount.create({ data: { firmId, code: '200', name: 'Deferred engagement fees', kind: 'LIABILITY' } });
      await db.practicePeriod.create({ data: { firmId, startsOn: new Date('2000-01-01T00:00:00.000Z'), endsOn: new Date('2100-12-31T00:00:00.000Z') } });
      await assert.rejects(
        issueInvoice(userId, engagementId, { idempotencyKey: key(), kind: 'ADVANCE_50' as const, dueOn: '2025-12-31' }),
        /PRACTICE_MANAGE is not granted/i,
        'audit approval authority does not grant invoice authority',
      );
      await assert.rejects(
        issueInvoice(billingId, engagementId, { idempotencyKey: key(), kind: 'ADVANCE_50' as const, dueOn: '2025-12-31' }),
        /approved deferred-fee, no-tax firm posting policy is required/i,
      );
      assert.equal(await db.engagementInvoice.count({ where: { engagementId } }), 0, 'missing policy leaves no invoice behind');
      assert.equal(await db.practiceJournal.count({ where: { firmId } }), 0, 'missing policy leaves no journal behind');
      await approveFirmPostingPolicy(billingId, engagementId, {
        policyVersion: 'TEST-D07-1', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: key(),
      });

      // Invoice terms are derived from the exact accepted contract, not caller-supplied money.
      const forgedAmount = { idempotencyKey: key(), kind: 'ADVANCE_50' as const, dueOn: '2025-12-31', amount: '0.00' };
      await assert.rejects(issueInvoice(billingId, engagementId, forgedAmount), /Invoice amount is derived/);
      const advanceRequests = [
        { idempotencyKey: key(), kind: 'ADVANCE_50' as const, dueOn: '2025-12-31' },
        { idempotencyKey: key(), kind: 'ADVANCE_50' as const, dueOn: '2025-12-31' },
      ];
      const competingAdvances = await Promise.allSettled(advanceRequests.map(request => issueInvoice(billingId, engagementId, request)));
      assert.equal(competingAdvances.filter(result => result.status === 'fulfilled').length, 1, 'different-key requests cannot duplicate an active advance milestone');
      assert.equal(competingAdvances.filter(result => result.status === 'rejected').length, 1);
      const winningIndex = competingAdvances.findIndex(result => result.status === 'fulfilled');
      const invoice = asRecord((competingAdvances[winningIndex] as PromiseFulfilledResult<unknown>).value);
      assert.equal(invoice.kind, 'ADVANCE_50'); assert.equal(invoice.amount, '60000.01');
      assert.equal(invoice.contractFee, '120000.02'); assert.equal(invoice.proposalRevision, 1); assert.equal(invoice.dueOn, '2025-12-31');
      const recognition = await db.invoiceLedgerPosting.findUniqueOrThrow({ where: { invoiceId_firmId_engagementId: { invoiceId: invoice.id, firmId, engagementId } }, include: { journal: { include: { lines: true } } } });
      assert.equal(recognition.journal.status, 'POSTED');
      assert.equal(recognition.journal.reference, `INV-${String(invoice.number).padStart(6, '0')}-R01`);
      const recognitionLines = new Map(recognition.journal.lines.map(line => [line.accountId, { debit: line.debit.toString(), credit: line.credit.toString() }]));
      assert.deepEqual(recognitionLines.get(receivableAccount.id), { debit: '60000.01', credit: '0' });
      assert.deepEqual(recognitionLines.get(deferredFeeAccount.id), { debit: '0', credit: '60000.01' });
      assert.equal(asRecord(await issueInvoice(billingId, engagementId, advanceRequests[winningIndex])).id, invoice.id, 'a retry replays the same invoice');
      assert.equal(await db.engagementInvoice.count({ where: { engagementId, kind: 'ADVANCE_50', status: { not: 'VOID' } } }), 1);
      await assert.rejects(db.$executeRaw`UPDATE "EngagementInvoice" SET "amount" = "amount" + 1 WHERE id = ${invoice.id}::uuid`, /invoice terms and lines cannot be edited/i);
      await assert.rejects(db.$executeRaw`UPDATE "EngagementInvoiceLine" SET "amount" = "amount" + 1 WHERE "invoiceId" = ${invoice.id}::uuid`, /Issued commercial records are immutable/);

      const voidResult = asRecord(await voidInvoice(billingId, engagementId, invoice.id, { idempotencyKey: key(), reason: 'Superseded duplicate billing preview.' }));
      assert.equal(voidResult.status, 'VOID');
      assert.equal((await db.engagementInvoice.findUniqueOrThrow({ where: { id: invoice.id } })).status, 'VOID');
      const reversal = await db.practiceJournal.findUniqueOrThrow({ where: { reversalOf: recognition.journalId }, include: { lines: true } });
      assert.equal(reversal.status, 'POSTED');
      assert.deepEqual(new Map(reversal.lines.map(line => [line.accountId, { debit: line.debit.toString(), credit: line.credit.toString() }])), new Map([
        [receivableAccount.id, { debit: '0', credit: '60000.01' }],
        [deferredFeeAccount.id, { debit: '60000.01', credit: '0' }],
      ]), 'voiding creates an exact posted reversal of the recognition journal');
      await assert.rejects(db.$executeRaw`UPDATE "EngagementInvoice" SET "status" = 'ISSUED' WHERE id = ${invoice.id}::uuid`, /invoice status transition is not permitted/i);
      await assert.rejects(db.$executeRaw`DELETE FROM "InvoiceVoid" WHERE "invoiceId" = ${invoice.id}::uuid`, /Issued commercial records are immutable/);
      const reissueRequest = { idempotencyKey: key(), kind: 'ADVANCE_50' as const, dueOn: '2025-12-31' };
      const reissued = asRecord(await issueInvoice(billingId, engagementId, reissueRequest));
      assert.equal(reissued.revision, 2); assert.equal(reissued.number, (invoice.number ?? 0) + 1); assert.equal(reissued.amount, '60000.01');

      // INV-002: the portal stays inactive until the active advance is fully paid and receipted.
      await assert.rejects(lifecycle('ACTIVATE_PORTAL', billingId), /full 50% advance payment/);
      await assert.rejects(recordInvoicePayment(billingId, engagementId, reissued.id, { idempotencyKey: key(), amount: '0.00', reference: 'TRF-ZERO' }), /amount: must be positive/);
      await assert.rejects(db.$executeRaw`INSERT INTO "InvoicePayment" ("firmId", "invoiceId", "engagementId", "amount", "reference", "recordedBy") VALUES (${firmId}::uuid, ${reissued.id}::uuid, ${engagementId}::uuid, 60000.02, 'TRF-OVERPAY', ${billingId}::uuid)`, /Payment exceeds outstanding invoice balance/);
      const journalsBeforeMissingCash = await db.practiceJournal.count({ where: { firmId } });
      await assert.rejects(
        recordInvoicePayment(billingId, engagementId, reissued.id, { idempotencyKey: key(), amount: '25000.01', reference: 'TRF-MISSING-CASH' }),
        /Active posting accounts 100 \(cash\/bank\) and 120 \(receivables\)/,
      );
      assert.equal(await db.invoicePayment.count({ where: { invoiceId: reissued.id } }), 0, 'a missing cash account leaves no payment behind');
      assert.equal(await db.practiceJournal.count({ where: { firmId } }), journalsBeforeMissingCash, 'a refused payment leaves no cash journal behind');
      await assert.rejects(
        db.$transaction(tx => tx.invoicePayment.create({ data: { firmId, invoiceId: reissued.id, engagementId, amount: '1.00', reference: 'TRF-DIRECT-BYPASS', recordedBy: billingId } })),
        /Invoice payment must commit with one posted cash-receipt journal/,
        'the database rejects an unposted direct payment insert',
      );
      const cashAccount = await db.practiceAccount.create({ data: { firmId, code: '100', name: 'Cash and bank', kind: 'ASSET' } });
      await recordInvoicePayment(billingId, engagementId, reissued.id, { idempotencyKey: key(), amount: '25000.01', reference: 'TRF-001' });
      const firstPayment = await db.invoicePayment.findFirstOrThrow({ where: { invoiceId: reissued.id, reference: 'TRF-001' }, include: { ledgerPosting: { include: { journal: { include: { lines: true } } } } } });
      assert.equal(firstPayment.ledgerPosting?.journal.status, 'POSTED');
      assert.equal(firstPayment.ledgerPosting?.journal.reference, `PAY-${firstPayment.id}`);
      assert.equal(firstPayment.ledgerPosting?.journal.accountingDate.toISOString().slice(0, 10), firstPayment.recordedAt.toISOString().slice(0, 10));
      const firstPaymentLines = new Map(firstPayment.ledgerPosting?.journal.lines.map(line => [line.accountId, { debit: line.debit.toString(), credit: line.credit.toString() }]));
      assert.deepEqual(firstPaymentLines.get(cashAccount.id), { debit: '25000.01', credit: '0' });
      assert.deepEqual(firstPaymentLines.get(receivableAccount.id), { debit: '0', credit: '25000.01' });
      assert.equal(firstPayment.ledgerPosting?.journal.lines.length, 2, 'the cash receipt is a balanced two-line journal');
      const invoiceJournal = await db.invoiceLedgerPosting.findFirstOrThrow({ where: { invoiceId: reissued.id }, select: { journalId: true } });
      await assert.rejects(
        db.$transaction(async tx => {
          const unlinkedPayment = await tx.invoicePayment.create({ data: { firmId, invoiceId: reissued.id, engagementId, amount: '1.00', reference: 'TRF-WRONG-JOURNAL', recordedBy: billingId } });
          await tx.invoicePaymentLedgerPosting.create({ data: { firmId, engagementId, paymentId: unlinkedPayment.id, journalId: invoiceJournal.journalId, createdBy: billingId } });
        }),
        /Invoice payment journal reference does not match the payment/,
        'the database rejects linking a payment to another posted journal',
      );
      assert.equal(await db.invoicePayment.count({ where: { invoiceId: reissued.id } }), 1, 'a journal mismatch rolls back the attempted payment');
      await assert.rejects(db.invoicePaymentLedgerPosting.delete({ where: { paymentId_firmId_engagementId: { paymentId: firstPayment.id, firmId, engagementId } } }), /Invoice payment ledger posting links are immutable/);
      assert.equal((await listInvoices(engagementId)).find(row => row.id === reissued.id)?.paidToDate, '25000.01');
      await recordInvoicePayment(billingId, engagementId, reissued.id, { idempotencyKey: key(), amount: '34999.99', reference: 'TRF-002' });
      assert.equal((await listInvoices(engagementId)).find(row => row.id === reissued.id)?.paidToDate, '60000.00');
      await assert.rejects(lifecycle('ACTIVATE_PORTAL', billingId), /full 50% advance payment/);
      await recordInvoicePayment(billingId, engagementId, reissued.id, { idempotencyKey: key(), amount: '0.01', reference: 'TRF-003' });
      assert.equal((await listInvoices(engagementId)).find(row => row.id === reissued.id)?.paidToDate, '60000.01');
      assert.equal((await db.engagementInvoice.findUnique({ where: { id: reissued.id } }))?.status, 'PAID');
      assert.equal(await db.invoicePaymentLedgerPosting.count({ where: { engagementId } }), 3, 'every partial payment has one immutable cash journal link');
      await assert.rejects(voidInvoice(billingId, engagementId, reissued.id, { idempotencyKey: key(), reason: 'Cannot void a settled invoice.' }), /only an issued, unpaid invoice/i);
      await assert.rejects(lifecycle('ACTIVATE_PORTAL', billingId), /official advance receipt/);
      await issueInvoiceReceipt(billingId, engagementId, reissued.id, key());
      const beforeActivation = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
      const activation = { command: 'ACTIVATE_PORTAL', expectedVersion: beforeActivation.version, idempotencyKey: key() };
      // Simulate a changed review after the letter was issued. The rejected attempt rolls back
      // the fixture change as well, preserving the recorded clearance for the successful retry.
      await assert.rejects(db.$transaction(async tx => {
        await tx.acceptanceCase.updateMany({ where: { engagementId }, data: { reviewVersion: { increment: 1 } } });
        return applyLifecycleCommand(engagementId, billingId, activation, new UnitOfWork(tx));
      }, { timeout: 30_000 }), /PARTNER_RISK_CLEARANCE_STALE/);
      assert.equal(await db.commandReceipt.count({ where: { key: activation.idempotencyKey } }), 0);
      assert.deepEqual(await db.engagement.findUnique({ where: { id: engagementId } }), beforeActivation);
      const [firstActivation, replayedActivation] = await Promise.all([
        applyLifecycleCommand(engagementId, billingId, activation),
        applyLifecycleCommand(engagementId, billingId, activation),
      ]);
      assert.deepEqual(firstActivation, replayedActivation);
      const transitions = await db.engagementTransition.findMany({ where: { engagementId, command: 'ACTIVATE_PORTAL' } });
      assert.equal(transitions.length, 1);
      assert.equal((transitions[0].evidence as Record<string, unknown>)['key1ProposalId'], proposal.id);
      assert.equal((transitions[0].evidence as Record<string, unknown>)['advanceInvoiceId'], reissued.id);
      assert.equal((await db.engagement.findUnique({ where: { id: engagementId } }))?.state, 'PORTAL_ACTIVE_PLANNING');

      // Final amount is the remaining half; same-key retries replay and different keys conflict.
      const finalInvoiceRequest = { idempotencyKey: key(), kind: 'FINAL_50' as const, dueOn: '2026-01-31' };
      const [secondValue, replayValue] = await Promise.all([
        issueInvoice(billingId, engagementId, finalInvoiceRequest),
        issueInvoice(billingId, engagementId, finalInvoiceRequest),
      ]);
      const second = asRecord(secondValue);
      assert.equal(asRecord(replayValue).id, second.id, 'concurrent retry must return the original invoice');
      assert.equal(second.amount, '60000.01');
      assert.equal(second.number, (reissued.number ?? 0) + 1);
      await assert.rejects(db.$transaction(async tx => {
        await tx.invoiceVoid.create({ data: { invoiceId: second.id, firmId, engagementId, reason: 'Direct database bypass attempt.', voidedBy: billingId } });
        await tx.engagementInvoice.update({ where: { id: second.id }, data: { status: 'VOID' } });
      }), /exact posted reversal of its ledger recognition/i, 'the database rejects a reasoned void without its journal reversal');
      assert.equal((await db.engagementInvoice.findUniqueOrThrow({ where: { id: second.id } })).status, 'ISSUED', 'the failed bypass leaves the invoice issued');
      assert.equal(await db.invoiceVoid.count({ where: { invoiceId: second.id } }), 0, 'the failed bypass leaves no void record');
      await assert.rejects(issueInvoice(billingId, engagementId, { ...finalInvoiceRequest, idempotencyKey: key() }), /active invoice already exists/i);
      await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "InvoicePayment"`), /Issued commercial records are immutable/);
      await assert.rejects(issueInvoiceReceipt(billingId, engagementId, reissued.id, key()), /already settled|requires a settled/);
      // Idempotent replay of the settled command returns the stored outcome.
      const replayKey = key();
      const first = asRecord(await recordInvoicePayment(billingId, engagementId, second.id, { idempotencyKey: replayKey, amount: '1000.00', reference: 'TRF-004' }));
      const replay = asRecord(await recordInvoicePayment(billingId, engagementId, second.id, { idempotencyKey: replayKey, amount: '1000.00', reference: 'TRF-004' }));
      assert.deepEqual(replay, first);

      // ── AC-54: forged role/gate claims, current authority and the worker path for one operation ──
      // The same protected operation on all three paths is LOCK_ARCHIVE (COMPLIANCE_COUNTDOWN ->
      // ARCHIVED_READ_ONLY). The Angular completion screen posts partnerConfirmed=true and its
      // readiness digest to /api/ui/engagements/:id/early-lock (apps/ui/src/app/features/audit/
      // completion.ts); the internal lifecycle API posts the command to
      // /api/v1/engagements/:id/lifecycle (apps/web/src/module-workspace.ts); the scheduled 60-day
      // compliance deadline worker runs enforceComplianceArchiveDeadline. Role, gate, actor and
      // digest facts must all come from PostgreSQL on every path, never from the request body.
      const {
        createStaffSession, staffXsrfToken, EarlyLockUiController, GovernanceController, StaffSessionGuard,
        InternalGuard, lifecycleGates, enforceComplianceArchiveDeadline, COMPLIANCE_ARCHIVE_LOCK_EVENT, COMPLIANCE_ARCHIVE_LOCK_DAYS, fixtureUser,
        enqueueDueDeadlines, createScheduledDeadlineProcessor,
      } = await import('@auditsphere/server');
      const { dispatchPendingOutbox } = await import('../packages/server/src/platform/outbox.js');
      const sourceDbPool = (await import('../packages/server/src/platform/db.js')).databasePool;

      const archiveEngagement = async (name: string) => {
        const id = randomUUID();
        await db.engagement.create({ data: { id, firmId, clientId, name, serviceRoute: 'FinancialStatementAudit', state: 'COMPLIANCE_COUNTDOWN', version: 5 } });
        return id;
      };
      const assignEngagementPartner = async (scopeId: string, actorId: string, assignedBy = userId) => {
        if (!await db.practiceStaffGradeAssignment.findFirst({ where: { firmId, userId: actorId } }))
          await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: actorId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy } });
        await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId: scopeId, userId: actorId,
          staffingLevel: 'ENGAGEMENT_PARTNER', membershipRole: 'APPROVER', assignedAt: new Date('2020-01-01'), assignedByUserId: assignedBy } });
      };
      const recordHumanRelease = (scopeId: string, actorId: string) => db.engagementTransition.create({ data: {
        engagementId: scopeId, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN',
        actorId, evidence: { scenario: 'AC-54 recorded human release' }, version: 4,
      } });
      const seedArchiveDeadline = (scopeId: string, label: string, dueAt: Date, payload: Record<string, unknown> = {}) => db.scheduledDeadline.create({
        data: { firmId, clientId, engagementId: scopeId, idempotencyKey: `ac54:${label}:${randomUUID()}`, eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT,
          classification: 'ENFORCEMENT', dueAt, payload: payload as never },
      });
      const httpJson = async (url: string, method: 'GET' | 'POST', headers: Record<string, string>, body?: unknown) => {
        const response = await fetch(url, { method, headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const text = await response.text();
        let value: unknown = text;
        try { value = JSON.parse(text); } catch { /* non-JSON error text stays as text */ }
        return { status: response.status, value, text };
      };
      const staffHeaders = async (staffUserId: string) => {
        const session = await createStaffSession(staffUserId);
        const xsrf = staffXsrfToken(session.sessionToken);
        return { cookie: `auditsphere_session=${session.sessionToken}; XSRF-TOKEN=${xsrf}`, 'x-xsrf-token': xsrf };
      };

      let ac54App: { close(): Promise<void> } | undefined;
      try {
        const { createAc54HttpApp } = await import('../apps/api/tests/ac54-http-fixture.js');
        const http = await createAc54HttpApp();
        ac54App = http.app;
        const origin = http.origin;
        const uiBase = `${origin}/api/ui/engagements/`;
        const apiPath = (id: string) => `${origin}/api/v1/engagements/${id}/lifecycle`;

        // Interface path: the Angular early-lock screen. A REVIEWER with a valid staff session
        // cannot use a forged partnerConfirmed gate, forged role/capability claims or the digest.
        const interfaceEngagement = await archiveEngagement('AC-54 early-lock interface');
        const ac54ReviewerId = randomUUID();
        await db.user.create({ data: { id: ac54ReviewerId, email: 'ac54-reviewer@test.local', role: 'REVIEWER' } });
        await db.membership.createMany({ data: [
          { userId: partnerId, firmId, clientId, engagementId: interfaceEngagement, role: 'APPROVER' },
          { userId: ac54ReviewerId, firmId, clientId, engagementId: interfaceEngagement, role: 'REVIEWER' },
        ] });
        await db.roleGrant.create({ data: { userId: ac54ReviewerId, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId: interfaceEngagement, grantedBy: partnerId } });
        await assignEngagementPartner(interfaceEngagement, partnerId);
        const reviewerHeaders = await staffHeaders(ac54ReviewerId);
        const partnerHeaders = await staffHeaders(partnerId);
        const readinessUrl = `${uiBase}${interfaceEngagement}/early-lock/readiness`;
        const lockUrl = `${uiBase}${interfaceEngagement}/early-lock`;

        const noBasis = await httpJson(readinessUrl, 'GET', partnerHeaders);
        assert.equal(noBasis.status, 409);
        assert.equal((noBasis.value as { code: string }).code, 'COMPLIANCE_DEADLINE_MISSING');
        const archiveDueAt = '2024-03-01T00:00:00.000Z';
        await db.engagementTransition.create({ data: {
          engagementId: interfaceEngagement, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE',
          toState: 'COMPLIANCE_COUNTDOWN', actorId: partnerId, version: 4,
          evidence: { reportSignedAt: '2024-01-01T22:00:00.000Z', archiveDueAt },
        } });
        const unscheduled = await httpJson(readinessUrl, 'GET', partnerHeaders);
        assert.equal(unscheduled.status, 200);
        const missing = unscheduled.value as { state: string; dueAt: string; archiveReadinessDigest: string | null; blockers: string[] };
        assert.equal(missing.dueAt, archiveDueAt);
        assert.equal(missing.state, 'OVERDUE');
        assert.equal(missing.archiveReadinessDigest, null);
        assert.ok(missing.blockers.some(message => message.includes('not been scheduled')));
        await seedArchiveDeadline(interfaceEngagement, 'interface-readiness', new Date(Date.now() + 30 * 86_400_000));
        const reviewerReadiness = await httpJson(readinessUrl, 'GET', reviewerHeaders);
        assert.equal(reviewerReadiness.status, 403, 'only an Engagement Partner may review archive readiness');
        const reviewerForged = await httpJson(lockUrl, 'POST', reviewerHeaders, {
          expectedRevision: 5, partnerConfirmed: true, rationale: 'Forged role and gate from the interface', archiveReadinessDigest: 'a'.repeat(64),
          role: 'APPROVER', capabilities: ['LIFECYCLE_COMMAND'], gate: { ready: true, unmet: [] }, gates: [],
        });
        assert.equal(reviewerForged.status, 400, 'strict early-lock input rejects forged role and gate keys');
        assert.equal((reviewerForged.value as { code?: string }).code, 'request.invalid');
        assert.match(String((reviewerForged.value as { message?: string }).message), /Unrecognized key/);
        const reviewerLock = await httpJson(lockUrl, 'POST', reviewerHeaders, {
          expectedRevision: 5, partnerConfirmed: true, rationale: 'Reviewer claims the Partner gate', archiveReadinessDigest: 'b'.repeat(64),
        });
        assert.equal(reviewerLock.status, 403, 'partnerConfirmed=true from a non-Partner is refused');
        assert.equal((reviewerLock.value as { code?: string }).code, 'access.denied');
        assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: interfaceEngagement }, select: { state: true, version: true } }),
          { state: 'COMPLIANCE_COUNTDOWN', version: 5 });
        assert.equal(await db.engagementTransition.count({ where: { engagementId: interfaceEngagement, command: 'LOCK_ARCHIVE' } }), 0);
        assert.equal(await db.auditEvent.count({ where: { engagementId: interfaceEngagement } }), 0);

        const partnerReadiness = await httpJson(readinessUrl, 'GET', partnerHeaders);
        assert.equal(partnerReadiness.status, 200, partnerReadiness.text);
        const readiness = partnerReadiness.value as { archiveReadinessDigest?: string; blockers?: string[]; state?: string; revision?: number };
        assert.equal(readiness.state, 'SCHEDULED');
        assert.deepEqual(readiness.blockers, []);
        assert.equal(readiness.revision, 5);
        assert.match(readiness.archiveReadinessDigest ?? '', /^[a-f0-9]{64}$/);
        const partnerForged = await httpJson(lockUrl, 'POST', partnerHeaders, {
          expectedRevision: 5, partnerConfirmed: true, rationale: 'Partner smuggles role and gate fields', archiveReadinessDigest: readiness.archiveReadinessDigest,
          role: 'APPROVER', gate: { ready: true, unmet: [] },
        });
        assert.equal(partnerForged.status, 400, 'even a real Partner cannot add forged role or gate keys to the strict early-lock body');
        assert.match(String((partnerForged.value as { message?: string }).message), /Unrecognized key/);
        const partnerForgedDigest = await httpJson(lockUrl, 'POST', partnerHeaders, {
          expectedRevision: 5, partnerConfirmed: true, rationale: 'Partner forges the readiness digest gate', archiveReadinessDigest: 'c'.repeat(64),
        });
        assert.equal(partnerForgedDigest.status, 409, 'a forged readiness digest cannot pass the early-lock gate');
        assert.equal((partnerForgedDigest.value as { code?: string }).code, 'generation.stale');
        assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: interfaceEngagement }, select: { state: true, version: true } }),
          { state: 'COMPLIANCE_COUNTDOWN', version: 5 });
        const partnerLock = await httpJson(lockUrl, 'POST', partnerHeaders, {
          expectedRevision: 5, partnerConfirmed: true, rationale: 'Partner reviewed the readiness digest and locks the archive.', archiveReadinessDigest: readiness.archiveReadinessDigest,
        });
        assert.equal(partnerLock.status, 200, partnerLock.text);
        assert.deepEqual(partnerLock.value, { state: 'ARCHIVED_READ_ONLY', version: 6, frozenArchives: 0 });
        const interfaceLock = await db.engagementTransition.findFirstOrThrow({ where: { engagementId: interfaceEngagement, command: 'LOCK_ARCHIVE' } });
        assert.equal(interfaceLock.actorId, partnerId);
        assert.equal(interfaceLock.reason, 'Partner reviewed the readiness digest and locks the archive.');
        assert.equal(await db.auditEvent.count({ where: { engagementId: interfaceEngagement, action: 'LIFECYCLE_LOCK_ARCHIVE' } }), 1);

        // API path: the same LOCK_ARCHIVE command through the internal lifecycle route. The
        // dev-authenticated fixture actor sends the interface body plus forged role/gate/actor
        // claims; the server re-reads membership, role, capability, partner assignment and gates.
        process.env.DEV_AUTH_ENABLED = 'true';
        process.env.DEV_AUTH_TOKEN = 'ac54-internal-token';
        process.env.AUTH_PROVIDER = 'development';
        const apiEngagement = await archiveEngagement('AC-54 lifecycle API');
        await db.user.create({ data: { id: fixtureUser, email: 'ac54-fixture@test.local', role: 'REVIEWER' } });
        await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: apiEngagement, role: 'REVIEWER' } });
        await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId: apiEngagement, grantedBy: partnerId } });
        await recordHumanRelease(apiEngagement, partnerId);
        await seedArchiveDeadline(apiEngagement, 'api-readiness', new Date(Date.now() + 30 * 86_400_000));
        const apiHeaders = { authorization: 'Bearer ac54-internal-token' };
        const apiBody = (idempotencyKey: string) => ({
          command: 'LOCK_ARCHIVE', expectedVersion: 5, idempotencyKey, reason: 'AC-54 lifecycle API lock',
          role: 'APPROVER', capabilities: ['LIFECYCLE_COMMAND'], actorId: partnerId, approvedBy: partnerId,
          partnerConfirmed: true, gate: { ready: true, unmet: [] }, gates: [],
        });
        const apiNoCapability = await httpJson(apiPath(apiEngagement), 'POST', apiHeaders, apiBody(key()));
        assert.equal(apiNoCapability.status, 403, 'an identity-only caller cannot lock the archive with forged role and gate claims');
        assert.match(String((apiNoCapability.value as { message?: string }).message), /LIFECYCLE_COMMAND is not granted/);
        assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: apiEngagement }, select: { state: true, version: true } }),
          { state: 'COMPLIANCE_COUNTDOWN', version: 5 });
        assert.equal(await db.engagementTransition.count({ where: { engagementId: apiEngagement, command: 'LOCK_ARCHIVE' } }), 0);
        assert.equal(await db.auditEvent.count({ where: { engagementId: apiEngagement } }), 0);
        assert.equal(await db.commandReceipt.count({ where: { engagementId: apiEngagement } }), 0);

        await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'LIFECYCLE_COMMAND', firmId, clientId, engagementId: apiEngagement, grantedBy: partnerId } });
        const apiWrongRole = await httpJson(apiPath(apiEngagement), 'POST', apiHeaders, apiBody(key()));
        assert.equal(apiWrongRole.status, 403, 'a granted capability does not override the command staff role');
        assert.match(String((apiWrongRole.value as { message?: string }).message), /LOCK_ARCHIVE requires an authorized staff role/);
        assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: apiEngagement } })).state, 'COMPLIANCE_COUNTDOWN');

        await db.membership.update({ where: { userId_engagementId: { userId: fixtureUser, engagementId: apiEngagement } }, data: { role: 'APPROVER' } });
        await db.user.update({ where: { id: fixtureUser }, data: { role: 'APPROVER' } });
        const apiNoPartner = await httpJson(apiPath(apiEngagement), 'POST', apiHeaders, apiBody(key()));
        assert.equal(apiNoPartner.status, 409, apiNoPartner.text);
        assert.match(String((apiNoPartner.value as { message?: string }).message), /ARCHIVE_DEADLINE_OR_PARTNER_LOCK_REQUIRED/);
        const gateBeforePartner = await lifecycleGates(apiEngagement, fixtureUser);
        assert.deepEqual(gateBeforePartner.commands.map(command => [command.command, command.ready]), [['LOCK_ARCHIVE', false]]);
        assert.ok(gateBeforePartner.commands[0]!.unmet.some(issue => issue.code === 'ARCHIVE_DEADLINE_OR_PARTNER_LOCK_REQUIRED'));
        assert.equal(await db.engagementTransition.count({ where: { engagementId: apiEngagement, command: 'LOCK_ARCHIVE' } }), 0);

        await assignEngagementPartner(apiEngagement, fixtureUser, partnerId);
        const apiLockKey = key();
        const apiLockBody = apiBody(apiLockKey);
        const apiLock = await httpJson(apiPath(apiEngagement), 'POST', apiHeaders, apiLockBody);
        assert.equal(apiLock.status, 201, apiLock.text);
        assert.deepEqual(apiLock.value, { state: 'ARCHIVED_READ_ONLY', version: 6 });
        const apiLockTransition = await db.engagementTransition.findFirstOrThrow({ where: { engagementId: apiEngagement, command: 'LOCK_ARCHIVE' } });
        assert.equal(apiLockTransition.actorId, fixtureUser);
        assert.equal(apiLockTransition.reason, 'AC-54 lifecycle API lock');
        const apiLockAudit = await db.auditEvent.findMany({ where: { engagementId: apiEngagement, action: 'LIFECYCLE_LOCK_ARCHIVE' } });
        assert.equal(apiLockAudit.length, 1);
        assert.equal(apiLockAudit[0]!.actorId, fixtureUser);
        assert.equal((await db.commandReceipt.findUniqueOrThrow({ where: { key: apiLockKey } })).actorId, fixtureUser);
        const apiReplay = await httpJson(apiPath(apiEngagement), 'POST', apiHeaders, apiLockBody);
        assert.equal(apiReplay.status, 201);
        assert.deepEqual(apiReplay.value, apiLock.value);
        assert.equal(await db.engagementTransition.count({ where: { engagementId: apiEngagement, command: 'LOCK_ARCHIVE' } }), 1);

        // Worker path: the scheduled 60-day archive deadline runs the same LOCK_ARCHIVE
        // transition. It has no staff session; its only human evidence is the recorded
        // RELEASE_FINAL_PACKAGE transition it looks up in PostgreSQL, never the deadline payload.
        const workerEngagement = await archiveEngagement('AC-54 archive deadline worker');
        const forgedWorkerPayload = { engagementId: workerEngagement, actorId: randomUUID(), role: 'APPROVER', partnerConfirmed: true,
          gate: { ready: true, unmet: [] }, finalReleaseTransitionId: randomUUID(), approvedBy: partnerId };
        const firstDeadline = await seedArchiveDeadline(workerEngagement, 'worker-no-release', new Date(Date.now() - 3_600_000), forgedWorkerPayload);
        const workerNow = new Date(Date.now() - 1_800_000);
        assert.equal((await enqueueDueDeadlines({ now: workerNow, batchSize: 5 })).scanned, 1);
        const deadlineProcessor = createScheduledDeadlineProcessor({ [COMPLIANCE_ARCHIVE_LOCK_EVENT]: enforceComplianceArchiveDeadline }, () => workerNow);
        const dispatchDeadline = async () => dispatchPendingOutbox(async dispatch => {
          assert.equal(dispatch.queue, 'scheduled-deadlines');
          await deadlineProcessor({ id: dispatch.jobId, data: dispatch.data, attemptsMade: 0, opts: { attempts: 1 } });
        });
        assert.deepEqual(await dispatchDeadline(), { claimed: 1, published: 1, failed: 0 });
        assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: firstDeadline.id } })).state, 'COMPLETED');
        const refusedOperation = await db.backgroundOperation.findUniqueOrThrow({ where: { id: firstDeadline.id } });
        assert.equal(refusedOperation.state, 'COMPLETED');
        assert.equal((refusedOperation.result as { outcome?: string }).outcome, 'RELEASE_TRANSITION_MISSING');
        assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: workerEngagement }, select: { state: true, version: true } }),
          { state: 'COMPLIANCE_COUNTDOWN', version: 5 });
        assert.equal(await db.engagementTransition.count({ where: { engagementId: workerEngagement } }), 0, 'the worker cannot invent the human release approval it requires');
        assert.equal(await db.auditEvent.count({ where: { engagementId: workerEngagement } }), 0);

        const workerRelease = await recordHumanRelease(workerEngagement, partnerId);
        const secondDeadline = await seedArchiveDeadline(workerEngagement, 'worker-with-release', new Date(Date.now() - 3_600_000));
        assert.equal((await enqueueDueDeadlines({ now: workerNow, batchSize: 5 })).scanned, 1);
        assert.deepEqual(await dispatchDeadline(), { claimed: 1, published: 1, failed: 0 });
        assert.equal((await db.scheduledDeadline.findUniqueOrThrow({ where: { id: secondDeadline.id } })).state, 'COMPLETED');
        assert.deepEqual(await db.engagement.findUniqueOrThrow({ where: { id: workerEngagement }, select: { state: true, version: true } }),
          { state: 'ARCHIVED_READ_ONLY', version: 6 });
        const workerTransitions = await db.engagementTransition.findMany({ where: { engagementId: workerEngagement }, orderBy: { createdAt: 'asc' } });
        assert.deepEqual(workerTransitions.map(transition => transition.command).sort(), ['LOCK_ARCHIVE', 'RELEASE_FINAL_PACKAGE']);
        const workerLock = workerTransitions.find(transition => transition.command === 'LOCK_ARCHIVE')!;
        const workerEvidence = workerLock.evidence as Record<string, unknown>;
        assert.equal(workerLock.actorId, partnerId, 'the automatic lock is attributed to the recorded human release actor, not to the forged payload');
        assert.equal(workerEvidence['finalReleaseTransitionId'], workerRelease.id);
        assert.notEqual(workerEvidence['finalReleaseTransitionId'], forgedWorkerPayload.finalReleaseTransitionId);
        assert.equal(await db.engagementTransition.count({ where: { engagementId: workerEngagement, command: 'RELEASE_FINAL_PACKAGE' } }), 1,
          'the worker recorded no human release: the only release is the one recorded by the fixture');
        const workerAudit = await db.auditEvent.findMany({ where: { engagementId: workerEngagement, action: 'LIFECYCLE_LOCK_ARCHIVE_SCHEDULED' } });
        assert.equal(workerAudit.length, 1);
        assert.equal(workerAudit[0]!.actorId, partnerId);

        // A completed legacy job can leave the engagement unfrozen when the release is missing.
        const stranded = await archiveEngagement('AC-34 completed without release');
        await db.membership.create({ data: { firmId, clientId, engagementId: stranded, userId: partnerId, role: 'APPROVER' } });
        await assignEngagementPartner(stranded, partnerId);
        await seedArchiveDeadline(stranded, 'legacy-no-release', new Date(workerNow.getTime() - 1000));
        assert.equal((await enqueueDueDeadlines({ now: workerNow, batchSize: 5 })).scanned, 1);
        assert.deepEqual(await dispatchDeadline(), { claimed: 1, published: 1, failed: 0 });
        const stalled = await httpJson(`${uiBase}${stranded}/early-lock/readiness`, 'GET', partnerHeaders);
        assert.equal(stalled.status, 200);
        const status = stalled.value as { deadlineState: string; state: string; escalation: string; rearmable: boolean; archiveReadinessDigest: string | null };
        assert.deepEqual([status.deadlineState, status.state, status.rearmable, status.archiveReadinessDigest],
          ['COMPLETED', 'OVERDUE', false, null]);
        assert.match(status.escalation, /completed without a committed freeze.*Records owner/i);
        const { sampleArchiveDeadlines } = await import('../packages/server/src/platform/observability/archive-deadlines.js');
        const { OperationalMetrics } = await import('../packages/server/src/platform/observability/metrics.js');
        const metrics = new OperationalMetrics(false);
        try {
          await sampleArchiveDeadlines(db, metrics, COMPLIANCE_ARCHIVE_LOCK_EVENT, COMPLIANCE_ARCHIVE_LOCK_DAYS, workerNow);
          assert.ok(metrics.render().includes('auditsphere_archive_deadlines{condition="completed_unfrozen"} 1\n'));
          assert.ok(!metrics.render().includes(stranded));
        } finally { metrics.close(); }

        // The same worker cannot leap a state gate: a deadline on an engagement that is not in
        // COMPLIANCE_COUNTDOWN changes nothing, whatever its forged payload claims.
        const wrongStateEngagement = await archiveEngagement('AC-54 worker state gate');
        await db.engagement.update({ where: { id: wrongStateEngagement }, data: { state: 'DELIVERABLE_RELEASE' } });
        const wrongStateDeadline = await seedArchiveDeadline(wrongStateEngagement, 'worker-wrong-state', new Date(Date.now() - 3_600_000),
          { ...forgedWorkerPayload, engagementId: wrongStateEngagement });
        const wrongStateOutcome = await db.$transaction(tx => enforceComplianceArchiveDeadline({ client: tx, deadline: wrongStateDeadline, now: workerNow }));
        assert.deepEqual(wrongStateOutcome, { outcome: 'STATE_NOT_ELIGIBLE', state: 'DELIVERABLE_RELEASE', version: 5 });
        assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: wrongStateEngagement } })).state, 'DELIVERABLE_RELEASE');
        assert.equal(await db.engagementTransition.count({ where: { engagementId: wrongStateEngagement } }), 0);

        // A failed day-59 job cannot be rearmed as an unsigned replacement for a day-60 release.
        const skewed = await archiveEngagement('AC-34 conflicting retry cutoff');
        const skewedScope = { firmId, clientId, engagementId: skewed };
        await db.membership.create({ data: { ...skewedScope, userId: partnerId, role: 'APPROVER' } });
        await assignEngagementPartner(skewed, partnerId);
        const signedRelease = await db.engagementTransition.create({ data: {
          engagementId: skewed, command: 'RELEASE_FINAL_PACKAGE', fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN',
          actorId: partnerId, version: 4, evidence: { signatureApprovalId: randomUUID(),
            reportSignedAt: '2024-01-01T22:00:00.000Z', archiveDueAt: '2024-03-01T00:00:00.000Z' },
        } });
        const premature = new Date('2024-02-29T00:00:00.000Z');
        await db.scheduledDeadline.create({ data: { ...skewedScope, classification: 'ENFORCEMENT',
          eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT, idempotencyKey: randomUUID(), state: 'FAILED',
          payload: { finalReleaseTransitionId: signedRelease.id }, dueAt: premature, queuedAt: premature, failedAt: premature } });
        const rejected = await httpJson(`${uiBase}${skewed}/early-lock/deadline/rearm`, 'POST', partnerHeaders,
          { expectedRevision: 5, rationale: 'Retry the failed archive job', requestKey: randomUUID() });
        assert.equal(rejected.status, 409);
        assert.equal((rejected.value as { code: string }).code, 'state.conflict');
        assert.equal(await db.scheduledDeadline.count({ where: skewedScope }), 1);
        assert.equal(await db.auditEvent.count({ where: { engagementId: skewed } }), 0);

        // A legacy failed schedule can explain an overdue clock without proving a package release.
        const orphan = await archiveEngagement('AC-34 legacy deadline without release');
        const orphanScope = { firmId, clientId, engagementId: orphan };
        await db.membership.create({ data: { ...orphanScope, userId: partnerId, role: 'APPROVER' } });
        await assignEngagementPartner(orphan, partnerId);
        const failedAt = new Date(Date.now() - 86_400_000);
        const failed = await db.scheduledDeadline.create({ data: { ...orphanScope,
          eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT, classification: 'ENFORCEMENT', idempotencyKey: randomUUID(),
          state: 'FAILED', payload: {}, dueAt: failedAt, queuedAt: failedAt, failedAt } });
        const orphanPath = `${uiBase}${orphan}/early-lock`;
        const before = await httpJson(orphanPath + '/readiness', 'GET', partnerHeaders);
        assert.equal(before.status, 200);
        const retryBody = { expectedRevision: 5, rationale: 'Retry the failed archive job', requestKey: randomUUID() };
        const retry = () => httpJson(orphanPath + '/deadline/rearm', 'POST', partnerHeaders, retryBody);
        const refused = await retry();
        assert.equal(refused.status, 409);
        assert.equal((refused.value as { code: string }).code, 'state.conflict');
        const view = before.value as { rearmable: boolean; escalation: string; overdue: boolean; archiveReadinessDigest: string | null };
        assert.equal(view.rearmable, false);
        assert.equal(view.overdue, true);
        assert.equal(view.archiveReadinessDigest, null);
        assert.match(view.escalation, /release transition/i);
        assert.equal(await db.scheduledDeadline.count({ where: orphanScope }), 1);
        assert.equal(await db.auditEvent.count({ where: { engagementId: orphan } }), 0);
        const recorded = await recordHumanRelease(orphan, partnerId);
        const accepted = await retry();
        assert.equal(accepted.status, 200);
        const successor = await db.scheduledDeadline.findUniqueOrThrow({ where: { id: (accepted.value as { deadlineId: string }).deadlineId } });
        assert.equal((successor.payload as { finalReleaseTransitionId: string }).finalReleaseTransitionId, recorded.id);
        assert.equal(successor.dueAt.getTime(), failed.dueAt.getTime());
        const replay = await retry();
        assert.equal(replay.status, 200);
        assert.deepEqual(replay.value, { ...(accepted.value as object), replayed: true });

        // A matching key and rationale cannot turn an unrelated job into a retry receipt.
        const receipt = { engagementId: orphan, finalReleaseTransitionId: recorded.id, rearmOf: failed.id };
        const otherRelease = await db.scheduledDeadline.create({ data: { ...orphanScope,
          eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT, classification: 'ENFORCEMENT', idempotencyKey: randomUUID(),
          state: 'FAILED', payload: { finalReleaseTransitionId: randomUUID() }, dueAt: failedAt, queuedAt: failedAt, failedAt } });
        const collisions = [
          { payload: { ...receipt, rearmOf: otherRelease.id } },
          { payload: receipt, dueAt: new Date(failedAt.getTime() + 1) },
          { payload: { ...receipt, finalReleaseTransitionId: randomUUID() } },
          { payload: { ...receipt, rearmOf: randomUUID() } },
          { payload: { ...receipt, rearmOf: successor.id } },
          { payload: { ...receipt, engagementId: randomUUID() } },
          { payload: { ...receipt, requestKey: randomUUID() } },
          { payload: receipt, classification: 'INFORMATIONAL' },
          { payload: receipt, eventType: 'other.event' },
        ] as const;
        for (const collision of collisions) {
          const requestKey = randomUUID();
          await db.scheduledDeadline.create({ data: { ...orphanScope,
            eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT, classification: 'ENFORCEMENT', dueAt: failedAt, ...collision,
            idempotencyKey: `compliance-archive-lock-60d:${orphan}:rearm:${requestKey}`,
            state: 'CANCELLED', cancelledAt: new Date(),
            payload: { requestKey, rationale: retryBody.rationale, ...collision.payload },
          } });
          const result = await httpJson(orphanPath + '/deadline/rearm', 'POST', partnerHeaders, { ...retryBody, requestKey });
          assert.equal(result.status, 409);
          assert.equal((result.value as { code: string }).code, 'idempotency.conflict');
        }
        assert.equal(await db.scheduledDeadline.count({ where: orphanScope }), 3 + collisions.length);
        assert.equal(await db.auditEvent.count({ where: { engagementId: orphan, action: 'COMPLIANCE_ARCHIVE_DEADLINE_REARMED' } }), 1);

        console.log('AC-54 verified deadline evidence and authorization across early lock, lifecycle API and the archive worker.');
      } finally {
        await ac54App?.close();
        await sourceDbPool.end().catch(() => undefined);
      }
    } finally {
      await db.$disconnect();
      await databasePool.end().catch(() => undefined);
    }
  } finally { await container.stop(); }
});
