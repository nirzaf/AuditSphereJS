BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
 'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
 'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
 'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
 'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
 'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
 'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION',
 'JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW',
 'NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT',
 'NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE',
 'NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT',
 'NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE','NATIVE_OPEN_ITEM_READ','NATIVE_FINDING_RESPOND',
 'NATIVE_FINDING_DESIGNATE','NATIVE_POPULATION_REGISTER','NATIVE_CONFIRMATION_PREPARE','NATIVE_CONFIRMATION_APPROVE',
 'NATIVE_CONFIRMATION_CRITICALITY','NATIVE_PHYSICAL_CUSTODY','NATIVE_PRACTICE_FORECAST_READ','NATIVE_CREDIT_SUBMIT','NATIVE_CREDIT_REVIEW',
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH'
));
CREATE TABLE "NativeSharedPbcEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL,"engagementVersion" integer NOT NULL,"inputGeneration" bigint NOT NULL,
 action varchar(12) NOT NULL CHECK(action IN ('PROPOSE','PUBLISH','MORE_FILES','REPLY')),
 "proposalId" uuid NOT NULL,"pbcRequestId" uuid,"publishedProposalId" uuid UNIQUE,
 "conversationRevision" bigint,"communicationId" uuid UNIQUE,
 "recipientMembershipId" uuid NOT NULL REFERENCES "PortalMembership"(id) ON DELETE RESTRICT,
 "recipientMembershipVersion" integer NOT NULL,
 "recipientUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
 "reviewerUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "termsReceiptId" uuid NOT NULL REFERENCES "NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
 "termsDigest" char(64) NOT NULL,
 "actorKind" varchar(6) NOT NULL CHECK("actorKind" IN ('STAFF','CLIENT')),
 "actorUserId" uuid NOT NULL,"actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL,
 "requestId" uuid NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 fields jsonb NOT NULL,"bodySha256" char(64),"requestSnapshot" jsonb NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_sh_pbc_scope_key UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_sh_pbc_actor_key UNIQUE("firmId","actorKind","actorUserId","requestId"),
 CONSTRAINT native_sh_pbc_seq_key UNIQUE("firmId","clientId","engagementId","pbcRequestId","conversationRevision"),
 CONSTRAINT native_sh_pbc_activation_fk FOREIGN KEY("firmId","clientId","engagementId","activationId")
   REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT native_sh_pbc_proposal_fk FOREIGN KEY("firmId","clientId","engagementId","proposalId")
   REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT native_sh_pbc_request_fk FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId")
   REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE INDEX native_sh_pbc_portal_queue_idx ON "NativeSharedPbcEvent"("firmId","clientId","engagementId","recipientMembershipId",action);
