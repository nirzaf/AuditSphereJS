-- R23-D08 and CURRENT section 5.1, state 11: a closed engagement file is read-only. The services refuse such work first and
-- explain it better; these triggers make the rule hold for every writer. A correction is a linked addendum. Tables left
-- out on purpose are listed with their reason in apps/api/tests/closed-file-read-only.integration.ts.
CREATE FUNCTION refuse_closed_file_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  files uuid[];
  parent uuid;
BEGIN
  IF TG_NARGS = 0 THEN
    files := ARRAY[OLD."engagementId", NEW."engagementId"];
  ELSE
    -- A record without the engagement's id names its own column, then for each parent: table, key and the column to follow.
    EXECUTE format('SELECT ($1).%I', TG_ARGV[0]) INTO parent USING COALESCE(NEW, OLD);
    FOR i IN 1 .. TG_NARGS - 1 BY 3 LOOP
      EXECUTE format('SELECT %I FROM public.%I WHERE %I = $1', TG_ARGV[i + 2], TG_ARGV[i], TG_ARGV[i + 1]) INTO parent USING parent;
    END LOOP;
    files := ARRAY[parent];
  END IF;
  -- Only a file in its final assembly can be closed: there, wait for a closure that is under way and then read its result.
  IF EXISTS (SELECT FROM public."Engagement" WHERE id = ANY(files) AND state = 'COMPLIANCE_COUNTDOWN') THEN
    PERFORM FROM public."Engagement" WHERE id = ANY(files) FOR KEY SHARE;
  END IF;
  IF EXISTS (SELECT FROM public."Engagement" WHERE id = ANY(files) AND state = 'ARCHIVED_READ_ONLY') THEN
    RAISE EXCEPTION 'the engagement file is closed and read-only' USING ERRCODE = 'CF001', TABLE = TG_TABLE_NAME;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION refuse_closed_file_change() FROM PUBLIC;

-- The engagement's own record is final too. Only its version still counts, for changes to who may read the file.
CREATE FUNCTION refuse_closed_engagement_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF to_jsonb(NEW) - 'version' IS DISTINCT FROM to_jsonb(OLD) - 'version' THEN
    RAISE EXCEPTION 'the engagement file is closed and read-only' USING ERRCODE = 'CF001', TABLE = TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION refuse_closed_engagement_change() FROM PUBLIC;
CREATE TRIGGER closed_file_read_only BEFORE UPDATE ON "Engagement"
  FOR EACH ROW WHEN (OLD.state = 'ARCHIVED_READ_ONLY') EXECUTE FUNCTION refuse_closed_engagement_change();

