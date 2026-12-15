-- Firm ledger (source FirmLedger.cs, LedgerService and migrations FirmLedgerWorkflow and FirmJournalSupportingEvidence):
-- the firm's own chart of accounts, monthly fiscal periods, manual journals that move DRAFT -> REVIEW_REQUIRED ->
-- APPROVED -> POSTED under maker and checker, immutable postings copied from posted journals, source links that keep a
-- source identity to one posting, posting receipts and the close and reopen decisions of each period. This ledger is
-- the one the AuditSphere UI's firm finance pages read and write; the older engagement-route practice ledger
-- (PracticeAccount, PracticePeriod, PracticeJournal) is untouched (docs/parity D-P24).

CREATE TABLE "FirmAccount" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "normalSide" TEXT NOT NULL,
    "postingAllowed" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "FirmAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmAccount_values_check" CHECK (
      length("code") BETWEEN 1 AND 32 AND length("name") BETWEEN 1 AND 200
      AND "accountType" IN ('ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE') AND "normalSide" IN ('DEBIT','CREDIT'))
);
CREATE UNIQUE INDEX "FirmAccount_firmId_id_key" ON "FirmAccount"("firmId", "id");
CREATE UNIQUE INDEX "FirmAccount_firmId_code_key" ON "FirmAccount"("firmId", "code");
ALTER TABLE "FirmAccount" ADD CONSTRAINT "FirmAccount_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;

CREATE TABLE "FirmPeriod" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "periodCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "revision" BIGINT NOT NULL DEFAULT 1,
    "closedAt" TIMESTAMPTZ(6),
    CONSTRAINT "FirmPeriod_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmPeriod_values_check" CHECK (
      "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "status" IN ('OPEN','CLOSED','REOPEN_REQUESTED') AND "revision" >= 1
      AND (("status" = 'OPEN' AND "closedAt" IS NULL) OR ("status" IN ('CLOSED','REOPEN_REQUESTED') AND "closedAt" IS NOT NULL)))
);
CREATE UNIQUE INDEX "FirmPeriod_firmId_id_key" ON "FirmPeriod"("firmId", "id");
CREATE UNIQUE INDEX "FirmPeriod_firmId_periodCode_key" ON "FirmPeriod"("firmId", "periodCode");
ALTER TABLE "FirmPeriod" ADD CONSTRAINT "FirmPeriod_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;

