BEGIN;

-- Worker visibility stops at daily totals. Match pendingReleaseCutoffs on
-- the current authorization and its exact report. Retain an unknown bucket.
CREATE VIEW public.pending_release_approval_days WITH (security_barrier = true) AS
SELECT approved_day, count(*) AS engagements
FROM (
  SELECT e.id, (min(a."approvedAt") AT TIME ZONE 'UTC')::date AS approved_day
  FROM public."Engagement" e
  LEFT JOIN public."EngagementTransition" t ON t."engagementId" = e.id AND t.version = e.version - 1
    AND t.command = 'AUTHORIZE_FINAL_REPORT' AND t."fromState" = 'PARTNER_APPROVAL' AND t."toState" = e.state
  LEFT JOIN public."AuditReportSignatureApproval" a
    ON (a."firmId", a."clientId", a."engagementId") = (e."firmId", e."clientId", e.id)
   AND a.id::text = t.evidence->>'signatureApprovalId'
   AND a."opinionRecordId"::text = t.evidence->>'opinionRecordId'
   AND a."reportSha256" = t.evidence->>'reportDigest'
   AND a."signedReportSha256" = t.evidence->>'signedReportSha256'
  WHERE e.state = 'DELIVERABLE_RELEASE'
  GROUP BY e.id
) pending
GROUP BY approved_day;

REVOKE ALL ON public.pending_release_approval_days FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT SELECT ON public.pending_release_approval_days TO auditsphere_worker;
  END IF;
END $$;
COMMIT;
