-- Engagement budgets (source EngagementBudget, BudgetLine, BudgetPreparation and BudgetApproval, docs/parity D-P50).
-- A budget is a versioned set of forecast lines priced from approved rate cards. A newer draft supersedes the open draft;
-- a different authorized practitioner approves a draft, which supersedes the earlier approved version. Lines and the
-- reviewed preparation and approval receipts are never rewritten.
CREATE TABLE "EngagementBudget" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "version" BIGINT NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "status" VARCHAR(16) NOT NULL,
  "createdByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "approvedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "approvedAt" TIMESTAMPTZ(6),
  CONSTRAINT "EngagementBudget_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "EngagementBudget_version_key" UNIQUE ("firmId", "engagementId", "version"),
  CONSTRAINT "EngagementBudget_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "EngagementBudget_values_check" CHECK (
    "version" BETWEEN 1 AND 9007199254740991 AND "currency" ~ '^[A-Z]{3}$' AND
    "status" IN ('DRAFT', 'APPROVED', 'SUPERSEDED') AND
    (("approvedByUserId" IS NULL AND "approvedAt" IS NULL) OR
     ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "approvedByUserId" <> "createdByUserId")) AND
    ("status" <> 'APPROVED' OR "approvedByUserId" IS NOT NULL) AND ("status" <> 'DRAFT' OR "approvedByUserId" IS NULL))
);
-- At most one open draft and one approved version per engagement.
CREATE UNIQUE INDEX "EngagementBudget_one_draft_idx" ON "EngagementBudget"("firmId", "engagementId") WHERE "status" = 'DRAFT';
CREATE UNIQUE INDEX "EngagementBudget_one_approved_idx" ON "EngagementBudget"("firmId", "engagementId") WHERE "status" = 'APPROVED';

CREATE TABLE "BudgetLine" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "budgetId" UUID NOT NULL,
  "rateCardVersionId" UUID NOT NULL,
  "role" VARCHAR(50) NOT NULL,
  "activity" VARCHAR(50) NOT NULL,
  "phase" VARCHAR(16) NOT NULL,
  "riskArea" VARCHAR(120),
  "forecastMinutes" INTEGER NOT NULL,
  "ratePerHour" DECIMAL(19, 6) NOT NULL,
  "forecastCost" DECIMAL(28, 6) NOT NULL,
  CONSTRAINT "BudgetLine_budget_fkey" FOREIGN KEY ("firmId", "budgetId") REFERENCES "EngagementBudget"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "BudgetLine_rate_fkey" FOREIGN KEY ("firmId", "rateCardVersionId")
    REFERENCES "RateCardVersion"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "BudgetLine_values_check" CHECK (
    length(trim("role")) > 0 AND "role" = trim("role") AND length(trim("activity")) > 0 AND "activity" = trim("activity") AND
    "phase" IN ('PLANNING', 'FIELDWORK', 'COMPLETION', 'REPORTING', 'UNASSIGNED') AND
    ("riskArea" IS NULL OR (length(trim("riskArea")) > 0 AND "riskArea" = trim("riskArea"))) AND
    "forecastMinutes" BETWEEN 1 AND 10000000 AND "ratePerHour" >= 0 AND "forecastCost" >= 0)
);
CREATE UNIQUE INDEX "BudgetLine_slot_key" ON "BudgetLine"("firmId", "budgetId", upper("role"), upper("activity"), "phase", upper("riskArea"))
  NULLS NOT DISTINCT;

-- Source ApproveBudgetAsync and ReviseBudgetAsync state rules: only the version number's successor is inserted, always as a
-- draft; status moves only DRAFT -> APPROVED or SUPERSEDED, and APPROVED -> SUPERSEDED; nothing else is ever rewritten.
CREATE FUNCTION engagement_budget_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'engagement budgets are retained' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM 1 FROM "Engagement" WHERE "firmId" = NEW."firmId" AND "id" = NEW."engagementId" FOR UPDATE;
    SELECT max("version") INTO latest FROM "EngagementBudget" WHERE "firmId" = NEW."firmId" AND "engagementId" = NEW."engagementId";
    IF NEW."status" <> 'DRAFT' OR NEW."version" <> coalesce(latest, 0) + 1 THEN
      RAISE EXCEPTION 'a budget version must be the next draft' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" <> OLD."clientId" OR
     NEW."engagementId" <> OLD."engagementId" OR NEW."version" <> OLD."version" OR NEW."currency" <> OLD."currency" OR
     NEW."createdByUserId" <> OLD."createdByUserId" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'engagement budget identity is retained' USING ERRCODE = '55000';
  END IF;
  IF NOT ((OLD."status" = 'DRAFT' AND NEW."status" = 'APPROVED' AND OLD."approvedByUserId" IS NULL) OR
          (OLD."status" = 'DRAFT' AND NEW."status" = 'SUPERSEDED' AND NEW."approvedByUserId" IS NULL) OR
          (OLD."status" = 'APPROVED' AND NEW."status" = 'SUPERSEDED' AND
           NEW."approvedByUserId" = OLD."approvedByUserId" AND NEW."approvedAt" = OLD."approvedAt")) THEN
    RAISE EXCEPTION 'engagement budget status may only move forward' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EngagementBudget_guard" BEFORE INSERT OR UPDATE OR DELETE ON "EngagementBudget"
  FOR EACH ROW EXECUTE FUNCTION engagement_budget_guard();