CREATE TABLE "FirmJournal" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "journalNumber" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceRevision" BIGINT NOT NULL DEFAULT 1,
    "postingPurpose" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" UUID NOT NULL,
    "supportingEvidenceFileName" VARCHAR(255),
    "supportingEvidenceContentType" VARCHAR(255),
    "supportingEvidenceContent" BYTEA,
    "supportingEvidenceSha256" VARCHAR(64),
    "supportingEvidenceUploadedByUserId" UUID,
    "supportingEvidenceUploadedAt" TIMESTAMPTZ(6),
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    "postedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "FirmJournal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmJournal_values_check" CHECK (
      length("journalNumber") BETWEEN 1 AND 64 AND length("sourceKind") BETWEEN 1 AND 64 AND length("sourceKey") BETWEEN 1 AND 200
      AND "sourceRevision" >= 1 AND length("postingPurpose") BETWEEN 1 AND 64 AND "currency" ~ '^[A-Z]{3}$'
      AND "status" IN ('DRAFT','REVIEW_REQUIRED','APPROVED','POSTED','CANCELLED')),
    CONSTRAINT "FirmJournal_supporting_evidence_check" CHECK (
      ("supportingEvidenceContent" IS NULL AND "supportingEvidenceFileName" IS NULL AND "supportingEvidenceContentType" IS NULL
        AND "supportingEvidenceSha256" IS NULL AND "supportingEvidenceUploadedByUserId" IS NULL AND "supportingEvidenceUploadedAt" IS NULL)
      OR ("supportingEvidenceContent" IS NOT NULL AND octet_length("supportingEvidenceContent") BETWEEN 1 AND 5242880
        AND length("supportingEvidenceFileName") BETWEEN 1 AND 255 AND length("supportingEvidenceContentType") BETWEEN 1 AND 255
        AND "supportingEvidenceSha256" ~ '^[0-9a-f]{64}$' AND "supportingEvidenceUploadedByUserId" IS NOT NULL
        AND "supportingEvidenceUploadedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "FirmJournal_firmId_id_key" ON "FirmJournal"("firmId", "id");
CREATE UNIQUE INDEX "FirmJournal_firmId_journalNumber_key" ON "FirmJournal"("firmId", "journalNumber");
CREATE UNIQUE INDEX "FirmJournal_source_key" ON "FirmJournal"("firmId", "sourceKind", "sourceKey", "sourceRevision", "postingPurpose");
CREATE INDEX "FirmJournal_recent_idx" ON "FirmJournal"("firmId", "createdAt" DESC, "id" DESC);
CREATE INDEX "FirmJournal_period_idx" ON "FirmJournal"("firmId", "periodId", "status");
ALTER TABLE "FirmJournal" ADD CONSTRAINT "FirmJournal_period_fkey" FOREIGN KEY ("firmId", "periodId") REFERENCES "FirmPeriod"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmJournal" ADD CONSTRAINT "FirmJournal_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmJournal" ADD CONSTRAINT "FirmJournal_approver_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmJournal" ADD CONSTRAINT "FirmJournal_evidence_uploader_fkey" FOREIGN KEY ("supportingEvidenceUploadedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "FirmJournalLine" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "firmAccountId" UUID NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "debit" DECIMAL(19,6) NOT NULL,
    "credit" DECIMAL(19,6) NOT NULL,
    CONSTRAINT "FirmJournalLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmJournalLine_values_check" CHECK (
      length("description") > 0 AND "lineNumber" >= 1 AND "debit" >= 0 AND "credit" >= 0
      AND (("debit" > 0 AND "credit" = 0) OR ("credit" > 0 AND "debit" = 0)))
);
CREATE UNIQUE INDEX "FirmJournalLine_firmId_id_key" ON "FirmJournalLine"("firmId", "id");
CREATE UNIQUE INDEX "FirmJournalLine_journal_line_key" ON "FirmJournalLine"("firmId", "journalId", "lineNumber");
ALTER TABLE "FirmJournalLine" ADD CONSTRAINT "FirmJournalLine_journal_fkey" FOREIGN KEY ("firmId", "journalId") REFERENCES "FirmJournal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmJournalLine" ADD CONSTRAINT "FirmJournalLine_account_fkey" FOREIGN KEY ("firmId", "firmAccountId") REFERENCES "FirmAccount"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "FirmPosting" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "currency" TEXT NOT NULL,
    "postedByUserId" UUID NOT NULL,
    "reversalOfPostingId" UUID,
    "postedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "FirmPosting_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmPosting_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$')
);
CREATE UNIQUE INDEX "FirmPosting_firmId_id_key" ON "FirmPosting"("firmId", "id");
CREATE UNIQUE INDEX "FirmPosting_journal_key" ON "FirmPosting"("firmId", "journalId");
CREATE INDEX "FirmPosting_recent_idx" ON "FirmPosting"("firmId", "postedAt" DESC);
ALTER TABLE "FirmPosting" ADD CONSTRAINT "FirmPosting_period_fkey" FOREIGN KEY ("firmId", "periodId") REFERENCES "FirmPeriod"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmPosting" ADD CONSTRAINT "FirmPosting_journal_fkey" FOREIGN KEY ("firmId", "journalId") REFERENCES "FirmJournal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmPosting" ADD CONSTRAINT "FirmPosting_poster_fkey" FOREIGN KEY ("postedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmPosting" ADD CONSTRAINT "FirmPosting_reversal_fkey" FOREIGN KEY ("firmId", "reversalOfPostingId") REFERENCES "FirmPosting"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "FirmPostingLine" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "postingId" UUID NOT NULL,
    "firmAccountId" UUID NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "debit" DECIMAL(19,6) NOT NULL,
    "credit" DECIMAL(19,6) NOT NULL,
    CONSTRAINT "FirmPostingLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmPostingLine_values_check" CHECK (
      "lineNumber" >= 1 AND "debit" >= 0 AND "credit" >= 0 AND (("debit" > 0 AND "credit" = 0) OR ("credit" > 0 AND "debit" = 0)))
);
CREATE UNIQUE INDEX "FirmPostingLine_firmId_id_key" ON "FirmPostingLine"("firmId", "id");
CREATE UNIQUE INDEX "FirmPostingLine_posting_line_key" ON "FirmPostingLine"("firmId", "postingId", "lineNumber");
CREATE INDEX "FirmPostingLine_account_idx" ON "FirmPostingLine"("firmId", "firmAccountId");
ALTER TABLE "FirmPostingLine" ADD CONSTRAINT "FirmPostingLine_posting_fkey" FOREIGN KEY ("firmId", "postingId") REFERENCES "FirmPosting"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FirmPostingLine" ADD CONSTRAINT "FirmPostingLine_account_fkey" FOREIGN KEY ("firmId", "firmAccountId") REFERENCES "FirmAccount"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "LedgerSourceLink" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "postingId" UUID NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceRevision" BIGINT NOT NULL,
    "postingPurpose" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "LedgerSourceLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LedgerSourceLink_values_check" CHECK (
      length("sourceKind") > 0 AND length("sourceKey") > 0 AND "sourceRevision" >= 1 AND length("postingPurpose") > 0)
);
CREATE UNIQUE INDEX "LedgerSourceLink_firmId_id_key" ON "LedgerSourceLink"("firmId", "id");
CREATE UNIQUE INDEX "LedgerSourceLink_source_key" ON "LedgerSourceLink"("firmId", "sourceKind", "sourceKey", "sourceRevision", "postingPurpose");
ALTER TABLE "LedgerSourceLink" ADD CONSTRAINT "LedgerSourceLink_posting_fkey" FOREIGN KEY ("firmId", "postingId") REFERENCES "FirmPosting"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "LedgerPostingReceipt" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "postingId" UUID NOT NULL,
    "requestKey" TEXT NOT NULL,
    "requestDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "LedgerPostingReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LedgerPostingReceipt_values_check" CHECK (length("requestKey") > 0 AND "requestDigest" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "LedgerPostingReceipt_firmId_id_key" ON "LedgerPostingReceipt"("firmId", "id");
