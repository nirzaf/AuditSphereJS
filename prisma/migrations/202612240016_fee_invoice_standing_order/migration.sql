-- D33: a Partner switches automatic fee invoice drafts on and off in the application, instead of an operator on the server
-- (docs/parity D-P83). Every order stays; the newest one counts.
BEGIN;
CREATE TABLE public."FeeInvoiceStandingOrder" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  -- The finance manager in whose name invoices are drafted. None means that drafting is off.
  "financeUserId" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  reason varchar(1000) NOT NULL CHECK (btrim(reason) <> ''),
  "approvedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "approvedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", version),
  CONSTRAINT fee_invoice_standing_order_two_people CHECK ("financeUserId" IS DISTINCT FROM "approvedBy")
);
CREATE FUNCTION public.keep_fee_invoice_standing_order() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN RAISE EXCEPTION 'A standing order is never changed. Record a new one'; END;
$$;
CREATE TRIGGER fee_invoice_standing_order_kept BEFORE UPDATE OR DELETE ON public."FeeInvoiceStandingOrder"
  FOR EACH ROW EXECUTE FUNCTION public.keep_fee_invoice_standing_order();
COMMIT;
