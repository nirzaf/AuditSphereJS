BEGIN;
CREATE TABLE "PackageDecision" (
  id uuid PRIMARY KEY,
  "packageId" uuid NOT NULL REFERENCES "FinancialPackage"(id) ON DELETE RESTRICT,
  "compositionId" uuid NOT NULL REFERENCES "StatementComposition"(id) ON DELETE RESTRICT,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "requestId" uuid NOT NULL,
  "requestHash" char(64) NOT NULL CHECK ("requestHash" ~ '^[a-f0-9]{64}$'),
  "previousId" uuid REFERENCES "PackageDecision"(id) ON DELETE RESTRICT,
  sequence integer NOT NULL CHECK (sequence > 0),
  stage varchar(24) NOT NULL CHECK (stage IN ('MANAGEMENT_APPROVAL','ACCOUNTING_REVIEW','PARTNER_APPROVAL')),
  decision varchar(24) NOT NULL CHECK (decision IN ('APPROVED','CHANGES_REQUIRED','REJECTED')),
  "evidenceMode" varchar(12) NOT NULL CHECK ("evidenceMode" IN ('OFFLINE','SIGNED_IN') AND
    ("evidenceMode" <> 'OFFLINE' OR stage = 'MANAGEMENT_APPROVAL')),
  "evidenceReference" varchar(2000) NOT NULL CHECK (btrim("evidenceReference") <> ''),
  comment varchar(4000) NOT NULL,
  "decidedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("packageId", sequence), UNIQUE ("packageId","requestId")
);
CREATE INDEX "PackageDecision_compositionId_sequence_idx" ON "PackageDecision"("compositionId",sequence);
CREATE FUNCTION guard_package_decision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "StatementComposition" c JOIN "StatementPin" p ON p.id = c."pinId"
    WHERE c.id = NEW."compositionId" AND p."packageId" = NEW."packageId")
    OR NEW.sequence <> 1 + coalesce((SELECT max(sequence) FROM "PackageDecision" WHERE "packageId" = NEW."packageId"),0)
    OR NEW."previousId" IS DISTINCT FROM (SELECT id FROM "PackageDecision" WHERE "compositionId" = NEW."compositionId" ORDER BY sequence DESC LIMIT 1)
    OR (NEW."evidenceMode" = 'SIGNED_IN' AND EXISTS (SELECT FROM "PackageDecision"
      WHERE "packageId" = NEW."packageId" AND "actorId" = NEW."actorId" AND stage <> NEW.stage
      AND decision = 'APPROVED' AND "evidenceMode" = 'SIGNED_IN'))
  THEN RAISE EXCEPTION 'Invalid package decision chain' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_package_decision BEFORE INSERT ON "PackageDecision" FOR EACH ROW EXECUTE FUNCTION guard_package_decision();
CREATE TRIGGER retain_package_decision BEFORE UPDATE OR DELETE OR TRUNCATE ON "PackageDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
