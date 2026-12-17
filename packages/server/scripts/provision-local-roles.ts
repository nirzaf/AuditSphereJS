import 'dotenv/config';
import { Client } from 'pg';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { schedulerRoleGrants } from '../src/platform/scheduler-role-grants.js';
const administrativeUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL!;
const url = new URL(administrativeUrl);
if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/auditsphere') throw new Error('This provisioner is restricted to the named local development database');
const client = new Client({ connectionString: administrativeUrl }); await client.connect();
const settings: Record<string, string> = { MIGRATION_DATABASE_URL: administrativeUrl };
try {
  for (const [role, variable] of [['auditsphere_api', 'DATABASE_URL'], ['auditsphere_worker', 'WORKER_DATABASE_URL'], ['auditsphere_report', 'REPORT_DATABASE_URL']] as const) {
    const existing = process.env[variable];
    const password = existing && new URL(existing).username === role ? new URL(existing).password : randomBytes(32).toString('hex');
    const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
    if (!found.rowCount) await client.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${password.replaceAll("'", "''")}'`);
    else await client.query(`ALTER ROLE ${role} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${password.replaceAll("'", "''")}'`);
    await client.query(`GRANT CONNECT ON DATABASE auditsphere TO ${role}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    const connection = new URL(administrativeUrl); connection.username = role; connection.password = password; settings[variable] = connection.toString();
  }
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  // Grants are explicit per table on purpose: a new table is inaccessible until this list is
  // deliberately extended, so least privilege is not silently widened by a migration.
  await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON "Firm", "Client", "User", "Membership", "Engagement", "Document", "TbImport", "TbRow", "CommandReceipt" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientLedgerBatch", "ClientLedgerJournal", "ClientLedgerLine", "ClientLedgerDecision" TO auditsphere_api');
  await client.query('GRANT UPDATE ("importState") ON "ClientLedgerBatch" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientDimensionRevision", "ClientDimensionEdit" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, DELETE ON "ClientDimensionDefinition", "ClientDimensionValue" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "canonicalDigest", "editVersion", "impactAcknowledged", "validatedAt", "publishedByUserId", "publishedAt") ON "ClientDimensionRevision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientLedgerChart", "ClientLedgerAccount", "ClientLedgerAlias", "ClientLedgerDimension" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "publishedByUserId", "publishedAt", "publicationDigest") ON "ClientLedgerChart" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientReportingBook", "ClientReportingPeriod", "PeriodDataset", "PeriodDatasetRow", "PeriodSourceDecision" TO auditsphere_api');
  await client.query('GRANT UPDATE ("importState") ON "PeriodDataset" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "StatementLayout", "StatementLayoutReceipt" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, revision, lines, "lineCount", "layoutHash", "publisherId", "publishedAt", "publishReason") ON "StatementLayout" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "RetainedWorkpaper", "RetainedWorkpaperContent", "WorkpaperCommand", "ProcedureRiskLink", "CurrencyConfiguration", "CurrencyObservation", "CurrencyApproval", "AccountingProfileRevision", "FxSchedule", "FxDecision", "ExternalPack", "ExternalPackDecision", "ComponentPin", "PinApproval", "IntercompanyMatch", "MatchApproval", "GroupProfile", "GroupAcceptance", "PerimeterApproval", "GroupJournal", "GroupReview", "MatchReservation", "ConsolidationRun", "RunApproval", "GroupDeliverable", "GroupDeliveryAction", "AdvancedSchedule", "AdvancedExecution", "ScheduleReview", "ExecutionReview", "ConsolidationOwnership", "ConsolidationScope", "ConsolidationGroup", "ConsolidationGrant", "ConsolidationRevocation", "ConsolidationMember", "PlanningReceipt", "AccountingEvidenceAction", "RetainedAccountingLink", "SpecialistSchedule", "AdjustmentPlan", "AdjustedSnapshot", "PeriodJournalAction", "JournalReflection", "PeriodJournalCreation", "PeriodMapping", "PeriodMappingAllocation", "PeriodMappingReview", "ClientLedgerProof", "ClientLedgerProofReview" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FinancialPackageBuild", "PackageCashReview", "StatementPin", "StatementContentReview", "StatementRender", "StatementArtifact", "StatementComposition", "PackageDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT (id, "packageId", "actorId", version) ON "PackageTextRender" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "packageId", "actorId", version, digest, state, "createdAt"), UPDATE (state, bytes, digest, "finishedAt") ON "PackageTextRender" TO auditsphere_worker');
  await client.query('GRANT SELECT ON pending_statement_snapshots TO auditsphere_worker');
  await client.query('GRANT SELECT (id, identity, format, state, "createdAt"), UPDATE (state, bytes, digest, provenance) ON "StatementRender" TO auditsphere_worker');
  await client.query('GRANT SELECT ON validated_component_packages, "FinancialPackage", "PackageCashLineage" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FinancialPackage", "PackageCashLineage" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "FinancialPackageBuild", "PeriodMapping", "PeriodMappingAllocation", "PeriodMappingReview", "ClientLedgerChart", "ClientReportingBook", "PeriodSourceDecision", "ClientLedgerDecision", "AdjustmentPlan", "AdjustedSnapshot" TO auditsphere_worker');
  await client.query('GRANT SELECT (id, "journalId", sequence) ON "JournalReflection" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "RetainedPeriodTask", "RetainedPbcRequest", "RetainedReconciliation", "RetainedReconciliationProof", "RetainedReconciliationItem", "RetainedReconciliationPreparation", "RetainedValuationPreparation", "RetainedValuation", "RetainedJournalRisk", "RetainedAnalyticalReview", "RetainedAuditProcedure", "RetainedProcedureDefinition", "CurrentAuditProcedure", "RetainedWorkpaperDraft", "RetainedProcedureResult" TO auditsphere_api');
  await client.query('GRANT SELECT ON "ClientLedgerProof", "ClientLedgerBatch", "ClientLedgerJournal", "ClientLedgerLine", "ClientReportingPeriod" TO auditsphere_worker');
  await client.query('GRANT SELECT (id, active, role) ON "User" TO auditsphere_worker');
  await client.query('GRANT SELECT ("userId", "engagementId", "clientId", "firmId", role) ON "Membership" TO auditsphere_worker');
  await client.query('GRANT SELECT (id, "userId", capability, "engagementId", "clientId", "firmId", "grantedAt", "revokedAt", "expiresAt") ON "RoleGrant" TO auditsphere_worker');
  await client.query('GRANT SELECT (id, "engagementId", "releasedAt") ON "EngagementHold" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "PeriodDataset", "PeriodDatasetRow" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "FirmAccount", "FirmPeriod", "FirmJournal", "FirmJournalLine", "FirmPosting", "FirmPostingLine", "LedgerSourceLink", "LedgerPostingReceipt", "PeriodCloseDecision" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, revision, "closedAt") ON "FirmPeriod" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "approvedByUserId", "approvedAt", "postedAt") ON "FirmJournal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FirmExpense" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "journalId", "reviewedByUserId", "reviewedAt", "reviewComment", "postingId") ON "FirmExpense" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FirmEndOfServiceAccrual" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FirmEndOfServiceTreatment" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "confirmedByUserId", "confirmedAt", "confirmationNote") ON "FirmEndOfServiceTreatment" TO auditsphere_api');
  // Task-plan execution and recovery: append-only receipts and exact task provenance.
  // Only the mutable assignment, hold, due date and completion projection can change.
  await client.query('GRANT SELECT, INSERT ON "WorkTask", "WorkflowTaskBinding", "WorkflowTaskActivity", "WorkflowTaskPlanReceipt", "WorkflowTaskPlanReceiptItem" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "WorkflowTaskDependencyRevision", "WorkflowTaskPlanDependencyPin", "WorkflowTaskPlanEvidenceRule", "WorkflowTaskEvidenceAmendment" TO auditsphere_api');
  await client.query('GRANT SELECT ON "WorkflowTaskEffectiveDependency", "WorkflowTaskEffectiveEvidenceRule", "EngagementMilestonePlan" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "assigneeUserId", "dueDate", "completedAt") ON "WorkTask" TO auditsphere_api');
  await client.query('GRANT UPDATE (revision, "assigneeUserIdSnapshot", "assignmentSource", "heldAt", "holdReason") ON "WorkflowTaskBinding" TO auditsphere_api');
  // Workflow templates (docs/parity D-P28): decisions are append-only; steps, dependencies and evidence declarations are
  // replaced only while their revision is a draft, which the database guards enforce.
  await client.query('GRANT SELECT, INSERT ON "WorkflowTemplate", "WorkflowTemplateRevision", "WorkflowTemplateDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, DELETE ON "WorkflowTemplateStep", "WorkflowTemplateDependency", "WorkflowTemplateEvidenceRequirement" TO auditsphere_api');
  await client.query('GRANT UPDATE ("archivedAt", "archivedByUserId") ON "WorkflowTemplate" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, name, "serviceRoute", "industryKey", "contentDigest", "lastEditedByUserId", "updatedAt", "reviewedByUserId", "reviewedAt", "publishedByUserId", "publishedAt", revision) ON "WorkflowTemplateRevision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "WorkflowReminderRule", "WorkflowReminderRuleRevision", "WorkflowReminderRuleDecision" TO auditsphere_api');
  await client.query('GRANT UPDATE ("currentPublishedRevisionId", "suspendedAt", "suspendedByUserId", "suspensionReason", revision) ON "WorkflowReminderRule" TO auditsphere_api');
  await client.query('GRANT UPDATE (name, "sourceKind", "recipientKind", "offsetDays", "repeatEveryDays", "maxScheduledWindowCount", "timeZoneId", "quietHoursStart", "quietHoursEnd", "effectiveFromUtc", "contentDigest", status, "lastEditedByUserId", "updatedAt", "reviewedByUserId", "reviewedAt", "publishedByUserId", "publishedSessionGeneration", "publishedAt", revision) ON "WorkflowReminderRuleRevision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "StaffProfile", "StaffCertification", "StaffCertificationReview", "StaffAvailability", "StaffAllocation", "ResourcePlanningReceipt" TO auditsphere_api');
  await client.query('GRANT UPDATE (department, skills, "weeklyCapacityMinutes", "targetUtilizationPercent", "updatedAt", "updatedByUserId") ON "StaffProfile" TO auditsphere_api');
  await client.query('GRANT UPDATE ("plannedMinutes", "updatedAt", "updatedByUserId"), DELETE ON "StaffAllocation" TO auditsphere_api');
  for (const grant of schedulerRoleGrants) await client.query(grant);
  await client.query('GRANT SELECT, INSERT ON "AuditEvent", "EngagementTransition" TO auditsphere_api');
  // API commands create durable operation intent in the same business transaction; workers
  // claim and transition it. Neither role can delete operation history.
  await client.query('GRANT SELECT, INSERT ON "background_operations" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "IdentitySessionRevocation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "SecurityEvent" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "CommercialProposal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "RiskClearance", "EngagementLetterRecord", "EngagementInvoice", "InvoicePayment", "InvoiceReceipt", "InvoiceVoid", "InvoiceLedgerPosting", "InvoicePaymentLedgerPosting" TO auditsphere_api');
  await client.query('GRANT SELECT ON "CommercialProposal", "RiskClearance", "EngagementLetterRecord", "EngagementInvoice" TO auditsphere_report, auditsphere_worker');
  await client.query('GRANT SELECT ON "EngagementTransition" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "RoleGrant" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PracticeAccount", "PracticePeriod", "PracticeJournal", "PracticeJournalLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "PracticeExpense", "PracticeExpenseSettlement" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmRepository" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmRepository" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "PracticeExpenseReceipt" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PracticeExpenseReceiptUploadSession" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "PracticeExpenseReceiptUploadSession" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PracticeRateCard", "PracticeStaffGradeAssignment" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "PracticeTimeEntry" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeBookkeepingCounterparty", "NativeCounterpartyAmendment", "NativeCounterpartyAmendmentDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeClientAccountRoleConfiguration", "NativeClientAccountRoleDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalJournalTransition" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_operational_journal_post_intent(uuid, uuid, uuid, uuid, bigint, text, text) TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeOperationalPostedLedgerLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalJournalReversal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalOpeningBalance", "NativeOperationalOpeningApproval" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalInvoiceDraft" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeAuditFinding", "NativeAuditFindingAmendment", "NativeAuditPopulation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativePhysicalItem", "NativePhysicalMovement" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.lock_native_physical_custody(uuid,uuid,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualConfirmationRegistration", "NativeManualConfirmationCase", "NativeManualConfirmationAction" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_confirmation_register_context(uuid,uuid,uuid,uuid,bigint), public.native_confirmation_case_context(uuid,uuid,uuid,uuid,uuid,bigint), public.lock_native_confirmation_write(uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_audit_finding_granted(uuid,uuid,uuid,uuid,text), public.native_audit_finding_context(uuid,uuid,uuid,uuid,bigint), public.native_audit_finding_state(uuid,uuid,uuid,uuid,uuid,bigint), public.native_audit_finding_canonical_fields(jsonb), public.native_audit_finding_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,jsonb), public.lock_native_audit_finding_write(uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalInvoiceApproval", "NativeOperationalInvoiceOpenItem" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalCreditSubmission", "NativeOperationalCreditReturn" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeOperationalCreditJournalLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalCreditApproval" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeOperationalCreditOpenItem" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_credit_approval_power(uuid,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_credit_authority(uuid,uuid,uuid,bigint,boolean,uuid), public.lock_native_credit_authority(uuid,uuid,uuid,bigint,boolean,uuid), public.native_credit_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,text,text,jsonb), public.build_native_credit_basis(uuid,uuid,text,uuid,uuid,bigint,uuid,text,uuid,date,text,text,jsonb,uuid), public.native_credit_submit_preview(uuid,uuid,text,uuid,uuid,bigint,uuid,text,uuid,date,text,text,jsonb), public.native_credit_return_preview(uuid,uuid,text,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_operational_invoice_approve_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,text,text,text), public.native_invoice_approval_power(uuid,uuid,uuid), public.next_native_operational_posting(uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOperationalInvoiceSubmission", "NativeOperationalInvoiceSubmissionLine", "NativeOperationalInvoiceReturn" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_invoice_authority(uuid,uuid,uuid,bigint,boolean,uuid), public.native_invoice_current_mandate(uuid,uuid,uuid), public.native_invoice_preview_basis(uuid,uuid,uuid,text,uuid,bigint,bigint,uuid,text,text,uuid), public.native_operational_invoice_submit_preview(uuid,uuid,uuid,text,uuid,bigint,bigint,uuid,text,text), public.native_operational_invoice_return_preview(uuid,uuid,uuid,text,uuid,bigint), public.native_operational_invoice_submit_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,bigint,uuid,text,text,text), public.native_operational_invoice_return_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,text,text,text), public.lock_native_invoice_authority(uuid,uuid,uuid,bigint,boolean,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_operational_invoice_intent(uuid,uuid,uuid,text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_operational_control_account(uuid,uuid,uuid,uuid,date) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_operational_invoice_edit_intent(uuid,uuid,uuid,text,uuid,bigint,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_operational_journal_reversal_intent(uuid, uuid, uuid, uuid, bigint, uuid, text, date, text, text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_operational_journal_preview(uuid, uuid, uuid, uuid, bigint) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeBookkeepingPeriod", "NativeOperationalJournalDraft", "NativeOperationalJournalDraftLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOpeningBalanceVerification", "NativeOpeningBalanceRevision", "NativeOpeningBalanceReceipt", "NativeJournalManagementDecision", "NativeAnalyticalPreparation", "ClientLedgerRiskProvenance", "NativeJournalRiskFlagPreparation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeSubsequentEvent", "NativeSubsequentEventRevision", "NativeSubsequentEventReceipt" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativePracticeTimeTask", "NativePracticeTimeEntry", "NativePracticeTimeEvent" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativePbcDraft", "NativePbcDraftCommunication", "WorkflowTaskPlanPbcDraftLink" TO auditsphere_api');
  await client.query(`GRANT INSERT (id,"firmId","clientId","engagementId","clientMembershipId","clientOwnerUserId",
    "createdByUserId","reviewerUserId","requestId","actorEpoch","reviewBasis","dueDate",objective,"entityScope",area,
    "requestedFormat","controlTotals",confidentiality,"acceptanceCriteria","planLinkId") ON "NativePbcDraft" TO auditsphere_api`);
  await client.query(`GRANT INSERT (id,"firmId","clientId","engagementId","receiptId","itemOrdinal","templateRevisionId",
    "templateStepId","workflowTaskBindingId","workTaskId","nativePbcDraftId","previousTaskRevision","actorUserId","actorEpoch")
    ON "WorkflowTaskPlanPbcDraftLink" TO auditsphere_api`);
  await client.query('GRANT SELECT ON "NativePracticeTimeCurrent", "NativePracticeTimeChangeReceipt" TO auditsphere_api');
  await client.query(`GRANT INSERT (id,"firmId","clientId","engagementId","sourceEntryId","resultEntryId","requestId",
    "actorUserId","actorEpoch","requestHash",kind,"sourceRevision",reason,"workDate","startMinute","durationMinutes",activity,narrative)
    ON "NativePracticeTimeChangeReceipt" TO auditsphere_api`);
  await client.query('GRANT SELECT, INSERT, UPDATE ON "Notification" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "OutboundMessage" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "DeliveryAttempt" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "OutboundMessageAction" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "OutboundMessage" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "DeliveryAttempt" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "FirmPostingPolicy" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmPostingPolicy" TO auditsphere_report');
  await client.query('GRANT SELECT ON "PracticeAccount", "PracticePeriod", "PracticeJournal", "PracticeJournalLine" TO auditsphere_report');
  await client.query('GRANT SELECT ON "AuditChainHead", "AuditChainRecord", "AuditEvent" TO auditsphere_api, auditsphere_worker, auditsphere_report');
  await client.query('GRANT SELECT ON "RoleGrant" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT ON "BalancePublication", "PublishedBalanceRow" TO auditsphere_api');
  await client.query('GRANT SELECT ON "BalancePublication", "PublishedBalanceRow" TO auditsphere_report');
  await client.query('GRANT SELECT ON "BalancePublication", "PublishedBalanceRow" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "ClientRepository" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "DocumentVersion" TO auditsphere_api');
  await client.query('GRANT SELECT ON "ClientRepository", "DocumentVersion" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "ClientRepository", "DocumentVersion" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "DocumentTemplate", "FirmApprovedAsset" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "DocumentTemplateVersion", "DocumentTemplateApproval", "DocumentTemplateActivation", "DocumentTemplateVersionAsset", "FirmApprovedAssetApproval" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "FirmApprovedAssetVersion" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmApprovedAsset" TO auditsphere_worker');
  await client.query('GRANT SELECT, UPDATE ON "FirmApprovedAssetVersion" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "TaxonomyVersion", "TaxonomyLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "MappingApproval" TO auditsphere_api');
  await client.query('GRANT SELECT ON "TaxonomyVersion", "TaxonomyLine", "MappingApproval" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "TaxonomyVersion", "TaxonomyLine", "MappingApproval" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "MaterialityAssessment" TO auditsphere_api');
  await client.query('GRANT SELECT ON "MaterialityAssessment" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "MaterialityAssessment" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT ON "RiskItem", "RiskBandAssessment", "RiskPartnerClearance", "RiskOwnerAssignment" TO auditsphere_api');
  await client.query('GRANT SELECT ON "RiskItem", "RiskBandAssessment", "RiskPartnerClearance", "RiskOwnerAssignment" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "RiskItem", "RiskBandAssessment", "RiskPartnerClearance", "RiskOwnerAssignment" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "StoredObject" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "StoredObject" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "StoredObject" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "MappingMemoryEntry" TO auditsphere_api');
  await client.query('GRANT SELECT ON "MappingMemoryEntry" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "MappingMemoryEntry" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "ReviewNote" TO auditsphere_api');
  await client.query('GRANT SELECT ON "ReviewNote" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "ReviewNote" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "AdjustmentJournal", "AdjustmentJournalLine" TO auditsphere_api');
  await client.query('GRANT SELECT ON "AdjustmentJournal", "AdjustmentJournalLine" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "AdjustmentJournal", "AdjustmentJournalLine" TO auditsphere_report');
  await client.query('GRANT SELECT ON "Firm", "Client", "Document", "TbImport", "TbRow" TO auditsphere_worker');
  await client.query('GRANT UPDATE ON "TbImport" TO auditsphere_worker');
  await client.query('GRANT INSERT, UPDATE, DELETE ON "TbRow" TO auditsphere_worker');
  await client.query('GRANT INSERT ON "TbImportRowError" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "Firm", "Client", "Engagement", "TbImport", "TbRow" TO auditsphere_report');
  // Tables added after the original grant list. Privileges follow the operations the services
  // issue today: append-only records get SELECT and INSERT, versioned state also gets UPDATE.
  await client.query('GRANT SELECT, INSERT, UPDATE ON "operation_requests" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "DocumentUploadSession", "DocumentLink" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "DocumentUploadSession" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "Engagement" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "TbImportRowError" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "MaterialityInvalidation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "Lead", "AcceptanceCase" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientContact" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementInvoiceLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "InvoiceNumberSequence" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "PracticeTimeEntryCorrection" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "PortalUser" TO auditsphere_api');
  await client.query('GRANT SELECT ON "PortalMembership" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PortalCredentialToken", "PortalSession" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "StaffSession" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "UserProfile" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementCreation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientLifecycleEvent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientContactCreation" TO auditsphere_api');
  await client.query('GRANT UPDATE ("clientPrimary") ON "ClientContact" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientContactRouting" TO auditsphere_api');
  await client.query('GRANT UPDATE ("isPrimaryForPurpose", "revokedAt", "revokedBy", "revocationReason") ON "ClientContactRouting" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientRelationship" TO auditsphere_api');
  await client.query('GRANT UPDATE ("revokedAt", "revokedBy", "revocationReason") ON "ClientRelationship" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "LeadActivity" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "UnlistedServiceRouteRequest", "UnlistedServiceRouteDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "Opportunity" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AcceptanceQuestionEvidence", "ClientAcceptanceResponse", "ClientAcceptanceDecision", "AssessmentCommandReceipt", "AcceptanceScoringRuleSetRevision", "AcceptanceScoringRuleSetDecision", "ClientWorkspace" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "ClientAcceptanceClearance" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "approvedByUserId", "approvedAt", "approvalReason") ON "FirmPricingPolicy" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FirmCommercialProfile" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("active") ON "CommercialApprovalRule" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "approvedByUserId", "approvedAt") ON "RateCardVersion" TO auditsphere_api');
  await client.query('GRANT UPDATE ("stage", "expectedFee", "currency", "practiceClientId") ON "Opportunity" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "fee", "approvedByUserId", "approvedAt", "practiceClientId", "sentAt", "sentOfferSha256", "responseAt", "responseReason", "responseOfferSha256", "respondentName", "respondentEmail", "responseEvidenceReference", "responseChannel") ON "OpportunityProposal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "approvedAt", "validUntil") ON "QuotationVersion" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "QuotationApproval", "QuotationApprovalRevocation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CommercialDocument" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CommercialNotification", "ProposalResponseRecord" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementActivation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementDirectory", "EngagementDirectoryCategory" TO auditsphere_api');
  await client.query('GRANT SELECT ON "EngagementHold" TO auditsphere_api');
  await client.query('GRANT UPDATE ("state", "activatedEngagementId", "updatedAt") ON "ClientPortalIntent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientConversion", "ClientPortalIntent" TO auditsphere_api');
  // Fee agreements: the agreed terms are written once; only the engagement is linked later. A milestone changes only
  // to record its invoice and, once fully paid, its receipt (the migration 202612150010 guard keeps both immutable).
  await client.query('GRANT SELECT, INSERT ON "EngagementFeeAgreement", "FeeMilestone" TO auditsphere_api');
  await client.query('GRANT UPDATE ("engagementId") ON "EngagementFeeAgreement" TO auditsphere_api');
  await client.query('GRANT UPDATE ("state", "invoiceId", "receiptId", "paidAt") ON "FeeMilestone" TO auditsphere_api');
  // Billing (migration 202612150014): records are append-only apart from the profile's single approval, an invoice's
  // forward status and a reversal's single review.
  await client.query('GRANT SELECT, INSERT ON "FirmFinanceProfile", "BillingAccount", "BillingInvoice", "BillingInvoiceLine", "BillingSourceAllocation", "BillingReceipt", "BillingReceiptAllocation", "BillingCreditNote", "BillingReceiptAllocationReversal", "BillingCommandReceipt" TO auditsphere_api');
  await client.query('GRANT UPDATE ("approved", "approvedByUserId", "approvedAt", "approvedDraftRevision", "approvedDraftBasisSha256") ON "FirmFinanceProfile" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status", "approvedByUserId", "approvedAt", "postedAt", "sentAt") ON "BillingInvoice" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status", "reviewedByUserId", "reviewedAt", "reviewReason") ON "BillingReceiptAllocationReversal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "SignatureSpecimen", "FirmSealSpecimen" TO auditsphere_api');
  await client.query('GRANT UPDATE ("revokedAt") ON "SignatureSpecimen" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CorrespondenceDispatchRecord", "EngagementLetterAuthorization", "EngagementLetterAcceptance", "EngagementLetterSignedPdf", "EngagementLetterSignedPdfVerification" TO auditsphere_api');
  await client.query('GRANT UPDATE ("name", "email", "contactRole", "phone", "title", "signatoryAuthority", "approvedScope", "validFrom", "validTo", "isActive") ON "ClientContact" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientMaintenanceReceipt", "ClientOffboardingRecord" TO auditsphere_api');
  let environment = readFileSync('.env', 'utf8');
  for (const [key, value] of Object.entries(settings)) {
    const pattern = new RegExp(`^${key}=.*$`, 'm');
    environment = pattern.test(environment) ? environment.replace(pattern, () => `${key}=${value}`) : `${environment.trimEnd()}\n${key}=${value}\n`;
  }
  writeFileSync('.env', environment);
  console.log('Local API, worker and read-only report roles provisioned. Credentials saved only in ignored .env.');
} finally { await client.end(); }
