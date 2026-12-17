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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE'
));
CREATE TABLE "NativePbcDelegationPermit" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "pbcRequestId" uuid NOT NULL,"activationId" uuid NOT NULL,
 "ownerUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
 "ownerMembershipId" uuid NOT NULL REFERENCES "PortalMembership"(id) ON DELETE RESTRICT,
 "ownerTermsReceiptId" uuid NOT NULL REFERENCES "NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
 "ownerTermsDigest" char(64) NOT NULL,"primaryContactId" uuid NOT NULL REFERENCES "ClientContact"(id) ON DELETE RESTRICT,
 "delegateUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
 "delegateMembershipId" uuid NOT NULL REFERENCES "PortalMembership"(id) ON DELETE RESTRICT,
 "delegateTermsReceiptId" uuid NOT NULL REFERENCES "NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
 "delegateTermsDigest" char(64) NOT NULL,
 "staffUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "staffSessionId" uuid NOT NULL,"staffEpoch" bigint NOT NULL,"requestId" uuid NOT NULL,
 summary varchar(500) NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 "subjectProof" jsonb NOT NULL,"expiresAt" timestamptz(6) NOT NULL,"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_pbc_del_permit_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_pbc_del_permit_request UNIQUE("firmId","staffUserId","requestId"),
 CONSTRAINT native_pbc_del_permit_request_fk FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId")
   REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE "NativePbcTextDelegation" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"pbcRequestId" uuid NOT NULL,
 "permitId" uuid NOT NULL UNIQUE,"ownerUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
 "ownerSessionId" uuid NOT NULL,"requestId" uuid NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_pbc_text_del_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_pbc_text_del_request UNIQUE("firmId","ownerUserId","requestId"),
 CONSTRAINT native_pbc_text_del_permit_fk FOREIGN KEY("firmId","clientId","engagementId","permitId")
   REFERENCES "NativePbcDelegationPermit"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT native_pbc_text_del_pbc_fk FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId")
   REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE "NativePbcTextDelegationRevocation" (
 "delegationId" uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "ownerUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
 "ownerSessionId" uuid NOT NULL,"requestId" uuid NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_pbc_text_revoke_request UNIQUE("firmId","ownerUserId","requestId"),
 CONSTRAINT native_pbc_text_revoke_del_fk FOREIGN KEY("firmId","clientId","engagementId","delegationId")
   REFERENCES "NativePbcTextDelegation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

-- Only subjects ever explicitly reviewed for a text delegation receive a fence row.
-- Changes to ordinary portal grants, contacts and credentials retain their original effects.
CREATE TABLE "NativePbcDelegationSubjectEpoch" (
 kind text NOT NULL CHECK(kind IN ('MEMBERSHIP','CONTACT','PORTAL_USER')),id uuid NOT NULL,
 epoch bigint NOT NULL DEFAULT 0, PRIMARY KEY(kind,id)
);
CREATE TABLE "NativePbcDelegationOwnerKey" (
 "firmId" uuid NOT NULL,"ownerUserId" uuid NOT NULL,"requestId" uuid NOT NULL,PRIMARY KEY("firmId","ownerUserId","requestId")
);

CREATE FUNCTION public.native_pbc_delegate_subject_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE subject_kind text;
BEGIN
 subject_kind:=CASE TG_TABLE_NAME WHEN 'PortalMembership' THEN 'MEMBERSHIP' WHEN 'PortalUser' THEN 'PORTAL_USER' ELSE 'CONTACT' END;
 IF TG_TABLE_NAME='PortalUser' THEN
  IF (NEW.email,NEW.active,NEW."mustChangePassword") IS NOT DISTINCT FROM (OLD.email,OLD.active,OLD."mustChangePassword")
    THEN RETURN NULL; END IF;
 ELSIF to_jsonb(NEW) IS NOT DISTINCT FROM to_jsonb(OLD) THEN RETURN NULL;
 END IF;
 UPDATE public."NativePbcDelegationSubjectEpoch" SET epoch=epoch+1 WHERE kind=subject_kind AND id=OLD.id;
 RETURN NULL;
END $$;
CREATE TRIGGER native_pbc_delegate_member_epoch AFTER UPDATE ON "PortalMembership"
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_delegate_subject_changed();
CREATE TRIGGER native_pbc_delegate_contact_epoch AFTER UPDATE ON "ClientContact"
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_delegate_subject_changed();
CREATE TRIGGER native_pbc_delegate_portal_user_epoch AFTER UPDATE ON "PortalUser"
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_delegate_subject_changed();

CREATE FUNCTION public.native_pbc_delegate_epoch(k text,u uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT epoch FROM public."NativePbcDelegationSubjectEpoch" WHERE kind=k AND id=u),0);
$$;

