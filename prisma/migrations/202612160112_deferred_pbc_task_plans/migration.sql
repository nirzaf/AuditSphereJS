-- Retain a single deferred typed PBC plan step. No request, communication, upload, or professional evidence is created.
ALTER TABLE "WorkflowTaskPlanReceipt"
 ADD COLUMN "pbcDraftsDeferred" boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT "WorkflowTaskPlanReceipt_deferred_pbc_schedule" CHECK (
  NOT "pbcDraftsDeferred" OR ( "taskCount" = 1 AND "milestonePlanId" IS NOT NULL
   AND "milestonePlanRevision" IS NOT NULL AND "scheduleBasisDate" IS NOT NULL )
 );

-- The general 106 header trigger still checks the current published revision, exact
-- engagement generation, schedule, and every step. This branch is more restrictive
-- and does not replace the established graph, evidence, or applicability guards.
CREATE FUNCTION validate_native_deferred_pbc_header() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM public."Engagement" e
   JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId")
   JOIN public."EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(e."firmId",e."clientId",e.id)
   JOIN public."ClientPortalIntent" pi ON (pi."firmId",pi."clientId",pi."activatedEngagementId")=(e."firmId",e."clientId",e.id)
   WHERE (e."firmId",e."clientId",e.id,e.version)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."engagementGeneration")
     AND c.status='ACTIVE' AND a."resultGeneration" <= e.version AND pi.state='READY_TO_INVITE'
     AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL')
     AND e."periodStart" IS NOT NULL AND e."periodEnd" IS NOT NULL AND e."periodStart"<=e."periodEnd"
     AND NOT EXISTS (SELECT 1 FROM public."EngagementHold" h WHERE
      (h."firmId",h."clientId",h."engagementId")=(e."firmId",e."clientId",e.id) AND h."releasedAt" IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateDependency" d WHERE
      (d."firmId",d."templateRevisionId")=(NEW."firmId",NEW."templateRevisionId"))
     AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateEvidenceRequirement" r WHERE
      (r."firmId",r."templateRevisionId")=(NEW."firmId",NEW."templateRevisionId"))
     AND EXISTS (SELECT 1 FROM public."WorkflowTemplateStep" s WHERE
      (s."firmId",s."templateRevisionId")=(NEW."firmId",NEW."templateRevisionId")
      AND s."requiredTask" AND s."applicabilityCondition" IS NULL AND s."dueDateOffsetDays" IS NOT NULL
      AND s."pbcRequestReference" IS NULL AND s."pbcEntityScope"=e."serviceRoute"
      AND length(btrim(s."pbcObjective")) BETWEEN 1 AND 2000
      AND length(btrim(s."pbcArea")) BETWEEN 1 AND 200
      AND length(btrim(s."pbcRequestedFormat")) BETWEEN 1 AND 200
      AND length(btrim(s."pbcConfidentiality")) BETWEEN 1 AND 100
      AND length(btrim(s."pbcAcceptanceCriteria")) BETWEEN 1 AND 4000)
 ) THEN
   RAISE EXCEPTION 'A deferred PBC plan needs one real scheduled typed PBC step and current activation' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER task_plan_validate_deferred_pbc BEFORE INSERT ON "WorkflowTaskPlanReceipt"
 FOR EACH ROW WHEN (NEW."pbcDraftsDeferred")
 EXECUTE FUNCTION validate_native_deferred_pbc_header();

CREATE OR REPLACE FUNCTION validate_task_plan_item() RETURNS trigger LANGUAGE plpgsql AS $guard$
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
      AND s."applicabilityCondition" IS NULL AND s."pbcRequestReference" IS NULL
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
$guard$;

-- Native acceptance evidence does not exist in this migration. Neither manually
-- completed status nor an ad hoc evidence change can satisfy a deferred PBC task.
-- The untouched 104 item guard already requires IN_PROGRESS at receipt creation.
CREATE FUNCTION prevent_deferred_pbc_task_completion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF EXISTS (
   SELECT 1 FROM public."WorkflowTaskPlanReceiptItem" i
   JOIN public."WorkflowTaskPlanReceipt" h ON (h."firmId",h."clientId",h."engagementId",h."templateRevisionId",h.id)
      =(i."firmId",i."clientId",i."engagementId",i."templateRevisionId",i."receiptId")
   WHERE (i."firmId",i."clientId",i."engagementId",i."workTaskId")=(OLD."firmId",OLD."clientId",OLD."engagementId",OLD.id)
     AND h."pbcDraftsDeferred"
 ) THEN
   RAISE EXCEPTION 'Deferred PBC task needs authoritative accepted evidence before completion' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "WorkTask_deferred_pbc_completion" BEFORE UPDATE OF status ON "WorkTask"
 FOR EACH ROW WHEN (NEW.status='COMPLETED' AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION prevent_deferred_pbc_task_completion();
