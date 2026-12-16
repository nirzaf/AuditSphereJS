-- Reviewed contextual evidence amendments. No manual PBC or procedure links, and no stored satisfaction.
CREATE TABLE "WorkflowTaskEvidenceAmendment" (
  "id" uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "workflowTaskBindingId" uuid NOT NULL,
  "workTaskId" uuid NOT NULL,
  "activityId" uuid NOT NULL,
  "templateOriginId" uuid REFERENCES "WorkflowTaskPlanEvidenceRule"(id) ON DELETE RESTRICT,
  "ruleKey" uuid NOT NULL,
  "kind" varchar(40) NOT NULL,
  "sourceId" uuid NOT NULL,
  "version" integer NOT NULL,
  "state" varchar(24) NOT NULL,
  "taskRevision" bigint NOT NULL,
  "actorUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "idempotencyKey" uuid NOT NULL,
  "requestDigest" varchar(64) NOT NULL,
  "reason" varchar(1000) NOT NULL,
  "occurredAt" timestamptz(6) NOT NULL,
  CONSTRAINT "WorkflowTaskEvidenceAmendment_rule_version_key"
    UNIQUE ("firmId", "workflowTaskBindingId", "kind", "sourceId", "version"),
  CONSTRAINT "WorkflowTaskEvidenceAmendment_binding_revision_key" UNIQUE ("firmId", "workflowTaskBindingId", "taskRevision"),
  CONSTRAINT "WorkflowTaskEvidenceAmendment_activity_key" UNIQUE ("firmId", "activityId"),
  CONSTRAINT "WorkflowTaskEvidenceAmendment_idempotency_key" UNIQUE ("firmId", "actorUserId", "idempotencyKey"),
  CONSTRAINT "WorkflowTaskEvidenceAmendment_binding_fkey"
    FOREIGN KEY ("firmId", "clientId", "engagementId", "workflowTaskBindingId")
    REFERENCES "WorkflowTaskBinding"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskEvidenceAmendment_task_fkey" FOREIGN KEY ("firmId", "workTaskId")
    REFERENCES "WorkTask"("firmId", id) ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskEvidenceAmendment_activity_fkey" FOREIGN KEY ("firmId", "activityId")
    REFERENCES "WorkflowTaskActivity"("firmId", id) ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskEvidenceAmendment_values_check" CHECK (
    "kind" = 'CURRENT_MATERIALITY_APPROVED' AND "sourceId" = '00000000-0000-0000-0000-000000000000'::uuid AND
    "version" >= 1 AND "state" IN ('REQUIRED', 'WITHDRAWN') AND "taskRevision" BETWEEN 2 AND 9007199254740991 AND
    "ruleKey" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "idempotencyKey" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "id" <> "ruleKey" AND "id" <> "idempotencyKey" AND "ruleKey" <> "idempotencyKey" AND
    "requestDigest" ~ '^[0-9a-f]{64}$' AND length(trim("reason")) BETWEEN 1 AND 1000)
);
CREATE INDEX "WorkflowTaskEvidenceAmendment_scope_idx"
  ON "WorkflowTaskEvidenceAmendment"("firmId", "clientId", "engagementId", "workflowTaskBindingId");

CREATE FUNCTION workflow_task_evidence_amendment_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'workflow task evidence amendments are append-only' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "WorkflowTaskEvidenceAmendment_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkflowTaskEvidenceAmendment"
  FOR EACH STATEMENT EXECUTE FUNCTION workflow_task_evidence_amendment_immutable();

CREATE FUNCTION workflow_task_evidence_amendment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  origin "WorkflowTaskPlanEvidenceRule";
  prior "WorkflowTaskEvidenceAmendment";
  task_status text;
