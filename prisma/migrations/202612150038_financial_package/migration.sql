BEGIN;
-- CreateTable
CREATE TABLE "FinancialPackageBuild" (
    "operationId" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "mappingId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "generation" BIGINT NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "request" JSONB NOT NULL,

    CONSTRAINT "FinancialPackageBuild_pkey" PRIMARY KEY ("operationId")
);

-- CreateTable
CREATE TABLE "FinancialPackage" (
    "id" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "calculationHash" CHAR(64) NOT NULL,
    "supplementaryHash" CHAR(64),
    "currency" CHAR(3) NOT NULL,
    "lines" JSONB NOT NULL,
    "statementTotals" JSONB NOT NULL,
    "validations" JSONB NOT NULL,
    "cashFlow" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialPackage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "package_operation_scope" ON "FinancialPackageBuild"("firmId", "clientId", "engagementId", "operationId");

-- CreateIndex
CREATE UNIQUE INDEX "package_retry" ON "FinancialPackageBuild"("firmId", "actorId", "requestHash", "generation");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialPackage_operationId_key" ON "FinancialPackage"("operationId");

-- AddForeignKey
ALTER TABLE "FinancialPackageBuild" ADD CONSTRAINT "package_operation" FOREIGN KEY ("firmId", "clientId", "engagementId", "operationId") REFERENCES "background_operations"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "FinancialPackageBuild" ADD CONSTRAINT "package_mapping" FOREIGN KEY ("firmId", "clientId", "engagementId", "mappingId") REFERENCES "PeriodMapping"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "FinancialPackageBuild" ADD CONSTRAINT "package_snapshot" FOREIGN KEY ("firmId", "clientId", "engagementId", "planId") REFERENCES "AdjustedSnapshot"("firmId", "clientId", "engagementId", "planId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "FinancialPackageBuild" ADD CONSTRAINT "FinancialPackageBuild_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialPackage" ADD CONSTRAINT "FinancialPackage_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "FinancialPackageBuild"("operationId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "FinancialPackageBuild" ADD CONSTRAINT package_request_shape CHECK (
  generation >= 0 AND "requestHash" ~ '^[a-f0-9]{64}$' AND
  (request->>'mappingVersionId' = "mappingId"::text AND request->>'adjustmentPlanId' = "planId"::text) IS TRUE);
ALTER TABLE "FinancialPackage" ADD CONSTRAINT package_calculation_shape CHECK (
  "calculationHash" ~ '^[a-f0-9]{64}$' AND "supplementaryHash" ~ '^[a-f0-9]{64}$' IS NOT FALSE
  AND currency ~ '^[A-Z]{3}$' AND jsonb_array_length(lines) > 0 AND jsonb_array_length("statementTotals") > 0
  AND jsonb_array_length(validations) > 0 AND jsonb_typeof("cashFlow") = 'array');

CREATE FUNCTION check_package_inputs() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM background_operations o JOIN "PeriodMapping" m ON m.id = NEW."mappingId"
    JOIN "PeriodMappingReview" r ON r."mappingId" = m.id
    JOIN "AdjustmentPlan" p ON p.id = NEW."planId" AND p."decisionId" = m."decisionId"
    WHERE o.id = NEW."operationId" AND o.type = 'BuildFinancialPackage.v1' AND o.state = 'QUEUED'
  ) THEN RAISE EXCEPTION 'Invalid package source' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_package_inputs BEFORE INSERT ON "FinancialPackageBuild" FOR EACH ROW EXECUTE FUNCTION check_package_inputs();
CREATE TRIGGER retain_package_inputs BEFORE UPDATE OR DELETE OR TRUNCATE ON "FinancialPackageBuild"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_package BEFORE UPDATE OR DELETE OR TRUNCATE ON "FinancialPackage"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION retain_package_outcome() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE package_id uuid; digest text;
BEGIN
  SELECT p.id, p."calculationHash" INTO package_id, digest FROM public."FinancialPackage" p WHERE p."operationId" = OLD.id;
  IF OLD.state <> 'QUEUED' OR NEW.state NOT IN ('COMPLETED','FAILED','CANCELLED')
    OR (NEW.id,NEW.type,NEW."firmId",NEW."clientId",NEW."engagementId") IS DISTINCT FROM
       (OLD.id,OLD.type,OLD."firmId",OLD."clientId",OLD."engagementId")
    OR NOT EXISTS (SELECT FROM public."FinancialPackageBuild" WHERE "operationId" = OLD.id)
    OR (NEW.state = 'COMPLETED') <> (package_id IS NOT NULL)
    OR (NEW.state = 'COMPLETED' AND NEW.result IS DISTINCT FROM jsonb_build_object('id',package_id,'calculationHash',digest))
    OR (NEW.state <> 'COMPLETED' AND NEW.result IS NOT NULL)
  THEN RAISE EXCEPTION 'Invalid package transition' USING ERRCODE = '23514'; END IF;
  INSERT INTO public."AuditEvent" (id,"engagementId","actorKind",action,"correlationId","resourceType","resourceId","resourceVersion",payload)
    VALUES (gen_random_uuid(),NEW."engagementId",'SERVICE','PACKAGE_BUILD_' || NEW.state,NEW.id::text,'FinancialPackageBuild',NEW.id::text,1,
      jsonb_build_object('id',package_id,'calculationHash',digest,'errorCode',NEW."errorCode"));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retain_package_outcome() FROM PUBLIC;
CREATE TRIGGER protect_package_result AFTER UPDATE ON background_operations
  FOR EACH ROW WHEN (OLD.type = 'BuildFinancialPackage.v1' OR NEW.type = 'BuildFinancialPackage.v1')
  EXECUTE FUNCTION retain_package_outcome();

CREATE FUNCTION require_package_completion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM background_operations WHERE id = NEW."operationId" AND state = 'COMPLETED'
    AND result->>'id' = NEW.id::text AND result->>'calculationHash' = NEW."calculationHash")
  THEN RAISE EXCEPTION 'Uncommitted package result' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER completed_package AFTER INSERT ON "FinancialPackage" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION require_package_completion();
COMMIT;
