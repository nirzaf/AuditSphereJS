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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW'
));
CREATE FUNCTION native_tb_schedule_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,a text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE role_name text; t timestamp; created timestamp; required text[]; perm text; ctx jsonb; actor_grade jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR a IS NULL OR a NOT IN ('PREPARE','APPROVE','SAMPLE')
 THEN RAISE EXCEPTION 'A locked trial balance schedule command is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 SELECT usr.role INTO role_name FROM public."User" usr WHERE usr.id=u AND usr.active
   AND usr.role=CASE WHEN a IN ('PREPARE','SAMPLE') THEN 'PREPARER' ELSE 'APPROVER' END FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule actor denied' USING ERRCODE='42501'; END IF;
 SELECT ss."createdAt" INTO created FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u)
    AND ss."revokedAt" IS NULL AND ss."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND created<x."revokedBefore")
 THEN RAISE EXCEPTION 'Schedule session unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,role_name) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule seat denied' USING ERRCODE='42501'; END IF;
 required:=CASE WHEN a='PREPARE' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_TB_SCHEDULE_PREPARE']
 WHEN a='SAMPLE' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_MANUAL_RESULT_SUBMIT']
 ELSE ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_TB_SCHEDULE_REVIEW'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g)
    AND (perm NOT IN ('NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW')
         OR (x."clientId"=c AND x."engagementId"=g AND x."clientId" IS NOT NULL AND x."engagementId" IS NOT NULL))
    AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t)
    ORDER BY x.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Schedule action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF a='APPROVE' THEN
  actor_grade:=public.native_difference_grade_locked(f,c,g,u);
  IF coalesce((actor_grade->>'rank')::int,0)<3 THEN
   RAISE EXCEPTION 'Review requires a current audit manager grade' USING ERRCODE='42501'; END IF;
 END IF;
 ctx:=public.native_audit_finding_context(f,c,g,u,e);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb
   OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
   OR (ctx->>'inputGeneration')::bigint<=0
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN (ctx-'responseBlockers'-'designationBlockers')||jsonb_build_object('actorGrade',actor_grade);
END $$;

CREATE TABLE "NativeTbScheduleEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "scheduleId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',"procedureId" uuid,"selectionId" uuid,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 action varchar(7) NOT NULL CHECK(action IN ('PREPARE','APPROVE','SAMPLE')),
 "expectedRevision" bigint NOT NULL,fields jsonb NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),"requestHash" char(64) NOT NULL CHECK("requestHash"~'^[0-9a-f]{64}$'),
 "sourceDigest" char(64) NOT NULL DEFAULT '', "population" jsonb NOT NULL DEFAULT '{}',
 "previewJson" jsonb NOT NULL DEFAULT '{}',"receiptJson" jsonb NOT NULL DEFAULT '{}',
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_tb_schedule_scope_key UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_tb_schedule_request_key UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_tb_schedule_selection_key UNIQUE("firmId","clientId","engagementId","selectionId"),
 CONSTRAINT native_tb_schedule_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
   REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_tb_schedule_origin_fk FOREIGN KEY ("firmId","clientId","engagementId","scheduleId")
   REFERENCES "NativeTbScheduleEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_tb_schedule_procedure_fk FOREIGN KEY ("firmId","clientId","engagementId","procedureId")
   REFERENCES "NativeManualProcedureDefinition"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("sourceDigest"~'^[0-9a-f]{64}$'),
 CHECK ((action='PREPARE' AND "expectedRevision"=0 AND "scheduleId"=id AND "procedureId" IS NULL AND "selectionId" IS NULL)
  OR (action='APPROVE' AND "expectedRevision"=1 AND "scheduleId"<>id AND "procedureId" IS NULL AND "selectionId" IS NULL)
  OR (action='SAMPLE' AND "expectedRevision"=2 AND "scheduleId"<>id AND "procedureId" IS NOT NULL AND "selectionId"=id))
);
CREATE UNIQUE INDEX native_tb_schedule_one_source ON "NativeTbScheduleEvent"("firmId","clientId","engagementId","sourceDigest") WHERE action='PREPARE';
CREATE UNIQUE INDEX native_tb_schedule_approve_once ON "NativeTbScheduleEvent"("scheduleId") WHERE action='APPROVE';
CREATE UNIQUE INDEX native_tb_schedule_sample_once ON "NativeTbScheduleEvent"("scheduleId","procedureId") WHERE action='SAMPLE';
CREATE INDEX native_tb_schedule_scope_read ON "NativeTbScheduleEvent"("firmId","clientId","engagementId",action,"createdAt",id);

