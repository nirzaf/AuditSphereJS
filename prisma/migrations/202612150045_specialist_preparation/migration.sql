BEGIN;
-- CreateTable
CREATE TABLE "SpecialistSchedule" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "area" VARCHAR(30) NOT NULL,
    "revision" INTEGER NOT NULL,
    "supersedesScheduleId" UUID,
    "inputGeneration" BIGINT NOT NULL,
    "methodologyVersion" VARCHAR(100) NOT NULL,
    "fields" JSONB NOT NULL,
    "calculatedAmount" DECIMAL(19,6) NOT NULL,
    "managementAmount" DECIMAL(19,6) NOT NULL,
    "difference" DECIMAL(19,6) NOT NULL,
    "actorId" UUID NOT NULL,
    "actorGeneration" TEXT NOT NULL,
    "receiptId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpecialistSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SpecialistSchedule_receiptId_key" ON "SpecialistSchedule"("receiptId");

-- CreateIndex
CREATE INDEX "SpecialistSchedule_engagementId_createdAt_id_idx" ON "SpecialistSchedule"("engagementId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SpecialistSchedule_firmId_actorId_requestId_key" ON "SpecialistSchedule"("firmId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "SpecialistSchedule_engagementId_periodId_area_revision_key" ON "SpecialistSchedule"("engagementId", "periodId", "area", "revision");

-- AddForeignKey
ALTER TABLE "SpecialistSchedule" ADD CONSTRAINT "SpecialistSchedule_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpecialistSchedule" ADD CONSTRAINT "SpecialistSchedule_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "SpecialistSchedule" ADD CONSTRAINT "SpecialistSchedule_firmId_clientId_periodId_fkey" FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "SpecialistSchedule" ADD CONSTRAINT "SpecialistSchedule_supersedesScheduleId_fkey" FOREIGN KEY ("supersedesScheduleId") REFERENCES "SpecialistSchedule"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "SpecialistSchedule" ADD CONSTRAINT specialist_shape CHECK (
  area IN ('ASSETS','PAYROLL','LOANS','EQUITY','RELATED_PARTIES','TAX','FORECAST')
  AND "inputGeneration" >= 0 AND revision > 0 AND (revision = 1) = ("supersedesScheduleId" IS NULL)
  AND "requestHash" ~ '^[a-f0-9]{64}$' AND "reviewBasis" ~ '^[a-f0-9]{64}$'
  AND difference = "calculatedAmount" - "managementAmount" AND length(trim(reason)) > 0
  AND (fields->>'area' = area AND fields->>'periodId' = "periodId"::text
    AND fields->>'engagementId' = "engagementId"::text AND fields->>'clientId' = "clientId"::text
    AND fields->>'methodologyVersion' = "methodologyVersion"
    AND (fields->>'managementAmount')::numeric = "managementAmount") IS TRUE);
CREATE FUNCTION check_specialist_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.revision > 1 AND NOT EXISTS (
    SELECT FROM "SpecialistSchedule" s WHERE s.id = NEW."supersedesScheduleId" AND
    (s."engagementId", s."periodId", s.area, s.revision) =
    (NEW."engagementId", NEW."periodId", NEW.area, NEW.revision - 1)
  ) THEN RAISE EXCEPTION 'Invalid specialist predecessor' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER specialist_predecessor BEFORE INSERT ON "SpecialistSchedule"
  FOR EACH ROW EXECUTE FUNCTION check_specialist_revision();
CREATE TRIGGER retain_specialist BEFORE UPDATE OR DELETE OR TRUNCATE ON "SpecialistSchedule"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
