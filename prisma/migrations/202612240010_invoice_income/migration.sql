-- R23-D07 (docs/parity D-P75): a VAT setting that can change from a given date, income booked when the report is
-- released, and credits, write-offs and refunds that a Partner approves.
BEGIN;

-- One dated setting: the VAT rate and the ledger accounts of invoices and income. Finance records it, a Partner confirms it.
CREATE TABLE public."FirmInvoicePolicy" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  "effectiveFrom" date NOT NULL,
  "vatRatePercent" numeric(5,2) NOT NULL CHECK ("vatRatePercent" >= 0 AND "vatRatePercent" <= 100),
  "vatAccountId" uuid,
  "receivableAccountId" uuid NOT NULL,
  "advanceAccountId" uuid NOT NULL,
  "incomeAccountId" uuid NOT NULL,
  "writeOffAccountId" uuid NOT NULL,
  reason varchar(1000) NOT NULL CHECK (btrim(reason) <> ''),
  "recordedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "recordedAt" timestamptz(6) NOT NULL,
  "confirmedBy" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  "confirmedAt" timestamptz(6),
  UNIQUE ("firmId", version),
  UNIQUE ("firmId", id),
  FOREIGN KEY ("firmId", "vatAccountId") REFERENCES public."FirmAccount" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "receivableAccountId") REFERENCES public."FirmAccount" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "advanceAccountId") REFERENCES public."FirmAccount" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "incomeAccountId") REFERENCES public."FirmAccount" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "writeOffAccountId") REFERENCES public."FirmAccount" ("firmId", id) ON DELETE RESTRICT,
  CONSTRAINT firm_invoice_policy_vat CHECK (("vatRatePercent" > 0) = ("vatAccountId" IS NOT NULL)),
  CONSTRAINT firm_invoice_policy_confirmed CHECK (("confirmedBy" IS NULL) = ("confirmedAt" IS NULL) AND "confirmedBy" IS DISTINCT FROM "recordedBy")
);
CREATE FUNCTION public.keep_firm_invoice_policy() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."confirmedBy" IS NOT NULL OR NEW."confirmedBy" IS NULL
     OR to_jsonb(NEW) - 'confirmedBy' - 'confirmedAt' <> to_jsonb(OLD) - 'confirmedBy' - 'confirmedAt' THEN
    RAISE EXCEPTION 'An invoice setting is confirmed once and never changed. Record a new one';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER firm_invoice_policy_kept BEFORE UPDATE OR DELETE ON public."FirmInvoicePolicy"
  FOR EACH ROW EXECUTE FUNCTION public.keep_firm_invoice_policy();

-- Credits, write-offs and refunds: finance asks, a Partner decides.
ALTER TABLE public."BillingCreditNote" ADD COLUMN kind varchar(20) NOT NULL DEFAULT 'CREDIT_NOTE'
  CONSTRAINT billing_credit_note_kind CHECK (kind IN ('CREDIT_NOTE', 'WRITE_OFF'));
CREATE TABLE public."BillingAdjustment" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "billingAccountId" uuid NOT NULL,
  kind varchar(20) NOT NULL CHECK (kind IN ('CREDIT_NOTE', 'WRITE_OFF', 'REFUND')),
  "invoiceId" uuid,
  "receiptId" uuid,
  reference varchar(200) NOT NULL CHECK (btrim(reference) <> ''),
  currency char(3) NOT NULL,
  amount numeric(19,6) NOT NULL CHECK (amount > 0),
  reason varchar(1000) NOT NULL CHECK (btrim(reason) <> ''),
  "requestId" uuid NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED')),
  "submittedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "submittedAt" timestamptz(6) NOT NULL,
  "reviewedBy" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  "reviewedAt" timestamptz(6),
  "reviewReason" varchar(1000),
  UNIQUE ("firmId", id),
  UNIQUE ("firmId", "submittedBy", "requestId"),
  FOREIGN KEY ("firmId", "billingAccountId") REFERENCES public."BillingAccount" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "invoiceId") REFERENCES public."BillingInvoice" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "receiptId") REFERENCES public."BillingReceipt" ("firmId", id) ON DELETE RESTRICT,
  CONSTRAINT billing_adjustment_subject CHECK (CASE WHEN kind = 'REFUND' THEN "receiptId" IS NOT NULL AND "invoiceId" IS NULL
    ELSE "invoiceId" IS NOT NULL AND "receiptId" IS NULL END),
  CONSTRAINT billing_adjustment_review CHECK (CASE WHEN status = 'PENDING_REVIEW'
    THEN "reviewedBy" IS NULL AND "reviewedAt" IS NULL AND "reviewReason" IS NULL
    ELSE "reviewedBy" IS NOT NULL AND "reviewedBy" <> "submittedBy" AND "reviewedAt" IS NOT NULL
      AND "reviewReason" IS NOT NULL AND btrim("reviewReason") <> '' END)
);
CREATE UNIQUE INDEX "BillingAdjustment_reference_key" ON public."BillingAdjustment" ("firmId", reference) WHERE status <> 'REJECTED';
CREATE INDEX "BillingAdjustment_invoice_idx" ON public."BillingAdjustment" ("firmId", "invoiceId", "submittedAt");
CREATE INDEX "BillingAdjustment_receipt_idx" ON public."BillingAdjustment" ("firmId", "receiptId", "submittedAt");
CREATE FUNCTION public.keep_billing_adjustment() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING_REVIEW' OR NEW.status = 'PENDING_REVIEW'
     OR to_jsonb(NEW) - 'status' - 'reviewedBy' - 'reviewedAt' - 'reviewReason'
        <> to_jsonb(OLD) - 'status' - 'reviewedBy' - 'reviewedAt' - 'reviewReason' THEN
    RAISE EXCEPTION 'A credit, write-off or refund request is decided once and never changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billing_adjustment_kept BEFORE UPDATE OR DELETE ON public."BillingAdjustment"
  FOR EACH ROW EXECUTE FUNCTION public.keep_billing_adjustment();

