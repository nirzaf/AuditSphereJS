-- Practice workflow reminder rules (source WorkflowReminderRules and WorkflowReminderScheduleWindowLimit, docs/parity
-- D-P29): firm-wide internal reminder policy, drafted by a Partner, independently reviewed and then published. The rule
-- head carries only suspension and worker evaluation state; content lives in revisions sealed after review.
CREATE TABLE "WorkflowReminderRule" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "createdByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "currentPublishedRevisionId" UUID,
  "suspendedAt" TIMESTAMPTZ(6),
  "suspendedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "suspensionReason" VARCHAR(1000),
  "lastEvaluatedAt" TIMESTAMPTZ(6),
  "lastEvaluationCode" VARCHAR(100),
  "revision" BIGINT NOT NULL,
  CONSTRAINT "WorkflowReminderRule_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "WorkflowReminderRule_values_check" CHECK (
    "revision" >= 1 AND (("suspendedAt" IS NULL AND "suspendedByUserId" IS NULL AND "suspensionReason" IS NULL) OR
    ("suspendedAt" IS NOT NULL AND "suspendedByUserId" IS NOT NULL AND "suspensionReason" IS NOT NULL AND
     length(trim("suspensionReason")) BETWEEN 1 AND 1000)))
);
CREATE INDEX "WorkflowReminderRule_firmId_createdAt_id_idx" ON "WorkflowReminderRule"("firmId", "createdAt", "id");

CREATE TABLE "WorkflowReminderRuleRevision" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "ruleId" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "creationRequestKey" UUID NOT NULL,
  "creationRequestDigest" VARCHAR(64) NOT NULL,
  "name" VARCHAR(160) NOT NULL,
  "sourceKind" VARCHAR(24) NOT NULL,
  "recipientKind" VARCHAR(32) NOT NULL,
  "offsetDays" INTEGER NOT NULL,
  "repeatEveryDays" INTEGER NOT NULL,
  "maxScheduledWindowCount" INTEGER,
  "timeZoneId" VARCHAR(100) NOT NULL,
  "quietHoursStart" VARCHAR(5) NOT NULL,
  "quietHoursEnd" VARCHAR(5) NOT NULL,
  "effectiveFromUtc" TIMESTAMPTZ(6) NOT NULL,
  "status" VARCHAR(24) NOT NULL,
  "contentDigest" VARCHAR(64) NOT NULL,
  "createdByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "lastEditedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "reviewedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "publishedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "publishedSessionGeneration" VARCHAR(32),
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  "reviewedAt" TIMESTAMPTZ(6),
  "publishedAt" TIMESTAMPTZ(6),
  "revision" BIGINT NOT NULL,
  CONSTRAINT "WorkflowReminderRuleRevision_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "WorkflowReminderRuleRevision_firmId_ruleId_id_key" UNIQUE ("firmId", "ruleId", "id"),
  CONSTRAINT "WorkflowReminderRuleRevision_firmId_creationRequestKey_key" UNIQUE ("firmId", "creationRequestKey"),
  CONSTRAINT "WorkflowReminderRuleRevision_firmId_ruleId_version_key" UNIQUE ("firmId", "ruleId", "version"),
  CONSTRAINT "WorkflowReminderRuleRevision_rule_fkey" FOREIGN KEY ("firmId", "ruleId")
    REFERENCES "WorkflowReminderRule"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowReminderRuleRevision_values_check" CHECK (
    "version" >= 1 AND "revision" >= 1 AND "creationRequestKey" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "creationRequestDigest" ~ '^[0-9a-f]{64}$' AND "status" IN ('DRAFT','REVIEWED','PUBLISHED','SUPERSEDED') AND
    length(trim("name")) BETWEEN 2 AND 160 AND "sourceKind" IN ('TASK_DUE','PBC_DUE') AND
    "recipientKind" IN ('RESPONSIBLE_STAFF','ENGAGEMENT_REVIEWER') AND "offsetDays" BETWEEN -30 AND 365 AND
    "repeatEveryDays" BETWEEN 0 AND 90 AND length(trim("timeZoneId")) BETWEEN 1 AND 100 AND
    "quietHoursStart" ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' AND "quietHoursEnd" ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' AND
    "contentDigest" ~ '^[0-9a-f]{64}$' AND
    (("status" = 'DRAFT' AND "reviewedByUserId" IS NULL AND "reviewedAt" IS NULL AND "publishedByUserId" IS NULL AND
      "publishedAt" IS NULL AND "publishedSessionGeneration" IS NULL) OR
     ("status" = 'REVIEWED' AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL AND
      "reviewedByUserId" <> "createdByUserId" AND "reviewedByUserId" <> "lastEditedByUserId" AND
      "publishedByUserId" IS NULL AND "publishedAt" IS NULL AND "publishedSessionGeneration" IS NULL) OR
     ("status" IN ('PUBLISHED','SUPERSEDED') AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL AND
      "reviewedByUserId" <> "createdByUserId" AND "reviewedByUserId" <> "lastEditedByUserId" AND
      "publishedByUserId" IS NOT NULL AND "publishedAt" IS NOT NULL AND "publishedSessionGeneration" IS NOT NULL))),
  -- Source ck_workflow_reminder_rule_revision_schedule_window_bound, plus the service rule that only a repeating rule
  -- carries a bound and every new repeating rule has one (no revision here predates the bound).
  CONSTRAINT "WorkflowReminderRuleRevision_window_bound_check" CHECK (
    ("repeatEveryDays" = 0 AND "maxScheduledWindowCount" IS NULL) OR
    ("repeatEveryDays" > 0 AND "maxScheduledWindowCount" BETWEEN 1 AND 100))
);
CREATE INDEX "WorkflowReminderRuleRevision_firmId_ruleId_status_idx" ON "WorkflowReminderRuleRevision"("firmId", "ruleId", "status");
CREATE UNIQUE INDEX "WorkflowReminderRuleRevision_one_open_key" ON "WorkflowReminderRuleRevision"("firmId", "ruleId")
  WHERE "status" IN ('DRAFT', 'REVIEWED');
