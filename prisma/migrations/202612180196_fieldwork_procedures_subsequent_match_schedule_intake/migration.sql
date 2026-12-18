-- Slice 7: Fieldwork procedure tailoring, procedure evidence, selection subsequent-match,
-- and verified PBC listing schedule-intake capture & independent review.

CREATE TABLE "AuditProcedureTailoring" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "procedureId" UUID NOT NULL,
  "sourceType" VARCHAR(24) NOT NULL,
  "commandId" UUID NOT NULL,
  "definitionRevision" INTEGER NOT NULL,
  "title" VARCHAR(500) NOT NULL,
  "previousWording" TEXT NOT NULL,
  "customWording" TEXT NOT NULL,
  "rationale" VARCHAR(1000) NOT NULL,
  "actorUserId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AuditProcedureTailoring_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_proc_tailoring_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "audit_proc_tailoring_cmd_key" UNIQUE ("firmId", "actorUserId", "commandId"),
  CONSTRAINT "audit_proc_tailoring_rev_key" UNIQUE ("engagementId", "procedureId", "definitionRevision"),
  CONSTRAINT "audit_proc_tailoring_src_chk" CHECK ("sourceType" IN ('WORKPROGRAM', 'RETAINED', 'AD_HOC')),
  CONSTRAINT "audit_proc_tailoring_rev_chk" CHECK ("definitionRevision" >= 2)
);

CREATE INDEX "audit_proc_tailoring_eng_idx"
  ON "AuditProcedureTailoring"("firmId", "clientId", "engagementId", "procedureId", "definitionRevision");

CREATE TRIGGER "audit_proc_tailoring_immutable"
  BEFORE UPDATE OR DELETE ON "AuditProcedureTailoring"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "AuditProcedureEvidence" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "procedureId" UUID NOT NULL,
  "uploadSessionId" UUID NOT NULL,
  "documentId" UUID,
  "documentVersionId" UUID,
  "fileName" VARCHAR(255) NOT NULL,
  "contentSha256" CHAR(64) NOT NULL,
  "note" VARCHAR(2000),
  "linkedByUserId" UUID NOT NULL,
  "linkedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AuditProcedureEvidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_proc_evidence_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "audit_proc_evidence_upload_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "uploadSessionId")
    REFERENCES "DocumentUploadSession"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "audit_proc_evidence_pair_key" UNIQUE ("engagementId", "procedureId", "uploadSessionId")
);

CREATE INDEX "audit_proc_evidence_proc_idx"
  ON "AuditProcedureEvidence"("firmId", "clientId", "engagementId", "procedureId", "linkedAt");

CREATE TRIGGER "audit_proc_evidence_immutable"
  BEFORE UPDATE OR DELETE ON "AuditProcedureEvidence"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "AuditSelectionSubsequentMatch" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "selectionId" UUID NOT NULL,
  "selectionItemId" UUID NOT NULL,
  "revision" INTEGER NOT NULL,
  "matchedAmount" DECIMAL(19,6) NOT NULL,
  "subsequentState" VARCHAR(24) NOT NULL,
  "subsequentSourceReference" VARCHAR(500) NOT NULL,
  "subsequentDate" DATE,
  "evidenceReference" VARCHAR(500) NOT NULL,
  "unmatchedReason" VARCHAR(2000),
  "recordedByUserId" UUID NOT NULL,
  "recordedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AuditSelectionSubsequentMatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_sel_sub_match_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "audit_sel_sub_match_item_fk" FOREIGN KEY ("selectionItemId")
    REFERENCES "NativeTbSampleItem"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "audit_sel_sub_match_rev_key" UNIQUE ("engagementId", "selectionItemId", "revision"),
  CONSTRAINT "audit_sel_sub_match_state_chk" CHECK ("subsequentState" IN ('UNMATCHED', 'PARTIALLY_MATCHED', 'MATCHED')),
  CONSTRAINT "audit_sel_sub_match_amt_chk" CHECK ("matchedAmount" >= 0),
  CONSTRAINT "audit_sel_sub_match_rev_chk" CHECK ("revision" >= 1)
);

