BEGIN;
-- Supply only the missing count. The monitor cannot inspect attempts or mail contents.
CREATE VIEW public.ambiguous_commercial_mail_count WITH (security_barrier = true) AS
SELECT count(*) AS unresolved
FROM public."CommercialNotification" n
WHERE n."deliveryState" IN ('QUEUED', 'REJECTED')
  AND (SELECT a.state = 'REJECTED' AND a.code ~ '^GRAPH_HTTP_[23][0-9]{2}$'
       FROM public."CommercialMailDeliveryAttempt" a
       WHERE a."firmId" = n."firmId" AND a."notificationId" = n.id
       ORDER BY a.sequence DESC LIMIT 1);

REVOKE ALL ON public.ambiguous_commercial_mail_count FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT SELECT ON public.ambiguous_commercial_mail_count TO auditsphere_worker;
  END IF;
END $$;
COMMIT;
