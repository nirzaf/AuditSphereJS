-- D33: finish an audit with the rights that a team role gives (docs/parity D-P88), and take the management representation
-- letter out of its test set-up (docs/parity D-P89). Existing rows keep their meaning. Nothing is deleted.
BEGIN;

-- Change one phrase of a function and leave the rest alone. The change stops when the phrase is not there as often as expected.
CREATE FUNCTION pg_temp.amend(fn text, was text, becomes text, expected integer DEFAULT 1) RETURNS void
LANGUAGE plpgsql AS $amend$
DECLARE def text; found integer;
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO STRICT def FROM pg_catalog.pg_proc p
  WHERE p.pronamespace='public'::regnamespace AND p.proname=fn;
 found:=(length(def)-length(replace(def,was,'')))/length(was);
 IF found<>expected THEN RAISE EXCEPTION 'Function % has the phrase % times instead of %',fn,found,expected; END IF;
 EXECUTE replace(def,was,becomes);
END $amend$;

-- 1. A manager (seat REVIEWER) may review what a preparer made. The seats stay apart, so nobody reviews their own work, and the
--    checks on the staff grade stay. Only a Partner ratifies materiality.
SELECT pg_temp.amend('native_difference_authority',
 $q$usr.role=CASE WHEN a IN ('DECLARE','AGGREGATE') THEN 'PREPARER' ELSE 'APPROVER' END$q$,
 $q$CASE WHEN a IN ('DECLARE','AGGREGATE') THEN usr.role='PREPARER' WHEN a='RATIFY_MATERIALITY' THEN usr.role='APPROVER' ELSE usr.role IN ('REVIEWER','APPROVER') END$q$);
SELECT pg_temp.amend('native_tb_schedule_authority',
 $q$usr.role=CASE WHEN a IN ('PREPARE','SAMPLE') THEN 'PREPARER' ELSE 'APPROVER' END$q$,
 $q$CASE WHEN a IN ('PREPARE','SAMPLE') THEN usr.role='PREPARER' ELSE usr.role IN ('REVIEWER','APPROVER') END$q$);
SELECT pg_temp.amend('native_bank_schedule_authority',
 $q$usr.role=CASE WHEN a IN ('PREPARE_LEDGER','PREPARE_STATEMENT','RECONCILE') THEN 'PREPARER' ELSE 'APPROVER' END$q$,
 $q$CASE WHEN a IN ('PREPARE_LEDGER','PREPARE_STATEMENT','RECONCILE') THEN usr.role='PREPARER' ELSE usr.role IN ('REVIEWER','APPROVER') END$q$);
SELECT pg_temp.amend('native_gl_cutoff_authority',
 $q$usr.role=CASE WHEN a IN ('PREPARE_SCHEDULE','SAMPLE','RECORD_CUTOFF') THEN 'PREPARER' ELSE 'APPROVER' END$q$,
 $q$CASE WHEN a IN ('PREPARE_SCHEDULE','SAMPLE','RECORD_CUTOFF') THEN usr.role='PREPARER' ELSE usr.role IN ('REVIEWER','APPROVER') END$q$);
SELECT pg_temp.amend('native_booked_source_authority',$q$usr.role='APPROVER'$q$,$q$usr.role IN ('REVIEWER','APPROVER')$q$);
SELECT pg_temp.amend(fn,$q$IF role_name='APPROVER' THEN$q$,$q$IF role_name<>'PREPARER' THEN$q$)
 FROM unnest(ARRAY['native_bank_schedule_authority','native_gl_cutoff_authority','native_booked_source_authority']) fn;
SELECT pg_temp.amend('native_management_letter_staff',
 $q$role_name:=CASE WHEN a='DRAFT' THEN 'PREPARER' ELSE 'APPROVER' END;$q$,
 $q$SELECT x.role INTO role_name FROM public."User" x WHERE x.id=u AND CASE WHEN a='DRAFT' THEN x.role='PREPARER' ELSE x.role IN ('REVIEWER','APPROVER') END;$q$);
SELECT pg_temp.amend('native_manual_procedure_authority',
 $q$((allowed_role IS NULL AND role IN ('PREPARER','APPROVER')) OR role=allowed_role)$q$,
 $q$((allowed_role IS NULL AND role IN ('PREPARER','REVIEWER','APPROVER')) OR role=allowed_role OR (allowed_role='APPROVER' AND role='REVIEWER'))$q$);
