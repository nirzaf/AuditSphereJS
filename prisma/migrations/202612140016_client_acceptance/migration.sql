-- C06: the source's client-level acceptance and continuance evaluation (D-P9). It sits beside the
-- per-engagement AcceptanceCase that feeds the v1 dual-key gate and does not replace it.

-- One immutable row per recorded answer; the newest revision per question is current.
CREATE TABLE "ClientAcceptanceResponse" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "bank" VARCHAR(4) NOT NULL,
    "questionCode" VARCHAR(100) NOT NULL,
    "answer" VARCHAR(2000) NOT NULL,
    "answerState" VARCHAR(20) NOT NULL,
    "applicabilityReason" VARCHAR(2000),
    "evidenceReference" VARCHAR(500),
    "generation" BIGINT NOT NULL,
    "revision" BIGINT NOT NULL,
    "answeredByUserId" UUID NOT NULL,
    "answeredAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientAcceptanceResponse_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientAcceptanceResponse_bank_check" CHECK ("bank" IN ('CE', 'RV')),
    CONSTRAINT "ClientAcceptanceResponse_state_check" CHECK ("answerState" IN ('ANSWERED', 'UNANSWERED', 'NOT_APPLICABLE')),
    CONSTRAINT "ClientAcceptanceResponse_counter_check" CHECK ("generation" >= 1 AND "revision" >= 1)
);
CREATE UNIQUE INDEX "ClientAcceptanceResponse_revision_key" ON "ClientAcceptanceResponse"("firmId", "clientId", "bank", "questionCode", "revision");
CREATE INDEX "ClientAcceptanceResponse_generation_idx" ON "ClientAcceptanceResponse"("firmId", "clientId", "bank", "generation");
ALTER TABLE "ClientAcceptanceResponse" ADD CONSTRAINT "ClientAcceptanceResponse_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientAcceptanceResponse" ADD CONSTRAINT "ClientAcceptanceResponse_answeredBy_fkey" FOREIGN KEY ("answeredByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A specialist review of one area. Its result is recorded in place, as in the source; the
-- assessment command receipts keep the history. A cleared review is final.
CREATE TABLE "ClientAcceptanceClearance" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID,
    "area" VARCHAR(100) NOT NULL,
    "specialistUserId" UUID,
    "specialistName" VARCHAR(200) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "evidenceReference" VARCHAR(500),
    "conditions" VARCHAR(2000),
    "clearedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientAcceptanceClearance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientAcceptanceClearance_status_check" CHECK ("status" IN ('PENDING', 'CLEARED', 'HOLD', 'CONDITIONS')),
    CONSTRAINT "ClientAcceptanceClearance_cleared_check" CHECK (("status" = 'CLEARED') = ("clearedAt" IS NOT NULL) AND ("status" <> 'CLEARED' OR "evidenceReference" IS NOT NULL)),
    CONSTRAINT "ClientAcceptanceClearance_conditions_check" CHECK ("status" <> 'CONDITIONS' OR "conditions" IS NOT NULL)
);
CREATE UNIQUE INDEX "ClientAcceptanceClearance_firmId_id_key" ON "ClientAcceptanceClearance"("firmId", "id");
CREATE INDEX "ClientAcceptanceClearance_client_idx" ON "ClientAcceptanceClearance"("firmId", "clientId", "area", "createdAt");
ALTER TABLE "ClientAcceptanceClearance" ADD CONSTRAINT "ClientAcceptanceClearance_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientAcceptanceClearance" ADD CONSTRAINT "ClientAcceptanceClearance_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientAcceptanceClearance" ADD CONSTRAINT "ClientAcceptanceClearance_specialist_fkey" FOREIGN KEY ("specialistUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE FUNCTION guard_client_acceptance_clearance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Specialist reviews are retained records';
  END IF;
  IF OLD."status" = 'CLEARED' THEN
    RAISE EXCEPTION 'A cleared specialist review is final';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" <> OLD."clientId"
     OR NEW."engagementId" IS DISTINCT FROM OLD."engagementId" OR NEW."area" <> OLD."area"
     OR NEW."specialistName" <> OLD."specialistName" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Only a specialist review result can change';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER client_acceptance_clearance_guard BEFORE UPDATE OR DELETE ON "ClientAcceptanceClearance"
FOR EACH ROW EXECUTE FUNCTION guard_client_acceptance_clearance();

-- Professional acceptance or continuance decisions, including the Pending row that opens a
-- continuance review. Append-only.
CREATE TABLE "ClientAcceptanceDecision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID,
    "opportunityId" UUID,
    "opportunityBasisSha256" CHAR(64),
    "decision" VARCHAR(30) NOT NULL,
    "serviceRoute" VARCHAR(100) NOT NULL,
    "generation" BIGINT NOT NULL,
    "rationale" VARCHAR(4000) NOT NULL DEFAULT '',
    "conditions" VARCHAR(4000),
    "path" VARCHAR(20) NOT NULL,
    "priorDecisionId" UUID,
    "evaluationTemplateVersion" VARCHAR(200) NOT NULL DEFAULT '',
    "evaluationSnapshotDigest" VARCHAR(64) NOT NULL DEFAULT '',
    "scoringRuleSetRevisionId" UUID,
    "decidedByUserId" UUID,
    "decidedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientAcceptanceDecision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientAcceptanceDecision_decision_check" CHECK ("decision" IN ('Pending', 'Accepted', 'AcceptedWithConditions', 'Declined', 'Deferred')),
    CONSTRAINT "ClientAcceptanceDecision_path_check" CHECK ("path" IN ('NEW_CLIENT', 'CONTINUANCE')),
    CONSTRAINT "ClientAcceptanceDecision_generation_check" CHECK ("generation" >= 1),
    CONSTRAINT "ClientAcceptanceDecision_context_check" CHECK ("engagementId" IS NULL OR "opportunityId" IS NULL),
    CONSTRAINT "ClientAcceptanceDecision_basis_check" CHECK (("opportunityBasisSha256" IS NULL OR "opportunityBasisSha256" ~ '^[0-9a-f]{64}$')),
    CONSTRAINT "ClientAcceptanceDecision_decided_check" CHECK (("decision" = 'Pending') = ("decidedByUserId" IS NULL) AND ("decidedByUserId" IS NULL) = ("decidedAt" IS NULL)),
    CONSTRAINT "ClientAcceptanceDecision_conditions_check" CHECK (("decision" <> 'AcceptedWithConditions' OR "conditions" IS NOT NULL) AND ("decision" <> 'Accepted' OR "conditions" IS NULL))
);
CREATE UNIQUE INDEX "ClientAcceptanceDecision_firmId_id_key" ON "ClientAcceptanceDecision"("firmId", "id");
CREATE INDEX "ClientAcceptanceDecision_client_idx" ON "ClientAcceptanceDecision"("firmId", "clientId", "generation", "decidedAt");
CREATE INDEX "ClientAcceptanceDecision_opportunity_idx" ON "ClientAcceptanceDecision"("firmId", "opportunityId");
ALTER TABLE "ClientAcceptanceDecision" ADD CONSTRAINT "ClientAcceptanceDecision_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientAcceptanceDecision" ADD CONSTRAINT "ClientAcceptanceDecision_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientAcceptanceDecision" ADD CONSTRAINT "ClientAcceptanceDecision_opportunity_fkey" FOREIGN KEY ("firmId", "opportunityId") REFERENCES "Opportunity"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientAcceptanceDecision" ADD CONSTRAINT "ClientAcceptanceDecision_prior_fkey" FOREIGN KEY ("firmId", "priorDecisionId") REFERENCES "ClientAcceptanceDecision"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientAcceptanceDecision" ADD CONSTRAINT "ClientAcceptanceDecision_decidedBy_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Append-only receipts of reviewed assessment commands (preview, then execute).
CREATE TABLE "AssessmentCommandReceipt" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorEpoch" BIGINT NOT NULL,
    "requestId" UUID NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" VARCHAR(200) NOT NULL,
    "previewJson" TEXT NOT NULL,
    "generation" BIGINT NOT NULL,
    "resultGeneration" BIGINT NOT NULL,
    "resourceId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "AssessmentCommandReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AssessmentCommandReceipt_hash_check" CHECK ("requestHash" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "AssessmentCommandReceipt_request_key" ON "AssessmentCommandReceipt"("firmId", "clientId", "requestId");
