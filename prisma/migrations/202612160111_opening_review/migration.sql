BEGIN;
CREATE TABLE "ClientOpeningReview" (
  id uuid PRIMARY KEY,
  "bridgeId" uuid NOT NULL REFERENCES "ClientOpeningBridge"(id) ON DELETE RESTRICT,
  "priorPeriodId" uuid NOT NULL,
  "priorRevision" bigint NOT NULL,
  "reviewerId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "evidenceHash" char(64) NOT NULL CHECK ("evidenceHash" ~ '^[a-f0-9]{64}$'),
  reason varchar(2000) NOT NULL CHECK (btrim(reason) <> ''),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("bridgeId","priorRevision"),
  FOREIGN KEY ("priorPeriodId","priorRevision") REFERENCES "ClientPeriodDecision"("periodId",revision) ON DELETE RESTRICT
);
CREATE FUNCTION guard_opening_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM "ClientOpeningBridge" b
    JOIN "ClientReportingPeriod" p ON p.id = b."periodId"
    JOIN "ClientReportingPeriod" prior ON prior.id = b."priorPeriodId"
    WHERE b.id = NEW."bridgeId" AND b."actorId" <> NEW."reviewerId" AND b.residual = 0
      AND p.status = 'DRAFT' AND p."priorPeriodId" = prior.id AND prior.id = NEW."priorPeriodId"
      AND prior.status = 'CLOSED' AND prior.revision = NEW."priorRevision"
      AND EXISTS (
        SELECT FROM "AuditEvent" a JOIN "Engagement" e ON e.id = a."engagementId"
        WHERE e."firmId" = b."firmId" AND e."clientId" = b."clientId"
          AND a."actorId" = NEW."reviewerId" AND a.action = 'CLIENT_OPENING_REVIEW'
          AND a.payload = jsonb_build_object('bridgeId', b.id, 'reviewId', NEW.id,
            'priorRevision', NEW."priorRevision"::text, 'evidenceHash', NEW."evidenceHash")
      )
    FOR SHARE OF p, prior
  ) THEN RAISE EXCEPTION 'Current independent audited opening review required' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER opening_review_check BEFORE INSERT ON "ClientOpeningReview" FOR EACH ROW EXECUTE FUNCTION guard_opening_review();
CREATE TRIGGER opening_review_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientOpeningReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
