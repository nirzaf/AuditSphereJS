-- One page of the scoped deadline calendar (source PortfolioQuery.DeadlinesAsync): open, unheld workflow task due dates
-- and the current milestone plan's dates for the visible engagements, ordered by date, kind and source.
-- @param {String} $1:firmId
-- @param {Boolean} $2:firmWide Every engagement in the firm is visible.
-- @param {String} $3:clientIds Comma-separated client ids whose engagements are visible; empty for none.
-- @param {String} $4:engagementIds Comma-separated visible engagement ids; empty for none.
-- @param {String} $5:timing all, overdue or upcoming.
-- @param {String} $6:today The UTC date, yyyy-MM-dd.
-- @param {String} $7:through The last date of the window, yyyy-MM-dd.
-- @param {Int} $8:skip
-- @param {Int} $9:take
WITH visible AS (
  SELECT e.id, e."clientId" FROM "Engagement" e
  WHERE e."firmId" = $1::uuid AND ($2::boolean OR e."clientId" = ANY(string_to_array($3::text, ',')::uuid[]) OR
    e.id = ANY(string_to_array($4::text, ',')::uuid[]))
), plans AS (
  SELECT p.* FROM "EngagementMilestonePlan" p JOIN visible v ON v.id = p."engagementId" AND v."clientId" = p."clientId"
  WHERE p."firmId" = $1::uuid AND NOT EXISTS (SELECT 1 FROM "EngagementMilestonePlan" l WHERE l."firmId" = p."firmId" AND
    l."clientId" = p."clientId" AND l."engagementId" = p."engagementId" AND l.revision > p.revision)
), entries AS (
  SELECT t.id AS "sourceId", t."engagementId" AS "engagementId", t."clientId" AS "clientId", 0 AS kind, t."dueDate" AS date,
    t."assigneeUserId" AS "staffId", t.title AS "taskTitle"
  FROM "WorkflowTaskBinding" b
  JOIN "WorkTask" t ON t."firmId" = b."firmId" AND t.id = b."workTaskId" AND t."clientId" = b."clientId" AND t."engagementId" = b."engagementId"
  JOIN visible v ON v.id = t."engagementId" AND v."clientId" = t."clientId"
  WHERE b."firmId" = $1::uuid AND b."heldAt" IS NULL AND t.status IN ('OPEN', 'IN_PROGRESS') AND t."dueDate" IS NOT NULL
  UNION ALL SELECT id, "engagementId", "clientId", 1, "fieldworkStartDate", "scheduledByUserId", NULL FROM plans
  UNION ALL SELECT id, "engagementId", "clientId", 2, "draftReportDate", "scheduledByUserId", NULL FROM plans
  UNION ALL SELECT id, "engagementId", "clientId", 3, "finalReportDate", "scheduledByUserId", NULL FROM plans
  UNION ALL SELECT id, "engagementId", "clientId", 4, "statutoryFilingCutoff", "scheduledByUserId", NULL FROM plans
)
SELECT r."sourceId", r."engagementId", r."clientId", r.kind::int AS kind, to_char(r.date, 'YYYY-MM-DD') AS date, r."staffId",
  r."taskTitle", COALESCE(c."legalName", c.name) AS "clientName", e."serviceRoute", e.name AS "engagementName",
  to_char(e."periodStart", 'YYYY-MM-DD') AS "periodStart", to_char(e."periodEnd", 'YYYY-MM-DD') AS "periodEnd"
FROM entries r
JOIN "Engagement" e ON e."firmId" = $1::uuid AND e.id = r."engagementId" AND e."clientId" = r."clientId"
JOIN "Client" c ON c."firmId" = $1::uuid AND c.id = r."clientId"
WHERE CASE $5::text
  WHEN 'overdue' THEN r.date < $6::date
  WHEN 'upcoming' THEN r.date >= $6::date AND r.date <= $7::date
  ELSE r.date <= $7::date END
ORDER BY r.date, r.kind, r."sourceId"
OFFSET $8::int LIMIT $9::int
