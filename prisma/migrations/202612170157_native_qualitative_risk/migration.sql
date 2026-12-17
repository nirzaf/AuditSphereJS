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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE'
));

CREATE TABLE "NativeQualitativeRiskEvent" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "riskId" uuid NOT NULL, revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 4),
 "previousId" uuid, action varchar(24) NOT NULL CHECK (action IN ('CREATE','BAND','OWNER','PARTNER_REVIEW')),
 "activationId" uuid NOT NULL,
 "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0),
 "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorSessionId" uuid NOT NULL,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "requestId" uuid NOT NULL CHECK ("requestId"<>'00000000-0000-0000-0000-000000000000'),
 "expectedRevision" bigint NOT NULL CHECK ("expectedRevision"=revision-1),
 reviewed boolean NOT NULL CHECK (reviewed),
 "reviewBasis" char(64) NOT NULL CHECK ("reviewBasis"~'^[a-f0-9]{64}$'),
 "expectedRequestHash" char(64) NOT NULL CHECK ("expectedRequestHash"~'^[a-f0-9]{64}$'),
 fields jsonb NOT NULL CHECK (jsonb_typeof(fields)='object' AND octet_length(fields::text)<=64000),
 preview jsonb NOT NULL CHECK (jsonb_typeof(preview)='object' AND octet_length(preview::text)<=192000),
 result jsonb NOT NULL CHECK (jsonb_typeof(result)='object' AND octet_length(result::text)<=96000),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_qual_risk_scope_id_key UNIQUE ("firmId","clientId","engagementId","riskId",id),
 CONSTRAINT native_qual_risk_scope_revision_key UNIQUE ("firmId","clientId","engagementId","riskId",revision),
 CONSTRAINT native_qual_risk_actor_request_key UNIQUE ("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_qual_risk_previous_fk FOREIGN KEY ("firmId","clientId","engagementId","riskId","previousId")
   REFERENCES "NativeQualitativeRiskEvent"("firmId","clientId","engagementId","riskId",id) ON DELETE RESTRICT,
 CONSTRAINT native_qual_risk_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
   REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CHECK ((action='CREATE')=(revision=1 AND id="riskId" AND "previousId" IS NULL)),
 CHECK (action='CREATE' OR (id<>"riskId" AND "previousId" IS NOT NULL))
);

CREATE FUNCTION native_qualitative_risk_staff(f uuid,c uuid,g uuid,u uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN count(*)=1 AND max(x.rank)>0 THEN (jsonb_agg(jsonb_build_object(
   'userId',u,'gradeAssignmentId',x.id,'grade',x.grade,'rank',x.rank)))->0 ELSE NULL END
 FROM (
  SELECT a.id,a.grade,CASE a.grade WHEN 'ENGAGEMENT_PARTNER' THEN 4 WHEN 'AUDIT_MANAGER' THEN 3
   WHEN 'AUDIT_SUPERVISOR' THEN 2 WHEN 'AUDIT_SENIOR' THEN 2 WHEN 'AUDIT_ASSOCIATE' THEN 1 WHEN 'AUDIT_JUNIOR' THEN 1
   ELSE 0 END rank
  FROM public."PracticeStaffGradeAssignment" a
  JOIN public."User" usr ON usr.id=a."userId" AND usr.active AND usr.role IN ('PREPARER','REVIEWER','APPROVER')
  JOIN public."Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,usr.id,usr.role)
  WHERE (a."firmId",a."userId")=(f,u)
    AND a."effectiveFrom"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
    AND (a."effectiveTo" IS NULL OR a."effectiveTo">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)
  ORDER BY a.id LIMIT 2
 ) x
$$;

CREATE FUNCTION native_qualitative_risk_context(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,a text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE role_name text; t timestamp; created timestamp; required text[]; perm text; ctx jsonb; actor_grade jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR a IS NULL OR a NOT IN ('CREATE','BAND','OWNER','PARTNER_REVIEW')
 THEN RAISE EXCEPTION 'A locked qualitative risk command is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Risk scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Risk scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Risk scope denied' USING ERRCODE='42501'; END IF;
 SELECT usr.role INTO role_name FROM public."User" usr WHERE usr.id=u AND usr.active
   AND usr.role IN ('REVIEWER','APPROVER') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Risk actor denied' USING ERRCODE='42501'; END IF;
 SELECT ss."createdAt" INTO created FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u)
    AND ss."revokedAt" IS NULL AND ss."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND created<x."revokedBefore")
 THEN RAISE EXCEPTION 'Risk session unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,role_name) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Risk seat denied' USING ERRCODE='42501'; END IF;
 required:= CASE WHEN a='PARTNER_REVIEW' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE',
    'RISK_PARTNER_CLEAR','NATIVE_QUALITATIVE_RISK_APPROVE'] ELSE
    ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','RISK_MANAGE','NATIVE_QUALITATIVE_RISK_PREPARE'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g)
    AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t)
    ORDER BY x.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Risk action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF a IN ('OWNER','PARTNER_REVIEW') THEN
  -- The grade can be ended without changing the staff session. Hold the
  -- current interval through the proof and the audited decision.
  PERFORM id FROM public."PracticeStaffGradeAssignment" x
   WHERE (x."firmId",x."userId")=(f,u)
    AND x."effectiveFrom"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
    AND (x."effectiveTo" IS NULL OR x."effectiveTo">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)
   ORDER BY x.id FOR SHARE;
  actor_grade:=public.native_qualitative_risk_staff(f,c,g,u);
  IF (a='OWNER' AND (role_name NOT IN ('REVIEWER','APPROVER') OR coalesce((actor_grade->>'rank')::int,0)<3))
    OR (a='PARTNER_REVIEW' AND (role_name<>'APPROVER' OR actor_grade->>'grade' IS DISTINCT FROM 'ENGAGEMENT_PARTNER'))
  THEN RAISE EXCEPTION 'Current decision-maker staff grade required' USING ERRCODE='42501'; END IF;
 END IF;
 ctx:=public.native_audit_finding_context(f,c,g,u,e);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb
   OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION')
   OR (ctx->>'inputGeneration')::bigint<=0
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN (ctx-'responseBlockers'-'designationBlockers')||jsonb_build_object('actorGrade',actor_grade);
END $$;

