-- Pin exact published template dependencies to an already recorded native plan.
-- Authored amendments stay separate: version zero is a read projection, not a synthetic amendment.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "WorkflowTaskPlanReceipt" r JOIN "WorkflowTemplateDependency" e
      ON e."firmId" = r."firmId" AND e."templateRevisionId" = r."templateRevisionId"
  ) THEN
    RAISE EXCEPTION 'existing task plan receipt has unverified dependency provenance' USING ERRCODE = '23514';
  END IF;
END $$;

ALTER TABLE "WorkflowTemplateDependency" ADD CONSTRAINT "WorkflowTemplateDependency_exact_pin_key"
  UNIQUE ("firmId", "templateRevisionId", "id", "predecessorStepId", "successorStepId");
ALTER TABLE "WorkflowTaskPlanReceiptItem" ADD CONSTRAINT "WorkflowTaskPlanReceiptItem_exact_pin_key"
  UNIQUE ("firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "templateStepId", "workflowTaskBindingId");

CREATE TABLE "WorkflowTaskPlanDependencyPin" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "receiptId" UUID NOT NULL,
  "templateRevisionId" UUID NOT NULL,
  "templateDependencyId" UUID NOT NULL,
  "predecessorTemplateStepId" UUID NOT NULL,
  "successorTemplateStepId" UUID NOT NULL,
  "predecessorBindingId" UUID NOT NULL,
  "successorBindingId" UUID NOT NULL,
  "dependencyType" VARCHAR(32) NOT NULL,
  "createdByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "WorkflowTaskPlanDependencyPin_receipt_edge_key" UNIQUE ("firmId", "receiptId", "templateDependencyId"),
  CONSTRAINT "WorkflowTaskPlanDependencyPin_binding_pair_key" UNIQUE ("firmId", "predecessorBindingId", "successorBindingId"),
  CONSTRAINT "WorkflowTaskPlanDependencyPin_source_fkey"
    FOREIGN KEY ("firmId", "templateRevisionId", "templateDependencyId", "predecessorTemplateStepId", "successorTemplateStepId")
    REFERENCES "WorkflowTemplateDependency"("firmId", "templateRevisionId", "id", "predecessorStepId", "successorStepId")
    ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskPlanDependencyPin_predecessor_fkey"
    FOREIGN KEY ("firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "predecessorTemplateStepId", "predecessorBindingId")
    REFERENCES "WorkflowTaskPlanReceiptItem"("firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "templateStepId", "workflowTaskBindingId")
    ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskPlanDependencyPin_successor_fkey"
    FOREIGN KEY ("firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "successorTemplateStepId", "successorBindingId")
    REFERENCES "WorkflowTaskPlanReceiptItem"("firmId", "clientId", "engagementId", "receiptId", "templateRevisionId", "templateStepId", "workflowTaskBindingId")
    ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskPlanDependencyPin_values_check" CHECK (
    "dependencyType" = 'TASK_COMPLETED' AND "predecessorBindingId" <> "successorBindingId" AND
    "predecessorTemplateStepId" <> "successorTemplateStepId")
);
CREATE INDEX "WorkflowTaskPlanDependencyPin_target_idx"
  ON "WorkflowTaskPlanDependencyPin"("firmId", "clientId", "engagementId", "successorBindingId");

CREATE FUNCTION workflow_task_plan_dependency_pin_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'workflow task plan dependency pins are append-only' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "WorkflowTaskPlanDependencyPin_immutable" BEFORE UPDATE OR DELETE ON "WorkflowTaskPlanDependencyPin"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_plan_dependency_pin_immutable();
CREATE TRIGGER "WorkflowTaskPlanDependencyPin_no_truncate" BEFORE TRUNCATE ON "WorkflowTaskPlanDependencyPin"
  FOR EACH STATEMENT EXECUTE FUNCTION workflow_task_plan_dependency_pin_immutable();

CREATE FUNCTION workflow_task_plan_dependency_pin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "Engagement" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
    AND id = NEW."engagementId" FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM "WorkflowTaskPlanReceipt" r
    WHERE r.id = NEW."receiptId" AND r."firmId" = NEW."firmId" AND r."clientId" = NEW."clientId"
      AND r."engagementId" = NEW."engagementId" AND r."templateRevisionId" = NEW."templateRevisionId"
      AND r."createdByUserId" = NEW."createdByUserId"
  ) THEN
    RAISE EXCEPTION 'task plan dependency must retain its receipt creator and exact scope' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WorkflowTaskPlanDependencyPin_guard" BEFORE INSERT ON "WorkflowTaskPlanDependencyPin"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_plan_dependency_pin_guard();

-- Latest explicit amendments override pins, including withdrawals. Preserve the view's five existing columns.
CREATE OR REPLACE VIEW "WorkflowTaskEffectiveDependency" WITH (security_invoker = true) AS
  WITH heads AS NOT MATERIALIZED (
    SELECT DISTINCT ON ("firmId", "successorBindingId", "predecessorBindingId") *
      FROM "WorkflowTaskDependencyRevision"
     ORDER BY "firmId", "successorBindingId", "predecessorBindingId", "version" DESC)
  SELECT p."firmId", p."clientId", p."engagementId", p."predecessorBindingId", p."successorBindingId"
    FROM "WorkflowTaskPlanDependencyPin" p
    WHERE NOT EXISTS (
      SELECT 1 FROM heads h WHERE h."firmId" = p."firmId" AND h."clientId" = p."clientId"
        AND h."engagementId" = p."engagementId" AND h."predecessorBindingId" = p."predecessorBindingId"
        AND h."successorBindingId" = p."successorBindingId")
  UNION ALL
  SELECT "firmId", "clientId", "engagementId", "predecessorBindingId", "successorBindingId" FROM heads WHERE "required";

-- Validate each new receipt once after all immutable items/edges are inserted. Existing receipts all had
-- zero edges by the migration preflight. Full count, exact edge FKs and uniqueness prohibit later additions.
CREATE FUNCTION workflow_task_plan_dependency_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "WorkflowTaskPlanDependencyPin" p WHERE p."firmId" = NEW."firmId" AND p."receiptId" = NEW.id) <>
     (SELECT count(*) FROM "WorkflowTemplateDependency" e
       WHERE e."firmId" = NEW."firmId" AND e."templateRevisionId" = NEW."templateRevisionId") THEN
    RAISE EXCEPTION 'task plan receipt must retain every exact template dependency' USING ERRCODE = '23514';
  END IF;
  IF (SELECT count(*) FROM "WorkflowTaskBinding" b
       WHERE b."firmId" = NEW."firmId" AND b."engagementId" = NEW."engagementId") > 500
     OR (SELECT count(*) FROM "WorkflowTaskEffectiveDependency" e
       WHERE e."firmId" = NEW."firmId" AND e."engagementId" = NEW."engagementId") > 4000 THEN
    RAISE EXCEPTION 'workflow dependency graph exceeds the supported bound' USING ERRCODE = '23514';
  END IF;
  -- Any new cycle must involve a newly added pin or amendment; migration 093 checks amended edges.
  IF EXISTS (
    WITH RECURSIVE scoped_edges AS MATERIALIZED (
      SELECT e."predecessorBindingId" AS source, e."successorBindingId" AS target FROM "WorkflowTaskEffectiveDependency" e
      WHERE e."firmId" = NEW."firmId" AND e."clientId" = NEW."clientId" AND e."engagementId" = NEW."engagementId"),
    reachable(origin, current_binding) AS (
      SELECT e.source, e.target FROM scoped_edges e JOIN "WorkflowTaskPlanDependencyPin" p
        ON p."predecessorBindingId" = e.source AND p."successorBindingId" = e.target
       WHERE p."firmId" = NEW."firmId" AND p."receiptId" = NEW.id
      UNION
      SELECT r.origin, e.target FROM reachable r JOIN scoped_edges e ON e.source = r.current_binding
    )
    SELECT 1 FROM reachable WHERE origin = current_binding
  ) THEN
    RAISE EXCEPTION 'workflow dependency graph must be acyclic' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER "WorkflowTaskPlanReceipt_dependency_guard" AFTER INSERT ON "WorkflowTaskPlanReceipt"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workflow_task_plan_dependency_receipt_guard();

