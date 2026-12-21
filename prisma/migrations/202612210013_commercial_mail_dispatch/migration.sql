-- The worker may inspect only the oldest eligible envelope. No direct notification,
-- document, directory or attempt privileges are needed for dispatch.
BEGIN;
CREATE FUNCTION public.next_commercial_mail() RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT n.id FROM public."CommercialNotification" n
  LEFT JOIN LATERAL (
    SELECT a.sequence, a.state FROM public."CommercialMailDeliveryAttempt" a
    WHERE a."firmId" = n."firmId" AND a."notificationId" = n.id
    ORDER BY a.sequence DESC LIMIT 1
  ) last_attempt ON true
  WHERE n."deliveryState" IN ('QUEUED', 'REJECTED')
    AND ((n."deliveryState" = 'QUEUED' AND last_attempt.sequence IS NULL)
     OR (last_attempt.state IN ('BLOCKED','REJECTED')
         AND EXISTS (SELECT FROM public."CommercialMailRearm" r
           WHERE r."firmId" = n."firmId" AND r."notificationId" = n.id AND r."afterSequence" = last_attempt.sequence)))
  ORDER BY n."createdAt", n.id LIMIT 1
$$;

CREATE TYPE public.commercial_mail_facts AS (
  mail jsonb, document jsonb, attachment bytea, authority jsonb
);

-- Invoker-only projection shared with the non-writing authority diagnostic.
-- Resolve the lead through the proposal and payment evidence through its own milestone.
CREATE FUNCTION public.commercial_mail_facts_for(p_id uuid, p_now timestamptz)
RETURNS SETOF public.commercial_mail_facts LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  envelope public."CommercialNotification"%ROWTYPE;
  purpose_name text;
  today date := (p_now AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT * INTO envelope FROM public."CommercialNotification" WHERE id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  purpose_name := CASE WHEN envelope.kind = 'PROPOSAL' THEN 'COMMERCIAL' ELSE 'FINANCE' END;
  -- Serialize revocation with the authorization transaction, including the primary fallback.
  PERFORM c.id FROM public."ClientContact" c
    WHERE c."firmId" = envelope."firmId" AND c."clientId" = envelope."practiceClientId"
      AND (c."clientPrimary" OR EXISTS (SELECT FROM public."ClientContactRouting" r
        WHERE r."clientContactId" = c.id AND r.purpose = purpose_name))
    ORDER BY c.id FOR SHARE;
  PERFORM r.id FROM public."ClientContactRouting" r
    WHERE r."firmId" = envelope."firmId" AND r."clientId" = envelope."practiceClientId" AND r.purpose = purpose_name
    ORDER BY r.id FOR SHARE;
  RETURN QUERY
  WITH contacts AS (
    SELECT c.id, c.email, c."clientPrimary" FROM public."ClientContact" c
    WHERE c."firmId" = envelope."firmId" AND c."clientId" = envelope."practiceClientId" AND c."isActive"
      AND (c."validFrom" IS NULL OR c."validFrom" <= p_now) AND (c."validTo" IS NULL OR c."validTo" >= p_now)
  )
  SELECT jsonb_build_object('id', envelope.id, 'firmId', envelope."firmId", 'kind', envelope.kind,
      'recipient', envelope.recipient, 'subject', envelope.subject, 'body', envelope.body,
      'documentId', envelope."documentId", 'offerSha256', envelope."offerSha256", 'proposalId', envelope."proposalId",
      'quotationVersionId', envelope."quotationVersionId", 'recipientAuthorityBasis', envelope."recipientAuthorityBasis",
      'recipientRoutingId', envelope."recipientRoutingId", 'recipientContactId', envelope."recipientContactId",
      'practiceClientId', envelope."practiceClientId", 'feeMilestoneId', envelope."feeMilestoneId", 'receiptId', envelope."receiptId"),
    jsonb_build_object('kind', d.kind, 'proposalId', d."proposalId", 'quotationVersionId', d."quotationVersionId",
      'feeMilestoneId', d."feeMilestoneId", 'receiptId', d."receiptId", 'fileName', d."fileName",
      'contentType', d."contentType", 'sha256Hex', d."sha256Hex"), d.bytes,
    jsonb_build_object('opportunityId', o.id, 'proposalClient', p."practiceClientId", 'opportunityClient', o."practiceClientId",
      'agreementClient', a."practiceClientId", 'leadEmail', l."contactEmail",
      'primary', (SELECT jsonb_build_object('id', c.id, 'email', c.email) FROM contacts c
                  WHERE c."clientPrimary" AND purpose_name = 'FINANCE' LIMIT 1),
      'routes', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'isPrimaryForPurpose', r."isPrimaryForPurpose",
                     'contact', jsonb_build_object('id', c.id, 'email', c.email))
                     ORDER BY r."isPrimaryForPurpose" DESC, r."createdAt" DESC, r.id)
        FROM public."ClientContactRouting" r JOIN contacts c ON c.id = r."clientContactId"
        WHERE r."firmId" = envelope."firmId" AND r."clientId" = envelope."practiceClientId" AND r.purpose = purpose_name
          AND r."revokedAt" IS NULL AND (r."effectiveFrom" IS NULL OR r."effectiveFrom" <= today)
          AND (r."effectiveTo" IS NULL OR r."effectiveTo" >= today)), '[]'::jsonb))
  FROM (SELECT envelope."firmId" AS firm) scope
  LEFT JOIN public."CommercialDocument" d ON d."firmId" = scope.firm AND d.id = envelope."documentId"
  LEFT JOIN public."FeeMilestone" m ON m."firmId" = scope.firm AND m.id = d."feeMilestoneId"
  LEFT JOIN public."EngagementFeeAgreement" a ON a."firmId" = scope.firm AND a.id = m."agreementId"
    AND a."proposalId" = d."proposalId" AND a."quotationVersionId" = d."quotationVersionId"
  LEFT JOIN public."OpportunityProposal" p ON p."firmId" = scope.firm
    AND p.id = CASE WHEN envelope.kind = 'PROPOSAL' THEN envelope."proposalId" ELSE a."proposalId" END
  LEFT JOIN public."Opportunity" o ON o."firmId" = scope.firm AND o.id = p."opportunityId"
  LEFT JOIN public."Lead" l ON l."firmId" = scope.firm AND l.id = o."leadId"
    AND (envelope."recipientAuthorityBasis" = 'PROSPECT_PRIMARY_CONTACT' OR envelope."recipientAuthorityBasis" IS NULL);
