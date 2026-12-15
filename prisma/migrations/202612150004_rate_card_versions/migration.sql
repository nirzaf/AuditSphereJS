-- Charge-out rate governance (source RateCardVersion, STE 4.5.1; docs/parity D-P11). One person records a
-- versioned rate for a role, activity and currency as a draft; a different firm-wide approver approves it,
-- which supersedes the earlier approved rate for that slot. Quotations price their lines from approved
-- versions only. Versions are never rewritten in substance and never deleted.
CREATE TABLE "RateCardVersion" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "role" TEXT NOT NULL,
    "activity" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "ratePerHour" NUMERIC(19, 6) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    CONSTRAINT "RateCardVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RateCardVersion_values_check" CHECK (
      "version" >= 1 AND length(btrim("role")) > 0 AND length(btrim("activity")) > 0
      AND "currency" ~ '^[A-Z]{3}$' AND "ratePerHour" >= 0
      AND "status" IN ('DRAFT', 'APPROVED', 'SUPERSEDED')
      AND (("status" = 'DRAFT') = ("approvedByUserId" IS NULL AND "approvedAt" IS NULL))
      AND ("approvedByUserId" IS NULL OR "approvedByUserId" <> "createdByUserId")
    )
);
CREATE UNIQUE INDEX "RateCardVersion_firmId_id_key" ON "RateCardVersion"("firmId", "id");
CREATE UNIQUE INDEX "RateCardVersion_slot_version_key" ON "RateCardVersion"("firmId", "role", "activity", "currency", "version");
ALTER TABLE "RateCardVersion" ADD CONSTRAINT "RateCardVersion_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "RateCardVersion" ADD CONSTRAINT "RateCardVersion_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "RateCardVersion" ADD CONSTRAINT "RateCardVersion_approvedBy_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A version's rate is fixed once written; the status only moves DRAFT -> APPROVED -> SUPERSEDED and the
-- approval is recorded once. Versions are retained.
CREATE FUNCTION guard_rate_card_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Rate card versions are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."version" <> OLD."version"
     OR NEW."role" <> OLD."role" OR NEW."activity" <> OLD."activity" OR NEW."currency" <> OLD."currency"
     OR NEW."ratePerHour" <> OLD."ratePerHour" OR NEW."createdByUserId" <> OLD."createdByUserId"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Rate card terms are immutable';
  END IF;
  IF OLD."status" <> 'DRAFT' AND (NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId"
     OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt") THEN
    RAISE EXCEPTION 'A rate card approval is recorded once';
  END IF;
  IF NOT ((OLD."status" = NEW."status") OR (OLD."status" = 'DRAFT' AND NEW."status" = 'APPROVED')
     OR (OLD."status" = 'APPROVED' AND NEW."status" = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'Rate card status moves only from draft to approved to superseded';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rate_card_version_guard BEFORE UPDATE OR DELETE ON "RateCardVersion" FOR EACH ROW EXECUTE FUNCTION guard_rate_card_version();