CREATE FUNCTION public.native_pbc_delegate_primary(f uuid,c uuid,u uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE primary_id uuid;
BEGIN
 SELECT x.id INTO primary_id FROM public."ClientContact" x JOIN public."PortalUser" p
   ON p.id=u AND p.active AND NOT p."mustChangePassword" AND lower(p.email)=lower(x.email)
 WHERE (x."firmId",x."clientId")=(f,c) AND x."clientPrimary" AND x."isActive"
  AND (x."validFrom" IS NULL OR x."validFrom"<=clock_timestamp())
  AND (x."validTo" IS NULL OR x."validTo">clock_timestamp())
  AND NOT EXISTS (SELECT 1 FROM public."User" staff JOIN public."Membership" m ON m."userId"=staff.id
    WHERE m."firmId"=f AND staff.active AND lower(staff.email)=lower(p.email))
 FOR SHARE OF x,p;
 IF primary_id IS NULL THEN RAISE EXCEPTION 'Only the current exact request owner and primary contact may delegate' USING ERRCODE='42501'; END IF;
 RETURN primary_id;
END $$;

CREATE FUNCTION public.native_pbc_delegate_staff(f uuid,c uuid,g uuid,p uuid,u uuid,s uuid,e bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."NativeSharedPbcEvent" x
   WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."reviewerUserId")=(f,c,g,p,u) AND x.action='PUBLISH')
   THEN RAISE EXCEPTION 'The exact current named PBC reviewer is required' USING ERRCODE='42501'; END IF;
 PERFORM public.native_shared_pbc_staff(f,c,g,u,s,e,true);
 PERFORM id FROM public."RoleGrant" x WHERE x."firmId"=f AND x."userId"=u AND x.capability='NATIVE_PBC_DELEGATION_APPROVE'
   AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
   AND (x."engagementId"=g OR x."engagementId" IS NULL)
   AND x."revokedAt" IS NULL AND x."grantedAt"<=clock_timestamp() AND (x."expiresAt" IS NULL OR x."expiresAt">clock_timestamp())
 ORDER BY id LIMIT 1 FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current explicit PBC summary sharing approval grant required' USING ERRCODE='42501'; END IF;
