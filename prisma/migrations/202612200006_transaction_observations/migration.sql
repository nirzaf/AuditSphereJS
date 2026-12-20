-- Permit a distinct direct observation for a documented transaction date.
-- The scope's closing rate constraint and all approval guards remain unchanged.
ALTER TABLE "CurrencyObservation"
  DROP CONSTRAINT "CurrencyObservation_rateType_check",
  ADD CONSTRAINT "CurrencyObservation_rateType_check"
    CHECK ("rateType" IN ('CLOSING', 'AVERAGE', 'HISTORICAL', 'TRANSACTION'));