CREATE INDEX "audit_sel_sub_match_item_idx"
  ON "AuditSelectionSubsequentMatch"("firmId", "clientId", "engagementId", "selectionId", "selectionItemId", "revision");

CREATE TRIGGER "audit_sel_sub_match_immutable"
  BEFORE UPDATE OR DELETE ON "AuditSelectionSubsequentMatch"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "FieldworkScheduleSourceReceipt" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "fileName" VARCHAR(255) NOT NULL,
  "byteCount" INTEGER NOT NULL,
  "contentSha256" CHAR(64) NOT NULL,
  "entityScope" VARCHAR(64) NOT NULL,
  "periodStart" DATE NOT NULL,
  "periodEnd" DATE NOT NULL,
  "contentBytes" BYTEA NOT NULL,
  "acceptedByUserId" UUID NOT NULL,
  "acceptedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "FieldworkScheduleSourceReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fw_sched_src_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fw_sched_src_scope_key" UNIQUE ("firmId", "engagementId", "id"),
  CONSTRAINT "fw_sched_src_bytes_chk" CHECK ("byteCount" > 0),
  CONSTRAINT "fw_sched_src_period_chk" CHECK ("periodStart" <= "periodEnd")
);

CREATE INDEX "fw_sched_src_eng_idx"
  ON "FieldworkScheduleSourceReceipt"("firmId", "clientId", "engagementId", "acceptedAt");

CREATE TRIGGER "fw_sched_src_immutable"
  BEFORE UPDATE OR DELETE ON "FieldworkScheduleSourceReceipt"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "FieldworkScheduleIntake" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "actorSessionId" UUID NOT NULL,
  "actorEpoch" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "scheduleType" VARCHAR(40) NOT NULL,
  "pbcAcceptanceReceiptId" UUID NOT NULL,
  "acceptedSourceDecisionId" UUID NOT NULL,
  "trialBalanceDatasetId" UUID NOT NULL,
  "periodId" UUID NOT NULL,
  "periodCode" VARCHAR(50) NOT NULL,
  "periodStart" DATE NOT NULL,
  "periodEnd" DATE NOT NULL,
  "periodRevision" BIGINT NOT NULL,
  "datasetRevision" BIGINT NOT NULL,
  "inputGeneration" BIGINT NOT NULL,
  "bookId" UUID,
  "bookRevision" BIGINT,
  "basis" VARCHAR(50),
  "legalEntityKey" VARCHAR(32) NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "sourceDate" DATE NOT NULL,
  "fileName" VARCHAR(255) NOT NULL,
  "profileVersion" VARCHAR(64) NOT NULL,
  "rawFileSha256" CHAR(64) NOT NULL,
  "byteCount" INTEGER NOT NULL,
  "rowCount" INTEGER NOT NULL,
  "controlBasis" VARCHAR(40) NOT NULL,
  "signedTotal" DECIMAL(19,6) NOT NULL,
  "closingControl" DECIMAL(19,6) NOT NULL,
  "residual" DECIMAL(19,6) NOT NULL,
  "hasCompleteListingCoverage" BOOLEAN NOT NULL,
  "allAccountsReconciled" BOOLEAN NOT NULL,
  "status" VARCHAR(24) NOT NULL,
  "manifestHash" CHAR(64) NOT NULL,
  "captureHash" CHAR(64) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "receiptHash" CHAR(64) NOT NULL,
  "headersJson" JSONB NOT NULL,
  "canonicalInputJson" JSONB NOT NULL,
  "accountsJson" JSONB NOT NULL,
  "receiptJson" JSONB NOT NULL,
  "capturedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "FieldworkScheduleIntake_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fw_sched_intake_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fw_sched_intake_scope_key" UNIQUE ("firmId", "engagementId", "id"),
  CONSTRAINT "fw_sched_intake_req_key" UNIQUE ("firmId", "engagementId", "actorUserId", "requestId"),
  CONSTRAINT "fw_sched_intake_status_chk" CHECK ("status" IN ('RECONCILED', 'UNRECONCILED')),
  CONSTRAINT "fw_sched_intake_rows_chk" CHECK ("rowCount" >= 1)
);