CREATE UNIQUE INDEX "WorkflowReminderRuleRevision_one_published_key" ON "WorkflowReminderRuleRevision"("firmId", "ruleId")
  WHERE "status" = 'PUBLISHED';

ALTER TABLE "WorkflowReminderRule" ADD CONSTRAINT "WorkflowReminderRule_currentPublished_fkey"
  FOREIGN KEY ("firmId", "id", "currentPublishedRevisionId")
  REFERENCES "WorkflowReminderRuleRevision"("firmId", "ruleId", "id") ON DELETE RESTRICT;

CREATE TABLE "WorkflowReminderRuleDecision" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "ruleId" UUID NOT NULL,
  "ruleRevisionId" UUID NOT NULL,
  "kind" VARCHAR(24) NOT NULL,
  "contentDigest" VARCHAR(64) NOT NULL,
  "rationale" VARCHAR(1000) NOT NULL,
  "actorUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "WorkflowReminderRuleDecision_rule_fkey" FOREIGN KEY ("firmId", "ruleId")
    REFERENCES "WorkflowReminderRule"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowReminderRuleDecision_revision_fkey" FOREIGN KEY ("firmId", "ruleId", "ruleRevisionId")
    REFERENCES "WorkflowReminderRuleRevision"("firmId", "ruleId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowReminderRuleDecision_values_check" CHECK (
    "kind" IN ('DRAFT_CREATED','DRAFT_EDITED','REVIEWED','PUBLISHED','SUPERSEDED','SUSPENDED','RESUMED') AND
    "contentDigest" ~ '^[0-9a-f]{64}$' AND length(trim("rationale")) BETWEEN 1 AND 1000)
);
CREATE INDEX "WorkflowReminderRuleDecision_firmId_ruleId_occurredAt_id_idx"
  ON "WorkflowReminderRuleDecision"("firmId", "ruleId", "occurredAt", "id");

-- Source prevent_workflow_reminder_decision_mutation.
CREATE FUNCTION workflow_reminder_decision_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'workflow reminder decisions are append-only'; END;
$$;
CREATE TRIGGER "WorkflowReminderRuleDecision_append_only" BEFORE UPDATE OR DELETE ON "WorkflowReminderRuleDecision"
  FOR EACH ROW EXECUTE FUNCTION workflow_reminder_decision_append_only();

