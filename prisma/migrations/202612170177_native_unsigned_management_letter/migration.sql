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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW','NATIVE_MANAGEMENT_LETTER_PREPARE','NATIVE_MANAGEMENT_LETTER_SHARE'
));
CREATE TABLE "NativeManagementLetterDraft" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 version int NOT NULL DEFAULT 0, reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[a-f0-9]{64}$'),"requestHash" char(64) NOT NULL CHECK("requestHash"~'^[a-f0-9]{64}$'),
 "sourceDigest" char(64) NOT NULL DEFAULT '',"sourceModel" jsonb NOT NULL DEFAULT '{}',
 content bytea NOT NULL,sha256 char(64) NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),"byteCount" int NOT NULL DEFAULT 0,
 "fileName" varchar(130) NOT NULL DEFAULT '',"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_letter_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_letter_version UNIQUE("firmId","clientId","engagementId",version),
 CONSTRAINT native_letter_source UNIQUE("firmId","clientId","engagementId","sourceDigest"),
 CONSTRAINT native_letter_actor_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_letter_activation_fk FOREIGN KEY("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK(version BETWEEN 1 AND 100 AND "sourceDigest"~'^[a-f0-9]{64}$'),
 CHECK("byteCount"=octet_length(content) AND "byteCount" BETWEEN 256 AND 2097152)
);
CREATE TABLE "NativeManagementLetterDisclosure" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "draftId" uuid NOT NULL,"reviewId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 action varchar(8) NOT NULL CHECK(action IN ('SHARE','WITHDRAW')),reason varchar(2000),
 "membershipId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "PortalMembership"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "membershipVersion" int NOT NULL DEFAULT 0,
 "recipientUserId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "PortalUser"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "consentReceiptId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT ON UPDATE NO ACTION,
 "termsDigest" char(64) NOT NULL DEFAULT '',
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[a-f0-9]{64}$'),
 "requestHash" char(64) NOT NULL CHECK("requestHash"~'^[a-f0-9]{64}$'),"contentSha256" char(64) NOT NULL DEFAULT '',
 "receiptJson" jsonb NOT NULL DEFAULT '{}',"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_letter_disclosure_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_letter_disclosure_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_letter_disclosure_draft FOREIGN KEY("firmId","clientId","engagementId","draftId")
  REFERENCES "NativeManagementLetterDraft"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_letter_disclosure_origin FOREIGN KEY("firmId","clientId","engagementId","reviewId")
  REFERENCES "NativeManagementLetterDisclosure"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK((action='SHARE' AND "reviewId"=id AND reason IS NULL) OR (action='WITHDRAW' AND "reviewId"<>id AND reason IS NOT NULL)),
 CHECK("membershipVersion">0 AND "termsDigest"~'^[a-f0-9]{64}$' AND "contentSha256"~'^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX native_letter_share_once ON "NativeManagementLetterDisclosure"("draftId") WHERE action='SHARE';
CREATE UNIQUE INDEX native_letter_withdraw_once ON "NativeManagementLetterDisclosure"("reviewId") WHERE action='WITHDRAW';
CREATE INDEX native_letter_disclosure_recipient ON "NativeManagementLetterDisclosure"("firmId","clientId","engagementId","membershipId",action);

CREATE FUNCTION native_management_letter_staff(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,a text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE grade jsonb; scope jsonb; role_name text; ss timestamp; epoch bigint; perm text; req text[]; t timestamp;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR a IS NULL OR a NOT IN ('DRAFT','SHARE','WITHDRAW','RESOLVE')
 THEN RAISE EXCEPTION 'A current locked management letter context is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Letter scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Letter scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Letter scope denied' USING ERRCODE='42501'; END IF;
 role_name:=CASE WHEN a='DRAFT' THEN 'PREPARER' ELSE 'APPROVER' END;
 PERFORM id FROM public."User" x WHERE x.id=u AND x.active AND x.role=role_name FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Letter staff authority denied' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" x WHERE (x."firmId",x."clientId",x."engagementId",x."userId",x.role)=(f,c,g,u,role_name) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Letter staff scope denied' USING ERRCODE='42501'; END IF;
 SELECT x."createdAt" INTO ss FROM public."StaffSession" x WHERE (x.id,x."userId")=(s,u)
  AND x."revokedAt" IS NULL AND x."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
 SELECT coalesce(floor(extract(epoch FROM(max(x."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint,0) INTO epoch
  FROM public."IdentitySessionRevocation" x WHERE x."userId"=u;
 IF ss IS NULL OR epoch IS DISTINCT FROM e OR EXISTS(SELECT FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND x."revokedBefore">ss)
 THEN RAISE EXCEPTION 'Current staff session required' USING ERRCODE='42501'; END IF;
 IF a<>'DRAFT' THEN
  grade:=public.native_difference_grade_locked(f,c,g,u);
  IF grade IS NULL OR (grade->>'rank')::int<3 THEN RAISE EXCEPTION 'Current Manager grade required' USING ERRCODE='42501'; END IF;
 END IF;
 req:=CASE WHEN a='DRAFT' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_MANAGEMENT_LETTER_PREPARE']
 ELSE ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_MANAGEMENT_LETTER_SHARE'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY req LOOP
  PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL)) AND (x."engagementId" IS NULL OR x."engagementId"=g)
    AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) ORDER BY id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Letter capability denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF a<>'WITHDRAW' THEN scope:=public.native_shared_pbc_context(f,c,g); END IF;
 RETURN jsonb_build_object('context',scope,'grade',grade);
END $$;

CREATE FUNCTION native_management_letter_model(f uuid,c uuid,g uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE act uuid; gen bigint; ev int; yr date; client_name text; firm_name text; rows jsonb; count_rows int; bad int; proof jsonb;
BEGIN
 SELECT a.id,cl."inputGeneration",e.version,e."periodEnd",coalesce(nullif(cl."legalName",''),cl.name) INTO act,gen,ev,yr,client_name
  FROM public."Engagement" e JOIN public."Client" cl ON (cl."firmId",cl.id)=(f,c)
  JOIN public."EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(f,c,g)
  JOIN public."ClientPortalIntent" pi ON (pi."firmId",pi."clientId",pi."activatedEngagementId")=(f,c,g)
  WHERE (e."firmId",e."clientId",e.id)=(f,c,g) AND cl.status='ACTIVE' AND e."serviceRoute"='FinancialStatementAudit'
    AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW') AND pi.state='READY_TO_INVITE'
    AND e."periodEnd" IS NOT NULL AND NOT EXISTS(SELECT FROM public."EngagementHold" h WHERE
     (h."firmId",h."clientId",h."engagementId")=(f,c,g) AND h."releasedAt" IS NULL);
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT p."legalName" INTO firm_name FROM public."FirmCommercialProfile" p WHERE p."firmId"=f ORDER BY p.version DESC LIMIT 1;
 IF nullif(btrim(firm_name),'') IS NULL OR nullif(btrim(client_name),'') IS NULL THEN RETURN NULL; END IF;
 WITH named AS (
 SELECT n.id,n."actorId" AS origin_actor,n."activationId",latest."after" AS data,latest."resultRevision",latest."inputGeneration",latest."engagementVersion",latest."requestHash",
  d.id AS designation_id,d."actorId" AS designation_actor,d."requestHash" AS designation_hash,d."inputGeneration" AS designation_generation,
  d."engagementVersion" AS designation_version
 FROM public."NativeAuditFinding" n
 JOIN LATERAL (SELECT * FROM public."NativeAuditFindingAmendment" x
   WHERE (x."firmId",x."clientId",x."engagementId",x."findingId",x."activationId")=(f,c,g,n.id,n."activationId")
   ORDER BY x."resultRevision" DESC LIMIT 1) latest ON true
 LEFT JOIN LATERAL (SELECT * FROM public."NativeAuditFindingAmendment" x
   WHERE (x."firmId",x."clientId",x."engagementId",x."findingId",x."activationId",x.action)=(f,c,g,n.id,n."activationId",'DESIGNATE_MANAGEMENT_LETTER')
   AND x.reviewed ORDER BY x."resultRevision" DESC LIMIT 1) d ON true
 WHERE (n."firmId",n."clientId",n."engagementId")=(f,c,g) AND latest."after"->>'letterDesignatedAt' IS NOT NULL
 )
 SELECT count(*)::int, count(*) FILTER(WHERE "activationId"<>act OR "inputGeneration"<>gen OR "engagementVersion"<>ev
   OR designation_generation IS DISTINCT FROM gen OR designation_version IS DISTINCT FROM ev OR designation_id IS NULL
   OR designation_actor=origin_actor OR data->>'letterDesignatedByUserId' IS DISTINCT FROM designation_actor::text
   OR nullif(btrim(data->>'impactDescription'),'') IS NULL OR nullif(btrim(data->>'letterRecommendation'),'') IS NULL),
   jsonb_agg(jsonb_build_object('findingId',id,'revision',"resultRevision"::text,'designationId',designation_id,
     'findingHash',"requestHash",'designationHash',designation_hash,'findingType',data->'findingType','impact',data->'impactDescription',
     'recommendation',data->'letterRecommendation','managementResponse',data->'managementResponse') ORDER BY id)
 INTO count_rows,bad,rows FROM named;
 IF count_rows NOT BETWEEN 1 AND 50 OR bad<>0 OR octet_length(rows::text)>180000 THEN RETURN NULL; END IF;
 proof:=jsonb_build_object('activationId',act,'inputGeneration',gen::text,'engagementVersion',ev,'periodEnd',yr::text,
   'firmName',firm_name,'clientName',client_name,'findings',rows);
 RETURN proof||jsonb_build_object('sourceDigest',public.native_manual_procedure_hash(proof));
END $$;

CREATE FUNCTION native_management_letter_draft_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; model jsonb; ver int; basis text; dt text;
BEGIN
 ctx:=public.native_management_letter_staff(f,c,g,u,s,e,'DRAFT');
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' THEN RAISE EXCEPTION 'Invalid letter request' USING ERRCODE='22023'; END IF;
 model:=public.native_management_letter_model(f,c,g);
 IF model IS NULL THEN RAISE EXCEPTION 'Current independently designated findings required' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT FROM public."NativeManagementLetterDraft" x WHERE (x."firmId",x."clientId",x."engagementId",x."sourceDigest")=(f,c,g,model->>'sourceDigest'))
  THEN RAISE EXCEPTION 'This exact cohort already has a draft' USING ERRCODE='40001'; END IF;
 SELECT coalesce(max(x.version),0)+1 INTO ver FROM public."NativeManagementLetterDraft" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g);
 IF ver>100 THEN RAISE EXCEPTION 'Management letter history limit reached' USING ERRCODE='23514'; END IF;
 dt:=(clock_timestamp() AT TIME ZONE 'UTC')::date::text;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('management-letter-draft-v1',f,c,g,u,s,e,r,ctx,model,ver,dt));
 RETURN jsonb_build_object('nativeUnsignedManagementLetterOnly',true,'action','DRAFT','engagementId',g,'requestId',r,'deliverableId',r,
  'kind','MANAGEMENT_LETTER','version',ver::text,'artifactDate',dt,'reviewBasis',basis,'model',model,
  'fileName','management-letter-'||r::text||'-v'||ver::text||'.docx','canProceed',true);
END $$;

CREATE FUNCTION native_management_letter_draft_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_management_letter_draft_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",NEW."actorEpoch",NEW."requestId");
 NEW."byteCount":=octet_length(NEW.content);
 IF NEW.id<>NEW."requestId" OR NOT NEW.reviewed OR NEW."byteCount" NOT BETWEEN 256 AND 2097152
  OR substring(NEW.content from 1 for 4)<>decode('504b0304','hex') OR NEW.sha256 IS DISTINCT FROM encode(sha256(NEW.content),'hex')
  OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis'
  OR NEW."requestHash" IS DISTINCT FROM public.native_manual_procedure_hash(jsonb_build_array('management-letter-bytes-v1',p->>'reviewBasis',NEW.sha256::text,NEW."byteCount"))
 THEN RAISE EXCEPTION 'Exact unsigned draft bytes or review changed' USING ERRCODE='40001'; END IF;
 NEW.version:=(p->>'version')::int; NEW."fileName":=p->>'fileName'; NEW."sourceModel":=p->'model';
 NEW."sourceDigest":=p->'model'->>'sourceDigest'; NEW."activationId":=(p->'model'->>'activationId')::uuid; NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION native_management_letter_audience(f uuid,c uuid,g uuid,m uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('membershipId',p.id,'membershipVersion',p.version,'userId',p."portalUserId",'receiptId',t."receiptId",'termsDigest',t."termsDigest",
   'label',u.email)
 FROM public."PortalMembership" p JOIN public."PortalUser" u ON u.id=p."portalUserId" AND u.active AND NOT u."mustChangePassword"
 JOIN public."PortalFirstSignInReceipt" r ON (r."firmId",r."clientId",r."engagementId",r."membershipId",r."portalUserId")=(f,c,g,p.id,u.id)
 JOIN public."NativePortalTermsConsent" t ON (t."receiptId",t."portalUserId",t."membershipVersion")=(r.id,u.id,p.version)
 WHERE (p."firmId",p."clientId",p."engagementId",p.id)=(f,c,g,m) AND p."advanceClearedAt"<=CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
  AND p."revokedAt" IS NULL AND p."releasedAt" IS NULL AND p."archivedAt" IS NULL AND r."identityPath"='UNOBSERVED'
  AND EXISTS(SELECT FROM public."NativeSharedPbcEvent" b WHERE
     (b."firmId",b."clientId",b."engagementId",b."recipientMembershipId",b."recipientMembershipVersion",b."recipientUserId",b."termsReceiptId",b."termsDigest",b.action)=
     (f,c,g,p.id,p.version,u.id,t."receiptId",t."termsDigest",'PUBLISH'))
$$;

-- Keep the raw portal consent resolver private. This fixed-search-path entry point
-- authenticates the precise caller and checks current membership before returning any proof.
CREATE FUNCTION native_management_letter_disclosure_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,d uuid,m uuid,w uuid,why text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; draft public."NativeManagementLetterDraft"%ROWTYPE; share public."NativeManagementLetterDisclosure"%ROWTYPE;
 audience jsonb; model jsonb; basis text; h text;
BEGIN
 ctx:=public.native_management_letter_staff(f,c,g,u,s,e,a);
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' OR a NOT IN ('SHARE','WITHDRAW') OR d IS NULL THEN
  RAISE EXCEPTION 'Invalid letter disclosure request' USING ERRCODE='22023'; END IF;
 SELECT * INTO draft FROM public."NativeManagementLetterDraft" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,d);
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO share FROM public."NativeManagementLetterDisclosure" x WHERE (x."firmId",x."clientId",x."engagementId",x."draftId",x.action)=(f,c,g,d,'SHARE');
 IF a='SHARE' THEN
  IF m IS NULL OR w IS NOT NULL OR why IS NOT NULL THEN RAISE EXCEPTION 'One exact recipient is required' USING ERRCODE='22023'; END IF;
  IF u=draft."actorUserId" THEN RAISE EXCEPTION 'Independent audience publisher required' USING ERRCODE='42501'; END IF;
  IF share.id IS NOT NULL THEN RAISE EXCEPTION 'Draft already had a retained audience' USING ERRCODE='40001'; END IF;
  model:=public.native_management_letter_model(f,c,g);
  IF model IS NULL OR model IS DISTINCT FROM draft."sourceModel" OR draft.sha256 IS DISTINCT FROM encode(sha256(draft.content),'hex')
  THEN RAISE EXCEPTION 'Exact current letter draft required' USING ERRCODE='40001'; END IF;
  audience:=public.native_management_letter_audience(f,c,g,m);
  IF audience IS NULL OR public.native_portal_journal_member(f,c,g,m,(audience->>'receiptId')::uuid,audience->>'termsDigest',NULL,NULL)
      IS DISTINCT FROM (audience->>'membershipVersion')::int
   THEN RAISE EXCEPTION 'Exact current consenting recipient required' USING ERRCODE='42501'; END IF;
 ELSE
  IF w IS NULL OR m IS NOT NULL OR public.native_manual_procedure_text(why,2000,false) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'Exact disclosure and reason required' USING ERRCODE='22023'; END IF;
  IF share.id IS DISTINCT FROM w OR share."actorUserId"=u THEN RAISE EXCEPTION 'An independent withdrawal actor is required' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT FROM public."NativeManagementLetterDisclosure" x WHERE x."reviewId"=w AND x.action='WITHDRAW') THEN
   RAISE EXCEPTION 'Letter access already withdrawn' USING ERRCODE='40001'; END IF;
  audience:=jsonb_build_object('membershipId',share."membershipId",'membershipVersion',share."membershipVersion",'userId',share."recipientUserId",
    'receiptId',share."consentReceiptId",'termsDigest',share."termsDigest");
 END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('management-letter-audience-v1',f,c,g,u,s,e,a,ctx,d,draft.sha256,draft."sourceDigest",audience,w,why));
 h:=public.native_manual_procedure_hash(jsonb_build_array('management-letter-audience-v1',r,basis));
 RETURN jsonb_build_object('nativeUnsignedManagementLetterOnly',true,'requestId',r,'action',a,'engagementId',g,'deliverableId',d,'reviewId',w,
  'recipientId',audience->'membershipId','recipientLabel',audience->'label','reason',why,'version',draft.version::text,'sha256',draft.sha256,
  'fileName',draft."fileName",'byteCount',draft."byteCount",'sourceDigest',draft."sourceDigest",'reviewBasis',basis,'requestHash',h,'canProceed',true,
  'findings',CASE WHEN a='SHARE' THEN draft."sourceModel"->'findings' END,'__audience',audience);
