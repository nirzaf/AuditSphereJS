-- The worker must know whether the frozen recipients of a queued message may still receive it, but it may not read
-- client contacts or their routing. It gets only the answer, for one message, with the rows locked against a revocation.
BEGIN;
CREATE FUNCTION public.outbound_recipients_current(p_message uuid, p_now timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STRICT SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  firm uuid;
  client uuid;
  recipients jsonb;
  today date := (p_now AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT e."firmId", e."clientId", m."recipientSnapshot" INTO firm, client, recipients
    FROM public."OutboundMessage" m JOIN public."Engagement" e ON e.id = m."engagementId" WHERE m.id = p_message;
  IF NOT FOUND OR jsonb_typeof(recipients) IS DISTINCT FROM 'array' OR recipients = '[]'::jsonb THEN RETURN false; END IF;
  PERFORM c.id FROM public."ClientContact" c
    WHERE c."firmId" = firm AND c."clientId" = client
      AND c.id::text IN (SELECT lower(s.value->>'contactId') FROM jsonb_array_elements(recipients) s)
    ORDER BY c.id FOR SHARE;
  PERFORM r.id FROM public."ClientContactRouting" r
    WHERE r."firmId" = firm AND r."clientId" = client
      AND r."clientContactId"::text IN (SELECT lower(s.value->>'contactId') FROM jsonb_array_elements(recipients) s)
    ORDER BY r.id FOR SHARE;
  -- These statements see a revocation that committed before the locks were granted.
  RETURN NOT EXISTS (
    SELECT FROM jsonb_array_elements(recipients) s
    LEFT JOIN (VALUES ('MD_GM', 'MANAGING_DIRECTOR', 'COMMERCIAL'), ('CFO_FD', 'CFO_FD', 'FINANCE'), ('AUDIT_LIAISON', 'AUDIT_LIAISON', 'AUDIT_FIELDWORK'))
      AS mapped(role, contact_role, purpose) ON mapped.role = s.value->>'role'
    WHERE NOT EXISTS (
      SELECT FROM public."ClientContact" c JOIN public."ClientContactRouting" r
        ON r."firmId" = c."firmId" AND r."clientId" = c."clientId" AND r."clientContactId" = c.id
      WHERE c."firmId" = firm AND c."clientId" = client AND c.id::text = lower(s.value->>'contactId')
        AND c."isActive" AND c.role = mapped.contact_role
        AND lower(btrim(c.email, E' \t\r\n')) = s.value->>'email'
        AND (c."validFrom" IS NULL OR c."validFrom" <= p_now) AND (c."validTo" IS NULL OR c."validTo" >= p_now)
        AND r.purpose = mapped.purpose AND r."revokedAt" IS NULL
        AND (r."effectiveFrom" IS NULL OR r."effectiveFrom" <= today) AND (r."effectiveTo" IS NULL OR r."effectiveTo" >= today)));
END;
$$;
REVOKE ALL ON FUNCTION public.outbound_recipients_current(uuid, timestamptz) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT EXECUTE ON FUNCTION public.outbound_recipients_current(uuid, timestamptz) TO auditsphere_worker;
  END IF;
END;
$$;
COMMIT;
