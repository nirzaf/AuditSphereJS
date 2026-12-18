-- Firm creation runs as the API role, which has no write access to firm safety state. The bootstrap trigger
-- runs as the migration owner so every new firm still gets its LOCAL_ONLY row without widening API rights.
CREATE OR REPLACE FUNCTION public.firm_operation_safety_bootstrap() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public."FirmOperationSafety" ("firmId") VALUES (NEW."id") ON CONFLICT ("firmId") DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.firm_operation_safety_bootstrap() FROM PUBLIC;
