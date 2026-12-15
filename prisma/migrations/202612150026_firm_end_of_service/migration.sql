-- End-of-service provision (source LedgerService.EndOfService, EndOfServiceWorkspaceQuery and migration
-- FirmEndOfServiceAccruals): the accounting treatment a qualified accountant named, recorded by a finance manager and
-- confirmed by a different firm Partner, and the entered basis of each accrual journal prepared under it. The platform
-- computes nothing; it stores and posts what a person entered.

CREATE TABLE "FirmEndOfServiceTreatment" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "measurementTreatment" VARCHAR(4000) NOT NULL,
    "accountantName" VARCHAR(200) NOT NULL,
    "accountantCredential" VARCHAR(300) NOT NULL,
    "provisionAccountId" UUID NOT NULL,
    "expenseAccountId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "recordedByUserId" UUID NOT NULL,
    "recordedAt" TIMESTAMPTZ(6) NOT NULL,
    "confirmedByUserId" UUID,
    "confirmedAt" TIMESTAMPTZ(6),
    "confirmationNote" VARCHAR(1000),
    CONSTRAINT "FirmEndOfServiceTreatment_pkey" PRIMARY KEY ("id"),
    -- Source ck_firm_end_of_service_treatment_values.
    CONSTRAINT "FirmEndOfServiceTreatment_values_check" CHECK (
      "version" >= 1 AND length("measurementTreatment") >= 20 AND length("accountantName") > 0
      AND length("accountantCredential") > 0 AND "provisionAccountId" <> "expenseAccountId"
      AND "status" IN ('RECORDED','CONFIRMED')
      AND (("status" = 'CONFIRMED') = ("confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL
        AND coalesce(length("confirmationNote"), 0) >= 5))
      AND ("confirmedByUserId" IS NULL OR "confirmedByUserId" <> "recordedByUserId"))
);
CREATE UNIQUE INDEX "FirmEndOfServiceTreatment_firmId_id_key" ON "FirmEndOfServiceTreatment"("firmId", "id");
CREATE UNIQUE INDEX "FirmEndOfServiceTreatment_firmId_version_key" ON "FirmEndOfServiceTreatment"("firmId", "version");
ALTER TABLE "FirmEndOfServiceTreatment" ADD CONSTRAINT "FirmEndOfServiceTreatment_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceTreatment" ADD CONSTRAINT "FirmEndOfServiceTreatment_provision_account_fkey" FOREIGN KEY ("firmId", "provisionAccountId") REFERENCES "FirmAccount"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceTreatment" ADD CONSTRAINT "FirmEndOfServiceTreatment_expense_account_fkey" FOREIGN KEY ("firmId", "expenseAccountId") REFERENCES "FirmAccount"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceTreatment" ADD CONSTRAINT "FirmEndOfServiceTreatment_recorder_fkey" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceTreatment" ADD CONSTRAINT "FirmEndOfServiceTreatment_confirmer_fkey" FOREIGN KEY ("confirmedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "FirmEndOfServiceAccrual" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "treatmentId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "amount" DECIMAL(19,6) NOT NULL,
    "method" VARCHAR(2000) NOT NULL,
    "inputs" VARCHAR(4000) NOT NULL,
    "calculationDate" DATE NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "FirmEndOfServiceAccrual_pkey" PRIMARY KEY ("id"),
    -- Source ck_firm_end_of_service_accrual_values.
    CONSTRAINT "FirmEndOfServiceAccrual_values_check" CHECK (
      "amount" > 0 AND length("method") >= 5 AND length("inputs") >= 5 AND length("reason") >= 5)
);
CREATE UNIQUE INDEX "FirmEndOfServiceAccrual_journal_key" ON "FirmEndOfServiceAccrual"("firmId", "journalId");
CREATE INDEX "FirmEndOfServiceAccrual_firmId_createdAt_idx" ON "FirmEndOfServiceAccrual"("firmId", "createdAt");
CREATE INDEX "FirmEndOfServiceAccrual_treatment_idx" ON "FirmEndOfServiceAccrual"("firmId", "treatmentId");
CREATE INDEX "FirmEndOfServiceAccrual_period_idx" ON "FirmEndOfServiceAccrual"("firmId", "periodId");
ALTER TABLE "FirmEndOfServiceAccrual" ADD CONSTRAINT "FirmEndOfServiceAccrual_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceAccrual" ADD CONSTRAINT "FirmEndOfServiceAccrual_journal_fkey" FOREIGN KEY ("firmId", "journalId") REFERENCES "FirmJournal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceAccrual" ADD CONSTRAINT "FirmEndOfServiceAccrual_treatment_fkey" FOREIGN KEY ("firmId", "treatmentId") REFERENCES "FirmEndOfServiceTreatment"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceAccrual" ADD CONSTRAINT "FirmEndOfServiceAccrual_period_fkey" FOREIGN KEY ("firmId", "periodId") REFERENCES "FirmPeriod"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmEndOfServiceAccrual" ADD CONSTRAINT "FirmEndOfServiceAccrual_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Source guard_firm_end_of_service_treatment: the treatment is evidence of a human decision. Its content never changes,
-- and the only transition is RECORDED -> CONFIRMED; a confirmed version is final and a change is a new version.
CREATE FUNCTION guard_firm_end_of_service_treatment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'End-of-service treatment history is append-only.' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."version" <> OLD."version"
     OR NEW."measurementTreatment" <> OLD."measurementTreatment" OR NEW."accountantName" <> OLD."accountantName"
     OR NEW."accountantCredential" <> OLD."accountantCredential" OR NEW."provisionAccountId" <> OLD."provisionAccountId"
     OR NEW."expenseAccountId" <> OLD."expenseAccountId" OR NEW."recordedByUserId" <> OLD."recordedByUserId"
     OR NEW."recordedAt" <> OLD."recordedAt" THEN
    RAISE EXCEPTION 'A recorded end-of-service treatment is immutable; record a new version.' USING ERRCODE = '55000';
  END IF;
  IF OLD."status" = 'CONFIRMED' THEN
    RAISE EXCEPTION 'A confirmed end-of-service treatment is final.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FirmEndOfServiceTreatment_guard"
  BEFORE UPDATE OR DELETE ON "FirmEndOfServiceTreatment"
  FOR EACH ROW EXECUTE FUNCTION guard_firm_end_of_service_treatment();

