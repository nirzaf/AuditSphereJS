-- Firm pricing basis and limits (source FirmPricingPolicy, STE 4.1.2 / AS-PAR-009). A rule administrator
-- authors a versioned policy per currency and a distinct one approves it; the latest approved version
-- bounds new quotations. Versions are never rewritten in substance and never deleted. The source asks
-- for an approval reason and discards it; it is kept here as the approval's evidence.
CREATE TABLE "FirmPricingPolicy" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "minimumFee" NUMERIC(18, 2),
    "maximumFee" NUMERIC(18, 2),
    "maxDiscountPercent" NUMERIC(9, 4),
    "validityDays" INTEGER NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    "approvalReason" VARCHAR(1000),
    CONSTRAINT "FirmPricingPolicy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmPricingPolicy_values_check" CHECK (
      "version" >= 1 AND "currency" ~ '^[A-Z]{3}$' AND "validityDays" BETWEEN 1 AND 365
      AND ("minimumFee" IS NULL OR "minimumFee" >= 0) AND ("maximumFee" IS NULL OR "maximumFee" >= 0)
      AND ("minimumFee" IS NULL OR "maximumFee" IS NULL OR "minimumFee" <= "maximumFee")
      AND ("maxDiscountPercent" IS NULL OR ("maxDiscountPercent" >= 0 AND "maxDiscountPercent" < 100))
      AND "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED')
      AND (("status" = 'APPROVED') = ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "approvalReason" IS NOT NULL))
      AND ("approvalReason" IS NULL OR length(btrim("approvalReason")) BETWEEN 5 AND 1000)
      AND ("approvedByUserId" IS NULL OR "approvedByUserId" <> "createdByUserId")
    )
);
CREATE UNIQUE INDEX "FirmPricingPolicy_firmId_id_key" ON "FirmPricingPolicy"("firmId", "id");
CREATE UNIQUE INDEX "FirmPricingPolicy_version_key" ON "FirmPricingPolicy"("firmId", "currency", "version");
ALTER TABLE "FirmPricingPolicy" ADD CONSTRAINT "FirmPricingPolicy_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmPricingPolicy" ADD CONSTRAINT "FirmPricingPolicy_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmPricingPolicy" ADD CONSTRAINT "FirmPricingPolicy_approvedBy_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A version's terms are fixed once written: only the status moves forward (DRAFT, PENDING_APPROVAL,
-- APPROVED) and the approval is recorded once. Versions are retained.
CREATE FUNCTION guard_firm_pricing_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Pricing policy versions are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."version" <> OLD."version"
     OR NEW."currency" <> OLD."currency" OR NEW."minimumFee" IS DISTINCT FROM OLD."minimumFee"
     OR NEW."maximumFee" IS DISTINCT FROM OLD."maximumFee"
     OR NEW."maxDiscountPercent" IS DISTINCT FROM OLD."maxDiscountPercent"
     OR NEW."validityDays" <> OLD."validityDays" OR NEW."createdByUserId" <> OLD."createdByUserId"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Pricing policy terms are immutable';
  END IF;
  IF OLD."status" = 'APPROVED' AND (NEW."status" <> 'APPROVED'
     OR NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt"
     OR NEW."approvalReason" IS DISTINCT FROM OLD."approvalReason") THEN
    RAISE EXCEPTION 'An approved pricing policy is final';
  END IF;
  IF OLD."status" = 'PENDING_APPROVAL' AND NEW."status" = 'DRAFT' THEN
    RAISE EXCEPTION 'A submitted pricing policy cannot return to draft';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER firm_pricing_policy_guard BEFORE UPDATE OR DELETE ON "FirmPricingPolicy" FOR EACH ROW EXECUTE FUNCTION guard_firm_pricing_policy();
