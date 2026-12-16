-- Statutory milestone plans (source EngagementMilestonePlan and StatutoryMilestoneService, docs/parity D-P47). A plan
-- records operational dates relative to an explicitly entered statutory filing cutoff; no jurisdictional deadline is
-- assumed. Each save adds the next revision and every revision is retained, so the current plan is the highest one.
CREATE TABLE "EngagementMilestonePlan" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "periodEnd" DATE NOT NULL,
  "statutoryFilingCutoff" DATE NOT NULL,
  "fieldworkStartDate" DATE NOT NULL,
  "draftReportDate" DATE NOT NULL,
  "finalReportDate" DATE NOT NULL,
  "archiveDeadlineDate" DATE NOT NULL,
  "adjustmentReason" VARCHAR(1000),
  "warningOverrideReason" VARCHAR(1000),
  "warnings" JSONB NOT NULL,
  "revision" BIGINT NOT NULL,
  "scheduledByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "scheduledAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "EngagementMilestonePlan_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "EngagementMilestonePlan_revision_key" UNIQUE ("firmId", "engagementId", "revision"),
  CONSTRAINT "EngagementMilestonePlan_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "EngagementMilestonePlan_dates_check" CHECK (
    "statutoryFilingCutoff" > "periodEnd" AND "fieldworkStartDate" >= "periodEnd" AND
    "statutoryFilingCutoff" >= "finalReportDate" AND "finalReportDate" >= "draftReportDate" AND
    "draftReportDate" >= "fieldworkStartDate" AND "archiveDeadlineDate" = "finalReportDate" + 60 AND
    "revision" BETWEEN 1 AND 9007199254740991 AND jsonb_typeof("warnings") = 'array' AND
    ("adjustmentReason" IS NULL OR length(trim("adjustmentReason")) BETWEEN 1 AND 1000) AND
    ("warningOverrideReason" IS NULL OR length(trim("warningOverrideReason")) BETWEEN 1 AND 1000))
);

-- Plan revisions are retained: a revision is never changed or deleted, and each one follows the latest.
CREATE FUNCTION engagement_milestone_plan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'statutory milestone plan revisions are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."revision" <> COALESCE((SELECT max(p."revision") FROM "EngagementMilestonePlan" p
       WHERE p."firmId" = NEW."firmId" AND p."engagementId" = NEW."engagementId"), 0) + 1 THEN
    RAISE EXCEPTION 'statutory milestone plan revision must follow the latest' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EngagementMilestonePlan_guard" BEFORE INSERT OR UPDATE OR DELETE ON "EngagementMilestonePlan"
  FOR EACH ROW EXECUTE FUNCTION engagement_milestone_plan_guard();
