-- Retain the reviewed task-only plan as an immutable, ordered graph, never inferred from a source-key prefix.
CREATE TABLE "WorkflowTaskPlanReceipt" (
  "id" uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "templateId" uuid NOT NULL,
  "templateRevisionId" uuid NOT NULL,
  "templateVersion" integer NOT NULL CHECK ("templateVersion" >= 1),
  "engagementGeneration" integer NOT NULL CHECK ("engagementGeneration" >= 1),
  "milestonePlanId" uuid,
  "milestonePlanRevision" bigint,
  "scheduleBasisDate" date,
  "idempotencyKey" uuid NOT NULL CHECK ("idempotencyKey" <> '00000000-0000-0000-0000-000000000000'::uuid),
  "requestDigest" varchar(64) NOT NULL CHECK ("requestDigest" ~ '^[0-9a-f]{64}$'),
  "executionInputDigest" varchar(64) NOT NULL CHECK ("executionInputDigest" ~ '^[0-9a-f]{64}$'),
  "taskCount" integer NOT NULL CHECK ("taskCount" BETWEEN 1 AND 100),
  "createdByUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL,
  CONSTRAINT task_plan_exact_scope UNIQUE ("firmId", "clientId", "engagementId", "templateRevisionId", "id"),
  CONSTRAINT task_plan_one_template UNIQUE ("firmId", "engagementId", "templateId"),
  CONSTRAINT task_plan_one_revision UNIQUE ("firmId", "engagementId", "templateRevisionId"),
  CONSTRAINT task_plan_unique_key UNIQUE ("firmId", "engagementId", "idempotencyKey"),
  CONSTRAINT task_plan_engagement FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT task_plan_template FOREIGN KEY ("firmId", "templateId", "templateRevisionId")
    REFERENCES "WorkflowTemplateRevision"("firmId", "templateId", "id") ON DELETE RESTRICT,
  CONSTRAINT task_plan_milestone FOREIGN KEY ("firmId", "milestonePlanId")
    REFERENCES "EngagementMilestonePlan"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT task_plan_milestone_coherent CHECK (
    ("milestonePlanId" IS NULL AND "milestonePlanRevision" IS NULL AND "scheduleBasisDate" IS NULL) OR
    ("milestonePlanId" IS NOT NULL AND "milestonePlanRevision" IS NOT NULL AND
     "milestonePlanRevision" BETWEEN 1 AND 9007199254740991 AND "scheduleBasisDate" IS NOT NULL))
);
CREATE TABLE "WorkflowTaskPlanReceiptItem" (
  "receiptId" uuid NOT NULL,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "templateRevisionId" uuid NOT NULL,
  "templateStepId" uuid NOT NULL,
  "workflowTaskBindingId" uuid NOT NULL,
  "workTaskId" uuid NOT NULL,
  "ordinal" integer NOT NULL CHECK (ordinal BETWEEN 1 AND 100),
  CONSTRAINT task_plan_item_key PRIMARY KEY ("receiptId", ordinal),
  CONSTRAINT task_plan_one_step UNIQUE ("receiptId", "templateStepId"),
  CONSTRAINT task_plan_one_binding UNIQUE ("workflowTaskBindingId"),
  CONSTRAINT task_plan_one_task UNIQUE ("workTaskId"),
  CONSTRAINT task_plan_item_header FOREIGN KEY ("firmId", "clientId", "engagementId", "templateRevisionId", "receiptId")
    REFERENCES "WorkflowTaskPlanReceipt"("firmId", "clientId", "engagementId", "templateRevisionId", "id") ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT task_plan_item_step FOREIGN KEY ("firmId", "templateRevisionId", "templateStepId")
    REFERENCES "WorkflowTemplateStep"("firmId", "templateRevisionId", "id") ON DELETE RESTRICT,
  CONSTRAINT task_plan_item_binding FOREIGN KEY ("firmId", "clientId", "engagementId", "workflowTaskBindingId")
    REFERENCES "WorkflowTaskBinding"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT,
  CONSTRAINT task_plan_item_task FOREIGN KEY ("firmId", "workTaskId")
    REFERENCES "WorkTask"("firmId", "id") ON DELETE RESTRICT
);
CREATE INDEX task_plan_item_scope ON "WorkflowTaskPlanReceiptItem"("firmId", "clientId", "engagementId");

CREATE FUNCTION reject_task_plan_change() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  RAISE EXCEPTION 'The task plan receipt and its items are immutable' USING ERRCODE = '23514';
END;
$guard$;
CREATE TRIGGER task_plan_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkflowTaskPlanReceipt"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_task_plan_change();
CREATE TRIGGER task_plan_item_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkflowTaskPlanReceiptItem"
  FOR EACH STATEMENT EXECUTE FUNCTION reject_task_plan_change();