-- Source guard_firm_end_of_service_accrual: the entered basis is recorded once, against a draft accrual journal in the
-- same period prepared under a confirmed treatment.
CREATE FUNCTION guard_firm_end_of_service_accrual() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'End-of-service accrual basis is append-only.' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "FirmJournal" j WHERE j."id" = NEW."journalId" AND j."firmId" = NEW."firmId"
       AND j."postingPurpose" = 'END_OF_SERVICE_ACCRUAL' AND j."status" = 'DRAFT' AND j."periodId" = NEW."periodId") THEN
    RAISE EXCEPTION 'An accrual basis belongs to a draft end-of-service journal in the same period.' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "FirmEndOfServiceTreatment" t WHERE t."id" = NEW."treatmentId" AND t."firmId" = NEW."firmId"
       AND t."status" = 'CONFIRMED') THEN
    RAISE EXCEPTION 'An accrual requires a confirmed end-of-service treatment.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FirmEndOfServiceAccrual_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "FirmEndOfServiceAccrual"
  FOR EACH ROW EXECUTE FUNCTION guard_firm_end_of_service_accrual();

-- Source guard_firm_end_of_service_posting: the second lock behind the application gate. No end-of-service journal
-- reaches the posted ledger unless its basis exists under the firm's latest treatment version and that version is
-- confirmed.
CREATE FUNCTION guard_firm_end_of_service_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "FirmJournal" j WHERE j."id" = NEW."journalId" AND j."firmId" = NEW."firmId"
       AND j."postingPurpose" = 'END_OF_SERVICE_ACCRUAL')
     AND NOT EXISTS (
       SELECT 1 FROM "FirmEndOfServiceAccrual" a
       JOIN "FirmEndOfServiceTreatment" t ON t."id" = a."treatmentId" AND t."firmId" = a."firmId"
       WHERE a."journalId" = NEW."journalId" AND a."firmId" = NEW."firmId" AND t."status" = 'CONFIRMED'
         AND t."version" = (SELECT max(v."version") FROM "FirmEndOfServiceTreatment" v WHERE v."firmId" = NEW."firmId")) THEN
    RAISE EXCEPTION 'End-of-service accruals cannot be posted without a confirmed accounting treatment and a recorded basis.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FirmPosting_end_of_service_guard"
  BEFORE INSERT ON "FirmPosting"
  FOR EACH ROW EXECUTE FUNCTION guard_firm_end_of_service_posting();
