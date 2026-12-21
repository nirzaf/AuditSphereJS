-- Existing versions and callers without a key retain their original semantics.
ALTER TABLE "ConsolidationScope" ADD COLUMN "requestKey" UUID;
CREATE UNIQUE INDEX "consolidation_scope_creation_key"
  ON "ConsolidationScope" ("firmId", "groupId", "createdByUserId", "requestKey");
