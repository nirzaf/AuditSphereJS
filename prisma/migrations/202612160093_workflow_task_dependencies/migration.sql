-- Engagement workflow task dependency amendments (source WorkflowTaskDependencyRevision,
-- WorkflowDependencyRevisionGuardSql, docs/parity D-P48). Each revision toggles one predecessor edge of one successor task,
-- binds the reviewed revisions of both tasks and is never rewritten. Template-pinned ordering arrives with the task plan.
CREATE TABLE "WorkflowTaskDependencyRevision" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "predecessorBindingId" UUID NOT NULL,
  "successorBindingId" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "required" BOOLEAN NOT NULL,
  "taskRevision" BIGINT NOT NULL,
  "predecessorRevision" BIGINT NOT NULL,
  "reason" VARCHAR(1000) NOT NULL,
  "actorUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "idempotencyKey" UUID NOT NULL,
  "requestDigest" VARCHAR(64) NOT NULL,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "WorkflowTaskDependencyRevision_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "WorkflowTaskDependencyRevision_version_key" UNIQUE ("firmId", "successorBindingId", "predecessorBindingId", "version"),
  CONSTRAINT "WorkflowTaskDependencyRevision_idempotency_key" UNIQUE ("firmId", "actorUserId", "idempotencyKey"),
  CONSTRAINT "WorkflowTaskDependencyRevision_predecessor_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId", "predecessorBindingId")
    REFERENCES "WorkflowTaskBinding"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskDependencyRevision_successor_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId", "successorBindingId")
    REFERENCES "WorkflowTaskBinding"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskDependencyRevision_values_check" CHECK (
    "predecessorBindingId" <> "successorBindingId" AND "version" >= 1 AND "taskRevision" BETWEEN 2 AND 9007199254740991 AND
    "predecessorRevision" BETWEEN 1 AND 9007199254740991 AND length(trim("reason")) BETWEEN 1 AND 1000 AND
    "requestDigest" ~ '^[0-9a-f]{64}$' AND "idempotencyKey" <> '00000000-0000-0000-0000-000000000000'::uuid)
);
CREATE INDEX "WorkflowTaskDependencyRevision_successor_idx" ON "WorkflowTaskDependencyRevision"("firmId", "clientId", "engagementId", "successorBindingId");
CREATE INDEX "WorkflowTaskDependencyRevision_predecessor_idx" ON "WorkflowTaskDependencyRevision"("firmId", "clientId", "engagementId", "predecessorBindingId");

-- The effective required ordering: the latest amendment of each edge that still requires it.
CREATE VIEW "WorkflowTaskEffectiveDependency" WITH (security_invoker = true) AS
  WITH heads AS NOT MATERIALIZED (
    SELECT DISTINCT ON ("firmId", "successorBindingId", "predecessorBindingId") *
      FROM "WorkflowTaskDependencyRevision"
     ORDER BY "firmId", "successorBindingId", "predecessorBindingId", "version" DESC)
  SELECT "firmId", "clientId", "engagementId", "predecessorBindingId", "successorBindingId" FROM heads WHERE "required";

CREATE FUNCTION workflow_dependency_revision_retained() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'workflow dependency amendments are append-only' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "WorkflowTaskDependencyRevision_retained" BEFORE UPDATE OR DELETE ON "WorkflowTaskDependencyRevision"
  FOR EACH ROW EXECUTE FUNCTION workflow_dependency_revision_retained();

-- An amendment must toggle the edge, follow its latest version, name an open successor and never require a cancelled task.
CREATE FUNCTION workflow_dependency_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  ELSIF NEW."version" <> 1 OR NOT NEW."required" THEN
    RAISE EXCEPTION 'invalid first dependency amendment' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WorkflowTaskDependencyRevision_guard" BEFORE INSERT ON "WorkflowTaskDependencyRevision"
  FOR EACH ROW EXECUTE FUNCTION workflow_dependency_revision_guard();

-- At commit the amendment binds saved task revisions, the graph stays within bounds and stays acyclic.
CREATE FUNCTION workflow_dependency_graph_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "WorkflowTaskBinding" WHERE "firmId" = NEW."firmId" AND id = NEW."successorBindingId" AND "revision" >= NEW."taskRevision")
     OR NOT EXISTS (SELECT 1 FROM "WorkflowTaskBinding" WHERE "firmId" = NEW."firmId" AND id = NEW."predecessorBindingId" AND "revision" >= NEW."predecessorRevision") THEN
    RAISE EXCEPTION 'dependency change must bind the saved task revisions' USING ERRCODE = '23514';
  END IF;
  IF (SELECT count(*) FROM "WorkflowTaskBinding" WHERE "firmId" = NEW."firmId" AND "engagementId" = NEW."engagementId") > 500
     OR (SELECT count(*) FROM "WorkflowTaskEffectiveDependency" WHERE "firmId" = NEW."firmId" AND "engagementId" = NEW."engagementId") > 4000 THEN
    RAISE EXCEPTION 'workflow dependency graph exceeds the supported bound' USING ERRCODE = '23514';
  END IF;
  IF NEW."required" AND EXISTS (
    WITH RECURSIVE reachable(id) AS (
      SELECT NEW."successorBindingId"
      UNION
      SELECT e."successorBindingId" FROM "WorkflowTaskEffectiveDependency" e JOIN reachable r ON e."predecessorBindingId" = r.id
       WHERE e."firmId" = NEW."firmId" AND e."engagementId" = NEW."engagementId")
    SELECT 1 FROM reachable WHERE id = NEW."predecessorBindingId") THEN
    RAISE EXCEPTION 'workflow dependency graph must be acyclic' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER "WorkflowTaskDependencyRevision_graph" AFTER INSERT ON "WorkflowTaskDependencyRevision"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workflow_dependency_graph_guard();
