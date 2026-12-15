BEGIN;
-- CreateTable
CREATE TABLE "RetainedAuditProcedure" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "procedureCode" VARCHAR(200) NOT NULL,
    "status" VARCHAR(100) NOT NULL,
    "currentResultRevision" INTEGER NOT NULL,

    CONSTRAINT "RetainedAuditProcedure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetainedWorkpaper" (
    "id" UUID NOT NULL,
    "procedureId" UUID NOT NULL,

    CONSTRAINT "RetainedWorkpaper_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetainedProcedureResult" (
    "id" UUID NOT NULL,
    "procedureId" UUID NOT NULL,
    "workpaperId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" VARCHAR(100) NOT NULL,
    "inputGeneration" BIGINT NOT NULL,
    "preparedByUserId" UUID NOT NULL,
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RetainedProcedureResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetainedAccountingLink" (
    "id" UUID NOT NULL,
    "evidenceKind" VARCHAR(20) NOT NULL,
    "evidenceId" UUID NOT NULL,
    "resultId" UUID NOT NULL,
    "linkedByUserId" UUID NOT NULL,
    "linkedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "RetainedAccountingLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetainedAuditProcedure_firmId_clientId_engagementId_idx" ON "RetainedAuditProcedure"("firmId", "clientId", "engagementId");

-- CreateIndex
CREATE UNIQUE INDEX "RetainedWorkpaper_procedureId_id_key" ON "RetainedWorkpaper"("procedureId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RetainedProcedureResult_procedureId_revision_key" ON "RetainedProcedureResult"("procedureId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "RetainedAccountingLink_evidenceKind_evidenceId_resultId_key" ON "RetainedAccountingLink"("evidenceKind", "evidenceId", "resultId");

-- AddForeignKey
ALTER TABLE "RetainedAuditProcedure" ADD CONSTRAINT "RetainedAuditProcedure_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedWorkpaper" ADD CONSTRAINT "RetainedWorkpaper_procedureId_fkey" FOREIGN KEY ("procedureId") REFERENCES "RetainedAuditProcedure"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedProcedureResult" ADD CONSTRAINT "RetainedProcedureResult_procedureId_workpaperId_fkey" FOREIGN KEY ("procedureId", "workpaperId") REFERENCES "RetainedWorkpaper"("procedureId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedAccountingLink" ADD CONSTRAINT "RetainedAccountingLink_resultId_fkey" FOREIGN KEY ("resultId") REFERENCES "RetainedProcedureResult"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "RetainedProcedureResult" ADD CONSTRAINT retained_result_bounds CHECK (revision > 0 AND "inputGeneration" BETWEEN 1 AND 9007199254740991);
ALTER TABLE "RetainedAccountingLink" ADD CONSTRAINT accounting_link_kind CHECK ("evidenceKind" IN ('ECL','INVENTORY','SPECIALIST','ANALYTICAL','JOURNAL_RISK'));
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedAuditProcedure" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedWorkpaper" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedProcedureResult" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedAccountingLink" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