-- Migration 104 conservatively allowed zero template edges. This version still admits only the
-- checked source dependency kind and bound; the deferred receipt guard proves every concrete pin.
CREATE OR REPLACE FUNCTION task_plan_supports_edges(firm uuid, revision_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "WorkflowTemplateRevision" r WHERE r."firmId" = $1 AND r.id = $2)
    AND NOT EXISTS (
      SELECT 1 FROM "WorkflowTemplateDependency" e WHERE e."firmId" = $1 AND e."templateRevisionId" = $2
        AND e."dependencyType" <> 'TASK_COMPLETED')
    AND (SELECT count(*) FROM "WorkflowTemplateDependency" e WHERE e."firmId" = $1 AND e."templateRevisionId" = $2) <= 4000;
$$;

-- A first amendment toggles the native baseline: require an unpinned edge, or withdraw a pin.
CREATE OR REPLACE FUNCTION workflow_dependency_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prior "WorkflowTaskDependencyRevision";
  successor_state text;
BEGIN
  PERFORM 1 FROM "Engagement" WHERE "firmId" = NEW."firmId" AND id = NEW."engagementId" FOR UPDATE;
  SELECT t."status" INTO successor_state FROM "WorkflowTaskBinding" b
    JOIN "WorkTask" t ON t."firmId" = b."firmId" AND t."id" = b."workTaskId"
   WHERE b."firmId" = NEW."firmId" AND b."id" = NEW."successorBindingId";
  IF successor_state IN ('COMPLETED', 'CANCELLED') THEN
    RAISE EXCEPTION 'closed task dependencies are protected' USING ERRCODE = '55000';
  END IF;
  IF NEW."required" AND EXISTS (SELECT 1 FROM "WorkflowTaskBinding" p JOIN "WorkTask" t ON t."firmId" = p."firmId" AND t."id" = p."workTaskId"
                                 WHERE p."firmId" = NEW."firmId" AND p."id" = NEW."predecessorBindingId" AND t."status" = 'CANCELLED') THEN
    RAISE EXCEPTION 'cancelled tasks cannot be required predecessors' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO prior FROM "WorkflowTaskDependencyRevision"
   WHERE "firmId" = NEW."firmId" AND "successorBindingId" = NEW."successorBindingId" AND "predecessorBindingId" = NEW."predecessorBindingId"
   ORDER BY "version" DESC LIMIT 1;
  IF FOUND THEN
    IF NEW."version" <> prior."version" + 1 OR NEW."required" = prior."required" OR NEW."taskRevision" <= prior."taskRevision" THEN
      RAISE EXCEPTION 'dependency amendment must toggle and advance' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."version" <> 1 OR NEW."required" = (EXISTS (
    SELECT 1 FROM "WorkflowTaskPlanDependencyPin" p WHERE p."firmId" = NEW."firmId"
      AND p."clientId" = NEW."clientId" AND p."engagementId" = NEW."engagementId"
      AND p."successorBindingId" = NEW."successorBindingId" AND p."predecessorBindingId" = NEW."predecessorBindingId"
  )) THEN
    RAISE EXCEPTION 'invalid first dependency amendment' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- A reset would delete the latest withdrawal and silently resurrect the original template pin.
CREATE TRIGGER "WorkflowTaskDependencyRevision_no_truncate" BEFORE TRUNCATE ON "WorkflowTaskDependencyRevision"
  FOR EACH STATEMENT EXECUTE FUNCTION workflow_dependency_revision_retained();
