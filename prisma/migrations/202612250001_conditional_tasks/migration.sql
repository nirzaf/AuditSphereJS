-- Steps of a workflow template with a condition become tasks (docs/parity D-P109). A task that does not apply is cancelled with a
-- reason, and a second manager confirms it. The confirmation is an entry in the task's history and ends when the task is reopened.

CREATE OR REPLACE FUNCTION public.validate_task_plan_item()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
      AND (s."applicabilityCondition" IS NULL OR (NOT h."pbcDraftsDeferred"
        AND s."requiredTask" AND nullif(btrim(s."applicabilityCondition"),'') IS NOT NULL))
      AND s."pbcRequestReference" IS NULL
      AND (
        (NOT h."pbcDraftsDeferred" AND s."pbcObjective" IS NULL AND s."pbcEntityScope" IS NULL
          AND s."pbcArea" IS NULL AND s."pbcControlTotals" IS NULL AND s."pbcRequestedFormat" IS NULL
          AND s."pbcAcceptanceCriteria" IS NULL AND s."pbcConfidentiality" IS NULL)
        OR (h."pbcDraftsDeferred" AND h."taskCount"=1 AND NEW.ordinal=1 AND s."requiredTask"
          AND h."milestonePlanId" IS NOT NULL AND s."dueDateOffsetDays" IS NOT NULL
          AND w."dueDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
          AND s."pbcObjective" IS NOT NULL AND s."pbcEntityScope" IS NOT NULL AND s."pbcArea" IS NOT NULL
          AND s."pbcRequestedFormat" IS NOT NULL AND s."pbcAcceptanceCriteria" IS NOT NULL AND s."pbcConfidentiality" IS NOT NULL)
      )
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
$function$;

CREATE OR REPLACE FUNCTION public.require_simulated_conditional_plan_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  l public."NativeSimulatedConditionalTaskPlan"%ROWTYPE;
  pin jsonb;
  txid text := (pg_current_xact_id()::text::numeric % 4294967296)::text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateStep" s
    WHERE (s."firmId",s."templateRevisionId",s.id)=(NEW."firmId",NEW."templateRevisionId",NEW."templateStepId")
      AND s."applicabilityCondition" IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT p.* INTO l
  FROM public."NativeSimulatedConditionalTaskPlan" p
  JOIN public."WorkflowTaskPlanReceipt" h
    ON (h."firmId",h."clientId",h."engagementId",h.id,h."templateRevisionId",h."executionInputDigest",h."createdByUserId")
       = (p."firmId",p."clientId",p."engagementId",p."receiptId",p."templateRevisionId",p."executionInputDigest",p."actorUserId")
  WHERE (p."firmId",p."clientId",p."engagementId",p."receiptId",p."templateRevisionId",p."templateStepId",p."bindingId",p."workTaskId",p."itemOrdinal")
      = (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."receiptId",NEW."templateRevisionId",NEW."templateStepId",
         NEW."workflowTaskBindingId",NEW."workTaskId",NEW.ordinal)
    AND h."taskCount"=1 AND NOT h."pbcDraftsDeferred" AND h.xmin::text=txid AND p.xmin::text=txid;
  -- An ordinary plan has no simulation. Its conditional task ends by completion or by a confirmed exemption.
  IF l.id IS NULL THEN RETURN NULL; END IF;
  PERFORM public.native_workflow_sim_session(l."actorUserId",l."actorSessionId",l."actorEpoch",clock_timestamp());
  pin := public.native_workflow_sim_compile_gate(l."firmId",l."clientId",l."engagementId",l."actorUserId",l."templateRevisionId",l."transferPolicyId");
  IF pin IS NULL OR pin->>'policyId' IS DISTINCT FROM l."policyId"::text
    OR pin->>'templateStepId' IS DISTINCT FROM l."templateStepId"::text THEN
    RAISE EXCEPTION 'Current exact conditional compile authority required' USING ERRCODE='40001';
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.workflow_task_activity_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public."WorkflowTaskBinding" b WHERE b."firmId" = NEW."firmId" AND b."clientId" = NEW."clientId"
                   AND b."engagementId" = NEW."engagementId" AND b."id" = NEW."workflowTaskBindingId"
                   AND b."workTaskId" = NEW."workTaskId" AND b."revision" = NEW."taskRevision") THEN
      RAISE EXCEPTION 'workflow task activity must match its exact task binding' USING ERRCODE = '23514';
    END IF;
    -- "Does not apply" is confirmed by somebody else than the person who cancelled, for the cancelled conditional task only.
    IF NEW."kind" = 'TASK_NOT_APPLICABLE' AND NOT EXISTS (
      SELECT 1 FROM public."WorkTask" w
      JOIN public."WorkflowTaskPlanReceiptItem" i ON i."firmId" = w."firmId" AND i."workTaskId" = w."id" AND i."workflowTaskBindingId" = NEW."workflowTaskBindingId"
      JOIN public."WorkflowTemplateStep" s ON s."firmId" = i."firmId" AND s."id" = i."templateStepId"
      JOIN public."WorkflowTaskActivity" c ON c."firmId" = w."firmId" AND c."workTaskId" = w."id" AND c."kind" = 'TASK_CANCELLED'
        AND c."taskRevision" = NEW."taskRevision" - 1 AND c."actorUserId" <> NEW."actorUserId"
      WHERE w."firmId" = NEW."firmId" AND w."id" = NEW."workTaskId" AND w."status" = 'CANCELLED'
        AND s."requiredTask" AND s."applicabilityCondition" IS NOT NULL) THEN
      RAISE EXCEPTION 'a second person confirms that a cancelled conditional task does not apply' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'workflow task activity is append-only' USING ERRCODE = '55000';
