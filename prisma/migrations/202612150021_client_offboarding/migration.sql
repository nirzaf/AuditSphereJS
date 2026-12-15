CREATE TABLE "ClientOffboardingRecord" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "requestKey" uuid NOT NULL,
  "decidedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "decidedAt" timestamptz(6) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'BLOCKED_DECISION' CHECK (status = 'BLOCKED_DECISION'),
  "readinessDigest" char(64) NOT NULL CHECK ("readinessDigest" ~ '^[a-f0-9]{64}$'),
  "readinessSnapshot" jsonb NOT NULL,
  "dispositionNotes" varchar(2000) NOT NULL CHECK (btrim("dispositionNotes") <> ''),
  "acknowledgedActionItems" text[] NOT NULL DEFAULT ARRAY[]::text[],
  FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  UNIQUE ("firmId","clientId","requestKey"),
  CHECK (("readinessSnapshot"->>'clientId' = "clientId"::text
    AND "readinessSnapshot"->>'readinessDigest' = "readinessDigest"
    AND "readinessSnapshot"->>'overallState' IN ('ACTION_REQUIRED','UNKNOWN','NO_FINDINGS')
    AND "readinessSnapshot"->>'archiveRevision' ~ '^[0-9]+$'
    AND jsonb_typeof("readinessSnapshot"->'isArchived') = 'boolean'
    AND jsonb_typeof("readinessSnapshot"->'sections') = 'array') IS TRUE)
);
CREATE TRIGGER offboarding_review_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientOffboardingRecord"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
