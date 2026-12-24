-- R23-D08: access rights are checked every quarter (docs/parity D-P73). An administrator confirms the rights of each
-- person as they are at that moment, never their own, and the quarter's review is complete when nobody is left.
BEGIN;
CREATE TABLE public."AccessReviewConfirmation" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  quarter char(7) NOT NULL,
  "userId" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  "portalUserId" uuid REFERENCES public."PortalUser" (id) ON DELETE RESTRICT,
  rights text[] NOT NULL CHECK (cardinality(rights) > 0),
  "confirmedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "confirmedAt" timestamptz(6) NOT NULL,
  CONSTRAINT access_review_one_person CHECK (num_nonnulls("userId", "portalUserId") = 1),
  CONSTRAINT access_review_not_own_rights CHECK ("userId" IS DISTINCT FROM "confirmedBy"),
  CONSTRAINT access_review_confirmed_in_quarter CHECK (quarter = to_char("confirmedAt" AT TIME ZONE 'Asia/Qatar', 'YYYY"-Q"Q'))
);
CREATE INDEX "AccessReviewConfirmation_quarter_idx" ON public."AccessReviewConfirmation" ("firmId", quarter);

CREATE TABLE public."AccessReview" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  quarter char(7) NOT NULL,
  staff integer NOT NULL CHECK (staff > 0),
  "clientLogins" integer NOT NULL CHECK ("clientLogins" >= 0),
  "microsoftCheck" varchar(1000) NOT NULL CHECK (length(btrim("microsoftCheck")) >= 5),
  "completedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "completedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", quarter),
  CONSTRAINT access_review_completed_in_quarter CHECK (quarter = to_char("completedAt" AT TIME ZONE 'Asia/Qatar', 'YYYY"-Q"Q'))
);

-- What was reviewed stays as it was, for every login including the owner's.
CREATE FUNCTION public.keep_access_review() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'An access review is never changed'; END IF;
  IF EXISTS (SELECT FROM public."AccessReview" WHERE "firmId" = NEW."firmId" AND quarter = NEW.quarter) THEN
    RAISE EXCEPTION 'The access review of this quarter is complete';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER access_review_kept BEFORE INSERT OR UPDATE OR DELETE ON public."AccessReviewConfirmation"
  FOR EACH ROW EXECUTE FUNCTION public.keep_access_review();
CREATE TRIGGER access_review_kept BEFORE UPDATE OR DELETE ON public."AccessReview"
  FOR EACH ROW EXECUTE FUNCTION public.keep_access_review();
COMMIT;
