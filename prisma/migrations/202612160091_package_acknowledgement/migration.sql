BEGIN;
ALTER TABLE "PackageDecision"
  ALTER COLUMN "compositionId" DROP NOT NULL,
  ADD COLUMN "textRenderId" uuid REFERENCES "PackageTextRender"(id) ON DELETE RESTRICT,
  ADD CONSTRAINT package_decision_target CHECK (
    num_nonnulls("compositionId","textRenderId") = 1 AND
    ("textRenderId" IS NULL OR ("portalMembershipId" IS NOT NULL AND stage = 'MANAGEMENT_APPROVAL' AND "evidenceMode" = 'SIGNED_IN')));

CREATE OR REPLACE FUNCTION guard_package_decision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (NEW."compositionId" IS NOT NULL AND NOT EXISTS (
      SELECT FROM "StatementComposition" c JOIN "StatementPin" p ON p.id = c."pinId"
      WHERE c.id = NEW."compositionId" AND p."packageId" = NEW."packageId"))
    OR (NEW."textRenderId" IS NOT NULL AND (NOT EXISTS (
      SELECT FROM "PackageTextRender" t WHERE t.id = NEW."textRenderId" AND t."packageId" = NEW."packageId"
        AND t.version = 'financial-package-text.v1' AND t.state = 'COMPLETED')
      OR EXISTS (SELECT FROM "StatementComposition" c JOIN "StatementPin" p ON p.id = c."pinId"
        WHERE p."packageId" = NEW."packageId")))
    OR NEW.sequence <> 1 + coalesce((SELECT max(sequence) FROM "PackageDecision" WHERE "packageId" = NEW."packageId"),0)
    OR NEW."previousId" IS DISTINCT FROM (SELECT id FROM "PackageDecision" WHERE "packageId" = NEW."packageId"
      AND "compositionId" IS NOT DISTINCT FROM NEW."compositionId" ORDER BY sequence DESC LIMIT 1)
    OR (NEW."evidenceMode" = 'SIGNED_IN' AND EXISTS (SELECT FROM "PackageDecision"
      WHERE "packageId" = NEW."packageId" AND "actorId" = NEW."actorId" AND stage <> NEW.stage
      AND decision = 'APPROVED' AND "evidenceMode" = 'SIGNED_IN'))
  THEN RAISE EXCEPTION 'Invalid package decision chain' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
COMMIT;
