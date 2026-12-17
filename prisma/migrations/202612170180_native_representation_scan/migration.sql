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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW','NATIVE_MANAGEMENT_LETTER_PREPARE','NATIVE_MANAGEMENT_LETTER_SHARE','NATIVE_REPRESENTATION_PREPARE','NATIVE_REPRESENTATION_DISCLOSE','NATIVE_REPRESENTATION_SCAN_VERIFY'
));
-- 193 production-off posture enforced in service composition; no role defaults, server configuration or provider.
CREATE TABLE public."NativeRepresentationScanPolicy"(
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "representationPolicyId" uuid NOT NULL,"mandateId" uuid NOT NULL,"assignmentId" uuid NOT NULL,
 "assignmentReceiptId" uuid NOT NULL REFERENCES public."EngagementStaffingChange"(id) ON DELETE RESTRICT,
 "certificationId" uuid NOT NULL,"certificationReviewId" uuid NOT NULL REFERENCES public."StaffCertificationReview"(id) ON DELETE RESTRICT,
 "certificationSourceDigest" char(64) NOT NULL CHECK("certificationSourceDigest"~'^[a-f0-9]{64}$'),
 "authorizedSignatory" varchar(200) NOT NULL CHECK(length(btrim("authorizedSignatory")) BETWEEN 2 AND 200 AND "authorizedSignatory"=btrim("authorizedSignatory")),
 "signatoryAuthorityDigest" char(64) NOT NULL CHECK("signatoryAuthorityDigest"~'^[a-f0-9]{64}$'),
 "approvedByUserId" uuid NOT NULL REFERENCES public."User"(id),
 "validFrom" timestamptz(6) NOT NULL,"validUntil" timestamptz(6) NOT NULL,"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT "rep_scan_policy_1_uk" UNIQUE("firmId","clientId","engagementId",id),CONSTRAINT "rep_scan_policy_2_uk" UNIQUE("firmId","clientId","engagementId","representationPolicyId"),
 FOREIGN KEY("firmId","clientId","engagementId","representationPolicyId") REFERENCES public."NativeRepresentationPolicy"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","mandateId") REFERENCES public."NativeRepresentationMandate"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","assignmentId") REFERENCES public."EngagementStaffAssignment"("firmId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","certificationId") REFERENCES public."StaffCertification"("firmId",id) ON DELETE RESTRICT,
 CHECK("validUntil">"validFrom" AND "validUntil"<="validFrom"+interval '30 days')
);
CREATE TABLE public."NativeRepresentationScanPolicyRevocation"(
 "policyId" uuid PRIMARY KEY REFERENCES public."NativeRepresentationScanPolicy"(id) ON DELETE RESTRICT,
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),reason varchar(2000) NOT NULL CHECK(length(btrim(reason))>=10),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public."NativeRepresentationScan"(
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "policyId" uuid NOT NULL,"deliverableId" uuid NOT NULL,"reviewId" uuid NOT NULL UNIQUE,
 "acknowledgementId" uuid NOT NULL REFERENCES public."NativeRepresentationAcknowledgement"(id) ON DELETE RESTRICT,
 "mandateId" uuid NOT NULL,"membershipId" uuid NOT NULL,"membershipVersion" integer NOT NULL CHECK("membershipVersion">0),
 "consentReceiptId" uuid NOT NULL REFERENCES public."NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
 "actorPortalUserId" uuid NOT NULL REFERENCES public."PortalUser"(id),"actorPortalSessionId" uuid NOT NULL,
 "letterSha256" char(64) NOT NULL CHECK("letterSha256"~'^[a-f0-9]{64}$'),
 "sourceDigest" char(64) NOT NULL CHECK("sourceDigest"~'^[a-f0-9]{64}$'),
 "scanSha256" char(64) NOT NULL CHECK("scanSha256"~'^[a-f0-9]{64}$'),
 signatory varchar(200) NOT NULL,content bytea NOT NULL,"uploadedAt" timestamptz(6) NOT NULL,
 UNIQUE("firmId","clientId","engagementId",id),
 FOREIGN KEY("firmId","clientId","engagementId","policyId") REFERENCES public."NativeRepresentationScanPolicy"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","deliverableId") REFERENCES public."NativeRepresentationDraft"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","reviewId") REFERENCES public."NativeRepresentationDisclosure"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","mandateId") REFERENCES public."NativeRepresentationMandate"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","membershipId") REFERENCES public."PortalMembership"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CHECK(octet_length(content) BETWEEN 32 AND 10485760 AND substring(content,1,5)=decode('255044462d','hex')),
 CHECK("scanSha256"::text=encode(sha256(content),'hex') AND "scanSha256"<>"letterSha256")
);
CREATE TABLE public."NativeRepresentationScanVerification" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"scanId" uuid NOT NULL UNIQUE,
 "policyId" uuid NOT NULL,"assignmentId" uuid NOT NULL,
 "assignmentReceiptId" uuid NOT NULL REFERENCES public."EngagementStaffingChange"(id) ON DELETE RESTRICT,
 "certificationId" uuid NOT NULL,"certificationReviewId" uuid NOT NULL REFERENCES public."StaffCertificationReview"(id) ON DELETE RESTRICT,
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),"actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "letterSha256" char(64) NOT NULL CHECK("letterSha256"~'^[a-f0-9]{64}$'),"scanSha256" char(64) NOT NULL CHECK("scanSha256"~'^[a-f0-9]{64}$'),
 "signatoryAuthorityDigest" char(64) NOT NULL CHECK("signatoryAuthorityDigest"~'^[a-f0-9]{64}$'),
 reason varchar(2000) NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 2000 AND reason=btrim(reason)),
 reviewed boolean NOT NULL CHECK(reviewed),"verifiedAt" timestamptz(6) NOT NULL,receipt jsonb NOT NULL,
 FOREIGN KEY("firmId","clientId","engagementId","scanId") REFERENCES public."NativeRepresentationScan"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","policyId") REFERENCES public."NativeRepresentationScanPolicy"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","assignmentId") REFERENCES public."EngagementStaffAssignment"("firmId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","certificationId") REFERENCES public."StaffCertification"("firmId",id) ON DELETE RESTRICT
);

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['NativeRepresentationScanPolicy','NativeRepresentationScanPolicyRevocation',
  'NativeRepresentationScan','NativeRepresentationScanVerification']
 LOOP
  EXECUTE format('CREATE TRIGGER native_representation_scan_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.native_representation_immutable()',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
 END LOOP;
END $$;

CREATE FUNCTION public.native_representation_scan_policy(f uuid,c uuid,g uuid,p uuid) RETURNS public."NativeRepresentationScanPolicy"
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE q public."NativeRepresentationScanPolicy"%ROWTYPE; mgr jsonb; partner_user uuid; t timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO q FROM public."NativeRepresentationScanPolicy" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,p)
  AND x."validFrom"<=t AND x."validUntil">t FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."NativeRepresentationScanPolicyRevocation" x WHERE x."policyId"=p) THEN
  RAISE EXCEPTION 'Current exact representation scan policy required' USING ERRCODE='42501'; END IF;
 SELECT a."userId" INTO partner_user FROM public."EngagementStaffAssignment" a
  JOIN public."EngagementStaffingChange" r ON (r."firmId",r."engagementId",r.id,r."assignmentId",r."targetUserId",r.action)=
    (f,g,q."assignmentReceiptId",a.id,a."userId",'ASSIGN')
  JOIN public."StaffCertification" c0 ON (c0."firmId",c0.id,c0."userId")=(f,q."certificationId",a."userId")
  JOIN LATERAL(SELECT c1.id,c1.decision,c1."sourceDigest" FROM public."StaffCertificationReview" c1
    WHERE (c1."firmId",c1."certificationId")=(f,c0.id) ORDER BY c1.revision DESC LIMIT 1) h
   ON (h.id,h.decision,h."sourceDigest")=(q."certificationReviewId",'VERIFIED',q."certificationSourceDigest"::text)
  WHERE (a."firmId",a."clientId",a."engagementId",a.id,a."staffingLevel",a."membershipRole")=(f,c,g,q."assignmentId",'ENGAGEMENT_PARTNER','APPROVER')
   AND a."revokedAt" IS NULL AND (c0."expiresOn" IS NULL OR c0."expiresOn">=(t AT TIME ZONE 'UTC')::date);
 IF NOT FOUND THEN RAISE EXCEPTION 'Current certified appointed Partner required for the scan lane' USING ERRCODE='42501'; END IF;
 mgr:=public.native_difference_grade_locked(f,c,g,q."approvedByUserId");
 IF mgr IS NULL OR (mgr->>'rank')::int<3 OR NOT EXISTS(SELECT 1 FROM public."User" x WHERE x.id=q."approvedByUserId" AND x.active AND x.role='APPROVER')
 THEN RAISE EXCEPTION 'Independent scan policy approver required' USING ERRCODE='42501'; END IF;
 -- Portal disclosure/upload requires a genuinely current eligible examiner, not an active
 -- staff browser session for that examiner. The staff transport separately authenticates it.
 PERFORM public.native_representation_scan_partner(f,c,g,partner_user,NULL::uuid,NULL::bigint,q);
 RETURN q;
