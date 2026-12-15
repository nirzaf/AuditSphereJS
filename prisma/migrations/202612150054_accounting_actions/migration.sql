BEGIN;
-- CreateTable
CREATE TABLE "AccountingEvidenceAction" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "evidenceId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorEpoch" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "action" VARCHAR(10) NOT NULL,
    "resultId" UUID,
    "linkId" UUID,
    "decision" VARCHAR(30) NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "beforeJson" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "AccountingEvidenceAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountingEvidenceAction_linkId_key" ON "AccountingEvidenceAction"("linkId");

-- CreateIndex
CREATE INDEX "AccountingEvidenceAction_firmId_kind_evidenceId_createdAt_idx" ON "AccountingEvidenceAction"("firmId", "kind", "evidenceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingEvidenceAction_firmId_actorId_requestId_key" ON "AccountingEvidenceAction"("firmId", "actorId", "requestId");

-- AddForeignKey
ALTER TABLE "AccountingEvidenceAction" ADD CONSTRAINT "AccountingEvidenceAction_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AccountingEvidenceAction" ADD CONSTRAINT "AccountingEvidenceAction_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "RetainedAccountingLink"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE UNIQUE INDEX one_accounting_review ON "AccountingEvidenceAction" ("firmId",kind,"evidenceId") WHERE action='REVIEW';
ALTER TABLE "AccountingEvidenceAction" ADD CONSTRAINT accounting_action_shape CHECK (
  kind IN ('ECL','INVENTORY','SPECIALIST','ANALYTICAL','JOURNAL_RISK') AND btrim(reason) <> '' AND btrim("evidenceReference") <> '' AND
  ((action='LINK' AND "linkId" IS NOT NULL AND "resultId" IS NOT NULL AND decision='') OR
   (action='REVIEW' AND "linkId" IS NULL AND "resultId" IS NULL AND
    CASE WHEN kind='JOURNAL_RISK' THEN decision='ESCALATED' ELSE decision IN ('APPROVED','CHANGES_REQUIRED','REJECTED') END)));
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "AccountingEvidenceAction"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
