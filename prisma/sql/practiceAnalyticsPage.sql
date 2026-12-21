-- Match the source's eligible engagement union before paging. Approved native no-charge time also counts in this app.
-- @param {String} $1:firmId
-- @param {String} $2:fromDate Inclusive ISO work day.
-- @param {String} $3:toDate Inclusive ISO work day.
-- @param {String} $4:afterId Empty for the first page.
-- @param {Int} $5:take Includes the look-ahead row.
WITH posted_sources AS (
  SELECT l."sourceKind", l."sourceId"
  FROM "BillingInvoice" i
  JOIN "BillingInvoiceLine" l ON l."firmId" = i."firmId" AND l."invoiceId" = i.id
  WHERE i."firmId" = $1::uuid AND i.status IN ('POSTED', 'SENT') AND i."postedAt" IS NOT NULL
    AND l."sourceKind" IN ('TIME', 'FEE_MILESTONE') AND l."sourceId" IS NOT NULL
), eligible AS (
  SELECT t."engagementId" FROM "PracticeTimeEntry" t
    WHERE t."firmId" = $1::uuid AND t."workDate" BETWEEN $2::date AND $3::date
      AND NOT EXISTS (SELECT 1 FROM "PracticeTimeEntryCorrection" c WHERE c."firmId" = t."firmId" AND c."originalEntryId" = t.id)
  UNION
  SELECT n."engagementId" FROM "NativePracticeTimeCurrent" n
    WHERE n."firmId" = $1::uuid AND n.status = 'APPROVED' AND n."workDate" BETWEEN $2::date AND $3::date
  UNION
  SELECT a."engagementId" FROM "EngagementFeeAgreement" a WHERE a."firmId" = $1::uuid AND a."engagementId" IS NOT NULL
  UNION
  SELECT t."engagementId" FROM posted_sources p
    JOIN "PracticeTimeEntry" t ON t."firmId" = $1::uuid AND t.id = p."sourceId"
    WHERE p."sourceKind" = 'TIME'
  UNION
  SELECT a."engagementId" FROM posted_sources p
    JOIN "FeeMilestone" m ON m."firmId" = $1::uuid AND m.id = p."sourceId"
    JOIN "EngagementFeeAgreement" a ON a."firmId" = m."firmId" AND a.id = m."agreementId"
    WHERE p."sourceKind" = 'FEE_MILESTONE' AND a."engagementId" IS NOT NULL
)
SELECT e.id FROM "Engagement" e JOIN eligible c ON c."engagementId" = e.id
WHERE e."firmId" = $1::uuid AND (NULLIF($4::text, '') IS NULL OR e.id > NULLIF($4::text, '')::uuid)
ORDER BY e.id
LIMIT $5::int
