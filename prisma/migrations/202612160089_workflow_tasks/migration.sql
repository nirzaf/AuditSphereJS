-- Engagement workflow tasks (source WorkTask, WorkflowTaskBinding and WorkflowTaskActivity, docs/parity D-P46). A work
-- task is an operational record only: completing one never satisfies a professional, lifecycle, release or archive gate.
-- Each engagement workflow task has exactly one binding, which carries its workflow phase, ordering, request identity,
-- assignment source and revision; every change advances that revision by exactly one and writes one immutable activity.
CREATE TABLE "WorkTask" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "clientId" UUID,
  "engagementId" UUID,
  "title" VARCHAR(300) NOT NULL,
  "status" VARCHAR(20) NOT NULL,
  "assigneeUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "dueDate" DATE,
  "phase" VARCHAR(20) NOT NULL DEFAULT 'UNASSIGNED',
  "riskArea" VARCHAR(120),
  "mappingVersionId" UUID,
  "fsliCode" VARCHAR(100),
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "completedAt" TIMESTAMPTZ(6),
  CONSTRAINT "WorkTask_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "WorkTask_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkTask_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkTask_mapping_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId", "mappingVersionId")
    REFERENCES "PeriodMapping"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkTask_values_check" CHECK (
    length(trim("title")) BETWEEN 1 AND 300 AND
    "status" IN ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') AND
    ("status" = 'COMPLETED') = ("completedAt" IS NOT NULL) AND
    "phase" IN ('PLANNING', 'FIELDWORK', 'COMPLETION', 'REPORTING', 'UNASSIGNED') AND
    ("engagementId" IS NULL OR "clientId" IS NOT NULL) AND
    ("mappingVersionId" IS NULL) = ("fsliCode" IS NULL) AND
    ("mappingVersionId" IS NULL OR "engagementId" IS NOT NULL) AND
    ("fsliCode" IS NULL OR length("fsliCode") BETWEEN 1 AND 100))
);
CREATE INDEX "WorkTask_firmId_status_createdAt_idx" ON "WorkTask"("firmId", "status", "createdAt");
CREATE INDEX "WorkTask_firmId_assigneeUserId_status_idx" ON "WorkTask"("firmId", "assigneeUserId", "status");

CREATE TABLE "WorkflowTaskBinding" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "workTaskId" UUID NOT NULL,
  "phase" VARCHAR(40) NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "sourceKey" VARCHAR(160) NOT NULL,
  "creationRequestDigest" VARCHAR(64) NOT NULL,
  "generation" INTEGER NOT NULL,
  "plannedEffortMinutes" INTEGER,
  "dueDatePolicy" VARCHAR(32) NOT NULL,
  "assignedRole" VARCHAR(40),
  "assigneeUserIdSnapshot" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "assignmentSource" VARCHAR(40) NOT NULL,
  "requiredTask" BOOLEAN,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "createdByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "revision" BIGINT NOT NULL,
  "heldAt" TIMESTAMPTZ(6),
  "holdReason" VARCHAR(2000),
  CONSTRAINT "WorkflowTaskBinding_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "WorkflowTaskBinding_scope_id_key" UNIQUE ("firmId", "clientId", "engagementId", "id"),
  CONSTRAINT "WorkflowTaskBinding_firmId_workTaskId_key" UNIQUE ("firmId", "workTaskId"),
  CONSTRAINT "WorkflowTaskBinding_source_generation_key" UNIQUE ("firmId", "engagementId", "sourceKey", "generation"),
  CONSTRAINT "WorkflowTaskBinding_task_fkey" FOREIGN KEY ("firmId", "workTaskId") REFERENCES "WorkTask"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskBinding_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskBinding_values_check" CHECK (
    "phase" IN ('CLIENT_ONBOARDING', 'AUDIT_PLANNING', 'AUDIT_FIELDWORK', 'MANAGER_REVIEW', 'PARTNER_SIGNOFF', 'REPORT_DELIVERY', 'ARCHIVE_CLOSE') AND
    "ordinal" BETWEEN 1 AND 100000 AND "generation" >= 1 AND "revision" BETWEEN 1 AND 9007199254740991 AND
    ("plannedEffortMinutes" IS NULL OR "plannedEffortMinutes" BETWEEN 1 AND 1000000) AND
    "dueDatePolicy" IN ('MANUAL', 'FIXED', 'TEMPLATE_OFFSET') AND
    "assignmentSource" IN ('MANUAL', 'TEMPLATE', 'MANUAL_REASSIGNMENT', 'AUTOMATION') AND
    ("assignedRole" IS NULL OR "assignedRole" IN ('ENGAGEMENT_PARTNER', 'AUDIT_MANAGER', 'SENIOR_AUDITOR', 'STAFF_ASSOCIATE')) AND
    length("sourceKey") BETWEEN 1 AND 160 AND "creationRequestDigest" ~ '^[0-9a-f]{64}$' AND
    ("heldAt" IS NULL) = ("holdReason" IS NULL) AND
    ("holdReason" IS NULL OR length(trim("holdReason")) BETWEEN 1 AND 2000))
);
CREATE INDEX "WorkflowTaskBinding_firmId_engagementId_phase_ordinal_idx" ON "WorkflowTaskBinding"("firmId", "engagementId", "phase", "ordinal");
CREATE INDEX "WorkflowTaskBinding_firmId_assigneeUserIdSnapshot_phase_idx" ON "WorkflowTaskBinding"("firmId", "assigneeUserIdSnapshot", "phase");

