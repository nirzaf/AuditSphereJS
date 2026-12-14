-- F01 (parity audit 2026-12-14): an acceptance case's status must agree with its completion and
-- clearance evidence. A DRAFT case carries no completion or clearance; a REVIEW_COMPLETE case names
-- its completer; a CLEARED case names a completer and a different clearer.
--
-- The constraint is added NOT VALID so it binds every new write without rewriting history.
-- Existing rows written by the earlier defect are reported by:
--   SELECT id, "engagementId", status FROM "AcceptanceCase"
--   WHERE NOT (<the expression below>);
-- Validate with ALTER TABLE "AcceptanceCase" VALIDATE CONSTRAINT "AcceptanceCase_status_evidence_check"
-- once those rows have been reviewed and reopened through the application.
ALTER TABLE "AcceptanceCase"
  ADD CONSTRAINT "AcceptanceCase_status_evidence_check" CHECK (
    ("status" = 'DRAFT'
      AND "completedBy" IS NULL AND "completedAt" IS NULL
      AND "clearedBy" IS NULL AND "clearedAt" IS NULL)
    OR ("status" = 'REVIEW_COMPLETE'
      AND "completedBy" IS NOT NULL AND "completedAt" IS NOT NULL
      AND "clearedBy" IS NULL AND "clearedAt" IS NULL)
    OR ("status" = 'CLEARED'
      AND "completedBy" IS NOT NULL AND "completedAt" IS NOT NULL
      AND "clearedBy" IS NOT NULL AND "clearedAt" IS NOT NULL
      AND "clearedBy" <> "completedBy")
  ) NOT VALID;
