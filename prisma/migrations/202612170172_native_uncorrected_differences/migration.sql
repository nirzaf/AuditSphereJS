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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER'
));
CREATE FUNCTION native_difference_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,a text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE role_name text; t timestamp; created timestamp; required text[]; perm text; ctx jsonb; actor_grade jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR a IS NULL OR a NOT IN ('DECLARE','EVALUATE','RATIFY_MATERIALITY','AGGREGATE','REVIEW_AGGREGATE')
 THEN RAISE EXCEPTION 'A locked audit difference command is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Difference scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Difference scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Difference scope denied' USING ERRCODE='42501'; END IF;
 SELECT usr.role INTO role_name FROM public."User" usr WHERE usr.id=u AND usr.active
   AND usr.role=CASE WHEN a IN ('DECLARE','AGGREGATE') THEN 'PREPARER' ELSE 'APPROVER' END FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Difference actor denied' USING ERRCODE='42501'; END IF;
 SELECT ss."createdAt" INTO created FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u)
    AND ss."revokedAt" IS NULL AND ss."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND created<x."revokedBefore")
 THEN RAISE EXCEPTION 'Difference session unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,role_name) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Difference seat denied' USING ERRCODE='42501'; END IF;
 required:=CASE WHEN a IN ('DECLARE','AGGREGATE') THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_DIFFERENCE_PREPARE']
 WHEN a='RATIFY_MATERIALITY' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','MATERIALITY_APPROVE','NATIVE_DIFFERENCE_PARTNER']
 ELSE ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_DIFFERENCE_REVIEW'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g)
    AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t)
    ORDER BY x.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Difference action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF a='RATIFY_MATERIALITY' THEN
  actor_grade:=public.native_qualitative_risk_staff(f,c,g,u);
  IF actor_grade->>'grade' IS DISTINCT FROM 'ENGAGEMENT_PARTNER' THEN
   RAISE EXCEPTION 'Current Partner grade required' USING ERRCODE='42501';
  END IF;
  PERFORM id FROM public."PracticeStaffGradeAssignment" WHERE id=(actor_grade->>'gradeAssignmentId')::uuid FOR SHARE;
  IF actor_grade IS DISTINCT FROM public.native_qualitative_risk_staff(f,c,g,u) THEN
   RAISE EXCEPTION 'Partner grade changed' USING ERRCODE='40001';
  END IF;
 END IF;
 ctx:=public.native_audit_finding_context(f,c,g,u,e);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb
   OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
   OR (ctx->>'inputGeneration')::bigint<=0
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN (ctx-'responseBlockers'-'designationBlockers')||jsonb_build_object('actorGrade',actor_grade);
END $$;

