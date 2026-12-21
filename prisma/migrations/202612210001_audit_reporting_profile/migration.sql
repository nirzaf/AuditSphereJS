CREATE TABLE "AuditReportingProfile" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "activationId" uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  "periodStart" date NOT NULL, "periodEnd" date NOT NULL CHECK ("periodEnd" >= "periodStart"),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  framework varchar(100) NOT NULL CHECK (btrim(framework) <> ''),
  edition varchar(100) NOT NULL CHECK (btrim(edition) <> ''),
  "periodRule" varchar(200) NOT NULL CHECK (btrim("periodRule") <> ''),
  "accountingMethod" varchar(200) NOT NULL CHECK (btrim("accountingMethod") <> ''),
  "reviewHierarchy" varchar(200) NOT NULL CHECK (btrim("reviewHierarchy") <> ''),
  "templateFamily" varchar(200) NOT NULL CHECK (btrim("templateFamily") <> ''),
  "creatorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT audit_profile_activation FOREIGN KEY ("firmId","clientId","engagementId","activationId")
    REFERENCES "EngagementActivation" ("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "AuditReportingProfile_engagementId_revision_key" ON "AuditReportingProfile" ("engagementId", revision);

CREATE TABLE "AuditReportingDecision" (
  id uuid PRIMARY KEY,
  "profileId" uuid NOT NULL REFERENCES "AuditReportingProfile"(id) ON DELETE RESTRICT,
  stage varchar(30) NOT NULL CHECK (stage IN ('LOCAL_CONSTRUCTION','METHOD_OWNER_APPROVAL','LIVE_EVIDENCE','RELEASED')),
  "evidenceReference" varchar(2000) NOT NULL CHECK (btrim("evidenceReference") <> ''),
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "decidedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "AuditReportingDecision_profileId_stage_key" ON "AuditReportingDecision" ("profileId", stage);

CREATE FUNCTION check_audit_profile_independence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.stage IN ('METHOD_OWNER_APPROVAL','RELEASED') AND EXISTS (
    SELECT FROM "AuditReportingProfile" WHERE id = NEW."profileId" AND "creatorId" = NEW."actorId"
  ) THEN
    RAISE EXCEPTION 'Audit reporting profile requires independent approval';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_independence BEFORE INSERT ON "AuditReportingDecision"
  FOR EACH ROW EXECUTE FUNCTION check_audit_profile_independence();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditReportingProfile"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditReportingDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
