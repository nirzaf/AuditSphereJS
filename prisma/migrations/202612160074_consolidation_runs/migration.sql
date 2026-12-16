BEGIN;
-- CreateTable
CREATE TABLE "ConsolidationRun" (
    "id" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "runHash" CHAR(64) NOT NULL,
    "inputManifest" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "signedTotal" DECIMAL(22,6) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsolidationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RunApproval" (
    "runId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RunApproval_pkey" PRIMARY KEY ("runId")
);

-- CreateIndex
CREATE INDEX "ConsolidationRun_scopeId_createdAt_id_idx" ON "ConsolidationRun"("scopeId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationRun_scopeId_runHash_key" ON "ConsolidationRun"("scopeId", "runHash");

-- AddForeignKey
ALTER TABLE "ConsolidationRun" ADD CONSTRAINT "ConsolidationRun_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationRun" ADD CONSTRAINT "ConsolidationRun_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "ConsolidationScope"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RunApproval" ADD CONSTRAINT "RunApproval_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ConsolidationRun"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RunApproval" ADD CONSTRAINT "RunApproval_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ConsolidationRun" ADD CHECK ("signedTotal" = 0 AND jsonb_typeof(lines) = 'array'
  AND jsonb_array_length(lines) > 0 AND "runHash" = encode(sha256(convert_to("inputManifest", 'UTF8')), 'hex'));

CREATE FUNCTION validate_consolidation_run() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
BEGIN
  IF TG_TABLE_NAME = 'RunApproval' THEN
    SELECT "scopeId" INTO sid FROM "ConsolidationRun" WHERE id = NEW."runId" AND "createdByUserId" <> NEW."actorId";
    IF sid IS NULL THEN RAISE EXCEPTION 'Independent run approval required'; END IF;
  ELSE
    sid := NEW."scopeId";
    IF EXISTS (SELECT FROM jsonb_array_elements(NEW.lines) l WHERE
      coalesce(l->>'amount','') !~ '^-?[0-9]{1,13}[.][0-9]{6}$' OR coalesce(btrim(l->>'taxonomyCode'),'') = '')
      OR (SELECT sum((l->>'amount')::numeric) FROM jsonb_array_elements(NEW.lines) l) <> 0
      THEN RAISE EXCEPTION 'Unbalanced run'; END IF;
  END IF;
  PERFORM lock_current_perimeter(sid);
  IF NOT EXISTS (SELECT FROM "PerimeterApproval" WHERE "scopeId" = sid)
    OR EXISTS (SELECT FROM "IntercompanyMatch" m WHERE m."scopeId" = sid AND m."matchMode" = 'GROUPED'
      AND NOT EXISTS (SELECT FROM "MatchApproval" a WHERE a."matchId" = m.id))
    THEN RAISE EXCEPTION 'Run requires approved perimeter and complete matching'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_run BEFORE INSERT ON "ConsolidationRun" FOR EACH ROW EXECUTE FUNCTION validate_consolidation_run();
CREATE TRIGGER check_run_review BEFORE INSERT ON "RunApproval" FOR EACH ROW EXECUTE FUNCTION validate_consolidation_run();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ConsolidationRun" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RunApproval" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