CREATE TABLE "NativeAuditDifferenceEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "differenceId" uuid, "materialityAssessmentId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 action varchar(22) NOT NULL CHECK(action IN ('DECLARE','EVALUATE','RATIFY_MATERIALITY')),
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "requestId" uuid NOT NULL,"expectedRevision" bigint NOT NULL,"revision" bigint NOT NULL DEFAULT 0,
 fields jsonb NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "requestHash" char(64) NOT NULL CHECK("requestHash"~'^[0-9a-f]{64}$'),
 "planningHash" char(64) NOT NULL DEFAULT '',"planningProof" jsonb NOT NULL DEFAULT '{}',
 "previewJson" jsonb NOT NULL DEFAULT '{}',"receiptJson" jsonb NOT NULL DEFAULT '{}',
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_difference_scope_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT native_difference_actor_request UNIQUE ("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_difference_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
   REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_difference_origin_fk FOREIGN KEY ("firmId","clientId","engagementId","differenceId")
   REFERENCES "NativeAuditDifferenceEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK ((action='DECLARE' AND "differenceId"=id AND "expectedRevision"=0 AND revision=1)
     OR (action='EVALUATE' AND "differenceId" IS NOT NULL AND "differenceId"<>id AND "expectedRevision"=1 AND revision=2)
     OR (action='RATIFY_MATERIALITY' AND "differenceId" IS NULL AND "expectedRevision"=0 AND revision=1)),
 CHECK ("planningHash"~'^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX native_difference_evaluate_once ON "NativeAuditDifferenceEvent"("differenceId") WHERE action='EVALUATE';
CREATE UNIQUE INDEX native_difference_ratify_once ON "NativeAuditDifferenceEvent"("firmId","clientId","engagementId","planningHash") WHERE action='RATIFY_MATERIALITY';
CREATE INDEX native_difference_scope_read ON "NativeAuditDifferenceEvent"("firmId","clientId","engagementId",action,"createdAt",id);

-- Exact independently approved existing accounting basis, never a substitute materiality approval.
CREATE FUNCTION native_difference_planning(f uuid,c uuid,g uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; a public."MaterialityAssessment"%ROWTYPE;
BEGIN
 p:=public.native_manual_result_planning_basis(f,c,g);
 IF p IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO a FROM public."MaterialityAssessment" m
 WHERE (m."firmId",m."clientId",m."engagementId",m.id)=(f,c,g,(p->>'assessmentId')::uuid);
 IF NOT FOUND OR a."calculatedBy"=a."approvedBy" OR a."approvedAt" IS NULL
 OR a."planningMateriality" IS NULL OR a."tolerableError" IS NULL OR a."sadThreshold" IS NULL
 THEN RETURN NULL; END IF;
 IF NOT EXISTS (SELECT 1 FROM public."PracticeStaffGradeAssignment" x
   WHERE (x."firmId",x."userId",x.grade)=(f,a."approvedBy",'AUDIT_MANAGER')
     AND x."effectiveFrom"<=a."approvedAt"::date
     AND (x."effectiveTo" IS NULL OR x."effectiveTo">a."approvedAt"::date))
 THEN RETURN NULL; END IF;
 RETURN p||jsonb_build_object('materialityAuthorId',a."calculatedBy",'materialityApprovedAt',a."approvedAt",
 'planningMateriality',a."planningMateriality"::text,'tolerableError',a."tolerableError"::text,'sadThreshold',a."sadThreshold"::text);
END $$;

CREATE FUNCTION native_difference_canonical(a text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE norm jsonb; k text; required text[]; allowed text[]; val text;
BEGIN
 IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR octet_length(input::text)>32000 THEN
  RAISE EXCEPTION 'Invalid difference fields' USING ERRCODE='22023'; END IF;
 required:=CASE a WHEN 'DECLARE' THEN ARRAY['accountArea','differenceType','description','amount','currency']
  WHEN 'EVALUATE' THEN ARRAY['differenceId','evaluation'] WHEN 'RATIFY_MATERIALITY' THEN ARRAY['materialityAssessmentId','rationale'] END;
 IF required IS NULL THEN RAISE EXCEPTION 'Invalid difference action' USING ERRCODE='22023'; END IF;
 allowed:=required||CASE WHEN a='DECLARE' THEN ARRAY['qualitativeConcerns'] ELSE ARRAY[]::text[] END;
 IF NOT input ?& required OR EXISTS(SELECT 1 FROM jsonb_object_keys(input) x WHERE NOT x=ANY(allowed))
 THEN RAISE EXCEPTION 'Invalid difference fields' USING ERRCODE='22023'; END IF;
 norm:='{}';
 FOREACH k IN ARRAY allowed LOOP
   IF k='qualitativeConcerns' AND (input->k IS NULL OR input->k='null'::jsonb) THEN
    norm:=norm||jsonb_build_object(k,NULL); CONTINUE;
   END IF;
   IF jsonb_typeof(input->k) IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Invalid difference text' USING ERRCODE='22023'; END IF;
   val:=btrim(input->>k,E' \t\r\n');
   IF k IN ('differenceId','materialityAssessmentId') THEN
    IF val !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' OR val='00000000-0000-0000-0000-000000000000' THEN
     RAISE EXCEPTION 'Invalid difference identity' USING ERRCODE='22023'; END IF;
    val:=lower(val);
   ELSIF k IN ('accountArea','differenceType') THEN
    IF val !~ '^[A-Z0-9][A-Z0-9 _-]{0,79}$' THEN RAISE EXCEPTION 'Invalid difference label' USING ERRCODE='22023'; END IF;
   ELSIF k='currency' THEN
    IF val !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Invalid currency' USING ERRCODE='22023'; END IF;
   ELSIF k='amount' THEN
    IF val !~ '^-?(0|[1-9][0-9]{0,12})\.[0-9]{6}$' THEN
     RAISE EXCEPTION 'Exact signed six-place amount required' USING ERRCODE='22023'; END IF;
    IF val::numeric=0 THEN RAISE EXCEPTION 'A non-zero difference is required' USING ERRCODE='22023'; END IF;
   ELSIF public.native_manual_procedure_text(val,4000,false) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Invalid difference text' USING ERRCODE='22023';
   END IF;
   norm:=norm||jsonb_build_object(k,val);
 END LOOP;
 RETURN norm;
END $$;

CREATE FUNCTION native_difference_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,rev bigint,input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; p jsonb; ph text; fields jsonb; item uuid; origin public."NativeAuditDifferenceEvent"%ROWTYPE; b jsonb; h text; basis text;
BEGIN
 ctx:=public.native_difference_authority(f,c,g,u,s,e,a);
 fields:=public.native_difference_canonical(a,input);
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' THEN RAISE EXCEPTION 'Invalid request ID' USING ERRCODE='22023'; END IF;
 IF rev IS DISTINCT FROM (CASE WHEN a='EVALUATE' THEN 1 ELSE 0 END)::bigint THEN RAISE EXCEPTION 'Difference revision changed' USING ERRCODE='40001'; END IF;
 p:=public.native_difference_planning(f,c,g);
 IF p IS NULL THEN RAISE EXCEPTION 'Current independently approved planning is required' USING ERRCODE='23514'; END IF;
 ph:=public.native_manual_procedure_hash(p);
 IF a='DECLARE' THEN
  IF fields->>'currency' IS DISTINCT FROM p->>'currency' THEN RAISE EXCEPTION 'Difference currency does not match' USING ERRCODE='22023'; END IF;
  IF (SELECT count(*) FROM (SELECT id FROM public."NativeAuditDifferenceEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action)=(f,c,g,'DECLARE') LIMIT 500) z)>=500
  THEN RAISE EXCEPTION 'Difference register limit reached' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT FROM public."NativeAuditDifferenceEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action,x."planningHash",x."actorUserId")=(f,c,g,'RATIFY_MATERIALITY',ph,u))
  THEN RAISE EXCEPTION 'Difference preparer is the ratifying Partner' USING ERRCODE='42501'; END IF;
 ELSIF a='EVALUATE' THEN
  item:=(fields->>'differenceId')::uuid;
  SELECT * INTO origin FROM public."NativeAuditDifferenceEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x.action)=(f,c,g,item,'DECLARE');
  IF NOT FOUND OR origin."actorUserId"=u THEN RAISE EXCEPTION 'Difference evaluation denied' USING ERRCODE='42501'; END IF;
  IF origin."planningHash"<>ph OR origin."activationId" IS DISTINCT FROM (ctx->>'activationId')::uuid
    OR EXISTS(SELECT FROM public."NativeAuditDifferenceEvent" x WHERE x."differenceId"=item AND x.action='EVALUATE')
  THEN RAISE EXCEPTION 'Difference revision or basis changed' USING ERRCODE='40001'; END IF;
 ELSE
  IF fields->>'materialityAssessmentId' IS DISTINCT FROM p->>'assessmentId' THEN RAISE EXCEPTION 'Materiality changed' USING ERRCODE='40001'; END IF;
  IF u IN ((p->>'materialityAuthorId')::uuid,(p->>'materialityApproverId')::uuid)
   OR EXISTS(SELECT FROM public."NativeAuditDifferenceEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action,x."actorUserId")=(f,c,g,'DECLARE',u))
   THEN RAISE EXCEPTION 'Independent Partner ratification required' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT FROM public."NativeAuditDifferenceEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action,x."planningHash")=(f,c,g,'RATIFY_MATERIALITY',ph))
   THEN RAISE EXCEPTION 'This materiality basis is already ratified' USING ERRCODE='40001'; END IF;
 END IF;
 b:=jsonb_build_object('planningHash',ph,'materialityAssessmentId',p->'assessmentId','currency',p->'currency','differenceId',item,'originHash',origin."requestHash",'partnerGradeAssignmentId',ctx->'actorGrade'->'gradeAssignmentId');
 basis:=public.native_manual_procedure_hash(jsonb_build_array('difference-v1',f,c,g,u,s,e,ctx,b));
 h:=public.native_manual_procedure_hash(jsonb_build_array('difference-v1',r,a,rev,basis,fields));
 RETURN jsonb_build_object('action',a,'requestId',r,'engagementId',g,'expectedRevision',rev::text,'fields',fields,'canProceed',true,
  'blockers',jsonb_build_array(),'reviewBasis',basis,'requestHash',h,'basis',b,'__proof',p,'__activationId',ctx->'activationId');
END $$;

CREATE FUNCTION native_difference_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; b jsonb;
BEGIN
 p:=public.native_difference_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
   NEW."actorEpoch",NEW."requestId",NEW.action,NEW."expectedRevision",NEW.fields);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
 THEN RAISE EXCEPTION 'Difference review changed' USING ERRCODE='40001'; END IF;
 b:=p->'basis';
 NEW.fields:=p->'fields'; NEW."activationId":=(p->>'__activationId')::uuid;
 NEW."differenceId":=CASE NEW.action WHEN 'DECLARE' THEN NEW.id WHEN 'EVALUATE' THEN (b->>'differenceId')::uuid END;
 NEW.revision:=NEW."expectedRevision"+1; NEW."materialityAssessmentId":=(b->>'materialityAssessmentId')::uuid;
 NEW."planningHash":=b->>'planningHash'; NEW."planningProof":=p->'__proof';
 NEW."previewJson":=p-'__proof'-'__activationId'; NEW."createdAt":=clock_timestamp();
 NEW."receiptJson":=jsonb_build_object('requestId',NEW."requestId",'action',NEW.action,'engagementId',NEW."engagementId",
  'eventId',NEW.id,'differenceId',NEW."differenceId",'revision',NEW.revision::text,'requestHash',NEW."requestHash",'reviewBasis',NEW."reviewBasis",
  'status',CASE NEW.action WHEN 'DECLARE' THEN 'RECORDED' WHEN 'EVALUATE' THEN 'EVALUATED' ELSE 'MATERIALITY_RATIFIED' END);
 RETURN NEW;
END $$;
CREATE FUNCTION native_difference_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Reviewed audit difference history is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER native_difference_insert BEFORE INSERT ON "NativeAuditDifferenceEvent" FOR EACH ROW EXECUTE FUNCTION native_difference_insert();
CREATE TRIGGER native_difference_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeAuditDifferenceEvent" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON "NativeAuditDifferenceEvent" FROM PUBLIC;
REVOKE ALL ON FUNCTION native_difference_authority(uuid,uuid,uuid,uuid,uuid,bigint,text),
 native_difference_planning(uuid,uuid,uuid), native_difference_canonical(text,jsonb),
 native_difference_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,bigint,jsonb), native_difference_insert(),native_difference_immutable() FROM PUBLIC;
COMMIT;
