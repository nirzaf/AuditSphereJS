BEGIN;
-- CreateTable
CREATE TABLE "AdvancedSchedule" (
    "id" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "sourceManifest" TEXT NOT NULL,
    "sourceDigest" CHAR(64) NOT NULL,
    "inputSnapshot" TEXT NOT NULL,
    "inputDigest" CHAR(64) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdvancedSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduleReview" (
    "scheduleId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduleReview_pkey" PRIMARY KEY ("scheduleId")
);

-- CreateTable
CREATE TABLE "AdvancedExecution" (
    "id" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "inputManifest" TEXT NOT NULL,
    "inputDigest" CHAR(64) NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "comparativeStatementJson" TEXT NOT NULL,
    "currentStatementJson" TEXT NOT NULL,
    "outputManifest" TEXT NOT NULL,
    "outputDigest" CHAR(64) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdvancedExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionReview" (
    "executionId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionReview_pkey" PRIMARY KEY ("executionId")
);

-- CreateIndex
CREATE INDEX "AdvancedSchedule_scopeId_createdAt_id_idx" ON "AdvancedSchedule"("scopeId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "AdvancedSchedule_scopeId_sourceDigest_inputDigest_key" ON "AdvancedSchedule"("scopeId", "sourceDigest", "inputDigest");

-- CreateIndex
CREATE INDEX "AdvancedExecution_scopeId_createdAt_id_idx" ON "AdvancedExecution"("scopeId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "AdvancedExecution_scopeId_inputDigest_key" ON "AdvancedExecution"("scopeId", "inputDigest");

-- AddForeignKey
ALTER TABLE "AdvancedSchedule" ADD CONSTRAINT "AdvancedSchedule_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "ConsolidationScope"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AdvancedSchedule" ADD CONSTRAINT "AdvancedSchedule_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleReview" ADD CONSTRAINT "ScheduleReview_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "AdvancedSchedule"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ScheduleReview" ADD CONSTRAINT "ScheduleReview_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvancedExecution" ADD CONSTRAINT "AdvancedExecution_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "ConsolidationScope"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AdvancedExecution" ADD CONSTRAINT "AdvancedExecution_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "AdvancedSchedule"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AdvancedExecution" ADD CONSTRAINT "AdvancedExecution_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionReview" ADD CONSTRAINT "ExecutionReview_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "AdvancedExecution"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ExecutionReview" ADD CONSTRAINT "ExecutionReview_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$
DECLARE original name;
BEGIN
  SELECT conname INTO STRICT original FROM pg_constraint WHERE conrelid = '"ConsolidationScope"'::regclass
    AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%FULLY_OWNED_SAME_CURRENCY%';
  EXECUTE format('ALTER TABLE "ConsolidationScope" DROP CONSTRAINT %I', original);
END;
$$;
ALTER TABLE "ConsolidationScope" ADD CONSTRAINT valid_method_basis CHECK (
  (method IN ('FULLY_OWNED_SAME_CURRENCY','ASSET_TRANSFER_ELIMINATION_V1','ACQUISITION_NCI_V1','OWNERSHIP_CHANGE_V1','NESTED_GROUP_V1')
    AND "exchangeRateSetVersionId" IS NULL AND "translationPolicyVersionId" IS NULL
    AND "translationRateDate" IS NULL AND "translationRateType" = '')
  OR (method IN ('CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1','FOREIGN_CURRENCY_RESERVE_V1')
    AND "exchangeRateSetVersionId" IS NOT NULL AND "translationPolicyVersionId" IS NOT NULL
    AND "translationRateDate" IS NOT NULL AND "translationRateType" IN ('CLOSING','AVERAGE','HISTORICAL')));
CREATE OR REPLACE FUNCTION validate_perimeter_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE required integer;
BEGIN
  PERFORM lock_current_perimeter(NEW."scopeId");
  IF NOT EXISTS (SELECT FROM "ConsolidationScope" s JOIN "GroupProfile" p ON p."groupId" = s."groupId"
    JOIN "GroupAcceptance" a ON a."profileId" = p.id AND a.stage = 'METHOD_OWNER_APPROVAL'
    WHERE s.id = NEW."scopeId" AND s."createdByUserId" <> NEW."actorId" AND a.id = NEW."acceptanceId"
      AND s.method = p.method AND s."reportingCurrency" = p.currency AND s.method IN ('FULLY_OWNED_SAME_CURRENCY','ASSET_TRANSFER_ELIMINATION_V1','ACQUISITION_NCI_V1','OWNERSHIP_CHANGE_V1','NESTED_GROUP_V1'))
    OR EXISTS (SELECT FROM "ConsolidationOwnership" WHERE "scopeId" = NEW."scopeId")
    THEN RAISE EXCEPTION 'Independent approved method required'; END IF;
  SELECT count(DISTINCT m."clientId") INTO required FROM "ConsolidationScope" s
    JOIN "ClientReportingPeriod" r ON r.id = s."periodId" JOIN "ConsolidationMember" m ON m."groupId" = s."groupId"
    WHERE s.id = NEW."scopeId" AND m."effectiveFrom" <= r."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= r."startDate");
  IF required = 0 OR required <> (SELECT count(*) FROM "ComponentPin" c JOIN "PinApproval" a ON a."componentId" = c.id
    JOIN "ExternalPack" p ON p.id = c."packId" JOIN "ConsolidationScope" s ON s.id = c."scopeId"
    WHERE s.id = NEW."scopeId" AND p."reportingCurrency" = s."reportingCurrency")
    THEN RAISE EXCEPTION 'Approved components required'; END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE "AdvancedSchedule" ADD CONSTRAINT valid_schedule CHECK (
  length("sourceManifest") BETWEEN 1 AND 20000 AND length("inputSnapshot") BETWEEN 1 AND 20000
  AND jsonb_typeof("inputSnapshot"::jsonb) = 'object'
  AND coalesce(jsonb_array_length("sourceManifest"::jsonb->'sources'),0) > 0
  AND "sourceDigest" = encode(sha256(convert_to("sourceManifest",'UTF8')),'hex')
  AND "inputDigest" = encode(sha256(convert_to("inputSnapshot",'UTF8')),'hex'));
ALTER TABLE "AdvancedExecution" ADD CONSTRAINT valid_execution CHECK (
  "inputDigest" = encode(sha256(convert_to("inputManifest",'UTF8')),'hex')
  AND "outputDigest" = encode(sha256(convert_to("outputManifest",'UTF8')),'hex')
  AND split_part("outputManifest", E'\n', 1) = "engineVersion"
  AND split_part("outputManifest", E'\n', 4) = encode(sha256(convert_to("comparativeStatementJson",'UTF8')),'hex')
  AND split_part("outputManifest", E'\n', 5) = encode(sha256(convert_to("currentStatementJson",'UTF8')),'hex'));

CREATE FUNCTION guard_advanced_consolidation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
DECLARE statement_json text;
BEGIN
  IF TG_TABLE_NAME = 'ScheduleReview' THEN
    SELECT "scopeId" INTO sid FROM "AdvancedSchedule" WHERE id = NEW."scheduleId" AND "createdByUserId" <> NEW."actorId";
  ELSIF TG_TABLE_NAME = 'ExecutionReview' THEN
    SELECT "scopeId" INTO sid FROM "AdvancedExecution" WHERE id = NEW."executionId" AND "createdByUserId" <> NEW."actorId";
  ELSIF TG_TABLE_NAME = 'AdvancedExecution' THEN
    SELECT s."scopeId" INTO sid FROM "AdvancedSchedule" s JOIN "ScheduleReview" r ON r."scheduleId" = s.id
      WHERE s.id = NEW."scheduleId" AND s."scopeId" = NEW."scopeId";
    FOREACH statement_json IN ARRAY ARRAY[NEW."comparativeStatementJson",NEW."currentStatementJson"] LOOP
      IF NOT (SELECT count(*) > 0 AND count(*) = count(DISTINCT upper(l->>'code'))
        AND bool_and(coalesce(jsonb_typeof(l->'amount') = 'number',false)) AND sum((l->>'amount')::numeric) = 0
        FROM jsonb_array_elements(statement_json::jsonb) l) THEN RAISE EXCEPTION 'Invalid statement'; END IF;
    END LOOP;
  ELSE sid := NEW."scopeId";
  END IF;
  IF sid IS NULL THEN RAISE EXCEPTION 'Independent approved schedule or execution required'; END IF;
  PERFORM lock_current_perimeter(sid);
  IF NOT EXISTS (SELECT FROM "ConsolidationScope" WHERE id = sid AND method IN
    ('ASSET_TRANSFER_ELIMINATION_V1','ACQUISITION_NCI_V1','OWNERSHIP_CHANGE_V1','NESTED_GROUP_V1','FOREIGN_CURRENCY_RESERVE_V1'))
    OR (TG_TABLE_NAME <> 'AdvancedSchedule' AND NOT EXISTS (SELECT FROM "PerimeterApproval" WHERE "scopeId" = sid))
    THEN RAISE EXCEPTION 'Advanced perimeter required'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_advanced BEFORE INSERT ON "AdvancedSchedule" FOR EACH ROW EXECUTE FUNCTION guard_advanced_consolidation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "AdvancedSchedule" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER validate_advanced BEFORE INSERT ON "AdvancedExecution" FOR EACH ROW EXECUTE FUNCTION guard_advanced_consolidation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "AdvancedExecution" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER validate_advanced BEFORE INSERT ON "ScheduleReview" FOR EACH ROW EXECUTE FUNCTION guard_advanced_consolidation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ScheduleReview" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER validate_advanced BEFORE INSERT ON "ExecutionReview" FOR EACH ROW EXECUTE FUNCTION guard_advanced_consolidation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ExecutionReview" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
