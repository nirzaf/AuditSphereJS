import type { Client } from 'pg';
import { schedulerRoleGrants } from '../src/platform/scheduler-role-grants.js';

export const loginRoles = ['auditsphere_api', 'auditsphere_worker', 'auditsphere_report'] as const;

/** The table and function rights of the three deployed logins. The database owner applies them to existing roles. */
export async function grantLoginRights(client: Pick<Client, 'query'>) {
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  // Grants are explicit per table on purpose: a new table is inaccessible until this list is
  // deliberately extended, so least privilege is not silently widened by a migration.
  // R23-D02: engagement files are retained, so the API login may remove staff access but no records.
  await client.query('GRANT SELECT, INSERT, UPDATE ON "Firm", "Client", "User", "Membership", "Engagement", "Document", "TbImport", "TbRow", "CommandReceipt" TO auditsphere_api');
  await client.query('REVOKE DELETE ON "Firm", "Client", "User", "Engagement", "Document", "TbImport", "TbRow", "CommandReceipt" FROM auditsphere_api');
  await client.query('GRANT DELETE ON "Membership" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientLedgerPart", "ClientLedgerBatch", "ClientLedgerJournal", "ClientLedgerLine", "ClientLedgerDecision" TO auditsphere_api');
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
  await client.query('GRANT SELECT, INSERT ON "RetainedWorkpaper", "RetainedWorkpaperContent", "WorkpaperCommand", "ProcedureRiskLink", "WorkprogramRiskLink", "CurrencyConfiguration", "CurrencyObservation", "CurrencyApproval", "AccountingProfileRevision", "FxSchedule", "FxDecision", "ExternalPack", "ExternalPackDecision", "ComponentPin", "PinApproval", "ComponentTranslation", "TranslationReview", "IntercompanyMatch", "MatchApproval", "GroupProfile", "GroupAcceptance", "PerimeterApproval", "GroupJournal", "GroupReview", "MatchReservation", "ConsolidationRun", "RunApproval", "GroupDeliverable", "GroupDeliveryAction", "AdvancedSchedule", "AdvancedExecution", "ScheduleReview", "ExecutionReview", "ConsolidationOwnership", "ConsolidationScope", "ConsolidationGroup", "ConsolidationGrant", "ConsolidationRevocation", "ConsolidationMember", "PlanningReceipt", "AccountingEvidenceAction", "RetainedAccountingLink", "SpecialistSchedule", "AdjustmentPlan", "AdjustedSnapshot", "PeriodJournalAction", "JournalReflection", "PeriodJournalCreation", "PeriodMapping", "PeriodMappingAllocation", "PeriodMappingReview", "ClientLedgerProof", "ClientLedgerProofReview" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FinancialPackageBuild", "PackageCashReview", "StatementPin", "StatementContentReview", "StatementRender", "StatementArtifact", "StatementComposition", "PackageDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT (id, "packageId", "actorId", version) ON "PackageTextRender" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "packageId", "actorId", version, digest, state, "createdAt"), UPDATE (state, bytes, digest, "finishedAt") ON "PackageTextRender" TO auditsphere_worker');
  await client.query('GRANT SELECT ON public.pending_release_approval_days TO auditsphere_worker');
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
  await client.query('GRANT SELECT, INSERT ON "PracticeReportingPreviewProposal", "PracticeReportingPreviewApproval" TO auditsphere_api');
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
  await client.query('GRANT SELECT ON "NativeTaskReminderRun", "NativeTaskReminderOutcome" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_task_reminder_epoch(uuid), native_task_reminder_firm(uuid,uuid,timestamptz), native_task_reminder_scope(uuid,uuid,uuid,uuid,boolean,timestamptz), native_task_reminder_quiet(timestamptz,text,text), native_task_reminder_basis(uuid,uuid,uuid,bigint,uuid,uuid,uuid), native_task_reminder_admit(uuid,uuid,uuid,bigint,uuid,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_task_reminder_pending(), native_task_reminder_execute(uuid) TO auditsphere_worker');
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
  // Reviewed operator commands (D-P68): the API re-arms or cancels exact operations and appends immutable evidence;
  // firm safety rows are created by the bootstrap trigger, and the worker reads them before any provider call.
  await client.query('GRANT UPDATE (state, "errorCode", "unknownCode", "failedAt", "providerRetryAt", "attemptCount", "rearmedAt", "operatorRevision", "updatedAt", "cancelledAt", "cancellationDisposition") ON "background_operations" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "operationId", "completedAt", "failedAt", "dispatchClaimExpiresAt"), UPDATE ("failedAt", "lastDispatchErrorCode") ON "OutboxEvent" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ("operatingMode", "deploymentEpoch", "recoveryEpoch", "updatedAt") ON "FirmOperationSafety" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE (findings, "approvedRestartAt", "approvedByUserId") ON "OperationRecoverySession" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "BackgroundOperationEvent", "OperatorCommandEvent", "OperatorCommandReceipt" TO auditsphere_api');
  await client.query('GRANT SELECT ("firmId", "operatingMode") ON "FirmOperationSafety" TO auditsphere_worker');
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
  await client.query('GRANT SELECT, INSERT ON "NativeOpenItemAllocationSubmission" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeOpenItemAllocationDecision" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeOpenItemAllocationLine" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeOpenItemAllocationEffect" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_open_item_allocation_authority(uuid,uuid,uuid,bigint,boolean,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.lock_native_open_item_allocation_authority(uuid,uuid,uuid,bigint,boolean,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_open_item_allocation_intent(uuid,uuid,uuid,bigint,uuid,text,text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.build_native_open_item_allocation_basis(uuid,uuid,text,uuid,text,uuid,text,text,text,numeric,uuid,uuid,bigint,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_open_item_allocation_preview(uuid,uuid,text,uuid,text,uuid,text,text,text,numeric,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_open_item_allocation_review_preview(uuid,uuid,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualSettlementDraft" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeManualSettlementJournalLine" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_settlement_authority(uuid,uuid,uuid,bigint,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.lock_native_manual_settlement_authority(uuid,uuid,uuid,bigint,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_settlement_intent(uuid,uuid,uuid,bigint,uuid,text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_settlement_preview(uuid,uuid,uuid,bigint,uuid,uuid,uuid,text,text,text,date,text,numeric,text,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeLedgerSourceCapture" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeSupplementalProcedureCommand" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeSupplementalWorkpaper" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_supplemental_procedure_state(uuid,uuid,uuid,uuid,uuid,bigint,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_supplemental_procedure_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,jsonb) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativePhysicalProcedureLink" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_physical_procedure_basis(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualResultNote" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualResultNoteEvent" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_note_submitted(uuid,uuid,uuid,uuid,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_note_utf16_length(text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeVarianceRevision" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_variance_evidence(uuid,uuid,uuid,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_variance_amounts(numeric,numeric,numeric,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_variance_state(uuid,uuid,uuid,uuid,uuid,bigint,text,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_variance_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,text,text,uuid,bigint,text,jsonb) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeGoingConcernRevision" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_going_concern_evidence(uuid,uuid,uuid,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_going_concern_state(uuid,uuid,uuid,uuid,uuid,bigint,date) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_going_concern_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,date,text,uuid,bigint,text,jsonb) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualProcedureResult" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualProcedureResultReview" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_result_planning_basis(uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_result_submit_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,uuid,text,text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_result_review_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_result_current(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualProcedureDefinition" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManualProcedureDecision" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_procedure_hash(jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_procedure_text(text,int,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_procedure_authority(uuid,uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_procedure_author_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,text,text,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_manual_procedure_decision_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text,uuid,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "WorkpaperReservation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "WorkpaperReservationRelease" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.lock_workpaper_reservation_context(uuid,uuid,uuid,uuid,uuid,uuid,text,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_ledger_capture_authority(uuid,uuid,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_ledger_capture_basis(uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,date,text,text,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_tb_capture_preview(uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,date,text,text,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_gl_capture_preview(uuid,uuid,uuid,uuid,bigint,uuid,uuid,text,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_ledger_capture_current(uuid,uuid,uuid,uuid,bigint,uuid) TO auditsphere_api');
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
  await client.query('GRANT SELECT, INSERT ON "NativeClientPeriodClose" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeConfirmationResponseReview" TO auditsphere_api');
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
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PortalUser" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeQualitativeRiskEvent" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_qualitative_risk_staff(uuid,uuid,uuid,uuid), native_qualitative_risk_context(uuid,uuid,uuid,uuid,uuid,bigint,text), native_qualitative_risk_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,text,jsonb) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativePortalJournalPublication", "NativePortalJournalRevocation", "NativePortalJournalDecision" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_portal_journal_publication_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,integer,uuid,uuid,text,uuid,text,text), native_portal_journal_current(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text), native_portal_journal_decision_preview(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,text,text,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeSupplementalReviewPoint", "NativeSupplementalReviewPointEvent" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_supplemental_point_authority(uuid,uuid,uuid,uuid,uuid,bigint), native_supplemental_point_workpaper(uuid,uuid,uuid,uuid,uuid), native_supplemental_point_raise_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,boolean,text), native_supplemental_point_state(uuid,uuid,uuid,uuid,uuid,bigint,uuid), native_supplemental_point_disposition_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,text,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeSharedPbcEvent" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeParkedPbcNotification" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_shared_pbc_context(uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_shared_pbc_staff(uuid,uuid,uuid,uuid,uuid,bigint,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_shared_pbc_participant(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_shared_pbc_preview(uuid,uuid,uuid,uuid,uuid,bigint,text,uuid,uuid,uuid,text,jsonb) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativePbcPdfUpload", "NativePbcPdfStage", "PbcDocumentDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditSample", "AuditSampleItem", "AuditSampleResult", "AuditSampleDecision", "AuditReleaseDocument", "AuditFindingPaper" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeParkedPbcPdfTransfer" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_reviewer(uuid,uuid,uuid,uuid,uuid,bigint,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_participant(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_client_status(uuid,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_staff_read(uuid,uuid,uuid,uuid,bigint,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_issue_cap(uuid,uuid,uuid,text,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_append_chunk(uuid,uuid,uuid,text,integer,integer,text,bytea) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_staff_summary(uuid,uuid,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_pdf_transport(uuid,text,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativePbcDelegationPermit", "NativePbcTextDelegation", "NativePbcTextDelegationRevocation" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_delegate_staff(uuid,uuid,uuid,uuid,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_delegate_owner(uuid,uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_delegate_preview(uuid,uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_delegate_summary_if_current(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_delegate_permit_available(uuid,uuid,uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_pbc_delegate_owner_available(uuid,uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query("GRANT EXECUTE ON FUNCTION public.native_pbc_sim_state(uuid,uuid,uuid,uuid,bigint,uuid,text,text), public.native_pbc_sim_prepare(uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,text,jsonb), public.native_pbc_sim_lookup(uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,text), public.native_pbc_sim_run(uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,text,jsonb,boolean,text,text) TO auditsphere_api");
  // The existing task graph may validate just the original plan linkage. Never expose the policy, session or private decision evidence.
  // Prisma includes the plan row ID in a bounded findMany, even with a narrower result selection.
  await client.query('GRANT SELECT (id, "firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "templateStepId", "bindingId", "workTaskId", "itemOrdinal") ON "NativeSimulatedConditionalTaskPlan" TO auditsphere_api');
  await client.query("GRANT EXECUTE ON FUNCTION public.native_workflow_sim_compile_gate(uuid,uuid,uuid,uuid,uuid,uuid), public.native_workflow_sim_link(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,uuid,text), public.native_workflow_sim_workspace(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,uuid), public.native_workflow_sim_history(uuid,uuid,uuid,uuid,uuid,bigint,uuid,timestamptz,text,uuid), public.native_workflow_sim_receipt(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid), public.native_workflow_sim_command(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,text,text,uuid,uuid,uuid,uuid,bigint,text,text,boolean) TO auditsphere_api");
  await client.query('GRANT SELECT, INSERT ON "NativeAuditDifferenceEvent", "NativeDifferenceAggregateEvent" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_difference_authority(uuid,uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_difference_planning(uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_difference_canonical(text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_difference_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,bigint,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_difference_grade_locked(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_difference_snapshot(uuid,uuid,uuid,uuid,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_difference_aggregate_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeTbScheduleEvent", "NativeTbSampleItem" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_schedule_authority(uuid,uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_schedule_population(uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_schedule_procedure(uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_schedule_outcome(jsonb,numeric) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_schedule_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,bigint,jsonb) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeTbSelectionReview" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_selection_current(uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_selection_review_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text,text,bigint) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeTbItemLimitationEvent" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_limitation_current(uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_tb_limitation_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,bigint,jsonb) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeManagementLetterDraft", "NativeManagementLetterDisclosure", "NativeManagementLetterComment", "NativeManagementLetterResolution", "NativeManagementLetterAcknowledgement" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_staff(uuid,uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_model(uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_draft_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_audience(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_disclosure_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_visible(uuid,uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_client(uuid,uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_management_letter_resolve_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text) TO auditsphere_api');
  await client.query("GRANT EXECUTE ON FUNCTION public.native_representation_staff_read(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,text), public.native_representation_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,uuid,bytea), public.native_representation_command(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,uuid,bytea,text,text,boolean), public.native_representation_portal(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,boolean), public.native_representation_locator(uuid,text,uuid,uuid,uuid) TO auditsphere_api");
  await client.query("GRANT EXECUTE ON FUNCTION public.native_representation_scan_locator(uuid,text,uuid,uuid,uuid), public.native_representation_scan_portal(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,bytea), public.native_representation_scan_staff(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text,text,text,boolean) TO auditsphere_api");
  await client.query('GRANT SELECT, INSERT ON "NativeBankScheduleEvent", "NativeBankReconciliationEvent" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_schedule_authority(uuid,uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_statement_rows(uuid,text,date,text,bytea,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_gl_control(uuid,uuid,uuid,uuid,text,date) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_schedule_public(uuid,text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_schedule_snapshot(uuid,uuid,uuid,text,jsonb,bytea) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_schedule_current(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_schedule_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,jsonb,bytea) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_control_flags() TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_pair(uuid,uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_reconciliation_current(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_reconciliation_state(uuid,uuid,uuid,uuid,uuid,bigint,uuid,boolean,boolean) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION native_bank_reconciliation_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,bigint,text,jsonb) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_ctl_catalogue_read(uuid,uuid,uuid,bigint,text,uuid,int,text), public.native_ctl_catalogue_write(uuid,uuid,uuid,bigint,uuid,text,uuid,boolean,jsonb), public.native_ctl_catalogue_receipt(uuid,uuid,uuid,bigint,uuid) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeZeroOpeningBookedSourceApproval" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_booked_source_authority(uuid,uuid,uuid,uuid,uuid,bigint) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_booked_source_flags() TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_booked_source_current(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_booked_source_option(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_booked_source_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeGlCutOffEvent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeGlCutOffSampleItem" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_gl_cutoff_authority(uuid,uuid,uuid,uuid,uuid,bigint,text) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_gl_cutoff_flags() TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_gl_cutoff_population(uuid,uuid,uuid,uuid,text,date) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_gl_cutoff_schedule(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_gl_cutoff_selection(uuid,uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION public.native_gl_cutoff_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,jsonb) TO auditsphere_api');
  // Administrators open and end client logins (D-P70). The worker sends the sign-in links through functions alone.
  await client.query('GRANT SELECT, INSERT, UPDATE ("advanceClearedAt", "revokedAt", version) ON "PortalMembership" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE (state, "completedAt") ON "ClientLoginLink" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("confirmedAt", "lastUsedStep", "failedCodes", "lastFailedAt", "revokedAt", "revokedBy", reason) ON "PortalAuthenticator" TO auditsphere_api');
  await client.query(`GRANT EXECUTE ON FUNCTION public.client_login_link_waiting(), public.start_client_login_link(text,timestamptz,timestamptz),
    public.finish_client_login_link(uuid,text,text,text,timestamptz), public.expire_client_login_links(timestamptz) TO auditsphere_worker`);
  await client.query('GRANT SELECT, INSERT ON "NativePortalPasswordRotation", "NativePortalTermsConsent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AccessReview", "AccessReviewConfirmation", "ClientDataPlace", "FirmSettingRevision", "PortalTermsRevision" TO auditsphere_api');
  // Business settings: everybody follows them, only the API adds an approval. The limits belong to the migrations.
  await client.query('GRANT SELECT ON "FirmSettingRevision", "FirmSettingLimit" TO auditsphere_api, auditsphere_worker');
  // Automatic fee invoice drafts: a Partner orders them through the API, the worker follows the newest order.
  await client.query('GRANT SELECT, INSERT ON "FeeInvoiceStandingOrder" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FeeInvoiceStandingOrder" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "PortalFirstSignInReceipt" TO auditsphere_api');
  await client.query('GRANT INSERT (id, "firmId", "clientId", "engagementId", "portalUserId", "membershipId", "termsVersion") ON "PortalFirstSignInReceipt" TO auditsphere_api');
  await client.query('GRANT EXECUTE ON FUNCTION lock_local_portal_terms_membership(uuid,uuid,uuid,uuid,uuid,integer) TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PortalCredentialToken", "PortalSession" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "StaffSession" TO auditsphere_api');
  // R23-D06: who may sign audit reports and whose certificates count. Only the confirmation and the end are added later.
  await client.query('GRANT SELECT, INSERT ON "ReportCertificateAuthority", "ReportSigner" TO auditsphere_api');
  await client.query('GRANT UPDATE ("endedBy", "endedAt") ON "ReportCertificateAuthority" TO auditsphere_api');
  await client.query('GRANT UPDATE ("confirmedBy", "confirmedAt", "endedBy", "endedAt") ON "ReportSigner" TO auditsphere_api');
  // Every current staff session reconciles first access against its active invitation (D-P62).
  // The session callback only reads scope/order and stamps two timestamps; no invitation administration is granted here.
  await client.query('GRANT SELECT (id, "firmId", "userId", "roleGrantId", "createdAt", "firstAccessAt", "updatedAt"), UPDATE ("firstAccessAt", "updatedAt") ON "UserAccessInvitation" TO auditsphere_api');
  // Reviewed administrator access (D-P62 to D-P64): the access workspace, manual identity binding, copyable
  // invitations and oversight evidence. Bindings and oversight rows are append-only.
  await client.query('GRANT SELECT, INSERT ON "FirmIdentityBinding", "AdministratorOversightAccessEvent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "UserAccessInvitation" TO auditsphere_api');
  await client.query('GRANT UPDATE ("recipientEmail", "deliveryState", "attemptCount", "lastAttemptAt") ON "UserAccessInvitation" TO auditsphere_api');
  // The administration overview reads setup progress. Setup writes are not granted here.
  // These rows hold identifiers and credential reference names, never secret values.
  await client.query('GRANT SELECT ON "M365SetupDraft", "M365TenantConsentAttempt", "M365TenantCapabilityVerification", "M365IntegrationVerificationEvidence", "M365ConnectionRevision", "M365FirmWorkspaceConfiguration", "M365FolderTemplateVersion", "M365RepositoryBinding", "M365ArchiveLibrary" TO auditsphere_api');
  // The location is part of the Microsoft 365 setup. Its check only reads at Microsoft, so an administrator may repeat it every day.
  await client.query('GRANT SELECT, INSERT ON "M365ArchiveLibraryCheck" TO auditsphere_api');
  // Technical library (D-P52) and engagement communication register (D-P53). Database guards keep published
  // versions and recorded notes immutable; only a draft or published version may change status.
  await client.query('GRANT SELECT, INSERT ON "TechnicalLibraryDocument", "TechnicalLibraryVersion", "EngagementCommunicationNote" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status", "approvedByUserId", "publishedAt") ON "TechnicalLibraryVersion" TO auditsphere_api');
  // PostgreSQL requires an update privilege to lock the entry row. Its guard refuses every actual update.
  await client.query('GRANT UPDATE ("createdAt") ON "TechnicalLibraryDocument" TO auditsphere_api');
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
  // OPS-04 reads delivery state and aggregate uncertainty without accessing attempt rows.
  await client.query('GRANT SELECT ON public.ambiguous_commercial_mail_count TO auditsphere_worker');
  await client.query('GRANT EXECUTE ON FUNCTION public.lock_commercial_mail_review(uuid,uuid) TO auditsphere_api');
  // Archive copies recheck the activated library while its setup records are held still (migration 202612240014).
  await client.query('GRANT EXECUTE ON FUNCTION public.lock_m365_setup(uuid,uuid,uuid) TO auditsphere_api');
  await client.query('GRANT SELECT ON "CommercialMailDeliveryAttempt" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CommercialMailRearm" TO auditsphere_api');
  await client.query(`GRANT EXECUTE ON FUNCTION public.next_commercial_mail(), public.lock_commercial_mail(uuid),
    public.start_commercial_mail(uuid,uuid,timestamptz,text), public.finish_commercial_mail(uuid,text,text,text,timestamptz) TO auditsphere_worker`);
  await client.query('GRANT EXECUTE ON FUNCTION public.expire_commercial_mail(timestamptz, integer) TO auditsphere_worker');
  await client.query('GRANT SELECT ("deliveryState") ON "CommercialNotification" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "CommercialNotification", "ProposalResponseRecord" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementActivation", "AuditReportingProfile", "AuditReportingDecision" TO auditsphere_api');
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
  // Invoice accounting (migration 202612240010): a setting is confirmed once, a credit or refund is decided once.
  await client.query('GRANT SELECT, INSERT ON "FirmInvoicePolicy", "BillingAdjustment", "FeeIncomeEntry" TO auditsphere_api');
  await client.query('GRANT UPDATE ("confirmedBy", "confirmedAt") ON "FirmInvoicePolicy" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status", "reviewedBy", "reviewedAt", "reviewReason") ON "BillingAdjustment" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmInvoicePolicy", "FeeBalanceTrigger" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "SignatureSpecimen", "FirmSealSpecimen" TO auditsphere_api');
  await client.query('GRANT UPDATE ("revokedAt") ON "SignatureSpecimen" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CorrespondenceDispatchRecord", "EngagementLetterAuthorization", "EngagementLetterAcceptance", "EngagementLetterSignedPdf", "EngagementLetterSignedPdfVerification" TO auditsphere_api');
  await client.query('GRANT UPDATE ("name", "email", "contactRole", "phone", "title", "signatoryAuthority", "approvedScope", "validFrom", "validTo", "isActive") ON "ClientContact" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientMaintenanceReceipt", "ClientOffboardingRecord" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditOpinionRecord", "AuditReportSignatureApproval", "AuditDeliverableRelease", "RecordsArchive", "RecordsArchiveManifest", "RecordsArchiveManifestEntry", "RecordsArchiveManifestReview" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status") ON "RecordsArchive" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientReportingPeriodEvent", "ClientPeriodRollforwardReceipt" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status", "revision") ON "ClientReportingPeriod" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditWorkprogramSubmission", "AuditWorkprogramApproval", "SummaryReviewMemorandum", "AuditPartnerClearance", "AuditEqrDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditEqrApplicability", "ClientPublicInterestClassification", "ServiceIndependenceApproval", "OverdueFeeAssessment", "FeeBalanceTrigger" TO auditsphere_api');
  // Partner, manager and quality-review checks read the staffing record; a staffing change only ever adds its one revocation.
  await client.query('GRANT SELECT, INSERT ON "EngagementStaffAssignment", "EngagementStaffingChange" TO auditsphere_api');
  await client.query('GRANT UPDATE ("revokedAt", "revokedByUserId") ON "EngagementStaffAssignment" TO auditsphere_api');
  await client.query('GRANT UPDATE (state, version) ON "Engagement" TO auditsphere_worker');
  await client.query('GRANT INSERT ON "EngagementTransition", "AuditEvent" TO auditsphere_worker');
  // The automatic archive freeze binds its lock to the committed package release and that actor.
  // Release evidence and reason text stay unreadable to the worker.
  await client.query('GRANT SELECT (id, "actorId", "engagementId", command, "fromState", "toState", "createdAt") ON "EngagementTransition" TO auditsphere_worker');
  await client.query('GRANT SELECT ("firmId", "clientId", "engagementId", status), UPDATE (status) ON "RecordsArchive" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE (version, "workPerformed", "referenceText", conclusion, notes) ON "AuditProcedureDraft" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditWorkprogramAdoption", "AuditWorkprogramProcedure", "AuditWorkprogramProcedureEvent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditArchiveAmendment", "AuditArchiveAmendmentEvent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditHoldingLetter", "AuditReleaseCheckpoint", "PortalBundleAcknowledgment" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditReleaseCandidate" TO auditsphere_api');
  await client.query('GRANT UPDATE ("revision", "status", "preflightReady", "issuedKeyDigest", "releaseId", "issuedAt") ON "AuditReleaseCandidate" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AuditProcedureTailoring", "AuditProcedureEvidence", "AuditSelectionSubsequentMatch", "FieldworkScheduleSourceReceipt", "FieldworkScheduleIntake", "FieldworkScheduleIntakeRow", "FieldworkScheduleIntakeReview" TO auditsphere_api');
  await client.query('GRANT SELECT ON "AuditProcedureTailoring", "AuditProcedureEvidence", "AuditSelectionSubsequentMatch", "FieldworkScheduleSourceReceipt", "FieldworkScheduleIntake", "FieldworkScheduleIntakeRow", "FieldworkScheduleIntakeReview" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT ON "ClientOpeningBridgeReview", "ClientPeriodRestatement", "ClientPeriodRestatementApproval", "PeriodMaintenanceCommandReceipt", "OperationalOpeningSuccessor", "OperationalOpeningSuccessorApproval" TO auditsphere_api');
  await client.query('GRANT SELECT ON "ClientOpeningBridgeReview", "ClientPeriodRestatement", "ClientPeriodRestatementApproval", "PeriodMaintenanceCommandReceipt", "OperationalOpeningSuccessor", "OperationalOpeningSuccessorApproval" TO auditsphere_report');
  await client.query('GRANT SELECT ON "ClientPeriodRestatement", "ClientPeriodRestatementApproval", "ClientPeriodRollforwardReceipt" TO auditsphere_worker');
  // Records the API writes that had no rights at all, so each flow failed under this login. Decisions stay append-only.
  await client.query('GRANT SELECT, INSERT ON "AdjustmentJournalDisposition", "ClientDuplicateMerge", "BillingInvoicePaymentTermsRevision", "EngagementBudget", "BudgetLine", "BudgetPreparation", "BudgetApproval" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "reviewedByUserId", "reviewedAt", "reviewReason") ON "BillingInvoicePaymentTermsRevision" TO auditsphere_api');
  await client.query('GRANT UPDATE (status, "approvedByUserId", "approvedAt") ON "EngagementBudget" TO auditsphere_api');
  await client.query('GRANT INSERT ON "EngagementMilestonePlan" TO auditsphere_api');
  await client.query('GRANT UPDATE (status) ON "EngagementInvoice" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "firmId", "milestoneId", status) ON "FeeInvoiceDraftOperation" TO auditsphere_api');
  // PostgreSQL requires an update privilege on one column to lock a row. The guard on each table refuses every actual update.
  await client.query('GRANT UPDATE ("createdAt") ON "BillingAccount", "BillingReceiptAllocation", "NativeManualConfirmationCase", "PracticeExpense" TO auditsphere_api');
  await client.query('GRANT UPDATE ("receivedAt") ON "BillingReceipt" TO auditsphere_api');
  await client.query('GRANT UPDATE ("recordedAt") ON "InvoicePayment", "StaffCertification" TO auditsphere_api');
  await client.query('GRANT UPDATE ("createdAt") ON "FirmApprovedAsset" TO auditsphere_worker');
  // Completion and release check that the signed representation is current, and the archive retains the signed scan.
  // The letter content and the signing sessions stay behind the native representation functions. The text of a letter, its signatory
  // and its recipient are written in the application and never changed (D-P89).
  await client.query('GRANT SELECT (id, "firmId", "clientId", "engagementId", "policyId", version, "artifactDate", "artifactSha256", "sourceModel", "createdAt") ON "NativeRepresentationDraft" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "firmId", "clientId", "engagementId", "draftId", "membershipId") ON "NativeRepresentationDisclosure" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "firmId", "clientId", "engagementId", "reviewId", "createdAt") ON "NativeRepresentationAcknowledgement" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "firmId", "clientId", "engagementId", "policyId", "deliverableId", "acknowledgementId", "letterSha256", "scanSha256", signatory, content, "uploadedAt") ON "NativeRepresentationScan" TO auditsphere_api');
  await client.query('GRANT SELECT (id, "firmId", "clientId", "engagementId", "scanId", "letterSha256", "scanSha256", reviewed, "verifiedAt") ON "NativeRepresentationScanVerification" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "NativeRepresentationPolicy", "NativeRepresentationMandate", "NativeRepresentationScanPolicy" TO auditsphere_api');
  await client.query('GRANT SELECT ON "NativeRepresentationScanReturn" TO auditsphere_api');
  // The outcome of one delivery attempt: the worker records it, and a person reconciles an unknown one.
  await client.query('GRANT UPDATE (state, "providerStatus", "providerReceipt", "failureCode", "completedAt") ON "DeliveryAttempt" TO auditsphere_api, auditsphere_worker');
  // The worker asks only whether a queued message's recipients are still current. It may not read contacts or their routing.
  await client.query('GRANT EXECUTE ON FUNCTION public.outbound_recipients_current(uuid, timestamptz) TO auditsphere_worker');
  // Selected-site provisioning reads approved inputs. It cannot activate a
  // connection, change a template, retarget a binding or rewrite an event.
  await client.query('GRANT SELECT (id, "firmId", revision, "tenantId", "runtimeCredentialReference", state, "consentState") ON "M365ConnectionRevision" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT SELECT (id, "firmId", "connectionRevisionId", "tenantId", "siteId", "driveId", "rootFolderId", "accessProfile", "folderTemplateVersionId", "createdAt") ON "M365FirmWorkspaceConfiguration" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT SELECT (id, "firmId", purpose, version, "approvedAt", "manifestJson", "manifestDigest") ON "M365FolderTemplateVersion" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT SELECT (id, "firmId", "clientId", "engagementId", "actorId", "activatedAt") ON "EngagementActivation" TO auditsphere_worker');
  await client.query('GRANT SELECT (id, "firmId", "clientId", decision) ON "ClientAcceptanceDecision" TO auditsphere_worker');
  await client.query('GRANT SELECT (id, "firmId", "clientId", purpose, state, revision, "acceptanceDecisionId", "manualRetryAt", "tenantId", "driveId", "remoteItemId") ON "ClientWorkspace" TO auditsphere_worker');
  await client.query('GRANT UPDATE (state, revision, "lastErrorCode", "lastVerifiedAt", "connectionRevisionId", "folderTemplateVersionId", "tenantId", "siteId", "driveId", "rootFolderId", "remoteItemId") ON "ClientWorkspace" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT UPDATE ("manualRetryAt") ON "ClientWorkspace" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("observedAccess", "healthStatus", "testedAt", "testedPermissions") ON "M365RepositoryBinding" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT INSERT (id, "firmId", "actorUserId", operation, "targetTenantId", "targetObjectId", "roleScopeChange", "providerCorrelationId", "oldState", "newState", reason, result, "createdAt"), SELECT (id) ON "M365AdministrationEvent" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "M365ManagedGroup", "M365ManagedGroupRetirement", "M365ExternalOperation", "M365MailAuthorizationEvidence", "M365SecondaryArchiveResource", "PbcStorageCommandReceipt", "RecordsArchiveCopyTarget", "RecordsArchiveCopyOperation" TO auditsphere_api');
  await client.query('GRANT SELECT ON "M365ManagedGroup", "M365ManagedGroupRetirement", "M365ExternalOperation", "M365MailAuthorizationEvidence", "M365SecondaryArchiveResource", "PbcStorageCommandReceipt", "RecordsArchiveCopyTarget", "RecordsArchiveCopyOperation" TO auditsphere_report');
}

export const setupRole = 'auditsphere_setup';

/**
 * The login for the first installation and later Microsoft 365 setup changes (docs/decisions/D33). It has the API's
 * rights and may also write the setup records. An operator starts the API with it for the setup only; the everyday
 * API login keeps reading them. The role must exist.
 */
export async function grantSetupRights(client: Pick<Client, 'query'>) {
  await client.query(`GRANT auditsphere_api TO ${setupRole} WITH INHERIT TRUE, SET FALSE`);
  await client.query(`GRANT SELECT, INSERT ON "M365AdministratorBootstrap", "M365SetupSession" TO ${setupRole}`);
  await client.query(`GRANT UPDATE ON "M365SetupSession" TO ${setupRole}`);
  await client.query(`GRANT INSERT, UPDATE ON "M365SetupDraft", "M365TenantConsentAttempt", "M365ConnectionRevision", "M365FirmWorkspaceConfiguration", "M365FolderTemplateVersion" TO ${setupRole}`);
  await client.query(`GRANT INSERT ON "M365TenantCapabilityVerification", "M365IntegrationVerificationEvidence", "M365ArchiveLibrary" TO ${setupRole}`);
  await client.query(`GRANT SELECT ON "M365AdministrationEvent" TO ${setupRole}`);
  await client.query(`GRANT INSERT ("setupDraftId", "setupRequestHash", "setupRequestId", "setupRevisionAfter") ON "M365AdministrationEvent" TO ${setupRole}`);
}
