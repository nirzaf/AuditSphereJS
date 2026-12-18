-- Slice 8: Accounting period maintenance commands, opening-bridge approvals,
-- IAS 8 restatements & independent approvals, and operational opening successors.

CREATE TABLE "ClientOpeningBridgeReview" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "bridgeId" UUID NOT NULL,
  "periodId" UUID NOT NULL,
  "priorPeriodId" UUID NOT NULL,
  "priorRevision" BIGINT NOT NULL,
  "sourceHash" CHAR(64) NOT NULL,
  "reason" VARCHAR(2000),
  "reviewerUserId" UUID NOT NULL,
  "reviewedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClientOpeningBridgeReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_open_bridge_rev_client_fk" FOREIGN KEY ("firmId", "clientId")
    REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "client_open_bridge_rev_bridge_fk" FOREIGN KEY ("bridgeId")
    REFERENCES "ClientPeriodRollforwardReceipt"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "client_open_bridge_rev_hash_chk" CHECK ("sourceHash" ~ '^[a-f0-9]{64}$')
);

CREATE INDEX "client_open_bridge_rev_bridge_idx"
  ON "ClientOpeningBridgeReview"("firmId", "clientId", "bridgeId", "reviewedAt");

CREATE TRIGGER "client_open_bridge_rev_immutable"
  BEFORE UPDATE OR DELETE ON "ClientOpeningBridgeReview"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "ClientPeriodRestatement" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "periodId" UUID NOT NULL,
  "originalPackageId" UUID NOT NULL,
  "originalPackageHash" CHAR(64) NOT NULL,
  "revisedPackageId" UUID NOT NULL,
  "revisedPackageHash" CHAR(64) NOT NULL,
  "revisedBasis" VARCHAR(100) NOT NULL,
  "changeType" VARCHAR(40) NOT NULL,
  "affectedPeriods" VARCHAR(500) NOT NULL,
  "reason" VARCHAR(4000) NOT NULL,
  "evidenceReference" VARCHAR(2000) NOT NULL,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClientPeriodRestatement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_restatement_period_fk" FOREIGN KEY ("firmId", "clientId", "periodId")
    REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "client_restatement_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "client_restatement_scope_key" UNIQUE ("firmId", "clientId", "id"),
  CONSTRAINT "client_restatement_pkg_diff_chk" CHECK ("originalPackageId" <> "revisedPackageId" AND "originalPackageHash" <> "revisedPackageHash"),
  CONSTRAINT "client_restatement_type_chk" CHECK ("changeType" IN ('RECLASSIFIED', 'RESTATED_ERROR', 'POLICY_TRANSITION', 'PROSPECTIVE_ESTIMATE_CHANGE'))
);

CREATE INDEX "client_restatement_client_idx"
  ON "ClientPeriodRestatement"("firmId", "clientId", "periodId", "createdAt");

CREATE TRIGGER "client_restatement_immutable"
  BEFORE UPDATE OR DELETE ON "ClientPeriodRestatement"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "ClientPeriodRestatementApproval" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "restatementId" UUID NOT NULL,
  "approvedByUserId" UUID NOT NULL,
  "rationale" VARCHAR(2000),
  "approvedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClientPeriodRestatementApproval_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_restatement_app_rest_fk" FOREIGN KEY ("firmId", "clientId", "restatementId")
    REFERENCES "ClientPeriodRestatement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "client_restatement_app_once_key" UNIQUE ("firmId", "clientId", "restatementId")
);

CREATE TRIGGER "client_restatement_app_immutable"
  BEFORE UPDATE OR DELETE ON "ClientPeriodRestatementApproval"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "PeriodMaintenanceCommandReceipt" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "actorSessionId" UUID NOT NULL,
  "actorEpoch" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "action" VARCHAR(32) NOT NULL,
  "reviewBasis" CHAR(64) NOT NULL,
  "periodId" UUID NOT NULL,
  "restatementId" UUID,
  "resultStatus" VARCHAR(24) NOT NULL,
  "canonicalInputJson" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PeriodMaintenanceCommandReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "period_maint_cmd_client_fk" FOREIGN KEY ("firmId", "clientId")
    REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "period_maint_cmd_req_key" UNIQUE ("firmId", "clientId", "actorId", "requestId"),
  CONSTRAINT "period_maint_cmd_action_chk" CHECK ("action" IN ('ROLL_FORWARD', 'CREATE_RESTATEMENT', 'APPROVE_RESTATEMENT')),
  CONSTRAINT "period_maint_cmd_status_chk" CHECK ("resultStatus" IN ('DRAFT', 'SUBMITTED', 'APPROVED'))
);