END $$;

CREATE FUNCTION public.native_representation_scan_partner(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,
 pol public."NativeRepresentationScanPolicy") RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE a public."EngagementStaffAssignment"%ROWTYPE; change public."EngagementStaffingChange"%ROWTYPE;
 cert public."StaffCertification"%ROWTYPE; v public."StaffCertificationReview"%ROWTYPE; t timestamp; perm text; computed text; payload text;
BEGIN
 IF (s IS NULL)<>(e IS NULL) THEN RAISE EXCEPTION 'Current appointed Partner session required' USING ERRCODE='42501'; END IF;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 SELECT * INTO a FROM public."EngagementStaffAssignment" r WHERE
  (r."firmId",r."clientId",r."engagementId",r.id,r."userId",r."staffingLevel",r."membershipRole")=
  (f,c,g,pol."assignmentId",u,'ENGAGEMENT_PARTNER','APPROVER') AND r."revokedAt" IS NULL
  AND r."assignedAt"<=clock_timestamp() AND r."assignedByUserId"<>u FOR SHARE;
 IF NOT FOUND OR u=pol."approvedByUserId" THEN
  RAISE EXCEPTION 'Independently appointed active Engagement Partner required' USING ERRCODE='42501'; END IF;
 SELECT * INTO change FROM public."EngagementStaffingChange" r WHERE
  (r."firmId",r."engagementId",r.id,r."assignmentId",r."targetUserId",r."actorId",r.action)=
  (f,g,pol."assignmentReceiptId",a.id,u,a."assignedByUserId",'ASSIGN') AND r."createdAt"=a."assignedAt";
 IF NOT FOUND OR change."previewJson"::jsonb->'certified' IS DISTINCT FROM 'true'::jsonb
  OR change."previewJson"::jsonb#>>'{fields,level}' IS DISTINCT FROM 'ENGAGEMENT_PARTNER'
  OR change."previewJson"::jsonb#>>'{fields,userId}' IS DISTINCT FROM u::text
  OR change."previewJson"::jsonb#>>'{fields,action}' IS DISTINCT FROM 'ASSIGN'
  OR change."previewJson"::jsonb->>'requestId' IS DISTINCT FROM change."requestId"::text
  OR change."previewJson"::jsonb->>'engagementId' IS DISTINCT FROM g::text
  OR change."previewJson"::jsonb->>'requestHash' IS DISTINCT FROM change."requestHash"
  OR change."previewJson"::jsonb->>'reviewBasis' IS DISTINCT FROM change."reviewBasis"
 THEN RAISE EXCEPTION 'Retained reviewed certified assignment required' USING ERRCODE='42501'; END IF;
 PERFORM z.id FROM public."User" z JOIN public."Membership" m ON
  (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,z.id,'APPROVER')
  WHERE z.id=u AND z.active AND z.role='APPROVER' FOR SHARE OF z,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current appointed Partner seat required' USING ERRCODE='42501'; END IF;
 IF s IS NOT NULL THEN
  PERFORM ss.id FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u)
   AND ss."revokedAt" IS NULL AND ss."expiresAt">t
   AND e=coalesce((SELECT floor(extract(epoch FROM (max(r."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
    FROM public."IdentitySessionRevocation" r WHERE r."userId"=u),0)
   AND NOT EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" r WHERE r."userId"=u AND r."revokedBefore">ss."createdAt") FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current exact Partner session required' USING ERRCODE='42501'; END IF;
 END IF;
 FOREACH perm IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_REPRESENTATION_SCAN_VERIFY'] LOOP
  PERFORM x.id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
   AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL)) AND (x."engagementId"=g OR x."engagementId" IS NULL)
   AND (perm<>'NATIVE_REPRESENTATION_SCAN_VERIFY' OR (x."clientId",x."engagementId")=(c,g))
   AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current representation scan authority required' USING ERRCODE='42501'; END IF;
 END LOOP;
 SELECT * INTO cert FROM public."StaffCertification" z WHERE (z."firmId",z.id,z."userId")=(f,pol."certificationId",u) FOR SHARE;
 IF NOT FOUND OR cert."recordedAt">a."assignedAt" OR cert."expiresOn" IS NOT NULL AND cert."expiresOn"<t::date
  OR cert.name!~'^[A-Za-z0-9][A-Za-z0-9 .,()_/-]{1,99}$'
  OR cert.issuer IS NOT NULL AND cert.issuer!~'^[A-Za-z0-9][A-Za-z0-9 .,()_/-]{1,199}$'
 THEN RAISE EXCEPTION 'Exact supported current certification required' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM public."StaffCertificationReview" z WHERE (z."firmId",z."certificationId")=(f,cert.id)
  ORDER BY z.revision DESC LIMIT 1 FOR SHARE;
 IF NOT FOUND OR (v.id,v."subjectUserId",v.decision,v."sourceDigest") IS DISTINCT FROM (pol."certificationReviewId",u,'VERIFIED',pol."certificationSourceDigest"::text)
  OR v."reviewedAt">a."assignedAt" OR v."reviewedAt"<cert."recordedAt" OR v."reviewedByUserId" IN (u,cert."recordedByUserId")
  OR (v."sourceName",v."sourceIssuer",v."sourceExpiresOn",v."sourceRecordedAt",v."sourceRecordedByUserId")
     IS DISTINCT FROM (cert.name,cert.issuer,cert."expiresOn",cert."recordedAt",cert."recordedByUserId")
  OR nullif(btrim(v.reason),'') IS NULL OR nullif(btrim(v."evidenceReference"),'') IS NULL
 THEN RAISE EXCEPTION 'Pinned independent certification decision no longer current' USING ERRCODE='42501'; END IF;
 -- Same versioned source digest as resource-certification-reviews.ts, restricted to
 -- a canonical safe ASCII synthetic name/issuer; roundTripUtc emits seven digits
 -- from its millisecond input and the default serializer escapes the plus sign.
 payload:=format('{"schemaVersion":1,"id":"%s","firmId":"%s","userId":"%s","name":"%s","issuer":%s,"expiresOn":%s,"recordedAt":"%s%s","recordedByUserId":"%s"}',
  cert.id,f,u,cert.name,CASE WHEN cert.issuer IS NULL THEN 'null' ELSE '"'||cert.issuer||'"' END,
  CASE WHEN cert."expiresOn" IS NULL THEN 'null' ELSE '"'||to_char(cert."expiresOn",'YYYY-MM-DD')||'"' END,
  to_char(cert."recordedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS'), '0000'||chr(92)||'u002B00:00',cert."recordedByUserId");
 computed:=encode(sha256(convert_to(payload,'UTF8')),'hex');
 IF computed IS DISTINCT FROM v."sourceDigest" THEN RAISE EXCEPTION 'Certification source digest differs' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('assignmentId',a.id,'assignmentReceiptId',change.id,'certificationId',cert.id,
  'certificationReviewId',v.id,'certificationSourceDigest',computed);
END $$;
CREATE FUNCTION public.native_representation_scan_letter(f uuid,c uuid,g uuid,pol public."NativeRepresentationScanPolicy",
 k uuid,u uuid,s uuid,ctx jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE source jsonb; m jsonb; d public."NativeRepresentationDraft"%ROWTYPE; sh public."NativeRepresentationDisclosure"%ROWTYPE;
 a public."NativeRepresentationAcknowledgement"%ROWTYPE;
BEGIN
 source:=public.native_representation_model(f,c,g,pol."representationPolicyId",ctx);
 d:=public.native_representation_current(f,c,g,pol."representationPolicyId",k,source);
 m:=public.native_representation_mandate(f,c,g,pol."representationPolicyId",pol."mandateId",u,s);
 IF d.id IS NULL OR m IS NULL OR m->>'authorityEvidenceSha256' IS DISTINCT FROM pol."signatoryAuthorityDigest"::text THEN
  RAISE EXCEPTION 'Current exact representation and approved signatory mandate required' USING ERRCODE='42501'; END IF;
 SELECT * INTO sh FROM public."NativeRepresentationDisclosure" z WHERE
  (z."firmId",z."clientId",z."engagementId",z."draftId",z."mandateId",z."artifactSha256",z."sourceDigest")=
   (f,c,g,d.id,pol."mandateId",d."artifactSha256",d."sourceDigest")
  AND (z."membershipId"::text,z."membershipVersion"::text,z."portalUserId"::text,z."termsReceiptId"::text)=
   (m->>'membershipId',m->>'membershipVersion',m->>'portalUserId',m->>'termsReceiptId');
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact current named representation disclosure required' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM public."NativeRepresentationAcknowledgement" z WHERE
  (z."firmId",z."clientId",z."engagementId",z."reviewId",z."portalUserId",z."artifactSha256")=
  (f,c,g,sh.id,sh."portalUserId",d."artifactSha256") AND z.reviewed AND z."createdAt">=sh."createdAt";
 IF NOT FOUND THEN RAISE EXCEPTION 'Acknowledge the exact current representation before providing a scan' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('engagementId',g,'deliverableId',d.id,'reviewId',sh.id,'letterSha256',d."artifactSha256"::text,
  'sourceDigest',d."sourceDigest"::text,'mandateId',pol."mandateId",'membershipId',m->>'membershipId','membershipVersion',m->>'membershipVersion',
  'portalUserId',sh."portalUserId",'termsReceiptId',sh."termsReceiptId",'termsVersion',m->>'termsVersion','termsDigest',m->>'termsDigest',
  'acknowledgementId',a.id,'preparedBy',d."actorUserId",'disclosedBy',sh."actorUserId");
END $$;

CREATE FUNCTION public.native_representation_scan_projection(f uuid,c uuid,g uuid,p uuid,scope jsonb,staff boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE x public."NativeRepresentationScan"%ROWTYPE; v public."NativeRepresentationScanVerification"%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO x FROM public."NativeRepresentationScan" z WHERE
  (z."firmId",z."clientId",z."engagementId",z."policyId",z."reviewId")=(f,c,g,p,(scope->>'reviewId')::uuid);
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF (x."deliverableId"::text,x."acknowledgementId"::text,x."mandateId"::text,x."membershipId"::text,x."membershipVersion"::text,
   x."consentReceiptId"::text,x."actorPortalUserId"::text,x."letterSha256"::text,x."sourceDigest"::text,x."scanSha256"::text)
 IS DISTINCT FROM (scope->>'deliverableId',scope->>'acknowledgementId',scope->>'mandateId',scope->>'membershipId',scope->>'membershipVersion',
  scope->>'termsReceiptId',scope->>'portalUserId',scope->>'letterSha256',scope->>'sourceDigest',encode(sha256(x.content),'hex'))
 THEN RAISE EXCEPTION 'Exact uploaded representation scan no longer current' USING ERRCODE='40001'; END IF;
 SELECT * INTO v FROM public."NativeRepresentationScanVerification" z WHERE
  (z."firmId",z."clientId",z."engagementId",z."policyId",z."scanId")=(f,c,g,p,x.id);
 IF FOUND AND ((v."letterSha256",v."scanSha256",v.reviewed) IS DISTINCT FROM (x."letterSha256",x."scanSha256",true)
  OR v.receipt->>'scanSha256' IS DISTINCT FROM x."scanSha256"::text
  OR v.receipt->>'verificationId' IS DISTINCT FROM v.id::text)
 THEN RAISE EXCEPTION 'Retained scan verification failed its exact lineage' USING ERRCODE='23514'; END IF;
 result:=jsonb_build_object('scanId',x.id,'scanSha256',x."scanSha256"::text,'signatory',x.signatory,'byteCount',octet_length(x.content),
  'uploadedAt',x."uploadedAt",'verificationId',v.id,'status',CASE WHEN v.id IS NULL THEN 'PENDING' ELSE 'MANUALLY_VERIFIED' END);
 IF staff THEN RETURN result||jsonb_build_object('verificationActorUserId',v."actorUserId",'verifiedAt',v."verifiedAt",
  'verificationReasonSha256',CASE WHEN v.id IS NOT NULL THEN encode(sha256(convert_to(v.reason,'UTF8')),'hex') END); END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.native_representation_scan_portal(f uuid,c uuid,g uuid,u uuid,s uuid,p uuid,k uuid,
 mode text,expected_letter_sha text,signatory_text text,bytes bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; policy public."NativeRepresentationScanPolicy"%ROWTYPE; li jsonb; found_scan jsonb;
 previous_row public."NativeRepresentationScan"%ROWTYPE; digest text; name text;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR mode IS NULL OR mode NOT IN ('STATE','UPLOAD') OR u IS NULL OR s IS NULL OR k IS NULL THEN
  RAISE EXCEPTION 'Exact current portal representation scan session required' USING ERRCODE='42501'; END IF;
 ctx:=public.native_shared_pbc_context(f,c,g);
 policy:=public.native_representation_scan_policy(f,c,g,p);
 li:=public.native_representation_scan_letter(f,c,g,policy,k,u,s,ctx);
 found_scan:=public.native_representation_scan_projection(f,c,g,p,li,false);
 IF mode='UPLOAD' THEN
  IF coalesce(expected_letter_sha,'') !~ '^[a-f0-9]{64}$' OR bytes IS NULL
   OR octet_length(bytes) NOT BETWEEN 32 AND 10485760 OR substring(bytes,1,5)<>decode('255044462d','hex')
   OR position(convert_to('%%EOF','UTF8') IN substring(bytes,greatest(octet_length(bytes)-2047,1)))=0
   OR position(convert_to('/Encrypt','UTF8') IN bytes)>0
   OR public.native_manual_procedure_text(btrim(signatory_text),200,false) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Exact bounded readable unencrypted PDF and signatory required' USING ERRCODE='22023'; END IF;
  IF expected_letter_sha IS DISTINCT FROM li->>'letterSha256' THEN
   RAISE EXCEPTION 'Exact original acknowledged representation hash changed' USING ERRCODE='40001'; END IF;
  name:=btrim(signatory_text);
  IF name IS DISTINCT FROM policy."authorizedSignatory" THEN RAISE EXCEPTION 'Exact authorized management signatory required' USING ERRCODE='42501'; END IF;
  digest:=encode(sha256(bytes),'hex');
  IF digest=expected_letter_sha THEN RAISE EXCEPTION 'Source document and submitted scan are different purposes' USING ERRCODE='22023'; END IF;
  IF found_scan IS NOT NULL THEN
   SELECT * INTO STRICT previous_row FROM public."NativeRepresentationScan" z WHERE z.id=(found_scan->>'scanId')::uuid;
   IF (previous_row."actorPortalUserId",previous_row."actorPortalSessionId",previous_row."scanSha256"::text,previous_row.signatory,previous_row.content)
   IS DISTINCT FROM (u,s,digest,name,bytes) THEN
    RAISE EXCEPTION 'A different representation scan already exists' USING ERRCODE='23505'; END IF;
  ELSE
   INSERT INTO public."NativeRepresentationScan"(id,"firmId","clientId","engagementId","policyId","deliverableId","reviewId","acknowledgementId",
    "mandateId","membershipId","membershipVersion","consentReceiptId","actorPortalUserId","actorPortalSessionId","letterSha256","sourceDigest",
    "scanSha256",signatory,content,"uploadedAt")
   VALUES(gen_random_uuid(),f,c,g,p,k,(li->>'reviewId')::uuid,(li->>'acknowledgementId')::uuid,policy."mandateId",
    (li->>'membershipId')::uuid,(li->>'membershipVersion')::int,(li->>'termsReceiptId')::uuid,u,s,expected_letter_sha,
    li->>'sourceDigest',digest,name,bytes,clock_timestamp());
   found_scan:=public.native_representation_scan_projection(f,c,g,p,li,false);
  END IF;
 ELSIF expected_letter_sha IS NOT NULL OR signatory_text IS NOT NULL OR bytes IS NOT NULL THEN
  RAISE EXCEPTION 'Exact scan state request required' USING ERRCODE='22023'; END IF;
 RETURN jsonb_build_object('nativeRepresentationScanOnly',true,'engagementId',g,'deliverableId',k,'reviewId',li->>'reviewId',
  'letterSha256',li->>'letterSha256','termsVersion',li->>'termsVersion','termsDigest',li->>'termsDigest','scan',found_scan,
  'canUpload',found_scan IS NULL,'authorizedSignatory',policy."authorizedSignatory");
END $$;

CREATE FUNCTION public.native_representation_scan_staff(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,p uuid,k uuid,
 mode text,expected_scan_sha text,reason_text text,reviewed boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; pol public."NativeRepresentationScanPolicy"%ROWTYPE; proof jsonb; li jsonb; found_scan jsonb; terms jsonb;
 x public."NativeRepresentationScan"%ROWTYPE; v public."NativeRepresentationScanVerification"%ROWTYPE;
 ver uuid; at_time timestamptz; body jsonb; why text;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR mode IS NULL OR mode NOT IN ('STATE','DOWNLOAD','VERIFY')
  OR k IS NULL OR u IS NULL OR s IS NULL OR e IS NULL
 THEN RAISE EXCEPTION 'Current appointed Partner context required' USING ERRCODE='42501'; END IF;
 ctx:=public.native_shared_pbc_context(f,c,g);
 pol:=public.native_representation_scan_policy(f,c,g,p);
 proof:=public.native_representation_scan_partner(f,c,g,u,s,e,pol);
 IF mode='STATE' THEN
  li:=public.native_representation_scan_letter(f,c,g,pol,k,NULL,NULL,ctx);
 ELSE
  SELECT * INTO x FROM public."NativeRepresentationScan" z WHERE (z."firmId",z."clientId",z."engagementId",z."policyId",z.id)=(f,c,g,p,k);
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact scoped representation scan required' USING ERRCODE='42501'; END IF;
  li:=public.native_representation_scan_letter(f,c,g,pol,x."deliverableId",NULL,NULL,ctx);
 END IF;
 found_scan:=public.native_representation_scan_projection(f,c,g,p,li,true);
 -- Internal transport evidence only; the controller never projects configured-term pins.
 terms:=jsonb_build_object('termsVersion',li->>'termsVersion','termsDigest',li->>'termsDigest');
 IF mode='VERIFY' THEN
  IF reviewed IS DISTINCT FROM true OR coalesce(expected_scan_sha,'') !~ '^[a-f0-9]{64}$'
    OR length(btrim(reason_text)) NOT BETWEEN 10 AND 2000
    OR public.native_manual_procedure_text(btrim(reason_text),2000,false) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'Manual signature, authority and completeness review reason required' USING ERRCODE='22023'; END IF;
  IF expected_scan_sha IS DISTINCT FROM found_scan->>'scanSha256' OR found_scan->>'scanId' IS DISTINCT FROM k::text THEN
   RAISE EXCEPTION 'Exact reviewed representation scan digest changed' USING ERRCODE='40001'; END IF;
  IF u::text IN (li->>'preparedBy',li->>'disclosedBy') THEN
   RAISE EXCEPTION 'Independent appointed Partner required for scan verification' USING ERRCODE='42501'; END IF;
  why:=btrim(reason_text);
  SELECT * INTO v FROM public."NativeRepresentationScanVerification" z WHERE
   (z."firmId",z."clientId",z."engagementId",z."policyId",z."scanId")=(f,c,g,p,k);
  IF FOUND THEN
   IF (v."actorUserId",v."actorSessionId",v."actorEpoch",v."scanSha256"::text,v.reason,v.reviewed)
    IS DISTINCT FROM (u,s,e,expected_scan_sha,why,true) THEN
    RAISE EXCEPTION 'A different manual verification is already retained' USING ERRCODE='23505'; END IF;
   RETURN v.receipt||terms;
  END IF;
  ver:=gen_random_uuid();at_time:=clock_timestamp();
  body:=jsonb_build_object('nativeRepresentationScanOnly',true,'scanId',k,'verificationId',ver,'scanSha256',expected_scan_sha,
   'verificationActorUserId',u,'verificationReasonSha256',encode(sha256(convert_to(why,'UTF8')),'hex'),
   'verifiedAt',at_time,'status','MANUALLY_VERIFIED');
  INSERT INTO public."NativeRepresentationScanVerification"(id,"firmId","clientId","engagementId","scanId","policyId","assignmentId",
   "assignmentReceiptId","certificationId","certificationReviewId","actorUserId","actorSessionId","actorEpoch","letterSha256","scanSha256",
   "signatoryAuthorityDigest",reason,reviewed,"verifiedAt",receipt)
  VALUES(ver,f,c,g,k,p,pol."assignmentId",pol."assignmentReceiptId",pol."certificationId",pol."certificationReviewId",u,s,e,
   li->>'letterSha256',expected_scan_sha,pol."signatoryAuthorityDigest",why,true,at_time,body);
  RETURN body||terms;
 END IF;
 IF expected_scan_sha IS NOT NULL OR reason_text IS NOT NULL OR reviewed IS NOT NULL THEN
  RAISE EXCEPTION 'Exact read-only representation scan request required' USING ERRCODE='22023'; END IF;
 IF mode='DOWNLOAD' THEN
  IF found_scan->>'scanId' IS DISTINCT FROM k::text OR x."scanSha256"::text IS DISTINCT FROM found_scan->>'scanSha256' THEN
   RAISE EXCEPTION 'Exact current representation scan changed' USING ERRCODE='40001'; END IF;
  RETURN jsonb_build_object('contentBase64',replace(encode(x.content,'base64'),chr(10),''),'byteCount',octet_length(x.content),
   'fileName','Management-signed-LOR-'||k::text||'.pdf','scanSha256',x."scanSha256"::text)||terms;
 END IF;
 RETURN jsonb_build_object('nativeRepresentationScanOnly',true,'engagementId',g,'deliverableId',li->>'deliverableId','reviewId',li->>'reviewId',
  'letterSha256',li->>'letterSha256','scan',found_scan,
  'canVerify',found_scan IS NOT NULL AND found_scan->>'verificationId' IS NULL AND u::text NOT IN (li->>'preparedBy',li->>'disclosedBy'))||terms;
END $$;
CREATE FUNCTION public.native_representation_scan_locator(p uuid,kind text,k uuid,u uuid,f uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 IF (p IS NULL OR k IS NULL OR u IS NULL OR kind IS NULL) THEN RETURN NULL; END IF;
 IF kind='PORTAL_DRAFT' THEN
  SELECT jsonb_build_object('firmId',d."firmId",'clientId',d."clientId",'engagementId',d."engagementId")
  INTO result FROM public."NativeRepresentationDraft" d JOIN public."NativeRepresentationScanPolicy" z ON
   (z."firmId",z."clientId",z."engagementId",z."representationPolicyId",z.id)=(d."firmId",d."clientId",d."engagementId",d."policyId",p)
  JOIN public."NativeRepresentationDisclosure" sh ON
   (sh."firmId",sh."clientId",sh."engagementId",sh."draftId",sh."mandateId",sh."portalUserId")=(d."firmId",d."clientId",d."engagementId",d.id,z."mandateId",u)
  JOIN public."NativeRepresentationAcknowledgement" a ON
   (a."firmId",a."clientId",a."engagementId",a."reviewId",a."portalUserId",a."artifactSha256")=
   (d."firmId",d."clientId",d."engagementId",sh.id,u,d."artifactSha256")
  WHERE d.id=k AND a.reviewed AND (f IS NULL OR d."firmId"=f);
 ELSIF kind IN ('STAFF_DRAFT','STAFF_SCAN') AND f IS NOT NULL THEN
  SELECT jsonb_build_object('firmId',z."firmId",'clientId',z."clientId",'engagementId',z."engagementId") INTO result
  FROM public."NativeRepresentationScanPolicy" z JOIN public."EngagementStaffAssignment" a ON
   (a."firmId",a."clientId",a."engagementId",a.id,a."userId",a."staffingLevel")=(f,z."clientId",z."engagementId",z."assignmentId",u,'ENGAGEMENT_PARTNER')
  WHERE (z."firmId",z.id)=(f,p) AND a."revokedAt" IS NULL AND
   ((kind='STAFF_SCAN' AND EXISTS(SELECT 1 FROM public."NativeRepresentationScan" x WHERE
     (x."firmId",x."clientId",x."engagementId",x."policyId",x.id)=(f,z."clientId",z."engagementId",p,k)))
    OR (kind='STAFF_DRAFT' AND EXISTS(SELECT 1 FROM public."NativeRepresentationDraft" x WHERE
     (x."firmId",x."clientId",x."engagementId",x."policyId",x.id)=(f,z."clientId",z."engagementId",z."representationPolicyId",k))));
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.native_representation_scan_policy_revoke_lock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE x public."NativeRepresentationScanPolicy"%ROWTYPE;
BEGIN
 SELECT * INTO x FROM public."NativeRepresentationScanPolicy" z WHERE z.id=NEW."policyId";
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact representation scan policy required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Firm" z WHERE z.id=x."firmId" FOR SHARE;
 PERFORM 1 FROM public."Client" z WHERE (z."firmId",z.id)=(x."firmId",x."clientId") FOR UPDATE;
 PERFORM 1 FROM public."Engagement" z WHERE (z."firmId",z."clientId",z.id)=(x."firmId",x."clientId",x."engagementId") FOR UPDATE;
 NEW."createdAt":=clock_timestamp(); RETURN NEW;
END $$;
CREATE TRIGGER native_representation_scan_policy_revoke_lock BEFORE INSERT ON public."NativeRepresentationScanPolicyRevocation"
 FOR EACH ROW EXECUTE FUNCTION public.native_representation_scan_policy_revoke_lock();

DO $$
DECLARE sig regprocedure;
BEGIN
 FOR sig IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND left(p.proname,27)='native_representation_scan_'
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',sig); END LOOP;
END $$;
COMMIT;
