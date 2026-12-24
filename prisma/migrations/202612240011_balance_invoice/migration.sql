-- R23-D01 (docs/parity D-P76): the balance invoice follows the release of the statements, a signed letter's own trigger
-- wins, the final bundle carries the posted invoice, and overdue fees of an earlier year are settled or assessed.
BEGIN;

-- Finance's word on when the signed letter lets the balance be invoiced. No clause means: on release of the report.
CREATE TABLE public."FeeBalanceTrigger" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "agreementId" uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  "letterId" uuid NOT NULL,
  clause varchar(1000) CHECK (clause IS NULL OR length(btrim(clause)) >= 10),
  "recordedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "recordedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", id),
  UNIQUE ("firmId", "agreementId", version),
  FOREIGN KEY ("firmId", "agreementId") REFERENCES public."EngagementFeeAgreement" ("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "letterId") REFERENCES public."CommercialDocument" ("firmId", id) ON DELETE RESTRICT
);

-- The Engagement Partner's assessment of fees the client still owes for an earlier year.
CREATE TABLE public."OverdueFeeAssessment" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  "requestKey" uuid NOT NULL UNIQUE,
  accepted boolean NOT NULL,
  invoices jsonb NOT NULL CHECK (jsonb_typeof(invoices) = 'array' AND jsonb_array_length(invoices) > 0),
  rationale varchar(4000) NOT NULL CHECK (length(btrim(rationale)) >= 10),
  "decidedByUserId" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "decidedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", "engagementId", version),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES public."Engagement" ("firmId", "clientId", id) ON DELETE RESTRICT
);
CREATE FUNCTION public.keep_fee_decision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN RAISE EXCEPTION 'A recorded fee decision is never changed. Record a new one'; END;
$$;
CREATE TRIGGER fee_balance_trigger_kept BEFORE UPDATE OR DELETE ON public."FeeBalanceTrigger"
  FOR EACH ROW EXECUTE FUNCTION public.keep_fee_decision();
CREATE TRIGGER closed_file_read_only BEFORE INSERT OR UPDATE OR DELETE ON public."OverdueFeeAssessment"
  FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change();
CREATE TRIGGER overdue_fee_assessment_kept BEFORE UPDATE OR DELETE ON public."OverdueFeeAssessment"
  FOR EACH ROW EXECUTE FUNCTION public.keep_fee_decision();

-- The bundle's fee note is one of: the posted balance invoice of the fee agreement, the clause that sets a later day,
-- or the invoice of the earlier billing service.
ALTER TABLE public."AuditDeliverableRelease"
  ALTER COLUMN "finalInvoiceId" DROP NOT NULL,
  ADD COLUMN "balanceInvoiceId" uuid,
  ADD COLUMN "balanceTriggerId" uuid,
  ADD FOREIGN KEY ("firmId", "balanceInvoiceId") REFERENCES public."BillingInvoice" ("firmId", id) ON DELETE RESTRICT,
  ADD FOREIGN KEY ("firmId", "balanceTriggerId") REFERENCES public."FeeBalanceTrigger" ("firmId", id) ON DELETE RESTRICT,
  ADD CONSTRAINT audit_deliverable_release_fee_note CHECK (num_nonnulls("finalInvoiceId", "balanceInvoiceId", "balanceTriggerId") = 1);
COMMIT;
