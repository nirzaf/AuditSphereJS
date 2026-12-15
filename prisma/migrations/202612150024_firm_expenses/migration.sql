-- Firm expenses (source FirmOperations.cs FirmExpense, FirmExpenseService and migrations TechnicalLibraryAnalyticsAndFirmExpenses,
-- FirmExpenseCreationIdempotency and the firm-scope migrations): the firm's own operating expenses with their source
-- document, prepared by a finance manager, reviewed by a different finance reviewer and posted through the firm ledger as
-- a balanced EXPENSE journal (Dr expense account, Cr payment account). A creation reference (request id and exact field
-- hash) makes the multipart create replayable per preparer.

CREATE TABLE "FirmExpense" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "expenseDate" DATE NOT NULL,
    "category" TEXT NOT NULL,
    "payee" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "expenseAccountId" UUID NOT NULL,
    "paymentAccountId" UUID NOT NULL,
    "evidenceFileName" TEXT NOT NULL,
    "evidenceContentType" TEXT NOT NULL,
    "evidenceContent" BYTEA NOT NULL,
    "evidenceSha256" TEXT NOT NULL,
    "createRequestId" UUID,
    "createRequestHash" VARCHAR(64),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "preparedByUserId" UUID NOT NULL,
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(6),
    "reviewComment" TEXT,
    "journalId" UUID,
    "postingId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "FirmExpense_pkey" PRIMARY KEY ("id"),
    -- Source ck_firm_expense_values, plus a bounded review comment (MaxReviewCommentLength).
    CONSTRAINT "FirmExpense_values_check" CHECK (
      "category" IN ('RENT','SALARIES','PETTY_CASH','UTILITIES','OTHER')
      AND "status" IN ('DRAFT','SUBMITTED','APPROVED','POSTED','REJECTED')
      AND "amount" > 0 AND "currency" ~ '^[A-Z]{3}$'
      AND length("evidenceSha256") = 64 AND octet_length("evidenceContent") BETWEEN 1 AND 5242880
      AND ("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "preparedByUserId")
      AND (("status" = 'POSTED') = ("postingId" IS NOT NULL))
      AND (("createRequestId" IS NULL AND "createRequestHash" IS NULL)
        OR ("createRequestId" IS NOT NULL AND "createRequestHash" ~ '^[0-9a-f]{64}$'))
      AND ("reviewComment" IS NULL OR length("reviewComment") <= 1000))
);
CREATE UNIQUE INDEX "FirmExpense_firmId_id_key" ON "FirmExpense"("firmId", "id");
CREATE INDEX "FirmExpense_firmId_expenseDate_idx" ON "FirmExpense"("firmId", "expenseDate");
CREATE INDEX "FirmExpense_journal_idx" ON "FirmExpense"("firmId", "journalId");
CREATE UNIQUE INDEX "FirmExpense_create_request_key" ON "FirmExpense"("firmId", "preparedByUserId", "createRequestId")
  WHERE "createRequestId" IS NOT NULL;
ALTER TABLE "FirmExpense" ADD CONSTRAINT "FirmExpense_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmExpense" ADD CONSTRAINT "FirmExpense_expense_account_fkey" FOREIGN KEY ("firmId", "expenseAccountId") REFERENCES "FirmAccount"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmExpense" ADD CONSTRAINT "FirmExpense_payment_account_fkey" FOREIGN KEY ("firmId", "paymentAccountId") REFERENCES "FirmAccount"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmExpense" ADD CONSTRAINT "FirmExpense_journal_fkey" FOREIGN KEY ("firmId", "journalId") REFERENCES "FirmJournal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmExpense" ADD CONSTRAINT "FirmExpense_posting_fkey" FOREIGN KEY ("firmId", "postingId") REFERENCES "FirmPosting"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmExpense" ADD CONSTRAINT "FirmExpense_preparer_fkey" FOREIGN KEY ("preparedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmExpense" ADD CONSTRAINT "FirmExpense_reviewer_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- The source keeps these rows by its own workflow only; here the database also refuses to change what was recorded
-- (the source document, amount, accounts, preparer and creation reference), to delete an expense, or to change a posted
-- one (docs/parity D-P25). The workflow still moves status, review, journal and posting.
CREATE FUNCTION prevent_firm_expense_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Firm expenses are retained.' USING ERRCODE = '55000';
  END IF;
  IF OLD."status" = 'POSTED' THEN
    RAISE EXCEPTION 'Posted firm expenses are immutable.' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."expenseDate" <> OLD."expenseDate"
     OR NEW."category" <> OLD."category" OR NEW."payee" <> OLD."payee" OR NEW."description" <> OLD."description"
     OR NEW."amount" <> OLD."amount" OR NEW."currency" <> OLD."currency"
     OR NEW."expenseAccountId" <> OLD."expenseAccountId" OR NEW."paymentAccountId" <> OLD."paymentAccountId"
     OR NEW."evidenceFileName" <> OLD."evidenceFileName" OR NEW."evidenceContentType" <> OLD."evidenceContentType"
     OR NEW."evidenceContent" <> OLD."evidenceContent" OR NEW."evidenceSha256" <> OLD."evidenceSha256"
     OR NEW."createRequestId" IS DISTINCT FROM OLD."createRequestId" OR NEW."createRequestHash" IS DISTINCT FROM OLD."createRequestHash"
     OR NEW."preparedByUserId" <> OLD."preparedByUserId" OR NEW."createdAt" <> OLD."createdAt"
     OR (OLD."journalId" IS NOT NULL AND NEW."journalId" IS DISTINCT FROM OLD."journalId") THEN
    RAISE EXCEPTION 'A firm expense keeps its recorded source, amount, accounts and journal.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER firm_expense_retained BEFORE UPDATE OR DELETE ON "FirmExpense"
  FOR EACH ROW EXECUTE FUNCTION prevent_firm_expense_mutation();
