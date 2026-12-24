-- Registering or requesting an archive copy rechecks the activated library, and holds its setup records still while it
-- does. The API login may read those records but not change them, so it cannot lock them itself.
CREATE FUNCTION public.lock_m365_setup(p_firm uuid, p_draft uuid, p_connection uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STRICT SET search_path = pg_catalog, pg_temp AS $$
DECLARE held boolean;
BEGIN
  PERFORM 1 FROM public."M365SetupDraft" WHERE "firmId" = p_firm AND id = p_draft FOR UPDATE;
  held := FOUND;
  PERFORM 1 FROM public."M365ConnectionRevision" WHERE "firmId" = p_firm AND id = p_connection FOR UPDATE;
  RETURN held AND FOUND;
END $$;

REVOKE ALL ON FUNCTION public.lock_m365_setup(uuid, uuid, uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT EXECUTE ON FUNCTION public.lock_m365_setup(uuid, uuid, uuid) TO auditsphere_api;
  END IF;
END $$;