END $function$;

ALTER TABLE "WorkflowTaskActivity" DROP CONSTRAINT "WorkflowTaskActivity_values_check";
ALTER TABLE "WorkflowTaskActivity" ADD CONSTRAINT "WorkflowTaskActivity_values_check" CHECK ((((kind)::text = ANY ((ARRAY['TASK_CREATED'::character varying, 'TASK_ASSIGNED'::character varying, 'TASK_REASSIGNED'::character varying, 'TASK_COMPLETED'::character varying, 'TASK_DUE_DATE_CHANGED'::character varying, 'TASK_EVIDENCE_RULE_CHANGED'::character varying, 'TASK_DEPENDENCIES_CHANGED'::character varying, 'TASK_CANCELLED'::character varying, 'TASK_REOPENED'::character varying, 'TASK_SUSPENDED'::character varying, 'TASK_RESUMED'::character varying, 'TASK_PBC_DRAFT_LINKED'::character varying, 'TASK_NOT_APPLICABLE'::character varying])::text[])) AND ("taskRevision" >= 1) AND (((kind)::text = ANY ((ARRAY['TASK_ASSIGNED'::character varying, 'TASK_REASSIGNED'::character varying])::text[])) = ("assigneeUserId" IS NOT NULL)) AND (((kind)::text = 'TASK_DUE_DATE_CHANGED'::text) = ("previousDueDate" IS DISTINCT FROM "newDueDate")) AND (((kind)::text = ANY ((ARRAY['TASK_CANCELLED'::character varying, 'TASK_REOPENED'::character varying, 'TASK_SUSPENDED'::character varying, 'TASK_RESUMED'::character varying, 'TASK_NOT_APPLICABLE'::character varying])::text[])) = ((reason IS NOT NULL) AND ((length(TRIM(BOTH FROM reason)) >= 1) AND (length(TRIM(BOTH FROM reason)) <= 2000)))) AND (((kind)::text <> 'TASK_PBC_DRAFT_LINKED'::text) OR (("previousDueDate" IS NULL) AND ("newDueDate" IS NULL) AND (reason IS NULL)))));