CREATE TRIGGER "period_maint_cmd_immutable"
  BEFORE UPDATE OR DELETE ON "PeriodMaintenanceCommandReceipt"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "OperationalOpeningSuccessor" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "periodId" UUID NOT NULL,
  "priorPeriodId" UUID NOT NULL,
  "sourceDatasetId" UUID NOT NULL,
  "chartVersionId" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "periodRevision" BIGINT NOT NULL,
  "priorPeriodRevision" BIGINT NOT NULL,
  "asOfDate" DATE NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "basis" VARCHAR(50) NOT NULL,
  "sourceIdentityHash" CHAR(64) NOT NULL,
  "evidenceReference" VARCHAR(1000) NOT NULL,
  "evidenceSha256" CHAR(64) NOT NULL,
  "reviewBasis" CHAR(64) NOT NULL,
  "manifestSha256" CHAR(64) NOT NULL,
  "populationHash" CHAR(64) NOT NULL,
  "proofHash" CHAR(64) NOT NULL,
  "proofJson" TEXT NOT NULL,
  "linesJson" JSONB NOT NULL,
  "controlsJson" JSONB NOT NULL,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OperationalOpeningSuccessor_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "op_open_succ_period_fk" FOREIGN KEY ("firmId", "clientId", "periodId")
    REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "op_open_succ_prior_fk" FOREIGN KEY ("firmId", "clientId", "priorPeriodId")
    REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "op_open_succ_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "op_open_succ_scope_key" UNIQUE ("firmId", "clientId", "id"),
  CONSTRAINT "op_open_succ_period_key" UNIQUE ("firmId", "clientId", "periodId"),
  CONSTRAINT "op_open_succ_req_key" UNIQUE ("firmId", "clientId", "createdByUserId", "requestId"),
  CONSTRAINT "op_open_succ_diff_period_chk" CHECK ("periodId" <> "priorPeriodId")
);

CREATE TRIGGER "op_open_succ_immutable"
  BEFORE UPDATE OR DELETE ON "OperationalOpeningSuccessor"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "OperationalOpeningSuccessorApproval" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "openingId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "periodRevision" BIGINT NOT NULL,
  "openingManifestHash" CHAR(64) NOT NULL,
  "successorProofHash" CHAR(64) NOT NULL,
  "approvedByUserId" UUID NOT NULL,
  "approvedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OperationalOpeningSuccessorApproval_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "op_open_succ_app_open_fk" FOREIGN KEY ("firmId", "clientId", "openingId")
    REFERENCES "OperationalOpeningSuccessor"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "op_open_succ_app_once_key" UNIQUE ("firmId", "clientId", "openingId"),
  CONSTRAINT "op_open_succ_app_req_key" UNIQUE ("firmId", "clientId", "approvedByUserId", "requestId")
);

CREATE TRIGGER "op_open_succ_app_immutable"
  BEFORE UPDATE OR DELETE ON "OperationalOpeningSuccessorApproval"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON
      "ClientOpeningBridgeReview",
      "ClientPeriodRestatement",
      "ClientPeriodRestatementApproval",
      "PeriodMaintenanceCommandReceipt",
      "OperationalOpeningSuccessor",
      "OperationalOpeningSuccessorApproval"
      TO auditsphere_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_report') THEN
    GRANT SELECT ON
      "ClientOpeningBridgeReview",
      "ClientPeriodRestatement",
      "ClientPeriodRestatementApproval",
      "PeriodMaintenanceCommandReceipt",
      "OperationalOpeningSuccessor",
      "OperationalOpeningSuccessorApproval"
      TO auditsphere_report;
  END IF;
END $$;