-- A line belongs to an open draft, is priced from an approved card of the budget's currency at that card's rate, and its
-- cost is the half-even rounded forecast minutes times the hourly rate over sixty (source MoneyPolicy.Normalize).
CREATE FUNCTION budget_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  budget "EngagementBudget";
  card "RateCardVersion";
  scaled NUMERIC;
  quotient NUMERIC;
  remainder NUMERIC;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'budget lines are retained' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO budget FROM "EngagementBudget" WHERE "firmId" = NEW."firmId" AND "id" = NEW."budgetId" FOR SHARE;
  IF budget."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'budget lines are added only to an open draft' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO card FROM "RateCardVersion" WHERE "firmId" = NEW."firmId" AND "id" = NEW."rateCardVersionId";
  IF card."status" IS DISTINCT FROM 'APPROVED' OR card."currency" <> budget."currency" OR card."ratePerHour" <> NEW."ratePerHour" OR
     card."activity" <> NEW."activity" THEN
    RAISE EXCEPTION 'a budget line must snapshot an approved rate card' USING ERRCODE = '23514';
  END IF;
  -- Exact in millionths: the quotient of an integer by sixty, its tie rounded to even.
  scaled := NEW."forecastMinutes" * (NEW."ratePerHour" * 1000000);
  quotient := div(scaled, 60);
  remainder := scaled - quotient * 60;
  IF remainder * 2 > 60 OR (remainder * 2 = 60 AND mod(quotient, 2) = 1) THEN
    quotient := quotient + 1;
  END IF;
  IF NEW."forecastCost" * 1000000 <> quotient THEN
    RAISE EXCEPTION 'a budget line cost must follow its forecast and rate' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "BudgetLine_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BudgetLine"
  FOR EACH ROW EXECUTE FUNCTION budget_line_guard();

-- Reviewed preparation and approval receipts (source BudgetPreparationWorkspace and BudgetApprovalWorkspace): one per
-- actor request and one per budget, bound to the actor's session generation in place of the source epoch (D-P30).
CREATE TABLE "BudgetPreparation" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "budgetId" UUID NOT NULL,
  "actorId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "actorGeneration" VARCHAR(32) NOT NULL,
  "requestId" UUID NOT NULL,
  "requestHash" VARCHAR(64) NOT NULL,
  "reviewBasis" VARCHAR(64) NOT NULL,
  "previewJson" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "BudgetPreparation_request_key" UNIQUE ("firmId", "actorId", "requestId"),
  CONSTRAINT "BudgetPreparation_budget_key" UNIQUE ("firmId", "budgetId"),
  CONSTRAINT "BudgetPreparation_budget_fkey" FOREIGN KEY ("firmId", "budgetId") REFERENCES "EngagementBudget"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "BudgetPreparation_values_check" CHECK (
    length("actorGeneration") > 0 AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$' AND length("previewJson") BETWEEN 1 AND 200000)
);
CREATE TABLE "BudgetApproval" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "budgetId" UUID NOT NULL,
  "actorId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "actorGeneration" VARCHAR(32) NOT NULL,
  "requestId" UUID NOT NULL,
  "requestHash" VARCHAR(64) NOT NULL,
  "reviewBasis" VARCHAR(64) NOT NULL,
  "previewJson" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "BudgetApproval_request_key" UNIQUE ("firmId", "actorId", "requestId"),
  CONSTRAINT "BudgetApproval_budget_key" UNIQUE ("firmId", "budgetId"),
  CONSTRAINT "BudgetApproval_budget_fkey" FOREIGN KEY ("firmId", "budgetId") REFERENCES "EngagementBudget"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "BudgetApproval_values_check" CHECK (
    length("actorGeneration") > 0 AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$' AND length("previewJson") BETWEEN 1 AND 200000)
);

-- A receipt names the exact budget its actor prepared or approved, at the moment it happened.
CREATE FUNCTION budget_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE budget "EngagementBudget";
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'budget receipts are append-only' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO budget FROM "EngagementBudget" WHERE "firmId" = NEW."firmId" AND "id" = NEW."budgetId";
  IF budget."engagementId" IS DISTINCT FROM NEW."engagementId" OR
     (TG_TABLE_NAME = 'BudgetPreparation' AND (budget."createdByUserId" <> NEW."actorId" OR budget."createdAt" <> NEW."createdAt")) OR
     (TG_TABLE_NAME = 'BudgetApproval' AND (budget."status" <> 'APPROVED' OR budget."approvedByUserId" <> NEW."actorId" OR
                                             budget."approvedAt" <> NEW."createdAt")) THEN
    RAISE EXCEPTION 'a budget receipt must name the exact resulting budget' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "BudgetPreparation_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BudgetPreparation"
  FOR EACH ROW EXECUTE FUNCTION budget_receipt_guard();
CREATE TRIGGER "BudgetApproval_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BudgetApproval"
  FOR EACH ROW EXECUTE FUNCTION budget_receipt_guard();
