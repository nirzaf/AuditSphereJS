BEGIN;
-- CreateTable
CREATE TABLE "ClientLedgerDecision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "sourceIdentityHash" CHAR(64) NOT NULL,
    "reviewRevision" CHAR(64) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "acceptedByUserId" UUID NOT NULL,
    "generation" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ClientLedgerDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerDecision_batchId_key" ON "ClientLedgerDecision"("batchId");

-- CreateIndex
CREATE INDEX "client_gl_selection" ON "ClientLedgerDecision"("firmId", "clientId", "engagementId", "periodId", "generation");

-- CreateIndex
CREATE UNIQUE INDEX "client_gl_decision_generation" ON "ClientLedgerDecision"("firmId", "clientId", "generation");

-- AddForeignKey
ALTER TABLE "ClientLedgerDecision" ADD CONSTRAINT "ClientLedgerDecision_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClientLedgerBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerDecision" ADD CONSTRAINT "ClientLedgerDecision_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClientLedgerDecision" ADD CONSTRAINT client_gl_decision_shape CHECK (
  "sourceIdentityHash" ~ '^[0-9a-f]{64}$' AND "reviewRevision" ~ '^[0-9a-f]{64}$'
  AND length(btrim("evidenceReference")) > 0 AND generation > 0
);

CREATE FUNCTION check_client_gl_decision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ClientLedgerBatch" b
    JOIN "ClientReportingPeriod" p ON p.id = b."periodId"
    JOIN "Engagement" e ON e.id = b."engagementId"
    JOIN "Client" c ON c.id = b."clientId"
    WHERE (b.id,b."firmId",b."clientId",b."engagementId",b."periodId",b."normalizedDatasetDigest") =
          (NEW."batchId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."periodId",NEW."sourceIdentityHash")
      AND b."importedByUserId" <> NEW."acceptedByUserId" AND b."importState" = 'SEALED'
      AND p.status IN ('DRAFT','ACTIVE') AND c.status <> 'ARCHIVED'
      AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION')
      AND NOT EXISTS (SELECT 1 FROM "EngagementHold" WHERE "engagementId" = e.id AND "releasedAt" IS NULL)
  ) THEN RAISE EXCEPTION 'Invalid or non-independent GL decision' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validate_client_gl_decision BEFORE INSERT ON "ClientLedgerDecision"
  FOR EACH ROW EXECUTE FUNCTION check_client_gl_decision();
CREATE TRIGGER retain_client_gl_decision BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