SELECT pg_temp.amend('native_manual_procedure_authority',$q$AND allowed_role='APPROVER' THEN$q$,$q$AND allowed_role<>'PREPARER' THEN$q$,2);
SELECT pg_temp.amend('native_going_concern_state',$q$role='APPROVER'$q$,$q$role IN ('REVIEWER','APPROVER')$q$);
SELECT pg_temp.amend('native_variance_state',$q$role='APPROVER'$q$,$q$role IN ('REVIEWER','APPROVER')$q$);
SELECT pg_temp.amend('native_supplemental_procedure_state',$q$staffrole NOT IN ('PREPARER','APPROVER')$q$,$q$staffrole NOT IN ('PREPARER','REVIEWER','APPROVER')$q$);
SELECT pg_temp.amend('native_supplemental_procedure_state',$q$can_r:=staffrole='APPROVER'$q$,$q$can_r:=staffrole IN ('REVIEWER','APPROVER')$q$);

-- 2. CURRENT 4.2.4: the manager calculates materiality and the Partner approves it. The register of differences only knew a manager
--    as approver, so it stayed closed after a Partner's approval. That Partner may also ratify the amount for the register.
SELECT pg_temp.amend('native_difference_planning',$q$(x."firmId",x."userId",x.grade)=(f,a."approvedBy",'AUDIT_MANAGER')$q$,
 $q$(x."firmId",x."userId")=(f,a."approvedBy") AND x.grade IN ('AUDIT_MANAGER','ENGAGEMENT_PARTNER')$q$);
SELECT pg_temp.amend('native_difference_preview',$q$u IN ((p->>'materialityAuthorId')::uuid,(p->>'materialityApproverId')::uuid)$q$,
 $q$u=(p->>'materialityAuthorId')::uuid$q$);
SELECT pg_temp.amend('native_difference_snapshot',$q$partner."actorUserId" IN ((p->>'materialityAuthorId')::uuid,(p->>'materialityApproverId')::uuid)$q$,
 $q$partner."actorUserId"=(p->>'materialityAuthorId')::uuid$q$);

-- 3. The representation letter. A row without an approver was written in the application: whoever shares the letter approves it,
--    and that is never the person who prepared it. Earlier rows name their approver and keep their rules.
ALTER TABLE public."NativeRepresentationPolicy" ALTER COLUMN "approvedByUserId" DROP NOT NULL,
 DROP CONSTRAINT "NativeRepresentationPolicy_check",
 DROP CONSTRAINT "NativeRepresentationPolicy_templateVersion_check",
 DROP CONSTRAINT "NativeRepresentationPolicy_firmId_clientId_engagementId_act_key",
 ADD CONSTRAINT native_representation_policy_period CHECK (("approvedByUserId" IS NULL OR "authoredByUserId"<>"approvedByUserId")
  AND "validUntil">"validFrom" AND "validUntil"<="validFrom"+interval '400 days'),
 ADD CONSTRAINT native_representation_policy_version CHECK ("templateVersion"~'^(LOCAL-)?REPRESENTATION-[A-Z0-9_-]{1,40}$');
CREATE INDEX native_representation_policy_newest ON public."NativeRepresentationPolicy"("engagementId","createdAt" DESC);
ALTER TABLE public."NativeRepresentationMandate" ALTER COLUMN "approvedByUserId" DROP NOT NULL,
 DROP CONSTRAINT "NativeRepresentationMandate_check",
 ADD CONSTRAINT native_representation_mandate_period CHECK ("validUntil">"validFrom" AND "validUntil"<="validFrom"+interval '400 days'),
 ADD COLUMN "signatoryName" varchar(200),ADD COLUMN "signatoryPosition" varchar(200),ADD COLUMN "authorityStatement" varchar(2000),
 ADD CONSTRAINT native_representation_mandate_signatory CHECK (CASE WHEN "approvedByUserId" IS NULL THEN
  length(btrim("signatoryName"))>=2 AND length(btrim("signatoryPosition"))>=2 AND length(btrim("authorityStatement"))>=10
  AND "signatoryName" IS NOT NULL AND "signatoryPosition" IS NOT NULL AND "authorityStatement" IS NOT NULL
  AND "authorityEvidenceSha256"::text=encode(sha256(convert_to("authorityStatement",'UTF8')),'hex') ELSE true END);
