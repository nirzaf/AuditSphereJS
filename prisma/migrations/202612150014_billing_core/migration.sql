-- Billing core (source Billing.cs, BillingService, BillingCommandWorkspace and FirmFinanceProfileService): the firm's
-- maker/checker finance profile, one billing account per client, invoices with their lines and immutable source
-- allocations, receipts, receipt allocations, issued credit notes, reviewed allocation reversals, and the actor-scoped
-- billing command receipts. Amounts are DECIMAL(19,6); currencies are three upper-case letters. Every record is
-- retained: only the profile's approval, an invoice's forward status and a reversal's review ever change. The source
-- keeps a CANCELLED invoice state that no source command produces (only legacy reads honour it), so it is not ported.

CREATE TABLE "FirmFinanceProfile" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "functionalCurrency" CHAR(3) NOT NULL,
    "profileKind" VARCHAR(20) NOT NULL,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "approvedByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "approvedAt" TIMESTAMPTZ(6),
    "createdByUserId" UUID NOT NULL,
    "createdByGeneration" VARCHAR(64) NOT NULL,
    "draftRevision" BIGINT NOT NULL,
    "draftBasisSha256" CHAR(64) NOT NULL,
    "approvedDraftRevision" BIGINT,
    "approvedDraftBasisSha256" CHAR(64),
    CONSTRAINT "FirmFinanceProfile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmFinanceProfile_values_check" CHECK (
      "functionalCurrency" ~ '^[A-Z]{3}$' AND "profileKind" IN ('TEST','PRODUCTION') AND "draftRevision" >= 1
      AND "draftBasisSha256" ~ '^[0-9a-f]{64}$' AND length("createdByGeneration") > 0
      AND (("approved" = false AND "approvedAt" IS NULL AND "approvedByUserId" IS NULL AND "approvedDraftRevision" IS NULL AND "approvedDraftBasisSha256" IS NULL)
        OR ("approved" = true AND "approvedAt" IS NOT NULL AND "approvedByUserId" IS NOT NULL AND "approvedByUserId" <> "createdByUserId"
            AND "approvedDraftRevision" = "draftRevision" AND "approvedDraftBasisSha256" = "draftBasisSha256"))
    )
);
CREATE UNIQUE INDEX "FirmFinanceProfile_firm_key" ON "FirmFinanceProfile"("firmId");
CREATE UNIQUE INDEX "FirmFinanceProfile_firmId_id_key" ON "FirmFinanceProfile"("firmId", "id");
ALTER TABLE "FirmFinanceProfile" ADD CONSTRAINT "FirmFinanceProfile_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmFinanceProfile" ADD CONSTRAINT "FirmFinanceProfile_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmFinanceProfile" ADD CONSTRAINT "FirmFinanceProfile_approver_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- The draft is immutable; the one change is its single approval.
CREATE FUNCTION guard_firm_finance_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Finance profiles are retained'; END IF;
  IF OLD."approved" OR NOT NEW."approved"
     OR NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."functionalCurrency" <> OLD."functionalCurrency"
     OR NEW."profileKind" <> OLD."profileKind" OR NEW."createdAt" <> OLD."createdAt" OR NEW."createdByUserId" <> OLD."createdByUserId"
     OR NEW."createdByGeneration" <> OLD."createdByGeneration" OR NEW."draftRevision" <> OLD."draftRevision"
     OR NEW."draftBasisSha256" <> OLD."draftBasisSha256" THEN
    RAISE EXCEPTION 'A finance profile draft is immutable and approved once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER firm_finance_profile_guard BEFORE UPDATE OR DELETE ON "FirmFinanceProfile"
FOR EACH ROW EXECUTE FUNCTION guard_firm_finance_profile();

