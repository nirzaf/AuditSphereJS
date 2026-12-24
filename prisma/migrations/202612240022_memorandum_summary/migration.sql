-- The review memorandum keeps what it summarises, and a digest of the sources that must not change behind it (docs/parity D-P106).
-- Memoranda from before have neither; nothing is filled in for them.
BEGIN;
ALTER TABLE "SummaryReviewMemorandum" ADD COLUMN summary jsonb, ADD COLUMN "sourceDigest" char(64);
ALTER TABLE "SummaryReviewMemorandum" ADD CONSTRAINT summary_review_memorandum_sources CHECK
 ((summary IS NULL)=("sourceDigest" IS NULL) AND (summary IS NULL OR (jsonb_typeof(summary)='object' AND "sourceDigest"~'^[a-f0-9]{64}$')));
COMMIT;
