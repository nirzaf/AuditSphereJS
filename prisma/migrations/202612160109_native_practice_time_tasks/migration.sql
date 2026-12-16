-- Standalone engagement-scoped practice tasks are not workflow bindings.
ALTER TABLE "WorkTask" ADD CONSTRAINT "WorkTask_exact_scope_key"
 UNIQUE ("firmId", "clientId", "engagementId", "id");

CREATE TABLE "NativePracticeTimeTask" (
 "workTaskId" uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,
 "clientId" uuid NOT NULL,
 "engagementId" uuid NOT NULL,
 "createdByUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
 "createdAt" timestamptz(6) NOT NULL,
 CONSTRAINT "NativePracticeTimeTask_exact_scope_key" UNIQUE ("firmId", "clientId", "engagementId", "workTaskId"),
 CONSTRAINT "NativePracticeTimeTask_exact_work_task_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId", "workTaskId")
   REFERENCES "WorkTask" ("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT
);

CREATE FUNCTION native_practice_time_task_origin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task "WorkTask"%ROWTYPE;
BEGIN
 -- Both claim paths write-lock the same tuple, including at REPEATABLE READ:
 -- a conflicting claimant either sees the committed origin or gets a retryable
 -- serialization failure instead of trusting an older repeatable snapshot.
 UPDATE "WorkTask" AS t SET "status" = t."status"
 WHERE "id" = NEW."workTaskId" AND "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
   AND "engagementId" = NEW."engagementId" RETURNING * INTO task;
 IF NOT FOUND OR task.status <> 'IN_PROGRESS' OR task.phase <> 'UNASSIGNED' OR task."completedAt" IS NOT NULL OR
    task."assigneeUserId" IS DISTINCT FROM NEW."createdByUserId" OR task."createdAt" IS DISTINCT FROM NEW."createdAt" OR
    task."mappingVersionId" IS NOT NULL OR task."fsliCode" IS NOT NULL OR task."riskArea" IS NOT NULL OR
    length(btrim(task.title)) < 1 OR (task."dueDate" IS NOT NULL AND task."dueDate" NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31') OR
    EXISTS (SELECT 1 FROM "WorkflowTaskBinding" b WHERE b."workTaskId" = NEW."workTaskId") THEN
   RAISE EXCEPTION 'native practice time task must be the exact standalone self-assigned task' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "NativePracticeTimeTask_origin" BEFORE INSERT ON "NativePracticeTimeTask"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_task_origin();
CREATE TRIGGER "NativePracticeTimeTask_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePracticeTimeTask"
 FOR EACH STATEMENT EXECUTE FUNCTION native_practice_time_immutable();

CREATE FUNCTION workflow_task_no_standalone_time_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE "WorkTask" AS t SET "status" = t."status"
 WHERE "id" = NEW."workTaskId" AND "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
   AND "engagementId" = NEW."engagementId";
 IF EXISTS (SELECT 1 FROM "NativePracticeTimeTask" t WHERE t."workTaskId" = NEW."workTaskId") THEN
   RAISE EXCEPTION 'standalone practice time task cannot gain a workflow binding' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
-- Existing WorkflowTaskBinding_guard already forbids changes to the binding identity on UPDATE.
CREATE TRIGGER "WorkflowTaskBinding_time_task_exclusion" BEFORE INSERT ON "WorkflowTaskBinding"
 FOR EACH ROW EXECUTE FUNCTION workflow_task_no_standalone_time_origin();

CREATE FUNCTION native_practice_time_task_keep_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD IS DISTINCT FROM NEW AND EXISTS (
  SELECT 1 FROM "NativePracticeTimeTask" t WHERE t."workTaskId" = OLD.id
 ) THEN
   RAISE EXCEPTION 'standalone native practice time task is immutable' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "WorkTask_time_task_guard" BEFORE UPDATE ON "WorkTask"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_task_keep_origin();

ALTER TABLE "NativePracticeTimeEntry" ALTER COLUMN "workflowTaskBindingId" DROP NOT NULL,
 ADD COLUMN "nativeTimeTaskId" uuid,
 ADD CONSTRAINT "NativePracticeTimeEntry_exactly_one_task_source_check" CHECK (
   ("workflowTaskBindingId" IS NULL) <> ("nativeTimeTaskId" IS NULL)
   AND ("nativeTimeTaskId" IS NULL OR "nativeTimeTaskId" = "workTaskId")
 ),
 ADD CONSTRAINT "NativePracticeTimeEntry_native_time_task_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId", "nativeTimeTaskId")
   REFERENCES "NativePracticeTimeTask" ("firmId", "clientId", "engagementId", "workTaskId") ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION native_practice_time_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task "WorkTask"%ROWTYPE; binding "WorkflowTaskBinding"%ROWTYPE; standalone "NativePracticeTimeTask"%ROWTYPE;
BEGIN
 SELECT * INTO task FROM "WorkTask" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
   AND "engagementId" = NEW."engagementId" AND id = NEW."workTaskId" FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF; -- Exact scoped FKs and XOR check reject this row.
 IF NEW."workflowTaskBindingId" IS NOT NULL THEN
   SELECT * INTO binding FROM "WorkflowTaskBinding" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
     AND "engagementId" = NEW."engagementId" AND id = NEW."workflowTaskBindingId" AND "workTaskId" = task.id FOR UPDATE;
   IF NOT FOUND THEN RETURN NEW; END IF; -- Retain the 108 composite FK failure.
   IF binding."heldAt" IS NOT NULL OR
      task."assigneeUserId" IS DISTINCT FROM binding."assigneeUserIdSnapshot" THEN
     RAISE EXCEPTION 'native time requires the exact open task snapshot' USING ERRCODE = '23514';
   END IF;
 ELSE
   SELECT * INTO standalone FROM "NativePracticeTimeTask" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
     AND "engagementId" = NEW."engagementId" AND "workTaskId" = NEW."nativeTimeTaskId" AND "workTaskId" = task.id;
   IF NOT FOUND OR task.status <> 'IN_PROGRESS' OR
      task."assigneeUserId" IS DISTINCT FROM standalone."createdByUserId" OR
      task."createdAt" IS DISTINCT FROM standalone."createdAt" THEN
     RAISE EXCEPTION 'native time requires the exact standalone task snapshot' USING ERRCODE = '23514';
   END IF;
 END IF;
 IF task.status NOT IN ('OPEN','IN_PROGRESS') OR
   task."assigneeUserId" IS DISTINCT FROM NEW."assigneeUserIdSnapshot" OR
   task.phase IS DISTINCT FROM NEW.phase OR task."riskArea" IS DISTINCT FROM NEW."riskArea" OR
   task."mappingVersionId" IS DISTINCT FROM NEW."mappingVersionId" OR task."fsliCode" IS DISTINCT FROM NEW."fsliCode" THEN
   RAISE EXCEPTION 'native time requires the exact open task snapshot' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
