BEGIN;

-- The existing scope trigger checks firm, kind and presentation currency.
-- CurrencyApproval foreign keys and the observation uniqueness constraint
-- make the selected direct rate immutable. Leave historical drafts untouched.
CREATE FUNCTION check_scope_translation_observation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "CurrencyConfiguration" policy
    JOIN "CurrencyObservation" rate ON rate."fromCurrency" = policy."functionalCurrency"
      AND rate."toCurrency" = policy."presentationCurrency"
    WHERE policy.id = NEW."translationPolicyVersionId"
      AND rate."configurationId" = NEW."exchangeRateSetVersionId"
      AND rate."rateDate" = NEW."translationRateDate"
      AND rate."rateType" = NEW."translationRateType"
  ) THEN
    RAISE EXCEPTION 'Missing direct consolidation rate for the selected policy, date and purpose';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER validate_scope_translation_observation BEFORE INSERT ON "ConsolidationScope"
  FOR EACH ROW WHEN (NEW."exchangeRateSetVersionId" IS NOT NULL)
  EXECUTE FUNCTION check_scope_translation_observation();

COMMIT;
