-- Recovery still runs when sending is disabled. Expose only a count, never message data.
BEGIN;
CREATE FUNCTION public.expire_commercial_mail(p_cutoff timestamptz, p_limit integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER STRICT
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cutoff_time timestamptz := least(p_cutoff, statement_timestamp());
  attempt record;
  expired integer := 0;
BEGIN
  -- Lock in the same order as provider completion. Concurrent passes skip in-flight work.
  FOR attempt IN
    SELECT a.id, a."firmId", a."notificationId"
    FROM public."CommercialMailDeliveryAttempt" a
    WHERE a.state = 'STARTED' AND a."leaseExpiresAt" <= cutoff_time
    ORDER BY a."leaseExpiresAt", a.id
    LIMIT greatest(0, least(p_limit, 20)) FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public."CommercialMailDeliveryAttempt"
      SET state = 'UNKNOWN', code = 'COMMERCIAL_MAIL_OUTCOME_UNKNOWN', "completedAt" = cutoff_time
      WHERE id = attempt.id AND state = 'STARTED';
    UPDATE public."CommercialNotification"
      SET "deliveryState" = 'UNKNOWN'
      WHERE "firmId" = attempt."firmId" AND id = attempt."notificationId" AND "deliveryState" = 'DISPATCHED';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Commercial mail expiry requires a dispatched notification';
    END IF;
    expired := expired + 1;
  END LOOP;
  RETURN expired;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_commercial_mail(timestamptz, integer) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT EXECUTE ON FUNCTION public.expire_commercial_mail(timestamptz, integer) TO auditsphere_worker;
  END IF;
END $$;
COMMIT;
