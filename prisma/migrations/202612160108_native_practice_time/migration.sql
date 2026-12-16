-- Separate nonbillable task time. No T140, invoice, budget or ledger mutation.
ALTER TABLE "WorkflowTaskBinding" ADD CONSTRAINT "WorkflowTaskBinding_exact_work_task_key"
 UNIQUE ("firmId","clientId","engagementId","id","workTaskId");
CREATE TABLE "NativePracticeTimeEntry" (
 "id" uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "workflowTaskBindingId" uuid NOT NULL, "workTaskId" uuid NOT NULL,
 "ownerUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
 "assigneeUserIdSnapshot" uuid REFERENCES "User"("id") ON DELETE RESTRICT,
 "workDate" date NOT NULL, "startMinute" integer NOT NULL, "durationMinutes" integer NOT NULL,
 "role" text NOT NULL, "activity" text NOT NULL, "phase" varchar(40) NOT NULL,
 "riskArea" varchar(120), "mappingVersionId" uuid, "fsliCode" varchar(100),
 "billable" boolean NOT NULL DEFAULT false CHECK (NOT "billable"),
 "narrative" text NOT NULL, "narrativeVisibility" text NOT NULL CHECK ("narrativeVisibility" = 'INTERNAL'),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT "NativePracticeTimeEntry_firmId_id_key" UNIQUE ("firmId","id"),
 FOREIGN KEY ("firmId","clientId","engagementId","workflowTaskBindingId","workTaskId")
   REFERENCES "WorkflowTaskBinding"("firmId","clientId","engagementId","id","workTaskId") ON DELETE RESTRICT,
 CHECK ("workDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 CHECK ("durationMinutes" BETWEEN 1 AND 1440 AND "startMinute" BETWEEN 0 AND 1439 AND "startMinute" + "durationMinutes" <= 1440),
 CHECK (length(btrim("role")) > 0 AND length(btrim("activity")) > 0 AND length(btrim("phase")) > 0)
);
-- The prior consolidation migration installs btree_gist. All retained states are
-- active for overlap: this slice has no superseded/correction path.
ALTER TABLE "NativePracticeTimeEntry" ADD CONSTRAINT "NativePracticeTimeEntry_owner_interval_excl"
 EXCLUDE USING gist ("firmId" WITH =, "ownerUserId" WITH =, "workDate" WITH =,
   int4range("startMinute", "startMinute" + "durationMinutes", '[)') WITH &&);
CREATE INDEX "NativePracticeTimeEntry_owner_history_idx"
 ON "NativePracticeTimeEntry" ("firmId","ownerUserId","workDate" DESC,"createdAt" DESC,"id" DESC);
CREATE INDEX "NativePracticeTimeEntry_scope_workdate_idx"
 ON "NativePracticeTimeEntry" ("firmId","clientId","engagementId","workDate","id");
CREATE TABLE "NativePracticeTimeEvent" (
 "id" uuid PRIMARY KEY, "firmId" uuid NOT NULL, "entryId" uuid NOT NULL,
 "sequence" integer NOT NULL CHECK ("sequence" >= 1),
 "submissionRound" integer NOT NULL CHECK ("submissionRound" >= 0),
 "action" text NOT NULL CHECK ("action" IN ('DRAFT_CREATED','SUBMITTED','RETURNED','APPROVED')),
 "actorUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
 "reason" text, "occurredAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT "NativePracticeTimeEvent_sequence_key" UNIQUE ("firmId","entryId","sequence"),
 FOREIGN KEY ("firmId","entryId") REFERENCES "NativePracticeTimeEntry"("firmId","id") ON DELETE RESTRICT,
 CHECK (CASE WHEN "action" = 'RETURNED' THEN "reason" IS NOT NULL AND
  "reason" = btrim("reason") AND length("reason") BETWEEN 1 AND 2000 ELSE "reason" IS NULL END)
);
-- Task identity is a composite FK. Also bind the retained facts to the
-- original task under lock, not the current mutable assignee after a handoff.
CREATE FUNCTION native_practice_time_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task "WorkTask"%ROWTYPE; binding "WorkflowTaskBinding"%ROWTYPE;
BEGIN
 SELECT * INTO task FROM "WorkTask" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
   AND "engagementId" = NEW."engagementId" AND id = NEW."workTaskId" FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF; -- the composite foreign key rejects this scope
 SELECT * INTO binding FROM "WorkflowTaskBinding" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
   AND "engagementId" = NEW."engagementId" AND id = NEW."workflowTaskBindingId" AND "workTaskId" = task.id FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF task.status NOT IN ('OPEN','IN_PROGRESS') OR binding."heldAt" IS NOT NULL OR
   task."assigneeUserId" IS DISTINCT FROM NEW."assigneeUserIdSnapshot" OR
   task."assigneeUserId" IS DISTINCT FROM binding."assigneeUserIdSnapshot" OR
   task.phase IS DISTINCT FROM NEW.phase OR task."riskArea" IS DISTINCT FROM NEW."riskArea" OR
   task."mappingVersionId" IS DISTINCT FROM NEW."mappingVersionId" OR task."fsliCode" IS DISTINCT FROM NEW."fsliCode" THEN
   RAISE EXCEPTION 'native time requires the exact open task snapshot' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "NativePracticeTimeEntry_snapshot" BEFORE INSERT ON "NativePracticeTimeEntry"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_snapshot();

CREATE FUNCTION native_practice_time_event_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id uuid; created timestamptz; prior "NativePracticeTimeEvent"%ROWTYPE;
BEGIN
 -- Entry content is immutable. The API serializes commands at firm/task locks;
 -- the unique event sequence independently rejects competing successors.
 SELECT "ownerUserId", "createdAt" INTO STRICT owner_id, created FROM "NativePracticeTimeEntry"
  WHERE "firmId" = NEW."firmId" AND "id" = NEW."entryId";
 SELECT * INTO prior FROM "NativePracticeTimeEvent"
  WHERE "firmId" = NEW."firmId" AND "entryId" = NEW."entryId" ORDER BY "sequence" DESC LIMIT 1;
 IF NOT FOUND THEN
  IF NEW."sequence" = 1 AND NEW."submissionRound" = 0 AND NEW."action" = 'DRAFT_CREATED'
    AND NEW."actorUserId" = owner_id AND NEW."occurredAt" >= created THEN RETURN NEW; END IF;
 ELSIF NEW."sequence"::bigint = prior."sequence"::bigint + 1 AND NEW."occurredAt" >= prior."occurredAt" THEN
  IF NEW."action" = 'SUBMITTED' AND prior."action" IN ('DRAFT_CREATED','RETURNED')
    AND NEW."submissionRound"::bigint = prior."submissionRound"::bigint + 1 THEN RETURN NEW; END IF;
  IF NEW."action" IN ('RETURNED','APPROVED') AND prior."action" = 'SUBMITTED'
    AND NEW."submissionRound" = prior."submissionRound" AND NEW."actorUserId" <> owner_id THEN RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'invalid native time lifecycle transition' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER "NativePracticeTimeEvent_insert_guard" BEFORE INSERT ON "NativePracticeTimeEvent"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_event_transition();
CREATE FUNCTION native_practice_time_require_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM "NativePracticeTimeEvent" e WHERE e."firmId" = NEW."firmId"
  AND e."entryId" = NEW."id" AND e."sequence" = 1 AND e."action" = 'DRAFT_CREATED') THEN
  RAISE EXCEPTION 'native time entry requires an immutable draft origin' USING ERRCODE = '23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "NativePracticeTimeEntry_origin_guard" AFTER INSERT ON "NativePracticeTimeEntry"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION native_practice_time_require_origin();
CREATE FUNCTION native_practice_time_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'native time records are append-only' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER "NativePracticeTimeEntry_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePracticeTimeEntry"
 FOR EACH STATEMENT EXECUTE FUNCTION native_practice_time_immutable();
CREATE TRIGGER "NativePracticeTimeEvent_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePracticeTimeEvent"
 FOR EACH STATEMENT EXECUTE FUNCTION native_practice_time_immutable();