CREATE TABLE "BillingAccount" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "BillingAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingAccount_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$')
);
CREATE UNIQUE INDEX "BillingAccount_firmId_id_key" ON "BillingAccount"("firmId", "id");
CREATE UNIQUE INDEX "BillingAccount_client_key" ON "BillingAccount"("firmId", "clientId");
ALTER TABLE "BillingAccount" ADD CONSTRAINT "BillingAccount_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "BillingInvoice" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "billingAccountId" UUID NOT NULL,
    "invoiceNumber" VARCHAR(64) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "subtotal" DECIMAL(19,6) NOT NULL,
    "tax" DECIMAL(19,6) NOT NULL,
    "total" DECIMAL(19,6) NOT NULL,
    "revision" BIGINT NOT NULL DEFAULT 1,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" UUID NOT NULL,
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    "postedAt" TIMESTAMPTZ(6),
    "sentAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "BillingInvoice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingInvoice_values_check" CHECK (
      "status" IN ('DRAFT','REVIEW_REQUIRED','APPROVED','POSTED','SENT') AND "revision" >= 1
      AND length(trim("invoiceNumber")) > 0 AND "currency" ~ '^[A-Z]{3}$'
      AND "subtotal" >= 0 AND "tax" >= 0 AND "total" >= 0 AND "total" = "subtotal" + "tax"
      AND (("status" IN ('DRAFT','REVIEW_REQUIRED')) = ("approvedByUserId" IS NULL AND "approvedAt" IS NULL))
      AND ("approvedByUserId" IS NULL OR "approvedByUserId" <> "createdByUserId")
      AND (("status" IN ('POSTED','SENT')) = ("postedAt" IS NOT NULL))
      AND (("status" = 'SENT') = ("sentAt" IS NOT NULL))
    )
);
CREATE UNIQUE INDEX "BillingInvoice_firmId_id_key" ON "BillingInvoice"("firmId", "id");
CREATE UNIQUE INDEX "BillingInvoice_number_key" ON "BillingInvoice"("firmId", "invoiceNumber");
CREATE INDEX "BillingInvoice_account_idx" ON "BillingInvoice"("firmId", "billingAccountId", "createdAt");
ALTER TABLE "BillingInvoice" ADD CONSTRAINT "BillingInvoice_account_fkey" FOREIGN KEY ("firmId", "billingAccountId") REFERENCES "BillingAccount"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingInvoice" ADD CONSTRAINT "BillingInvoice_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "BillingInvoice" ADD CONSTRAINT "BillingInvoice_approver_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- An invoice's identity and amounts never change, and its status only moves forward one step at a time:
-- DRAFT, REVIEW_REQUIRED, APPROVED, POSTED, SENT.
CREATE FUNCTION guard_billing_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Invoices are retained'; END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."billingAccountId" <> OLD."billingAccountId"
     OR NEW."invoiceNumber" <> OLD."invoiceNumber" OR NEW."currency" <> OLD."currency" OR NEW."subtotal" <> OLD."subtotal"
     OR NEW."tax" <> OLD."tax" OR NEW."total" <> OLD."total" OR NEW."revision" <> OLD."revision"
     OR NEW."createdByUserId" <> OLD."createdByUserId" OR NEW."createdAt" <> OLD."createdAt"
     OR (OLD."approvedByUserId" IS NOT NULL AND (NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt"))
     OR (OLD."postedAt" IS NOT NULL AND NEW."postedAt" IS DISTINCT FROM OLD."postedAt")
     OR (OLD."sentAt" IS NOT NULL AND NEW."sentAt" IS DISTINCT FROM OLD."sentAt") THEN
    RAISE EXCEPTION 'An invoice is immutable apart from its forward status';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'DRAFT' AND NEW."status" = 'REVIEW_REQUIRED')
    OR (OLD."status" = 'REVIEW_REQUIRED' AND NEW."status" = 'APPROVED')
    OR (OLD."status" = 'APPROVED' AND NEW."status" = 'POSTED')
    OR (OLD."status" = 'POSTED' AND NEW."status" = 'SENT')) THEN
    RAISE EXCEPTION 'An invoice status only moves forward one step';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_invoice_guard BEFORE UPDATE OR DELETE ON "BillingInvoice"
FOR EACH ROW EXECUTE FUNCTION guard_billing_invoice();