DO $$
DECLARE
  target text;
  path text[];
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'AcceptanceCase', 'AccountingEvidenceAction', 'AdjustedSnapshot', 'AdjustmentJournal',
    'AdjustmentJournalDisposition', 'AdjustmentPlan', 'AuditDeliverableRelease', 'AuditEqrApplicability',
    'AuditEqrDecision', 'AuditHoldingLetter', 'AuditOpinionRecord', 'AuditPartnerClearance', 'AuditProcedureDraft',
    'AuditProcedureEvidence', 'AuditProcedureTailoring', 'AuditReleaseCandidate', 'AuditReleaseCheckpoint',
    'AuditReportSignatureApproval', 'AuditReportingProfile', 'AuditSelectionSubsequentMatch',
    'AuditWorkprogramAdoption', 'AuditWorkprogramApproval', 'AuditWorkprogramProcedure',
    'AuditWorkprogramProcedureEvent', 'AuditWorkprogramSubmission', 'BalancePublication', 'ClientLedgerBatch',
    'ClientLedgerDecision', 'ClientLedgerPart', 'ClientLedgerProof', 'ClientLedgerRiskProvenance',
    'ClientPeriodRestatement', 'CommercialProposal', 'Document', 'DocumentLink', 'DocumentVersion',
    'EngagementActivation', 'EngagementCommunicationNote', 'EngagementCreation', 'EngagementDirectory',
    'EngagementDirectoryCategory', 'EngagementLetterRecord', 'EngagementMilestonePlan', 'ExternalPack',
    'FieldworkScheduleIntake', 'FieldworkScheduleIntakeReview', 'FieldworkScheduleIntakeRow',
    'FieldworkScheduleSourceReceipt', 'FinancialPackageBuild', 'FxSchedule', 'JournalReflection', 'MappingApproval',
    'MaterialityAssessment', 'MaterialityInvalidation', 'NativeAnalyticalPreparation', 'NativeAuditDifferenceEvent',
    'NativeAuditFinding', 'NativeAuditFindingAmendment', 'NativeAuditPopulation', 'NativeBankReconciliationEvent',
    'NativeBankScheduleEvent', 'NativeConfirmationResponseReview', 'NativeDifferenceAggregateEvent',
    'NativeGlCutOffEvent', 'NativeGlCutOffSampleItem', 'NativeGoingConcernRevision',
    'NativeJournalManagementDecision', 'NativeJournalRiskFlagPreparation', 'NativeLedgerSourceCapture',
    'NativeManagementLetterAcknowledgement', 'NativeManagementLetterComment', 'NativeManagementLetterDisclosure',
    'NativeManagementLetterDraft', 'NativeManagementLetterResolution', 'NativeManualConfirmationAction',
    'NativeManualConfirmationCase', 'NativeManualConfirmationRegistration', 'NativeManualProcedureDecision',
    'NativeManualProcedureDefinition', 'NativeManualProcedureResult', 'NativeManualProcedureResultReview',
    'NativeManualResultNote', 'NativeManualResultNoteEvent', 'NativeOpeningBalanceReceipt',
    'NativeOpeningBalanceRevision', 'NativeOpeningBalanceVerification', 'NativeParkedPbcNotification',
    'NativeParkedPbcPdfTransfer', 'NativePbcDelegationPermit', 'NativePbcDraft', 'NativePbcDraftCommunication',
    'NativePbcPdfUpload', 'NativePbcSimulationPolicy', 'NativePbcTextDelegation', 'NativePbcTextDelegationRevocation',
    'NativePbcVerifiedTransferEvent', 'NativePhysicalItem', 'NativePhysicalMovement', 'NativePhysicalProcedureLink',
    'NativePortalJournalDecision', 'NativePortalJournalPublication', 'NativePortalJournalRevisionAdmission',
    'NativePortalJournalRevocation', 'NativeQualitativeRiskEvent', 'NativeRepresentationAcknowledgement',
    'NativeRepresentationDisclosure', 'NativeRepresentationDraft', 'NativeRepresentationMandate',
    'NativeRepresentationPolicy', 'NativeRepresentationScan', 'NativeRepresentationScanPolicy',
    'NativeRepresentationScanVerification', 'NativeSharedPbcEvent', 'NativeSimulatedConditionalTaskPlan',
    'NativeSimulatedConditionalTemplatePolicy', 'NativeSimulatedPbcObject', 'NativeSimulatedTaskApplicabilityEvent',
    'NativeSubsequentEvent', 'NativeSubsequentEventReceipt', 'NativeSubsequentEventRevision',
    'NativeSupplementalProcedureCommand', 'NativeSupplementalReviewPoint', 'NativeSupplementalReviewPointEvent',
    'NativeSupplementalWorkpaper', 'NativeTbItemLimitationEvent', 'NativeTbSampleItem', 'NativeTbScheduleEvent', 'NativeTbSelectionReview',
    'NativeVarianceRevision', 'NativeZeroOpeningBookedSourceApproval', 'OperationalOpeningSuccessor',
    'OperationalOpeningSuccessorApproval', 'PeriodDataset', 'PeriodJournalAction', 'PeriodJournalCreation',
    'PeriodMapping', 'PeriodSourceDecision', 'PlanningReceipt', 'PortalBundleAcknowledgment',
    'RetainedAnalyticalReview', 'RetainedAuditProcedure', 'RetainedPbcRequest', 'RetainedPeriodTask',
    'RetainedReconciliation', 'ReviewNote', 'RiskClearance', 'RiskItem', 'SpecialistSchedule',
    'SummaryReviewMemorandum', 'TbImport', 'TbImportRowError', 'WorkTask', 'WorkflowTaskActivity',
    'WorkflowTaskBinding', 'WorkflowTaskDependencyRevision', 'WorkflowTaskEvidenceAmendment',
    'WorkflowTaskPlanDependencyPin', 'WorkflowTaskPlanEvidenceRule', 'WorkflowTaskPlanPbcDraftLink',
    'WorkflowTaskPlanReceipt', 'WorkflowTaskPlanReceiptItem', 'WorkpaperReservation', 'WorkpaperReservationRelease'
  ] LOOP
    EXECUTE format('CREATE TRIGGER closed_file_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change()', target);
  END LOOP;

  FOR target, path IN SELECT * FROM (VALUES
    ('AdjustmentJournalLine', ARRAY['journalId', 'AdjustmentJournal', 'id', 'engagementId']),
    ('AuditReportingDecision', ARRAY['profileId', 'AuditReportingProfile', 'id', 'engagementId']),
    ('ClientLedgerProofReview', ARRAY['proofId', 'ClientLedgerProof', 'id', 'engagementId']),
    ('ClientPeriodRestatementApproval', ARRAY['restatementId', 'ClientPeriodRestatement', 'id', 'engagementId']),
    ('ExternalPackDecision', ARRAY['packId', 'ExternalPack', 'id', 'engagementId']),
    ('FinancialPackage', ARRAY['operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('FxDecision', ARRAY['scheduleId', 'FxSchedule', 'id', 'engagementId']),
    ('NativePbcPdfCapability', ARRAY['uploadId', 'NativePbcPdfUpload', 'id', 'engagementId']),
    ('NativePbcPdfChunk', ARRAY['uploadId', 'NativePbcPdfUpload', 'id', 'engagementId']),
    ('NativePbcPdfStage', ARRAY['uploadId', 'NativePbcPdfUpload', 'id', 'engagementId']),
    ('PeriodMappingAllocation', ARRAY['mappingId', 'PeriodMapping', 'id', 'engagementId']),
    ('PeriodMappingReview', ARRAY['mappingId', 'PeriodMapping', 'id', 'engagementId']),
    ('ProcedureRiskLink', ARRAY['procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('RetainedJournalRisk', ARRAY['batchId', 'ClientLedgerBatch', 'id', 'engagementId']),
    ('RetainedProcedureDefinition', ARRAY['procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('RetainedReconciliationItem', ARRAY['reconciliationId', 'RetainedReconciliation', 'id', 'engagementId']),
    ('RetainedReconciliationPreparation', ARRAY['reconciliationId', 'RetainedReconciliation', 'id', 'engagementId']),
    ('RetainedReconciliationProof', ARRAY['reconciliationId', 'RetainedReconciliation', 'id', 'engagementId']),
    ('RetainedValuation', ARRAY['reconciliationId', 'RetainedReconciliation', 'id', 'engagementId']),
    ('RetainedValuationPreparation', ARRAY['reconciliationId', 'RetainedReconciliation', 'id', 'engagementId']),
    ('RetainedWorkpaper', ARRAY['procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('RetainedProcedureResult', ARRAY['procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('RetainedWorkpaperContent', ARRAY['workpaperId', 'RetainedWorkpaper', 'id', 'procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('RetainedWorkpaperDraft', ARRAY['workpaperId', 'RetainedWorkpaper', 'id', 'procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('WorkpaperCommand', ARRAY['workpaperId', 'RetainedWorkpaper', 'id', 'procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('RetainedAccountingLink', ARRAY['resultId', 'RetainedProcedureResult', 'id', 'procedureId', 'RetainedAuditProcedure', 'id', 'engagementId']),
    ('RiskBandAssessment', ARRAY['riskId', 'RiskItem', 'id', 'engagementId']),
    ('RiskOwnerAssignment', ARRAY['riskId', 'RiskItem', 'id', 'engagementId']),
    ('RiskPartnerClearance', ARRAY['assessmentId', 'RiskBandAssessment', 'id', 'riskId', 'RiskItem', 'id', 'engagementId']),
    ('WorkprogramRiskLink', ARRAY['procedureId', 'AuditWorkprogramProcedure', 'id', 'engagementId']),
    ('PackageCashLineage', ARRAY['packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('PackageCashReview', ARRAY['packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('PackageDecision', ARRAY['packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('PackageTextRender', ARRAY['packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('StatementPin', ARRAY['packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('StatementContentReview', ARRAY['pinId', 'StatementPin', 'id', 'packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('StatementRender', ARRAY['pinId', 'StatementPin', 'id', 'packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('StatementArtifact', ARRAY['pinId', 'StatementPin', 'id', 'packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId']),
    ('StatementComposition', ARRAY['pinId', 'StatementPin', 'id', 'packageId', 'FinancialPackage', 'id', 'operationId', 'FinancialPackageBuild', 'operationId', 'engagementId'])
  ) AS child(name, steps) LOOP
    -- A copy that was requested before the closure may still be finished; it is made from sealed content.
    EXECUTE format('CREATE TRIGGER closed_file_read_only BEFORE INSERT%s ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change(%s)',
      CASE WHEN target NOT IN ('StatementRender', 'PackageTextRender') THEN ' OR UPDATE OR DELETE' END, target,
      (SELECT string_agg(quote_literal(step), ', ' ORDER BY position) FROM unnest(path) WITH ORDINALITY AS s(step, position)));
  END LOOP;
END;
$$;
