BEGIN;
CREATE TABLE "ClientLedgerPart" (
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "streamId" uuid NOT NULL,
  "partNumber" integer NOT NULL,
  "expectedParts" integer NOT NULL CHECK ("expectedParts" BETWEEN 1 AND 10000),
  "expectedJournals" integer NOT NULL CHECK ("expectedJournals" BETWEEN "expectedParts" AND 100000),
  "expectedLines" integer NOT NULL CHECK ("expectedLines" BETWEEN "expectedJournals" AND 500000),
  "journalCount" integer NOT NULL CHECK ("journalCount" BETWEEN 1 AND 1000),
  "lineCount" integer NOT NULL CHECK ("lineCount" BETWEEN "journalCount" AND 5000),
  "byteCount" integer NOT NULL CHECK ("byteCount" BETWEEN 1 AND 10000000),
  "contextHash" char(64) NOT NULL CHECK ("contextHash" ~ '^[0-9a-f]{64}$'),
  "reviewRevision" char(64) NOT NULL CHECK ("reviewRevision" ~ '^[0-9a-f]{64}$'),
  "chunkDigest" char(64) NOT NULL CHECK ("chunkDigest" ~ '^[0-9a-f]{64}$'),
  "fileSha256" char(64) NOT NULL CHECK ("fileSha256" = encode(sha256(content),'hex')),
  content bytea NOT NULL CHECK (octet_length(content) = "byteCount"),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("engagementId","actorId","streamId","partNumber"),
  FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("partNumber" >= 0 AND "partNumber" < "expectedParts")
);
REVOKE ALL ON "ClientLedgerPart" FROM PUBLIC;
COMMIT;