CREATE TABLE "BillingInvoiceLine" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "quantity" DECIMAL(19,6) NOT NULL,
    "unitPrice" DECIMAL(19,6) NOT NULL,
    "lineTotal" DECIMAL(19,6) NOT NULL,
    "sourceKind" VARCHAR(32) NOT NULL DEFAULT '',
    "sourceId" UUID,
    "sourceRevision" BIGINT,
    CONSTRAINT "BillingInvoiceLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingInvoiceLine_values_check" CHECK (
      length(trim("description")) > 0 AND "quantity" > 0 AND "unitPrice" >= 0 AND "lineTotal" >= 0
      AND ((length("sourceKind") = 0 AND "sourceId" IS NULL AND "sourceRevision" IS NULL)
        OR (length("sourceKind") > 0 AND "sourceId" IS NOT NULL AND "sourceRevision" >= 1))
    )
);
CREATE UNIQUE INDEX "BillingInvoiceLine_firmId_id_key" ON "BillingInvoiceLine"("firmId", "id");
CREATE INDEX "BillingInvoiceLine_invoice_idx" ON "BillingInvoiceLine"("firmId", "invoiceId");
ALTER TABLE "BillingInvoiceLine" ADD CONSTRAINT "BillingInvoiceLine_invoice_fkey" FOREIGN KEY ("firmId", "invoiceId") REFERENCES "BillingInvoice"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "BillingSourceAllocation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "invoiceLineId" UUID NOT NULL,
    "sourceKind" VARCHAR(32) NOT NULL,
    "sourceId" UUID NOT NULL,
    "sourceRevision" BIGINT NOT NULL,
    "quantity" DECIMAL(19,6) NOT NULL,
    "amount" DECIMAL(19,6) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "BillingSourceAllocation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingSourceAllocation_values_check" CHECK (length("sourceKind") > 0 AND "sourceRevision" >= 1 AND "quantity" > 0 AND "amount" > 0)
);
CREATE UNIQUE INDEX "BillingSourceAllocation_firmId_id_key" ON "BillingSourceAllocation"("firmId", "id");
CREATE UNIQUE INDEX "BillingSourceAllocation_source_key" ON "BillingSourceAllocation"("firmId", "sourceKind", "sourceId", "sourceRevision");
ALTER TABLE "BillingSourceAllocation" ADD CONSTRAINT "BillingSourceAllocation_line_fkey" FOREIGN KEY ("firmId", "invoiceLineId") REFERENCES "BillingInvoiceLine"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "BillingReceipt" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "billingAccountId" UUID NOT NULL,
    "amount" DECIMAL(19,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reference" VARCHAR(200) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'RECORDED',
    "recordedByUserId" UUID NOT NULL,
    "receivedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "BillingReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingReceipt_values_check" CHECK ("amount" > 0 AND "currency" ~ '^[A-Z]{3}$' AND length(trim("reference")) > 0 AND "status" = 'RECORDED')
);
CREATE UNIQUE INDEX "BillingReceipt_firmId_id_key" ON "BillingReceipt"("firmId", "id");
CREATE INDEX "BillingReceipt_account_idx" ON "BillingReceipt"("firmId", "billingAccountId", "receivedAt");
ALTER TABLE "BillingReceipt" ADD CONSTRAINT "BillingReceipt_account_fkey" FOREIGN KEY ("firmId", "billingAccountId") REFERENCES "BillingAccount"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingReceipt" ADD CONSTRAINT "BillingReceipt_recorder_fkey" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "BillingReceiptAllocation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "amount" DECIMAL(19,6) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "BillingReceiptAllocation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingReceiptAllocation_amount_check" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "BillingReceiptAllocation_firmId_id_key" ON "BillingReceiptAllocation"("firmId", "id");
CREATE UNIQUE INDEX "BillingReceiptAllocation_pair_key" ON "BillingReceiptAllocation"("firmId", "receiptId", "invoiceId");
CREATE INDEX "BillingReceiptAllocation_invoice_idx" ON "BillingReceiptAllocation"("firmId", "invoiceId");
ALTER TABLE "BillingReceiptAllocation" ADD CONSTRAINT "BillingReceiptAllocation_receipt_fkey" FOREIGN KEY ("firmId", "receiptId") REFERENCES "BillingReceipt"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingReceiptAllocation" ADD CONSTRAINT "BillingReceiptAllocation_invoice_fkey" FOREIGN KEY ("firmId", "invoiceId") REFERENCES "BillingInvoice"("firmId", "id") ON DELETE RESTRICT;

