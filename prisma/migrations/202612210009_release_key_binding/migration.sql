-- Historical checkpoint and issuance events are append-only. Never rewrite them.
ALTER TABLE "AuditReleaseCheckpoint" ADD COLUMN "authorizedKeyDigest" char(64)
  CHECK ("authorizedKeyDigest" ~ '^[0-9a-f]{64}$');
ALTER TABLE "AuditReleaseCandidate" ADD COLUMN "issuedKeyDigest" char(64)
  CHECK ("issuedKeyDigest" IS NULL OR (status = 'ISSUED' AND "releaseId" IS NOT NULL
    AND "issuedKeyDigest" ~ '^[0-9a-f]{64}$'));
CREATE UNIQUE INDEX "audit_rel_issued_key" ON "AuditReleaseCandidate" ("firmId", "issuedKeyDigest");
