-- Additive only. Never discard retained revisions during a binary rollback.
CREATE TABLE "AcceptanceQuestionEvidence" (
  id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL,
  bank varchar(2) NOT NULL CHECK (bank IN ('CE','RV')),
  "questionCode" varchar(6) NOT NULL CHECK ("questionCode" ~ ('^' || bank || '-[0-9]{3}$')),
  generation bigint NOT NULL CHECK (generation > 0), revision bigint NOT NULL CHECK (revision > 0),
  action text NOT NULL, "skipReason" text, "fileName" text, content bytea, "contentSha256" text, "byteCount" integer,
  "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "requestId" uuid NOT NULL, "requestSha256" text NOT NULL CHECK ("requestSha256" ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY ("firmId","clientId") REFERENCES "Client"("firmId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT acceptance_evidence_shape CHECK (
    (action = 'ATTACHED' AND "skipReason" IS NULL AND "fileName" IS NOT NULL AND length("fileName") BETWEEN 5 AND 255
      AND content IS NOT NULL AND "byteCount" IS NOT NULL AND "byteCount" BETWEEN 1 AND 10485760
      AND "byteCount" = octet_length(content) AND "contentSha256" IS NOT NULL AND "contentSha256" = encode(sha256(content),'hex'))
    OR (action = 'SKIPPED' AND "skipReason" IS NOT NULL AND length(trim("skipReason")) BETWEEN 3 AND 2000
      AND "fileName" IS NULL AND content IS NULL AND "contentSha256" IS NULL AND "byteCount" IS NULL))
);
CREATE UNIQUE INDEX acceptance_evidence_request ON "AcceptanceQuestionEvidence" ("firmId","requestId");
CREATE UNIQUE INDEX acceptance_evidence_revision ON "AcceptanceQuestionEvidence" ("firmId","clientId",bank,generation,"questionCode",revision);
CREATE TRIGGER acceptance_evidence_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "AcceptanceQuestionEvidence"
FOR EACH STATEMENT EXECUTE FUNCTION guard_client_acceptance_record();