CREATE TABLE "NativeTbSampleItem" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"selectionId" uuid NOT NULL,
 "sourceRowId" uuid NOT NULL REFERENCES "PeriodDatasetRow"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 ordinal int NOT NULL CHECK(ordinal BETWEEN 1 AND 500),"stableRowId" text NOT NULL,
 "signedAmount" numeric(28,6) NOT NULL,"cumulativeAbsoluteAmount" numeric(28,6) NOT NULL,
 currency char(3) NOT NULL,"inclusionReason" text NOT NULL,
 CONSTRAINT native_tb_sample_item_selection_fk FOREIGN KEY ("firmId","clientId","engagementId","selectionId")
   REFERENCES "NativeTbScheduleEvent"("firmId","clientId","engagementId","selectionId") ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_tb_sample_item_order UNIQUE("selectionId",ordinal),
 CONSTRAINT native_tb_sample_item_source UNIQUE("selectionId","sourceRowId")
);
CREATE FUNCTION native_tb_schedule_population(f uuid,c uuid,g uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; draft record; total int; all_rows jsonb; net numeric; gross numeric; bad int; signed_proof jsonb;
BEGIN
 p:=public.native_manual_result_planning_basis(f,c,g);
 IF p IS NULL OR p->>'bookId' IS NOT NULL THEN RETURN NULL; END IF;
 SELECT d.id,d."rowCount",d."sourceLayout",d."normalizedDatasetDigest",d."importedByUserId",d."rawFileSha256Hex",t."acceptedByUserId",
   t.entity,t.currency,t."sourceIdentityHash"
   INTO draft FROM public."PeriodDataset" d JOIN public."PeriodSourceDecision" t ON (t."firmId",t."clientId",t."engagementId",t."datasetId")=(f,c,g,d.id)
 WHERE (d."firmId",d."clientId",d."engagementId",d.id,t.id)=(f,c,g,(p->>'datasetId')::uuid,(p->>'sourceDecisionId')::uuid)
   AND d."bookId" IS NULL AND d."importState"='SEALED' AND d."importedByUserId"<>t."acceptedByUserId"
   AND d.currency=t.currency AND d."periodId"=t."periodId";
 IF NOT FOUND OR draft."rowCount" NOT BETWEEN 1 AND 500 THEN RETURN NULL; END IF;
 SELECT count(*)::int,count(*) FILTER (WHERE r.currency<>draft.currency OR r.entity<>draft.entity OR r."sourceLine"<1),
   sum(r.amount),sum(abs(r.amount)),jsonb_agg(jsonb_build_object('sourceRowId',r.id,'stableRowId',r.id::text,'sourceLine',r."sourceLine",
    'accountCode',r."accountCode",'accountName',r."accountName",'signedAmount',r.amount::text,'currency',r.currency)
    ORDER BY r."sourceLine",r.id)
 INTO total,bad,net,gross,all_rows
 FROM public."PeriodDatasetRow" r WHERE r."datasetId"=draft.id;
 IF total<>draft."rowCount" OR bad<>0 OR net<>0 OR gross<=0 OR gross>9999999999999999999.999999 THEN RETURN NULL; END IF;
 signed_proof:=jsonb_build_object('origin','TRIAL_BALANCE_ACCOUNT_BALANCES','planning',p,'sourceIdentityHash',draft."sourceIdentityHash",
   'rawFileSha256Hex',draft."rawFileSha256Hex",'rowCount',total,'rows',all_rows,'signedTotal',net::numeric(28,6)::text,
   'absoluteTotal',gross::numeric(28,6)::text);
 RETURN jsonb_build_object('datasetId',draft.id,'sourceDecisionId',p->'sourceDecisionId','currency',draft.currency,'entity',draft.entity,
  'sourceDigest',public.native_manual_procedure_hash(signed_proof),'rowCount',total,'signedTotal',net::numeric(28,6)::text,
  'absoluteTotal',gross::numeric(28,6)::text,'residual','0.000000','rows',all_rows,'__proof',signed_proof);
END $$;

CREATE FUNCTION native_tb_schedule_procedure(f uuid,c uuid,g uuid,act uuid,d uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('procedureId',q.id,'publicationId',p.id,'applicabilityId',a.id,'contentHash',q."contentHash",
   'inputGeneration',q."inputGeneration"::text,'title',q.title,'code',q.code)
 FROM public."NativeManualProcedureDefinition" q
 JOIN public."NativeManualProcedureDecision" a ON (a."firmId",a."clientId",a."engagementId",a."definitionId",a.kind)=(f,c,g,q.id,'APPLICABLE')
 JOIN public."NativeManualProcedureDecision" p ON (p."firmId",p."clientId",p."engagementId",p."definitionId",p.id,p.kind)=(f,c,g,q.id,a."publicationId",'PUBLISH')
 JOIN public."Engagement" eng ON (eng."firmId",eng."clientId",eng.id)=(f,c,g)
 JOIN public."Client" cl ON (cl."firmId",cl.id)=(f,c)
 WHERE (q."firmId",q."clientId",q."engagementId",q.id,q."activationId",q."engagementVersion",q."inputGeneration")=(f,c,g,d,act,eng.version,cl."inputGeneration")
 AND (a."activationId",a."engagementVersion",a."inputGeneration",a."contentHash")=(act,eng.version,cl."inputGeneration",q."contentHash")
 AND (p."activationId",p."engagementVersion",p."inputGeneration",p."contentHash")=(act,eng.version,cl."inputGeneration",q."contentHash")
 AND q."actorUserId" NOT IN (a."actorUserId",p."actorUserId")
$$;

CREATE FUNCTION native_tb_schedule_outcome(pop jsonb,threshold numeric) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE num int; sampled int; abs_total numeric; signed_total numeric; selected_abs numeric; selected_signed numeric;
 items jsonb; q numeric; rem numeric; denom numeric; numerator numeric;
BEGIN
 IF threshold IS NULL OR threshold<=0 THEN RETURN NULL; END IF;
 WITH ordered AS (
   SELECT x.item_json,x.ord,(x.item_json->>'signedAmount')::numeric AS signed,abs((x.item_json->>'signedAmount')::numeric) AS exposure
   FROM jsonb_array_elements(pop->'rows') WITH ORDINALITY x(item_json,ord)
   WHERE (x.item_json->>'signedAmount')::numeric<>0
 ), running AS (
   SELECT o.*,sum(exposure) OVER (ORDER BY ord) AS running_absolute FROM ordered o
 )
 SELECT count(*)::int,count(*) FILTER(WHERE exposure>=threshold),sum(exposure),sum(signed),
   sum(exposure) FILTER(WHERE exposure>=threshold),sum(signed) FILTER(WHERE exposure>=threshold),
   jsonb_agg(jsonb_build_object('sourceRowId',item_json->'sourceRowId','stableRowId',item_json->'stableRowId',
     'signedAmount',signed::numeric(28,6)::text,'absoluteAmount',exposure::numeric(28,6)::text,
     'cumulativeAbsoluteAmount',running_absolute::numeric(28,6)::text,
     'inclusionReason','Key item: exposure '||exposure::numeric(28,6)::text||' is at or above the threshold '||threshold::numeric(28,6)::text||'.')
     ORDER BY ord) FILTER(WHERE exposure>=threshold)
 INTO num,sampled,abs_total,signed_total,selected_abs,selected_signed,items
 FROM running;
 IF sampled IS NULL OR sampled=0 OR abs_total<=0 THEN RETURN NULL; END IF;
 denom:=abs_total*1000000; numerator:=selected_abs*100000000000000;
 q:=div(numerator,denom); rem:=mod(numerator,denom);
 IF rem*2>denom OR (rem*2=denom AND mod(q,2)=1) THEN q:=q+1; END IF;
 RETURN jsonb_build_object('method','KEY_ITEM','populationCount',num,'populationSignedTotal',signed_total::numeric(28,6)::text,
   'populationAbsoluteTotal',abs_total::numeric(28,6)::text,'selectedCount',sampled,'selectedAbsoluteTotal',selected_abs::numeric(28,6)::text,
   'selectedSignedTotal',selected_signed::numeric(28,6)::text,'coveragePercent',(q/1000000)::numeric(28,6)::text,
   'seed',NULL,'interval',NULL,'keyItemThreshold',threshold::numeric(28,6)::text,'items',items,'strata',NULL);
END $$;

CREATE FUNCTION native_tb_schedule_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,rev bigint,v jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; pop jsonb; act uuid; p jsonb; schedule public."NativeTbScheduleEvent"%ROWTYPE; approval public."NativeTbScheduleEvent"%ROWTYPE;
 aid uuid; d uuid; input jsonb; keys text[]; wording text; threshold text; outcome jsonb; basis text; h text;
BEGIN
 ctx:=public.native_tb_schedule_authority(f,c,g,u,s,e,a); act:=(ctx->>'activationId')::uuid;
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>30000
  THEN RAISE EXCEPTION 'Invalid schedule request' USING ERRCODE='22023'; END IF;
 IF rev IS DISTINCT FROM (CASE a WHEN 'PREPARE' THEN 0 WHEN 'APPROVE' THEN 1 ELSE 2 END)::bigint
  THEN RAISE EXCEPTION 'Schedule revision changed' USING ERRCODE='40001'; END IF;
 keys:=CASE a WHEN 'PREPARE' THEN ARRAY['rationale'] WHEN 'APPROVE' THEN ARRAY['scheduleId','conclusion']
  ELSE ARRAY['procedureId','scheduleId','keyItemThreshold','rationale'] END;
 IF NOT v ?& keys OR EXISTS(SELECT FROM jsonb_object_keys(v) x WHERE NOT x=ANY(keys))
  THEN RAISE EXCEPTION 'Invalid schedule fields' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT FROM jsonb_each(v) x WHERE jsonb_typeof(x.value) IS DISTINCT FROM 'string')
  THEN RAISE EXCEPTION 'Invalid schedule field type' USING ERRCODE='22023'; END IF;
 wording:=v->>(CASE WHEN a='APPROVE' THEN 'conclusion' ELSE 'rationale' END);
 IF public.native_manual_procedure_text(wording,4000,false) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'A bounded schedule rationale or conclusion is required' USING ERRCODE='22023'; END IF;
 pop:=public.native_tb_schedule_population(f,c,g);
 IF pop IS NULL THEN RAISE EXCEPTION 'A current accepted same-entity balanced no-book trial balance is required' USING ERRCODE='23514'; END IF;
 IF a='PREPARE' THEN
  IF EXISTS(SELECT FROM public."NativeTbScheduleEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action,x."sourceDigest")=(f,c,g,'PREPARE',pop->>'sourceDigest'))
   THEN RAISE EXCEPTION 'This exact source already has a schedule' USING ERRCODE='40001'; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public."NativeTbScheduleEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action)=(f,c,g,'PREPARE') LIMIT 100)x)>=100
   THEN RAISE EXCEPTION 'Schedule history limit is reached' USING ERRCODE='23514'; END IF;
 ELSE
  IF (v->>'scheduleId') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RAISE EXCEPTION 'Invalid schedule ID' USING ERRCODE='22023'; END IF;
  aid:=(v->>'scheduleId')::uuid;
  SELECT * INTO schedule FROM public."NativeTbScheduleEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x.action)=(f,c,g,aid,'PREPARE');
  IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
  IF schedule."activationId"<>act OR schedule."sourceDigest"<>pop->>'sourceDigest' OR schedule.population IS DISTINCT FROM pop->'__proof'
   THEN RAISE EXCEPTION 'Schedule source changed' USING ERRCODE='40001'; END IF;
  SELECT * INTO approval FROM public."NativeTbScheduleEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."scheduleId",x.action)=(f,c,g,aid,'APPROVE');
  IF a='APPROVE' THEN
   IF schedule."actorUserId"=u THEN RAISE EXCEPTION 'Independent schedule reviewer required' USING ERRCODE='42501'; END IF;
   IF approval.id IS NOT NULL THEN RAISE EXCEPTION 'Schedule already approved' USING ERRCODE='40001'; END IF;
  ELSE
   IF approval.id IS NULL OR approval."actorUserId"=schedule."actorUserId" OR approval."sourceDigest"<>schedule."sourceDigest"
       OR approval.population IS DISTINCT FROM schedule.population THEN
    RAISE EXCEPTION 'Exact independently approved current schedule is required' USING ERRCODE='23514'; END IF;
   IF (v->>'procedureId') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RAISE EXCEPTION 'Invalid procedure ID' USING ERRCODE='22023'; END IF;
   d:=(v->>'procedureId')::uuid;
   IF NOT EXISTS (SELECT 1 FROM public."NativeManualProcedureDefinition" q
     WHERE (q."firmId",q."clientId",q."engagementId",q.id)=(f,c,g,d))
   THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
   p:=public.native_tb_schedule_procedure(f,c,g,act,d);
   IF p IS NULL THEN RAISE EXCEPTION 'Exact current applicable supplemental procedure is required' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT FROM public."NativeTbScheduleEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."scheduleId",x."procedureId",x.action)=(f,c,g,aid,d,'SAMPLE'))
    THEN RAISE EXCEPTION 'Selection already exists for this procedure and source' USING ERRCODE='23505'; END IF;
   threshold:=v->>'keyItemThreshold';
   IF threshold !~ '^(0|[1-9][0-9]{0,12})\.[0-9]{6}$' THEN RAISE EXCEPTION 'A positive exact F6 threshold is required' USING ERRCODE='22023'; END IF;
   outcome:=public.native_tb_schedule_outcome(pop,threshold::numeric);
   IF outcome IS NULL THEN RAISE EXCEPTION 'No account balances met the positive threshold' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('tb-schedule-v1',f,c,g,u,s,e,ctx,rev,a,aid,d,schedule."requestHash",approval."requestHash",pop->>'sourceDigest',p));
 h:=public.native_manual_procedure_hash(jsonb_build_array('tb-schedule-v1',r,basis,v,outcome));
 RETURN jsonb_build_object('nativeTbAccountSamplingOnly',true,'engagementId',g,'requestId',r,'action',a,'expectedRevision',rev::text,
  'fields',v,'canProceed',true,'blockers',jsonb_build_array(),'reviewBasis',basis,'requestHash',h,'basis',(pop-'__proof')||jsonb_build_object('scheduleId',aid),
  'sourceDigest',pop->'sourceDigest','outcome',outcome,'__proof',pop->'__proof','__procedure',p,'__activationId',act);
END $$;

CREATE FUNCTION native_tb_schedule_insert() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_tb_schedule_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
  NEW."actorEpoch",NEW."requestId",NEW.action,NEW."expectedRevision",NEW.fields);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
 THEN RAISE EXCEPTION 'Schedule preview changed' USING ERRCODE='40001'; END IF;
 NEW."activationId":=(p->>'__activationId')::uuid; NEW."sourceDigest":=p->>'sourceDigest'; NEW.population:=p->'__proof';
 NEW."scheduleId":=CASE NEW.action WHEN 'PREPARE' THEN NEW.id ELSE (p->'fields'->>'scheduleId')::uuid END;
 NEW."procedureId":=(p->'__procedure'->>'procedureId')::uuid; NEW."selectionId":=CASE WHEN NEW.action='SAMPLE' THEN NEW.id END;
 NEW."createdAt":=clock_timestamp(); NEW."previewJson":=p-'__proof'-'__activationId';
 NEW."receiptJson":=jsonb_build_object('eventId',NEW.id,'scheduleId',NEW."scheduleId",'selectionId',NEW."selectionId",'requestId',NEW."requestId",
  'engagementId',NEW."engagementId",'action',NEW.action,'requestHash',NEW."requestHash",'reviewBasis',NEW."reviewBasis",
  'status',CASE NEW.action WHEN 'PREPARE' THEN 'RECONCILED' WHEN 'APPROVE' THEN 'APPROVED' ELSE 'SUBMITTED' END);
 RETURN NEW;