BEGIN
  PERFORM 1 FROM "Engagement" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
    AND id = NEW."engagementId" FOR UPDATE;
  SELECT w.status INTO task_status FROM "WorkflowTaskBinding" b
    JOIN "WorkTask" w ON (w."firmId", w."clientId", w."engagementId", w.id) =
      (b."firmId", b."clientId", b."engagementId", b."workTaskId")
    JOIN "WorkflowTaskActivity" a ON (a."firmId", a."clientId", a."engagementId", a."workflowTaskBindingId", a."workTaskId") =
      (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId")
    WHERE (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId", b.revision) =
          (NEW."firmId", NEW."clientId", NEW."engagementId", NEW."workflowTaskBindingId", NEW."workTaskId", NEW."taskRevision")
      AND a.id = NEW."activityId" AND a.kind = 'TASK_EVIDENCE_RULE_CHANGED'
      AND a."taskRevision" = NEW."taskRevision" AND a."actorUserId" = NEW."actorUserId" AND a."occurredAt" = NEW."occurredAt"
      AND b.generation = 1 AND NEW."occurredAt" >= b."createdAt"
      AND (b."sourceKey" ~* '^MANUAL:[0-9a-f]{32}$' OR EXISTS (
        SELECT 1 FROM "WorkflowTaskPlanReceiptItem" i WHERE (i."firmId", i."clientId", i."engagementId", i."workflowTaskBindingId", i."workTaskId") =
          (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId")))
      AND EXISTS (SELECT 1 FROM "WorkflowTaskActivity" created
        WHERE (created."firmId", created."clientId", created."engagementId", created."workflowTaskBindingId", created."workTaskId") =
              (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId")
          AND created."actorUserId" = b."createdByUserId" AND created.kind = 'TASK_CREATED'
          AND created."taskRevision" = 1 AND created."occurredAt" = b."createdAt");
  IF NOT FOUND OR task_status NOT IN ('OPEN', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'workflow evidence amendment requires the current open scoped task and exact activity' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO origin FROM "WorkflowTaskPlanEvidenceRule" r
    WHERE (r."firmId", r."clientId", r."engagementId", r."workflowTaskBindingId", r."workTaskId", r.kind, r."sourceId") =
          (NEW."firmId", NEW."clientId", NEW."engagementId", NEW."workflowTaskBindingId", NEW."workTaskId", NEW.kind, NEW."sourceId");
  IF NEW."templateOriginId" IS DISTINCT FROM origin.id OR
     (origin.id IS NOT NULL AND (NEW."ruleKey" <> origin."ruleKey" OR NEW."taskRevision" <= origin."taskRevision")) THEN
    RAISE EXCEPTION 'workflow evidence amendment must preserve the exact template rule origin' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO prior FROM "WorkflowTaskEvidenceAmendment" r
    WHERE (r."firmId", r."clientId", r."engagementId", r."workflowTaskBindingId", r.kind, r."sourceId") =
          (NEW."firmId", NEW."clientId", NEW."engagementId", NEW."workflowTaskBindingId", NEW.kind, NEW."sourceId")
    ORDER BY r.version DESC LIMIT 1;
  IF FOUND THEN
    IF NEW.version <> prior.version::bigint + 1 OR NEW.state = prior.state OR NEW."ruleKey" <> prior."ruleKey"
       OR NEW."taskRevision" <= prior."taskRevision" OR NEW."occurredAt" < prior."occurredAt"
       OR NEW."templateOriginId" IS DISTINCT FROM prior."templateOriginId" THEN
      RAISE EXCEPTION 'workflow evidence amendment must toggle the reviewed head without changing its rule identity' USING ERRCODE = '23514';
    END IF;
  ELSIF origin.id IS NOT NULL THEN
    IF NEW.version <> 2 OR NEW.state <> 'WITHDRAWN' OR NEW."occurredAt" < origin."occurredAt" THEN
      RAISE EXCEPTION 'the first template rule amendment must withdraw its pinned baseline' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.version <> 1 OR NEW.state <> 'REQUIRED' THEN
    RAISE EXCEPTION 'a new contextual evidence rule must begin required at version one' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "WorkflowTaskEvidenceAmendment_guard" BEFORE INSERT ON "WorkflowTaskEvidenceAmendment"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_evidence_amendment_guard();

-- Preserve the actor's key domain across both immutable stores, at any isolation level.
-- This trigger-only registry is intentionally private to the migration owner.
ALTER TABLE "WorkflowTaskPlanEvidenceRule" ADD CONSTRAINT "WorkflowTaskPlanEvidenceRule_registry_reference_key"
  UNIQUE ("firmId", "actorUserId", "idempotencyKey", id);
ALTER TABLE "WorkflowTaskEvidenceAmendment" ADD CONSTRAINT "WorkflowTaskEvidenceAmendment_registry_reference_key"
  UNIQUE ("firmId", "actorUserId", "idempotencyKey", id);

CREATE TABLE "WorkflowTaskEvidenceRequestKey" (
  "firmId" uuid NOT NULL,
  "actorUserId" uuid NOT NULL,
  "idempotencyKey" uuid NOT NULL,
  "originRuleId" uuid,
  "amendmentId" uuid,
  CONSTRAINT "WorkflowTaskEvidenceRequestKey_pkey" PRIMARY KEY ("firmId", "actorUserId", "idempotencyKey"),
  CONSTRAINT "WorkflowTaskEvidenceRequestKey_one_write" CHECK (("originRuleId" IS NULL) <> ("amendmentId" IS NULL)),
  CONSTRAINT "WorkflowTaskEvidenceRequestKey_origin_fkey"
    FOREIGN KEY ("firmId", "actorUserId", "idempotencyKey", "originRuleId")
    REFERENCES "WorkflowTaskPlanEvidenceRule"("firmId", "actorUserId", "idempotencyKey", id) ON DELETE RESTRICT,
  CONSTRAINT "WorkflowTaskEvidenceRequestKey_amendment_fkey"
    FOREIGN KEY ("firmId", "actorUserId", "idempotencyKey", "amendmentId")
    REFERENCES "WorkflowTaskEvidenceAmendment"("firmId", "actorUserId", "idempotencyKey", id) ON DELETE RESTRICT
);
INSERT INTO "WorkflowTaskEvidenceRequestKey" ("firmId", "actorUserId", "idempotencyKey", "originRuleId")
  SELECT "firmId", "actorUserId", "idempotencyKey", id FROM "WorkflowTaskPlanEvidenceRule";
CREATE TRIGGER "WorkflowTaskEvidenceRequestKey_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkflowTaskEvidenceRequestKey"
  FOR EACH STATEMENT EXECUTE FUNCTION workflow_task_evidence_amendment_immutable();

CREATE FUNCTION workflow_task_evidence_cross_store_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME NOT IN ('WorkflowTaskEvidenceAmendment', 'WorkflowTaskPlanEvidenceRule') THEN
    RAISE EXCEPTION 'invalid task evidence request key origin' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public."WorkflowTaskEvidenceRequestKey" ("firmId", "actorUserId", "idempotencyKey", "originRuleId", "amendmentId")
    VALUES (NEW."firmId", NEW."actorUserId", NEW."idempotencyKey",
      CASE WHEN TG_TABLE_NAME = 'WorkflowTaskPlanEvidenceRule' THEN NEW.id END,
      CASE WHEN TG_TABLE_NAME = 'WorkflowTaskEvidenceAmendment' THEN NEW.id END);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION workflow_task_evidence_cross_store_key() FROM PUBLIC;
REVOKE ALL ON TABLE "WorkflowTaskEvidenceRequestKey" FROM PUBLIC;
CREATE TRIGGER "WorkflowTaskEvidenceAmendment_key_scope" AFTER INSERT ON "WorkflowTaskEvidenceAmendment"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_evidence_cross_store_key();
CREATE TRIGGER "WorkflowTaskPlanEvidenceRule_key_scope" AFTER INSERT ON "WorkflowTaskPlanEvidenceRule"
  FOR EACH ROW EXECUTE FUNCTION workflow_task_evidence_cross_store_key();

-- Keep prior authored withdrawals in the workspace head. Only consumers of required evidence
-- filter state; hiding withdrawn heads here would resurrect template requirements.
CREATE VIEW "WorkflowTaskEffectiveEvidenceRule" WITH (security_invoker = true) AS
  WITH heads AS NOT MATERIALIZED (
    SELECT DISTINCT ON ("firmId", "workflowTaskBindingId", kind, "sourceId") *
    FROM "WorkflowTaskEvidenceAmendment"
    ORDER BY "firmId", "workflowTaskBindingId", kind, "sourceId", version DESC)
  SELECT r.id, r."firmId", r."clientId", r."engagementId", r."workflowTaskBindingId", r."workTaskId",
    r."activityId", r.id AS "templateOriginId", r."templateRequirementId", r."ruleKey", r.kind, r."sourceId",
    r.version, r.state, r."taskRevision", r."actorUserId", r."idempotencyKey", r."requestDigest", r.reason, r."occurredAt"
  FROM "WorkflowTaskPlanEvidenceRule" r WHERE NOT EXISTS (
    SELECT 1 FROM heads h WHERE (h."firmId", h."clientId", h."engagementId", h."workflowTaskBindingId", h.kind, h."sourceId") =
      (r."firmId", r."clientId", r."engagementId", r."workflowTaskBindingId", r.kind, r."sourceId"))
  UNION ALL
  SELECT h.id, h."firmId", h."clientId", h."engagementId", h."workflowTaskBindingId", h."workTaskId",
    h."activityId", h."templateOriginId", r."templateRequirementId", h."ruleKey", h.kind, h."sourceId",
    h.version, h.state, h."taskRevision", h."actorUserId", h."idempotencyKey", h."requestDigest", h.reason, h."occurredAt"
  FROM heads h LEFT JOIN "WorkflowTaskPlanEvidenceRule" r ON r."firmId" = h."firmId" AND r.id = h."templateOriginId";

-- Replace only the dependency on the 106 reverse activity assertion. Both original and
-- amended evidence changes now have to explain their exact activity. Truncating either
-- evidence table is blocked, so a legitimate withdrawal cannot disappear.
CREATE OR REPLACE FUNCTION require_task_plan_rule_on_activity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "WorkflowTaskPlanEvidenceRule" r WHERE r."firmId" = NEW."firmId" AND r."activityId" = NEW.id)
     + (SELECT count(*) FROM "WorkflowTaskEvidenceAmendment" a WHERE a."firmId" = NEW."firmId" AND a."activityId" = NEW.id) <> 1 THEN
    RAISE EXCEPTION 'task evidence activity must retain exactly one contextual rule or amendment' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