CREATE FUNCTION native_qualitative_risk_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,
 r uuid,risk uuid,rev bigint,a text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; head public."NativeQualitativeRiskEvent"%ROWTYPE; b jsonb; facts jsonb; canonical jsonb;
 likelihood int; magnitude int; band text; owner uuid; grade jsonb; assessment jsonb; owner_min int;
 hash text; basis text; expected_preview_id uuid;
BEGIN
 ctx:=public.native_qualitative_risk_context(f,c,g,u,s,e,a);
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' OR rev IS NULL OR rev NOT BETWEEN 0 AND 3
   OR jsonb_typeof(input) IS DISTINCT FROM 'object' OR octet_length(input::text)>64000
 THEN RAISE EXCEPTION 'Incomplete qualitative risk intent' USING ERRCODE='22023'; END IF;

 IF a='CREATE' THEN
  IF risk IS NOT NULL OR rev<>0 THEN RAISE EXCEPTION 'New qualitative risk revision is stale' USING ERRCODE='40001'; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public."NativeQualitativeRiskEvent" x
     WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x.action='CREATE'
       AND (x."activationId",x."engagementVersion",x."inputGeneration")=
           ((ctx->>'activationId')::uuid,(ctx->>'engagementVersion')::int,(ctx->>'inputGeneration')::bigint)
       LIMIT 100) origins)>=100
  THEN RAISE EXCEPTION 'Qualitative risk register limit reached' USING ERRCODE='23514'; END IF;
  IF public.native_manual_procedure_text(input->>'area',200,true) IS DISTINCT FROM true
    OR public.native_manual_procedure_text(input->>'assertion',100,true) IS DISTINCT FROM true
    OR public.native_manual_procedure_text(input->>'description',4000,false) IS DISTINCT FROM true
    OR public.native_manual_procedure_text(input->>'drivers',4000,false) IS DISTINCT FROM true
    OR public.native_manual_procedure_text(input->>'response',4000,false) IS DISTINCT FROM true
    OR coalesce(input->>'significance','') NOT IN ('SIGNIFICANT','NORMAL')
  THEN RAISE EXCEPTION 'Invalid risk description or significance' USING ERRCODE='22023'; END IF;
  canonical:=jsonb_build_object('area',input->>'area','assertion',input->>'assertion','description',input->>'description',
    'drivers',input->>'drivers','significance',input->>'significance','response',input->>'response');
  facts:=jsonb_build_object('riskId',NULL,'revision','1','origin',canonical,'assessment',NULL,'clearance',NULL,'owner',NULL);

 ELSE
  IF risk IS NULL THEN RAISE EXCEPTION 'Risk identity required' USING ERRCODE='22023'; END IF;
  SELECT * INTO head FROM public."NativeQualitativeRiskEvent" x
    WHERE (x."firmId",x."clientId",x."engagementId",x."riskId")=(f,c,g,risk) ORDER BY x.revision DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Risk scope denied' USING ERRCODE='42501'; END IF;
  IF (head.revision,head."activationId",head."engagementVersion",head."inputGeneration") IS DISTINCT FROM
     (rev,(ctx->>'activationId')::uuid,(ctx->>'engagementVersion')::int,(ctx->>'inputGeneration')::bigint)
  THEN RAISE EXCEPTION 'Qualitative risk context or revision changed' USING ERRCODE='40001'; END IF;
  b:=head.result;
  facts:=jsonb_set(b,'{revision}',to_jsonb((rev+1)::text));
  assessment:=b->'assessment';

  IF a='BAND' THEN
   IF head.action<>'CREATE' THEN RAISE EXCEPTION 'Only the initial assessment is supported' USING ERRCODE='23514'; END IF;
   IF jsonb_typeof(input->'likelihood') IS DISTINCT FROM 'number' OR jsonb_typeof(input->'magnitude') IS DISTINCT FROM 'number'
     OR coalesce(input->>'likelihood','') !~ '^[1-3]$' OR coalesce(input->>'magnitude','') !~ '^[1-3]$'
     OR jsonb_typeof(input->'fraud') IS DISTINCT FROM 'boolean' OR jsonb_typeof(input->'criticalEstimate') IS DISTINCT FROM 'boolean'
     OR public.native_manual_procedure_text(input->>'rationale',4000,false) IS DISTINCT FROM true
   THEN RAISE EXCEPTION 'Invalid qualitative risk assessment' USING ERRCODE='22023'; END IF;
   likelihood:=(input->>'likelihood')::int; magnitude:=(input->>'magnitude')::int;
   band:=CASE WHEN b->'origin'->>'significance'='SIGNIFICANT' OR (input->>'fraud')::boolean OR
      (input->>'criticalEstimate')::boolean OR likelihood*magnitude>=6 THEN 'RED' WHEN likelihood*magnitude>=3 THEN 'AMBER'
      ELSE 'GREEN' END;
   canonical:=jsonb_build_object('likelihood',likelihood,'magnitude',magnitude,'fraud',input->'fraud',
     'rationale',input->>'rationale','criticalEstimate',input->'criticalEstimate');
   facts:=jsonb_set(facts,'{assessment}',canonical||jsonb_build_object('id',NULL,'band',band,'assessedByUserId',u));

  ELSIF a='PARTNER_REVIEW' THEN
   IF head.action<>'BAND' OR assessment->>'band' IS DISTINCT FROM 'RED'
   THEN RAISE EXCEPTION 'An exact uncleared red assessment is required' USING ERRCODE='23514'; END IF;
   IF assessment->>'assessedByUserId'=u::text
   THEN RAISE EXCEPTION 'The assessor cannot clear the risk' USING ERRCODE='42501'; END IF;
   IF public.native_manual_procedure_text(input->>'note',4000,false) IS DISTINCT FROM true
   THEN RAISE EXCEPTION 'An independent clear note is required' USING ERRCODE='22023'; END IF;
   canonical:=jsonb_build_object('note',input->>'note');
   facts:=jsonb_set(facts,'{clearance}',canonical||jsonb_build_object('id',NULL,'assessmentId',assessment->'id','partnerUserId',u));

  ELSE
   IF (head.action='PARTNER_REVIEW' AND assessment->>'band'='RED' AND b->'clearance'->'assessmentId'=assessment->'id'
      OR head.action='BAND' AND assessment->>'band' IN ('AMBER','GREEN')) IS DISTINCT FROM true
   THEN RAISE EXCEPTION 'An exact eligible band and prior red clearance are required' USING ERRCODE='23514'; END IF;
   IF coalesce(input->>'ownerUserId','') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
   THEN RAISE EXCEPTION 'A current staff owner identity is required' USING ERRCODE='22023'; END IF;
   owner:=(input->>'ownerUserId')::uuid;
   -- A change in the prospective owner's eligibility is not covered by
   -- locking the manager who assigns the risk.
   PERFORM 1 FROM public."User" z
     JOIN public."Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,z.id,z.role)
     JOIN public."PracticeStaffGradeAssignment" x ON (x."firmId",x."userId")=(m."firmId",m."userId")
    WHERE z.id=owner AND z.active
      AND x."effectiveFrom"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
      AND (x."effectiveTo" IS NULL OR x."effectiveTo">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)
    ORDER BY x.id FOR SHARE OF z,m,x;
   IF NOT FOUND THEN RAISE EXCEPTION 'No current owner seat or staff grade' USING ERRCODE='23514'; END IF;
   grade:=public.native_qualitative_risk_staff(f,c,g,owner);
   owner_min:=CASE assessment->>'band' WHEN 'RED' THEN 3 WHEN 'AMBER' THEN 2 ELSE 1 END;
   IF coalesce((grade->>'rank')::int,0)<owner_min
   THEN RAISE EXCEPTION 'The owner lacks the required current staff grade' USING ERRCODE='23514'; END IF;
   canonical:=jsonb_build_object('ownerUserId',owner);
   facts:=jsonb_set(facts,'{owner}',canonical||(grade-'userId')||jsonb_build_object('id',NULL,'assessmentId',assessment->'id'));
  END IF;
 END IF;

 IF canonical IS DISTINCT FROM input
 THEN RAISE EXCEPTION 'Unexpected qualitative risk fields' USING ERRCODE='22023'; END IF;
 expected_preview_id:=head.id;
 hash:=public.native_manual_procedure_hash(jsonb_build_array('audit.native.qualitative-risk.request.v1',f,c,g,u,s,e::text,r,risk,rev::text,a,canonical));
 basis:=public.native_manual_procedure_hash(jsonb_build_array('audit.native.qualitative-risk.basis.v1',ctx,hash,expected_preview_id,b,facts));
 RETURN jsonb_build_object('requestId',r,'riskId',risk,'action',a,'expectedRevision',rev::text,'reviewBasis',basis,'requestHash',hash,
  'fields',canonical,'before',b,'canProceed',true,'resultFacts',facts,'basis',ctx,'previousId',expected_preview_id,
  'nativeQualitativeOnly',true);
