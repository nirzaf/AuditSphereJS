-- Preserve historical attempts and re-arms. Exclude ambiguous submissions even
-- when a retry was already approved before the Graph adapter correction.
BEGIN;
CREATE OR REPLACE FUNCTION public.next_commercial_mail() RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT n.id FROM public."CommercialNotification" n
  LEFT JOIN LATERAL (
    SELECT a.sequence, a.state, a.code FROM public."CommercialMailDeliveryAttempt" a
    WHERE a."firmId" = n."firmId" AND a."notificationId" = n.id
    ORDER BY a.sequence DESC LIMIT 1
  ) last_attempt ON true
  WHERE n."deliveryState" IN ('QUEUED', 'REJECTED')
    AND ((n."deliveryState" = 'QUEUED' AND last_attempt.sequence IS NULL)
     OR (last_attempt.state IN ('BLOCKED','REJECTED')
         AND NOT (last_attempt.state = 'REJECTED' AND COALESCE(last_attempt.code, '') ~ '^GRAPH_HTTP_[23][0-9]{2}$')
         AND EXISTS (SELECT FROM public."CommercialMailRearm" r
           WHERE r."firmId" = n."firmId" AND r."notificationId" = n.id AND r."afterSequence" = last_attempt.sequence)))
  ORDER BY n."createdAt", n.id LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.guard_commercial_mail_rearm() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
DECLARE latest RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Commercial mail re-arms are retained and immutable';
  END IF;
  PERFORM public.lock_commercial_mail_review(NEW."firmId", NEW."notificationId");
  SELECT a."sequence", a."state", a.code INTO latest FROM public."CommercialMailDeliveryAttempt" a
    WHERE a."firmId" = NEW."firmId" AND a."notificationId" = NEW."notificationId"
    ORDER BY a."sequence" DESC LIMIT 1;
  IF latest IS NULL OR latest."sequence" <> NEW."afterSequence" OR latest."state" NOT IN ('BLOCKED', 'REJECTED')
     OR (latest.state = 'REJECTED' AND latest.code ~ '^GRAPH_HTTP_[23][0-9]{2}$') THEN
    RAISE EXCEPTION 'A re-arm follows the latest attempt only when it was refused';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."CommercialNotification" n WHERE n."firmId" = NEW."firmId" AND n."id" = NEW."notificationId"
       AND n."deliveryState" IN ('QUEUED', 'REJECTED')) THEN
    RAISE EXCEPTION 'Only queued or rejected commercial mail can be re-armed';
  END IF;
  RETURN NEW;
END;
$$;
COMMIT;