CREATE TABLE "WorkflowTaskActivity" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "workTaskId" UUID NOT NULL,
  "workflowTaskBindingId" UUID NOT NULL,
  "kind" VARCHAR(32) NOT NULL,
  "actorUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "assigneeUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "taskRevision" BIGINT NOT NULL,
  "previousDueDate" DATE,
  "newDueDate" DATE,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  "reason" VARCHAR(2000),
  CONSTRAINT "WorkflowTaskActivity_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "WorkflowTaskActivity_task_fkey" FOREIGN KEY ("firmId", "workTaskId") REFERENCES "WorkTask"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskActivity_binding_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId", "workflowTaskBindingId")
    REFERENCES "WorkflowTaskBinding"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskActivity_values_check" CHECK (
    "kind" IN ('TASK_CREATED', 'TASK_ASSIGNED', 'TASK_REASSIGNED', 'TASK_COMPLETED', 'TASK_DUE_DATE_CHANGED',
      'TASK_EVIDENCE_RULE_CHANGED', 'TASK_DEPENDENCIES_CHANGED', 'TASK_CANCELLED', 'TASK_REOPENED', 'TASK_SUSPENDED', 'TASK_RESUMED') AND
    "taskRevision" >= 1 AND
    ("kind" IN ('TASK_ASSIGNED', 'TASK_REASSIGNED')) = ("assigneeUserId" IS NOT NULL) AND
    ("kind" = 'TASK_DUE_DATE_CHANGED') = ("previousDueDate" IS DISTINCT FROM "newDueDate") AND
    ("kind" IN ('TASK_CANCELLED', 'TASK_REOPENED', 'TASK_SUSPENDED', 'TASK_RESUMED')) =
      ("reason" IS NOT NULL AND length(trim("reason")) BETWEEN 1 AND 2000))
);
CREATE INDEX "WorkflowTaskActivity_firmId_engagementId_occurredAt_id_idx" ON "WorkflowTaskActivity"("firmId", "engagementId", "occurredAt", "id");
CREATE INDEX "WorkflowTaskActivity_firmId_workTaskId_occurredAt_id_idx" ON "WorkflowTaskActivity"("firmId", "workTaskId", "occurredAt", "id");

-- Task history is retained: a work task and its binding are never deleted.
CREATE FUNCTION workflow_task_retained() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'workflow task history is retained' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "WorkTask_retained" BEFORE DELETE ON "WorkTask" FOR EACH ROW EXECUTE FUNCTION workflow_task_retained();

-- A task's scope never moves, and a bound task changes only with its binding's revision.
CREATE FUNCTION work_task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" IS DISTINCT FROM OLD."clientId" OR
     NEW."engagementId" IS DISTINCT FROM OLD."engagementId" OR NEW."createdAt" <> OLD."createdAt" OR
     NEW."mappingVersionId" IS DISTINCT FROM OLD."mappingVersionId" OR NEW."fsliCode" IS DISTINCT FROM OLD."fsliCode" THEN
    RAISE EXCEPTION 'work task scope and attribution are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WorkTask_guard" BEFORE UPDATE ON "WorkTask" FOR EACH ROW EXECUTE FUNCTION work_task_guard();

CREATE FUNCTION workflow_task_binding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'workflow task history is retained' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "WorkTask" t WHERE t."firmId" = NEW."firmId" AND t."id" = NEW."workTaskId"
                   AND t."clientId" = NEW."clientId" AND t."engagementId" = NEW."engagementId") THEN
      RAISE EXCEPTION 'workflow task binding must match its task scope' USING ERRCODE = '23514';
    END IF;
    IF NEW."revision" <> 1 THEN
      RAISE EXCEPTION 'workflow task binding starts at revision 1' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" <> OLD."clientId" OR
     NEW."engagementId" <> OLD."engagementId" OR NEW."workTaskId" <> OLD."workTaskId" OR NEW."phase" <> OLD."phase" OR
     NEW."ordinal" <> OLD."ordinal" OR NEW."sourceKey" <> OLD."sourceKey" OR
     NEW."creationRequestDigest" <> OLD."creationRequestDigest" OR NEW."generation" <> OLD."generation" OR
     NEW."plannedEffortMinutes" IS DISTINCT FROM OLD."plannedEffortMinutes" OR NEW."dueDatePolicy" <> OLD."dueDatePolicy" OR
     NEW."assignedRole" IS DISTINCT FROM OLD."assignedRole" OR NEW."requiredTask" IS DISTINCT FROM OLD."requiredTask" OR
     NEW."createdAt" <> OLD."createdAt" OR NEW."createdByUserId" <> OLD."createdByUserId" THEN
    RAISE EXCEPTION 'workflow task binding identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'workflow task binding revision must advance by exactly one' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WorkflowTaskBinding_guard" BEFORE INSERT OR UPDATE OR DELETE ON "WorkflowTaskBinding"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_binding_guard();

-- Activity is append-only and always names its exact task binding at the binding's current revision.
CREATE FUNCTION workflow_task_activity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "WorkflowTaskBinding" b WHERE b."firmId" = NEW."firmId" AND b."clientId" = NEW."clientId"
                   AND b."engagementId" = NEW."engagementId" AND b."id" = NEW."workflowTaskBindingId"
                   AND b."workTaskId" = NEW."workTaskId" AND b."revision" = NEW."taskRevision") THEN
      RAISE EXCEPTION 'workflow task activity must match its exact task binding' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'workflow task activity is append-only' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "WorkflowTaskActivity_guard" BEFORE INSERT OR UPDATE OR DELETE ON "WorkflowTaskActivity"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_activity_guard();