CREATE INDEX "fw_sched_intake_eng_idx"
  ON "FieldworkScheduleIntake"("firmId", "clientId", "engagementId", "capturedAt");

CREATE TRIGGER "fw_sched_intake_immutable"
  BEFORE UPDATE OR DELETE ON "FieldworkScheduleIntake"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "FieldworkScheduleIntakeRow" (
  "id" UUID NOT NULL,
  "scheduleId" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "sourceLineNumber" INTEGER NOT NULL,
  "stableRowId" VARCHAR(255) NOT NULL,
  "accountCode" VARCHAR(100) NOT NULL,
  "signedAmount" DECIMAL(19,6) NOT NULL,
  "cellsJson" JSONB NOT NULL,

  CONSTRAINT "FieldworkScheduleIntakeRow_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fw_sched_row_sched_fk" FOREIGN KEY ("firmId", "engagementId", "scheduleId")
    REFERENCES "FieldworkScheduleIntake"("firmId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fw_sched_row_ord_key" UNIQUE ("scheduleId", "ordinal"),
  CONSTRAINT "fw_sched_row_stable_key" UNIQUE ("scheduleId", "stableRowId")
);

CREATE TRIGGER "fw_sched_row_immutable"
  BEFORE UPDATE OR DELETE ON "FieldworkScheduleIntakeRow"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "FieldworkScheduleIntakeReview" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "scheduleId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "actorSessionId" UUID NOT NULL,
  "actorEpoch" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "action" VARCHAR(16) NOT NULL,
  "reason" VARCHAR(2000) NOT NULL,
  "evidenceReference" VARCHAR(2000) NOT NULL,
  "captureHash" CHAR(64) NOT NULL,
  "inputGeneration" BIGINT NOT NULL,
  "reviewBasis" CHAR(64) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "receiptHash" CHAR(64) NOT NULL,
  "receiptJson" JSONB NOT NULL,
  "reviewedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "FieldworkScheduleIntakeReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fw_sched_rev_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fw_sched_rev_sched_fk" FOREIGN KEY ("firmId", "engagementId", "scheduleId")
    REFERENCES "FieldworkScheduleIntake"("firmId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fw_sched_rev_once_key" UNIQUE ("firmId", "engagementId", "scheduleId"),
  CONSTRAINT "fw_sched_rev_req_key" UNIQUE ("firmId", "engagementId", "actorUserId", "requestId"),
  CONSTRAINT "fw_sched_rev_act_chk" CHECK ("action" IN ('APPROVE', 'RETURN'))
);

CREATE TRIGGER "fw_sched_rev_immutable"
  BEFORE UPDATE OR DELETE ON "FieldworkScheduleIntakeReview"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

-- Fresh databases migrate before db:roles. Keep the existing upgrade grants
-- for roles already provisioned; db:roles applies exactly the same grants later.
DO $fieldwork_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON
      "AuditProcedureTailoring",
      "AuditProcedureEvidence",
      "AuditSelectionSubsequentMatch",
      "FieldworkScheduleSourceReceipt",
      "FieldworkScheduleIntake",
      "FieldworkScheduleIntakeRow",
      "FieldworkScheduleIntakeReview"
      TO auditsphere_api;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_report') THEN
    GRANT SELECT ON
      "AuditProcedureTailoring",
      "AuditProcedureEvidence",
      "AuditSelectionSubsequentMatch",
      "FieldworkScheduleSourceReceipt",
      "FieldworkScheduleIntake",
      "FieldworkScheduleIntakeRow",
      "FieldworkScheduleIntakeReview"
      TO auditsphere_report;
  END IF;
END;
$fieldwork_grants$;
