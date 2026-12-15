-- T064 / D04. The private logical tree is created with its risk evidence in one transaction.
-- No external provider, role grant or invitation is implied by these rows.
CREATE UNIQUE INDEX directory_clearance_scope_key ON "RiskClearance" ("firmId", "clientId", "engagementId", id);

CREATE TABLE "EngagementDirectory" (
  "engagementId" uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "decisionId" uuid,
  "clearanceId" uuid,
  provider text NOT NULL,
  "initialState" text NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT directory_scope_key UNIQUE ("firmId", "clientId", "engagementId"),
  FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement" ("firmId", "clientId", id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT directory_decision_fk FOREIGN KEY ("firmId", "clientId", "decisionId")
    REFERENCES "ClientAcceptanceDecision" ("firmId", "clientId", id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT directory_clearance_fk FOREIGN KEY ("firmId", "clientId", "engagementId", "clearanceId")
    REFERENCES "RiskClearance" ("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK (num_nonnulls("clearanceId", "decisionId") = 1),
  CHECK ((provider = 'local-s3' AND "initialState" = 'LOGICAL_READY') OR
         (provider = 'graph' AND "initialState" IN ('WAITING_FOR_BINDING', 'PENDING_PROVIDER')))
);

CREATE TABLE "EngagementDirectoryCategory" (
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 5),
  name text NOT NULL,
  prefix text NOT NULL UNIQUE,
  PRIMARY KEY ("engagementId", ordinal),
  UNIQUE ("engagementId", name),
  FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "EngagementDirectory" ("firmId", "clientId", "engagementId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK (name = (ARRAY['01_Administration & Planning', '02_Trial Balance & Schedules',
    '03_Fieldwork & Testing', '04_Drafts & Deliverables', '05_Final Signed Archive'])[ordinal]),
  CHECK (prefix = "engagementId"::text || '/' || name || '/')
);

-- A receipt without its entire canonical set must never commit, even after an interrupted retry.
CREATE FUNCTION validate_directory_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "EngagementDirectoryCategory" WHERE "engagementId" = NEW."engagementId") <> 5 THEN
    RAISE EXCEPTION 'Engagement directory needs all five categories' USING ERRCODE = '23514';
  END IF;
  IF NEW."decisionId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "ClientAcceptanceDecision" d
    JOIN "Engagement" e ON e.id = NEW."engagementId"
    JOIN "Client" c ON c.id = e."clientId"
    WHERE d.id = NEW."decisionId" AND d.decision = 'Accepted' AND d."decidedByUserId" IS NOT NULL
      AND d."decidedAt" IS NOT NULL AND nullif(btrim(d.conditions), '') IS NULL
      AND d.generation = c."inputGeneration" AND d."serviceRoute" = e."serviceRoute"
      AND (d."engagementId" IS NULL OR d."engagementId" = e.id)
  ) THEN
    RAISE EXCEPTION 'Engagement directory requires current acceptance' USING ERRCODE = '23514';
  END IF;
  IF NEW."clearanceId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "RiskClearance" r JOIN "AcceptanceCase" a ON a.id = r."acceptanceCaseId"
    WHERE r.id = NEW."clearanceId" AND a."engagementId" = NEW."engagementId"
      AND a.status = 'CLEARED' AND a."reviewVersion" = r."reviewVersion" AND a."clearedBy" = r."clearedBy"
      AND a."completedBy" <> r."clearedBy" AND a."completedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Engagement directory requires independent clearance' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER directory_complete AFTER INSERT ON "EngagementDirectory"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_directory_receipt();
CREATE TRIGGER directory_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "EngagementDirectory"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER directory_category_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "EngagementDirectoryCategory"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