END $$;
CREATE FUNCTION public.native_pbc_delegate_subject(f uuid,c uuid,g uuid,pid uuid,m uuid,r uuid,d text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; pub public."NativeSharedPbcEvent"%ROWTYPE; target uuid; contact uuid; ov int; dv int;
BEGIN
 ctx:=public.native_shared_pbc_context(f,c,g);
 SELECT * INTO pub FROM public."NativeSharedPbcEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,pid)
   AND x.action='PUBLISH' AND x."activationId"::text=ctx->>'activationId';
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact active published PBC request unavailable' USING ERRCODE='42501'; END IF;
 contact:=public.native_pbc_delegate_primary(f,c,pub."recipientUserId");
 ov:=public.native_portal_journal_member(f,c,g,pub."recipientMembershipId",pub."termsReceiptId",pub."termsDigest",NULL,NULL);
 dv:=public.native_portal_journal_member(f,c,g,m,r,d,NULL,NULL);
 SELECT "portalUserId" INTO STRICT target FROM public."PortalMembership" WHERE id=m;
 IF ov IS DISTINCT FROM pub."recipientMembershipVersion" OR target=pub."recipientUserId" OR m=pub."recipientMembershipId"
   OR EXISTS (SELECT 1 FROM public."PortalUser" u JOIN public."User" a ON lower(a.email)=lower(u.email) AND a.active
      JOIN public."Membership" x ON x."userId"=a.id AND x."firmId"=f WHERE u.id=target)
   THEN RAISE EXCEPTION 'Distinct exact client-only consented membership required' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('activationId',pub."activationId",'ownerUserId',pub."recipientUserId",
  'ownerMembershipId',pub."recipientMembershipId",'ownerMembershipVersion',ov,'ownerTermsReceiptId',pub."termsReceiptId",
  'ownerTermsDigest',pub."termsDigest",'primaryContactId',contact,'delegateUserId',target,'delegateMembershipId',m,
  'delegateMembershipVersion',dv,'delegateTermsReceiptId',r,'delegateTermsDigest',d,
  'epochs',jsonb_build_array(public.native_pbc_delegate_epoch('MEMBERSHIP',pub."recipientMembershipId"),
     public.native_pbc_delegate_epoch('MEMBERSHIP',m),public.native_pbc_delegate_epoch('PORTAL_USER',pub."recipientUserId"),
     public.native_pbc_delegate_epoch('PORTAL_USER',target),public.native_pbc_delegate_epoch('CONTACT',contact)));
END $$;

CREATE FUNCTION public.native_pbc_delegate_owner(f uuid,c uuid,g uuid,pid uuid,u uuid,s uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativeSharedPbcEvent"%ROWTYPE;
BEGIN
 SELECT * INTO p FROM public."NativeSharedPbcEvent" WHERE ("firmId","clientId","engagementId",id,"recipientUserId")=(f,c,g,pid,u)
  AND action='PUBLISH';
 IF NOT FOUND OR s IS NULL THEN RAISE EXCEPTION 'Exact current PBC owner unavailable' USING ERRCODE='42501'; END IF;
 PERFORM public.native_shared_pbc_participant(f,c,g,u,s,pid,p."termsReceiptId",p."termsDigest");
 RETURN public.native_pbc_delegate_primary(f,c,u);
END $$;

CREATE FUNCTION public.native_pbc_delegate_preview(f uuid,c uuid,g uuid,p uuid,u uuid,s uuid,e bigint,q uuid,
 a text,t uuid,r uuid,d text,fields jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE pmt public."NativePbcDelegationPermit"%ROWTYPE; dlg public."NativePbcTextDelegation"%ROWTYPE; proof jsonb;
 basis text; summary text; m uuid; primary_id uuid; target_u uuid; subject jsonb; expires timestamptz;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR u IS NULL OR s IS NULL OR p IS NULL OR q IS NULL
  OR q='00000000-0000-0000-0000-000000000000' OR a IS NULL OR a NOT IN ('PERMIT','DELEGATE','REVOKE')
  OR jsonb_typeof(fields) IS DISTINCT FROM 'object' OR octet_length(fields::text)>2500
  THEN RAISE EXCEPTION 'Bounded reviewed delegation intent required' USING ERRCODE='22023'; END IF;
 PERFORM public.native_shared_pbc_context(f,c,g);
 IF a='PERMIT' THEN
  PERFORM public.native_pbc_delegate_staff(f,c,g,p,u,s,e);
  IF t IS NOT NULL OR r IS NULL OR d IS NULL OR d!~'^[a-f0-9]{64}$' OR fields-ARRAY['membershipId','summary']<>'{}'::jsonb
   OR jsonb_typeof(fields->'membershipId') IS DISTINCT FROM 'string' OR jsonb_typeof(fields->'summary') IS DISTINCT FROM 'string'
   THEN RAISE EXCEPTION 'Exact named eligible delegate and summary required' USING ERRCODE='22023'; END IF;
  m:=(fields->>'membershipId')::uuid; summary:=fields->>'summary';
  IF summary<>btrim(summary) OR length(summary) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Review a bounded disclosure summary' USING ERRCODE='22023'; END IF;
  proof:=public.native_pbc_delegate_subject(f,c,g,p,m,r,d);
  IF EXISTS (SELECT 1 FROM public."NativePbcDelegationPermit" x LEFT JOIN public."NativePbcTextDelegation" y ON y."permitId"=x.id
    LEFT JOIN public."NativePbcTextDelegationRevocation" z ON z."delegationId"=y.id
    WHERE (x."firmId",x."clientId",x."engagementId",x."pbcRequestId")=(f,c,g,p) AND x."expiresAt">clock_timestamp() AND z."delegationId" IS NULL)
    THEN RAISE EXCEPTION 'A live permit or delegation already exists for the exact request' USING ERRCODE='23514'; END IF;
  fields:=jsonb_build_object('membershipId',m,'summary',summary);
 ELSE
  primary_id:=public.native_pbc_delegate_owner(f,c,g,p,u,s);
  IF e IS DISTINCT FROM 0 OR r IS NOT NULL OR d IS NOT NULL OR t IS NULL THEN
   RAISE EXCEPTION 'Exact current owner review required' USING ERRCODE='22023'; END IF;
  IF a='DELEGATE' THEN
   IF fields-ARRAY['userId','permitId']<>'{}'::jsonb OR jsonb_typeof(fields->'permitId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(fields->'userId') IS DISTINCT FROM 'string' OR (fields->>'permitId')::uuid IS DISTINCT FROM t
    THEN RAISE EXCEPTION 'Exact reviewed named permit required' USING ERRCODE='22023'; END IF;
   target_u:=(fields->>'userId')::uuid;
   SELECT * INTO pmt FROM public."NativePbcDelegationPermit" x
    WHERE (x."firmId",x."clientId",x."engagementId",x."pbcRequestId",x.id,x."ownerUserId",x."delegateUserId")=(f,c,g,p,t,u,target_u);
   IF NOT FOUND THEN RAISE EXCEPTION 'Exact reviewed permit unavailable' USING ERRCODE='42501'; END IF;
   PERFORM public.native_pbc_delegate_staff(f,c,g,p,pmt."staffUserId",pmt."staffSessionId",pmt."staffEpoch");
   subject:=public.native_pbc_delegate_subject(f,c,g,p,pmt."delegateMembershipId",pmt."delegateTermsReceiptId",pmt."delegateTermsDigest");
   IF pmt."expiresAt"<=clock_timestamp() OR subject IS DISTINCT FROM pmt."subjectProof" OR pmt."primaryContactId"<>primary_id
     OR EXISTS(SELECT 1 FROM public."NativePbcTextDelegation" x WHERE x."permitId"=pmt.id)
     THEN RAISE EXCEPTION 'The exact delegation permit changed or has already been consumed' USING ERRCODE='40001'; END IF;
   fields:=jsonb_build_object('userId',target_u,'permitId',t);
  ELSE
   IF fields<>'{}'::jsonb THEN RAISE EXCEPTION 'The revocation targets only the selected delegation' USING ERRCODE='22023'; END IF;
   SELECT * INTO dlg FROM public."NativePbcTextDelegation" x WHERE (x."firmId",x."clientId",x."engagementId",x."pbcRequestId",x.id,x."ownerUserId")=(f,c,g,p,t,u);
   IF NOT FOUND THEN RAISE EXCEPTION 'Exact owner delegation unavailable' USING ERRCODE='42501'; END IF;
   SELECT * INTO STRICT pmt FROM public."NativePbcDelegationPermit" WHERE id=dlg."permitId";
   IF EXISTS(SELECT 1 FROM public."NativePbcTextDelegationRevocation" x WHERE x."delegationId"=dlg.id)
    THEN RAISE EXCEPTION 'This exact delegation is already revoked' USING ERRCODE='23514'; END IF;
  END IF;
  expires:=pmt."expiresAt";
  proof:=jsonb_build_object('permitId',pmt.id,'delegationId',dlg.id,'primaryContactId',primary_id,'permitRequestHash',pmt."requestHash");
 END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('pbc-text-delegation-v1',f,c,g,p,u,s,e,a,t,proof,expires));
 RETURN jsonb_build_object('pbcRequestId',p,'requestId',q,'action',a,'reviewBasis',basis,
  'requestHash',public.native_manual_procedure_hash(jsonb_build_array(basis,q,fields)),
  'fields',fields,'canProceed',true,'blockers','[]'::jsonb,'expiresAt',expires,'__proof',proof);
END $$;

CREATE FUNCTION public.native_pbc_delegate_read(f uuid,c uuid,g uuid,p uuid,delegation uuid,u uuid,s uuid,r uuid,d text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE permit public."NativePbcDelegationPermit"%ROWTYPE; pub public."NativeSharedPbcEvent"%ROWTYPE; proof jsonb;
BEGIN
 PERFORM public.native_shared_pbc_context(f,c,g);
 SELECT x.* INTO permit FROM public."NativePbcTextDelegation" y JOIN public."NativePbcDelegationPermit" x ON
  (x."firmId",x."clientId",x."engagementId",x.id)=(y."firmId",y."clientId",y."engagementId",y."permitId")
 WHERE (y."firmId",y."clientId",y."engagementId",y."pbcRequestId",y.id)=(f,c,g,p,delegation)
  AND (x."delegateUserId",x."delegateTermsReceiptId",x."delegateTermsDigest")=(u,r,d)
  AND x."expiresAt">clock_timestamp() AND NOT EXISTS(SELECT 1 FROM public."NativePbcTextDelegationRevocation" z WHERE z."delegationId"=y.id);
 IF NOT FOUND OR s IS NULL THEN RAISE EXCEPTION 'Exact restricted delegate summary unavailable' USING ERRCODE='42501'; END IF;
 PERFORM public.native_portal_journal_member(f,c,g,permit."delegateMembershipId",r,d,u,s);
 proof:=public.native_pbc_delegate_subject(f,c,g,p,permit."delegateMembershipId",r,d);
 IF proof IS DISTINCT FROM permit."subjectProof" THEN RAISE EXCEPTION 'This exact delegation authority is no longer current' USING ERRCODE='42501'; END IF;
 PERFORM public.native_pbc_delegate_staff(f,c,g,p,permit."staffUserId",NULL,NULL);
 SELECT * INTO STRICT pub FROM public."NativeSharedPbcEvent" WHERE ("firmId","clientId","engagementId",id)=(f,c,g,p);
 RETURN jsonb_build_object('nativeTextDelegatedSummaryOnly',true,'id',p,'summary',permit.summary,'dueDate',pub."requestSnapshot"->>'dueDate');
END $$;
-- A changed/expired delegation is simply absent from the separate summary list; it
-- must not make an otherwise authorized finance workspace unavailable.
CREATE FUNCTION public.native_pbc_delegate_summary_if_current(f uuid,c uuid,g uuid,p uuid,dlg uuid,u uuid,s uuid,r uuid,d text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 RETURN public.native_pbc_delegate_read(f,c,g,p,dlg,u,s,r,d);
EXCEPTION WHEN insufficient_privilege OR check_violation OR serialization_failure THEN RETURN NULL;
END $$;

CREATE FUNCTION public.native_pbc_delegate_permit_available(f uuid,c uuid,g uuid,pid uuid,pm uuid,u uuid,s uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativePbcDelegationPermit"%ROWTYPE; v jsonb; current_primary_id uuid;
BEGIN
 current_primary_id:=public.native_pbc_delegate_owner(f,c,g,pid,u,s);
 SELECT * INTO p FROM public."NativePbcDelegationPermit" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."pbcRequestId",x.id,x."ownerUserId",x."primaryContactId")=(f,c,g,pid,pm,u,current_primary_id)
  AND x."expiresAt">clock_timestamp() AND NOT EXISTS(SELECT 1 FROM public."NativePbcTextDelegation" y WHERE y."permitId"=x.id);
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM public.native_pbc_delegate_staff(f,c,g,pid,p."staffUserId",p."staffSessionId",p."staffEpoch");
 v:=public.native_pbc_delegate_subject(f,c,g,pid,p."delegateMembershipId",p."delegateTermsReceiptId",p."delegateTermsDigest");
 RETURN v=p."subjectProof";
EXCEPTION WHEN insufficient_privilege OR check_violation OR serialization_failure THEN RETURN false;
END $$;

CREATE FUNCTION public.native_pbc_delegate_write_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE verdict jsonb; proof jsonb; d public."NativePbcTextDelegation"%ROWTYPE; p public."NativePbcDelegationPermit"%ROWTYPE;
BEGIN
 IF NOT NEW.reviewed THEN RAISE EXCEPTION 'Explicit reviewed text disclosure or revocation required' USING ERRCODE='22023'; END IF;
 IF TG_TABLE_NAME='NativePbcDelegationPermit' THEN
  verdict:=public.native_pbc_delegate_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."pbcRequestId",NEW."staffUserId",
   NEW."staffSessionId",NEW."staffEpoch",NEW."requestId",'PERMIT',NULL,NEW."delegateTermsReceiptId",NEW."delegateTermsDigest",
   jsonb_build_object('membershipId',NEW."delegateMembershipId",'summary',NEW.summary));
  proof:=verdict->'__proof';
  NEW."activationId":=(proof->>'activationId')::uuid; NEW."ownerUserId":=(proof->>'ownerUserId')::uuid;
  NEW."ownerMembershipId":=(proof->>'ownerMembershipId')::uuid; NEW."ownerTermsReceiptId":=(proof->>'ownerTermsReceiptId')::uuid;
  NEW."ownerTermsDigest":=proof->>'ownerTermsDigest'; NEW."primaryContactId":=(proof->>'primaryContactId')::uuid;
  NEW."delegateUserId":=(proof->>'delegateUserId')::uuid;
  NEW."subjectProof":=proof;NEW."expiresAt":=clock_timestamp()+interval '7 days';
 ELSIF TG_TABLE_NAME='NativePbcTextDelegation' THEN
  SELECT * INTO p FROM public."NativePbcDelegationPermit" x
   WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."permitId");
  IF NOT FOUND OR p."pbcRequestId"<>NEW."pbcRequestId" THEN
   RAISE EXCEPTION 'Exact selected permit unavailable' USING ERRCODE='42501'; END IF;
  verdict:=public.native_pbc_delegate_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."pbcRequestId",NEW."ownerUserId",
    NEW."ownerSessionId",0,NEW."requestId",'DELEGATE',NEW."permitId",NULL,NULL,
    jsonb_build_object('userId',p."delegateUserId",'permitId',p.id));
 ELSE
  SELECT * INTO d FROM public."NativePbcTextDelegation" x WHERE
   (x."firmId",x."clientId",x."engagementId",x.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."delegationId");
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact owner delegation unavailable' USING ERRCODE='42501'; END IF;
  verdict:=public.native_pbc_delegate_preview(NEW."firmId",NEW."clientId",NEW."engagementId",d."pbcRequestId",NEW."ownerUserId",
    NEW."ownerSessionId",0,NEW."requestId",'REVOKE',NEW."delegationId",NULL,NULL,'{}'::jsonb);
 END IF;
 IF NEW."reviewBasis" IS DISTINCT FROM verdict->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM verdict->>'requestHash'
  THEN RAISE EXCEPTION 'Exact reviewed limited delegation intent changed' USING ERRCODE='40001'; END IF;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION public.native_pbc_delegate_retain() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_TABLE_NAME='NativePbcDelegationPermit' THEN
  INSERT INTO public."NativePbcDelegationSubjectEpoch"(kind,id)
   VALUES ('MEMBERSHIP',NEW."ownerMembershipId"),('MEMBERSHIP',NEW."delegateMembershipId"),
    ('PORTAL_USER',NEW."ownerUserId"),('PORTAL_USER',NEW."delegateUserId"),('CONTACT',NEW."primaryContactId") ON CONFLICT DO NOTHING;
 ELSE
  INSERT INTO public."NativePbcDelegationOwnerKey" VALUES(NEW."firmId",NEW."ownerUserId",NEW."requestId");
 END IF;
 RETURN NULL;
END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['NativePbcDelegationPermit','NativePbcTextDelegation','NativePbcTextDelegationRevocation'] LOOP
  EXECUTE format('CREATE TRIGGER native_pbc_delegate_guard BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION public.native_pbc_delegate_write_guard()',t);
  EXECUTE format('CREATE TRIGGER native_pbc_delegate_retain AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION public.native_pbc_delegate_retain()',t);
  EXECUTE format('CREATE TRIGGER native_pbc_delegate_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation()',t);
 END LOOP;
END $$;
CREATE TRIGGER native_pbc_delegate_owner_key_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePbcDelegationOwnerKey"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
REVOKE ALL ON FUNCTION public.native_pbc_delegate_subject_changed() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_epoch(text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_primary(uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_staff(uuid,uuid,uuid,uuid,uuid,uuid,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_subject(uuid,uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_owner(uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_preview(uuid,uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_read(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_summary_if_current(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_permit_available(uuid,uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_write_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_retain() FROM PUBLIC;
CREATE FUNCTION public.native_pbc_delegate_owner_available(f uuid,c uuid,g uuid,p uuid,u uuid,s uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 RETURN public.native_pbc_delegate_owner(f,c,g,p,u,s) IS NOT NULL;
EXCEPTION WHEN insufficient_privilege OR check_violation OR serialization_failure THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.native_pbc_delegate_owner_available(uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
COMMIT;