ALTER TABLE public."NativeRepresentationScanPolicy" ALTER COLUMN "approvedByUserId" DROP NOT NULL,
 ALTER COLUMN "assignmentId" DROP NOT NULL,ALTER COLUMN "assignmentReceiptId" DROP NOT NULL,ALTER COLUMN "certificationId" DROP NOT NULL,
 ALTER COLUMN "certificationReviewId" DROP NOT NULL,ALTER COLUMN "certificationSourceDigest" DROP NOT NULL,
 DROP CONSTRAINT "NativeRepresentationScanPolicy_check",
 ADD CONSTRAINT native_representation_scan_policy_period CHECK ("validUntil">"validFrom" AND "validUntil"<="validFrom"+interval '400 days'),
 ADD CONSTRAINT native_representation_scan_policy_examiner CHECK (("approvedByUserId" IS NULL)=("assignmentId" IS NULL)
  AND ("approvedByUserId" IS NULL)=("assignmentReceiptId" IS NULL) AND ("approvedByUserId" IS NULL)=("certificationId" IS NULL)
  AND ("approvedByUserId" IS NULL)=("certificationReviewId" IS NULL) AND ("approvedByUserId" IS NULL)=("certificationSourceDigest" IS NULL));
ALTER TABLE public."NativeRepresentationScanVerification" ALTER COLUMN "assignmentReceiptId" DROP NOT NULL,
 ALTER COLUMN "certificationId" DROP NOT NULL,ALTER COLUMN "certificationReviewId" DROP NOT NULL;
-- An unreadable or unsigned copy goes back to the client with a reason, and the client uploads another one. Both stay on file.
ALTER TABLE public."NativeRepresentationScan" DROP CONSTRAINT "NativeRepresentationScan_reviewId_key";
CREATE INDEX native_representation_scan_newest ON public."NativeRepresentationScan"("reviewId","uploadedAt" DESC);
CREATE TABLE public."NativeRepresentationScanReturn" (
 "scanId" uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
 reason varchar(2000) NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 2000 AND reason=btrim(reason)),
 "returnedAt" timestamptz(6) NOT NULL,
 FOREIGN KEY("firmId","clientId","engagementId","scanId") REFERENCES public."NativeRepresentationScan"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
REVOKE ALL ON public."NativeRepresentationScanReturn" FROM PUBLIC;
CREATE TRIGGER native_representation_scan_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeRepresentationScanReturn"
 FOR EACH STATEMENT EXECUTE FUNCTION public.native_representation_immutable();
CREATE TRIGGER closed_file_read_only BEFORE INSERT OR UPDATE OR DELETE ON public."NativeRepresentationScanReturn"
 FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change();

-- The letter is signed at the end of the work, so it also moves while the Partner decides on the report.
CREATE FUNCTION public.native_representation_context(f uuid,c uuid,g uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb;
BEGIN
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) AND status='ACTIVE' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Representation client is not currently active' USING ERRCODE='42501'; END IF;
 SELECT jsonb_build_object('activationId',a.id,'engagementVersion',e.version,'inputGeneration',cl."inputGeneration"::text,
    'periodStart',e."periodStart"::text,'periodEnd',e."periodEnd"::text,'serviceRoute',e."serviceRoute")
 INTO ctx FROM public."Engagement" e
 JOIN public."Client" cl ON (cl."firmId",cl.id)=(f,c)
 JOIN public."EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(f,c,g)
 JOIN public."ClientPortalIntent" i ON (i."firmId",i."clientId",i."activatedEngagementId")=(f,c,g)
 WHERE (e."firmId",e."clientId",e.id)=(f,c,g)
  AND e."serviceRoute"='FinancialStatementAudit'
  AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL')
  AND a."resultGeneration"<=e.version AND i.state='READY_TO_INVITE'
  AND e."periodStart" IS NOT NULL AND e."periodEnd" IS NOT NULL
 FOR UPDATE OF e;
 IF ctx IS NULL OR EXISTS(SELECT 1 FROM public."EngagementHold" x WHERE
  (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x."releasedAt" IS NULL)
  THEN RAISE EXCEPTION 'The representation letter requires the current active unheld audit' USING ERRCODE='23514'; END IF;
 RETURN ctx;
END $$;
REVOKE ALL ON FUNCTION public.native_representation_context(uuid,uuid,uuid) FROM PUBLIC;
SELECT pg_temp.amend(fn,'public.native_shared_pbc_context(','public.native_representation_context(')
 FROM unnest(ARRAY['native_representation_staff','native_representation_portal','native_representation_scan_portal','native_representation_scan_staff']) fn;

SELECT pg_temp.amend('native_representation_staff',$q$x.role='APPROVER')$q$,$q$x.role IN ('REVIEWER','APPROVER'))$q$);
SELECT pg_temp.amend('native_representation_policy',
 $q$FOREACH candidate IN ARRAY ARRAY[x."authoredByUserId",x."approvedByUserId"] LOOP$q$,
 $q$IF x."approvedByUserId" IS NULL AND EXISTS(SELECT 1 FROM public."NativeRepresentationPolicy" v WHERE
  (v."firmId",v."clientId",v."engagementId")=(f,c,g) AND v."createdAt">x."createdAt") THEN
  RAISE EXCEPTION 'A newer representation letter replaces this one' USING ERRCODE='42501'; END IF;
 -- The people who prepare and share a letter written in the application are checked when they do it.
 FOREACH candidate IN ARRAY CASE WHEN x."approvedByUserId" IS NULL THEN ARRAY[]::uuid[] ELSE ARRAY[x."authoredByUserId",x."approvedByUserId"] END LOOP$q$);