END;
$$;

CREATE FUNCTION public.lock_commercial_mail(p_id uuid)
RETURNS SETOF public.commercial_mail_facts LANGUAGE plpgsql SECURITY DEFINER STRICT
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_id IS DISTINCT FROM public.next_commercial_mail() THEN RETURN; END IF;
  PERFORM id FROM public."CommercialNotification" WHERE id = p_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR p_id IS DISTINCT FROM public.next_commercial_mail() THEN RETURN; END IF;
  RETURN QUERY SELECT * FROM public.commercial_mail_facts_for(p_id, statement_timestamp());
END;
$$;

-- The attempt trigger checks sequence, re-arm and DISPATCHED inside the same transaction.
CREATE FUNCTION public.start_commercial_mail(p_id uuid, p_attempt uuid, p_started timestamptz, p_refusal text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  firm uuid;
  seq integer;
BEGIN
  IF p_id IS NULL OR p_id IS DISTINCT FROM public.next_commercial_mail() THEN RETURN false; END IF;
  -- Clock skew must not extend the lease into the future.
  p_started := least(p_started, statement_timestamp());
  SELECT "firmId" INTO firm FROM public."CommercialNotification" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR p_id IS DISTINCT FROM public.next_commercial_mail() THEN RETURN false; END IF;
  SELECT coalesce(max(sequence), 0) + 1 INTO seq FROM public."CommercialMailDeliveryAttempt"
    WHERE "firmId" = firm AND "notificationId" = p_id;
  IF p_refusal IS NULL THEN
    UPDATE public."CommercialNotification" SET "deliveryState" = 'DISPATCHED' WHERE id = p_id;
  END IF;
  INSERT INTO public."CommercialMailDeliveryAttempt"
    (id, "firmId", "notificationId", sequence, state, code, "startedAt", "leaseExpiresAt", "completedAt")
    VALUES (p_attempt, firm, p_id, seq, CASE WHEN p_refusal IS NULL THEN 'STARTED' ELSE 'BLOCKED' END,
      p_refusal, p_started, p_started + CASE WHEN p_refusal IS NULL THEN interval '90 seconds' ELSE interval '1 millisecond' END,
      CASE WHEN p_refusal IS NOT NULL THEN p_started END);
  RETURN true;
END;
$$;

CREATE FUNCTION public.finish_commercial_mail(p_attempt uuid, p_state text, p_receipt text, p_code text, p_completed timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  firm uuid;
  notification uuid;
BEGIN
  IF p_state NOT IN ('ACCEPTED','REJECTED','UNKNOWN') THEN RETURN false; END IF;
  UPDATE public."CommercialMailDeliveryAttempt"
    SET state = p_state, "providerReceipt" = p_receipt, code = p_code, "completedAt" = p_completed
    WHERE id = p_attempt AND state = 'STARTED' RETURNING "firmId", "notificationId" INTO firm, notification;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public."CommercialNotification"
    SET "deliveryState" = CASE WHEN p_state = 'ACCEPTED' THEN 'PROVIDER_ACCEPTED' ELSE p_state END,
        "deliveredAt" = CASE WHEN p_state = 'ACCEPTED' THEN p_completed END
    WHERE id = notification AND "firmId" = firm AND "deliveryState" = 'DISPATCHED';
  IF NOT FOUND THEN RAISE EXCEPTION 'Commercial mail completion requires a dispatched notification'; END IF;
  RETURN true;
END;
$$;

-- FOR UPDATE requires update rights. Give the operator service only the exact row lock
-- used for the reviewed snapshot and the existing insert guard, never an outcome write.
CREATE FUNCTION public.lock_commercial_mail_review(p_firm uuid, p_id uuid)
RETURNS uuid LANGUAGE sql SECURITY DEFINER STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT id FROM public."CommercialNotification" WHERE "firmId" = p_firm AND id = p_id FOR UPDATE
$$;

CREATE OR REPLACE FUNCTION public.guard_commercial_mail_rearm() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
DECLARE latest RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Commercial mail re-arms are retained and immutable';
  END IF;
  PERFORM public.lock_commercial_mail_review(NEW."firmId", NEW."notificationId");
  SELECT a."sequence", a."state" INTO latest FROM public."CommercialMailDeliveryAttempt" a
    WHERE a."firmId" = NEW."firmId" AND a."notificationId" = NEW."notificationId"
    ORDER BY a."sequence" DESC LIMIT 1;
  IF latest IS NULL OR latest."sequence" <> NEW."afterSequence" OR latest."state" NOT IN ('BLOCKED', 'REJECTED') THEN
    RAISE EXCEPTION 'A re-arm follows the latest attempt only when it was refused';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."CommercialNotification" n WHERE n."firmId" = NEW."firmId" AND n."id" = NEW."notificationId"
       AND n."deliveryState" IN ('QUEUED', 'REJECTED')) THEN
    RAISE EXCEPTION 'Only queued or rejected commercial mail can be re-armed';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lock_commercial_mail_review(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commercial_mail_facts_for(uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.next_commercial_mail(), public.lock_commercial_mail(uuid),
  public.start_commercial_mail(uuid,uuid,timestamptz,text), public.finish_commercial_mail(uuid,text,text,text,timestamptz) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT EXECUTE ON FUNCTION public.lock_commercial_mail_review(uuid,uuid) TO auditsphere_api;
    GRANT SELECT ON public."CommercialMailDeliveryAttempt" TO auditsphere_api;
    GRANT SELECT, INSERT ON public."CommercialMailRearm" TO auditsphere_api;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT EXECUTE ON FUNCTION public.next_commercial_mail(), public.lock_commercial_mail(uuid),
      public.start_commercial_mail(uuid,uuid,timestamptz,text), public.finish_commercial_mail(uuid,text,text,text,timestamptz) TO auditsphere_worker;
  END IF;
END $$;
COMMIT;
