-- R23-D08: client data stays in Qatar where possible. If it leaves, the Partner approves and the engagement letter tells
-- the client (docs/parity D-P74). Every record stays; the newest one counts.
BEGIN;
CREATE TABLE public."ClientDataPlace" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  "outsideQatar" boolean NOT NULL,
  place varchar(300) NOT NULL CHECK (btrim(place) <> ''),
  provider varchar(200) NOT NULL CHECK (btrim(provider) <> ''),
  reason varchar(1000),
  "approvedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "approvedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", version),
  UNIQUE ("firmId", id),
  CONSTRAINT client_data_place_reason CHECK ("outsideQatar" = (reason IS NOT NULL AND btrim(reason) <> ''))
);
CREATE FUNCTION public.keep_client_data_place() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN RAISE EXCEPTION 'A place of client data is never changed. Record a new one'; END;
$$;
CREATE TRIGGER client_data_place_kept BEFORE UPDATE OR DELETE ON public."ClientDataPlace"
  FOR EACH ROW EXECUTE FUNCTION public.keep_client_data_place();

-- Which place an engagement letter was written under. Earlier letters name none.
ALTER TABLE public."CommercialDocument" ADD COLUMN "clientDataPlaceId" uuid,
  ADD CONSTRAINT "CommercialDocument_clientDataPlace_fkey" FOREIGN KEY ("firmId", "clientDataPlaceId")
    REFERENCES public."ClientDataPlace" ("firmId", id) ON DELETE RESTRICT;
COMMIT;
