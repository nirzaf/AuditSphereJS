-- R23-D02: the report date and the signature date are separate records in Doha time (UTC+3, no
-- daylight saving). Approvals recorded before this change keep a null report date and their
-- original signature clock. NOT VALID applies the rule to every new row without rewriting history.
ALTER TABLE "AuditReportSignatureApproval" ADD COLUMN "reportDate" date;
ALTER TABLE "AuditReportSignatureApproval" ADD CONSTRAINT "AuditReportSignatureApproval_report_date_recorded"
  CHECK ("reportDate" IS NOT NULL AND "reportDate" <= ("approvedAt" AT TIME ZONE 'Asia/Qatar')::date) NOT VALID;

-- Daily totals for the worker monitor now start from the earlier of the two Doha dates.
-- Older approvals keep their UTC signature day.
CREATE OR REPLACE VIEW public.pending_release_approval_days WITH (security_barrier = true) AS
SELECT approved_day, count(*) AS engagements
FROM (
  SELECT e.id, min(CASE WHEN a."reportDate" IS NULL THEN (a."approvedAt" AT TIME ZONE 'UTC')::date
    ELSE least(a."reportDate", (a."approvedAt" AT TIME ZONE 'Asia/Qatar')::date) END) AS approved_day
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

-- Files are kept for ten years and nothing is deleted automatically. No database login may delete an
-- engagement or its documents; a disposal is a separate written Partner decision outside this system.
CREATE FUNCTION retain_engagement_file() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Engagement files are retained: % on % is not permitted', TG_OP, TG_TABLE_NAME USING ERRCODE = '23514';
END $$;
CREATE TRIGGER retain_engagement_file BEFORE DELETE OR TRUNCATE ON "Engagement"
  FOR EACH STATEMENT EXECUTE FUNCTION retain_engagement_file();
CREATE TRIGGER retain_engagement_file BEFORE DELETE OR TRUNCATE ON "Document"
  FOR EACH STATEMENT EXECUTE FUNCTION retain_engagement_file();