CREATE UNIQUE INDEX "LedgerPostingReceipt_request_key" ON "LedgerPostingReceipt"("firmId", "requestKey");
ALTER TABLE "LedgerPostingReceipt" ADD CONSTRAINT "LedgerPostingReceipt_posting_fkey" FOREIGN KEY ("firmId", "postingId") REFERENCES "FirmPosting"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "PeriodCloseDecision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "decisionKind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "decidedByUserId" UUID NOT NULL,
    "decidedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "PeriodCloseDecision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PeriodCloseDecision_values_check" CHECK ("decisionKind" IN ('CLOSE','REOPEN') AND length("reason") > 0)
);
CREATE UNIQUE INDEX "PeriodCloseDecision_firmId_id_key" ON "PeriodCloseDecision"("firmId", "id");
CREATE INDEX "PeriodCloseDecision_period_idx" ON "PeriodCloseDecision"("firmId", "periodId", "decisionKind", "decidedAt");
ALTER TABLE "PeriodCloseDecision" ADD CONSTRAINT "PeriodCloseDecision_period_fkey" FOREIGN KEY ("firmId", "periodId") REFERENCES "FirmPeriod"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "PeriodCloseDecision" ADD CONSTRAINT "PeriodCloseDecision_decider_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Source prevent_posted_ledger_mutation: a posted journal and its lines never change, and postings, posting lines,
-- source links, posting receipts and period decisions are append-only.
CREATE FUNCTION prevent_posted_firm_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'FirmJournal' THEN
    IF OLD."status" = 'POSTED' THEN
      RAISE EXCEPTION 'Posted firm journals are immutable.' USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."periodId" <> OLD."periodId"
       OR NEW."journalNumber" <> OLD."journalNumber" OR NEW."sourceKind" <> OLD."sourceKind" OR NEW."sourceKey" <> OLD."sourceKey"
       OR NEW."sourceRevision" <> OLD."sourceRevision" OR NEW."postingPurpose" <> OLD."postingPurpose"
       OR NEW."currency" <> OLD."currency" OR NEW."createdByUserId" <> OLD."createdByUserId" OR NEW."createdAt" <> OLD."createdAt"
       OR NEW."supportingEvidenceSha256" IS DISTINCT FROM OLD."supportingEvidenceSha256") THEN
      RAISE EXCEPTION 'A firm journal keeps its identity, source and evidence.' USING ERRCODE = '55000';
    END IF;
  ELSIF TG_TABLE_NAME = 'FirmJournalLine' THEN
    IF EXISTS (SELECT 1 FROM "FirmJournal" WHERE "id" = OLD."journalId" AND "firmId" = OLD."firmId" AND "status" = 'POSTED') THEN
      RAISE EXCEPTION 'Lines of posted firm journals are immutable.' USING ERRCODE = '55000';
    END IF;
  ELSE
    RAISE EXCEPTION 'Ledger history is immutable.' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER firm_journal_posted_immutable BEFORE UPDATE OR DELETE ON "FirmJournal"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_firm_ledger_mutation();