-- This isolated predicate may be expanded in a later migration when dependency pins are retained.
CREATE FUNCTION task_plan_supports_edges(firm uuid, revision_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $edges$
  SELECT NOT EXISTS (SELECT 1 FROM "WorkflowTemplateDependency" d
    WHERE d."firmId" = firm AND d."templateRevisionId" = revision_id);
$edges$;

CREATE FUNCTION validate_task_plan_header() RETURNS trigger LANGUAGE plpgsql AS $guard$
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
      AND NOT EXISTS (SELECT 1 FROM "WorkflowTemplateEvidenceRequirement" x
        WHERE (x."firmId", x."templateRevisionId") = (r."firmId", r.id))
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
CREATE TRIGGER task_plan_validate_header BEFORE INSERT ON "WorkflowTaskPlanReceipt"
  FOR EACH ROW EXECUTE FUNCTION validate_task_plan_header();

-- A deferred header assertion allows inserting all the tasks in one write but never
-- committing an empty or partial plan. Exact step membership, unique (receipt, step),
-- and ordinal <= taskCount also forbid inserting extra items after commit.
CREATE FUNCTION require_task_plan_items() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF NEW."taskCount" <> (SELECT count(*) FROM "WorkflowTaskPlanReceiptItem" i WHERE i."receiptId" = NEW.id)
  THEN RAISE EXCEPTION 'Incomplete task plan receipt' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$guard$;
CREATE CONSTRAINT TRIGGER task_plan_require_items AFTER INSERT ON "WorkflowTaskPlanReceipt"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_task_plan_items();

CREATE FUNCTION validate_task_plan_item() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "WorkflowTaskPlanReceipt" h
    JOIN "WorkflowTemplateStep" s ON (s."firmId", s."templateRevisionId", s.id) = (h."firmId", h."templateRevisionId", NEW."templateStepId")
    JOIN "WorkflowTaskBinding" b ON (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId") =
      (h."firmId", h."clientId", h."engagementId", NEW."workflowTaskBindingId", NEW."workTaskId")
    JOIN "WorkTask" w ON (w."firmId", w."clientId", w."engagementId", w.id) =
      (h."firmId", h."clientId", h."engagementId", NEW."workTaskId")
    WHERE h.id = NEW."receiptId" AND NEW.ordinal <= h."taskCount"
      AND NEW.ordinal = 1 + (SELECT count(*) FROM "WorkflowTemplateStep" earlier
        WHERE (earlier."firmId", earlier."templateRevisionId") = (s."firmId", s."templateRevisionId")
        AND (earlier."sortOrder", earlier."stableKey") < (s."sortOrder", s."stableKey"))
      AND s."applicabilityCondition" IS NULL AND s."pbcObjective" IS NULL AND s."pbcRequestReference" IS NULL
      AND s."pbcEntityScope" IS NULL AND s."pbcArea" IS NULL AND s."pbcControlTotals" IS NULL
      AND s."pbcRequestedFormat" IS NULL AND s."pbcAcceptanceCriteria" IS NULL AND s."pbcConfidentiality" IS NULL
      AND b.revision = 1 AND b.generation = 1 AND b."assignmentSource" = 'TEMPLATE'
      AND b."sourceKey" = 'TEMPLATE:' || replace(s."templateRevisionId"::text, '-', '') || ':' || s."stableKey"
      AND b."createdByUserId" = h."createdByUserId" AND b."createdAt" = w."createdAt" AND w.title = s.title
      AND w.status = 'IN_PROGRESS' AND w."assigneeUserId" = b."assigneeUserIdSnapshot"
      AND b.ordinal = s."sortOrder" AND b.phase = s.phase AND b."requiredTask" = s."requiredTask"
      AND b."assignedRole" IS NOT DISTINCT FROM s."suggestedStaffingLevel"
      AND b."plannedEffortMinutes" IS NOT DISTINCT FROM s."estimatedEffortMinutes"
      AND b."dueDatePolicy" = CASE WHEN s."dueDateOffsetDays" IS NULL THEN 'MANUAL' ELSE 'TEMPLATE_OFFSET' END
      AND w."dueDate" IS NOT DISTINCT FROM (h."scheduleBasisDate" + s."dueDateOffsetDays")
      AND w."mappingVersionId" IS NULL AND w."fsliCode" IS NULL
      AND EXISTS (SELECT 1 FROM "WorkflowTaskActivity" a WHERE a."workflowTaskBindingId" = b.id
        AND a."workTaskId" = w.id AND a."actorUserId" = h."createdByUserId" AND a.kind = 'TASK_CREATED'
        AND a."taskRevision" = 1 AND a."occurredAt" = b."createdAt")
  ) THEN RAISE EXCEPTION 'A task plan item needs its exact published step, task, binding and creation' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$guard$;
CREATE TRIGGER task_plan_validate_item BEFORE INSERT ON "WorkflowTaskPlanReceiptItem"
  FOR EACH ROW EXECUTE FUNCTION validate_task_plan_item();

CREATE FUNCTION require_task_plan_receipt_on_binding() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "WorkflowTaskPlanReceiptItem" i WHERE i."workflowTaskBindingId" = NEW.id
      AND i."workTaskId" = NEW."workTaskId")
  THEN RAISE EXCEPTION 'A template binding needs a retained receipt item' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$guard$;
CREATE CONSTRAINT TRIGGER task_plan_require_receipt AFTER INSERT ON "WorkflowTaskBinding"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."assignmentSource" = 'TEMPLATE' OR NEW."sourceKey" LIKE 'TEMPLATE:%')
  EXECUTE FUNCTION require_task_plan_receipt_on_binding();
