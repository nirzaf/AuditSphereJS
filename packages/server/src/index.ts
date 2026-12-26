export { db, databasePool } from './platform/db.js';
export { AccessReviewController } from './modules/microsoft365/access-review-controller.js';
export { BalanceTriggerController } from './modules/commercial/balance-trigger-controller.js';
export { ClientDataPlaceController } from './modules/commercial/client-data-place-controller.js';
export { PortalTermsController } from './modules/commercial/portal-terms-controller.js';
export { FeeInvoiceOrderController } from './modules/commercial/fee-invoice-order-controller.js';
export { standingPolicies, standingPolicyOf } from './modules/commercial/fee-invoice-order.js';
export { FirmSetupController } from './modules/commercial/firm-setup-controller.js';
export { StaffGradesUiController } from './modules/practice/staff-grades-ui-controller.js';
export { FirmSettingsController } from './modules/governance/firm-settings-controller.js';
export { SETTING_SERVICES } from './modules/governance/firm-settings-service.js';
export { SETTINGS } from './platform/settings-catalogue.js';
export { ClientLoginMailService } from './modules/commercial/client-login-mail.js';
export { ClientLoginsController } from './modules/commercial/client-logins-controller.js';
export { CommercialMailDeliveryService, commercialMailAuthority, COMMERCIAL_MAIL_LEASE_MS } from './modules/commercial/commercial-mail-delivery.js';
export type { CommercialMailProvider, CommercialMailPass } from './modules/commercial/commercial-mail-delivery.js';
export { CommercialController } from './modules/commercial/commercial-controller.js';
export { PortalProposalController } from './modules/commercial/portal-proposal-controller.js';
export { issueProposalAcceptance, readPortalProposal, acceptPortalProposal } from './modules/commercial/proposal-acceptance.js';
export { createProposal, presentProposal, acceptProposal, recordRiskClearance, dualKeyStatus, listProposals } from './modules/commercial/proposals.js';
export { createClient, updateClientProfile, setClientParent, listClientDirectory } from './modules/commercial/directory.js';
export { addContact, listContacts, resolveRecipient } from './modules/commercial/contacts.js';
export { createEngagement, engagementIdentity } from './modules/commercial/engagements.js';
export { createLead, listLeads, profileLead, advanceLeadToProposal } from './modules/commercial/leads.js';
export { createAcceptanceCase, recordAcceptanceAnswer, completeAcceptanceReview, clearAcceptanceCase } from './modules/commercial/acceptance.js';
export { issueInvoice, recordInvoicePayment, issueInvoiceReceipt, voidInvoice, listInvoices } from './modules/practice/invoices.js';
export { PracticeLedgerController } from './modules/practice/ledger-controller.js';
export { PracticeFirmController } from './modules/practice/firm-controller.js';
export { NativeTimeUiController } from './modules/practice/native-time-ui-controller.js';
export { NativePbcDraftUiController } from './modules/practice/native-pbc-draft-ui-controller.js';
export { PracticeTimeEntryController } from './modules/practice/time-entry-controller.js';
export { recordPracticeTimeEntry, correctPracticeTimeEntry, listPracticeTimeEntries, minutesFrom } from './modules/practice/time-entries.js';
export { approveFirmPostingPolicy, createPracticeAccount, createPracticePeriod, createPracticeJournal, createPracticeExpenseDraft, settlePracticeExpense, postPracticeJournal, reversePracticeJournal, closePracticePeriod, reopenPracticePeriod, practiceLedger } from './modules/practice/ledger.js';
export { firmTrialBalance, firmTrialBalanceAccount, firmTrialBalanceForActor, firmTrialBalanceAccountForActor } from './modules/practice/trial-balance.js';
export { firmProfitLoss, firmProfitLossAccount, firmProfitLossForActor, firmProfitLossAccountForActor } from './modules/practice/profit-loss.js';
export { PracticeRatesController } from './modules/practice/rates-controller.js';
export { ensurePracticeRateDefaultsForFirm, listPracticeRateAdministration, listPracticeRateAdministrationForActor, schedulePracticeRateCard, assignPracticeStaffGrade, recordAuthorizedPracticeTimeEntrySnapshot, calculatePracticeChargeOutValue } from './modules/practice/rates.js';
export type { PracticeTimeSnapshotInput } from './modules/practice/rates.js';
export { calculateContractContribution, contractContributionLabel, validateContractContribution } from './modules/practice/analytics.js';
export type { ContractContribution, ContractTimeValue } from './modules/practice/analytics.js';
export { AuditController } from './platform/audit-controller.js';
export { captureAuditCheckpoint, verifyAuditChain, verifyAuditRecords, signAuditCheckpoint, verifySignedAuditCheckpoint } from './platform/audit-chain.js';
export type { AuditCheckpoint, AuditChainRow, SignedAuditCheckpoint } from './platform/audit-chain.js';
export { InternalGuard, InternalIdentityGuard, currentInternalIdentity, readableInternalEngagements, revokeCurrentUserSessions, authenticateEntraActor, authenticateRealtimeInternalActor, fixtureUser } from './platform/auth.js';
export { EntraIdentity } from './platform/entra.js';
export { InternalIdentityController } from './platform/identity-controller.js';
export { assignEngagementStaff, revokeEngagementStaff } from './platform/staff-access.js';
export { PortalAuthController } from './platform/portal-auth-controller.js';
export { DocumentUploadsController } from './platform/document-uploads-controller.js';
export { DocumentDownloadsController } from './platform/document-downloads-controller.js';
export { DocumentTemplatesController } from './platform/document-templates-controller.js';
export { listDocumentTemplateCatalog, createDocumentTemplate, appendDocumentTemplateVersion, decideDocumentTemplateVersion, changeDocumentTemplateActivation, previewDocumentTemplate, initiateApprovedAsset, initiateApprovedAssetVersion, receiveApprovedAsset, decideApprovedAsset, prepareApprovedAssetDownload, sweepUnfinishedDocumentTemplateAssetUploads } from './platform/document-templates.js';
export { compileDocumentTemplatePreview, documentTemplateDigest, templatePreviewHtml } from './platform/document-template-compiler.js';
export { prepareDocumentVersionDownload } from './platform/document-downloads.js';
export { PdfRenderError, renderAndPublishPdf, renderTrustedPdf } from './platform/pdf-renderer.js';
export * from './platform/report-signing.js';
export * from './platform/pdf-signature-field.js';
export { persistRenderedPdfVersion } from './platform/rendered-documents.js';
export type { PersistedRenderedPdfVersion, RenderedPdfAuthorizer } from './platform/rendered-documents.js';
export { matchesFieldworkReceipt } from './platform/fieldwork-receipt.js';
export { initiateDocumentUpload, receiveDocumentUpload, finalizeDocumentUpload, getDocumentUploadSession } from './platform/document-uploads.js';
export { issuePortalInvitation, issuePortalPasswordReset, redeemPortalInvitation, loginPortalUser, completePortalPasswordReset, startPortalSecondStep, completePortalFirstLogin, resolvePortalSession, logoutPortalSession, assertPortalUploadAllowed, PORTAL_SESSION_COOKIE, PORTAL_SOCKET_SESSION_COOKIE, portalSessionTokenFromCookieHeader, portalSocketSessionTokenFromCookieHeader } from './platform/portal-auth.js';
export { requireCapability, hasCapability, anyCapability, grantCoversScope, revokeGrant } from './platform/authorization.js';
export { recordAuditEvent, recordSecurityEvent, redactValue, redactedMarker } from './platform/audit.js';
export type { AuditEventInput, SecurityEventInput } from './platform/audit.js';
export { FieldworkController } from './modules/fieldwork/controller.js';
export { GovernanceController } from './modules/governance/controller.js';
export { applyLifecycleCommand, lifecycleHistory, lifecycleGates, transitions, permittedCommands, canApply, COMPLIANCE_ARCHIVE_LOCK_EVENT, COMPLIANCE_ARCHIVE_LOCK_DAYS, enforceComplianceArchiveDeadline } from './modules/governance/lifecycle.js';
export { CANONICAL_AUDIT_STATES, canonicalStateDerivation, evaluateCanonicalStateDerivation } from './modules/governance/state-derivation.js';
export type { CanonicalAuditState, CanonicalStateDerivationResult, CanonicalStateEvaluation } from './modules/governance/state-derivation.js';
export { deriveBenchmark, validateMateriality, evaluatePracticalRounding, calculateMateriality, materialityInputHash, riskBand, minimumRiskOwnerRank, riskRoute, materialityBenchmarks, materialityPolicyVersion, riskBandRuleVersion, roundingPolicyMessage, practicalRoundingLimitPercent } from './modules/governance/materiality.js';
export { AnalyticalPreparationUiController } from './modules/fieldwork/analytical-preparation-ui-controller.js';
export { OpeningBalancesUiController } from './modules/fieldwork/opening-balances-ui-controller.js';
export { SubsequentEventsUiController } from './modules/fieldwork/subsequent-events-ui-controller.js';
export { PlanningUiController } from './modules/governance/planning-ui-controller.js';
export { MaterialityController } from './modules/governance/materiality-controller.js';
export { roundMaterialityAssessment, calculateMaterialityAssessment, approveMaterialityAssessment, latestMaterialityAssessment, listMaterialityAssessments } from './modules/governance/materiality-service.js';
export { RiskController } from './modules/governance/risk-controller.js';
export { createRisk, assessRiskBand, clearRiskBand, assignRiskOwner, currentRisks, riskStaffingRanks } from './modules/governance/risk-service.js';
export { ReviewNoteController } from './modules/fieldwork/review-notes-controller.js';
export { raiseReviewNote, resolveReviewNote, listReviewNotes, reviewSummary } from './modules/fieldwork/review-notes.js';
export { Decimal6, roundHalfEvenDiv, MONEY_SCALE, MAX_INTEGER_DIGITS } from './platform/decimal6.js';
export type { BalanceVariance, VarianceDirection } from './platform/decimal6.js';
export { SystemClock, FixedClock, AccountingDate, ClockModule, CLOCK, deadlineAfterCalendarDays } from './platform/clock.js';
export type { Clock } from './platform/clock.js';
export { UnitOfWork, runUnitOfWork, withUnitOfWork, lockForUpdate, isRetryableConflict, backoffDelay } from './platform/unit-of-work.js';
export type { TransactionClient, DatabaseClient, UnitOfWorkOptions, LockableTable } from './platform/unit-of-work.js';
export { normalizedRequestHash, startOperation, completeOperation, recordUnknownOperation } from './platform/idempotency.js';
export type { OperationScope, OperationKey, OperationStart } from './platform/idempotency.js';
export { reconcileUnknownCommandOperation, reconcileUnknownBackgroundOperation } from './platform/operation-reconciliation.js';
export type { ReconciledOperationOutcome, OperationReconciliationReceipt, ReconcileCommandOperationInput, ReconcileBackgroundOperationInput } from './platform/operation-reconciliation.js';
export { calculateQuotation, validateQuotation, quotationInputHash, requiredApprovals, commercialRuleKinds, defaultDiscountThresholdPercent, defaultApprovalRole, quotationCurrencyScale, minimumComplexity, maximumComplexity, maximumPercent, maximumQuotationLines, maximumHoursPerLine } from './modules/commercial/quotation.js';
export type { QuotationInexactInput, QuotationPricingInput, QuotationPricingResult, QuotationLineInput, QuotationLineResult, CommercialApprovalRule, RequiredApproval } from './modules/commercial/quotation.js';
export type { MappedBenchmarkLine, MaterialityFigures, NormalizationAdjustment, RiskBand, MaterialityBenchmark } from './modules/governance/materiality.js';
export type { Capability, Scope } from './platform/authorization.js';
export { parseTrialBalance, parseTrialBalanceStream, TrialBalanceValidationError, writeTrialBalanceChunks } from './modules/fieldwork/parser.js';
export { upload, importFromDocument, mapBatch, finalize, supersede, statementSummary } from './modules/fieldwork/service.js';
export { AdjustmentController } from './modules/fieldwork/adjustments-controller.js';
export { createAdjustmentJournal, postAdjustmentJournal, reverseAdjustmentJournal, listAdjustmentJournals, adjustmentJournalDetail, adjustedBalances, markAdjustmentIncorporated, recordManagementRefusal, unadjustedDifferencesSchedule } from './modules/fieldwork/adjustments.js';
export { UploadSweepService } from './modules/fieldwork/uploads.js';
export { PublicationController } from './modules/fieldwork/publication-controller.js';
export { DocumentLinksController } from './modules/fieldwork/document-links-controller.js';
export { listDocumentLinks, linkDocument, revokeDocumentLink } from './modules/fieldwork/document-links.js';
export { selectSample, drawIndexesFrom, samplingMethods } from './modules/fieldwork/sampling.js';
export { TaxonomyController } from './modules/fieldwork/taxonomy-controller.js';
export { AuditSamplesUiController } from './modules/fieldwork/audit-samples-ui-controller.js';
export { StatementLinesUiController } from './modules/fieldwork/statement-lines-ui-controller.js';
export { createTaxonomyVersion, approveTaxonomyVersion, listTaxonomies, approveImportMapping, currentMappingApproval, suggestMappings, mappingDigest, taxonomySections } from './modules/fieldwork/taxonomy.js';
export type { SamplingPlan, SamplingOutcome, SampledItem, SamplingPopulationItem } from './modules/fieldwork/sampling.js';
export { publishBalances, latestPublication, publicationDetail, rowDigest } from './modules/fieldwork/publication.js';
export { runWorker } from './worker.js';
export { ensureBucket, store, storeBytes, retrieve, retrieveBytes, retrieveToFile, removeObject, storageProvider } from './platform/storage.js';
export { resolveClientRepository } from './platform/repository.js';
export { resolveFirmPracticeRepository } from './platform/repository.js';
export { ExpenseReceiptService } from './modules/practice/expense-receipts.js';
export { GraphStorage, configuredGraphStorage, decodeGraphReference } from './platform/graph-storage.js';
export { RuntimeModule, Readiness, OPERATIONAL_METRICS, REDIS_HEALTH_PROBE, createRedisHealthProbe } from './platform/runtime.js';
export type { ReadinessResult, RedisHealthProbe } from './platform/runtime.js';
export { CorrelationContextInterceptor, currentCorrelationId, createCorrelationId, runWithCorrelationId, validCorrelationId } from './platform/observability/correlation.js';
export { OperationalMetrics, operationalMetrics } from './platform/observability/metrics.js';
export type { QueueName, ProviderName, DependencyState, QueueSnapshot, PoolSnapshot } from './platform/observability/metrics.js';
export { metricsAuthorized, createMetricsServer, listenMetricsServer } from './platform/observability/metrics-http.js';
export { safeLogFields, safeOperationalCode } from './platform/observability/logging.js';
export { NotificationController } from './platform/notifications-controller.js';
export { createRoutedNotification, snapshotAuthorizedRecipients, snapshotRecipients, recipientSnapshotsCurrent, GraphMailProvider, configuredGraphMailProvider, dispatchPendingNotifications, listNotificationInbox, listOutboundMessages, markNotificationRead, retryFailedOutbound, reconcileUnknownOutbound } from './platform/notifications.js';
export type { AuthorizedContact, ContactRole, NotificationEvent, RecipientSnapshot } from './platform/notifications.js';
export { readConfiguration } from './platform/config.js';
export { RealtimeModule } from './platform/realtime/module.js';
export { EditLeaseConnection } from './platform/leases.js';
export { scheduleDeadline, cancelScheduledDeadline, enqueueDueDeadlines, createScheduledDeadlineProcessor } from './platform/scheduler.js';
export type { DeadlineClassification, ScheduleDeadlineInput, ScheduledDeadlineContext, ScheduledDeadlineHandler, ScheduledDeadlineHandlers } from './platform/scheduler.js';
export { RealtimeGateway } from './platform/realtime/gateway.js';
export { authorizeRealtimeJoin, resolveRealtimePrincipal } from './platform/realtime/authorization.js';
export type { RealtimePrincipal, AuthorizedRealtimeJoin } from './platform/realtime/authorization.js';
export { publishRealtimeInvalidation, subscribeRealtimeInvalidations } from './platform/realtime/invalidation.js';
export { internalEngagementRoom, internalImportRoom, portalEngagementRoom } from './platform/realtime/rooms.js';
export { installRealtimeRedisAdapter } from './platform/realtime/redis-transport.js';
export { StaffRootController, StaffSessionController, StaffSignInController, StaffSessionGuard, staffStillSignedIn } from './platform/staff-session-controller.js';
export { Public, SelfChecked, type AccessClass, type AccessPolicy } from './platform/access-policy.js';
export { AccessPolicyGuard, accessPolicyOf, guardAccessOf } from './platform/access-policy-guard.js';
export { PortalSession, PortalSessionGuard, livePortalSession } from './platform/portal-session-guard.js';
export { createStaffSession, resolveStaffSession, revokeStaffSession, staffXsrfToken, localReturnUrl, STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE } from './platform/staff-session.js';
export type { StaffSessionActor } from './platform/staff-session.js';
export { UiError, UiErrorFilter } from './platform/ui-errors.js';
export { CLOSED_FILE_MESSAGE, isClosedFileRefusal } from './platform/closed-file.js';
export { PortfolioUiController } from './modules/practice/portfolio-ui-controller.js';
export { FinanceUiController } from './modules/practice/finance-ui-controller.js';
export { InvoiceIncomeUiController } from './modules/practice/invoice-income-ui-controller.js';
export { allocateReceipt, billingCommandReceipt, issueCreditNote, recordReceipt } from './modules/practice/billing-commands.js';
export { requestAllocationReversal, reviewAllocationReversal } from './modules/practice/allocation-reversals.js';
export { reviewInvoicePaymentTerms, submitInvoicePaymentTerms } from './modules/practice/invoice-payment-terms.js';
export { invoiceWorkbench, invoiceWorkspace } from './modules/practice/invoice-workspace.js';
export { agingBucket, daysOverdue, parseAsOfDate, receivablesAging, receivablesAgingExport, receivablesAgingView } from './modules/practice/receivables-aging.js';
export { unbilledTime, unbilledTimeRequest } from './modules/practice/unbilled-time.js';
export { approveFirmJournal, closeFirmPeriod, createFirmAccount, createFirmJournalDraft, createFirmPeriod, firmFinanceWorkspace, firmJournalEvidence, postFirmJournal, reopenFirmPeriod, reverseFirmPosting, submitFirmJournal, safeEvidenceFileName, validPeriodCode } from './modules/practice/firm-ledger.js';
export { uuidv7 } from './platform/uuid.js';
export type { FirmAccountRequest, JournalDraftRequest, JournalEvidence, JournalLineRequest } from './modules/practice/firm-ledger.js';
export { readJournalForm } from './modules/practice/firm-ledger-input.js';
export { confirmationInput, readAccrualForm, treatmentInput } from './modules/practice/firm-end-of-service-input.js';
export {
  FIRM_EXPENSE_CATEGORIES, MAX_EXPENSE_EVIDENCE_BYTES, MAX_EXPENSE_REVIEW_COMMENT_LENGTH, firmBooksWorkspace, firmExpenseCreationHash,
  lookupFirmExpenseCreation, postFirmExpense, recordFirmExpense, reviewFirmExpense, submitFirmExpense,
} from './modules/practice/firm-books.js';
export type { FirmExpenseRequest } from './modules/practice/firm-books.js';
export { exportFirmBooksTrialBalance, firmBooksTrialBalance, isTrialBalancePeriod, MAX_MONTHLY_PROFIT_LOSS_MONTHS, MAX_TRIAL_BALANCE_EXPORT_ACTIVITY_ROWS, TRIAL_BALANCE_ACTIVITY_PAGE_SIZE } from './modules/practice/firm-trial-balance.js';
export type { FirmTrialBalanceCsvExport, FirmTrialBalanceView } from './modules/practice/firm-trial-balance.js';
export { confirmEndOfServiceTreatment, createEndOfServiceAccrualDraft, endOfServiceWorkspace, recordEndOfServiceTreatment } from './modules/practice/firm-end-of-service.js';
export type { EndOfServiceAccrualRequest, EndOfServiceTreatmentRequest } from './modules/practice/firm-end-of-service.js';
export { previewEngagementWorkflowPlan } from './modules/practice/workflow-plan-preview.js';
export { EngagementWorkflowPlanUiController, WorkflowTemplatesUiController } from './modules/practice/workflow-templates-ui-controller.js';
export {
  archiveWorkflowTemplate, createWorkflowTemplateDraft, engagementWorkflowTemplates, listWorkflowTemplates, normalizeWorkflowTemplate, publishWorkflowTemplate,
  reviewWorkflowTemplate, updateWorkflowTemplateDraft, workflowTemplateDigest, workflowTemplateRevision,
} from './modules/practice/workflow-templates.js';
export type { WorkflowTemplateDraftRequest, WorkflowTemplateStepRequest } from './modules/practice/workflow-templates.js';
export { workflowTemplateArchiveInput, workflowTemplateDecisionInput, workflowTemplateDraftInput } from './modules/practice/workflow-templates-input.js';
export { WorkflowReminderRulesUiController } from './modules/practice/workflow-reminder-rules-ui-controller.js';
export { NativeLocalTaskRemindersUiController } from './modules/practice/native-local-task-reminders-ui-controller.js';
export { processNativeTaskReminderPass } from './modules/practice/native-local-task-reminder-worker.js';
export { ResourcePlanningUiController } from './modules/practice/resource-planning-ui-controller.js';
export { WorkflowTasksUiController, WorkflowTaskQueueUiController } from './modules/practice/workflow-tasks-ui-controller.js';
export { WorkflowEvidenceSourcesController } from './modules/practice/workflow-evidence-sources-controller.js';
export { StatutoryMilestonesUiController } from './modules/practice/statutory-milestones-ui-controller.js';
export { BudgetUiController } from './modules/practice/budget-ui-controller.js';
export { approveEngagementBudget, saveEngagementBudget } from './modules/practice/engagement-budgets.js';
export { budgetActuals, engagementPlanning } from './modules/practice/engagement-planning.js';
export { assignStaffing, engagementPartnerChoice, executeStaffingChange, lookupStaffingChange, previewStaffingChange, revokeStaffing, STAFFING_LEVELS, staffingCapabilities } from './modules/practice/engagement-staffing.js';
export { canManageEngagement, canReadEngagement, canWorkOnEngagement } from './modules/practice/engagement-authority.js';
export { TechnicalLibraryUiController } from './modules/practice/technical-library-ui-controller.js';
export { CommunicationRegisterUiController } from './modules/practice/communication-register-ui-controller.js';
export { InstallationSetupController } from './modules/microsoft365/installation-controller.js';
export { TenantAdministrationUiController } from './modules/microsoft365/tenant-ui-controller.js';
export { SelectedResourcesUiController } from './modules/microsoft365/selected-resources-controller.js';
export { ArchiveLibraryUiController } from './modules/microsoft365/archive-library-ui-controller.js';
export { provisionWorkspaceTarget, reviewWorkspaceTarget, workspaceAdministration } from './modules/microsoft365/workspace-administration.js';
export { TenantConsentCallbackController } from './modules/microsoft365/tenant-consent-controller.js';
export { WorkspaceProvisioningService, folderName, steClientName, steEngagementName, PROVISION_WORKSPACE } from './modules/microsoft365/workspace-provisioning.js';
export { installationOptions, readSetupTicket, issueSetupTicket, setupXsrfToken, SETUP_COOKIE } from './platform/setup-identity.js';
export { canonicalCommunication, communicationInput, communicationReceipt, communicationRegister, recordCommunication } from './modules/practice/communication-register.js';
export { createLibraryEntry, draftLibraryVersion, indexOfIgnoreCase, libraryCatalogue, librarySnippet, openLibraryEntry, publishLibraryVersion, searchLibrary, upperInvariant } from './modules/practice/technical-library.js';
export { canPrepareBudget, executeBudgetApproval, executeBudgetPreparation, previewBudgetApproval, previewBudgetPreparation } from './modules/practice/budget-workspaces.js';
export {
  calendarNotes, deadlineCalendar, defaultMilestones, engagementDeadlineReminders, engagementMilestones, milestoneChronologyError,
  milestoneWarnings, previewMilestones, saveMilestones,
} from './modules/practice/statutory-milestones.js';
export {
  WORKFLOW_TASK_PHASES, cancelWorkflowTask, changeWorkflowTaskDueDate, completeWorkflowTask, confirmWorkflowTaskNotApplicable, createWorkflowTask, holdWorkflowTask,
  reopenWorkflowTask, setWorkflowTaskAssignee, workflowTaskActivity, workflowTaskWorkspace,
} from './modules/practice/workflow-tasks.js';
export { changeWorkflowDependency, currentCompletedBindings, hasCycle, workflowDependencyReceipt, workflowDependencyWorkspace } from './modules/practice/workflow-dependencies.js';
export {
  addStaffAvailability, addStaffCertification, buildWeekCells, normalizeSkills, resourceGrid, resourcePlanningWorkspace, saveStaffProfile,
  setStaffAllocation, utilizationPercent,
} from './modules/practice/resource-planning.js';
export {
  canonicalPlanningFields, emptyFields, executePlanningCommand, lookupPlanningReceipt, planningRequestHash, previewPlanningCommand,
} from './modules/practice/resource-planning-commands.js';
export {
  certificationRequestDigest, certificationReview, certificationSourceDigest, reviewCertification, roundTripUtc,
} from './modules/practice/resource-certification-reviews.js';
export {
  dotnetUtcInstant, listWorkflowReminderRules, normalizeReminderRule, publishWorkflowReminderRule, resumeWorkflowReminderRule,
  reviewWorkflowReminderRule, saveWorkflowReminderRuleDraft, suspendWorkflowReminderRule, workflowReminderRuleDigest,
  workflowReminderRuleHistory, workflowReminderRuleReceipt, workflowReminderRuleRevision,
} from './modules/practice/workflow-reminder-rules.js';
export type {
  WorkflowReminderRuleDecisionRequest, WorkflowReminderRuleDefinitionRequest, WorkflowReminderRuleDraftRequest,
  WorkflowReminderRuleStateRequest,
} from './modules/practice/workflow-reminder-rules.js';
export {
  parseReminderInstant, workflowReminderRuleDecisionInput, workflowReminderRuleDraftInput, workflowReminderRuleStateInput,
} from './modules/practice/workflow-reminder-rules-input.js';
export { expenseReviewInput, readExpenseForm } from './modules/practice/firm-books-input.js';
export { approveFinanceProfile, approveInvoice, createFinanceProfileDraft, postInvoice, profileDraftBasis, readFinanceProfile, sendInvoice, submitInvoice } from './modules/practice/billing.js';
export { WorkspaceUiController } from './modules/commercial/workspace-ui-controller.js';
export { UiAccountController } from './platform/ui-profile-controller.js';
export { annualRenewals, RENEWAL_PAGE_SIZE, RENEWAL_STATUSES } from './modules/commercial/renewals-ui.js';
export { engagementCreationState, previewEngagementCreation, executeEngagementCreation, lookupEngagementCreation, canonicalFields as canonicalEngagementCreationFields, PERIOD_OVERLAP_MESSAGE } from './modules/commercial/engagement-creation-ui.js';
export { annualPreparationState, projectAnnualMilestones, suggestAnnualFields } from './modules/commercial/annual-engagement-preparation.js';
export { contactCreationState, previewContactCreation, executeContactCreation, lookupContactCreation, contactCreationFields } from './modules/commercial/client-contact-creation-ui.js';
export {
  profileMaintenanceState, previewProfileMaintenance, executeProfileMaintenance, lookupProfileMaintenance, profileMaintenanceFields,
  contactMaintenanceState, previewContactMaintenance, executeContactMaintenance, lookupContactMaintenance, contactMaintenanceFields,
} from './modules/commercial/client-maintenance-ui.js';
export { detectDuplicateClients, proposeClientMerge, decideClientMerge, getClientMergeLineage } from './modules/commercial/client-merge.js';
export { clientRoutings, assignClientRouting, revokeClientRouting, resolveClientRouting, correspondencePurposes } from './modules/commercial/client-routing-ui.js';
export { clientHierarchy, clientHierarchyPages, relationshipCandidates, createClientRelationship, revokeClientRelationship, relationshipKinds } from './modules/commercial/client-relationships-ui.js';
export { practiceLeads, createPracticeLead, qualifyPracticeLead, leadStatuses, leadChannels } from './modules/commercial/leads-ui.js';
export { submitUnlistedServiceRequest, decideUnlistedServiceRequest } from './modules/commercial/unlisted-service-requests-ui.js';
export { createOpportunity, leadWorkspace } from './modules/commercial/opportunities-ui.js';
export { canonicalFields as canonicalAssessmentFields, clientAssessmentWorkspace, executeAssessmentCommand, lookupAssessmentReceipt, previewAssessmentCommand, resolveAssessmentRoute } from './modules/commercial/client-assessment-ui.js';
export { acceptanceQuestionBanks } from './modules/commercial/acceptance-questions.js';
export { clientAcceptanceWorkspace, recordClientAcceptanceDecision, isCurrentUnconditionalAcceptance, opportunityBasisSha256, recordClientAcceptanceAnswer, requestClientAcceptanceReview, recordClientAcceptanceReview, startClientAcceptanceContinuance } from './modules/commercial/client-acceptance-ui.js';
export { engagementLetterTemplates, resolveEngagementLetterTemplate, defaultEntityScope, isSupportedServiceName } from './modules/commercial/service-routes.js';
export { setClientArchiveState, clientArchiveHistory } from './modules/commercial/client-archive-ui.js';
export { userProfile, updateUserProfile, normalizeProfile, PROFILE_GENDERS } from './platform/ui-profile.js';
export { globalSearch, searchTrim, SEARCH_MINIMUM_TERM_LENGTH, SEARCH_MAXIMUM_TERM_LENGTH } from './platform/ui-search.js';
export { clientWorkspace, engagementWorkspace } from './modules/commercial/workspace-ui.js';
export { readableUiScope, clientPreparationScope, uiEngagementStatus, uiProfessionalWorkBlocked } from './platform/ui-scope.js';
export { portfolioWorkspace, portfolioExport, portfolioContextChoices, workspaceAvailability, csvCell, PORTFOLIO_RECENT_LIMIT, PORTFOLIO_EXPORT_CLIENT_LIMIT } from './modules/practice/portfolio-ui.js';
export { staffOidcConfig, beginStaffOidcSignIn, completeStaffOidcSignIn, signInDisplayName, STAFF_OIDC_STATE_COOKIE, STAFF_OIDC_CALLBACK_PATH } from './platform/staff-oidc.js';
export type { StaffOidcConfig, StaffOidcOutcome } from './platform/staff-oidc.js';
export { acceptanceScoringWorkspace, createScoringRevision, decideScoringRevision } from './modules/commercial/acceptance-scoring-ui.js';
export { activeApprovalRules, approvalRulesRevision, commercialSettingsWorkspace, deactivateApprovalRule, latestCommercialProfile, saveApprovalRule, saveCommercialProfile } from './modules/commercial/commercial-settings-ui.js';
export { isRenderablePng, readPngSize } from './platform/png.js';
export { activePricingPolicy, approvePricingPolicy, normalizePolicyCurrency, pricingPolicyWorkspace, savePricingPolicy, submitPricingPolicy } from './modules/commercial/pricing-policy-ui.js';
export { proposalRequestHash, proposalWorkspace, recordProposalResponse, reviewProposal, reviseProposal, sendProposal } from './modules/commercial/proposals-ui.js';
export { commercialPipeline, PIPELINE_PAGE_SIZE, PIPELINE_STAGES } from './modules/commercial/pipeline-ui.js';
export { clientConversionState, executeClientConversion, lookupClientConversion, previewClientConversion } from './modules/commercial/client-conversion-ui.js';
export { advanceAmount, createFeeAgreement, feeAgreementWorkspace, linkFeeAgreementEngagement } from './modules/commercial/fee-agreements-ui.js';
export { feeSettlementPage, feeSettlementWorkspace } from './modules/commercial/fee-settlements-ui.js';
export { feeInvoiceDiscovery, runFeeInvoiceDrafts } from './modules/commercial/fee-invoice-drafting.js';
export { feeInvoiceAutomationPolicy } from './platform/fee-invoice-automation-config.js';
export { recordFeePayment } from './modules/commercial/fee-payments-ui.js';
export { MAX_SIGNATURE_BYTES, currentSignatureSpecimen, latestFirmSeal, registerFirmSeal, registerSignature } from './modules/commercial/signature-specimens-ui.js';
export { isCurrentAcceptedResponse, matchesAcceptedResponse } from './modules/commercial/proposal-response-evidence.js';
export { approveQuotation, previewQuotation, quotationWorkspace, revokeQuotationApproval, saveQuotation, submitQuotation } from './modules/commercial/quotations-ui.js';
export { mailAddress } from './platform/mail-address.js';
export { commercialDocumentDownload, documentsWorkspace, generateBriefQuotation, generateEngagementLetter, generateTender, jsonString } from './modules/commercial/commercial-documents-ui.js';
export {
  hasAcceptedTermsForFeeAgreement, letterTermsWorkspace, MAX_SIGNED_LETTER_PDF_BYTES, recordLetterAcceptance, recordLetterAuthorization, recordLetterDispatch,
  signedLetterPdf, uploadSignedLetterPdf, verifySignedLetterPdf,
} from './modules/commercial/engagement-letter-terms-ui.js';
export { isReadablePdf, isReadableStoredPdf } from './platform/pdf-readability.js';
export { CommercialDocumentDownloadController } from './modules/commercial/commercial-document-download-controller.js';
export { renderDocx, readDocxCustomProperties, unzip, DOCX_CONTENT_TYPE } from './platform/docx.js';
export { approveRateCard, initializeSteRateBaseline, rateCardWorkspace, saveRateCard, steCanonicalRole, STE_RATES, STE_RATE_ACTIVITY, STE_RATE_CURRENCY, STE_RATE_POLICY_VERSION } from './modules/practice/rate-cards-ui.js';
export { createTrialBalanceImportProcessor } from './modules/fieldwork/import-worker.js';
export { createTrialBalanceImportOutbox } from './platform/outbox.js';
export { PERIOD_UI_CONTROLLERS } from './modules/fieldwork/period-ui-controllers.js';
export { ConsolidationUiController } from './modules/fieldwork/consolidation-ui-controller.js';
export { NativeInvoiceUiController } from './modules/fieldwork/native-invoice-ui-controller.js';
export { NativeLedgerUiController } from './modules/fieldwork/native-ledger-ui-controller.js';
export { AccountingPeriodUiController } from './modules/fieldwork/accounting-period-ui-controller.js';
export { AccountingSetupUiController } from './modules/fieldwork/accounting-setup-ui-controller.js';
export { LedgerIntakeUiController } from './modules/fieldwork/ledger-intake-ui-controller.js';
export { PreparationUiController } from './modules/fieldwork/preparation-ui-controller.js';
export { AdjustmentJournalUiController } from './modules/fieldwork/adjustment-journal-ui-controller.js';
export { MappingStatementUiController } from './modules/fieldwork/mapping-statement-ui-controller.js';
export { WorkpaperUiController } from './modules/fieldwork/workpaper-ui-controller.js';
export { calculatePendingProofs } from './modules/fieldwork/ledger-proof-worker.js';
export { validatePendingPeriods } from './modules/fieldwork/period-validation.js';
export { PortalFinanceController } from './modules/commercial/portal-finance-controller.js';
export { PortalBrandingController } from './modules/commercial/portal-branding-controller.js';
export { StatementLayoutController } from './modules/reporting/layout-controller.js';
export { FinancialPackageController } from './modules/reporting/package-controller.js';
export { StatementRenderService, STATEMENT_PDF_RENDERER } from './modules/reporting/statement-render-worker.js';
export { calculatePendingPackages } from './modules/reporting/package-worker.js';
export { createGroupProfile, acceptGroupProfile } from './modules/fieldwork/group-capability.js';
export { PortalPackageController } from './modules/reporting/portal-package-controller.js';

