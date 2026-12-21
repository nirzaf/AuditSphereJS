-- Load only billings linked to the selected engagement page. Retain the whole invoice total for allocations/credits.
-- @param {String} $1:firmId
-- @param {String} $2:engagementIds Comma-separated non-empty, authorized UUIDs.
WITH sources AS (
  SELECT t.id, 'TIME' AS kind, t."engagementId" FROM "PracticeTimeEntry" t
  WHERE t."firmId" = $1::uuid AND t."engagementId" = ANY(string_to_array($2::text, ',')::uuid[])
  UNION ALL
  SELECT m.id, 'FEE_MILESTONE', a."engagementId" FROM "FeeMilestone" m
  JOIN "EngagementFeeAgreement" a ON a."firmId" = m."firmId" AND a.id = m."agreementId"
  WHERE m."firmId" = $1::uuid AND a."engagementId" = ANY(string_to_array($2::text, ',')::uuid[])
)
SELECT s."engagementId", i.id AS "invoiceId", i."billingAccountId", i.currency, i.total, l."lineTotal"
FROM sources s
JOIN "BillingInvoiceLine" l ON l."firmId" = $1::uuid AND l."sourceId" = s.id AND l."sourceKind" = s.kind
JOIN "BillingInvoice" i ON i."firmId" = l."firmId" AND i.id = l."invoiceId"
WHERE i.status IN ('POSTED', 'SENT') AND i."postedAt" IS NOT NULL
