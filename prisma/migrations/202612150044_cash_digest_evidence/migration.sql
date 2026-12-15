-- Earlier immutable drafts retain their original link digest and have no FX row identities.
ALTER TABLE "FinancialPackage" ADD COLUMN "cashEvidence" JSONB,
  ADD CONSTRAINT package_cash_evidence_shape CHECK ("cashEvidence" IS NULL OR (
    jsonb_typeof("cashEvidence") = 'object'
    AND jsonb_typeof("cashEvidence"->'effectIds') = 'array'
    AND jsonb_array_length("cashEvidence"->'effectIds') <= 2000
    AND (("cashEvidence"->'assessmentId' = 'null' AND "cashEvidence"->'effectDigest' = 'null')
      OR (jsonb_typeof("cashEvidence"->'assessmentId') = 'string'
        AND "cashEvidence"->>'effectDigest' ~ '^[a-f0-9]{64}$'))
  ) IS TRUE);