CREATE TABLE "NativeParkedPbcNotification" (
 "eventId" uuid PRIMARY KEY,"pbcRequestId" uuid NOT NULL,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "recipientMembershipId" uuid NOT NULL REFERENCES "PortalMembership"(id) ON DELETE RESTRICT,
 channel varchar(5) NOT NULL DEFAULT 'EMAIL' CHECK(channel='EMAIL'),
 state varchar(6) NOT NULL DEFAULT 'QUEUED' CHECK(state='QUEUED'),
 "dispatchEnabled" boolean NOT NULL DEFAULT false CHECK(NOT "dispatchEnabled"),
 "createdAt" timestamptz(6) NOT NULL,
 FOREIGN KEY("firmId","clientId","engagementId","eventId") REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId") REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

CREATE FUNCTION public.native_shared_pbc_context(f uuid,c uuid,g uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb;
BEGIN
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) AND status='ACTIVE' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PBC client is not currently active' USING ERRCODE='42501'; END IF;
 SELECT jsonb_build_object('activationId',a.id,'engagementVersion',e.version,'inputGeneration',cl."inputGeneration"::text,
    'periodStart',e."periodStart"::text,'periodEnd',e."periodEnd"::text,'serviceRoute',e."serviceRoute")
 INTO ctx FROM public."Engagement" e
 JOIN public."Client" cl ON (cl."firmId",cl.id)=(f,c)
 JOIN public."EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(f,c,g)
 JOIN public."ClientPortalIntent" i ON (i."firmId",i."clientId",i."activatedEngagementId")=(f,c,g)
 WHERE (e."firmId",e."clientId",e.id)=(f,c,g)
  AND e."serviceRoute"='FinancialStatementAudit' AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
  AND a."resultGeneration"<=e.version AND i.state='READY_TO_INVITE'
  AND e."periodStart" IS NOT NULL AND e."periodEnd" IS NOT NULL
 FOR UPDATE OF e;
 IF ctx IS NULL OR EXISTS(SELECT 1 FROM public."EngagementHold" x WHERE
  (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x."releasedAt" IS NULL)
  THEN RAISE EXCEPTION 'PBC requires the current active unheld audit scope' USING ERRCODE='23514'; END IF;
 RETURN ctx;
END $$;

CREATE FUNCTION public.native_shared_pbc_staff(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,publish boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p text; role_name text; expected text[]; now_at timestamptz:=clock_timestamp();
BEGIN
 SELECT a.role INTO role_name FROM public."User" a JOIN public."Membership" m ON m."userId"=a.id
  WHERE a.id=u AND a.active AND a.role=m.role AND (m."firmId",m."clientId",m."engagementId")=(f,c,g)
    AND ((publish AND m.role IN ('REVIEWER','APPROVER')) OR (NOT publish AND m.role='PREPARER'))
  FOR SHARE OF a,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Scoped PBC staff role is required' USING ERRCODE='42501'; END IF;
 IF s IS NOT NULL THEN
  PERFORM ss.id FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u)
   AND ss."revokedAt" IS NULL AND ss."expiresAt">now_at
   AND e=coalesce((SELECT floor(extract(epoch FROM (max(r."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
      FROM public."IdentitySessionRevocation" r WHERE r."userId"=u),0)
   AND NOT EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" r WHERE r."userId"=u AND r."revokedBefore">ss."createdAt")
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current PBC staff session is required' USING ERRCODE='42501'; END IF;
 END IF;
 expected:=ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE'];
 IF publish THEN expected:=expected||ARRAY['REVIEW_RESOLVE','NATIVE_PBC_PUBLISH']; END IF;
 FOREACH p IN ARRAY expected LOOP
  PERFORM a.id FROM public."RoleGrant" a WHERE a."firmId"=f AND a."userId"=u AND a.capability=p
   AND (a."clientId"=c OR (a."clientId" IS NULL AND a."engagementId" IS NULL))
   AND (a."engagementId"=g OR a."engagementId" IS NULL)
   AND a."revokedAt" IS NULL AND a."grantedAt"<=now_at AND (a."expiresAt" IS NULL OR a."expiresAt">now_at)
   ORDER BY a.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current PBC role grants are required' USING ERRCODE='42501'; END IF;
 END LOOP;
END $$;
CREATE FUNCTION public.native_shared_pbc_participant(f uuid,c uuid,g uuid,u uuid,s uuid,w uuid,r uuid,d text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativeSharedPbcEvent"%ROWTYPE; ctx jsonb;
BEGIN
 ctx:=public.native_shared_pbc_context(f,c,g);
 SELECT * INTO p FROM public."NativeSharedPbcEvent" x
  WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."recipientUserId",x."termsReceiptId",x."termsDigest")=(f,c,g,w,u,r,d)
    AND x.action='PUBLISH';
 IF NOT FOUND OR s IS NULL THEN RAISE EXCEPTION 'Exact shared request participant is required' USING ERRCODE='42501'; END IF;
 IF public.native_portal_journal_member(f,c,g,p."recipientMembershipId",r,d,u,s) IS DISTINCT FROM p."recipientMembershipVersion"
   OR p."activationId"::text IS DISTINCT FROM ctx->>'activationId'
  THEN RAISE EXCEPTION 'Shared request is not available to the current exact participant' USING ERRCODE='42501'; END IF;
 RETURN ctx;
END $$;

CREATE FUNCTION public.native_shared_pbc_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,a text,t uuid,q uuid,
 r uuid,d text,input jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; p public."NativeSharedPbcEvent"%ROWTYPE; m uuid; client_u uuid; review_u uuid; mv integer;
 fields jsonb; b text; due_date date; seq bigint; expected_conversation text; basis text; body_hash text; snapshot jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed'
  THEN RAISE EXCEPTION 'PBC commands need current read committed scope' USING ERRCODE='40001'; END IF;
 IF q IS NULL OR q='00000000-0000-0000-0000-000000000000' OR s IS NULL OR u IS NULL OR a IS NULL
  OR a NOT IN ('PROPOSE','PUBLISH','MORE_FILES','REPLY') OR jsonb_typeof(input) IS DISTINCT FROM 'object'
  OR octet_length(input::text)>22000 OR d IS NULL OR d!~'^[a-f0-9]{64}$' OR r IS NULL
  THEN RAISE EXCEPTION 'Invalid reviewed text request' USING ERRCODE='22023'; END IF;
 ctx:=public.native_shared_pbc_context(f,c,g);
 IF a<>'REPLY' THEN PERFORM public.native_shared_pbc_staff(f,c,g,u,s,e,a<>'PROPOSE'); END IF;
 IF a IN ('PROPOSE','PUBLISH') THEN
  IF input-ARRAY['description','clientOwnerId','membershipId','reviewerId','dueDate','requestedFormat']<>'{}'::jsonb
   OR jsonb_typeof(input->'description') IS DISTINCT FROM 'string' OR jsonb_typeof(input->'clientOwnerId') IS DISTINCT FROM 'string'
   OR jsonb_typeof(input->'membershipId') IS DISTINCT FROM 'string' OR jsonb_typeof(input->'reviewerId') IS DISTINCT FROM 'string'
   OR jsonb_typeof(input->'dueDate') IS DISTINCT FROM 'string' OR coalesce(jsonb_typeof(input->'requestedFormat'),'null') NOT IN ('string','null')
   OR (input->>'dueDate')!~'^\d{4}-\d{2}-\d{2}$'
   OR length(input->>'description') NOT BETWEEN 1 AND 4000 OR btrim(input->>'description')<>input->>'description'
   OR (input->>'requestedFormat' IS NOT NULL AND
      (length(input->>'requestedFormat') NOT BETWEEN 1 AND 100 OR btrim(input->>'requestedFormat')<>input->>'requestedFormat'))
   THEN RAISE EXCEPTION 'Invalid typed client request metadata' USING ERRCODE='22023'; END IF;
  m:=(input->>'membershipId')::uuid; client_u:=(input->>'clientOwnerId')::uuid; review_u:=(input->>'reviewerId')::uuid;
  due_date:=(input->>'dueDate')::date;
  IF due_date::text IS DISTINCT FROM input->>'dueDate' OR due_date<(clock_timestamp() AT TIME ZONE 'UTC')::date
   THEN RAISE EXCEPTION 'Current valid PBC due date required' USING ERRCODE='22023'; END IF;
  mv:=public.native_portal_journal_member(f,c,g,m,r,d,NULL,NULL);
  IF NOT EXISTS(SELECT 1 FROM public."PortalMembership" x WHERE x.id=m AND x."portalUserId"=client_u)
   THEN RAISE EXCEPTION 'Selected client identity does not match consent' USING ERRCODE='42501'; END IF;
  fields:=jsonb_build_object('description',input->>'description','clientOwnerId',client_u,'membershipId',m,'reviewerId',review_u,
     'dueDate',due_date::text,'requestedFormat',input->>'requestedFormat');
  IF a='PROPOSE' THEN
   IF t IS NOT NULL OR u=review_u THEN RAISE EXCEPTION 'Distinct reviewer must be selected' USING ERRCODE='42501'; END IF;
   PERFORM public.native_shared_pbc_staff(f,c,g,review_u,NULL,NULL,true);
   snapshot:=jsonb_build_object('area','Client documents','objective',fields->>'description','instructions',fields->>'description',
      'requestedFormat',fields->>'requestedFormat','dueDate',due_date::text,'periodStart',ctx->>'periodStart','periodEnd',ctx->>'periodEnd');
  ELSE
   SELECT * INTO p FROM public."NativeSharedPbcEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,t)
    AND x.action='PROPOSE' AND x."reviewerUserId"=u AND x."actorUserId"<>u;
   IF NOT FOUND OR review_u<>u THEN RAISE EXCEPTION 'The exact named independent reviewer is required' USING ERRCODE='42501'; END IF;
   PERFORM public.native_shared_pbc_staff(f,c,g,p."actorUserId",p."actorSessionId",p."actorEpoch",false);
   IF (p."recipientMembershipId",p."recipientMembershipVersion",p."recipientUserId",p."termsReceiptId",p."termsDigest"::text,
       p."activationId"::text,p."engagementVersion",p."inputGeneration"::text,p.fields)
      IS DISTINCT FROM (m,mv,client_u,r,d,ctx->>'activationId',(ctx->>'engagementVersion')::int,ctx->>'inputGeneration',fields)
    THEN RAISE EXCEPTION 'The exact reviewed request selection is stale' USING ERRCODE='40001'; END IF;
   IF EXISTS(SELECT 1 FROM public."NativeSharedPbcEvent" x WHERE x."publishedProposalId"=p.id)
    THEN RAISE EXCEPTION 'This proposal already has an immutable publication' USING ERRCODE='23514'; END IF;
   snapshot:=p."requestSnapshot";seq:=0;
  END IF;
 ELSE
  IF input-ARRAY['body','expectedConversationRevision']<>'{}'::jsonb
   OR jsonb_typeof(input->'body') IS DISTINCT FROM 'string' OR jsonb_typeof(input->'expectedConversationRevision') IS DISTINCT FROM 'string'
   THEN RAISE EXCEPTION 'Invalid reviewed PBC conversation body' USING ERRCODE='22023'; END IF;
  b:=input->>'body'; expected_conversation:=input->>'expectedConversationRevision';
  IF b<>btrim(b) OR length(b) NOT BETWEEN 1 AND (CASE WHEN a='REPLY' THEN 4000 ELSE 3000 END)
   OR expected_conversation!~'^(0|[1-9][0-9]{0,3})$'
   THEN RAISE EXCEPTION 'Invalid bounded conversation input' USING ERRCODE='22023'; END IF;
  SELECT * INTO p FROM public."NativeSharedPbcEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,t)
   AND x.action='PUBLISH';
  IF NOT FOUND OR (p."termsReceiptId",p."termsDigest"::text,p."activationId"::text) IS DISTINCT FROM (r,d,ctx->>'activationId')
   OR (a='MORE_FILES' AND u IS DISTINCT FROM p."reviewerUserId") OR (a='REPLY' AND u IS DISTINCT FROM p."recipientUserId")
   THEN RAISE EXCEPTION 'Exact current request actor unavailable' USING ERRCODE='42501'; END IF;
  m:=p."recipientMembershipId"; client_u:=p."recipientUserId"; review_u:=p."reviewerUserId";
  mv:=public.native_portal_journal_member(f,c,g,m,r,d,CASE WHEN a='REPLY' THEN u END,CASE WHEN a='REPLY' THEN s END);
  IF mv IS DISTINCT FROM p."recipientMembershipVersion" THEN RAISE EXCEPTION 'Shared request membership changed' USING ERRCODE='42501'; END IF;
  SELECT max(x."conversationRevision") INTO seq FROM public."NativeSharedPbcEvent" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."pbcRequestId")=(f,c,g,p.id);
  IF seq IS NULL OR seq::text IS DISTINCT FROM expected_conversation THEN RAISE EXCEPTION 'Conversation revision changed' USING ERRCODE='40001'; END IF;
  IF seq>=9999 THEN RAISE EXCEPTION 'Text-only conversation limit reached' USING ERRCODE='23514'; END IF;
  seq:=seq+1; fields:=jsonb_build_object('body',b,'expectedConversationRevision',expected_conversation);
  body_hash:=encode(public.digest(convert_to(b,'UTF8'),'sha256'),'hex');
  snapshot:=p."requestSnapshot";
 END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('native-text-pbc-v1',f,c,g,ctx,u,s,e,a,t,p.id,m,mv,client_u,review_u,r,d,seq,snapshot));
 RETURN jsonb_build_object('requestId',q,'action',a,'reviewBasis',basis,
   'requestHash',public.native_manual_procedure_hash(jsonb_build_array(basis,q,fields)),
   'fields',fields,'canProceed',true,'blockers','[]'::jsonb,'__retained',jsonb_build_object(
    'context',ctx,'proposalId',coalesce(p."proposalId",p.id),'pbcRequestId',CASE WHEN a IN ('MORE_FILES','REPLY') THEN p.id END,
    'membershipId',m,'membershipVersion',mv,'clientOwnerId',client_u,'reviewerId',review_u,
    'conversationRevision',seq,'requestSnapshot',snapshot,'bodySha256',body_hash));
END $$;
CREATE FUNCTION public.native_shared_pbc_insert_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE pub jsonb; retained jsonb;
BEGIN
 IF NOT NEW.reviewed OR (NEW.action='REPLY' AND NEW."actorEpoch"<>0) THEN
  RAISE EXCEPTION 'Exact affirmative review is required' USING ERRCODE='22023';
 END IF;
 pub:=public.native_shared_pbc_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
  NEW."actorEpoch",NEW.action,CASE WHEN NEW.action='PUBLISH' THEN NEW."proposalId" WHEN NEW.action IN ('MORE_FILES','REPLY') THEN NEW."pbcRequestId" END,
  NEW."requestId",NEW."termsReceiptId",NEW."termsDigest",NEW.fields);
 IF NEW."reviewBasis" IS DISTINCT FROM pub->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM pub->>'requestHash' THEN
  RAISE EXCEPTION 'Reviewed text only request no longer matches' USING ERRCODE='40001';
 END IF;
 retained:=pub->'__retained';
 NEW.fields:=pub->'fields';
 NEW."proposalId":=CASE WHEN NEW.action='PROPOSE' THEN NEW.id ELSE (retained->>'proposalId')::uuid END;
 NEW."pbcRequestId":=CASE WHEN NEW.action='PUBLISH' THEN NEW.id ELSE (retained->>'pbcRequestId')::uuid END;
 NEW."publishedProposalId":=CASE WHEN NEW.action='PUBLISH' THEN NEW."proposalId" END;
 NEW."activationId":=(retained->'context'->>'activationId')::uuid;
 NEW."engagementVersion":=(retained->'context'->>'engagementVersion')::int;
 NEW."inputGeneration":=(retained->'context'->>'inputGeneration')::bigint;
 NEW."recipientMembershipId":=(retained->>'membershipId')::uuid;
 NEW."recipientMembershipVersion":=(retained->>'membershipVersion')::int;
 NEW."recipientUserId":=(retained->>'clientOwnerId')::uuid;
 NEW."reviewerUserId":=(retained->>'reviewerId')::uuid;
 NEW."conversationRevision":=(retained->>'conversationRevision')::bigint;
 NEW."communicationId":=CASE WHEN NEW.action IN ('MORE_FILES','REPLY') THEN gen_random_uuid() END;
 NEW."actorKind":=CASE WHEN NEW.action='REPLY' THEN 'CLIENT' ELSE 'STAFF' END;
 NEW."bodySha256":=retained->>'bodySha256';
 NEW."requestSnapshot":=retained->'requestSnapshot';
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;
CREATE FUNCTION public.native_shared_pbc_retain_parked_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.action IN ('PUBLISH','MORE_FILES') THEN
  INSERT INTO public."NativeParkedPbcNotification"("eventId","pbcRequestId","firmId","clientId","engagementId",
   "recipientMembershipId","createdAt")
  VALUES (NEW.id,NEW."pbcRequestId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."recipientMembershipId",NEW."createdAt");
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER native_shared_pbc_reviewed_insert BEFORE INSERT ON "NativeSharedPbcEvent"
 FOR EACH ROW EXECUTE FUNCTION public.native_shared_pbc_insert_guard();
CREATE TRIGGER native_shared_pbc_retain_parked AFTER INSERT ON "NativeSharedPbcEvent"
 FOR EACH ROW EXECUTE FUNCTION public.native_shared_pbc_retain_parked_notification();
CREATE TRIGGER native_shared_pbc_event_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSharedPbcEvent"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER native_shared_pbc_notification_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeParkedPbcNotification"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
REVOKE ALL ON FUNCTION public.native_shared_pbc_context(uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_shared_pbc_staff(uuid,uuid,uuid,uuid,uuid,bigint,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_shared_pbc_participant(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_shared_pbc_preview(uuid,uuid,uuid,uuid,uuid,bigint,text,uuid,uuid,uuid,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_shared_pbc_insert_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_shared_pbc_retain_parked_notification() FROM PUBLIC;
COMMIT;
