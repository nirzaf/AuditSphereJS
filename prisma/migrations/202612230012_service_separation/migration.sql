BEGIN;

-- R23-D03: an audit client may also buy only routine accounts preparation, from a separate team, and only after the
-- audit's Engagement Partner approves independence. Each decision is a new version; earlier versions are retained.
CREATE TABLE "ServiceIndependenceApproval" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "auditEngagementId" uuid NOT NULL,
  "serviceEngagementId" uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  "requestKey" uuid NOT NULL UNIQUE CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  approved boolean NOT NULL,
  "routineOnly" boolean NOT NULL,
  "publicInterestId" uuid NOT NULL,
  rationale text NOT NULL CHECK (length(btrim(rationale)) >= 10 AND length(rationale) <= 4000),
  "decidedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "decidedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("auditEngagementId", "serviceEngagementId", version),
  CHECK ("auditEngagementId" <> "serviceEngagementId"),
  CHECK (NOT approved OR "routineOnly"),
  FOREIGN KEY ("firmId", "clientId", "auditEngagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "serviceEngagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "publicInterestId") REFERENCES "ClientPublicInterestClassification"("firmId", "clientId", id) ON DELETE RESTRICT
);
CREATE INDEX "ServiceIndependenceApproval_service_idx" ON "ServiceIndependenceApproval"("firmId", "clientId", "serviceEngagementId");
CREATE TRIGGER retain_service_independence BEFORE UPDATE OR DELETE OR TRUNCATE ON "ServiceIndependenceApproval"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

-- Each engagement records the edition of the standards it follows. The database sets it from the service and the period,
-- so no caller can choose another. ISA 240 (Revised) and ISA 570 (Revised 2024) apply to periods beginning on or after
-- 15 December 2026. A service outside the four launch services has no edition.
CREATE FUNCTION public.engagement_standards_edition(route text, period_start date) RETURNS varchar(32)
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT CASE route
    WHEN 'FinancialStatementAudit' THEN CASE WHEN period_start >= DATE '2026-12-15' THEN 'ISA_2024_REVISIONS'
      WHEN period_start < DATE '2026-12-15' THEN 'ISA_BEFORE_2024_REVISIONS' END
    WHEN 'AgreedUponProcedures' THEN 'ISRS_4400_REVISED'
    WHEN 'InternalAudit' THEN 'IIA_GLOBAL_2024'
    WHEN 'AccountsPreparation' THEN 'ISRS_4410_REVISED'
  END;
$$;
ALTER TABLE "Engagement" ADD COLUMN "standardsEdition" varchar(32);
UPDATE "Engagement" SET "standardsEdition" = public.engagement_standards_edition("serviceRoute", "periodStart");
CREATE FUNCTION public.set_engagement_standards_edition() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."serviceRoute", NEW."periodStart") IS NOT DISTINCT FROM (OLD."serviceRoute", OLD."periodStart") THEN
    NEW."standardsEdition" := OLD."standardsEdition";
  ELSE
    NEW."standardsEdition" := public.engagement_standards_edition(NEW."serviceRoute", NEW."periodStart");
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER set_engagement_standards_edition BEFORE INSERT OR UPDATE ON "Engagement"
  FOR EACH ROW EXECUTE FUNCTION public.set_engagement_standards_edition();

-- Fresh databases migrate before db:roles. Keep the upgrade grants for roles
-- already provisioned; db:roles applies exactly the same grants later.
DO $service_independence_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "ServiceIndependenceApproval" TO auditsphere_api;
  END IF;
END;
$service_independence_grants$;

COMMIT;
