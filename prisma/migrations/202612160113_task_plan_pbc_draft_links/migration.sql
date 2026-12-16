-- Materialize exactly one unsent typed draft for a retained, deferred task plan step.
ALTER TABLE "WorkflowTaskPlanReceiptItem" ADD CONSTRAINT "task_plan_item_exact_pbc_link_key"
 UNIQUE ("receiptId","ordinal","firmId","clientId","engagementId","templateRevisionId","templateStepId","workflowTaskBindingId","workTaskId");
ALTER TABLE "NativePbcDraft" ADD COLUMN "planLinkId" uuid,
 ADD CONSTRAINT "NativePbcDraft_planLinkId_key" UNIQUE ("planLinkId");

CREATE TABLE "WorkflowTaskPlanPbcDraftLink" (
 "id" uuid PRIMARY KEY CHECK ("id" <> '00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "receiptId" uuid NOT NULL, "itemOrdinal" integer NOT NULL CHECK ("itemOrdinal"=1),
 "templateRevisionId" uuid NOT NULL, "templateStepId" uuid NOT NULL,
 "workflowTaskBindingId" uuid NOT NULL, "workTaskId" uuid NOT NULL, "nativePbcDraftId" uuid NOT NULL,
 "previousTaskRevision" bigint NOT NULL CHECK ("previousTaskRevision" BETWEEN 1 AND 9223372036854775806),
 "taskRevision" bigint NOT NULL DEFAULT 0 CHECK ("taskRevision"="previousTaskRevision"+1),
 "actorUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "activityId" uuid NOT NULL DEFAULT gen_random_uuid(),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT "WorkflowTaskPlanPbcDraftLink_item_key" UNIQUE ("receiptId","itemOrdinal"),
 CONSTRAINT "WorkflowTaskPlanPbcDraftLink_draft_key" UNIQUE ("nativePbcDraftId"),
 CONSTRAINT "WorkflowTaskPlanPbcDraftLink_activity_key" UNIQUE ("activityId"),
 CONSTRAINT "WorkflowTaskPlanPbcDraftLink_exact_draft_key" UNIQUE ("firmId","clientId","engagementId","id","nativePbcDraftId"),
 CONSTRAINT "WorkflowTaskPlanPbcDraftLink_item_fkey" FOREIGN KEY
  ("receiptId","itemOrdinal","firmId","clientId","engagementId","templateRevisionId","templateStepId","workflowTaskBindingId","workTaskId")
  REFERENCES "WorkflowTaskPlanReceiptItem"
  ("receiptId","ordinal","firmId","clientId","engagementId","templateRevisionId","templateStepId","workflowTaskBindingId","workTaskId") ON DELETE RESTRICT,
 CONSTRAINT "WorkflowTaskPlanPbcDraftLink_draft_fkey" FOREIGN KEY ("firmId","clientId","engagementId","nativePbcDraftId")
  REFERENCES "NativePbcDraft"("firmId","clientId","engagementId","id") ON DELETE RESTRICT,
 CONSTRAINT "WorkflowTaskPlanPbcDraftLink_activity_fkey" FOREIGN KEY ("firmId","activityId")
  REFERENCES "WorkflowTaskActivity"("firmId","id") ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE "NativePbcDraft" ADD CONSTRAINT "NativePbcDraft_exact_plan_link_fkey"
 FOREIGN KEY ("firmId","clientId","engagementId","planLinkId","id")
 REFERENCES "WorkflowTaskPlanPbcDraftLink"("firmId","clientId","engagementId","id","nativePbcDraftId")
 ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "WorkflowTaskActivity" DROP CONSTRAINT "WorkflowTaskActivity_values_check",
 ADD CONSTRAINT "WorkflowTaskActivity_values_check" CHECK (
  "kind" IN ('TASK_CREATED','TASK_ASSIGNED','TASK_REASSIGNED','TASK_COMPLETED','TASK_DUE_DATE_CHANGED',
    'TASK_EVIDENCE_RULE_CHANGED','TASK_DEPENDENCIES_CHANGED','TASK_CANCELLED','TASK_REOPENED','TASK_SUSPENDED','TASK_RESUMED','TASK_PBC_DRAFT_LINKED') AND
  "taskRevision">=1 AND
  ("kind" IN ('TASK_ASSIGNED','TASK_REASSIGNED'))=("assigneeUserId" IS NOT NULL) AND
  ("kind"='TASK_DUE_DATE_CHANGED')=("previousDueDate" IS DISTINCT FROM "newDueDate") AND
  ("kind" IN ('TASK_CANCELLED','TASK_REOPENED','TASK_SUSPENDED','TASK_RESUMED'))=
    ("reason" IS NOT NULL AND length(trim("reason")) BETWEEN 1 AND 2000) AND
  ("kind"<>'TASK_PBC_DRAFT_LINKED' OR ("previousDueDate" IS NULL AND "newDueDate" IS NULL AND "reason" IS NULL))
 );

-- The original 111 prepared content stays the canonical basis. In the plan-only
-- branch, also bind the link identity; historical standalone hashes are unchanged.
CREATE FUNCTION native_pbc_draft_prepare_plan_origin() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 NEW."contentHash":=encode(public.digest(convert_to(jsonb_build_array(
   'native-pbc-plan-draft.v1',NEW."contentHash",NEW."planLinkId")::text,'UTF8'),'sha256'),'hex');
 RETURN NEW;
END $$;
CREATE TRIGGER "NativePbcDraft_prepare_plan_origin" BEFORE INSERT ON "NativePbcDraft"
 FOR EACH ROW WHEN (NEW."planLinkId" IS NOT NULL)
 EXECUTE FUNCTION native_pbc_draft_prepare_plan_origin();

CREATE FUNCTION prepare_task_plan_pbc_draft_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE at_time timestamptz := clock_timestamp();
BEGIN
 -- Validator only. A conflict-skipped INSERT must not change task state or create an activity.
 IF NOT EXISTS (
  SELECT 1 FROM public."WorkflowTaskPlanReceiptItem" i
  JOIN public."WorkflowTaskPlanReceipt" h ON (h."firmId",h."clientId",h."engagementId",h."templateRevisionId",h.id)
    =(i."firmId",i."clientId",i."engagementId",i."templateRevisionId",i."receiptId")
  JOIN public."WorkflowTemplateStep" s ON (s."firmId",s."templateRevisionId",s.id)=(i."firmId",i."templateRevisionId",i."templateStepId")
  JOIN public."WorkflowTemplateRevision" r ON (r."firmId",r."templateId",r.id)=(h."firmId",h."templateId",h."templateRevisionId")
  JOIN public."WorkflowTemplate" t ON (t."firmId",t.id)=(r."firmId",r."templateId")
  JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(h."firmId",h."clientId",h."engagementId")
  JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId")
  JOIN public."EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(e."firmId",e."clientId",e.id)
  JOIN public."ClientPortalIntent" pi ON (pi."firmId",pi."clientId",pi."activatedEngagementId")=(e."firmId",e."clientId",e.id)
  JOIN public."WorkflowTaskBinding" b ON (b."firmId",b."clientId",b."engagementId",b.id,b."workTaskId")
    =(i."firmId",i."clientId",i."engagementId",i."workflowTaskBindingId",i."workTaskId")
  JOIN public."WorkTask" w ON (w."firmId",w."clientId",w."engagementId",w.id)=(i."firmId",i."clientId",i."engagementId",i."workTaskId")
  JOIN public."NativePbcDraft" d ON (d."firmId",d."clientId",d."engagementId",d.id)=(h."firmId",h."clientId",h."engagementId",NEW."nativePbcDraftId")
  JOIN public."NativePbcDraftCommunication" o ON (o."firmId",o."clientId",o."engagementId",o."draftId")=(d."firmId",d."clientId",d."engagementId",d.id)
  WHERE (i."receiptId",i.ordinal,i."firmId",i."clientId",i."engagementId",i."templateRevisionId",i."templateStepId",i."workflowTaskBindingId",i."workTaskId")
     =(NEW."receiptId",NEW."itemOrdinal",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."templateRevisionId",NEW."templateStepId",NEW."workflowTaskBindingId",NEW."workTaskId")
   AND h."pbcDraftsDeferred" AND h."taskCount"=1 AND h."createdByUserId"=NEW."actorUserId"
   AND r.status IN ('PUBLISHED','SUPERSEDED') AND t."archivedAt" IS NULL AND r.version=h."templateVersion"
   AND r."serviceRoute"=e."serviceRoute" AND s."pbcEntityScope"=e."serviceRoute" AND s."requiredTask"
   AND s."applicabilityCondition" IS NULL AND s."pbcRequestReference" IS NULL AND s."dueDateOffsetDays" IS NOT NULL
   AND b.revision=NEW."previousTaskRevision" AND b.generation=1 AND b."heldAt" IS NULL
   AND b."sourceKey"='TEMPLATE:'||replace(r.id::text,'-','')||':'||s."stableKey"
   AND w.status IN ('OPEN','IN_PROGRESS') AND w."dueDate"=(h."scheduleBasisDate"+s."dueDateOffsetDays")
   AND d."planLinkId"=NEW.id AND d."createdByUserId"=NEW."actorUserId" AND d."firmOwnerUserId"=NEW."actorUserId"
   AND d."actorEpoch"=NEW."actorEpoch" AND d.state='DRAFT' AND d.revision=1 AND d."createdAt">=h."createdAt"
   AND (d."periodStart",d."periodEnd",d."dueDate")=(e."periodStart",e."periodEnd",w."dueDate")
   AND (d.objective,d."entityScope",d.area,d."requestedFormat",d."controlTotals",d.confidentiality,d."acceptanceCriteria")
    =(btrim(s."pbcObjective"),s."pbcEntityScope",btrim(s."pbcArea"),btrim(s."pbcRequestedFormat"),
      COALESCE(btrim(s."pbcControlTotals"),''),btrim(s."pbcConfidentiality"),btrim(s."pbcAcceptanceCriteria"))
   AND (o."kind",o."revision",o."authorUserId",o."body",o."createdAt")=('REQUEST',1,d."createdByUserId",d.objective,d."createdAt")
   AND c.status='ACTIVE' AND a."resultGeneration"<=e.version AND pi.state='READY_TO_INVITE'
   AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL')
   AND NOT EXISTS (SELECT 1 FROM public."EngagementHold" x WHERE
    (x."firmId",x."clientId",x."engagementId")=(e."firmId",e."clientId",e.id) AND x."releasedAt" IS NULL)
   AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateDependency" x WHERE
    (x."firmId",x."templateRevisionId")=(i."firmId",i."templateRevisionId"))
   AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateEvidenceRequirement" x WHERE
    (x."firmId",x."templateRevisionId")=(i."firmId",i."templateRevisionId"))
  FOR SHARE OF e,c,w,b
 ) THEN RAISE EXCEPTION 'A PBC draft link requires its exact current deferred plan, draft origin, and task' USING ERRCODE='23514'; END IF;
 PERFORM u.id FROM public."User" u
 JOIN public."Membership" m ON m."userId"=u.id
 JOIN public."RoleGrant" g ON g."userId"=u.id
 WHERE u.id=NEW."actorUserId" AND u.active AND u.role IN ('REVIEWER','APPROVER')
   AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId")
   AND m.role IN ('REVIEWER','APPROVER')
   AND g.capability='REVIEW_RESOLVE' AND g."firmId"=NEW."firmId"
   AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
   AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
   AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
 ORDER BY g.id LIMIT 1 FOR SHARE OF u,m,g;
 IF NOT FOUND THEN RAISE EXCEPTION 'A PBC draft link requires the current original managing actor' USING ERRCODE='23514'; END IF;
 NEW."taskRevision":=NEW."previousTaskRevision"+1;
 NEW."activityId":=gen_random_uuid();
 NEW."createdAt":=at_time;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION prepare_task_plan_pbc_draft_link() FROM PUBLIC;