-- A refund request keeps the same command receipt as the other billing commands.
ALTER TABLE public."BillingCommandReceipt" DROP CONSTRAINT "BillingCommandReceipt_values_check", ADD CONSTRAINT "BillingCommandReceipt_values_check" CHECK (
  length("actorGeneration") > 0 AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid
  AND "action" IN ('RECORD_RECEIPT','ALLOCATE_RECEIPT','ISSUE_CREDIT_NOTE','REFUND_RECEIPT') AND "requestHash" ~ '^[0-9a-f]{64}$'
  AND "resultId" <> '00000000-0000-0000-0000-000000000000'::uuid
  AND length("outcomeJson") BETWEEN 1 AND 2000 AND jsonb_typeof("outcomeJson"::jsonb) = 'object'
  AND "outcomeJson"::jsonb ->> 'action' = "action" AND "outcomeJson"::jsonb ->> 'resultId' = "resultId"::text);

-- Finance's word that the signed letter supports booking the fee on release, kept with the entry it allowed.
CREATE TABLE public."FeeIncomeEntry" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "agreementId" uuid NOT NULL,
  "journalId" uuid NOT NULL,
  "letterId" uuid NOT NULL,
  "releasedAt" timestamptz(6) NOT NULL,
  amount numeric(19,6) NOT NULL CHECK (amount > 0),
  "letterBasis" varchar(1000) NOT NULL CHECK (btrim("letterBasis") <> ''),
  "confirmedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "confirmedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", id),
  UNIQUE ("firmId", "journalId"),
  FOREIGN KEY ("firmId", "agreementId") REFERENCES public."EngagementFeeAgreement" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "journalId") REFERENCES public."FirmJournal" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "letterId") REFERENCES public."CommercialDocument" ("firmId", id) ON DELETE RESTRICT
);
CREATE INDEX "FeeIncomeEntry_agreement_idx" ON public."FeeIncomeEntry" ("firmId", "agreementId");
CREATE FUNCTION public.keep_fee_income_entry() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN RAISE EXCEPTION 'An income confirmation is never changed'; END;
$$;
CREATE TRIGGER fee_income_entry_kept BEFORE UPDATE OR DELETE ON public."FeeIncomeEntry"
  FOR EACH ROW EXECUTE FUNCTION public.keep_fee_income_entry();

-- The agreed fee excludes VAT, so a milestone is matched to the invoice before tax.
CREATE OR REPLACE FUNCTION guard_fee_milestone_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."invoiceId" IS NOT NULL AND (OLD."invoiceId" IS NULL) AND NOT EXISTS (
       SELECT 1 FROM "BillingInvoice" i
       JOIN "BillingAccount" a ON a."firmId" = i."firmId" AND a."id" = i."billingAccountId"
       JOIN "EngagementFeeAgreement" g ON g."firmId" = NEW."firmId" AND g."id" = NEW."agreementId"
       WHERE i."firmId" = NEW."firmId" AND i."id" = NEW."invoiceId" AND a."clientId" = g."practiceClientId"
         AND i."currency" = g."currency" AND a."currency" = g."currency" AND i."subtotal" = NEW."amount") THEN
    RAISE EXCEPTION 'A fee milestone invoice belongs to the agreement client and carries the milestone amount';
  END IF;
  RETURN NEW;
END;
$$;
COMMIT;
