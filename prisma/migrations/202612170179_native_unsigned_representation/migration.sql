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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW','NATIVE_MANAGEMENT_LETTER_PREPARE','NATIVE_MANAGEMENT_LETTER_SHARE','NATIVE_REPRESENTATION_PREPARE','NATIVE_REPRESENTATION_DISCLOSE'
));
-- 192 isolated candidate. Deliberately no RoleGrant constraint or default grants here.
CREATE TABLE public."NativeRepresentationPolicy" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"activationId" uuid NOT NULL,
 "templateText" text NOT NULL CHECK(octet_length("templateText") BETWEEN 100 AND 16000),
 "templateSha256" char(64) NOT NULL CHECK("templateSha256"~'^[a-f0-9]{64}$'),"templateVersion" varchar(64) NOT NULL,
 "approvalReference" varchar(160) NOT NULL,"approvalEvidenceSha256" char(64) NOT NULL CHECK("approvalEvidenceSha256"~'^[a-f0-9]{64}$'),
 "authoredByUserId" uuid NOT NULL REFERENCES public."User"(id),"approvedByUserId" uuid NOT NULL REFERENCES public."User"(id),
 "validFrom" timestamptz(6) NOT NULL,"validUntil" timestamptz(6) NOT NULL,"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE("firmId","clientId","engagementId",id),UNIQUE("firmId","clientId","engagementId","activationId"),
 FOREIGN KEY ("firmId","clientId","engagementId","activationId") REFERENCES public."EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CHECK("authoredByUserId"<>"approvedByUserId" AND "validUntil">"validFrom" AND "validUntil"<="validFrom"+interval '30 days'),
 CHECK("templateVersion"~'^LOCAL-REPRESENTATION-[A-Z0-9_-]{1,40}$'),
 CHECK("approvalReference"~'^[A-Za-z0-9][A-Za-z0-9_.-]{2,159}$'),
 CHECK("templateSha256"::text=encode(sha256(convert_to("templateText",'UTF8')),'hex'))
);
CREATE TABLE public."NativeRepresentationPolicyRevocation"(
 "policyId" uuid PRIMARY KEY REFERENCES public."NativeRepresentationPolicy"(id) ON DELETE RESTRICT,
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),reason varchar(2000) NOT NULL CHECK(length(btrim(reason))>=10),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public."NativeRepresentationMandate" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"policyId" uuid NOT NULL UNIQUE,
 "membershipId" uuid NOT NULL,"membershipVersion" integer NOT NULL CHECK("membershipVersion">0),
 "portalUserId" uuid NOT NULL REFERENCES public."PortalUser"(id),
 "termsReceiptId" uuid NOT NULL REFERENCES public."NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
 "termsDigest" char(64) NOT NULL CHECK("termsDigest"~'^[a-f0-9]{64}$'),
 "authorityReference" varchar(160) NOT NULL CHECK("authorityReference"~'^[A-Za-z0-9][A-Za-z0-9_.-]{2,159}$'),
 "authorityEvidenceSha256" char(64) NOT NULL CHECK("authorityEvidenceSha256"~'^[a-f0-9]{64}$'),
 "approvedByUserId" uuid NOT NULL REFERENCES public."User"(id),
 "validFrom" timestamptz(6) NOT NULL,"validUntil" timestamptz(6) NOT NULL,"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE("firmId","clientId","engagementId",id),
 FOREIGN KEY ("firmId","clientId","engagementId","policyId") REFERENCES public."NativeRepresentationPolicy"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY ("firmId","clientId","engagementId","membershipId") REFERENCES public."PortalMembership"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CHECK("validUntil">"validFrom" AND "validUntil"<="validFrom"+interval '30 days')
);
CREATE TABLE public."NativeRepresentationMandateRevocation"(
 "mandateId" uuid PRIMARY KEY REFERENCES public."NativeRepresentationMandate"(id) ON DELETE RESTRICT,
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),reason varchar(2000) NOT NULL CHECK(length(btrim(reason))>=10),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public."NativeRepresentationDraft" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "policyId" uuid NOT NULL,"activationId" uuid NOT NULL,
 version integer NOT NULL CHECK(version BETWEEN 1 AND 100),"artifactDate" date NOT NULL,
 "templateSha256" char(64) NOT NULL CHECK("templateSha256"~'^[a-f0-9]{64}$'),
 "sourceDigest" char(64) NOT NULL CHECK("sourceDigest"~'^[a-f0-9]{64}$'),"sourceModel" jsonb NOT NULL,
 "artifactSha256" char(64) NOT NULL CHECK("artifactSha256"~'^[a-f0-9]{64}$'),"content" bytea NOT NULL,
 "fileName" varchar(96) NOT NULL CHECK("fileName"~'^representation-letter-[a-f0-9-]{36}-v[0-9]{1,3}[.]docx$'),
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),"actorSessionId" uuid NOT NULL,
 "actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[a-f0-9]{64}$'),"requestHash" char(64) NOT NULL CHECK("requestHash"~'^[a-f0-9]{64}$'),
 receipt jsonb NOT NULL,"createdAt" timestamptz(6) NOT NULL,
 UNIQUE("firmId","clientId","engagementId",id),UNIQUE("firmId","clientId","engagementId",version),
 UNIQUE("firmId","clientId","engagementId","policyId","sourceDigest"),
 UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 FOREIGN KEY("firmId","clientId","engagementId","policyId") REFERENCES public."NativeRepresentationPolicy"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","activationId") REFERENCES public."EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CHECK(id="requestId" AND octet_length(content) BETWEEN 200 AND 524288 AND "artifactSha256"::text=encode(sha256(content),'hex'))
);
CREATE TABLE public."NativeRepresentationDisclosure"(
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "draftId" uuid NOT NULL UNIQUE,"mandateId" uuid NOT NULL,"membershipId" uuid NOT NULL,"membershipVersion" integer NOT NULL,
 "portalUserId" uuid NOT NULL REFERENCES public."PortalUser"(id),"termsReceiptId" uuid NOT NULL REFERENCES public."NativePortalTermsConsent"("receiptId"),
 "artifactSha256" char(64) NOT NULL CHECK("artifactSha256"~'^[a-f0-9]{64}$'),"sourceDigest" char(64) NOT NULL CHECK("sourceDigest"~'^[a-f0-9]{64}$'),
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),"actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "requestId" uuid NOT NULL,"reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[a-f0-9]{64}$'),"requestHash" char(64) NOT NULL CHECK("requestHash"~'^[a-f0-9]{64}$'),
 receipt jsonb NOT NULL,"createdAt" timestamptz(6) NOT NULL,
 CONSTRAINT "rep_disclose_1_uk" UNIQUE("firmId","clientId","engagementId",id),CONSTRAINT "rep_disclose_2_uk" UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 FOREIGN KEY("firmId","clientId","engagementId","draftId") REFERENCES public."NativeRepresentationDraft"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","mandateId") REFERENCES public."NativeRepresentationMandate"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","membershipId") REFERENCES public."PortalMembership"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE public."NativeRepresentationAcknowledgement"(
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"reviewId" uuid NOT NULL UNIQUE,
 "portalUserId" uuid NOT NULL REFERENCES public."PortalUser"(id),"portalSessionId" uuid NOT NULL,
 "artifactSha256" char(64) NOT NULL CHECK("artifactSha256"~'^[a-f0-9]{64}$'),reviewed boolean NOT NULL CHECK(reviewed),
 "createdAt" timestamptz(6) NOT NULL,
 FOREIGN KEY("firmId","clientId","engagementId","reviewId") REFERENCES public."NativeRepresentationDisclosure"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

CREATE FUNCTION public.native_representation_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Representation evidence is immutable' USING ERRCODE='23514'; END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['NativeRepresentationPolicy','NativeRepresentationPolicyRevocation','NativeRepresentationMandate',
  'NativeRepresentationMandateRevocation','NativeRepresentationDraft','NativeRepresentationDisclosure','NativeRepresentationAcknowledgement']
 LOOP
  EXECUTE format('CREATE TRIGGER native_representation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.native_representation_immutable()',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
 END LOOP;
END $$;

CREATE FUNCTION public.native_representation_staff(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,lane text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; grade jsonb; cap text; t timestamp; required text[];
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR s IS NULL OR e IS NULL OR lane IS NULL OR lane NOT IN ('PREPARE','DISCLOSE','READ') THEN
  RAISE EXCEPTION 'Current representation authority required' USING ERRCODE='42501'; END IF;
 ctx:=public.native_shared_pbc_context(f,c,g);
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 grade:=public.native_difference_grade_locked(f,c,g,u);
 IF grade IS NULL OR (grade->>'rank')::int<3 OR NOT EXISTS(SELECT 1 FROM public."User" x WHERE x.id=u AND x.role='APPROVER') THEN
  RAISE EXCEPTION 'Current representation Manager authority required' USING ERRCODE='42501'; END IF;
 PERFORM x.id FROM public."StaffSession" x WHERE (x.id,x."userId")=(s,u) AND x."revokedAt" IS NULL AND x."expiresAt">t
 AND e=coalesce((SELECT floor(extract(epoch FROM (max(z."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
  FROM public."IdentitySessionRevocation" z WHERE z."userId"=u),0)
 AND NOT EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" z WHERE z."userId"=u AND z."revokedBefore">x."createdAt") FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current exact staff session required' USING ERRCODE='42501'; END IF;
 required:=CASE lane WHEN 'PREPARE' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_REPRESENTATION_PREPARE']
  WHEN 'DISCLOSE' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_REPRESENTATION_DISCLOSE']
  ELSE ARRAY['ENGAGEMENT_READ'] END;
 FOREACH cap IN ARRAY required LOOP
  PERFORM x.id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,cap)
   AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL)) AND (x."engagementId" IS NULL OR x."engagementId"=g)
   AND (cap NOT LIKE 'NATIVE_%' OR (x."clientId",x."engagementId")=(c,g))
   AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact representation capability required' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF lane='READ' THEN
  PERFORM x.id FROM public."RoleGrant" x WHERE (x."firmId",x."clientId",x."engagementId",x."userId")=(f,c,g,u)
   AND x.capability IN ('NATIVE_REPRESENTATION_PREPARE','NATIVE_REPRESENTATION_DISCLOSE')
   AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact representation read capability required' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN ctx||jsonb_build_object('grade',grade);
END $$;
-- Private current policy: the two authorization identities are not implied by administrator status.
CREATE FUNCTION public.native_representation_policy(f uuid,c uuid,g uuid,p uuid,ctx jsonb) RETURNS public."NativeRepresentationPolicy"
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE x public."NativeRepresentationPolicy"%ROWTYPE; candidate uuid; a jsonb; tpl jsonb; t timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO x FROM public."NativeRepresentationPolicy" v WHERE
  (v."firmId",v."clientId",v."engagementId",v.id,v."activationId")=(f,c,g,p,(ctx->>'activationId')::uuid)
  AND v."validFrom"<=t AND v."validUntil">t FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."NativeRepresentationPolicyRevocation" v WHERE v."policyId"=p) THEN
  RAISE EXCEPTION 'Current independently approved representation policy required' USING ERRCODE='42501'; END IF;
 FOREACH candidate IN ARRAY ARRAY[x."authoredByUserId",x."approvedByUserId"] LOOP
  a:=public.native_difference_grade_locked(f,c,g,candidate);
  IF a IS NULL OR (a->>'rank')::int<3 OR NOT EXISTS(SELECT 1 FROM public."User" uu WHERE uu.id=candidate AND uu.active AND uu.role='APPROVER') THEN
   RAISE EXCEPTION 'Representation template authority no longer current' USING ERRCODE='42501'; END IF;
 END LOOP;
 BEGIN tpl:=x."templateText"::jsonb; EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'Exact representation template required' USING ERRCODE='23514'; END;
 IF jsonb_typeof(tpl) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Exact representation template required' USING ERRCODE='23514'; END IF;
 IF jsonb_array_length(tpl) NOT BETWEEN 1 AND 12 THEN
  RAISE EXCEPTION 'Exact representation template required' USING ERRCODE='23514'; END IF;
 -- Validate one layer at a time; SQL predicate order is not a JSON type guard.
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(tpl) j(v) WHERE jsonb_typeof(j.v) IS DISTINCT FROM 'object'
  OR jsonb_typeof(j.v->'paragraphs') IS DISTINCT FROM 'array' OR jsonb_typeof(j.v->'heading') IS DISTINCT FROM 'string')
 THEN RAISE EXCEPTION 'Exact representation template required' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(tpl) j(v) WHERE (j.v-ARRAY['heading','paragraphs'])<>'{}'::jsonb
  OR public.native_manual_procedure_text(j.v->>'heading',140,false) IS DISTINCT FROM true
  OR jsonb_array_length(j.v->'paragraphs') NOT BETWEEN 1 AND 12
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(j.v->'paragraphs') k(w) WHERE jsonb_typeof(k.w) IS DISTINCT FROM 'string'
   OR public.native_manual_procedure_text(k.w#>>'{}',2000,false) IS DISTINCT FROM true))
 THEN RAISE EXCEPTION 'Exact representation template required' USING ERRCODE='23514'; END IF;
 RETURN x;
END $$;

CREATE FUNCTION public.native_representation_mandate(f uuid,c uuid,g uuid,p uuid,k uuid,u uuid,s uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE x public."NativeRepresentationMandate"%ROWTYPE; a jsonb; tr record; t timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO x FROM public."NativeRepresentationMandate" v WHERE (v."firmId",v."clientId",v."engagementId",v."policyId")=(f,c,g,p)
  AND (k IS NULL OR v.id=k) AND v."validFrom"<=t AND v."validUntil">t FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."NativeRepresentationMandateRevocation" v WHERE v."mandateId"=x.id) THEN RETURN NULL; END IF;
 a:=public.native_difference_grade_locked(f,c,g,x."approvedByUserId");
 IF a IS NULL OR (a->>'rank')::int<3 OR NOT EXISTS(SELECT 1 FROM public."User" uu WHERE uu.id=x."approvedByUserId" AND uu.active AND uu.role='APPROVER') THEN RETURN NULL; END IF;
 IF (u IS NULL)<>(s IS NULL) OR u IS NOT NULL AND u<>x."portalUserId" THEN RETURN NULL; END IF;
 IF public.native_portal_journal_member(f,c,g,x."membershipId",x."termsReceiptId",x."termsDigest",u,s)
  IS DISTINCT FROM x."membershipVersion" THEN RETURN NULL; END IF;
 SELECT z."termsVersion" INTO tr FROM public."PortalFirstSignInReceipt" z WHERE
 (z."firmId",z."clientId",z."engagementId",z.id,z."membershipId",z."portalUserId",z."identityPath")=
 (f,c,g,x."termsReceiptId",x."membershipId",x."portalUserId",'UNOBSERVED');
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('mandateId',x.id,'membershipId',x."membershipId",'membershipVersion',x."membershipVersion",
  'portalUserId',x."portalUserId",'termsReceiptId',x."termsReceiptId",'termsDigest',x."termsDigest"::text,'termsVersion',tr."termsVersion",
  'authorityEvidenceSha256',x."authorityEvidenceSha256"::text,'mandateApproverId',x."approvedByUserId",'mandateGradeId',a->>'gradeAssignmentId');
END $$;

CREATE FUNCTION public.native_representation_model(f uuid,c uuid,g uuid,p uuid,ctx jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE pol public."NativeRepresentationPolicy"%ROWTYPE; dif jsonb; head record; nm record; v jsonb; act uuid;
BEGIN
 pol:=public.native_representation_policy(f,c,g,p,ctx); act:=pol."activationId";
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
 SELECT coalesce(nullif(btrim(cl."legalName"),''),nullif(btrim(cl.name),'')) AS "clientName", fp."legalName" AS "firmName",
  fp.version AS "firmProfileVersion"
 INTO nm FROM public."Client" cl CROSS JOIN LATERAL(
  SELECT v."legalName",v.version FROM public."FirmCommercialProfile" v WHERE v."firmId"=f ORDER BY v.version DESC LIMIT 1
 ) fp WHERE (cl."firmId",cl.id)=(f,c) AND cl.status='ACTIVE';
 IF NOT FOUND OR nm."clientName" IS NULL OR nullif(btrim(nm."firmName"),'') IS NULL THEN
  RAISE EXCEPTION 'Current named legal engagement facts required' USING ERRCODE='23514'; END IF;
 v:=jsonb_build_object('version','NATIVE_REPRESENTATION_PREISSUE_V1','policyId',p,'activationId',act,
  'clientName',nm."clientName",'firmName',nm."firmName",'firmProfileVersion',nm."firmProfileVersion",
  'periodStart',ctx->>'periodStart','periodEnd',ctx->>'periodEnd','engagementVersion',ctx->>'engagementVersion','inputGeneration',ctx->>'inputGeneration',
  'templateVersion',pol."templateVersion",'templateSha256',pol."templateSha256"::text,'approvedTemplateSections',pol."templateText"::jsonb,
  'templateApprovalEvidenceSha256',pol."approvalEvidenceSha256"::text,
  'planningDigest',public.native_manual_procedure_hash(dif#>'{__snapshot,planning}'),
  'accountingGeneration',dif#>>'{__snapshot,planning,accountingGeneration}',
  'materialityAssessmentId',dif->>'materialityAssessmentId','differenceAssessmentId',head."assessmentId",'differenceReviewId',head."reviewId",
  'differenceReviewHash',head."requestHash"::text,'differencePopulationHash',head."populationHash"::text,
  'differenceRatificationId',head."ratificationId",'uncorrectedCount',dif->'rowCount','grossUncorrected',dif->>'grossUncorrected',
  'netUncorrected',dif->>'netUncorrected','currency',dif->>'currency','completionReadiness',NULL,'releaseAvailable',false);
 RETURN v;
END $$;

CREATE FUNCTION public.native_representation_current(f uuid,c uuid,g uuid,p uuid,k uuid,v jsonb) RETURNS public."NativeRepresentationDraft"
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE x public."NativeRepresentationDraft"%ROWTYPE;
BEGIN
 SELECT * INTO x FROM public."NativeRepresentationDraft" r WHERE
 (r."firmId",r."clientId",r."engagementId",r."policyId",r.id)=(f,c,g,p,k)
 AND r.version=(SELECT max(t.version) FROM public."NativeRepresentationDraft" t WHERE (t."firmId",t."clientId",t."engagementId",t."policyId")=(f,c,g,p))
 AND r."artifactSha256"::text=encode(sha256(r.content),'hex') AND r."sourceModel"=v
 AND r."sourceDigest"::text=public.native_manual_procedure_hash(v);
 RETURN x;
END $$;
CREATE FUNCTION public.native_representation_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,p uuid,
 action_name text,q uuid,d uuid,k uuid,bytes bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; doc public."NativeRepresentationDraft"%ROWTYPE; model jsonb; mandate jsonb; v integer; day date;
 sh text; ah text; b text; h text; filename text; recipient text;
BEGIN
 IF q IS NULL OR q='00000000-0000-0000-0000-000000000000' OR action_name IS NULL OR action_name NOT IN ('DRAFT','SHARE') THEN
  RAISE EXCEPTION 'Exact representation command required' USING ERRCODE='22023'; END IF;
 ctx:=public.native_representation_staff(f,c,g,u,s,e,CASE action_name WHEN 'DRAFT' THEN 'PREPARE' ELSE 'DISCLOSE' END);
 model:=public.native_representation_model(f,c,g,p,ctx);
 sh:=public.native_manual_procedure_hash(model);
 IF action_name='DRAFT' THEN
  IF d IS NOT NULL OR k IS NOT NULL OR bytes IS NULL OR octet_length(bytes) NOT BETWEEN 200 AND 524288
   OR substring(bytes,1,4)<>decode('504b0304','hex') THEN
   RAISE EXCEPTION 'Exact server-rendered unsigned DOCX required' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT FROM public."NativeRepresentationDraft" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."policyId",x."sourceDigest"::text)=(f,c,g,p,sh)) THEN
   RAISE EXCEPTION 'This exact basis already has a retained representation draft' USING ERRCODE='40001'; END IF;
  SELECT coalesce(max(x.version),0)+1 INTO v FROM public."NativeRepresentationDraft" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g);
  IF v>100 THEN RAISE EXCEPTION 'Representation history capacity reached' USING ERRCODE='23514'; END IF;
  d:=q;day:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
  ah:=encode(sha256(bytes),'hex'); filename:='representation-letter-'||d::text||'-v'||v||'.docx';
 ELSE
  IF d IS NULL OR k IS NULL OR bytes IS NOT NULL THEN RAISE EXCEPTION 'Exact draft and representative mandate required' USING ERRCODE='22023'; END IF;
  doc:=public.native_representation_current(f,c,g,p,d,model);
  IF doc.id IS NULL THEN RAISE EXCEPTION 'Exact current representation draft required' USING ERRCODE='40001'; END IF;
  IF doc."actorUserId"=u THEN RAISE EXCEPTION 'Independent representation disclosure required' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT FROM public."NativeRepresentationDisclosure" x WHERE x."draftId"=d) THEN
   RAISE EXCEPTION 'The exact representation is already disclosed' USING ERRCODE='40001'; END IF;
  mandate:=public.native_representation_mandate(f,c,g,p,k,NULL,NULL);
  IF mandate IS NULL THEN RAISE EXCEPTION 'Exact current named authorized representative required' USING ERRCODE='42501'; END IF;
  SELECT x.email INTO recipient FROM public."PortalUser" x WHERE x.id=(mandate->>'portalUserId')::uuid AND x.active;
  IF recipient IS NULL THEN RAISE EXCEPTION 'Exact current named authorized representative required' USING ERRCODE='42501'; END IF;
  ah:=doc."artifactSha256"::text;v:=doc.version;day:=doc."artifactDate";filename:=doc."fileName";
 END IF;
 b:=public.native_manual_procedure_hash(jsonb_build_array('representation-preissue-basis-v1',f,c,g,p,u,s,e::text,ctx,action_name,q,d,k,v,day,sh,ah,mandate));
 h:=public.native_manual_procedure_hash(jsonb_build_array('representation-preissue-request-v1',q,b));
 RETURN jsonb_build_object('nativePreIssueRepresentationOnly',true,'action',action_name,'requestId',q,'engagementId',g,
  'deliverableId',d,'version',v::text,'artifactDate',day,'sourceDigest',sh,'templateSha256',model->>'templateSha256',
  'artifactSha256',ah,'fileName',filename,'byteCount',coalesce(octet_length(bytes),octet_length(doc.content)),
  'actorUserId',u,'actorEpoch',e::text,'mandateId',k,'recipientLabel',recipient,
  'termsDigest',mandate->>'termsDigest','termsVersion',mandate->>'termsVersion','reviewBasis',b,'requestHash',h,'canProceed',true);