CREATE TRIGGER "WorkflowTaskPlanPbcDraftLink_prepare" BEFORE INSERT ON "WorkflowTaskPlanPbcDraftLink"
 FOR EACH ROW EXECUTE FUNCTION prepare_task_plan_pbc_draft_link();

-- The caller may have a locked-down pg_catalog path. Preserve the original
-- activity checks and qualify their table rather than widening that path.
CREATE OR REPLACE FUNCTION public.workflow_task_activity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public."WorkflowTaskBinding" b WHERE b."firmId" = NEW."firmId" AND b."clientId" = NEW."clientId"
                   AND b."engagementId" = NEW."engagementId" AND b."id" = NEW."workflowTaskBindingId"
                   AND b."workTaskId" = NEW."workTaskId" AND b."revision" = NEW."taskRevision") THEN
      RAISE EXCEPTION 'workflow task activity must match its exact task binding' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'workflow task activity is append-only' USING ERRCODE = '55000';
END $$;

CREATE FUNCTION apply_task_plan_pbc_draft_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 UPDATE public."WorkflowTaskBinding" SET revision=NEW."taskRevision"
 WHERE ("firmId","clientId","engagementId",id,"workTaskId",revision)=(NEW."firmId",NEW."clientId",NEW."engagementId",
   NEW."workflowTaskBindingId",NEW."workTaskId",NEW."previousTaskRevision") AND "heldAt" IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'The deferred PBC binding changed before link publication' USING ERRCODE='23514'; END IF;
 INSERT INTO public."WorkflowTaskActivity"
   (id,"firmId","clientId","engagementId","workTaskId","workflowTaskBindingId",kind,"actorUserId","taskRevision","occurredAt")
 VALUES (NEW."activityId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."workTaskId",NEW."workflowTaskBindingId",
   'TASK_PBC_DRAFT_LINKED',NEW."actorUserId",NEW."taskRevision",NEW."createdAt");
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION apply_task_plan_pbc_draft_link() FROM PUBLIC;
CREATE TRIGGER "WorkflowTaskPlanPbcDraftLink_apply" AFTER INSERT ON "WorkflowTaskPlanPbcDraftLink"
 FOR EACH ROW EXECUTE FUNCTION apply_task_plan_pbc_draft_link();

CREATE FUNCTION require_task_plan_pbc_draft_link_activity_origin() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public."WorkflowTaskPlanPbcDraftLink" l WHERE
  (l."firmId",l."clientId",l."engagementId",l."activityId",l."workTaskId",l."workflowTaskBindingId",l."actorUserId",l."taskRevision",l."createdAt")
   =(NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,NEW."workTaskId",NEW."workflowTaskBindingId",NEW."actorUserId",NEW."taskRevision",NEW."occurredAt"))
 THEN RAISE EXCEPTION 'A PBC draft-link activity requires the exact retained link' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "WorkflowTaskActivity_pbc_draft_link_origin" AFTER INSERT ON "WorkflowTaskActivity"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind='TASK_PBC_DRAFT_LINKED')
 EXECUTE FUNCTION require_task_plan_pbc_draft_link_activity_origin();

CREATE TRIGGER "WorkflowTaskPlanPbcDraftLink_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkflowTaskPlanPbcDraftLink"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON TABLE "WorkflowTaskPlanPbcDraftLink" FROM PUBLIC;