END $$;

CREATE FUNCTION validate_native_qualitative_risk_event()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; ctx jsonb; resolved jsonb;
BEGIN
 p:=public.native_qualitative_risk_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
   NEW."actorEpoch",NEW."requestId",CASE WHEN NEW.action='CREATE' THEN NULL ELSE NEW."riskId" END,
   NEW."expectedRevision",NEW.action,NEW.fields);
 ctx:=p->'basis';
 IF NEW.reviewed IS DISTINCT FROM true OR (NEW."reviewBasis",NEW."expectedRequestHash") IS DISTINCT FROM (p->>'reviewBasis',p->>'requestHash')
 THEN RAISE EXCEPTION 'Qualitative risk preview changed' USING ERRCODE='40001'; END IF;
 NEW."activationId":=(ctx->>'activationId')::uuid;
 NEW."engagementVersion":=(ctx->>'engagementVersion')::int;
 NEW."inputGeneration":=(ctx->>'inputGeneration')::bigint;
 NEW.revision:=NEW."expectedRevision"+1;
 NEW."previousId":=(p->>'previousId')::uuid;
 resolved:=p->'resultFacts';
 CASE NEW.action
  WHEN 'CREATE' THEN
   IF EXISTS (SELECT 1 FROM public."RiskItem" x WHERE x.id=NEW.id)
   THEN RAISE EXCEPTION 'Risk identity conflicts with another cohort' USING ERRCODE='23505'; END IF;
   NEW."riskId":=NEW.id; resolved:=jsonb_set(resolved,'{riskId}',to_jsonb(NEW.id));
  WHEN 'BAND' THEN resolved:=jsonb_set(resolved,'{assessment,id}',to_jsonb(NEW.id));
  WHEN 'PARTNER_REVIEW' THEN resolved:=jsonb_set(resolved,'{clearance,id}',to_jsonb(NEW.id));
  WHEN 'OWNER' THEN resolved:=jsonb_set(resolved,'{owner,id}',to_jsonb(NEW.id));
 END CASE;
 NEW.preview:=p-'basis'-'previousId';
 NEW.result:=resolved;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;
CREATE TRIGGER native_qualitative_risk_event_insert BEFORE INSERT ON "NativeQualitativeRiskEvent"
 FOR EACH ROW EXECUTE FUNCTION validate_native_qualitative_risk_event();
CREATE FUNCTION refuse_native_qualitative_risk_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Qualitative risk events are immutable' USING ERRCODE='55000'; END $$;
CREATE TRIGGER native_qualitative_risk_event_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeQualitativeRiskEvent"
 FOR EACH STATEMENT EXECUTE FUNCTION refuse_native_qualitative_risk_mutation();
REVOKE ALL ON FUNCTION native_qualitative_risk_staff(uuid,uuid,uuid,uuid),
 native_qualitative_risk_context(uuid,uuid,uuid,uuid,uuid,bigint,text),
 native_qualitative_risk_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,text,jsonb),
 validate_native_qualitative_risk_event(), refuse_native_qualitative_risk_mutation() FROM PUBLIC;
COMMIT;
