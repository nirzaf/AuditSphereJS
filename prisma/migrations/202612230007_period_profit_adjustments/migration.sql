-- Period proposals acquire their approver through the immutable assessment approval.
ALTER TABLE "MaterialityAssessment" ADD COLUMN "periodAdjustments" JSONB,
  ADD CONSTRAINT "period_adjustments_profit_only" CHECK (
    "periodAdjustments" IS NULL OR (
      "periodMappingId" IS NOT NULL AND "benchmarkKind" = 'PROFIT_BEFORE_TAX'
      AND jsonb_typeof("periodAdjustments") = 'array'
      AND jsonb_array_length("periodAdjustments") BETWEEN 1 AND 20
    )
  );
