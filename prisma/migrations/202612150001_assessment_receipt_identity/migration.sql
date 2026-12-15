-- Source parity (AssessmentReceipts configuration): a reviewed assessment request identity belongs to
-- one actor in the firm, so a reused request id on another client is an idempotency conflict and not a
-- second receipt. The source's receipt checks are added alongside; the actor epoch is the staff
-- session revocation instant (0 before any revocation), so it is bounded at zero, not one.
DROP INDEX "AssessmentCommandReceipt_request_key";
CREATE UNIQUE INDEX "AssessmentCommandReceipt_request_key" ON "AssessmentCommandReceipt"("firmId", "actorId", "requestId");
ALTER TABLE "AssessmentCommandReceipt" ADD CONSTRAINT "AssessmentCommandReceipt_shape_check" CHECK (
  "actorEpoch" >= 0 AND "generation" >= 1 AND "resultGeneration" >= "generation"
  AND "kind" IN ('ANSWER', 'REQUEST_REVIEW', 'RECORD_REVIEW', 'DECISION', 'CONTINUANCE')
  AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid
  AND "resourceId" <> '00000000-0000-0000-0000-000000000000'::uuid
  AND "reviewBasis" ~ '^[0-9a-f]{64}$'
  AND length("previewJson") BETWEEN 1 AND 100000
);