CREATE TRIGGER firm_journal_line_posted_immutable BEFORE UPDATE OR DELETE ON "FirmJournalLine"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_firm_ledger_mutation();
CREATE TRIGGER firm_posting_append_only BEFORE UPDATE OR DELETE ON "FirmPosting"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_firm_ledger_mutation();
CREATE TRIGGER firm_posting_line_append_only BEFORE UPDATE OR DELETE ON "FirmPostingLine"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_firm_ledger_mutation();
CREATE TRIGGER ledger_source_link_append_only BEFORE UPDATE OR DELETE ON "LedgerSourceLink"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_firm_ledger_mutation();
CREATE TRIGGER ledger_posting_receipt_append_only BEFORE UPDATE OR DELETE ON "LedgerPostingReceipt"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_firm_ledger_mutation();
CREATE TRIGGER period_close_decision_append_only BEFORE UPDATE OR DELETE ON "PeriodCloseDecision"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_firm_ledger_mutation();

-- Source ensure_firm_posting_balanced: at commit, every posting has at least two lines whose debits equal its credits.
CREATE FUNCTION ensure_firm_posting_balanced(p_posting_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  line_count bigint;
  debit_total numeric;
  credit_total numeric;
BEGIN
  IF EXISTS (SELECT 1 FROM "FirmPosting" WHERE "id" = p_posting_id) THEN
    SELECT count(*), COALESCE(sum("debit"), 0), COALESCE(sum("credit"), 0)
      INTO line_count, debit_total, credit_total
      FROM "FirmPostingLine" WHERE "postingId" = p_posting_id;
    IF line_count < 2 OR debit_total <> credit_total THEN
      RAISE EXCEPTION 'Firm posting must have at least two balanced lines.' USING ERRCODE = '23514';
    END IF;
  END IF;
END;
$$;
CREATE FUNCTION check_firm_posting_header_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ensure_firm_posting_balanced(COALESCE(NEW."id", OLD."id"));
  RETURN NULL;
END;
$$;
CREATE FUNCTION check_firm_posting_line_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ensure_firm_posting_balanced(COALESCE(NEW."postingId", OLD."postingId"));
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER firm_posting_balanced AFTER INSERT OR UPDATE ON "FirmPosting"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_firm_posting_header_balanced();
CREATE CONSTRAINT TRIGGER firm_posting_line_balanced AFTER INSERT OR UPDATE OR DELETE ON "FirmPostingLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_firm_posting_line_balanced();