END $$;
CREATE FUNCTION native_tb_sample_item_check() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE e public."NativeTbScheduleEvent"%ROWTYPE; item_payload jsonb; source_currency text;
BEGIN
 SELECT * INTO e FROM public."NativeTbScheduleEvent" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."selectionId",x.action)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."selectionId",'SAMPLE');
 item_payload:=e."previewJson"->'outcome'->'items'->(NEW.ordinal-1);
 source_currency:=e."previewJson"->'basis'->>'currency';
 IF item_payload IS NULL OR (NEW."sourceRowId",NEW."stableRowId",NEW."signedAmount",NEW."cumulativeAbsoluteAmount",NEW.currency::text,NEW."inclusionReason")
   IS DISTINCT FROM ((item_payload->>'sourceRowId')::uuid,item_payload->>'stableRowId',(item_payload->>'signedAmount')::numeric,(item_payload->>'cumulativeAbsoluteAmount')::numeric,source_currency,item_payload->>'inclusionReason')
 THEN RAISE EXCEPTION 'Selected account row must match the retained original' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION native_tb_sample_items() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.action='SAMPLE' THEN
  INSERT INTO public."NativeTbSampleItem"(id,"firmId","clientId","engagementId","selectionId","sourceRowId",ordinal,"stableRowId",
    "signedAmount","cumulativeAbsoluteAmount",currency,"inclusionReason")
  SELECT gen_random_uuid(),NEW."firmId",NEW."clientId",NEW."engagementId",NEW."selectionId",(x.item_json->>'sourceRowId')::uuid,x.ord::int,x.item_json->>'stableRowId',
    (x.item_json->>'signedAmount')::numeric,(x.item_json->>'cumulativeAbsoluteAmount')::numeric,NEW."previewJson"->'basis'->>'currency',x.item_json->>'inclusionReason'
  FROM jsonb_array_elements(NEW."previewJson"->'outcome'->'items') WITH ORDINALITY x(item_json,ord);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER native_tb_schedule_insert BEFORE INSERT ON "NativeTbScheduleEvent" FOR EACH ROW EXECUTE FUNCTION native_tb_schedule_insert();
CREATE TRIGGER native_tb_schedule_items AFTER INSERT ON "NativeTbScheduleEvent" FOR EACH ROW EXECUTE FUNCTION native_tb_sample_items();
CREATE TRIGGER native_tb_schedule_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeTbScheduleEvent" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
CREATE TRIGGER native_tb_sample_item_insert BEFORE INSERT ON "NativeTbSampleItem" FOR EACH ROW EXECUTE FUNCTION native_tb_sample_item_check();
CREATE TRIGGER native_tb_sample_item_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeTbSampleItem" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON "NativeTbScheduleEvent","NativeTbSampleItem" FROM PUBLIC;
REVOKE ALL ON FUNCTION native_tb_schedule_authority(uuid,uuid,uuid,uuid,uuid,bigint,text),native_tb_schedule_population(uuid,uuid,uuid),
 native_tb_schedule_procedure(uuid,uuid,uuid,uuid,uuid),native_tb_schedule_outcome(jsonb,numeric),
 native_tb_schedule_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,bigint,jsonb),native_tb_schedule_insert(),native_tb_sample_item_check(),native_tb_sample_items() FROM PUBLIC;
COMMIT;
