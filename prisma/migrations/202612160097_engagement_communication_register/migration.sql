-- Engagement communication register (source EngagementCommunicationNote and EngagementCommunicationRegister, docs/parity
-- D-P53): an internal, append-only note of a meeting, telephone conversation or correspondence with any follow-up
-- commitment. Recording a note contacts no one. Each author's request key binds one note and its exact request digest.
CREATE TABLE "EngagementCommunicationNote" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "authorUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "requestId" UUID NOT NULL,
  "requestDigest" CHAR(64) NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "occurredOn" DATE NOT NULL,
  "subject" VARCHAR(200) NOT NULL,
  "notes" VARCHAR(6000) NOT NULL,
  "correspondenceReference" VARCHAR(250),
  "commitment" VARCHAR(2000),
  "followUpOn" DATE,
  "responsibleUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "recordedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "EngagementCommunicationNote_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "EngagementCommunicationNote_request_key" UNIQUE ("firmId", "engagementId", "authorUserId", "requestId"),
  CONSTRAINT "EngagementCommunicationNote_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "EngagementCommunicationNote_content_check" CHECK (
    "kind" IN ('MEETING', 'PHONE_CALL', 'CORRESPONDENCE') AND
    "requestId" <> '00000000-0000-0000-0000-000000000000' AND "requestDigest" ~ '^[0-9a-f]{64}$' AND
    "occurredOn" <= ("recordedAt" AT TIME ZONE 'UTC')::date AND
    length("subject") BETWEEN 1 AND 200 AND "subject" = btrim("subject") AND "subject" !~ '[[:cntrl:]]' AND
    length("notes") BETWEEN 1 AND 6000 AND "notes" = btrim("notes") AND
    ("correspondenceReference" IS NULL OR (length("correspondenceReference") BETWEEN 1 AND 250 AND
      "correspondenceReference" = btrim("correspondenceReference") AND "correspondenceReference" !~ '[[:cntrl:]]')) AND
    ("commitment" IS NULL OR (length("commitment") BETWEEN 1 AND 2000 AND "commitment" = btrim("commitment"))) AND
    ("kind" <> 'CORRESPONDENCE' OR "correspondenceReference" IS NOT NULL) AND
    (("followUpOn" IS NULL) = ("responsibleUserId" IS NULL)) AND
    ("followUpOn" IS NULL OR ("followUpOn" >= "occurredOn" AND "commitment" IS NOT NULL)))
);

CREATE INDEX "EngagementCommunicationNote_register_idx"
  ON "EngagementCommunicationNote" ("firmId", "engagementId", "occurredOn" DESC, "recordedAt" DESC, "id" DESC);

-- The register is append-only: a recorded note is never changed or removed.
CREATE FUNCTION engagement_communication_note_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'engagement communication notes are retained unchanged' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "EngagementCommunicationNote_guard" BEFORE UPDATE OR DELETE ON "EngagementCommunicationNote"
  FOR EACH ROW EXECUTE FUNCTION engagement_communication_note_guard();
