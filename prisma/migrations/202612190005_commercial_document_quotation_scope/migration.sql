-- Follow-up to 202612190004: the old quotation uniqueness index covered only QUOTATION,
-- ENGAGEMENT_LETTER and COMPREHENSIVE_PROPOSAL. Recreating it with "kind <> ENGAGEMENT_LETTER"
-- made payment vouchers and settlement receipts unique per quotation version, so a second
-- payment for the same milestone failed with a unique violation (idempotency.conflict).
-- Restore the original scope for the two non-letter quotation kinds; the letter root is covered
-- by CommercialDocument_letter_quotation_root_key from 202612190004.
DROP INDEX "CommercialDocument_quotation_kind_key";
CREATE UNIQUE INDEX "CommercialDocument_quotation_kind_key" ON "CommercialDocument"("firmId", "quotationVersionId", "kind")
  WHERE "kind" IN ('QUOTATION', 'COMPREHENSIVE_PROPOSAL');
