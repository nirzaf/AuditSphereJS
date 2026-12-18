BEGIN;

-- Revision 2.3 M2-03: the engagement Partner records whether an engagement quality
-- review is required, why, and the eligible independent reviewer. Each change is a
-- new version; earlier decisions are retained.
CREATE TABLE "AuditEqrApplicability" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  "requestKey" uuid NOT NULL UNIQUE CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  required boolean NOT NULL,
  rationale text NOT NULL CHECK (length(btrim(rationale)) >= 10 AND length(rationale) <= 4000),
  "reviewerUserId" uuid REFERENCES "User"(id) ON DELETE RESTRICT,
  "decidedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "decidedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("engagementId", version),
  CHECK (required = ("reviewerUserId" IS NOT NULL)),
  CHECK ("reviewerUserId" IS NULL OR "reviewerUserId" <> "decidedByUserId"),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditEqrApplicability_firmId_clientId_engagementId_version_idx"
  ON "AuditEqrApplicability"("firmId", "clientId", "engagementId", version);

CREATE TRIGGER retain_audit_eqr_applicability BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditEqrApplicability"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

-- Fresh databases migrate before db:roles. Keep the upgrade grants for roles
-- already provisioned; db:roles applies exactly the same grants later.
DO $eqr_applicability_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "AuditEqrApplicability" TO auditsphere_api;
  END IF;
END;
$eqr_applicability_grants$;

COMMIT;
