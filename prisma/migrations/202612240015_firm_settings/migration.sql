-- D33: a firm changes its business settings in the application (docs/parity D-P80). The database holds the limits of the
-- requirements, so no setting can switch off a mandatory control. Every approval stays; none is dated back.
BEGIN;
CREATE TABLE public."FirmSettingLimit" (
  category varchar(40) NOT NULL,
  key varchar(60) NOT NULL,
  min numeric(12,4) NOT NULL,
  max numeric(12,4) NOT NULL,
  decimals integer NOT NULL CHECK (decimals IN (0, 4)),
  levels text[] NOT NULL CHECK (levels <@ ARRAY['FIRM','SERVICE','ENGAGEMENT'] AND cardinality(levels) > 0),
  PRIMARY KEY (category, key),
  CHECK (min <= max)
);
INSERT INTO public."FirmSettingLimit" (category, key, min, max, decimals, levels) VALUES
  ('MATERIALITY', 'revenueMin', 0.5, 2, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'revenueMax', 0.5, 2, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'profitMin', 5, 10, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'profitMax', 5, 10, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'assetsMin', 0.5, 1, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'assetsMax', 0.5, 1, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'netAssetsMin', 1, 2, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'netAssetsMax', 1, 2, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'performanceMin', 50, 75, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'performanceMax', 50, 75, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'trivialMin', 3, 5, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('MATERIALITY', 'trivialMax', 3, 5, 4, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('QUALITY', 'fileTargetDays', 1, 60, 0, '{FIRM,SERVICE,ENGAGEMENT}'),
  ('QUALITY', 'keepYears', 10, 50, 0, '{FIRM}'),
  ('QUALITY', 'reviewerBreakYears', 2, 10, 0, '{FIRM}'),
  ('QUALITY', 'feeSharePercent', 1, 15, 0, '{FIRM}'),
  ('QUALITY', 'signedFileHours', 1, 24, 0, '{FIRM}'),
  ('PLANNING', 'minFieldworkDays', 1, 120, 0, '{FIRM,SERVICE}'),
  ('PLANNING', 'minReviewDays', 1, 60, 0, '{FIRM,SERVICE}'),
  ('PLANNING', 'minFilingBufferDays', 1, 60, 0, '{FIRM,SERVICE}'),
  ('PLANNING', 'reminderDays', 1, 60, 0, '{FIRM,SERVICE}'),
  ('PLANNING', 'renewalDays', 30, 365, 0, '{FIRM}'),
  ('PLANNING', 'weeklyHours', 20, 80, 0, '{FIRM}'),
  ('SECURITY', 'staffSessionHours', 1, 8, 0, '{FIRM}'),
  ('SECURITY', 'clientSessionHours', 1, 8, 0, '{FIRM}'),
  ('SECURITY', 'invitationDays', 1, 7, 0, '{FIRM}'),
  ('SECURITY', 'resetMinutes', 5, 30, 0, '{FIRM}'),
  ('SECURITY', 'signingMinutes', 1, 15, 0, '{FIRM}'),
  ('SECURITY', 'codeAttempts', 3, 5, 0, '{FIRM}'),
  ('SECURITY', 'codePauseMinutes', 15, 240, 0, '{FIRM}');

CREATE TABLE public."FirmSettingRevision" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  category varchar(40) NOT NULL,
  "scopeKey" varchar(160) NOT NULL CHECK ("scopeKey" ~ '^(FIRM|SERVICE:[A-Za-z0-9_-]{2,50}|ENGAGEMENT:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$'),
  version integer NOT NULL CHECK (version > 0),
  overrides jsonb NOT NULL CHECK (jsonb_typeof(overrides) = 'object'),
  "effectiveFrom" timestamptz(6) NOT NULL,
  reason varchar(1000) NOT NULL CHECK (btrim(reason) <> ''),
  "approvedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "approvedAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId", category, "scopeKey", version),
  CONSTRAINT firm_setting_not_backdated CHECK ("effectiveFrom" >= "approvedAt")
);

CREATE FUNCTION public.check_firm_setting_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE item record; allowed public."FirmSettingLimit"%ROWTYPE; level text := split_part(NEW."scopeKey", ':', 1);
BEGIN
  IF NOT EXISTS (SELECT FROM public."FirmSettingLimit" l WHERE l.category = NEW.category) THEN
    RAISE EXCEPTION 'Unknown settings' USING ERRCODE = '23514'; END IF;
  IF NEW.version <> 1 + coalesce((SELECT max(r.version) FROM public."FirmSettingRevision" r
      WHERE r."firmId" = NEW."firmId" AND r.category = NEW.category AND r."scopeKey" = NEW."scopeKey"), 0) THEN
    RAISE EXCEPTION 'Settings versions follow each other' USING ERRCODE = '23514'; END IF;
  IF level = 'ENGAGEMENT' AND NOT EXISTS (SELECT FROM public."Engagement" e
      WHERE e."firmId" = NEW."firmId" AND e.id::text = split_part(NEW."scopeKey", ':', 2)) THEN
    RAISE EXCEPTION 'The engagement belongs to another firm' USING ERRCODE = '23514'; END IF;
  FOR item IN SELECT key, value FROM jsonb_each(NEW.overrides) LOOP
    SELECT * INTO allowed FROM public."FirmSettingLimit" l WHERE l.category = NEW.category AND l.key = item.key;
    IF NOT FOUND OR NOT level = ANY (allowed.levels) OR jsonb_typeof(item.value) <> 'string'
      OR (item.value #>> '{}') !~ (CASE allowed.decimals WHEN 0 THEN '^[0-9]{1,4}$' ELSE '^[0-9]{1,3}([.][0-9]{1,4})?$' END) THEN
      RAISE EXCEPTION 'Setting % is not allowed here', item.key USING ERRCODE = '23514'; END IF;
    IF (item.value #>> '{}')::numeric NOT BETWEEN allowed.min AND allowed.max THEN
      RAISE EXCEPTION 'Setting % is outside the limits of the requirements', item.key USING ERRCODE = '23514'; END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER firm_setting_checked BEFORE INSERT ON public."FirmSettingRevision"
  FOR EACH ROW EXECUTE FUNCTION public.check_firm_setting_revision();

CREATE FUNCTION public.keep_firm_setting_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN RAISE EXCEPTION 'An approved setting is never changed. Approve a new one'; END $$;
CREATE TRIGGER firm_setting_kept BEFORE UPDATE OR DELETE ON public."FirmSettingRevision"
  FOR EACH ROW EXECUTE FUNCTION public.keep_firm_setting_revision();
COMMIT;
