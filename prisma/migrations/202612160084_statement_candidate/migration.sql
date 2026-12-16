BEGIN;
ALTER TABLE "StatementPin"
  ADD COLUMN "predecessorId" uuid REFERENCES "StatementPin"(id) ON DELETE RESTRICT,
  ADD COLUMN "approvalId" uuid REFERENCES "StatementContentReview"(id) ON DELETE RESTRICT,
  ADD CHECK (("predecessorId" IS NULL) = ("approvalId" IS NULL));
ALTER TABLE "StatementArtifact"
  ADD COLUMN "promotedFrom" uuid UNIQUE REFERENCES "StatementPin"(id) ON DELETE RESTRICT,
  ADD CHECK ("promotedFrom" IS NULL OR format = 'pdf');

-- A staged successor is visible only once a verified PDF receipt identifies its predecessor.
CREATE OR REPLACE FUNCTION verify_statement_pin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE draft jsonb := convert_from(NEW.snapshot,'UTF8')::jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT FROM "FinancialPackage" p JOIN "FinancialPackageBuild" b ON b."operationId" = p."operationId"
    JOIN "StatementLayout" l ON l."firmId" = b."firmId" AND l."clientId" = b."clientId"
    JOIN "PackageCashLineage" c ON c."packageId" = p.id
    WHERE p.id = NEW."packageId" AND p."statementSources" IS NOT NULL AND l.id = NEW."layoutId"
      AND l.status = 'PUBLISHED' AND l."layoutHash" = NEW."layoutHash" AND l."frameworkPolicy" = b.request->>'framework'
      AND (SELECT r.decision FROM "PackageCashReview" r WHERE r."packageId" = p.id ORDER BY r.sequence DESC LIMIT 1) = 'APPROVED'
      AND draft @> jsonb_build_object('status',CASE WHEN NEW."predecessorId" IS NULL THEN 'UNAPPROVED_DRAFT' ELSE 'CANDIDATE' END,'canPin',false,'manifest',jsonb_build_object(
        'packageId',p.id,'calculationHash',p."calculationHash",'layoutVersionId',l.id,'layoutHash',l."layoutHash",
        'builderVersion',NEW."builderVersion",'displayPolicy',NEW."displayPolicy",'noteSourceManifestHash',NEW."sourceHash"))
  ) THEN RAISE EXCEPTION 'invalid statement pin evidence'; END IF;
  IF NEW."predecessorId" IS NOT NULL AND NOT EXISTS (
    SELECT FROM "StatementPin" d
    JOIN "StatementArtifact" a ON a."pinId" = d.id AND a.format = 'pdf'
    JOIN "StatementContentReview" r ON r."pinId" = d.id AND r.id = NEW."approvalId"
    WHERE d.id = NEW."predecessorId" AND d."predecessorId" IS NULL AND d."packageId" = NEW."packageId"
      AND d."sourceHash" = NEW."sourceHash" AND d."layoutId" = NEW."layoutId"
      AND d."rendererVersion" = NEW."rendererVersion" AND d."builderVersion" = NEW."builderVersion"
      AND d."displayPolicy" = NEW."displayPolicy" AND r."snapshotHash" = d."snapshotHash"
      AND r.decision = 'APPROVED' AND r."actorId" <> d."actorId"
      AND NOT EXISTS (SELECT FROM "StatementContentReview" x WHERE x."pinId" = d.id AND x.sequence > r.sequence)
      AND (draft - 'status' - 'checks' - 'warnings') =
        (convert_from(d.snapshot,'UTF8')::jsonb - 'status' - 'checks' - 'warnings')
      AND jsonb_array_length(draft->'checks') > 0
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(draft->'checks') c WHERE c->'passed' IS DISTINCT FROM 'true'::jsonb)
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(convert_from(d.snapshot,'UTF8')::jsonb->'checks') c
        WHERE c->>'code' NOT IN ('NOTE_CONTENT','EQUITY_SOURCE_LINEAGE') AND c->'passed' IS DISTINCT FROM 'true'::jsonb)
  ) THEN RAISE EXCEPTION 'Invalid candidate evidence'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION validate_statement_content_review() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE prior "StatementContentReview"%ROWTYPE;
BEGIN
  SELECT * INTO prior FROM "StatementContentReview" WHERE "pinId" = NEW."pinId" ORDER BY sequence DESC LIMIT 1;
  IF prior.id IS DISTINCT FROM NEW."previousId" OR NEW.sequence <> coalesce(prior.sequence,0) + 1 OR NOT EXISTS (
    SELECT FROM "StatementPin" p WHERE p.id = NEW."pinId" AND p."predecessorId" IS NULL AND p."actorId" <> NEW."actorId"
      AND p."snapshotHash" = NEW."snapshotHash"
      AND (SELECT r.decision FROM "PackageCashReview" r WHERE r."packageId" = p."packageId"
        ORDER BY r.sequence DESC LIMIT 1) = 'APPROVED'
  ) THEN RAISE EXCEPTION 'Invalid independent statement content review' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_statement_artifact() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "StatementRender" WHERE id = NEW."renderId" AND "pinId" = NEW."pinId"
    AND format = NEW.format AND state = 'COMPLETED') THEN RAISE EXCEPTION 'Unverified statement artifact'; END IF;
  IF NOT EXISTS (
    SELECT FROM "StatementPin" p WHERE p.id = NEW."pinId" AND (
      (p."predecessorId" IS NULL AND NEW."promotedFrom" IS NULL) OR
      (p."predecessorId" = NEW."promotedFrom" AND NEW.format = 'pdf'
        AND p."approvalId" = (SELECT id FROM "StatementContentReview" WHERE "pinId" = p."predecessorId" ORDER BY sequence DESC LIMIT 1)
        AND (SELECT decision FROM "PackageCashReview" WHERE "packageId" = p."packageId" ORDER BY sequence DESC LIMIT 1) = 'APPROVED') OR
      (NEW.format <> 'pdf' AND NEW."promotedFrom" IS NULL AND EXISTS (
        SELECT FROM "StatementArtifact" a WHERE a."pinId" = p.id AND a."promotedFrom" = p."predecessorId"))
    )
  ) THEN RAISE EXCEPTION 'Invalid promotion receipt'; END IF;
  RETURN NEW;
END $$;
COMMIT;
