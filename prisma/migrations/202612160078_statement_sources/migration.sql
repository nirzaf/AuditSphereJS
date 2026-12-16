-- Existing packages have no independently retained row identities. Never backfill them.
-- The existing retain_package trigger protects the entire row against mutation.
ALTER TABLE "FinancialPackage" ADD COLUMN "statementSources" JSONB,
  ADD CONSTRAINT package_statement_sources_shape CHECK ("statementSources" IS NULL OR (
    jsonb_typeof("statementSources") = 'object'
    AND "statementSources" ?& ARRAY['notes','disclosures','equity','transfers','allocations','noteHash']
    AND jsonb_typeof("statementSources"->'notes') = 'array'
    AND jsonb_typeof("statementSources"->'disclosures') = 'array'
    AND jsonb_typeof("statementSources"->'equity') = 'array'
    AND jsonb_typeof("statementSources"->'transfers') = 'array'
    AND jsonb_typeof("statementSources"->'allocations') = 'array'
    AND jsonb_typeof("statementSources"->'noteHash') = 'string'
    AND "statementSources"->>'noteHash' ~ '^[a-f0-9]{64}$'
  ));