SELECT pg_temp.amend('native_representation_mandate',$q$a:=public.native_difference_grade_locked(f,c,g,x."approvedByUserId");$q$,
 $q$IF x."approvedByUserId" IS NOT NULL THEN a:=public.native_difference_grade_locked(f,c,g,x."approvedByUserId"); END IF;$q$);
SELECT pg_temp.amend('native_representation_mandate',
 $q$IF a IS NULL OR (a->>'rank')::int<3 OR NOT EXISTS(SELECT 1 FROM public."User" uu WHERE uu.id=x."approvedByUserId" AND uu.active AND uu.role='APPROVER') THEN$q$,
 $q$IF x."approvedByUserId" IS NOT NULL AND (a IS NULL OR (a->>'rank')::int<3 OR NOT EXISTS(SELECT 1 FROM public."User" uu WHERE uu.id=x."approvedByUserId" AND uu.active AND uu.role='APPROVER')) THEN$q$);
SELECT pg_temp.amend('native_representation_locator',$q$(d."firmId",d."clientId",d."engagementId",'APPROVER',u)$q$,
 $q$(d."firmId",d."clientId",d."engagementId",m.role,u)$q$);
SELECT pg_temp.amend('native_representation_locator',$q$a.active AND a.role='APPROVER'$q$,
 $q$a.active AND a.role=m.role AND a.role IN ('REVIEWER','APPROVER')$q$);

