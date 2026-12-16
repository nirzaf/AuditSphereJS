-- Persist only contextual materiality requirements from the exact reviewed task plan.
-- Satisfaction is not persisted here: it is always reevaluated from current independently approved materiality.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "WorkflowTaskPlanReceipt" r JOIN "WorkflowTemplateEvidenceRequirement" e
      ON e."firmId" = r."firmId" AND e."templateRevisionId" = r."templateRevisionId"
  ) THEN
    RAISE EXCEPTION 'existing task plan receipt has unverified evidence rule provenance' USING ERRCODE = '23514';
  END IF;
END $$;

ALTER TABLE "WorkflowTemplateEvidenceRequirement" ADD CONSTRAINT "WorkflowTemplateEvidenceRequirement_exact_plan_rule_key"
  UNIQUE ("firmId", "templateRevisionId", "templateStepId", "id", "kind");

CREATE TABLE "WorkflowTaskPlanEvidenceRule" (
  "id" uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "receiptId" uuid NOT NULL,
  "templateRevisionId" uuid NOT NULL,
  "templateStepId" uuid NOT NULL,
  "templateRequirementId" uuid NOT NULL,
  "workflowTaskBindingId" uuid NOT NULL,
  "workTaskId" uuid NOT NULL,
  "activityId" uuid NOT NULL,
  "ruleKey" uuid NOT NULL,
  "kind" varchar(40) NOT NULL,
  "sourceId" uuid NOT NULL,
  "version" integer NOT NULL,
  "state" varchar(24) NOT NULL,
  "taskRevision" bigint NOT NULL,
  "actorUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "idempotencyKey" uuid NOT NULL,
  "requestDigest" varchar(64) NOT NULL,
  "reason" varchar(1000) NOT NULL,
  "occurredAt" timestamptz(6) NOT NULL,
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_requirement_key" UNIQUE ("firmId", "receiptId", "templateRequirementId"),
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_binding_revision_key" UNIQUE ("firmId", "workflowTaskBindingId", "taskRevision"),
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_activity_key" UNIQUE ("firmId", "activityId"),
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_rule_key" UNIQUE ("firmId", "ruleKey"),
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_idempotency_key" UNIQUE ("firmId", "actorUserId", "idempotencyKey"),
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_template_fkey"
    FOREIGN KEY ("firmId", "templateRevisionId", "templateStepId", "templateRequirementId", "kind")
    REFERENCES "WorkflowTemplateEvidenceRequirement"("firmId", "templateRevisionId", "templateStepId", "id", "kind")
    ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_item_fkey"
    FOREIGN KEY ("firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "templateStepId", "workflowTaskBindingId")
    REFERENCES "WorkflowTaskPlanReceiptItem"("firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "templateStepId", "workflowTaskBindingId")
    ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_task_fkey" FOREIGN KEY ("firmId", "workTaskId")
    REFERENCES "WorkTask"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_activity_fkey" FOREIGN KEY ("firmId", "activityId")
    REFERENCES "WorkflowTaskActivity"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskPlanEvidenceRule_values_check" CHECK (
    "kind" = 'CURRENT_MATERIALITY_APPROVED' AND "sourceId" = '00000000-0000-0000-0000-000000000000'::uuid AND
    "version" = 1 AND "state" = 'REQUIRED' AND "taskRevision" = 2 AND
    "ruleKey" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "idempotencyKey" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "id" <> "ruleKey" AND "id" <> "idempotencyKey" AND "ruleKey" <> "idempotencyKey" AND
    "requestDigest" ~ '^[0-9a-f]{64}$' AND length(trim("reason")) BETWEEN 1 AND 1000)
);
CREATE INDEX "WorkflowTaskPlanEvidenceRule_scope_idx"
  ON "WorkflowTaskPlanEvidenceRule"("firmId", "clientId", "engagementId", "workflowTaskBindingId");

CREATE FUNCTION workflow_task_plan_materiality_rule_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'workflow task plan evidence rules are append-only' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "WorkflowTaskPlanEvidenceRule_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkflowTaskPlanEvidenceRule"
  FOR EACH STATEMENT EXECUTE FUNCTION workflow_task_plan_materiality_rule_immutable();

CREATE FUNCTION workflow_task_plan_materiality_rule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "Engagement" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
    AND id = NEW."engagementId" FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM "WorkflowTaskPlanReceiptItem" i
    JOIN "WorkflowTaskPlanReceipt" h ON h.id = i."receiptId"
    JOIN "WorkflowTaskBinding" b ON (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId") =
      (i."firmId", i."clientId", i."engagementId", i."workflowTaskBindingId", i."workTaskId")
    JOIN "WorkflowTaskActivity" a ON (a."firmId", a."clientId", a."engagementId", a."workflowTaskBindingId", a."workTaskId") =
      (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId")
    JOIN "WorkflowTemplateStep" s ON (s."firmId", s."templateRevisionId", s.id) =
      (i."firmId", i."templateRevisionId", i."templateStepId")
    JOIN "WorkflowTemplateEvidenceRequirement" e ON (e."firmId", e."templateRevisionId", e."templateStepId", e.id, e.kind) =
      (s."firmId", s."templateRevisionId", s.id, NEW."templateRequirementId", NEW.kind)
    WHERE (i."firmId", i."clientId", i."engagementId", i."receiptId", i."templateRevisionId", i."templateStepId",
           i."workflowTaskBindingId", i."workTaskId") =
          (NEW."firmId", NEW."clientId", NEW."engagementId", NEW."receiptId", NEW."templateRevisionId", NEW."templateStepId",
           NEW."workflowTaskBindingId", NEW."workTaskId")
      AND h."createdByUserId" = NEW."actorUserId" AND b."createdByUserId" = NEW."actorUserId"
      AND b.revision = NEW."taskRevision" AND a.id = NEW."activityId"
      AND a.kind = 'TASK_EVIDENCE_RULE_CHANGED' AND a."actorUserId" = NEW."actorUserId"
      AND a."taskRevision" = NEW."taskRevision" AND a."occurredAt" = NEW."occurredAt"
      AND NEW."occurredAt" >= b."createdAt"
      AND NEW.reason = format('Template prerequisite ''%s'' (%s) declared on step ''%s''.', e."requirementKey", e.kind, s."stableKey")
  ) THEN
    RAISE EXCEPTION 'task plan evidence rule must retain the exact template, task revision and activity' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WorkflowTaskPlanEvidenceRule_guard" BEFORE INSERT ON "WorkflowTaskPlanEvidenceRule"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_plan_materiality_rule_guard();

-- Completeness is enforced once at the end of the same plan transaction. With immutable declarations,
-- exact FKs, per-rule uniqueness and the legacy preflight, no more rules can be appended later.
CREATE FUNCTION require_task_plan_materiality_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "WorkflowTaskPlanEvidenceRule" e WHERE e."firmId" = NEW."firmId" AND e."receiptId" = NEW.id) <>
     (SELECT count(*) FROM "WorkflowTemplateEvidenceRequirement" e
       WHERE e."firmId" = NEW."firmId" AND e."templateRevisionId" = NEW."templateRevisionId") THEN
    RAISE EXCEPTION 'task plan receipt must retain every exact supported evidence declaration' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "WorkflowTaskPlanReceipt_require_evidence" AFTER INSERT ON "WorkflowTaskPlanReceipt"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_task_plan_materiality_rules();

CREATE FUNCTION require_task_plan_rule_on_activity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "WorkflowTaskPlanReceiptItem" i WHERE i."firmId" = NEW."firmId"
       AND i."workflowTaskBindingId" = NEW."workflowTaskBindingId" AND i."workTaskId" = NEW."workTaskId")
    AND NOT EXISTS (SELECT 1 FROM "WorkflowTaskPlanEvidenceRule" r WHERE r."firmId" = NEW."firmId" AND r."activityId" = NEW.id) THEN
    RAISE EXCEPTION 'template task evidence activity must retain its exact rule' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "WorkflowTaskActivity_require_plan_rule" AFTER INSERT ON "WorkflowTaskActivity"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind = 'TASK_EVIDENCE_RULE_CHANGED')
  EXECUTE FUNCTION require_task_plan_rule_on_activity();