CREATE INDEX "AssessmentCommandReceipt_history_idx" ON "AssessmentCommandReceipt"("firmId", "clientId", "createdAt" DESC, "id" DESC);
ALTER TABLE "AssessmentCommandReceipt" ADD CONSTRAINT "AssessmentCommandReceipt_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AssessmentCommandReceipt" ADD CONSTRAINT "AssessmentCommandReceipt_actor_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Firm-agreed scoring rules and their independent Partner approval or retirement. Append-only.
CREATE TABLE "AcceptanceScoringRuleSetRevision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "bank" VARCHAR(4) NOT NULL,
    "templateVersion" VARCHAR(50) NOT NULL,
    "revision" INTEGER NOT NULL,
    "rulesJson" TEXT NOT NULL,
    "rulesSha256" CHAR(64) NOT NULL,
    "requestId" UUID NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "AcceptanceScoringRuleSetRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AcceptanceScoringRuleSetRevision_bank_check" CHECK ("bank" IN ('CE', 'RV')),
    CONSTRAINT "AcceptanceScoringRuleSetRevision_revision_check" CHECK ("revision" >= 1),
    CONSTRAINT "AcceptanceScoringRuleSetRevision_size_check" CHECK (length("rulesJson") <= 100000),
    CONSTRAINT "AcceptanceScoringRuleSetRevision_hash_check" CHECK ("rulesSha256" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "AcceptanceScoringRuleSetRevision_firmId_id_key" ON "AcceptanceScoringRuleSetRevision"("firmId", "id");
CREATE UNIQUE INDEX "AcceptanceScoringRuleSetRevision_request_key" ON "AcceptanceScoringRuleSetRevision"("firmId", "requestId");
CREATE UNIQUE INDEX "AcceptanceScoringRuleSetRevision_number_key" ON "AcceptanceScoringRuleSetRevision"("firmId", "bank", "templateVersion", "revision");
ALTER TABLE "AcceptanceScoringRuleSetRevision" ADD CONSTRAINT "AcceptanceScoringRuleSetRevision_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "AcceptanceScoringRuleSetRevision" ADD CONSTRAINT "AcceptanceScoringRuleSetRevision_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "AcceptanceScoringRuleSetDecision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "decision" VARCHAR(10) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestSha256" CHAR(64) NOT NULL,
    "rationale" VARCHAR(2000) NOT NULL,
    "decidedByUserId" UUID NOT NULL,
    "decidedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "AcceptanceScoringRuleSetDecision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AcceptanceScoringRuleSetDecision_decision_check" CHECK ("decision" IN ('APPROVE', 'RETIRE')),
    CONSTRAINT "AcceptanceScoringRuleSetDecision_hash_check" CHECK ("requestSha256" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "AcceptanceScoringRuleSetDecision_request_key" ON "AcceptanceScoringRuleSetDecision"("firmId", "requestId");
CREATE INDEX "AcceptanceScoringRuleSetDecision_revision_idx" ON "AcceptanceScoringRuleSetDecision"("firmId", "revisionId", "decidedAt");
ALTER TABLE "AcceptanceScoringRuleSetDecision" ADD CONSTRAINT "AcceptanceScoringRuleSetDecision_revision_fkey" FOREIGN KEY ("firmId", "revisionId") REFERENCES "AcceptanceScoringRuleSetRevision"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AcceptanceScoringRuleSetDecision" ADD CONSTRAINT "AcceptanceScoringRuleSetDecision_decidedBy_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- The client's primary document workspace intent, recorded on an unconditional acceptance. It
-- waits for the Microsoft 365 integration (C03) to provision it.
CREATE TABLE "ClientWorkspace" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "acceptanceDecisionId" UUID NOT NULL,
    "purpose" VARCHAR(20) NOT NULL DEFAULT 'PRIMARY',
    "logicalKey" VARCHAR(200) NOT NULL,
    "state" VARCHAR(40) NOT NULL DEFAULT 'WAITING_FOR_INTEGRATION',
    "revision" BIGINT NOT NULL DEFAULT 1,
    "lastVerifiedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientWorkspace_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientWorkspace_state_check" CHECK ("state" IN ('WAITING_FOR_INTEGRATION', 'QUEUED', 'PROVISIONING', 'VERIFYING', 'READY', 'BLOCKED_ACCEPTANCE', 'BLOCKED_CONFIGURATION', 'RESULT_UNCERTAIN', 'CONFLICT_REQUIRES_REVIEW', 'SUSPENDED'))
);
CREATE UNIQUE INDEX "ClientWorkspace_purpose_key" ON "ClientWorkspace"("firmId", "clientId", "purpose");
ALTER TABLE "ClientWorkspace" ADD CONSTRAINT "ClientWorkspace_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientWorkspace" ADD CONSTRAINT "ClientWorkspace_decision_fkey" FOREIGN KEY ("firmId", "acceptanceDecisionId") REFERENCES "ClientAcceptanceDecision"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION guard_client_acceptance_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Client acceptance evidence is append-only';
END;
$$;
CREATE TRIGGER client_acceptance_response_append_only BEFORE UPDATE OR DELETE ON "ClientAcceptanceResponse"
FOR EACH ROW EXECUTE FUNCTION guard_client_acceptance_record();
CREATE TRIGGER client_acceptance_decision_append_only BEFORE UPDATE OR DELETE ON "ClientAcceptanceDecision"
FOR EACH ROW EXECUTE FUNCTION guard_client_acceptance_record();
CREATE TRIGGER assessment_command_receipt_append_only BEFORE UPDATE OR DELETE ON "AssessmentCommandReceipt"
FOR EACH ROW EXECUTE FUNCTION guard_client_acceptance_record();
CREATE TRIGGER acceptance_scoring_revision_append_only BEFORE UPDATE OR DELETE ON "AcceptanceScoringRuleSetRevision"
FOR EACH ROW EXECUTE FUNCTION guard_client_acceptance_record();
CREATE TRIGGER acceptance_scoring_decision_append_only BEFORE UPDATE OR DELETE ON "AcceptanceScoringRuleSetDecision"
FOR EACH ROW EXECUTE FUNCTION guard_client_acceptance_record();