CREATE TABLE "BillingCreditNote" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "billingAccountId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "noteNumber" VARCHAR(64) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount" DECIMAL(19,6) NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ISSUED',
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "BillingCreditNote_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingCreditNote_values_check" CHECK (length(trim("noteNumber")) > 0 AND "currency" ~ '^[A-Z]{3}$' AND "amount" > 0 AND length(trim("reason")) > 0 AND "status" = 'ISSUED')
);
CREATE UNIQUE INDEX "BillingCreditNote_firmId_id_key" ON "BillingCreditNote"("firmId", "id");
CREATE UNIQUE INDEX "BillingCreditNote_number_key" ON "BillingCreditNote"("firmId", "noteNumber");
CREATE INDEX "BillingCreditNote_invoice_idx" ON "BillingCreditNote"("firmId", "invoiceId");
ALTER TABLE "BillingCreditNote" ADD CONSTRAINT "BillingCreditNote_account_fkey" FOREIGN KEY ("firmId", "billingAccountId") REFERENCES "BillingAccount"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingCreditNote" ADD CONSTRAINT "BillingCreditNote_invoice_fkey" FOREIGN KEY ("firmId", "invoiceId") REFERENCES "BillingInvoice"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingCreditNote" ADD CONSTRAINT "BillingCreditNote_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "BillingReceiptAllocationReversal" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "receiptAllocationId" UUID NOT NULL,
    "revision" BIGINT NOT NULL,
    "amount" DECIMAL(19,6) NOT NULL,
    "reference" VARCHAR(200) NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING_REVIEW',
    "submittedByUserId" UUID NOT NULL,
    "submittedAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(6),
    "reviewReason" VARCHAR(1000),
    CONSTRAINT "BillingReceiptAllocationReversal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingReceiptAllocationReversal_values_check" CHECK (
      "revision" >= 1 AND "amount" > 0 AND length(trim("reference")) > 0 AND length(trim("reason")) > 0
      AND "status" IN ('PENDING_REVIEW','APPROVED','REJECTED')
      AND (("status" = 'PENDING_REVIEW' AND "reviewedByUserId" IS NULL AND "reviewedAt" IS NULL AND "reviewReason" IS NULL)
        OR ("status" IN ('APPROVED','REJECTED') AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL
            AND length(trim("reviewReason")) > 0 AND "reviewedByUserId" <> "submittedByUserId"))
    )
);
CREATE UNIQUE INDEX "BillingReceiptAllocationReversal_firmId_id_key" ON "BillingReceiptAllocationReversal"("firmId", "id");
CREATE UNIQUE INDEX "BillingReceiptAllocationReversal_revision_key" ON "BillingReceiptAllocationReversal"("firmId", "receiptAllocationId", "revision");
CREATE UNIQUE INDEX "BillingReceiptAllocationReversal_pending_key" ON "BillingReceiptAllocationReversal"("firmId", "receiptAllocationId") WHERE "status" = 'PENDING_REVIEW';
ALTER TABLE "BillingReceiptAllocationReversal" ADD CONSTRAINT "BillingReceiptAllocationReversal_allocation_fkey" FOREIGN KEY ("firmId", "receiptAllocationId") REFERENCES "BillingReceiptAllocation"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingReceiptAllocationReversal" ADD CONSTRAINT "BillingReceiptAllocationReversal_submitter_fkey" FOREIGN KEY ("submittedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "BillingReceiptAllocationReversal" ADD CONSTRAINT "BillingReceiptAllocationReversal_reviewer_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A reversal request is reviewed once; its requested amount and reasons never change.
CREATE FUNCTION guard_billing_allocation_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Allocation reversals are retained'; END IF;
  IF OLD."status" <> 'PENDING_REVIEW' OR NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId"
     OR NEW."receiptAllocationId" <> OLD."receiptAllocationId" OR NEW."revision" <> OLD."revision" OR NEW."amount" <> OLD."amount"
     OR NEW."reference" <> OLD."reference" OR NEW."reason" <> OLD."reason" OR NEW."submittedByUserId" <> OLD."submittedByUserId"
     OR NEW."submittedAt" <> OLD."submittedAt" THEN
    RAISE EXCEPTION 'An allocation reversal is reviewed once and otherwise immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_allocation_reversal_guard BEFORE UPDATE OR DELETE ON "BillingReceiptAllocationReversal"
FOR EACH ROW EXECUTE FUNCTION guard_billing_allocation_reversal();