END $$;
CREATE FUNCTION native_management_letter_disclosure_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; v jsonb;
BEGIN
 p:=public.native_management_letter_disclosure_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
  NEW."actorEpoch",NEW."requestId",NEW.action,NEW."draftId",CASE WHEN NEW.action='SHARE' THEN NEW."membershipId" END,
  CASE WHEN NEW.action='WITHDRAW' THEN NEW."reviewId" END,NEW.reason);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
  THEN RAISE EXCEPTION 'Current letter audience review changed' USING ERRCODE='40001'; END IF;
 v:=p->'__audience';
 IF NEW.action='SHARE' THEN NEW."reviewId":=NEW.id; END IF;
 NEW."membershipId":=(v->>'membershipId')::uuid; NEW."membershipVersion":=(v->>'membershipVersion')::int;
 NEW."recipientUserId":=(v->>'userId')::uuid;NEW."consentReceiptId":=(v->>'receiptId')::uuid;NEW."termsDigest":=v->>'termsDigest';
 NEW."contentSha256":=p->>'sha256'; NEW."createdAt":=clock_timestamp();
 NEW."receiptJson":=(p-'__audience'-'findings'-'canProceed')||jsonb_build_object('id',NEW.id,'reviewId',NEW."reviewId",'status',
   CASE NEW.action WHEN 'SHARE' THEN 'SHARED_FOR_REVIEW' ELSE 'WITHDRAWN' END,'actorUserId',NEW."actorUserId",'createdAt',NEW."createdAt");
 RETURN NEW;
END $$;
CREATE TRIGGER native_letter_draft_insert BEFORE INSERT ON "NativeManagementLetterDraft" FOR EACH ROW EXECUTE FUNCTION native_management_letter_draft_insert();
CREATE TRIGGER native_letter_disclosure_insert BEFORE INSERT ON "NativeManagementLetterDisclosure" FOR EACH ROW EXECUTE FUNCTION native_management_letter_disclosure_insert();
CREATE TRIGGER native_letter_draft_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManagementLetterDraft" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
CREATE TRIGGER native_letter_disclosure_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManagementLetterDisclosure" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON "NativeManagementLetterDraft","NativeManagementLetterDisclosure" FROM PUBLIC;
REVOKE ALL ON FUNCTION native_management_letter_staff(uuid,uuid,uuid,uuid,uuid,bigint,text),
 native_management_letter_model(uuid,uuid,uuid),native_management_letter_draft_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid),
 native_management_letter_audience(uuid,uuid,uuid,uuid),
 native_management_letter_disclosure_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,uuid,text),
 native_management_letter_draft_insert(),native_management_letter_disclosure_insert() FROM PUBLIC;
COMMIT;
