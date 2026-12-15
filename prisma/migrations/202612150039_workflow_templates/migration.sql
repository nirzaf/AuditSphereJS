-- Practice workflow templates (source WorkflowTemplateService and migrations WorkflowTemplateCatalog,
-- WorkflowTemplateOpenRevision, WorkflowTemplatePbcDefinitions, WorkflowTemplateTaskGroups,
-- WorkflowTemplateEvidenceRequirements and WorkflowStepApplicabilityCondition): firm-wide operational checklist
-- templates whose revisions move DRAFT -> REVIEWED (by someone other than the author and last editor) -> PUBLISHED ->
-- SUPERSEDED. Published content is locked here as in the source; a later change is a new revision. Templates only
-- organise work; they never satisfy a professional, commercial, lifecycle, release or archive gate.

CREATE TABLE "WorkflowTemplate" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "archivedAt" TIMESTAMPTZ(6),
    "archivedByUserId" UUID,
    CONSTRAINT "WorkflowTemplate_pkey" PRIMARY KEY ("id"),
    -- Source ck_workflow_template_archive.
    CONSTRAINT "WorkflowTemplate_archive_check" CHECK (
      ("archivedAt" IS NULL AND "archivedByUserId" IS NULL) OR ("archivedAt" IS NOT NULL AND "archivedByUserId" IS NOT NULL))
);
CREATE UNIQUE INDEX "WorkflowTemplate_firmId_id_key" ON "WorkflowTemplate"("firmId", "id");
CREATE INDEX "WorkflowTemplate_firmId_createdAt_idx" ON "WorkflowTemplate"("firmId", "createdAt");
ALTER TABLE "WorkflowTemplate" ADD CONSTRAINT "WorkflowTemplate_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplate" ADD CONSTRAINT "WorkflowTemplate_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplate" ADD CONSTRAINT "WorkflowTemplate_archiver_fkey" FOREIGN KEY ("archivedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "WorkflowTemplateRevision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "templateId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "serviceRoute" VARCHAR(50) NOT NULL,
    "industryKey" VARCHAR(80),
    "status" VARCHAR(24) NOT NULL,
    "contentDigest" VARCHAR(64) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "lastEditedByUserId" UUID NOT NULL,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(6),
    "publishedByUserId" UUID,
    "publishedAt" TIMESTAMPTZ(6),
    "revision" BIGINT NOT NULL,
    CONSTRAINT "WorkflowTemplateRevision_pkey" PRIMARY KEY ("id"),
    -- Source ck_workflow_template_revision_values.
    CONSTRAINT "WorkflowTemplateRevision_values_check" CHECK (
      "version" >= 1 AND "revision" >= 1 AND "status" IN ('DRAFT','REVIEWED','PUBLISHED','SUPERSEDED')
      AND length(trim("name")) BETWEEN 2 AND 160 AND length(trim("serviceRoute")) BETWEEN 1 AND 50
      AND "contentDigest" ~ '^[0-9a-f]{64}$'
      AND (("reviewedByUserId" IS NULL AND "reviewedAt" IS NULL) OR ("reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL))
      AND (("publishedByUserId" IS NULL AND "publishedAt" IS NULL) OR ("publishedByUserId" IS NOT NULL AND "publishedAt" IS NOT NULL))
      AND ("status" NOT IN ('REVIEWED','PUBLISHED','SUPERSEDED') OR ("reviewedAt" IS NOT NULL
        AND "reviewedByUserId" <> "createdByUserId" AND "reviewedByUserId" <> "lastEditedByUserId"))
      AND ("status" NOT IN ('PUBLISHED','SUPERSEDED') OR "publishedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "WorkflowTemplateRevision_firmId_id_key" ON "WorkflowTemplateRevision"("firmId", "id");
CREATE UNIQUE INDEX "WorkflowTemplateRevision_firmId_templateId_id_key" ON "WorkflowTemplateRevision"("firmId", "templateId", "id");
CREATE UNIQUE INDEX "WorkflowTemplateRevision_firmId_templateId_version_key" ON "WorkflowTemplateRevision"("firmId", "templateId", "version");
CREATE INDEX "WorkflowTemplateRevision_firmId_templateId_status_idx" ON "WorkflowTemplateRevision"("firmId", "templateId", "status");
-- Source UX_workflow_template_one_open_revision and UX_workflow_template_one_published_revision.
CREATE UNIQUE INDEX "WorkflowTemplateRevision_one_open_key" ON "WorkflowTemplateRevision"("firmId", "templateId") WHERE "status" IN ('DRAFT','REVIEWED');
CREATE UNIQUE INDEX "WorkflowTemplateRevision_one_published_key" ON "WorkflowTemplateRevision"("firmId", "templateId") WHERE "status" = 'PUBLISHED';
ALTER TABLE "WorkflowTemplateRevision" ADD CONSTRAINT "WorkflowTemplateRevision_template_fkey" FOREIGN KEY ("firmId", "templateId") REFERENCES "WorkflowTemplate"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateRevision" ADD CONSTRAINT "WorkflowTemplateRevision_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateRevision" ADD CONSTRAINT "WorkflowTemplateRevision_editor_fkey" FOREIGN KEY ("lastEditedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateRevision" ADD CONSTRAINT "WorkflowTemplateRevision_reviewer_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateRevision" ADD CONSTRAINT "WorkflowTemplateRevision_publisher_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "WorkflowTemplateStep" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "templateRevisionId" UUID NOT NULL,
    "stableKey" VARCHAR(80) NOT NULL,
    "phase" VARCHAR(40) NOT NULL,
    "taskGroupName" VARCHAR(120),
    "title" VARCHAR(200) NOT NULL,
    "instructions" VARCHAR(4000) NOT NULL,
    "suggestedStaffingLevel" VARCHAR(40),
    "estimatedEffortMinutes" INTEGER,
    "dueDateOffsetDays" INTEGER,
    "pbcRequestReference" VARCHAR(120),
    "requiredTask" BOOLEAN NOT NULL,
    "applicabilityCondition" VARCHAR(500),
    "sortOrder" INTEGER NOT NULL,
    "pbcObjective" VARCHAR(2000),
    "pbcEntityScope" VARCHAR(500),
    "pbcArea" VARCHAR(200),
    "pbcRequestedFormat" VARCHAR(200),
    "pbcControlTotals" VARCHAR(2000),
    "pbcConfidentiality" VARCHAR(100),
    "pbcAcceptanceCriteria" VARCHAR(4000),
    CONSTRAINT "WorkflowTemplateStep_pkey" PRIMARY KEY ("id"),
    -- Source ck_workflow_template_step_values, plus the command's applicability rule (docs/parity D-P28).
    CONSTRAINT "WorkflowTemplateStep_values_check" CHECK (
      "stableKey" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
      AND "phase" IN ('CLIENT_ONBOARDING','AUDIT_PLANNING','AUDIT_FIELDWORK','MANAGER_REVIEW','PARTNER_SIGNOFF','REPORT_DELIVERY','ARCHIVE_CLOSE')
      AND length(trim("title")) BETWEEN 1 AND 200 AND length("instructions") <= 4000
      AND ("suggestedStaffingLevel" IS NULL OR "suggestedStaffingLevel" IN ('ENGAGEMENT_PARTNER','AUDIT_MANAGER','SENIOR_AUDITOR','STAFF_ASSOCIATE'))
      AND ("estimatedEffortMinutes" IS NULL OR "estimatedEffortMinutes" BETWEEN 1 AND 1000000)
      AND ("dueDateOffsetDays" IS NULL OR "dueDateOffsetDays" BETWEEN -3650 AND 3650)
      AND ("pbcRequestReference" IS NULL OR length(trim("pbcRequestReference")) BETWEEN 1 AND 120)
      AND ("taskGroupName" IS NULL OR length(trim("taskGroupName")) BETWEEN 1 AND 120)
      AND (("pbcObjective" IS NULL AND "pbcEntityScope" IS NULL AND "pbcArea" IS NULL AND "pbcRequestedFormat" IS NULL
            AND "pbcControlTotals" IS NULL AND "pbcConfidentiality" IS NULL AND "pbcAcceptanceCriteria" IS NULL)
        OR (length(trim("pbcObjective")) BETWEEN 1 AND 2000 AND length(trim("pbcEntityScope")) BETWEEN 1 AND 500
            AND length(trim("pbcArea")) BETWEEN 1 AND 200 AND length(trim("pbcRequestedFormat")) BETWEEN 1 AND 200
            AND ("pbcControlTotals" IS NULL OR length(trim("pbcControlTotals")) BETWEEN 1 AND 2000)
            AND length(trim("pbcConfidentiality")) BETWEEN 1 AND 100 AND length(trim("pbcAcceptanceCriteria")) BETWEEN 1 AND 4000
            AND "dueDateOffsetDays" IS NOT NULL))
      AND ("applicabilityCondition" IS NULL OR ("requiredTask" AND length(trim("applicabilityCondition")) BETWEEN 1 AND 500))
      AND "sortOrder" BETWEEN 1 AND 100000)
);
CREATE UNIQUE INDEX "WorkflowTemplateStep_firmId_templateRevisionId_id_key" ON "WorkflowTemplateStep"("firmId", "templateRevisionId", "id");
CREATE UNIQUE INDEX "WorkflowTemplateStep_firmId_templateRevisionId_stableKey_key" ON "WorkflowTemplateStep"("firmId", "templateRevisionId", "stableKey");
CREATE INDEX "WorkflowTemplateStep_firmId_templateRevisionId_sortOrder_idx" ON "WorkflowTemplateStep"("firmId", "templateRevisionId", "sortOrder");
ALTER TABLE "WorkflowTemplateStep" ADD CONSTRAINT "WorkflowTemplateStep_revision_fkey" FOREIGN KEY ("firmId", "templateRevisionId") REFERENCES "WorkflowTemplateRevision"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "WorkflowTemplateEvidenceRequirement" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "templateRevisionId" UUID NOT NULL,
    "templateStepId" UUID NOT NULL,
    "requirementKey" VARCHAR(80) NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    CONSTRAINT "WorkflowTemplateEvidenceRequirement_pkey" PRIMARY KEY ("id"),
    -- Source ck_workflow_template_evidence_requirement_values.
    CONSTRAINT "WorkflowTemplateEvidenceRequirement_values_check" CHECK (
      "requirementKey" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
      AND "kind" IN ('CURRENT_MATERIALITY_APPROVED','PBC_ACCEPTED_OR_CLOSED','CURRENT_PROCEDURE_REVIEWED'))
);
CREATE UNIQUE INDEX "WorkflowTemplateEvidenceRequirement_step_key" ON "WorkflowTemplateEvidenceRequirement"("firmId", "templateRevisionId", "templateStepId", "requirementKey");
ALTER TABLE "WorkflowTemplateEvidenceRequirement" ADD CONSTRAINT "WorkflowTemplateEvidenceRequirement_revision_fkey" FOREIGN KEY ("firmId", "templateRevisionId") REFERENCES "WorkflowTemplateRevision"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateEvidenceRequirement" ADD CONSTRAINT "WorkflowTemplateEvidenceRequirement_step_fkey" FOREIGN KEY ("firmId", "templateRevisionId", "templateStepId") REFERENCES "WorkflowTemplateStep"("firmId", "templateRevisionId", "id") ON DELETE RESTRICT;

CREATE TABLE "WorkflowTemplateDependency" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "templateRevisionId" UUID NOT NULL,
    "predecessorStepId" UUID NOT NULL,
    "successorStepId" UUID NOT NULL,
    "dependencyType" VARCHAR(40) NOT NULL,
    CONSTRAINT "WorkflowTemplateDependency_pkey" PRIMARY KEY ("id"),
    -- Source ck_workflow_template_dependency_values.
    CONSTRAINT "WorkflowTemplateDependency_values_check" CHECK ("predecessorStepId" <> "successorStepId" AND "dependencyType" = 'TASK_COMPLETED')
);
CREATE UNIQUE INDEX "WorkflowTemplateDependency_edge_key" ON "WorkflowTemplateDependency"("firmId", "templateRevisionId", "predecessorStepId", "successorStepId");
ALTER TABLE "WorkflowTemplateDependency" ADD CONSTRAINT "WorkflowTemplateDependency_revision_fkey" FOREIGN KEY ("firmId", "templateRevisionId") REFERENCES "WorkflowTemplateRevision"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateDependency" ADD CONSTRAINT "WorkflowTemplateDependency_predecessor_fkey" FOREIGN KEY ("firmId", "templateRevisionId", "predecessorStepId") REFERENCES "WorkflowTemplateStep"("firmId", "templateRevisionId", "id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateDependency" ADD CONSTRAINT "WorkflowTemplateDependency_successor_fkey" FOREIGN KEY ("firmId", "templateRevisionId", "successorStepId") REFERENCES "WorkflowTemplateStep"("firmId", "templateRevisionId", "id") ON DELETE RESTRICT;

CREATE TABLE "WorkflowTemplateDecision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "templateId" UUID NOT NULL,
    "templateRevisionId" UUID,
    "kind" VARCHAR(24) NOT NULL,
    "contentDigest" VARCHAR(64) NOT NULL,
    "rationale" VARCHAR(1000) NOT NULL,
    "actorUserId" UUID NOT NULL,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "WorkflowTemplateDecision_pkey" PRIMARY KEY ("id"),
    -- Source ck_workflow_template_decision_values.
    CONSTRAINT "WorkflowTemplateDecision_values_check" CHECK (
      "kind" IN ('DRAFT_CREATED','DRAFT_EDITED','REVIEWED','PUBLISHED','SUPERSEDED','ARCHIVED')
      AND "contentDigest" ~ '^[0-9a-f]{64}$' AND length(trim("rationale")) BETWEEN 1 AND 1000)
);
CREATE INDEX "WorkflowTemplateDecision_firmId_templateId_occurredAt_idx" ON "WorkflowTemplateDecision"("firmId", "templateId", "occurredAt");
ALTER TABLE "WorkflowTemplateDecision" ADD CONSTRAINT "WorkflowTemplateDecision_template_fkey" FOREIGN KEY ("firmId", "templateId") REFERENCES "WorkflowTemplate"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateDecision" ADD CONSTRAINT "WorkflowTemplateDecision_revision_fkey" FOREIGN KEY ("firmId", "templateId", "templateRevisionId") REFERENCES "WorkflowTemplateRevision"("firmId", "templateId", "id") ON DELETE RESTRICT;
ALTER TABLE "WorkflowTemplateDecision" ADD CONSTRAINT "WorkflowTemplateDecision_actor_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Source guard_workflow_template_revision: the only transitions are a draft edit, an independent review of the exact
-- draft, publication of the exact reviewed revision and supersession of a published one.
CREATE FUNCTION workflow_template_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'workflow template revisions are retained';
  END IF;
  IF ROW(NEW."id", NEW."firmId", NEW."templateId", NEW."version", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM ROW(OLD."id", OLD."firmId", OLD."templateId", OLD."version", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'workflow template revision identity is immutable';
  END IF;
  IF OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT' THEN
    IF NEW."revision" <> OLD."revision" + 1 OR NEW."reviewedByUserId" IS DISTINCT FROM OLD."reviewedByUserId" OR
       NEW."reviewedAt" IS DISTINCT FROM OLD."reviewedAt" OR NEW."publishedByUserId" IS DISTINCT FROM OLD."publishedByUserId" OR
       NEW."publishedAt" IS DISTINCT FROM OLD."publishedAt" THEN
      RAISE EXCEPTION 'draft edit must advance revision without review or publication metadata';
    END IF;
    RETURN NEW;
  ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'REVIEWED' THEN
    IF ROW(NEW."name", NEW."serviceRoute", NEW."industryKey", NEW."contentDigest", NEW."lastEditedByUserId", NEW."updatedAt")
       IS DISTINCT FROM ROW(OLD."name", OLD."serviceRoute", OLD."industryKey", OLD."contentDigest", OLD."lastEditedByUserId", OLD."updatedAt") OR
       NEW."revision" <> OLD."revision" + 1 OR NEW."reviewedByUserId" IS NULL OR NEW."reviewedAt" IS NULL OR
       NEW."publishedByUserId" IS DISTINCT FROM OLD."publishedByUserId" OR NEW."publishedAt" IS DISTINCT FROM OLD."publishedAt" THEN
      RAISE EXCEPTION 'review must bind the exact unchanged draft revision';
    END IF;
    RETURN NEW;
  ELSIF OLD."status" = 'REVIEWED' AND NEW."status" = 'PUBLISHED' THEN
    IF ROW(NEW."name", NEW."serviceRoute", NEW."industryKey", NEW."contentDigest", NEW."createdByUserId",
           NEW."createdAt", NEW."lastEditedByUserId", NEW."updatedAt", NEW."reviewedByUserId", NEW."reviewedAt")
       IS DISTINCT FROM ROW(OLD."name", OLD."serviceRoute", OLD."industryKey", OLD."contentDigest", OLD."createdByUserId",
           OLD."createdAt", OLD."lastEditedByUserId", OLD."updatedAt", OLD."reviewedByUserId", OLD."reviewedAt") OR
       NEW."revision" <> OLD."revision" + 1 OR NEW."publishedByUserId" IS NULL OR NEW."publishedAt" IS NULL THEN
      RAISE EXCEPTION 'publication must preserve the independently reviewed revision';
    END IF;
    RETURN NEW;
  ELSIF OLD."status" = 'PUBLISHED' AND NEW."status" = 'SUPERSEDED' THEN
    IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
      RAISE EXCEPTION 'superseding cannot mutate published template content';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'invalid workflow template revision transition: % to %', OLD."status", NEW."status";
END;
$$;
CREATE TRIGGER "WorkflowTemplateRevision_guard" BEFORE UPDATE OR DELETE ON "WorkflowTemplateRevision"
  FOR EACH ROW EXECUTE FUNCTION workflow_template_revision_guard();

-- Source guard_workflow_template_step_write: steps and dependencies change only while their revision is a draft.
CREATE FUNCTION workflow_template_step_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  revision_status text;
  scoped_revision uuid;
  scoped_firm uuid;
BEGIN
  scoped_revision := CASE WHEN TG_OP = 'DELETE' THEN OLD."templateRevisionId" ELSE NEW."templateRevisionId" END;
  scoped_firm := CASE WHEN TG_OP = 'DELETE' THEN OLD."firmId" ELSE NEW."firmId" END;
  SELECT "status" INTO revision_status FROM "WorkflowTemplateRevision" WHERE "firmId" = scoped_firm AND "id" = scoped_revision;
  IF revision_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'steps may only change while their template revision is a draft';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;
CREATE TRIGGER "WorkflowTemplateStep_guard" BEFORE INSERT OR UPDATE OR DELETE ON "WorkflowTemplateStep"
  FOR EACH ROW EXECUTE FUNCTION workflow_template_step_write_guard();
CREATE TRIGGER "WorkflowTemplateDependency_guard" BEFORE INSERT OR UPDATE OR DELETE ON "WorkflowTemplateDependency"
  FOR EACH ROW EXECUTE FUNCTION workflow_template_step_write_guard();

-- Source guard_workflow_template_evidence_declaration: declarations belong to a draft and are at most eight a step.
CREATE FUNCTION workflow_template_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision_state text; declaration_count integer;
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW."id", NEW."firmId", NEW."templateRevisionId", NEW."templateStepId")
      IS DISTINCT FROM ROW(OLD."id", OLD."firmId", OLD."templateRevisionId", OLD."templateStepId") THEN
    RAISE EXCEPTION 'Template evidence declaration identity is immutable';
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT "status" INTO revision_state FROM "WorkflowTemplateRevision"
      WHERE "firmId" = OLD."firmId" AND "id" = OLD."templateRevisionId" FOR UPDATE;
    IF revision_state IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'Reviewed template evidence declarations are immutable';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT "status" INTO revision_state FROM "WorkflowTemplateRevision"
    WHERE "firmId" = NEW."firmId" AND "id" = NEW."templateRevisionId" FOR UPDATE;
  IF revision_state IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Evidence declarations require a draft template revision';
  END IF;
  SELECT count(*) INTO declaration_count FROM "WorkflowTemplateEvidenceRequirement"
    WHERE "firmId" = NEW."firmId" AND "templateRevisionId" = NEW."templateRevisionId"
      AND "templateStepId" = NEW."templateStepId" AND "id" <> NEW."id";
  IF declaration_count >= 8 THEN RAISE EXCEPTION 'Template evidence declaration limit exceeded'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER "WorkflowTemplateEvidenceRequirement_guard" BEFORE INSERT OR UPDATE OR DELETE ON "WorkflowTemplateEvidenceRequirement"
  FOR EACH ROW EXECUTE FUNCTION workflow_template_evidence_guard();

-- Source guard_workflow_template_identity: a template is retained and may only be archived, once.
CREATE FUNCTION workflow_template_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'workflow template identities are retained'; END IF;
  IF ROW(NEW."id", NEW."firmId", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM ROW(OLD."id", OLD."firmId", OLD."createdByUserId", OLD."createdAt") OR
     OLD."archivedAt" IS NOT NULL OR NEW."archivedAt" IS NULL OR NEW."archivedByUserId" IS NULL THEN
    RAISE EXCEPTION 'workflow template identity only permits one-way archival';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "WorkflowTemplate_guard" BEFORE UPDATE OR DELETE ON "WorkflowTemplate"
  FOR EACH ROW EXECUTE FUNCTION workflow_template_identity_guard();

-- Source prevent_workflow_template_decision_mutation.
CREATE FUNCTION workflow_template_decision_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'workflow template decisions are append-only'; END;
$$;
CREATE TRIGGER "WorkflowTemplateDecision_append_only" BEFORE UPDATE OR DELETE ON "WorkflowTemplateDecision"
  FOR EACH ROW EXECUTE FUNCTION workflow_template_decision_append_only();
