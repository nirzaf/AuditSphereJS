-- Invoice payment-terms revisions (source InvoicePaymentTermsRevision and InvoicePaymentTermsService): a finance manager
-- proposes an evidence-backed due date for an invoice and a different finance reviewer approves or rejects it. Revisions
-- are numbered per invoice, at most one is pending at a time, and a revision is reviewed once and otherwise never
-- changes. The reviewer differs from the submitter in the database as well as in the command.

CREATE TABLE "BillingInvoicePaymentTermsRevision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "revision" BIGINT NOT NULL,
    "dueDate" DATE NOT NULL,
    "basis" VARCHAR(32) NOT NULL,
    "termsDescription" VARCHAR(300) NOT NULL,
    "evidenceReference" VARCHAR(500) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING_REVIEW',
    "submittedByUserId" UUID NOT NULL,
    "submittedAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(6),
    "reviewReason" VARCHAR(1000),
    CONSTRAINT "BillingInvoicePaymentTermsRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingInvoicePaymentTermsRevision_values_check" CHECK (
      "revision" >= 1 AND "basis" IN ('CONTRACTUAL_DUE_DATE','REVIEWED_TERMS_SNAPSHOT')
      AND length(trim("termsDescription")) > 0 AND length(trim("evidenceReference")) > 0
      AND "status" IN ('PENDING_REVIEW','APPROVED','REJECTED')
      AND (("status" = 'PENDING_REVIEW' AND "reviewedByUserId" IS NULL AND "reviewedAt" IS NULL AND "reviewReason" IS NULL)
        OR ("status" IN ('APPROVED','REJECTED') AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL
            AND length(trim("reviewReason")) > 0 AND "reviewedByUserId" <> "submittedByUserId"))
    )
);
CREATE UNIQUE INDEX "BillingInvoicePaymentTermsRevision_firmId_id_key" ON "BillingInvoicePaymentTermsRevision"("firmId", "id");
CREATE UNIQUE INDEX "BillingInvoicePaymentTermsRevision_revision_key" ON "BillingInvoicePaymentTermsRevision"("firmId", "invoiceId", "revision");
CREATE UNIQUE INDEX "BillingInvoicePaymentTermsRevision_pending_key" ON "BillingInvoicePaymentTermsRevision"("firmId", "invoiceId") WHERE "status" = 'PENDING_REVIEW';
ALTER TABLE "BillingInvoicePaymentTermsRevision" ADD CONSTRAINT "BillingInvoicePaymentTermsRevision_invoice_fkey" FOREIGN KEY ("firmId", "invoiceId") REFERENCES "BillingInvoice"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "BillingInvoicePaymentTermsRevision" ADD CONSTRAINT "BillingInvoicePaymentTermsRevision_submitter_fkey" FOREIGN KEY ("submittedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "BillingInvoicePaymentTermsRevision" ADD CONSTRAINT "BillingInvoicePaymentTermsRevision_reviewer_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A payment-terms revision is reviewed once; the proposed terms and evidence never change.
CREATE FUNCTION guard_billing_invoice_payment_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Payment-terms revisions are retained'; END IF;
  IF OLD."status" <> 'PENDING_REVIEW' OR NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId"
     OR NEW."invoiceId" <> OLD."invoiceId" OR NEW."revision" <> OLD."revision" OR NEW."dueDate" <> OLD."dueDate"
     OR NEW."basis" <> OLD."basis" OR NEW."termsDescription" <> OLD."termsDescription"
     OR NEW."evidenceReference" <> OLD."evidenceReference" OR NEW."submittedByUserId" <> OLD."submittedByUserId"
     OR NEW."submittedAt" <> OLD."submittedAt" THEN
    RAISE EXCEPTION 'A payment-terms revision is reviewed once and otherwise immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_invoice_payment_terms_guard BEFORE UPDATE OR DELETE ON "BillingInvoicePaymentTermsRevision"
FOR EACH ROW EXECUTE FUNCTION guard_billing_invoice_payment_terms();