CREATE FUNCTION task_plan_supports_evidence(firm uuid, revision_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM "WorkflowTemplateEvidenceRequirement" e
    WHERE e."firmId" = $1 AND e."templateRevisionId" = $2 AND e.kind <> 'CURRENT_MATERIALITY_APPROVED')
    AND NOT EXISTS (
      SELECT 1 FROM "WorkflowTemplateEvidenceRequirement" e
      WHERE e."firmId" = $1 AND e."templateRevisionId" = $2
      GROUP BY e."templateStepId" HAVING count(*) > 1);
$$;

-- Only the old zero-requirements predicate changes. Every existing scope, hold, edge and milestone guard stays.
CREATE OR REPLACE FUNCTION validate_task_plan_header() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "WorkflowTemplateRevision" r
    JOIN "WorkflowTemplate" p ON (p."firmId", p.id) = (r."firmId", r."templateId")
    JOIN "Engagement" e ON (e."firmId", e."clientId", e.id) = (NEW."firmId", NEW."clientId", NEW."engagementId")
    JOIN "Client" c ON (c."firmId", c.id) = (e."firmId", e."clientId")
    WHERE (r."firmId", r."templateId", r.id) = (NEW."firmId", NEW."templateId", NEW."templateRevisionId")
      AND r.version = NEW."templateVersion" AND e.version = NEW."engagementGeneration" AND r."serviceRoute" = e."serviceRoute"
      AND r.status = 'PUBLISHED' AND p."archivedAt" IS NULL AND c.status <> 'ARCHIVED'
      AND NOT EXISTS (SELECT 1 FROM "EngagementHold" h WHERE (h."firmId", h."clientId", h."engagementId") =
        (NEW."firmId", NEW."clientId", NEW."engagementId") AND h."releasedAt" IS NULL)
      AND task_plan_supports_edges(NEW."firmId", NEW."templateRevisionId")
      AND task_plan_supports_evidence(NEW."firmId", NEW."templateRevisionId")
  ) THEN RAISE EXCEPTION 'A task plan requires a supported current published revision and engagement' USING ERRCODE = '23514'; END IF;
  IF NEW."milestonePlanId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "EngagementMilestonePlan" m
    WHERE (m."firmId", m."clientId", m."engagementId", m.id, m.revision, m."statutoryFilingCutoff") =
      (NEW."firmId", NEW."clientId", NEW."engagementId", NEW."milestonePlanId", NEW."milestonePlanRevision", NEW."scheduleBasisDate")
    AND NOT EXISTS (SELECT 1 FROM "EngagementMilestonePlan" newer
      WHERE (newer."firmId", newer."clientId", newer."engagementId") = (m."firmId", m."clientId", m."engagementId")
        AND newer.revision > m.revision)
  ) THEN RAISE EXCEPTION 'A task plan requires the exact current milestone' USING ERRCODE = '23514'; END IF;
  IF NEW."taskCount" <> (SELECT count(*) FROM "WorkflowTemplateStep" s
    WHERE (s."firmId", s."templateRevisionId") = (NEW."firmId", NEW."templateRevisionId")) OR
    (NEW."milestonePlanId" IS NOT NULL) IS DISTINCT FROM EXISTS (
      SELECT 1 FROM "WorkflowTemplateStep" s WHERE (s."firmId", s."templateRevisionId") = (NEW."firmId", NEW."templateRevisionId")
        AND s."dueDateOffsetDays" IS NOT NULL) THEN
    RAISE EXCEPTION 'A task plan requires every published step and only its own schedule' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$guard$;
