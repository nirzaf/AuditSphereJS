-- Time-change receipts never rewrite retained entry content, lifecycle events, or financial records.
ALTER TABLE "NativePracticeTimeEntry" ADD CONSTRAINT "NativePracticeTimeEntry_exact_scope_key"
 UNIQUE ("firmId","clientId","engagementId","id");

CREATE TABLE "NativePracticeTimeCurrent" (
 "entryId" uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "ownerUserId" uuid NOT NULL, "workDate" date NOT NULL, "startMinute" integer NOT NULL, "durationMinutes" integer NOT NULL,
 "activity" text NOT NULL, "narrative" text NOT NULL,
 "status" text NOT NULL CHECK ("status" IN ('DRAFT','RETURNED','SUBMITTED','APPROVED','SUPERSEDED')),
 "revision" bigint NOT NULL CHECK ("revision" >= 1), "supersedesEntryId" uuid, "correctionReason" text,
 FOREIGN KEY ("firmId","clientId","engagementId","entryId")
  REFERENCES "NativePracticeTimeEntry"("firmId","clientId","engagementId","id") ON DELETE RESTRICT,
 FOREIGN KEY ("firmId","clientId","engagementId","supersedesEntryId")
  REFERENCES "NativePracticeTimeEntry"("firmId","clientId","engagementId","id") ON DELETE RESTRICT,
 CHECK (("supersedesEntryId" IS NULL) = ("correctionReason" IS NULL)),
 CHECK ("workDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 CHECK ("durationMinutes" BETWEEN 1 AND 1440 AND "startMinute" BETWEEN 0 AND 1439 AND "startMinute" + "durationMinutes" <= 1440)
);
ALTER TABLE "NativePracticeTimeCurrent" ADD CONSTRAINT "NativePracticeTimeCurrent_active_interval_excl"
 EXCLUDE USING gist ("firmId" WITH =,"ownerUserId" WITH =,"workDate" WITH =,
  int4range("startMinute","startMinute"+"durationMinutes",'[)') WITH &&) WHERE ("status" <> 'SUPERSEDED');
INSERT INTO "NativePracticeTimeCurrent"
 ("entryId","firmId","clientId","engagementId","ownerUserId","workDate","startMinute","durationMinutes","activity","narrative","status","revision")
 SELECT e.id,e."firmId",e."clientId",e."engagementId",e."ownerUserId",e."workDate",e."startMinute",e."durationMinutes",e.activity,e.narrative,
  CASE head.action WHEN 'DRAFT_CREATED' THEN 'DRAFT' ELSE head.action END,1
 FROM "NativePracticeTimeEntry" e LEFT JOIN LATERAL (
  SELECT h.action FROM "NativePracticeTimeEvent" h WHERE (h."firmId",h."entryId")=(e."firmId",e.id)
  ORDER BY h.sequence DESC LIMIT 1
 ) head ON true;
ALTER TABLE "NativePracticeTimeEntry" DROP CONSTRAINT "NativePracticeTimeEntry_owner_interval_excl";

CREATE TABLE "NativePracticeTimeChangeReceipt" (
 "id" uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "sourceEntryId" uuid NOT NULL, "resultEntryId" uuid NOT NULL,
 "requestId" uuid NOT NULL CHECK ("requestId" <> '00000000-0000-0000-0000-000000000000'),
 "actorUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT, "actorName" text,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch" >= 0),
 "requestHash" varchar(64) NOT NULL CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
 "kind" text NOT NULL CHECK ("kind" IN ('EDIT_UNAPPROVED','CORRECT_APPROVED')),
 "sourceRevision" bigint NOT NULL CHECK ("sourceRevision" BETWEEN 1 AND 9223372036854775806),
 "resultRevision" bigint NOT NULL DEFAULT 0, "reason" text NOT NULL CHECK (length(btrim("reason")) BETWEEN 1 AND 2000),
 "sourceStatus" text NOT NULL DEFAULT '', "resultStatus" text NOT NULL DEFAULT '',
 "beforeJson" text NOT NULL DEFAULT '', "sourceAfterJson" text NOT NULL DEFAULT '', "resultJson" text NOT NULL DEFAULT '',
 "workDate" date NOT NULL CHECK ("workDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 "startMinute" integer NOT NULL, "durationMinutes" integer NOT NULL,
 "activity" text NOT NULL CHECK (length(btrim("activity")) BETWEEN 1 AND 20000),
 "narrative" text NOT NULL CHECK (length("narrative") <= 2000),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT "NativePracticeTimeChangeReceipt_request_key" UNIQUE ("firmId","actorUserId","requestId"),
 FOREIGN KEY ("firmId","clientId","engagementId","sourceEntryId")
  REFERENCES "NativePracticeTimeEntry"("firmId","clientId","engagementId","id") ON DELETE RESTRICT,
 -- A correction result is created atomically by the receipt's AFTER trigger.
 FOREIGN KEY ("firmId","clientId","engagementId","resultEntryId")
  REFERENCES "NativePracticeTimeEntry"("firmId","clientId","engagementId","id") ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
 CHECK ("durationMinutes" BETWEEN 1 AND 1440 AND "startMinute" BETWEEN 0 AND 1439 AND "startMinute"+"durationMinutes" <=1440),
 CHECK ("resultRevision" = "sourceRevision"+1),
 CHECK (octet_length("beforeJson") BETWEEN 1 AND 64000 AND octet_length("sourceAfterJson") BETWEEN 1 AND 64000
  AND octet_length("resultJson") BETWEEN 1 AND 64000),
 CHECK (("kind"='EDIT_UNAPPROVED' AND "sourceEntryId"="resultEntryId" AND "sourceStatus" IN ('DRAFT','RETURNED') AND "resultStatus"="sourceStatus") OR
  ("kind"='CORRECT_APPROVED' AND "sourceEntryId"<>"resultEntryId" AND "sourceStatus"='APPROVED' AND "resultStatus"='DRAFT'))
);
CREATE UNIQUE INDEX native_practice_time_correction_source ON "NativePracticeTimeChangeReceipt" ("sourceEntryId") WHERE ("kind"='CORRECT_APPROVED');
CREATE UNIQUE INDEX native_practice_time_correction_result ON "NativePracticeTimeChangeReceipt" ("resultEntryId") WHERE ("kind"='CORRECT_APPROVED');
CREATE INDEX "NativePracticeTimeChangeReceipt_source_history_idx"
 ON "NativePracticeTimeChangeReceipt" ("firmId","clientId","engagementId","sourceEntryId","createdAt" DESC,"id" DESC);
CREATE INDEX "NativePracticeTimeChangeReceipt_result_history_idx"
 ON "NativePracticeTimeChangeReceipt" ("firmId","clientId","engagementId","resultEntryId","createdAt" DESC,"id" DESC);
CREATE TRIGGER "NativePracticeTimeChangeReceipt_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePracticeTimeChangeReceipt"
 FOR EACH STATEMENT EXECUTE FUNCTION native_practice_time_immutable();

CREATE FUNCTION native_practice_time_change_snapshot(e public."NativePracticeTimeEntry", c public."NativePracticeTimeCurrent")
 RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('id',e.id,'firmId',e."firmId",'clientId',e."clientId",'engagementId',e."engagementId",
 'workTaskId',e."workTaskId",'workflowTaskBindingId',e."workflowTaskBindingId",'nativeTimeTaskId',e."nativeTimeTaskId",
 'ownerUserId',e."ownerUserId",'assigneeUserIdSnapshot',e."assigneeUserIdSnapshot",
 'workDate',to_char(c."workDate",'YYYY-MM-DD'),'startMinute',c."startMinute",'durationMinutes',c."durationMinutes",
 'activity',c.activity,'narrative',c.narrative,'role',e.role,'phase',e.phase,'riskArea',e."riskArea",
 'mappingVersionId',e."mappingVersionId",'fsliCode',e."fsliCode",'billable',e.billable,'narrativeVisibility',e."narrativeVisibility",
 'status',c.status,'revision',c.revision::text,'supersedesId',c."supersedesEntryId",'correctionReason',c."correctionReason",
 'submissionRound',COALESCE((SELECT h."submissionRound" FROM public."NativePracticeTimeEvent" h WHERE (h."firmId",h."entryId")=(e."firmId",e.id) ORDER BY h.sequence DESC LIMIT 1),0),
 'submittedAt',(SELECT to_char(h."occurredAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM public."NativePracticeTimeEvent" h
  WHERE (h."firmId",h."entryId")=(e."firmId",e.id) AND h.action='SUBMITTED' ORDER BY h.sequence DESC LIMIT 1),
 'approvedAt',(SELECT to_char(h."occurredAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM public."NativePracticeTimeEvent" h
  WHERE (h."firmId",h."entryId")=(e."firmId",e.id) AND h.action='APPROVED' ORDER BY h.sequence DESC LIMIT 1),
 'approvedByUserId',(SELECT h."actorUserId" FROM public."NativePracticeTimeEvent" h WHERE (h."firmId",h."entryId")=(e."firmId",e.id)
  AND h.action='APPROVED' ORDER BY h.sequence DESC LIMIT 1),
 'lastReturnReason',(SELECT h.reason FROM public."NativePracticeTimeEvent" h WHERE (h."firmId",h."entryId")=(e."firmId",e.id)
  AND h.action='RETURNED' ORDER BY h.sequence DESC LIMIT 1),
 'createdAt',to_char(e."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
$$;
REVOKE ALL ON FUNCTION native_practice_time_change_snapshot(public."NativePracticeTimeEntry",public."NativePracticeTimeCurrent") FROM PUBLIC;

CREATE FUNCTION native_practice_time_change_prepare() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE origin public."NativePracticeTimeEntry"%ROWTYPE; prior public."NativePracticeTimeCurrent"%ROWTYPE;
 revised public."NativePracticeTimeCurrent"%ROWTYPE; successor public."NativePracticeTimeEntry"%ROWTYPE;
BEGIN
 SELECT * INTO origin FROM public."NativePracticeTimeEntry" e
 WHERE (e."firmId",e."clientId",e."engagementId",e.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."sourceEntryId");
 IF NOT FOUND THEN RAISE EXCEPTION 'time-change source scope mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT 1 FROM public."NativePracticeTimeChangeReceipt" r
  WHERE (r."firmId",r."actorUserId",r."requestId")=(NEW."firmId",NEW."actorUserId",NEW."requestId")) THEN
   RAISE EXCEPTION 'duplicate native time-change request needs application replay' USING ERRCODE='23505';
 END IF;
 SELECT * INTO prior FROM public."NativePracticeTimeCurrent" c WHERE c."entryId"=origin.id FOR UPDATE;
 IF NOT FOUND OR prior.revision<>NEW."sourceRevision" OR prior.revision>=9223372036854775807 THEN
   RAISE EXCEPTION 'native time-change source revision is stale' USING ERRCODE='23514';
 END IF;
 IF NEW.kind NOT IN ('EDIT_UNAPPROVED','CORRECT_APPROVED') OR
    (NEW.kind='EDIT_UNAPPROVED' AND (prior.status NOT IN ('DRAFT','RETURNED') OR NEW."resultEntryId"<>origin.id)) OR
    (NEW.kind='CORRECT_APPROVED' AND (prior.status<>'APPROVED' OR NEW."resultEntryId"=origin.id)) THEN
   RAISE EXCEPTION 'invalid native time-change source state' USING ERRCODE='23514';
 END IF;
 NEW."createdAt" := clock_timestamp();
 NEW."sourceStatus" := prior.status;
 NEW."resultRevision" := prior.revision+1;
 NEW."resultStatus" := CASE WHEN NEW.kind='CORRECT_APPROVED' THEN 'DRAFT' ELSE prior.status END;
 SELECT u."displayName" INTO NEW."actorName" FROM public."User" u WHERE u.id=NEW."actorUserId";
 NEW."beforeJson" := public.native_practice_time_change_snapshot(origin,prior)::text;
 revised := prior;
 revised."workDate" := NEW."workDate"; revised."startMinute" := NEW."startMinute";
 revised."durationMinutes" := NEW."durationMinutes"; revised.activity := NEW.activity; revised.narrative := NEW.narrative;
 revised.revision := NEW."resultRevision";
 IF NEW.kind='EDIT_UNAPPROVED' THEN
   NEW."resultJson" := public.native_practice_time_change_snapshot(origin,revised)::text;
   NEW."sourceAfterJson" := NEW."resultJson";
 ELSE
   prior.status := 'SUPERSEDED';
   NEW."sourceAfterJson" := public.native_practice_time_change_snapshot(origin,prior)::text;
   successor := origin; successor.id := NEW."resultEntryId"; successor."createdAt" := NEW."createdAt";
   revised.status := 'DRAFT'; revised."supersedesEntryId" := origin.id; revised."correctionReason" := NEW.reason;
   NEW."resultJson" := public.native_practice_time_change_snapshot(successor,revised)::text;
 END IF;
 IF greatest(octet_length(NEW."beforeJson"),octet_length(NEW."sourceAfterJson"),octet_length(NEW."resultJson"))>64000 THEN
   RAISE EXCEPTION 'native time change snapshot is too large' USING ERRCODE='PT001';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION native_practice_time_change_prepare() FROM PUBLIC;
CREATE TRIGGER "NativePracticeTimeChangeReceipt_prepare" BEFORE INSERT ON "NativePracticeTimeChangeReceipt"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_change_prepare();

CREATE OR REPLACE FUNCTION native_practice_time_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE task public."WorkTask"%ROWTYPE; binding public."WorkflowTaskBinding"%ROWTYPE; standalone public."NativePracticeTimeTask"%ROWTYPE;
receipt public."NativePracticeTimeChangeReceipt"%ROWTYPE; origin public."NativePracticeTimeEntry"%ROWTYPE;
BEGIN
 SELECT * INTO receipt FROM public."NativePracticeTimeChangeReceipt" r WHERE r."resultEntryId"=NEW.id AND r.kind='CORRECT_APPROVED';
 IF FOUND THEN
   SELECT * INTO STRICT origin FROM public."NativePracticeTimeEntry" WHERE id=receipt."sourceEntryId";
   IF (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."workTaskId",NEW."workflowTaskBindingId",NEW."nativeTimeTaskId",
       NEW."ownerUserId",NEW."assigneeUserIdSnapshot",NEW.role,NEW.phase,NEW."riskArea",NEW."mappingVersionId",NEW."fsliCode",NEW.billable,NEW."narrativeVisibility")
      IS DISTINCT FROM
      (origin."firmId",origin."clientId",origin."engagementId",origin."workTaskId",origin."workflowTaskBindingId",origin."nativeTimeTaskId",
       origin."ownerUserId",origin."assigneeUserIdSnapshot",origin.role,origin.phase,origin."riskArea",origin."mappingVersionId",origin."fsliCode",origin.billable,origin."narrativeVisibility")
      OR (NEW."workDate",NEW."startMinute",NEW."durationMinutes",NEW.activity,NEW.narrative,NEW."createdAt") IS DISTINCT FROM
         (receipt."workDate",receipt."startMinute",receipt."durationMinutes",receipt.activity,receipt.narrative,receipt."createdAt") THEN
     RAISE EXCEPTION 'corrected native time provenance does not match its source' USING ERRCODE='23514';
   END IF;
   RETURN NEW;
 END IF;
 SELECT * INTO task FROM public."WorkTask" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
   AND "engagementId" = NEW."engagementId" AND id = NEW."workTaskId" FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF; -- Exact scoped FKs and XOR check reject this row.
 IF NEW."workflowTaskBindingId" IS NOT NULL THEN
   SELECT * INTO binding FROM public."WorkflowTaskBinding" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
     AND "engagementId" = NEW."engagementId" AND id = NEW."workflowTaskBindingId" AND "workTaskId" = task.id FOR UPDATE;
   IF NOT FOUND THEN RETURN NEW; END IF; -- Retain the 108 composite FK failure.
   IF binding."heldAt" IS NOT NULL OR
      task."assigneeUserId" IS DISTINCT FROM binding."assigneeUserIdSnapshot" THEN
     RAISE EXCEPTION 'native time requires the exact open task snapshot' USING ERRCODE = '23514';
   END IF;
 ELSE
   SELECT * INTO standalone FROM public."NativePracticeTimeTask" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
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

CREATE FUNCTION native_practice_time_current_origin() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE r public."NativePracticeTimeChangeReceipt"%ROWTYPE;
BEGIN
 SELECT * INTO r FROM public."NativePracticeTimeChangeReceipt" WHERE "resultEntryId"=NEW.id AND kind='CORRECT_APPROVED';
 INSERT INTO public."NativePracticeTimeCurrent"
  ("entryId","firmId","clientId","engagementId","ownerUserId","workDate","startMinute","durationMinutes",activity,narrative,status,revision,"supersedesEntryId","correctionReason")
 VALUES (NEW.id,NEW."firmId",NEW."clientId",NEW."engagementId",NEW."ownerUserId",NEW."workDate",NEW."startMinute",NEW."durationMinutes",
  NEW.activity,NEW.narrative,'DRAFT',COALESCE(r."resultRevision",1),r."sourceEntryId",r.reason);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION native_practice_time_current_origin() FROM PUBLIC;
CREATE TRIGGER "NativePracticeTimeEntry_current_origin" AFTER INSERT ON "NativePracticeTimeEntry"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_current_origin();

ALTER TABLE "NativePracticeTimeEvent" DROP CONSTRAINT "NativePracticeTimeEvent_action_check",
 ADD CONSTRAINT "NativePracticeTimeEvent_action_check"
 CHECK (action IN ('DRAFT_CREATED','CORRECTION_DRAFT_CREATED','SUBMITTED','RETURNED','APPROVED'));

CREATE OR REPLACE FUNCTION native_practice_time_event_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE entry public."NativePracticeTimeEntry"%ROWTYPE; c public."NativePracticeTimeCurrent"%ROWTYPE;
 prior public."NativePracticeTimeEvent"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT entry FROM public."NativePracticeTimeEntry" WHERE "firmId"=NEW."firmId" AND id=NEW."entryId";
 SELECT * INTO STRICT c FROM public."NativePracticeTimeCurrent" WHERE "entryId"=entry.id FOR UPDATE;
 SELECT * INTO prior FROM public."NativePracticeTimeEvent" WHERE "firmId"=NEW."firmId" AND "entryId"=NEW."entryId"
  ORDER BY sequence DESC LIMIT 1;
 IF NOT FOUND THEN
   IF NEW.sequence=1 AND NEW."submissionRound"=0 AND NEW."occurredAt">=entry."createdAt" AND c.status='DRAFT' THEN
     IF NEW.action='DRAFT_CREATED' AND c."supersedesEntryId" IS NULL AND NEW."actorUserId"=entry."ownerUserId" THEN RETURN NEW; END IF;
     IF NEW.action='CORRECTION_DRAFT_CREATED' AND c."supersedesEntryId" IS NOT NULL AND EXISTS (
       SELECT 1 FROM public."NativePracticeTimeChangeReceipt" r WHERE r.kind='CORRECT_APPROVED' AND
       (r."firmId",r."clientId",r."engagementId",r."sourceEntryId",r."resultEntryId",r."actorUserId",r."createdAt",r."resultRevision")
        =(entry."firmId",entry."clientId",entry."engagementId",c."supersedesEntryId",entry.id,NEW."actorUserId",NEW."occurredAt",c.revision)
     ) THEN RETURN NEW; END IF;
   END IF;
 ELSIF NEW.sequence::bigint=prior.sequence::bigint+1 AND NEW."occurredAt">=prior."occurredAt" THEN
   IF NEW.action='SUBMITTED' AND c.status IN ('DRAFT','RETURNED') AND
      prior.action IN ('DRAFT_CREATED','CORRECTION_DRAFT_CREATED','RETURNED') AND
      NEW."submissionRound"::bigint=prior."submissionRound"::bigint+1 THEN
     RETURN NEW;
   END IF;
   IF NEW.action IN ('RETURNED','APPROVED') AND c.status='SUBMITTED' AND prior.action='SUBMITTED' AND
      NEW."submissionRound"=prior."submissionRound" AND NEW."actorUserId"<>entry."ownerUserId" THEN
     RETURN NEW;
   END IF;
 END IF;
 RAISE EXCEPTION 'invalid native time lifecycle transition' USING ERRCODE='23514';
END $$;
REVOKE ALL ON FUNCTION native_practice_time_event_transition() FROM PUBLIC;

-- PostgreSQL may run BEFORE INSERT even for a row skipped by ON CONFLICT DO
-- NOTHING. Only a real inserted event may change the live projection.
CREATE FUNCTION native_practice_time_apply_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 IF NEW.action IN ('DRAFT_CREATED','CORRECTION_DRAFT_CREATED') THEN RETURN NULL; END IF;
 UPDATE public."NativePracticeTimeCurrent" SET status=NEW.action
 WHERE "entryId"=NEW."entryId" AND "firmId"=NEW."firmId" AND (
  (NEW.action='SUBMITTED' AND status IN ('DRAFT','RETURNED')) OR
  (NEW.action IN ('RETURNED','APPROVED') AND status='SUBMITTED')
 );
 IF NOT FOUND THEN RAISE EXCEPTION 'native time event current state changed' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION native_practice_time_apply_event() FROM PUBLIC;
CREATE TRIGGER "NativePracticeTimeEvent_apply" AFTER INSERT ON "NativePracticeTimeEvent"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_apply_event();

CREATE OR REPLACE FUNCTION native_practice_time_require_origin() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public."NativePracticeTimeEvent" e WHERE e."firmId" = NEW."firmId"
  AND e."entryId" = NEW.id AND e.sequence = 1 AND e.action IN ('DRAFT_CREATED','CORRECTION_DRAFT_CREATED')) THEN
   RAISE EXCEPTION 'native time entry requires an immutable draft origin' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION native_practice_time_correction_successor() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE e public."NativePracticeTimeEntry"%ROWTYPE;
BEGIN
 -- BEFORE prepares evidence and locks the source; this compare-and-set
 -- runs only for an actual receipt and prevents multiple same-source writes
 -- in one INSERT from consuming the same revision snapshot.
 IF NEW.kind='EDIT_UNAPPROVED' THEN
   UPDATE public."NativePracticeTimeCurrent" SET "workDate"=NEW."workDate","startMinute"=NEW."startMinute",
    "durationMinutes"=NEW."durationMinutes",activity=NEW.activity,narrative=NEW.narrative,revision=NEW."resultRevision"
    WHERE "entryId"=NEW."sourceEntryId" AND "firmId"=NEW."firmId" AND "clientId"=NEW."clientId"
      AND "engagementId"=NEW."engagementId" AND revision=NEW."sourceRevision" AND status=NEW."sourceStatus";
 ELSE
   UPDATE public."NativePracticeTimeCurrent" SET status='SUPERSEDED'
    WHERE "entryId"=NEW."sourceEntryId" AND "firmId"=NEW."firmId" AND "clientId"=NEW."clientId"
      AND "engagementId"=NEW."engagementId" AND revision=NEW."sourceRevision" AND status=NEW."sourceStatus";
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'native time-change source revision is stale' USING ERRCODE='23514'; END IF;
 IF NEW.kind <> 'CORRECT_APPROVED' THEN RETURN NULL; END IF;
 SELECT * INTO STRICT e FROM public."NativePracticeTimeEntry" WHERE id=NEW."sourceEntryId"
  AND ("firmId","clientId","engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId");
 INSERT INTO public."NativePracticeTimeEntry"
  (id,"firmId","clientId","engagementId","workflowTaskBindingId","nativeTimeTaskId","workTaskId","ownerUserId",
   "assigneeUserIdSnapshot","workDate","startMinute","durationMinutes",role,activity,phase,"riskArea",
   "mappingVersionId","fsliCode",billable,narrative,"narrativeVisibility","createdAt")
 VALUES (NEW."resultEntryId",e."firmId",e."clientId",e."engagementId",e."workflowTaskBindingId",e."nativeTimeTaskId",e."workTaskId",e."ownerUserId",
  e."assigneeUserIdSnapshot",NEW."workDate",NEW."startMinute",NEW."durationMinutes",e.role,NEW.activity,e.phase,e."riskArea",
  e."mappingVersionId",e."fsliCode",e.billable,NEW.narrative,e."narrativeVisibility",NEW."createdAt");
 INSERT INTO public."NativePracticeTimeEvent"(id,"firmId","entryId",sequence,"submissionRound",action,"actorUserId",reason,"occurredAt")
 VALUES (gen_random_uuid(),e."firmId",NEW."resultEntryId",1,0,'CORRECTION_DRAFT_CREATED',NEW."actorUserId",NULL,NEW."createdAt");
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION native_practice_time_correction_successor() FROM PUBLIC;
CREATE TRIGGER "NativePracticeTimeChangeReceipt_successor" AFTER INSERT ON "NativePracticeTimeChangeReceipt"
 FOR EACH ROW EXECUTE FUNCTION native_practice_time_correction_successor();

REVOKE ALL ON TABLE "NativePracticeTimeCurrent","NativePracticeTimeChangeReceipt" FROM PUBLIC;
