BEGIN;
-- The worker retains a pg_catalog-only search path. Preserve the original task guards
-- (089/109) and qualify their fixed tenant-scoped tables instead of widening privileges.
CREATE OR REPLACE FUNCTION public.workflow_task_binding_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'workflow task history is retained' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public."WorkTask" t WHERE t."firmId" = NEW."firmId" AND t."id" = NEW."workTaskId"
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

CREATE OR REPLACE FUNCTION public.workflow_task_no_standalone_time_origin() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE public."WorkTask" AS t SET "status" = t."status"
 WHERE "id" = NEW."workTaskId" AND "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
   AND "engagementId" = NEW."engagementId";
 IF EXISTS (SELECT 1 FROM public."NativePracticeTimeTask" t WHERE t."workTaskId" = NEW."workTaskId") THEN
   RAISE EXCEPTION 'standalone practice time task cannot gain a workflow binding' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.native_practice_time_task_keep_origin() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD IS DISTINCT FROM NEW AND EXISTS (
  SELECT 1 FROM public."NativePracticeTimeTask" t WHERE t."workTaskId" = OLD.id
 ) THEN
   RAISE EXCEPTION 'standalone native practice time task is immutable' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;

CREATE TABLE public."NativeTaskReminderRun" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "ruleId" uuid NOT NULL, "ruleRevisionId" uuid NOT NULL, "ruleRevision" bigint NOT NULL, "ruleVersion" integer NOT NULL,
 "publicationId" uuid NOT NULL, "ruleDigest" char(64) NOT NULL,
 "taskId" uuid NOT NULL, "bindingId" uuid NOT NULL, "taskRevision" bigint NOT NULL, "dueRevision" bigint NOT NULL,
 "dueDate" date NOT NULL, "windowDate" date NOT NULL, "recipientUserId" uuid NOT NULL REFERENCES public."User"(id),
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id), "actorSessionId" uuid NOT NULL, "actorEpoch" bigint NOT NULL,
 "requestId" uuid NOT NULL, "requestHash" char(64) NOT NULL,
 "createdAt" timestamptz(6) NOT NULL,
 UNIQUE ("firmId","clientId","engagementId",id),
 UNIQUE ("firmId","ruleId","actorUserId","requestId"),
 UNIQUE ("firmId","ruleId","taskId","dueRevision","recipientUserId"),
 FOREIGN KEY ("firmId","ruleId","ruleRevisionId") REFERENCES public."WorkflowReminderRuleRevision"("firmId","ruleId",id),
 FOREIGN KEY ("publicationId") REFERENCES public."WorkflowReminderRuleDecision"(id),
 FOREIGN KEY ("firmId","clientId","engagementId","bindingId","taskId") REFERENCES public."WorkflowTaskBinding"("firmId","clientId","engagementId",id,"workTaskId"),
 FOREIGN KEY ("firmId","clientId","engagementId",id) REFERENCES public.background_operations("firmId","clientId","engagementId",id)
);
CREATE INDEX native_task_reminder_page ON public."NativeTaskReminderRun" ("firmId","ruleId","createdAt" DESC,id DESC);
CREATE TABLE public."NativeTaskReminderOutcome" (
 "operationId" uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 status text NOT NULL CHECK (status IN ('COMPLETED','SUPPRESSED')),
 "reasonCode" text CHECK ("reasonCode" IN ('rule-changed','authority-changed','source-changed')),
 "followUpTaskId" uuid UNIQUE, "followUpBindingId" uuid UNIQUE,
 "finishedAt" timestamptz(6) NOT NULL,
 UNIQUE ("firmId","clientId","engagementId","operationId"),
 FOREIGN KEY ("firmId","clientId","engagementId","operationId") REFERENCES public."NativeTaskReminderRun"("firmId","clientId","engagementId",id),
 FOREIGN KEY ("firmId","clientId","engagementId","followUpBindingId","followUpTaskId")
   REFERENCES public."WorkflowTaskBinding"("firmId","clientId","engagementId",id,"workTaskId"),
 CHECK ((status='COMPLETED' AND "reasonCode" IS NULL AND "followUpTaskId" IS NOT NULL AND "followUpBindingId" IS NOT NULL)
 OR (status='SUPPRESSED' AND "reasonCode" IS NOT NULL AND "followUpTaskId" IS NULL AND "followUpBindingId" IS NULL))
);
CREATE TRIGGER native_reminder_run_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeTaskReminderRun" FOR EACH STATEMENT EXECUTE FUNCTION public.native_difference_immutable();
CREATE TRIGGER native_reminder_outcome_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeTaskReminderOutcome" FOR EACH STATEMENT EXECUTE FUNCTION public.native_difference_immutable();