END $$;

CREATE FUNCTION public.native_representation_command(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,p uuid,
 action_name text,q uuid,d uuid,k uuid,bytes bytea,expected_basis text,expected_hash text,assent boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; out jsonb; value jsonb; model jsonb; mandate jsonb; t timestamptz:=clock_timestamp(); r uuid;
 prior record;
BEGIN
 IF action_name IS NULL OR action_name NOT IN ('DRAFT','SHARE') OR assent IS DISTINCT FROM true
  OR coalesce(expected_basis,'') !~ '^[a-f0-9]{64}$' OR coalesce(expected_hash,'') !~ '^[a-f0-9]{64}$' OR q IS NULL THEN
  RAISE EXCEPTION 'Exact reviewed representation command required' USING ERRCODE='22023'; END IF;
 ctx:=public.native_representation_staff(f,c,g,u,s,e,CASE action_name WHEN 'DRAFT' THEN 'PREPARE' ELSE 'DISCLOSE' END);
 PERFORM public.native_representation_policy(f,c,g,p,ctx);
 SELECT x.receipt,x."actorSessionId",x."actorEpoch",'DRAFT' AS action_name,x.id AS d,NULL::uuid AS k,x."artifactSha256"::text AS sh
 INTO prior FROM public."NativeRepresentationDraft" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."policyId",x."actorUserId",x."requestId")=(f,c,g,p,u,q)
 UNION ALL
 SELECT x.receipt,x."actorSessionId",x."actorEpoch",'SHARE',x."draftId",x."mandateId",x."artifactSha256"::text
 FROM public."NativeRepresentationDisclosure" x JOIN public."NativeRepresentationDraft" z ON z.id=x."draftId" AND z."policyId"=p
 WHERE (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=(f,c,g,u,q);
 IF FOUND THEN
  IF (prior."actorSessionId",prior."actorEpoch",prior.action_name,prior.d,prior.k,prior.receipt->>'reviewBasis',prior.receipt->>'requestHash')
   IS DISTINCT FROM (s,e,action_name,coalesce(d,q),k,expected_basis,expected_hash)
   OR (action_name='DRAFT' AND (d IS NOT NULL OR bytes IS NULL OR prior.sh IS DISTINCT FROM encode(sha256(bytes),'hex')))
   OR (action_name='SHARE' AND (d IS NULL OR bytes IS NOT NULL))
  THEN RAISE EXCEPTION 'Exact representation command key was already used' USING ERRCODE='23505'; END IF;
  RETURN prior.receipt;
 END IF;
 out:=public.native_representation_preview(f,c,g,u,s,e,p,action_name,q,d,k,bytes);
 IF (expected_basis,expected_hash) IS DISTINCT FROM (out->>'reviewBasis',out->>'requestHash') THEN
  RAISE EXCEPTION 'Reviewed representation changed' USING ERRCODE='40001'; END IF;
 r:=CASE WHEN action_name='SHARE' THEN gen_random_uuid() END; t:=clock_timestamp();
 value:=(out-'canProceed')||jsonb_build_object('reviewId',r,'createdAt',t);
 IF action_name='DRAFT' THEN
  model:=public.native_representation_model(f,c,g,p,ctx);
  IF public.native_manual_procedure_hash(model) IS DISTINCT FROM out->>'sourceDigest' THEN
   RAISE EXCEPTION 'Reviewed representation facts changed' USING ERRCODE='40001'; END IF;
  INSERT INTO public."NativeRepresentationDraft"(id,"firmId","clientId","engagementId","policyId","activationId",version,"artifactDate",
   "templateSha256","sourceDigest","sourceModel","artifactSha256",content,"fileName","actorUserId","actorSessionId","actorEpoch",
   "requestId","reviewBasis","requestHash",receipt,"createdAt")
  VALUES(q,f,c,g,p,(ctx->>'activationId')::uuid,(out->>'version')::int,(out->>'artifactDate')::date,
   out->>'templateSha256',out->>'sourceDigest',model,out->>'artifactSha256',bytes,out->>'fileName',u,s,e,q,expected_basis,expected_hash,value,t);
 ELSE
  mandate:=public.native_representation_mandate(f,c,g,p,k,NULL,NULL);
  IF mandate IS NULL OR mandate->>'termsDigest' IS DISTINCT FROM out->>'termsDigest'
   OR mandate->>'termsVersion' IS DISTINCT FROM out->>'termsVersion' THEN
   RAISE EXCEPTION 'Reviewed representation mandate changed' USING ERRCODE='40001'; END IF;
  INSERT INTO public."NativeRepresentationDisclosure"(id,"firmId","clientId","engagementId","draftId","mandateId",
   "membershipId","membershipVersion","portalUserId","termsReceiptId","artifactSha256","sourceDigest","actorUserId","actorSessionId",
   "actorEpoch","requestId","reviewBasis","requestHash",receipt,"createdAt")
  VALUES(r,f,c,g,d,k,(mandate->>'membershipId')::uuid,(mandate->>'membershipVersion')::int,(mandate->>'portalUserId')::uuid,
   (mandate->>'termsReceiptId')::uuid,out->>'artifactSha256',out->>'sourceDigest',u,s,e,q,expected_basis,expected_hash,value,t);
 END IF;
 RETURN value;
END $$;
CREATE FUNCTION public.native_representation_staff_read(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,p uuid,
 mode text,subject uuid,q uuid,h text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; model jsonb; doc public."NativeRepresentationDraft"%ROWTYPE; jo jsonb; m jsonb; v integer; sh text;
 pending record; actor_time timestamp; make boolean; share boolean; recipient text; draft_rows jsonb;
BEGIN
 IF mode IS NULL OR mode NOT IN ('ROOT','RENDER','STAFF_DOWNLOAD','RECEIPT','RECEIPT_DRAFT','RECEIPT_SHARE') THEN
  RAISE EXCEPTION 'Exact representation operation required' USING ERRCODE='22023'; END IF;
 ctx:=public.native_representation_staff(f,c,g,u,s,e,CASE mode WHEN 'RENDER' THEN 'PREPARE' ELSE 'READ' END);
 PERFORM public.native_representation_policy(f,c,g,p,ctx);
 IF mode IN ('RECEIPT','RECEIPT_DRAFT','RECEIPT_SHARE') THEN
  IF q IS NULL OR coalesce(h,'')!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Exact representation receipt required' USING ERRCODE='22023'; END IF;
  SELECT x.receipt,x."requestHash"::text AS rh INTO pending FROM public."NativeRepresentationDraft" x WHERE
   mode<>'RECEIPT_SHARE' AND (x."firmId",x."clientId",x."engagementId",x."policyId",x."actorUserId",x."actorSessionId",x."actorEpoch",x."requestId")=(f,c,g,p,u,s,e,q)
   AND x."artifactSha256"::text=encode(sha256(x.content),'hex') AND x.receipt->>'artifactSha256'=x."artifactSha256"::text
  UNION ALL
  SELECT x.receipt,x."requestHash"::text FROM public."NativeRepresentationDisclosure" x JOIN public."NativeRepresentationDraft" a ON
   (a."firmId",a."clientId",a."engagementId",a.id,a."policyId")=(f,c,g,x."draftId",p) WHERE mode<>'RECEIPT_DRAFT'
   AND (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."actorSessionId",x."actorEpoch",x."requestId")=(f,c,g,u,s,e,q)
   AND x."artifactSha256"=a."artifactSha256" AND x."artifactSha256"::text=encode(sha256(a.content),'hex')
   AND x.receipt->>'artifactSha256'=x."artifactSha256"::text;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF pending.rh IS DISTINCT FROM h THEN RAISE EXCEPTION 'Exact representation receipt hash differs' USING ERRCODE='23505'; END IF;
  PERFORM public.native_representation_staff(f,c,g,u,s,e,CASE pending.receipt->>'action' WHEN 'DRAFT' THEN 'PREPARE' ELSE 'DISCLOSE' END);
  RETURN pending.receipt;
 END IF;
 model:=public.native_representation_model(f,c,g,p,ctx); sh:=public.native_manual_procedure_hash(model);
 IF mode='STAFF_DOWNLOAD' THEN
  doc:=public.native_representation_current(f,c,g,p,subject,model);
  IF doc.id IS NULL THEN RAISE EXCEPTION 'Exact current representation artifact required' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('contentBase64',replace(encode(doc.content,'base64'),chr(10),''),'byteCount',octet_length(doc.content),'fileName',doc."fileName",
   'artifactSha256',doc."artifactSha256"::text);
 END IF;
 IF mode='RENDER' THEN
  SELECT coalesce(max(a.version),0)+1 INTO v FROM public."NativeRepresentationDraft" a
   WHERE (a."firmId",a."clientId",a."engagementId")=(f,c,g);
  SELECT jsonb_build_object('sourceModel',model,'templateText',a."templateText",'templateSha256',a."templateSha256"::text,
   'sourceDigest',sh,'version',v::text,'artifactDate',(clock_timestamp() AT TIME ZONE 'UTC')::date)
  INTO jo FROM public."NativeRepresentationPolicy" a WHERE a.id=p;
  RETURN jo;
 END IF;
 actor_time:=clock_timestamp() AT TIME ZONE 'UTC';
 SELECT coalesce(bool_or(a.capability='NATIVE_REPRESENTATION_PREPARE'),false),
  coalesce(bool_or(a.capability='NATIVE_REPRESENTATION_DISCLOSE'),false)
 INTO make,share FROM public."RoleGrant" a WHERE (a."firmId",a."clientId",a."engagementId",a."userId")=(f,c,g,u)
 AND a."revokedAt" IS NULL AND a."grantedAt"<=actor_time AND (a."expiresAt" IS NULL OR a."expiresAt">actor_time);
 BEGIN
  IF make THEN PERFORM public.native_representation_staff(f,c,g,u,s,e,'PREPARE'); END IF;
 EXCEPTION WHEN SQLSTATE '42501' THEN make:=false; END;
 BEGIN
  IF share THEN PERFORM public.native_representation_staff(f,c,g,u,s,e,'DISCLOSE'); END IF;
 EXCEPTION WHEN SQLSTATE '42501' THEN share:=false; END;
 IF share THEN
  m:=public.native_representation_mandate(f,c,g,p,NULL,NULL,NULL);
  IF m IS NOT NULL THEN SELECT a.email INTO recipient FROM public."PortalUser" a WHERE a.id=(m->>'portalUserId')::uuid AND a.active; END IF;
  share:=recipient IS NOT NULL;
 END IF;
 SELECT coalesce(jsonb_agg(z.entry ORDER BY z.ver DESC),'[]'::jsonb) INTO draft_rows FROM (
  SELECT aa.version AS ver,jsonb_build_object('deliverableId',aa.id,'version',aa.version::text,'artifactSha256',aa."artifactSha256"::text,
   'fileName',aa."fileName",'byteCount',octet_length(aa.content),
   'sourceDigest',aa."sourceDigest"::text,'current',aa."sourceDigest"::text=sh AND aa."sourceModel"=model,
   'reviewId',b.id,'acknowledgedAt',r."createdAt",'preparedByMe',aa."actorUserId"=u) AS entry
  FROM public."NativeRepresentationDraft" aa LEFT JOIN public."NativeRepresentationDisclosure" b ON
   (b."firmId",b."clientId",b."engagementId",b."draftId")=(f,c,g,aa.id)
  LEFT JOIN public."NativeRepresentationAcknowledgement" r ON
   (r."firmId",r."clientId",r."engagementId",r."reviewId",r."artifactSha256")=(f,c,g,b.id,aa."artifactSha256")
  WHERE (aa."firmId",aa."clientId",aa."engagementId",aa."policyId")=(f,c,g,p)
  AND aa."artifactSha256"::text=encode(sha256(aa.content),'hex')
 ) z;
 RETURN jsonb_build_object('nativePreIssueRepresentationOnly',true,'engagementId',g,'canPrepare',make AND NOT EXISTS(
  SELECT 1 FROM public."NativeRepresentationDraft" a WHERE (a."firmId",a."clientId",a."engagementId",a."policyId",a."sourceDigest"::text)=(f,c,g,p,sh)),
  'canShare',share,'sourceDigest',sh,'mandate',CASE WHEN share THEN
  jsonb_build_object('mandateId',m->'mandateId','recipientLabel',recipient,'termsDigest',m->>'termsDigest','termsVersion',m->>'termsVersion') END,
  'drafts',draft_rows);
END $$;

CREATE FUNCTION public.native_representation_portal(f uuid,c uuid,g uuid,u uuid,s uuid,p uuid,k uuid,
 mode text,h text,reviewed boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; model jsonb; m jsonb; x public."NativeRepresentationDisclosure"%ROWTYPE;
 d public."NativeRepresentationDraft"%ROWTYPE; prior public."NativeRepresentationAcknowledgement"%ROWTYPE;
 rows jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR u IS NULL OR s IS NULL OR mode IS NULL OR mode NOT IN ('LIST','DOWNLOAD','ACK')
 THEN RAISE EXCEPTION 'Current portal session required' USING ERRCODE='42501'; END IF;
 ctx:=public.native_shared_pbc_context(f,c,g);
 PERFORM public.native_representation_policy(f,c,g,p,ctx);
 m:=public.native_representation_mandate(f,c,g,p,NULL,u,s);
 IF m IS NULL THEN RAISE EXCEPTION 'Exact current named representation recipient required' USING ERRCODE='42501'; END IF;
 model:=public.native_representation_model(f,c,g,p,ctx);
 IF mode='LIST' THEN
  IF k IS NOT NULL OR h IS NOT NULL OR reviewed IS NOT NULL THEN RAISE EXCEPTION 'Invalid representation list input' USING ERRCODE='22023'; END IF;
  SELECT coalesce(jsonb_agg(z.entry ORDER BY z.stamp DESC),'[]'::jsonb) INTO rows FROM (
   SELECT b."createdAt" AS stamp,jsonb_build_object('reviewId',b.id,'deliverableId',a.id,'version',a.version::text,'fileName',a."fileName",
    'byteCount',octet_length(a.content),'artifactSha256',a."artifactSha256"::text,'acknowledgedAt',r."createdAt") AS entry
   FROM public."NativeRepresentationDisclosure" b JOIN public."NativeRepresentationDraft" a ON
    (a."firmId",a."clientId",a."engagementId",a.id,a."policyId",a."artifactSha256",a."sourceDigest")=(f,c,g,b."draftId",p,b."artifactSha256",b."sourceDigest")
   LEFT JOIN public."NativeRepresentationAcknowledgement" r ON
    (r."firmId",r."clientId",r."engagementId",r."reviewId",r."portalUserId",r."artifactSha256")=(f,c,g,b.id,u,a."artifactSha256")
   WHERE (b."firmId",b."clientId",b."engagementId",b."portalUserId",b."mandateId"::text,b."membershipId"::text,b."membershipVersion"::text,b."termsReceiptId"::text)
    =(f,c,g,u,m->>'mandateId',m->>'membershipId',m->>'membershipVersion',m->>'termsReceiptId')
   AND (public.native_representation_current(f,c,g,p,a.id,model)).id=a.id
  ) z;
  RETURN jsonb_build_object('nativePreIssueRepresentationOnly',true,'engagementId',g,'documents',rows,
   'termsVersion',m->>'termsVersion','termsDigest',m->>'termsDigest');
 END IF;
 SELECT * INTO x FROM public."NativeRepresentationDisclosure" b WHERE
  (b."firmId",b."clientId",b."engagementId",b.id,b."portalUserId",b."mandateId"::text,b."membershipId"::text,b."membershipVersion"::text,b."termsReceiptId"::text)
   =(f,c,g,k,u,m->>'mandateId',m->>'membershipId',m->>'membershipVersion',m->>'termsReceiptId');
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact current representation recipient required' USING ERRCODE='42501'; END IF;
 d:=public.native_representation_current(f,c,g,p,x."draftId",model);
 IF d.id IS NULL OR (d."artifactSha256",d."sourceDigest") IS DISTINCT FROM (x."artifactSha256",x."sourceDigest") THEN
  RAISE EXCEPTION 'Exact representation artifact changed' USING ERRCODE='40001'; END IF;
 IF mode='DOWNLOAD' THEN
  IF h IS NOT NULL OR reviewed IS NOT NULL THEN RAISE EXCEPTION 'Invalid representation download request' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('contentBase64',replace(encode(d.content,'base64'),chr(10),''),'byteCount',octet_length(d.content),'fileName',d."fileName",
   'artifactSha256',d."artifactSha256"::text,'termsVersion',m->>'termsVersion','termsDigest',m->>'termsDigest');
 END IF;
 IF reviewed IS DISTINCT FROM true OR h IS NULL OR h!~'^[a-f0-9]{64}$' THEN
  RAISE EXCEPTION 'Exact read acknowledgement required' USING ERRCODE='22023'; END IF;
 IF h IS DISTINCT FROM d."artifactSha256"::text THEN RAISE EXCEPTION 'Exact disclosed artifact digest changed' USING ERRCODE='40001'; END IF;
 SELECT * INTO prior FROM public."NativeRepresentationAcknowledgement" a WHERE
  (a."firmId",a."clientId",a."engagementId",a."reviewId")=(f,c,g,k);
 IF FOUND THEN
  IF (prior."portalUserId",prior."artifactSha256"::text,prior.reviewed) IS DISTINCT FROM (u,h,true) THEN
   RAISE EXCEPTION 'Existing representation acknowledgement is inconsistent' USING ERRCODE='23505'; END IF;
  RETURN 'true'::jsonb;
 END IF;
 -- This isolated representation lane does not expose comments, transfer, signing or release.
 INSERT INTO public."NativeRepresentationAcknowledgement"(id,"firmId","clientId","engagementId","reviewId",
  "portalUserId","portalSessionId","artifactSha256",reviewed,"createdAt")
 VALUES(gen_random_uuid(),f,c,g,k,u,s,h,true,clock_timestamp());
 RETURN 'true'::jsonb;
END $$;

CREATE FUNCTION public.native_representation_locator(p uuid,kind text,k uuid,u uuid,f uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v jsonb;
BEGIN
 IF p IS NULL OR k IS NULL OR u IS NULL THEN RETURN NULL; END IF;
 IF kind='STAFF_DRAFT' AND f IS NOT NULL THEN
  SELECT jsonb_build_object('firmId',d."firmId",'clientId',d."clientId",'engagementId',d."engagementId")
   INTO v FROM public."NativeRepresentationDraft" d JOIN public."Membership" m ON
    (m."firmId",m."clientId",m."engagementId",m.role,m."userId")=(d."firmId",d."clientId",d."engagementId",'APPROVER',u)
   JOIN public."User" a ON a.id=u AND a.active AND a.role='APPROVER'
   WHERE (d."firmId",d.id,d."policyId")=(f,k,p);
 ELSIF kind='PORTAL_REVIEW' THEN
  SELECT jsonb_build_object('firmId',b."firmId",'clientId',b."clientId",'engagementId',b."engagementId")
   INTO v FROM public."NativeRepresentationDisclosure" b JOIN public."NativeRepresentationDraft" d ON
    (d."firmId",d."clientId",d."engagementId",d.id,d."policyId")=(b."firmId",b."clientId",b."engagementId",b."draftId",p)
   WHERE b.id=k AND b."portalUserId"=u AND (f IS NULL OR b."firmId"=f);
 END IF;
 RETURN v;
END $$;
-- Revocation locks the same professional perimeter even under hold; this prevents
-- revocation racing a live reviewed mutation or client byte disclosure.
CREATE FUNCTION public.native_representation_revoke_lock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE pf uuid; pc uuid; pg uuid;
BEGIN
 IF TG_TABLE_NAME='NativeRepresentationPolicyRevocation' THEN
  SELECT z."firmId",z."clientId",z."engagementId" INTO pf,pc,pg FROM public."NativeRepresentationPolicy" z WHERE z.id=NEW."policyId";
 ELSE
  SELECT z."firmId",z."clientId",z."engagementId" INTO pf,pc,pg FROM public."NativeRepresentationMandate" z WHERE z.id=NEW."mandateId";
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact policy scope required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Firm" x WHERE x.id=pf FOR SHARE;
 PERFORM 1 FROM public."Client" x WHERE (x."firmId",x.id)=(pf,pc) FOR UPDATE;
 PERFORM 1 FROM public."Engagement" x WHERE (x."firmId",x."clientId",x.id)=(pf,pc,pg) FOR UPDATE;
 NEW."createdAt":=clock_timestamp(); RETURN NEW;
END $$;
CREATE TRIGGER native_representation_policy_revoke_lock BEFORE INSERT ON public."NativeRepresentationPolicyRevocation"
 FOR EACH ROW EXECUTE FUNCTION public.native_representation_revoke_lock();
CREATE TRIGGER native_representation_mandate_revoke_lock BEFORE INSERT ON public."NativeRepresentationMandateRevocation"
 FOR EACH ROW EXECUTE FUNCTION public.native_representation_revoke_lock();
DO $$
DECLARE sig regprocedure;
BEGIN
 FOR sig IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND left(p.proname,22)='native_representation_'
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',sig); END LOOP;
END $$;
COMMIT;
