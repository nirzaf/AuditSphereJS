-- D33: a Partner approves the terms that client contacts accept before they use the portal, instead of an operator on the
-- server (docs/parity D-P85). Every approved text stays, because a contact's acceptance names its exact digest.
BEGIN;
CREATE TABLE public."PortalTermsRevision" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  text text NOT NULL CHECK (octet_length(text) BETWEEN 100 AND 32768),
  sha256 char(64) NOT NULL CHECK (sha256::text = encode(pg_catalog.sha256(convert_to(text, 'UTF8')), 'hex')),
  reason varchar(1000) NOT NULL CHECK (btrim(reason) <> ''),
  "approvedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "approvedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", version)
);
CREATE FUNCTION public.keep_portal_terms_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN RAISE EXCEPTION 'Approved portal terms are never changed. Approve a new text'; END;
$$;
CREATE TRIGGER portal_terms_revision_kept BEFORE UPDATE OR DELETE ON public."PortalTermsRevision"
  FOR EACH ROW EXECUTE FUNCTION public.keep_portal_terms_revision();
COMMIT;