CREATE FUNCTION public.native_task_reminder_epoch(u uuid) RETURNS bigint LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT COALESCE(floor(extract(epoch FROM (max("revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint,0)
 FROM public."IdentitySessionRevocation" WHERE "userId"=u
$$;
CREATE FUNCTION public.native_task_reminder_firm(f uuid,u uuid,t timestamptz) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT EXISTS (SELECT 1 FROM public."User" a JOIN public."RoleGrant" g ON g."userId"=a.id
  WHERE a.id=u AND a.active AND a.role='APPROVER' AND g."firmId"=f AND g."clientId" IS NULL AND g."engagementId" IS NULL
    AND g.capability NOT IN ('CURRENCY_CONFIGURE','CONSOLIDATION_CREATE') AND g."revokedAt" IS NULL AND g."grantedAt"<=t
    AND (g."expiresAt" IS NULL OR g."expiresAt">t))
$$;
CREATE FUNCTION public.native_task_reminder_scope(f uuid,c uuid,e uuid,u uuid,manager boolean,t timestamptz) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT EXISTS (SELECT 1 FROM public."Membership" m JOIN public."User" a ON a.id=m."userId"
  WHERE (m."firmId",m."clientId",m."engagementId",m."userId")=(f,c,e,u) AND a.active
    AND ((manager AND m.role='APPROVER' AND a.role='APPROVER')
      OR (NOT manager AND m.role='PREPARER' AND a.role='PREPARER')))
 AND (SELECT count(DISTINCT g.capability)=2 FROM public."RoleGrant" g WHERE g."firmId"=f AND g."userId"=u
    AND (g."clientId"=c OR (g."clientId" IS NULL AND g."engagementId" IS NULL)) AND (g."engagementId" IS NULL OR g."engagementId"=e)
    AND g.capability IN ('ENGAGEMENT_READ','FIELDWORK_WRITE') AND g."revokedAt" IS NULL
    AND g."grantedAt"<=t AND (g."expiresAt" IS NULL OR g."expiresAt">t))
$$;
CREATE FUNCTION public.native_task_reminder_quiet(t timestamptz,s text,e text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT s<>e AND CASE WHEN s<e THEN to_char(t AT TIME ZONE 'UTC','HH24:MI')>=s AND to_char(t AT TIME ZONE 'UTC','HH24:MI')<e
 ELSE to_char(t AT TIME ZONE 'UTC','HH24:MI')>=s OR to_char(t AT TIME ZONE 'UTC','HH24:MI')<e END
$$;

-- Shared task/actor locks are taken in firm -> client -> engagement -> task order.
-- The SQL computes review pins; it cannot accept a caller-supplied task payload, deadline, recipient, operation result, or quiet-hour override.
CREATE FUNCTION public.native_task_reminder_basis(f uuid,u uuid,s uuid,ep bigint,r uuid,k uuid,q uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE t timestamptz; ru public."WorkflowReminderRule"%ROWTYPE; v public."WorkflowReminderRuleRevision"%ROWTYPE;
 a public."WorkTask"%ROWTYPE; b public."WorkflowTaskBinding"%ROWTYPE; p uuid; dr bigint; d date; basis jsonb; ctx jsonb;
BEGIN
 PERFORM 1 FROM public."Firm" WHERE id=f FOR UPDATE;
 t:=clock_timestamp();
 IF NOT public.native_task_reminder_firm(f,u,t) OR public.native_task_reminder_epoch(u)<>ep OR NOT EXISTS (
   SELECT 1 FROM public."StaffSession" ss WHERE ss.id=s AND ss."userId"=u AND ss."revokedAt" IS NULL AND ss."expiresAt">t
   AND (ep=0 OR ss."createdAt">=to_timestamp(ep::numeric/1000))
 ) THEN RAISE EXCEPTION 'Current reminder configuration authority required' USING ERRCODE='42501'; END IF;
 SELECT * INTO ru FROM public."WorkflowReminderRule" WHERE "firmId"=f AND id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reminder scope not found' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM public."WorkflowReminderRuleRevision" WHERE "firmId"=f AND id=ru."currentPublishedRevisionId" AND "ruleId"=r;
 IF FOUND AND v."publishedByUserId" IS NOT NULL AND v."publishedByUserId" IS DISTINCT FROM u THEN
   RAISE EXCEPTION 'Original rule publisher required' USING ERRCODE='42501'; END IF;
 IF v.id IS NULL OR ru."suspendedAt" IS NOT NULL OR v.status<>'PUBLISHED' OR v."publishedByUserId" IS NULL
   OR v."publishedSessionGeneration" IS DISTINCT FROM ep::text OR v."reviewedByUserId" IS NULL
   OR v."reviewedByUserId"=v."lastEditedByUserId" OR v."reviewedByUserId"=v."createdByUserId"
   OR v."sourceKind"<>'TASK_DUE' OR v."recipientKind"<>'RESPONSIBLE_STAFF' OR v."timeZoneId"<>'UTC'
   OR v."repeatEveryDays"<>0 OR v."maxScheduledWindowCount" IS NOT NULL
   OR v."quietHoursStart" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   OR v."quietHoursEnd" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   OR v."effectiveFromUtc">t THEN RAISE EXCEPTION 'Current independently reviewed local one-shot rule required' USING ERRCODE='23514'; END IF;
 SELECT id INTO p FROM public."WorkflowReminderRuleDecision" WHERE "firmId"=f AND "ruleId"=r AND "ruleRevisionId"=v.id
   AND kind='PUBLISHED' AND "contentDigest"=v."contentDigest" AND "actorUserId"=u AND "occurredAt"=v."publishedAt";
 IF p IS NULL OR NOT EXISTS (SELECT 1 FROM public."WorkflowReminderRuleDecision" WHERE "firmId"=f AND "ruleId"=r AND "ruleRevisionId"=v.id
   AND kind='REVIEWED' AND "contentDigest"=v."contentDigest" AND "actorUserId"=v."reviewedByUserId" AND "occurredAt"=v."reviewedAt"
   AND "occurredAt"<=v."publishedAt")
 THEN RAISE EXCEPTION 'Publication lacks matching independent review' USING ERRCODE='23514'; END IF;
 SELECT * INTO a FROM public."WorkTask" WHERE "firmId"=f AND id=k;
 IF NOT FOUND OR a."clientId" IS NULL OR a."engagementId" IS NULL OR NOT public.native_task_reminder_scope(f,a."clientId",a."engagementId",u,true,t)
 THEN RAISE EXCEPTION 'Reminder task scope not found' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Client" WHERE "firmId"=f AND id=a."clientId" FOR UPDATE;
 PERFORM 1 FROM public."Engagement" WHERE "firmId"=f AND "clientId"=a."clientId" AND id=a."engagementId" FOR UPDATE;
 PERFORM 1 FROM public."User" WHERE id IN (u,a."assigneeUserId") ORDER BY id FOR SHARE;
 PERFORM 1 FROM public."RoleGrant" WHERE "firmId"=f AND "userId" IN (u,a."assigneeUserId") ORDER BY id FOR SHARE;
 PERFORM 1 FROM public."Membership" WHERE "engagementId"=a."engagementId" AND "userId" IN (u,a."assigneeUserId") ORDER BY "userId" FOR SHARE;
 SELECT * INTO a FROM public."WorkTask" WHERE "firmId"=f AND id=k FOR UPDATE;
 SELECT * INTO b FROM public."WorkflowTaskBinding" WHERE "firmId"=f AND "clientId"=a."clientId" AND "engagementId"=a."engagementId" AND "workTaskId"=k FOR UPDATE;
 t:=clock_timestamp();
 IF b.id IS NULL OR a.status NOT IN ('OPEN','IN_PROGRESS') OR a."dueDate" IS NULL OR a."assigneeUserId" IS NULL
  OR b."assigneeUserIdSnapshot" IS DISTINCT FROM a."assigneeUserId" OR b."heldAt" IS NOT NULL
  OR b."sourceKey" LIKE 'LOCAL-REMINDER:%' OR b."assignmentSource" NOT IN ('MANUAL','MANUAL_REASSIGNMENT','TEMPLATE')
  OR NOT public.native_task_reminder_scope(f,a."clientId",a."engagementId",u,true,t)
  OR NOT public.native_task_reminder_scope(f,a."clientId",a."engagementId",a."assigneeUserId",false,t)

 THEN RAISE EXCEPTION 'Task is not currently eligible' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM public."StaffSession" WHERE id=s AND "userId"=u AND "revokedAt" IS NULL AND "expiresAt">t FOR SHARE;
 IF NOT FOUND OR NOT public.native_task_reminder_firm(f,u,t) OR public.native_task_reminder_epoch(u)<>ep THEN
   RAISE EXCEPTION 'Reminder authority changed' USING ERRCODE='42501'; END IF;
 ctx:=public.native_audit_finding_context(f,a."clientId",a."engagementId",u,ep);
 IF ctx->>'professionalWorkBlocked' IS DISTINCT FROM 'false' OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW') THEN
   RAISE EXCEPTION 'Professional work blocked' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(max("taskRevision"),1) INTO dr FROM public."WorkflowTaskActivity"
 WHERE "firmId"=f AND "workflowTaskBindingId"=b.id AND "workTaskId"=a.id AND kind='TASK_DUE_DATE_CHANGED';
 d:= a."dueDate"+v."offsetDays";
 IF (t AT TIME ZONE 'UTC')::date<d OR public.native_task_reminder_quiet(t,v."quietHoursStart",v."quietHoursEnd")
 THEN RAISE EXCEPTION 'Reminder occurrence is not due outside quiet hours' USING ERRCODE='23514'; END IF;
 basis:=jsonb_build_object('ruleId',r,'ruleRevisionId',v.id,'ruleVersion',v.version,'ruleRevision',ru.revision::text,
  'publicationId',p,'ruleDigest',v."contentDigest",'clientId',a."clientId",'engagementId',a."engagementId",'bindingId',b.id,
  'taskId',a.id,'taskRevision',b.revision::text,'dueRevision',dr::text,'dueDate',a."dueDate",'windowDate',d,
  'recipientUserId',a."assigneeUserId",'requestId',q,'__activationId',ctx->>'activationId',
  '__engagementVersion',ctx->>'engagementVersion','__inputGeneration',ctx->>'inputGeneration','__intentUpdated',ctx->>'intentUpdated');
 RETURN basis||jsonb_build_object('requestHash',public.native_manual_procedure_hash(jsonb_build_array('native-local-task-reminder-v1',f,u,s,ep,basis)));
END $$;

CREATE FUNCTION public.native_task_reminder_admit(f uuid,u uuid,s uuid,ep bigint,r uuid,k uuid,q uuid,h text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE j jsonb; old public."NativeTaskReminderRun"%ROWTYPE; op uuid; stamp timestamptz;
BEGIN
 PERFORM 1 FROM public."Firm" WHERE id=f FOR UPDATE;
 IF NOT public.native_task_reminder_firm(f,u,clock_timestamp()) OR public.native_task_reminder_epoch(u)<>ep
 OR NOT EXISTS (SELECT 1 FROM public."StaffSession" WHERE id=s AND "userId"=u AND "revokedAt" IS NULL AND "expiresAt">clock_timestamp()
 AND (ep=0 OR "createdAt">=to_timestamp(ep::numeric/1000))) THEN
  RAISE EXCEPTION 'Current reminder authorization required' USING ERRCODE='42501'; END IF;
 SELECT * INTO old FROM public."NativeTaskReminderRun" WHERE "firmId"=f AND "ruleId"=r AND "actorUserId"=u AND "requestId"=q;
 IF FOUND THEN
   IF old."taskId"<>k OR old."requestHash"<>h OR old."actorSessionId"<>s OR old."actorEpoch"<>ep THEN
     RAISE EXCEPTION 'Reminder request conflict' USING ERRCODE='23505'; END IF;
   RETURN to_jsonb(old);
 END IF;
 j:=public.native_task_reminder_basis(f,u,s,ep,r,k,q);
 IF h IS DISTINCT FROM j->>'requestHash' THEN RAISE EXCEPTION 'Reviewed reminder basis changed' USING ERRCODE='40001'; END IF;
 op:=gen_random_uuid(); stamp:=clock_timestamp();
 INSERT INTO public.background_operations(id,"firmId","clientId","engagementId",type,state,"startedAt","updatedAt")
 VALUES(op,f,(j->>'clientId')::uuid,(j->>'engagementId')::uuid,'CreateWorkflowReminderTask.v1','QUEUED',stamp,stamp);
 INSERT INTO public."NativeTaskReminderRun" VALUES(op,f,(j->>'clientId')::uuid,(j->>'engagementId')::uuid,r,(j->>'ruleRevisionId')::uuid,
  (j->>'ruleRevision')::bigint,(j->>'ruleVersion')::int,(j->>'publicationId')::uuid,j->>'ruleDigest',k,(j->>'bindingId')::uuid,
  (j->>'taskRevision')::bigint,(j->>'dueRevision')::bigint,(j->>'dueDate')::date,(j->>'windowDate')::date,(j->>'recipientUserId')::uuid,u,s,ep,q,h,stamp)
 RETURNING * INTO old;
 RETURN to_jsonb(old);
END $$;

-- Workers receive no direct workflow task, rule/session or suppression INSERT privilege. The
-- worker cannot supply an arbitrary task, recipient, actor, due date or outcome to this narrow function.
CREATE FUNCTION public.native_task_reminder_pending() RETURNS TABLE(id uuid) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog AS $$
 SELECT op.id FROM public.background_operations op
 JOIN public."NativeTaskReminderRun" n ON (op."firmId",op."clientId",op."engagementId",op.id)=(n."firmId",n."clientId",n."engagementId",n.id)
 JOIN public."WorkflowReminderRuleRevision" v ON (v."firmId",v."ruleId",v.id)=(n."firmId",n."ruleId",n."ruleRevisionId")
 WHERE op.state='QUEUED' AND op.type='CreateWorkflowReminderTask.v1'
   AND NOT public.native_task_reminder_quiet(clock_timestamp(),v."quietHoursStart",v."quietHoursEnd")
 ORDER BY op."startedAt",op.id LIMIT 20
$$;

CREATE FUNCTION public.native_task_reminder_execute(op uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n public."NativeTaskReminderRun"%ROWTYPE; v public."WorkflowReminderRuleRevision"%ROWTYPE;
 ru public."WorkflowReminderRule"%ROWTYPE; task public."WorkTask"%ROWTYPE; b public."WorkflowTaskBinding"%ROWTYPE;
 j jsonb; fail text; follow uuid; follow_binding uuid; next_ordinal integer; ts timestamptz; taskkey text;
BEGIN
 SELECT * INTO n FROM public."NativeTaskReminderRun" WHERE id=op;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public."Firm" WHERE id=n."firmId" FOR UPDATE;
 IF NOT EXISTS (SELECT 1 FROM public.background_operations WHERE id=op AND "firmId"=n."firmId" AND "clientId"=n."clientId"
   AND "engagementId"=n."engagementId" AND state='QUEUED' AND type='CreateWorkflowReminderTask.v1' FOR UPDATE) THEN RETURN false; END IF;
 SELECT * INTO v FROM public."WorkflowReminderRuleRevision" WHERE id=n."ruleRevisionId" AND "firmId"=n."firmId" AND "ruleId"=n."ruleId";
 IF public.native_task_reminder_quiet(clock_timestamp(),v."quietHoursStart",v."quietHoursEnd") THEN RETURN false; END IF;
 SELECT * INTO ru FROM public."WorkflowReminderRule" WHERE id=n."ruleId" AND "firmId"=n."firmId" FOR UPDATE;
 IF ru.revision<>n."ruleRevision" OR ru."currentPublishedRevisionId" IS DISTINCT FROM v.id OR ru."suspendedAt" IS NOT NULL THEN
   fail:='rule-changed';
 ELSE
   BEGIN
    j:=public.native_task_reminder_basis(n."firmId",n."actorUserId",n."actorSessionId",n."actorEpoch",n."ruleId",n."taskId",n."requestId");
   EXCEPTION WHEN insufficient_privilege THEN fail:='authority-changed';
   WHEN check_violation THEN
    IF public.native_task_reminder_quiet(clock_timestamp(),v."quietHoursStart",v."quietHoursEnd") THEN RETURN false; END IF;
    fail:='source-changed';
   END;
   IF fail IS NULL AND j->>'requestHash' IS DISTINCT FROM n."requestHash"::text THEN fail:='source-changed'; END IF;
 END IF;
 ts:=clock_timestamp();
 IF public.native_task_reminder_quiet(ts,v."quietHoursStart",v."quietHoursEnd") THEN RETURN false; END IF;
 IF fail IS NULL THEN
   SELECT * INTO task FROM public."WorkTask" WHERE id=n."taskId" AND "firmId"=n."firmId" AND "clientId"=n."clientId" AND "engagementId"=n."engagementId";
   SELECT * INTO b FROM public."WorkflowTaskBinding" WHERE id=n."bindingId" AND "firmId"=n."firmId" AND "clientId"=n."clientId" AND "engagementId"=n."engagementId" AND "workTaskId"=n."taskId";
   SELECT COALESCE(max(ordinal),0)+1 INTO next_ordinal FROM public."WorkflowTaskBinding"
    WHERE "firmId"=n."firmId" AND "clientId"=n."clientId" AND "engagementId"=n."engagementId" AND phase=b.phase;
   IF next_ordinal>100000 OR task.id IS NULL OR b.id IS NULL THEN RETURN false; END IF;
   follow:=gen_random_uuid(); follow_binding:=gen_random_uuid(); taskkey:='LOCAL-REMINDER:'||op::text;
   INSERT INTO public."WorkTask"(id,"firmId","clientId","engagementId",title,status,"assigneeUserId","dueDate","createdAt")
    VALUES(follow,n."firmId",n."clientId",n."engagementId",left('Reminder: '||task.title,300),'IN_PROGRESS',n."recipientUserId",n."dueDate",ts);
   INSERT INTO public."WorkflowTaskBinding"(id,"firmId","clientId","engagementId","workTaskId",phase,ordinal,"sourceKey",
    "creationRequestDigest",generation,"dueDatePolicy","assigneeUserIdSnapshot","assignmentSource","createdAt","createdByUserId",revision)
    VALUES(follow_binding,n."firmId",n."clientId",n."engagementId",follow,b.phase,next_ordinal,taskkey,n."requestHash",1,'FIXED',n."recipientUserId",
     'AUTOMATION',ts,n."actorUserId",1);
   INSERT INTO public."WorkflowTaskActivity"(id,"firmId","clientId","engagementId","workTaskId","workflowTaskBindingId",kind,"actorUserId","taskRevision","occurredAt")
    VALUES(gen_random_uuid(),n."firmId",n."clientId",n."engagementId",follow,follow_binding,'TASK_CREATED',n."actorUserId",1,ts);
   INSERT INTO public."WorkflowTaskActivity"(id,"firmId","clientId","engagementId","workTaskId","workflowTaskBindingId",kind,"actorUserId","assigneeUserId","taskRevision","occurredAt")
    VALUES(gen_random_uuid(),n."firmId",n."clientId",n."engagementId",follow,follow_binding,'TASK_ASSIGNED',n."actorUserId",n."recipientUserId",1,ts+interval '1 millisecond');
 END IF;
 INSERT INTO public."NativeTaskReminderOutcome" VALUES(op,n."firmId",n."clientId",n."engagementId",CASE WHEN fail IS NULL THEN 'COMPLETED' ELSE 'SUPPRESSED' END,fail,follow,follow_binding,ts);
 UPDATE public.background_operations SET state='COMPLETED',"attemptCount"="attemptCount"+1,"updatedAt"=ts,"completedAt"=ts,
  result=jsonb_build_object('localOnly',true,'outcome',CASE WHEN fail IS NULL THEN 'TASK_CREATED' ELSE 'SUPPRESSED' END,'taskId',follow)
 WHERE id=op AND state='QUEUED';
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.native_task_reminder_epoch(uuid),public.native_task_reminder_firm(uuid,uuid,timestamptz),
 public.native_task_reminder_scope(uuid,uuid,uuid,uuid,boolean,timestamptz),public.native_task_reminder_quiet(timestamptz,text,text),
 public.native_task_reminder_basis(uuid,uuid,uuid,bigint,uuid,uuid,uuid),public.native_task_reminder_admit(uuid,uuid,uuid,bigint,uuid,uuid,uuid,text),
 public.native_task_reminder_pending(),public.native_task_reminder_execute(uuid) FROM PUBLIC;
COMMIT;
