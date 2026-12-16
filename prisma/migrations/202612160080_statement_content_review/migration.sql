BEGIN;
CREATE TABLE "StatementContentReview" (
  id uuid PRIMARY KEY,
  "pinId" uuid NOT NULL REFERENCES "StatementPin"(id) ON DELETE RESTRICT,
  sequence integer NOT NULL CHECK (sequence > 0),
  "previousId" uuid,
  "snapshotHash" char(64) NOT NULL,
  decision varchar(10) NOT NULL CHECK (decision IN ('APPROVED','RETURNED')),
  reason varchar(2000) NOT NULL CHECK (decision <> 'RETURNED' OR reason ~ '[^[:space:]]'),
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "reviewedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "requestId" uuid NOT NULL CHECK ("requestId" <> '00000000-0000-0000-0000-000000000000'),
  "requestHash" char(64) NOT NULL CHECK ("requestHash" ~ '^[a-f0-9]{64}$'),
  UNIQUE ("pinId", sequence),
  UNIQUE ("pinId", "requestId")
);

CREATE FUNCTION validate_statement_content_review() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE prior "StatementContentReview"%ROWTYPE;
BEGIN
  SELECT * INTO prior FROM "StatementContentReview" WHERE "pinId" = NEW."pinId" ORDER BY sequence DESC LIMIT 1;
  IF prior.id IS DISTINCT FROM NEW."previousId" OR NEW.sequence <> coalesce(prior.sequence,0) + 1 OR NOT EXISTS (
    SELECT FROM "StatementPin" p WHERE p.id = NEW."pinId" AND p."actorId" <> NEW."actorId"
      AND p."snapshotHash" = NEW."snapshotHash"
      AND (SELECT r.decision FROM "PackageCashReview" r WHERE r."packageId" = p."packageId"
        ORDER BY r.sequence DESC LIMIT 1) = 'APPROVED'
  ) THEN RAISE EXCEPTION 'Invalid independent statement content review' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_statement_content_review BEFORE INSERT ON "StatementContentReview"
  FOR EACH ROW EXECUTE FUNCTION validate_statement_content_review();
CREATE TRIGGER retain_statement_content_review BEFORE UPDATE OR DELETE OR TRUNCATE ON "StatementContentReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
