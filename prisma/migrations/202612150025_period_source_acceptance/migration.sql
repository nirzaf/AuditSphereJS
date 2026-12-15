-- Each decision identifies an immutable, validated split. The accepted source in an
-- accounting context is the latest receipt, never a mutable pointer on the rows.
CREATE TABLE "PeriodSourceDecision" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "datasetId" uuid NOT NULL UNIQUE REFERENCES "PeriodDataset"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "periodId" uuid NOT NULL,
  currency char(3) NOT NULL,
  entity varchar(32) NOT NULL,
  "sourceIdentityHash" char(64) NOT NULL CHECK ("sourceIdentityHash" ~ '^[0-9a-f]{64}$'),
  "reviewRevision" char(64) NOT NULL CHECK ("reviewRevision" ~ '^[0-9a-f]{64}$'),
  "evidenceReference" varchar(2000) NOT NULL CHECK (length(btrim("evidenceReference")) > 0),
  "acceptedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  generation bigint NOT NULL CHECK (generation > 0),
  "createdAt" timestamptz(6) NOT NULL,
  CONSTRAINT period_source_decision_generation UNIQUE ("firmId","clientId",generation)
);
CREATE INDEX period_source_selection_idx ON "PeriodSourceDecision"
  ("firmId","clientId","engagementId","periodId",currency,entity,generation);

CREATE FUNCTION check_period_source_decision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "PeriodDataset" d
    JOIN "ClientReportingPeriod" p ON d."periodId" = p.id
    JOIN background_operations o ON d."operationId" = o.id
    JOIN "Engagement" e ON d."engagementId" = e.id
    JOIN "Client" c ON d."clientId" = c.id
    WHERE (d.id,d."firmId",d."clientId",d."engagementId",d."periodId",d.currency,d."normalizedDatasetDigest") =
          (NEW."datasetId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."periodId",NEW.currency,NEW."sourceIdentityHash")
      AND d."importedByUserId" <> NEW."acceptedByUserId" AND d."importState" = 'SEALED'
      AND p.status IN ('DRAFT','ACTIVE') AND c.status <> 'ARCHIVED'
      AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION')
      AND NOT EXISTS (SELECT 1 FROM "EngagementHold" WHERE "engagementId" = e.id AND "releasedAt" IS NULL)
      AND o.state = 'COMPLETED' AND o.type = 'ValidateTrialBalance.v1'
      AND o.result->>'validationStatus' = 'Accepted' AND o.result->'balanced' = 'true'::jsonb
      AND o.result->>'datasetId' = d.id::text AND o.result->>'revision' = d.revision::text
      AND EXISTS (SELECT 1 FROM "PeriodDatasetRow" r WHERE r."datasetId" = d.id AND r.entity = NEW.entity)
  ) THEN
    RAISE EXCEPTION 'Independent acceptance requires an open, validated and balanced source' USING ERRCODE = '23514';
  END IF;
  IF NEW.generation <> 1 + COALESCE((SELECT max(generation) FROM "PeriodSourceDecision"
        WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"), 0) THEN
    RAISE EXCEPTION 'Stale accounting generation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER period_source_gate BEFORE INSERT ON "PeriodSourceDecision"
  FOR EACH ROW EXECUTE FUNCTION check_period_source_decision();
CREATE TRIGGER period_source_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "PeriodSourceDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