-- The facts a letter rests on. A new fact makes the letter out of date. A later stage of the same audit does not.
CREATE OR REPLACE FUNCTION public.native_representation_model(f uuid,c uuid,g uuid,p uuid,ctx jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE pol public."NativeRepresentationPolicy"%ROWTYPE; man public."NativeRepresentationMandate"%ROWTYPE;
 dif jsonb; planning jsonb; head record; nm record; v jsonb; act uuid;
BEGIN
 pol:=public.native_representation_policy(f,c,g,p,ctx); act:=pol."activationId";
 SELECT coalesce(nullif(btrim(cl."legalName"),''),nullif(btrim(cl.name),'')) AS "clientName", fp."legalName" AS "firmName",
  fp.version AS "firmProfileVersion"
 INTO nm FROM public."Client" cl CROSS JOIN LATERAL(
  SELECT v."legalName",v.version FROM public."FirmCommercialProfile" v WHERE v."firmId"=f ORDER BY v.version DESC LIMIT 1
 ) fp WHERE (cl."firmId",cl.id)=(f,c) AND cl.status='ACTIVE';
 IF NOT FOUND OR nm."clientName" IS NULL OR nullif(btrim(nm."firmName"),'') IS NULL THEN
  RAISE EXCEPTION 'Current named legal engagement facts required' USING ERRCODE='23514'; END IF;
 v:=jsonb_build_object('version','NATIVE_REPRESENTATION_PREISSUE_V1','policyId',p,'activationId',act,
  'clientName',nm."clientName",'firmName',nm."firmName",'firmProfileVersion',nm."firmProfileVersion",
  'periodStart',ctx->>'periodStart','periodEnd',ctx->>'periodEnd','inputGeneration',ctx->>'inputGeneration',
  'templateVersion',pol."templateVersion",'templateSha256',pol."templateSha256"::text,'approvedTemplateSections',pol."templateText"::jsonb,
  'templateApprovalEvidenceSha256',pol."approvalEvidenceSha256"::text,'completionReadiness',NULL,'releaseAvailable',false);
 SELECT * INTO man FROM public."NativeRepresentationMandate" x WHERE (x."firmId",x."clientId",x."engagementId",x."policyId")=(f,c,g,p);
 IF man."signatoryName" IS NOT NULL THEN
  v:=v||jsonb_build_object('signatoryName',man."signatoryName",'signatoryPosition',man."signatoryPosition"); END IF;

 IF NOT EXISTS(SELECT 1 FROM public."NativeAuditDifferenceEvent" x WHERE
  (x."firmId",x."clientId",x."engagementId",x.action)=(f,c,g,'DECLARE')) THEN
  planning:=public.native_difference_planning(f,c,g);
  IF planning IS NULL THEN RAISE EXCEPTION 'Current approved materiality is required' USING ERRCODE='23514'; END IF;
  RETURN v||jsonb_build_object('planningDigest',public.native_manual_procedure_hash(planning),'accountingGeneration',planning->>'accountingGeneration',
   'materialityAssessmentId',planning->>'assessmentId','differenceAssessmentId',NULL,'differenceReviewId',NULL,'differenceReviewHash',NULL,
   'differencePopulationHash',NULL,'differenceRatificationId',NULL,'uncorrectedCount',0,'grossUncorrected','0.000000','netUncorrected','0.000000',
   'currency',planning->>'currency');
 END IF;

 dif:=public.native_difference_snapshot(f,c,g,act,true);
 IF dif IS NULL OR (dif->>'rowCount')::int NOT BETWEEN 1 AND 500 THEN
  RAISE EXCEPTION 'Current complete independently evaluated representations difference basis required' USING ERRCODE='23514'; END IF;
 SELECT a.id AS "assessmentId",r.id AS "reviewId",r."requestHash",a."populationHash",a."ratificationId"
 INTO head FROM public."NativeDifferenceAggregateEvent" a JOIN public."NativeDifferenceAggregateEvent" r ON
  (r."firmId",r."clientId",r."engagementId",r."assessmentId",r.action,r.revision)=(f,c,g,a.id,'REVIEW',2)
 WHERE (a."firmId",a."clientId",a."engagementId",a."activationId",a.action)=(f,c,g,act,'PREPARE')
  AND r."activationId"=act AND r."actorUserId"<>a."actorUserId" AND r.reviewed AND a.reviewed
  AND a."populationHash"::text=dif->>'populationHash' AND a.snapshot=dif->'__snapshot'
  AND (a."populationHash",a.snapshot,a."ratificationId")=(r."populationHash",r.snapshot,r."ratificationId")
 ORDER BY r."createdAt" DESC,r.id DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current independent aggregate review required' USING ERRCODE='23514'; END IF;
 RETURN v||jsonb_build_object('planningDigest',public.native_manual_procedure_hash(dif#>'{__snapshot,planning}'),
  'accountingGeneration',dif#>>'{__snapshot,planning,accountingGeneration}',
  'materialityAssessmentId',dif->>'materialityAssessmentId','differenceAssessmentId',head."assessmentId",'differenceReviewId',head."reviewId",
  'differenceReviewHash',head."requestHash"::text,'differencePopulationHash',head."populationHash"::text,
  'differenceRatificationId',head."ratificationId",'uncorrectedCount',dif->'rowCount','grossUncorrected',dif->>'grossUncorrected',
  'netUncorrected',dif->>'netUncorrected','currency',dif->>'currency');
END $$;

-- The signed copy. Without a named examiner, the Partner who leads the audit today checks it.
SELECT pg_temp.amend('native_representation_scan_policy',
 $q$SELECT a."userId" INTO partner_user FROM public."EngagementStaffAssignment" a$q$,
 $q$IF q."approvedByUserId" IS NULL THEN RETURN q; END IF;
 SELECT a."userId" INTO partner_user FROM public."EngagementStaffAssignment" a$q$);
CREATE FUNCTION public.native_representation_scan_lead(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE a uuid; t timestamp:=clock_timestamp() AT TIME ZONE 'UTC'; perm text;
BEGIN
 SELECT r.id INTO a FROM public."EngagementStaffAssignment" r JOIN public."User" z ON z.id=u AND z.active AND z.role='APPROVER'
  JOIN public."Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,'APPROVER')
  WHERE (r."firmId",r."clientId",r."engagementId",r."userId",r."staffingLevel",r."membershipRole")=(f,c,g,u,'ENGAGEMENT_PARTNER','APPROVER')
   AND r."revokedAt" IS NULL ORDER BY r."assignedAt" DESC,r.id LIMIT 1 FOR SHARE OF r,z,m;
 IF NOT FOUND OR public.native_difference_grade_locked(f,c,g,u)->>'grade' IS DISTINCT FROM 'ENGAGEMENT_PARTNER' THEN
  RAISE EXCEPTION 'The Partner who leads this audit is required' USING ERRCODE='42501'; END IF;
 PERFORM ss.id FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u) AND ss."revokedAt" IS NULL AND ss."expiresAt">t
  AND e=coalesce((SELECT floor(extract(epoch FROM (max(r."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
   FROM public."IdentitySessionRevocation" r WHERE r."userId"=u),0)
  AND NOT EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" r WHERE r."userId"=u AND r."revokedBefore">ss."createdAt") FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current exact Partner session required' USING ERRCODE='42501'; END IF;
 FOREACH perm IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_REPRESENTATION_SCAN_VERIFY'] LOOP
  PERFORM x.id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
   AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL)) AND (x."engagementId"=g OR x."engagementId" IS NULL)
   AND (perm<>'NATIVE_REPRESENTATION_SCAN_VERIFY' OR (x."clientId",x."engagementId")=(c,g))
   AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current representation scan authority required' USING ERRCODE='42501'; END IF;
 END LOOP;
 RETURN jsonb_build_object('assignmentId',a);
END $$;
REVOKE ALL ON FUNCTION public.native_representation_scan_lead(uuid,uuid,uuid,uuid,uuid,bigint) FROM PUBLIC;
SELECT pg_temp.amend('native_representation_scan_staff',$q$proof:=public.native_representation_scan_partner(f,c,g,u,s,e,pol);$q$,
 $q$proof:=CASE WHEN pol."approvedByUserId" IS NULL THEN public.native_representation_scan_lead(f,c,g,u,s,e)
  ELSE public.native_representation_scan_partner(f,c,g,u,s,e,pol) END;$q$);
SELECT pg_temp.amend('native_representation_scan_locator',
 $q$(a."firmId",a."clientId",a."engagementId",a.id,a."userId",a."staffingLevel")=(f,z."clientId",z."engagementId",z."assignmentId",u,'ENGAGEMENT_PARTNER')$q$,
 $q$(a."firmId",a."clientId",a."engagementId",a.id,a."userId",a."staffingLevel")=(f,z."clientId",z."engagementId",coalesce(z."assignmentId",a.id),u,'ENGAGEMENT_PARTNER')$q$);

CREATE OR REPLACE FUNCTION public.native_representation_scan_projection(f uuid,c uuid,g uuid,p uuid,scope jsonb,staff boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE x public."NativeRepresentationScan"%ROWTYPE; v public."NativeRepresentationScanVerification"%ROWTYPE;
 back public."NativeRepresentationScanReturn"%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO x FROM public."NativeRepresentationScan" z WHERE
  (z."firmId",z."clientId",z."engagementId",z."policyId",z."reviewId")=(f,c,g,p,(scope->>'reviewId')::uuid)
  ORDER BY z."uploadedAt" DESC,z.id DESC LIMIT 1;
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
 SELECT * INTO back FROM public."NativeRepresentationScanReturn" z WHERE z."scanId"=x.id;
 result:=jsonb_build_object('scanId',x.id,'scanSha256',x."scanSha256"::text,'signatory',x.signatory,'byteCount',octet_length(x.content),
  'uploadedAt',x."uploadedAt",'verificationId',v.id,
  'status',CASE WHEN v.id IS NOT NULL THEN 'MANUALLY_VERIFIED' WHEN back."scanId" IS NOT NULL THEN 'RETURNED' ELSE 'PENDING' END)
  ||CASE WHEN back."scanId" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('returnReason',back.reason,'returnedAt',back."returnedAt") END;
 IF staff THEN RETURN result||jsonb_build_object('verificationActorUserId',v."actorUserId",'verifiedAt',v."verifiedAt",
  'verificationReasonSha256',CASE WHEN v.id IS NOT NULL THEN encode(sha256(convert_to(v.reason,'UTF8')),'hex') END); END IF;
 RETURN result;
END $$;
SELECT pg_temp.amend('native_representation_scan_portal',$q$IF found_scan IS NOT NULL THEN$q$,$q$IF found_scan IS NOT NULL AND found_scan->>'status'<>'RETURNED' THEN$q$);
SELECT pg_temp.amend('native_representation_scan_portal',$q$'canUpload',found_scan IS NULL,$q$,$q$'canUpload',found_scan IS NULL OR found_scan->>'status'='RETURNED',$q$);
SELECT pg_temp.amend('native_representation_scan_staff',$q$mode NOT IN ('STATE','DOWNLOAD','VERIFY')$q$,$q$mode NOT IN ('STATE','DOWNLOAD','VERIFY','RETURN')$q$);
SELECT pg_temp.amend('native_representation_scan_staff',$q$IF mode='VERIFY' THEN$q$,$q$IF mode='RETURN' THEN
  IF reviewed IS DISTINCT FROM true OR coalesce(expected_scan_sha,'') !~ '^[a-f0-9]{64}$'
    OR length(btrim(reason_text)) NOT BETWEEN 10 AND 2000
    OR public.native_manual_procedure_text(btrim(reason_text),2000,false) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'A reason for the client is required' USING ERRCODE='22023'; END IF;
  IF expected_scan_sha IS DISTINCT FROM found_scan->>'scanSha256' OR found_scan->>'scanId' IS DISTINCT FROM k::text
    OR found_scan->>'status' NOT IN ('PENDING','RETURNED') THEN
   RAISE EXCEPTION 'Exact reviewed representation scan changed' USING ERRCODE='40001'; END IF;
  IF found_scan->>'status'='RETURNED' THEN
   IF found_scan->>'returnReason' IS DISTINCT FROM btrim(reason_text) THEN
    RAISE EXCEPTION 'The scan was already returned' USING ERRCODE='23505'; END IF;
  ELSE
   INSERT INTO public."NativeRepresentationScanReturn"("scanId","firmId","clientId","engagementId","actorUserId",reason,"returnedAt")
   VALUES(k,f,c,g,u,btrim(reason_text),clock_timestamp());
  END IF;
  RETURN jsonb_build_object('scanId',k,'scanSha256',expected_scan_sha,'status','RETURNED')||terms;
 END IF;
 IF mode='VERIFY' THEN
  IF found_scan->>'status'='RETURNED' THEN RAISE EXCEPTION 'The scan was returned to the client' USING ERRCODE='40001'; END IF;$q$);
-- Whoever prepared the letter never checks the signature on it. Sharing it is part of the Partner's own review.
SELECT pg_temp.amend('native_representation_scan_staff',$q$IF u::text IN (li->>'preparedBy',li->>'disclosedBy') THEN$q$,
 $q$IF u::text=li->>'preparedBy' OR pol."approvedByUserId" IS NOT NULL AND u::text=li->>'disclosedBy' THEN$q$);
SELECT pg_temp.amend('native_representation_scan_staff',
 $q$found_scan->>'verificationId' IS NULL AND u::text NOT IN (li->>'preparedBy',li->>'disclosedBy'))$q$,
 $q$found_scan->>'status'='PENDING' AND u::text<>li->>'preparedBy' AND (pol."approvedByUserId" IS NULL OR u::text<>li->>'disclosedBy'))$q$);
SELECT pg_temp.amend('native_representation_scan_staff',$q$VALUES(ver,f,c,g,k,p,pol."assignmentId",$q$,
 $q$VALUES(ver,f,c,g,k,p,coalesce(pol."assignmentId",(proof->>'assignmentId')::uuid),$q$);
COMMIT;
