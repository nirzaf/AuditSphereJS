import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { startedApi } from './route-inventory.js';

/** Tables that reach an engagement and stay open on purpose once its file is closed, by reason. */
const OPEN: Record<string, string> = {
  'who may read the closed file': `Membership RoleGrant EngagementStaffAssignment EngagementStaffingChange PortalMembership
    PortalSession PortalAuthenticator PortalFirstSignInReceipt PortalCredentialToken ClientLoginLink NativePortalTermsConsent UserAccessInvitation M365AdministratorBootstrap`,
  'what happened, and jobs that refuse a closed file themselves': `AuditEvent AuditChainHead AuditChainRecord SecurityEvent CommandReceipt
    EngagementTransition OutboxEvent operation_requests background_operations BackgroundOperationEvent scheduled_deadlines
    OperatorCommandEvent OperatorCommandReceipt WorkflowTaskEvidenceRequestKey NativeTaskReminderRun NativeTaskReminderOutcome`,
  'messages': `Notification OutboundMessage OutboundMessageAction DeliveryAttempt CorrespondenceDispatchRecord CommercialNotification
    CommercialMailDeliveryAttempt CommercialMailRearm`,
  'the archive itself, holds and linked addenda': `EngagementHold RecordsArchive RecordsArchiveManifest RecordsArchiveManifestEntry
    RecordsArchiveManifestReview RecordsArchiveCopyOperation AuditArchiveAmendment AuditArchiveAmendmentEvent`,
  'the firm’s own fees, payments, time and staffing': `EngagementInvoice EngagementInvoiceLine InvoicePayment InvoiceReceipt InvoiceVoid
    InvoiceLedgerPosting InvoicePaymentLedgerPosting EngagementFeeAgreement FeeMilestone FeeIncomeEntry FeeBalanceTrigger FeeInvoiceDraftOperation PracticeTimeEntry
    PracticeTimeEntryCorrection NativePracticeTimeTask NativePracticeTimeEntry NativePracticeTimeCurrent NativePracticeTimeEvent
    NativePracticeTimeChangeReceipt StaffAllocation EngagementBudget BudgetLine BudgetPreparation BudgetApproval`,
  'acceptance of the client and signed letters, kept per client': `ClientAcceptanceClearance ClientAcceptanceDecision ClientWorkspace
    CommercialDocument EngagementLetterAcceptance EngagementLetterAuthorization EngagementLetterSignedPdf
    EngagementLetterSignedPdfVerification ProposalResponseRecord`,
  'where the file is stored, also for the archive copy': 'StoredObject DocumentUploadSession M365RepositoryBinding M365ExternalOperation',
  'a withdrawal, which only takes a permission away': `NativeRepresentationMandateRevocation NativeRepresentationPolicyRevocation
    NativeRepresentationScanPolicyRevocation NativeSimulatedConditionalTemplateRevocation NativePbcSimulationPolicyRevocation`,
  'the client’s own books and mapping memory, not an engagement file': `AccountingProfileRevision MappingMemoryEntry
    NativeBookkeepingCounterparty NativeBookkeepingPeriod NativeClientAccountRoleConfiguration NativeClientAccountRoleDecision
    NativeClientPeriodClose NativeCounterpartyAmendment NativeCounterpartyAmendmentDecision NativeManualSettlementDraft
    NativeManualSettlementJournalLine NativeOpenItemAllocationDecision NativeOpenItemAllocationLine NativeOpenItemAllocationSubmission
    NativeOperationalCreditApproval NativeOperationalCreditJournalLine NativeOperationalCreditOpenItem NativeOperationalCreditReturn
    NativeOperationalCreditSubmission NativeOperationalInvoiceApproval NativeOperationalInvoiceDraft NativeOperationalInvoiceOpenItem
    NativeOperationalInvoiceReturn NativeOperationalInvoiceSubmission NativeOperationalInvoiceSubmissionLine
    NativeOperationalJournalDraft NativeOperationalJournalDraftLine NativeOperationalJournalReversal NativeOperationalJournalTransition
    NativeOperationalOpeningApproval NativeOperationalOpeningBalance`,
  'group accounts, which only refer to a component package': `ComponentPin ConsolidationScope PinApproval AdvancedExecution AdvancedSchedule
    ComponentTranslation ConsolidationOwnership ConsolidationRun GroupJournal IntercompanyMatch PerimeterApproval ExecutionReview
    GroupDeliverable GroupReview MatchApproval MatchReservation RunApproval ScheduleReview TranslationReview GroupDeliveryAction`,
  'imported rows, written only together with their guarded import': `ClientLedgerJournal ClientLedgerLine PeriodDatasetRow
    PublishedBalanceRow TbRow`,
};
const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const [firmId, clientId, openId, closedId] = ['a', 'c', '1', '2'].map(c => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`);

test('R23-D08: a closed engagement file is read-only for every writer', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722').start();
  try {
    const uri = container.getConnectionUri();
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      AUTH_PROVIDER: 'development', DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: randomUUID(), WEB_ORIGIN: 'http://127.0.0.1:4200' });
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: process.env, timeout: 60_000, stdio: 'pipe' });
    const { db, fixtureUser: userId, CLOSED_FILE_MESSAGE, isClosedFileRefusal, UiErrorFilter } = await import('@auditsphere/server');
    try {
      // Every table with an engagement, or with a record of one, is guarded or left open with a reason.
      const tables = await db.$queryRaw<Array<{ name: string; guarded: boolean; changes: boolean | null; path: string[] | null }>>`
        WITH RECURSIVE reaching(id) AS (
          SELECT c.oid FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'engagementId' AND NOT a.attisdropped
            WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace
          UNION SELECT f.conrelid FROM pg_constraint f JOIN reaching r ON f.confrelid = r.id WHERE f.contype = 'f')
        SELECT c.relname::text AS name, t.oid IS NOT NULL AS guarded, t.tgtype & 24 = 24 AS changes,
          CASE WHEN t.tgnargs > 0 THEN trim_array(regexp_split_to_array(encode(t.tgargs, 'escape'), '\\\\000'), 1) END AS path
        FROM reaching JOIN pg_class c ON c.oid = reaching.id LEFT JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname = 'closed_file_read_only'
          AND t.tgenabled = 'O' ORDER BY 1`;
      const open = Object.values(OPEN).flatMap(names => names.split(/\s+/));
      assert.ok(tables.length > 300, `${tables.length} tables reach an engagement`);
      assert.deepEqual(tables.filter(table => !table.guarded).map(table => table.name).sort(), open.sort());
      // Only a copy requested before the closure may still be finished by the worker.
      assert.deepEqual(tables.filter(table => table.changes === false).map(table => table.name).sort(), ['PackageTextRender', 'StatementRender']);
      for (const { name, path } of tables) if (path) {
        // Every step of a path must exist, otherwise each write to an open file would fail as well.
        const [first, ...steps] = path, joins: string[] = [];
        for (let i = 0; i < steps.length; i += 3) joins.push(`JOIN "${steps[i]}" t${i / 3 + 1} ON t${i / 3 + 1}."${steps[i + 1]}" = t${i / 3}."${i ? steps[i - 1] : first}"`);
        await db.$queryRawUnsafe(`SELECT t${joins.length}."${path.at(-1)}" FROM "${name}" t0 ${joins.join(' ')} LIMIT 0`);
        assert.equal(path.at(-1), 'engagementId');
      }

      await db.firm.create({ data: { id: firmId, name: 'Closed file fixture' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Closed file client' } });
      await db.user.create({ data: { id: userId, email: 'closed-file@example.test', role: 'REVIEWER' } });
      const scope = { firmId, clientId };
      await db.engagement.createMany({ data: [{ ...scope, id: openId, name: 'Open', state: 'FIELDWORK_EXECUTION' },
        { ...scope, id: closedId, name: 'Closed', state: 'COMPLIANCE_COUNTDOWN' }] });
      const files = [openId, closedId];
      const [openRisk, closedRisk] = await Promise.all(files.map(engagementId =>
        db.riskItem.create({ data: { ...scope, engagementId, title: 'Risk', createdBy: userId } })));
      const [openNote, closedNote] = await Promise.all(files.map(engagementId =>
        db.reviewNote.create({ data: { ...scope, engagementId, workpackage: 'A', body: 'Note', raisedBy: userId } })));
      const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: 'STE', version: 1, status: 'DRAFT', createdBy: userId,
        lines: { create: [{ code: '100', label: 'Cash', statementSection: 'ASSETS', sortOrder: 1 }] } } });
      await db.taxonomyVersion.update({ where: { id: taxonomy.id }, data: { status: 'APPROVED', approvedBy: userId, approvedAt: new Date() } });
      const [openImport, closedImport] = await Promise.all(files.map(async engagementId => {
        const document = await db.document.create({ data: { engagementId, key: `${engagementId}/tb.csv`, sha256: 'a'.repeat(64), filename: 'tb.csv' } });
        return db.tbImport.create({ data: { ...scope, engagementId, documentId: document.id, sha256: 'a'.repeat(64), status: 'MAPPING_REQUIRED', rowCount: 1,
          rows: { create: [{ position: 0, code: '100', name: 'Cash', fsli: '100', current: '0', prior: '0' }] } } });
      }));

      // A write that waits for the closure is refused when the closure commits first.
      let closing!: () => void, commit!: () => void;
      const locked = new Promise<void>(done => { closing = done; }), decided = new Promise<void>(done => { commit = done; });
      const closure = db.$transaction(async tx => {
        await tx.engagement.update({ where: { id: closedId }, data: { state: 'ARCHIVED_READ_ONLY', version: { increment: 1 } } });
        await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${closedId}::uuid FOR UPDATE`;
        closing();
        await decided;
      }, { timeout: 20_000 });
      await locked;
      const late = db.reviewNote.update({ where: { id: closedNote.id }, data: { body: 'Late' } }).then(() => null, (error: unknown) => error);
      for (let waiting = 0; !waiting; ) [{ waiting }] = await db.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock'`;
      commit();
      await closure;
      const refusal = await late;
      assert.ok(isClosedFileRefusal(refusal), String(refusal));

      const band = (riskId: string) => ({ riskId, significant: false, fraudRisk: false, likelihood: 1, magnitude: 1, band: 'GREEN',
        ruleVersion: 'STE-RISK-BAND-2026.1', assessedBy: userId });
      const refused: Array<[string, () => Promise<unknown>]> = [
        ['add a record', () => db.reviewNote.create({ data: { ...scope, engagementId: closedId, workpackage: 'A', body: 'New', raisedBy: userId } })],
        ['change many records', () => db.reviewNote.updateMany({ where: { ...scope }, data: { workpackage: 'B' } })],
        ['delete a record', () => db.reviewNote.delete({ where: { id: closedNote.id } })],
        ['change a record with SQL', () => db.$executeRaw`UPDATE "ReviewNote" SET body = 'x' WHERE id = ${closedNote.id}::uuid`],
        ['add a record that reaches the file through its parent', () => db.riskBandAssessment.create({ data: band(closedRisk.id) })],
        ['move a record into the file', () => db.reviewNote.update({ where: { id: openNote.id }, data: { engagementId: closedId } })],
        ['move a record out of the file', () => db.reviewNote.update({ where: { id: closedNote.id }, data: { engagementId: openId } })],
        ['reopen the engagement', () => db.engagement.update({ where: { id: closedId }, data: { state: 'FIELDWORK_EXECUTION' } })],
        ['rename the engagement', () => db.engagement.update({ where: { id: closedId }, data: { name: 'Changed' } })],
        ['change it inside a transaction', () => db.$transaction(tx => tx.reviewNote.update({ where: { id: closedNote.id }, data: { body: 'x' } }))],
      ];
      for (const [what, change] of refused) {
        const error = await change().then(() => null, (reason: unknown) => reason);
        assert.ok(isClosedFileRefusal(error), `${what}: ${error}`);
      }
      const [kept] = await db.$queryRaw<Array<{ body: string; workpackage: string }>>`SELECT body, workpackage FROM "ReviewNote" WHERE "engagementId" = ${closedId}::uuid`;
      assert.deepEqual(kept, { body: 'Note', workpackage: 'A' });

      // The open file of the same client is not affected, and access to the closed file can still be arranged.
      await db.reviewNote.update({ where: { id: openNote.id }, data: { body: 'Changed' } });
      await db.riskBandAssessment.create({ data: band(openRisk.id) });
      await db.membership.createMany({ data: files.map(engagementId => ({ ...scope, engagementId, userId, role: 'REVIEWER' as const })) });
      await db.roleGrant.createMany({ data: (['ENGAGEMENT_READ', 'MAPPING_APPROVE'] as const).map(capability => ({ firmId, userId, capability, grantedBy: userId })) });
      await db.engagement.update({ where: { id: closedId }, data: { version: { increment: 1 } } });

      // The real API: approving a mapping has no check of its own, so the database refuses it on the closed file only.
      const { app } = await startedApi();
      try {
        const approve = (engagementId: string, importId: string) => app.getHttpAdapter().getInstance().inject({ method: 'POST',
          url: `/api/v1/engagements/${engagementId}/imports/${importId}/mapping-approval`, headers: { authorization: `Bearer ${process.env.DEV_AUTH_TOKEN}` },
          payload: { expectedVersion: 1, idempotencyKey: randomUUID() } });
        const allowed = await approve(openId, openImport.id), denied = await approve(closedId, closedImport.id);
        assert.equal(allowed.statusCode, 201, allowed.body);
        assert.equal(denied.statusCode, 409, denied.body);
        assert.equal(denied.json().error.message.message, CLOSED_FILE_MESSAGE);
        assert.equal(await db.commandReceipt.count({ where: { engagementId: closedId } }), 0);
      } finally { await app.close(); }

      // The workspace routes answer the same way, with a code that the screens explain.
      const sent: unknown[] = [];
      const reply = { header: () => reply, status(code: number) { sent.push(code); return reply; }, send(body: unknown) { sent.push(body); return reply; } };
      new UiErrorFilter().catch(refusal, { switchToHttp: () => ({ getRequest: () => ({}), getResponse: () => reply }) } as never);
      assert.deepEqual(sent, [409, { code: 'engagement.closed', message: CLOSED_FILE_MESSAGE }]);
    } finally { await db.$disconnect(); }
  } finally { await container.stop(); }
});