export { AdministrationController } from './modules/microsoft365/administration-controller.js';
export { recordOversightAccess, OVERSIGHT_RESOURCE_KINDS, type OversightTarget } from './modules/microsoft365/oversight-access.js';
export { beginRecoverySession, canonicalInput, COMMERCIAL_MAIL_DELIVERY, eligibility, operationStatus, RETRYABLE_STATES, commandPreview as operatorCommandPreview, commandExecute as operatorCommandExecute } from './modules/microsoft365/operation-commands.js';

export { FindingsUiController } from './modules/fieldwork/findings-ui-controller.js';

export { ManualConfirmationsUiController } from './modules/fieldwork/manual-confirmations-ui-controller.js';

export { PhysicalCustodyUiController } from './modules/fieldwork/physical-custody-ui-controller.js';

export { NativePracticeForecastUiController } from './modules/practice/native-practice-forecast-ui-controller.js';
export { PracticeAnalyticsUiController } from './modules/practice/practice-analytics-ui-controller.js';
export { PracticePreviewPolicyUiController } from './modules/practice/practice-preview-policy-ui-controller.js';
export { practiceAnalytics, practiceAnalyticsRequest, PRACTICE_ANALYTICS_DEFINITIONS } from './modules/practice/practice-analytics.js';
export { NativeManualProcedureUiController } from './modules/fieldwork/native-manual-procedure-ui-controller.js';
export { NativeManualResultUiController } from './modules/fieldwork/native-manual-result-ui-controller.js';
export { NativeGoingConcernUiController } from './modules/fieldwork/native-going-concern-ui-controller.js';
export { NativeVarianceUiController } from './modules/fieldwork/native-variance-ui-controller.js';
export { NativeManualNoteUiController } from './modules/fieldwork/native-manual-note-ui-controller.js';
export { NativeSupplementalCommandUiController } from './modules/fieldwork/native-supplemental-command-ui-controller.js';
export { NativeSupplementalReviewUiController } from './modules/fieldwork/native-supplemental-review-ui-controller.js';
export { NativeInvestigationUiController } from './modules/fieldwork/native-investigation-ui-controller.js';
export { NativeQualitativeRiskUiController } from './modules/fieldwork/native-qualitative-risk-ui-controller.js';
export { NativePortalJournalPublicationController, NativePortalJournalController } from './modules/fieldwork/native-portal-journal-controller.js';
export { NativeSupplementalReviewPointOriginController, NativeSupplementalReviewPointController } from './modules/fieldwork/native-supplemental-review-point-controller.js';
export { NativeSharedPbcStaffController, NativeSharedPbcPortalController } from './modules/practice/native-shared-pbc-controller.js';
export { NativePbcPdfPortalController, NativePbcPdfTransferController, NativePbcPdfStaffController } from './modules/practice/native-pbc-pdf-controller.js';
export { NativePbcDelegationPermitController, NativePbcTextDelegationController } from './modules/practice/native-pbc-text-delegation-controller.js';
export { NativeVerifiedPbcTransferUiController } from './modules/practice/native-verified-pbc-transfer-ui-controller.js';
export { NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY } from './modules/practice/native-verified-pbc-transfer.js';
export { NativeSimulatedTaskApplicabilityUiController } from './modules/practice/native-simulated-task-applicability-ui-controller.js';
export { NativeAuditDifferencesUiController } from './modules/fieldwork/native-audit-differences-ui-controller.js';
export { NativeDifferenceAggregateUiController } from './modules/fieldwork/native-difference-aggregate-ui-controller.js';
export { NativeDifferencesAreaUiController } from './modules/fieldwork/native-differences-area-ui-controller.js';
export { NativeTbAccountSchedulesUiController } from './modules/fieldwork/native-tb-account-schedules-ui-controller.js';
export { NativeTbSelectionReviewUiController } from './modules/fieldwork/native-tb-selection-review-ui-controller.js';
export { NativeTbItemLimitationUiController } from './modules/fieldwork/native-tb-item-limitation-ui-controller.js';
export { NativeManagementLetterStaffUiController, NativeManagementLetterArtifactController, NativeManagementLetterPortalController } from './modules/fieldwork/native-management-letter-ui-controller.js';
export { NativeRepresentationStaffUiController, NativeRepresentationPortalUiController } from './modules/fieldwork/native-representation-ui-controller.js';
export { NativeRepresentationScanStaffUiController, NativeRepresentationScanPortalUiController, NativeRepresentationScanDownloadController } from './modules/fieldwork/native-representation-scan-ui-controller.js';
export { NativeControlledCatalogueUiController } from './modules/fieldwork/native-controlled-catalogue-ui-controller.js';
export { NativeBankScheduleUiController, NativeBankReconciliationUiController } from './modules/fieldwork/native-bank-controls-ui-controller.js';
export { NativeBookedBankSourceUiController } from './modules/fieldwork/native-booked-bank-source-ui-controller.js';
export { NativeGlCutOffUiController } from './modules/fieldwork/native-gl-cutoff-ui-controller.js';
export { RecordsArchiveUiController } from './modules/reporting/records-archive-ui-controller.js';
export { approveReportSignature, auditFinalReleaseEvidence, issueAuditRelease, recordAuditOpinion } from './modules/reporting/audit-release.js';
export { AuditCompletionUiController } from './modules/reporting/audit-completion-ui-controller.js';
export {
  approveAuditWorkprogram,
  compileSummaryReviewMemorandum,
  getEqrReviewBasis,
  recordEqrApplicabilityDecision,
  recordEqrDecision,
  recordPartnerClearance,
  submitAuditWorkprogram,
} from './modules/reporting/audit-completion.js';
export { getEqrApplicability, qualityReviewList } from './modules/reporting/eqr-applicability.js';
export { QualityReviewsUiController } from './modules/reporting/quality-reviews-ui-controller.js';
export { PublicInterestService } from './modules/governance/public-interest.js';
export { PublicInterestUiController } from './modules/governance/public-interest-ui-controller.js';
export { OverdueFeesUiController } from './modules/governance/overdue-fees-ui-controller.js';
export { ServiceIndependenceUiController } from './modules/governance/service-independence-ui-controller.js';
export { verifyAndRestoreArchiveExport } from './modules/reporting/records-archive.js';
export { verifyAndRestoreGroupDeliverable, verifyAndRestoreGroupHistory } from './modules/fieldwork/group-deliverables.js';
export { exportClientArchiveSnapshot, verifyAndRestoreClientArchiveSnapshot } from './modules/commercial/client-archive-ui.js';
export {
  activateReportingPeriod,
  closeReportingPeriod,
  reopenReportingPeriod,
  rollforwardReportingPeriod,
} from './modules/fieldwork/client-period-lifecycle.js';
export { WorkprogramUiController, FieldworkProgramUiController } from './modules/fieldwork/workprogram-ui-controller.js';
export {
  addAdHocProcedure,
  adoptAuditWorkprogram,
  getEngagementWorkprogram,
  listWorkprogramOptions,
  reviewProcedureWork,
  setProcedureApplicability,
  submitProcedureWork,
} from './modules/fieldwork/workprogram-service.js';
export { EarlyLockUiController } from './modules/governance/early-lock-ui-controller.js';
export { EarlyLockService } from './modules/governance/early-lock.js';
export {
  AuditDeliverablesAndAmendmentsUiController,
  DeliverableBundlesDownloadController,
} from './modules/reporting/audit-deliverables-amendments-ui-controller.js';
export {
  acknowledgePortalBundle,
  approveArchiveAmendment,
  assembleAuditBundle,
  closeArchiveAmendment,
  dispatchHoldingLetter,
  downloadDeliverableBundleForPortal,
  downloadDeliverableBundleForStaff,
  requestArchiveAmendment,
  signAuditDeliverable,
  verifyAuditDeliverableSignature,
} from './modules/reporting/audit-deliverables-amendments.js';
export { getAuditCompletionWorkspace, getManagerReviewSummary } from './modules/reporting/audit-completion.js';
export {
  createReleaseCandidate,
  getReleaseCandidate,
  issueReleaseCandidate,
  verifyReleaseCheckpoint,
} from './modules/reporting/audit-release-candidates.js';
export { FieldworkProceduresAndIntakeUiController } from './modules/fieldwork/fieldwork-procedures-intake-ui-controller.js';
export {
  linkProcedureEvidence,
  recordSelectionItemSubsequentMatch,
  tailorAuditProcedure,
  updateAdHocProcedureWording,
} from './modules/fieldwork/fieldwork-procedure-actions.js';
export {
  executeScheduleIntakeCapture,
  executeScheduleIntakeReview,
  getScheduleIntakePbcHeaders,
  listScheduleIntakeControlAccounts,
  listScheduleIntakeOptions,
  listScheduleIntakeReviewCandidates,
  listScheduleIntakeReviewSourceRows,
  lookupScheduleIntakeCaptureReceipt,
  lookupScheduleIntakeReviewReceipt,
  previewScheduleIntakeCapture,
  previewScheduleIntakeReview,
} from './modules/fieldwork/fieldwork-schedule-intake.js';
export { AccountingMaintenanceAndSuccessorsUiController } from './modules/fieldwork/accounting-maintenance-successors-ui-controller.js';
export {
  approveClientRestatement,
  approveOpeningBridge,
  createClientRestatement,
  executePeriodMaintenanceAction,
  getPeriodMaintenanceClientContext,
  getPeriodMaintenanceOverview,
  listClientPeriodSources,
  lookupPeriodMaintenanceReceipt,
  previewPeriodMaintenanceAction,
} from './modules/fieldwork/accounting-period-maintenance.js';
export {
  approveOperationalOpeningSuccessor,
  createOperationalOpeningSuccessor,
  getOperationalOpeningSuccessorCatalog,
  getOperationalOpeningSuccessorView,
  previewOperationalOpeningSuccessor,
} from './modules/fieldwork/operational-opening-successors.js';
export { AdminDirectoryGroupsM365UiController } from './modules/microsoft365/admin-directory-groups-m365-ui-controller.js';
export {
  approveManagedGroup,
  bindDirectoryIdentity,
  changeManagedGroupMembership,
  createDirectoryUser,
  getDirectoryBinding,
  inviteDirectoryGuest,
  listManagedGroupMembers,
  previewManagedGroupChange,
  retireManagedGroup,
  searchDirectory,
} from './modules/microsoft365/directory-groups-admin.js';
export {
  activateSecondaryArchiveResource,
  computeMailAttestationDigest,
  enrollMailAuthorizationEvidence,
  getExternalOperation,
  requestClientSiteIntent,
  resumeExternalOperation,
  reviewClientSiteIntent,
} from './modules/microsoft365/m365-operations-admin.js';
export {
  executePbcStorageCommand,
  getPbcStorageBackfillPlan,
  getPbcStorageCleanupPlan,
  getPbcStorageCommandReceipt,
  getPbcStorageCommandState,
  previewPbcStorageCommand,
} from './modules/microsoft365/pbc-storage-admin.js';
export { RecordsArchiveCopiesUiController } from './modules/reporting/records-archive-copies-ui-controller.js';
export {
  createArchiveCopyOperation,
  createArchiveCopyTarget,
  getArchiveCopyEvidence,
  getArchiveCopyVerificationPlan,
} from './modules/reporting/records-archive-copies.js';
export { closeNativePeriod } from './modules/fieldwork/native-operational-period-close.js';
export { recordConfirmationResponseReview } from './modules/fieldwork/confirmation-response-review.js';
export { validateRepresentationAlignment } from './modules/reporting/representation-alignment.js';
export { recordSupplementaryArchiveDocument } from './modules/reporting/audit-deliverables-amendments.js';
export { retrieveVerifiedBytes } from './platform/storage.js';
export { recordAuditReportingProfile } from './modules/governance/audit-reporting-profile.js';
export { Microsoft365Module } from './modules/microsoft365/microsoft365.module.js';
export { GovernanceModule } from './modules/governance/governance.module.js';
export { CommercialModule } from './modules/commercial/commercial.module.js';
export { ReportSignersController } from './modules/reporting/report-signers-controller.js';
export { ReportingModule } from './modules/reporting/reporting.module.js';
export { PracticeModule } from './modules/practice/practice.module.js';
export { FieldworkModule } from './modules/fieldwork/fieldwork.module.js';
export { IdentityModule } from './platform/identity.module.js';
export { DocumentsModule } from './platform/documents.module.js';
export { PlatformHttpModule } from './platform/platform-http.module.js';
export { AccessModule } from './platform/access.module.js';
export { CommercialServicesModule } from './modules/commercial/commercial-services.module.js';
export { GovernanceServicesModule } from './modules/governance/governance-services.module.js';
export { FieldworkServicesModule } from './modules/fieldwork/fieldwork-services.module.js';
export { ReportingServicesModule } from './modules/reporting/reporting-services.module.js';
export { PracticeServicesModule } from './modules/practice/practice-services.module.js';
export { Microsoft365ServicesModule } from './modules/microsoft365/microsoft365-services.module.js';
export { DataModule } from './platform/data.module.js';
export type { Database } from './platform/data.module.js';
export { ExternalSystemsModule } from './platform/external-systems.module.js';
export { DOCUMENT_STORAGE, documentStorage } from './platform/document-storage.js';
export type { DocumentStorage } from './platform/document-storage.js';
export { MICROSOFT_GRAPH, microsoftGraph } from './platform/microsoft-graph.js';
export type { MicrosoftGraph } from './platform/microsoft-graph.js';
export { renderStatementDraftPdf } from './modules/reporting/statement-pdf.js';