-- Source guard_workflow_reminder_revision_mutation. The scheduled-window bound is part of the sealed content here; the
-- source added the column after this guard and never sealed it (D-P29).
CREATE FUNCTION workflow_reminder_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'workflow reminder revisions cannot be deleted';
  END IF;
  IF ROW(NEW."id", NEW."firmId", NEW."ruleId", NEW."version", NEW."creationRequestKey", NEW."creationRequestDigest",
         NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM ROW(OLD."id", OLD."firmId", OLD."ruleId", OLD."version", OLD."creationRequestKey",
         OLD."creationRequestDigest", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'workflow reminder revision identity is immutable';
  END IF;
  IF OLD."status" = 'DRAFT' AND NEW."status" IN ('DRAFT', 'REVIEWED') THEN
    IF NEW."status" = 'REVIEWED' AND ROW(NEW."name", NEW."sourceKind", NEW."recipientKind", NEW."offsetDays",
         NEW."repeatEveryDays", NEW."maxScheduledWindowCount", NEW."timeZoneId", NEW."quietHoursStart", NEW."quietHoursEnd",
         NEW."effectiveFromUtc", NEW."contentDigest", NEW."lastEditedByUserId")
       IS DISTINCT FROM ROW(OLD."name", OLD."sourceKind", OLD."recipientKind", OLD."offsetDays",
         OLD."repeatEveryDays", OLD."maxScheduledWindowCount", OLD."timeZoneId", OLD."quietHoursStart", OLD."quietHoursEnd",
         OLD."effectiveFromUtc", OLD."contentDigest", OLD."lastEditedByUserId") THEN
      RAISE EXCEPTION 'review must bind the exact saved reminder definition';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'REVIEWED' AND NEW."status" = 'PUBLISHED' THEN
    IF ROW(NEW."name", NEW."sourceKind", NEW."recipientKind", NEW."offsetDays", NEW."repeatEveryDays",
           NEW."maxScheduledWindowCount", NEW."timeZoneId", NEW."quietHoursStart", NEW."quietHoursEnd", NEW."effectiveFromUtc",
           NEW."contentDigest", NEW."lastEditedByUserId", NEW."reviewedByUserId", NEW."reviewedAt")
       IS DISTINCT FROM ROW(OLD."name", OLD."sourceKind", OLD."recipientKind", OLD."offsetDays", OLD."repeatEveryDays",
           OLD."maxScheduledWindowCount", OLD."timeZoneId", OLD."quietHoursStart", OLD."quietHoursEnd", OLD."effectiveFromUtc",
           OLD."contentDigest", OLD."lastEditedByUserId", OLD."reviewedByUserId", OLD."reviewedAt") THEN
      RAISE EXCEPTION 'publication must retain the independently reviewed reminder definition';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'PUBLISHED' AND NEW."status" = 'SUPERSEDED' THEN
    IF ROW(NEW."name", NEW."sourceKind", NEW."recipientKind", NEW."offsetDays", NEW."repeatEveryDays",
           NEW."maxScheduledWindowCount", NEW."timeZoneId", NEW."quietHoursStart", NEW."quietHoursEnd", NEW."effectiveFromUtc",
           NEW."contentDigest", NEW."lastEditedByUserId", NEW."reviewedByUserId", NEW."reviewedAt", NEW."publishedByUserId",
           NEW."publishedSessionGeneration", NEW."publishedAt")
       IS DISTINCT FROM ROW(OLD."name", OLD."sourceKind", OLD."recipientKind", OLD."offsetDays", OLD."repeatEveryDays",
           OLD."maxScheduledWindowCount", OLD."timeZoneId", OLD."quietHoursStart", OLD."quietHoursEnd", OLD."effectiveFromUtc",
           OLD."contentDigest", OLD."lastEditedByUserId", OLD."reviewedByUserId", OLD."reviewedAt", OLD."publishedByUserId",
           OLD."publishedSessionGeneration", OLD."publishedAt") THEN
      RAISE EXCEPTION 'supersession must retain the exact published reminder definition';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'invalid workflow reminder revision state transition';
END;
$$;
CREATE TRIGGER "WorkflowReminderRuleRevision_guard" BEFORE UPDATE OR DELETE ON "WorkflowReminderRuleRevision"
  FOR EACH ROW EXECUTE FUNCTION workflow_reminder_revision_guard();

-- A rule head is retained with its revisions and decisions; the source relies on its restricting foreign keys.
CREATE FUNCTION workflow_reminder_rule_retained() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'workflow reminder rules are retained'; END;
$$;
CREATE TRIGGER "WorkflowReminderRule_retained" BEFORE DELETE ON "WorkflowReminderRule"
  FOR EACH ROW EXECUTE FUNCTION workflow_reminder_rule_retained();
