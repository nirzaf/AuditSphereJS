BEGIN;
CREATE TABLE "RetainedProcedureDefinition" (
  "procedureId" UUID PRIMARY KEY REFERENCES "RetainedAuditProcedure"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  "effectiveTitle" TEXT NOT NULL CHECK (length(trim("effectiveTitle")) > 0),
  "effectiveWording" TEXT NOT NULL CHECK (length(trim("effectiveWording")) > 0),
  "applicabilityStatus" TEXT NOT NULL CHECK ("applicabilityStatus" IN
    ('PENDING','APPLICABLE','NA_PENDING_REVIEW','NA_APPROVED','NA_UNVERIFIED')),
  "definitionRevision" INTEGER NOT NULL CHECK ("definitionRevision" >= 0),
  "policyGeneration" BIGINT NOT NULL CHECK ("policyGeneration" > 0)
);
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedProcedureDefinition"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

-- Preserve the imported procedure and derive its effective state from committed workpapers.
-- The frozen workpaper is never an independent result or review.
CREATE VIEW "CurrentAuditProcedure" WITH (security_invoker = true) AS
SELECT p.id, p."firmId", p."clientId", p."engagementId", p."procedureCode",
  CASE WHEN submitted.revision IS NOT NULL THEN 'SUBMITTED'
       WHEN p.status = 'PLANNED' AND d."applicabilityStatus" = 'APPLICABLE'
         AND EXISTS (SELECT 1 FROM "RetainedWorkpaper" w JOIN "RetainedWorkpaperContent" c ON c."workpaperId" = w.id
                     WHERE w."procedureId" = p.id) THEN 'IN_PROGRESS'
       ELSE p.status END AS status,
  COALESCE(submitted.revision, p."currentResultRevision"::bigint) AS "currentResultRevision",
  submitted.revision IS NOT NULL AS "workpaperSubmitted"
FROM "RetainedAuditProcedure" p
LEFT JOIN "RetainedProcedureDefinition" d ON d."procedureId" = p.id
LEFT JOIN LATERAL (
  SELECT max((c.submission->>'revision')::bigint) AS revision
  FROM "RetainedWorkpaper" w JOIN "WorkpaperCommand" c ON c."workpaperId" = w.id
  WHERE w."procedureId" = p.id AND c."firmId" = p."firmId" AND c.action = 'SUBMIT'
) submitted ON true;
COMMIT;
