BEGIN;

-- Retain earlier assessments unchanged. New observations have no reviewer or reliability decision.
ALTER TABLE "NativeConfirmationResponseReview"
  ADD COLUMN "responseEvidence" jsonb,
  DROP CONSTRAINT "NativeConfirmationResponseReview_outcome_check",
  ADD CONSTRAINT "NativeConfirmationResponseReview_outcome_check" CHECK (
    outcome IN ('NO_RESPONSE', 'RETURNED_RELIABLE', 'RETURNED_UNRELIABLE',
                'DIFFERENCE_REVIEWED', 'ALTERNATIVE_PROCEDURES_REVIEWED', 'PENDING_REVIEW')
  ),
  ADD CONSTRAINT native_confirmation_observation_check CHECK (
    (outcome <> 'PENDING_REVIEW' OR
      ("responseEvidence" IS NOT NULL AND NOT reliable AND "reviewerId" IS NULL))
    AND ("responseEvidence" IS NULL OR (
      jsonb_typeof("responseEvidence") = 'object'
      AND "responseEvidence" ?& ARRAY['origin','channel','reference','dispatchReference','assessment','caseRevision']
      AND (NOT reliable OR (
        ("responseEvidence"->>'origin') IS NOT DISTINCT FROM 'DIRECT'
        AND "reviewerId" IS NOT NULL AND "reviewerId" <> "preparerId"
      ))
    ))
  );

COMMIT;