CREATE TABLE "BillingCommandReceipt" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorGeneration" VARCHAR(64) NOT NULL,
    "requestId" UUID NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "resultId" UUID NOT NULL,
    "outcomeJson" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "BillingCommandReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingCommandReceipt_values_check" CHECK (
      length("actorGeneration") > 0 AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid
      AND "action" IN ('RECORD_RECEIPT','ALLOCATE_RECEIPT','ISSUE_CREDIT_NOTE') AND "requestHash" ~ '^[0-9a-f]{64}$'
      AND "resultId" <> '00000000-0000-0000-0000-000000000000'::uuid
      AND length("outcomeJson") BETWEEN 1 AND 2000 AND jsonb_typeof("outcomeJson"::jsonb) = 'object'
      AND "outcomeJson"::jsonb ->> 'action' = "action" AND "outcomeJson"::jsonb ->> 'resultId' = "resultId"::text
    )
);
CREATE UNIQUE INDEX "BillingCommandReceipt_actor_request_key" ON "BillingCommandReceipt"("firmId", "actorId", "requestId");
CREATE INDEX "BillingCommandReceipt_client_idx" ON "BillingCommandReceipt"("firmId", "clientId", "createdAt");
ALTER TABLE "BillingCommandReceipt" ADD CONSTRAINT "BillingCommandReceipt_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingCommandReceipt" ADD CONSTRAINT "BillingCommandReceipt_actor_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Records that are never changed or removed once written.
CREATE FUNCTION reject_billing_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER billing_account_append_only BEFORE UPDATE OR DELETE ON "BillingAccount" FOR EACH ROW EXECUTE FUNCTION reject_billing_history_mutation();
CREATE TRIGGER billing_invoice_line_append_only BEFORE UPDATE OR DELETE ON "BillingInvoiceLine" FOR EACH ROW EXECUTE FUNCTION reject_billing_history_mutation();
CREATE TRIGGER billing_source_allocation_append_only BEFORE UPDATE OR DELETE ON "BillingSourceAllocation" FOR EACH ROW EXECUTE FUNCTION reject_billing_history_mutation();
CREATE TRIGGER billing_receipt_append_only BEFORE UPDATE OR DELETE ON "BillingReceipt" FOR EACH ROW EXECUTE FUNCTION reject_billing_history_mutation();
CREATE TRIGGER billing_receipt_allocation_append_only BEFORE UPDATE OR DELETE ON "BillingReceiptAllocation" FOR EACH ROW EXECUTE FUNCTION reject_billing_history_mutation();
CREATE TRIGGER billing_credit_note_append_only BEFORE UPDATE OR DELETE ON "BillingCreditNote" FOR EACH ROW EXECUTE FUNCTION reject_billing_history_mutation();
CREATE TRIGGER billing_command_receipt_append_only BEFORE UPDATE OR DELETE ON "BillingCommandReceipt" FOR EACH ROW EXECUTE FUNCTION reject_billing_history_mutation();

-- A fee milestone names an invoice of the agreement's own client, in the agreed currency and for the milestone amount.
ALTER TABLE "FeeMilestone" ADD CONSTRAINT "FeeMilestone_invoice_fkey" FOREIGN KEY ("firmId", "invoiceId") REFERENCES "BillingInvoice"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FeeMilestone" ADD CONSTRAINT "FeeMilestone_receipt_fkey" FOREIGN KEY ("firmId", "receiptId") REFERENCES "BillingReceipt"("firmId", "id") ON DELETE RESTRICT;
CREATE FUNCTION guard_fee_milestone_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."invoiceId" IS NOT NULL AND (OLD."invoiceId" IS NULL) AND NOT EXISTS (
       SELECT 1 FROM "BillingInvoice" i
       JOIN "BillingAccount" a ON a."firmId" = i."firmId" AND a."id" = i."billingAccountId"
       JOIN "EngagementFeeAgreement" g ON g."firmId" = NEW."firmId" AND g."id" = NEW."agreementId"
       WHERE i."firmId" = NEW."firmId" AND i."id" = NEW."invoiceId" AND a."clientId" = g."practiceClientId"
         AND i."currency" = g."currency" AND a."currency" = g."currency" AND i."total" = NEW."amount") THEN
    RAISE EXCEPTION 'A fee milestone invoice belongs to the agreement client and carries the milestone amount';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fee_milestone_invoice_guard BEFORE UPDATE ON "FeeMilestone"
FOR EACH ROW EXECUTE FUNCTION guard_fee_milestone_invoice();
