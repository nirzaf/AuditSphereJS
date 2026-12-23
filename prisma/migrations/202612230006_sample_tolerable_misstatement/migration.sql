-- R23-D04: every new account-balance sample states its own tolerable misstatement, never above the approved
-- performance materiality (stored as "tolerableError") it was planned under. Earlier selections stay as recorded.
BEGIN;
CREATE OR REPLACE FUNCTION native_tb_schedule_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,rev bigint,v jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; pop jsonb; act uuid; p jsonb; schedule public."NativeTbScheduleEvent"%ROWTYPE; approval public."NativeTbScheduleEvent"%ROWTYPE;
 aid uuid; d uuid; input jsonb; keys text[]; wording text; threshold text; outcome jsonb; basis text; h text;
 misstatement text; performance numeric;
BEGIN
 ctx:=public.native_tb_schedule_authority(f,c,g,u,s,e,a); act:=(ctx->>'activationId')::uuid;
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>30000
  THEN RAISE EXCEPTION 'Invalid schedule request' USING ERRCODE='22023'; END IF;
 IF rev IS DISTINCT FROM (CASE a WHEN 'PREPARE' THEN 0 WHEN 'APPROVE' THEN 1 ELSE 2 END)::bigint
  THEN RAISE EXCEPTION 'Schedule revision changed' USING ERRCODE='40001'; END IF;
 keys:=CASE a WHEN 'PREPARE' THEN ARRAY['rationale'] WHEN 'APPROVE' THEN ARRAY['scheduleId','conclusion']
  ELSE ARRAY['procedureId','scheduleId','keyItemThreshold','tolerableMisstatement','rationale'] END;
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
   misstatement:=v->>'tolerableMisstatement';
   IF misstatement !~ '^(0|[1-9][0-9]{0,12})\.[0-9]{6}$' THEN RAISE EXCEPTION 'A positive exact F6 tolerable misstatement is required' USING ERRCODE='22023'; END IF;
   SELECT m."tolerableError" INTO performance FROM public."MaterialityAssessment" m
     WHERE (m."firmId",m."clientId",m."engagementId",m.id)=(f,c,g,(pop->'__proof'->'planning'->>'assessmentId')::uuid);
   IF performance IS NULL OR misstatement::numeric<=0 OR misstatement::numeric>performance THEN
    RAISE EXCEPTION 'Tolerable misstatement must be above zero and not exceed performance materiality' USING ERRCODE='23514'; END IF;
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
CREATE OR REPLACE FUNCTION native_gl_cutoff_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,v jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; p jsonb; d jsonb; sched jsonb; sel jsonb; chosen jsonb; result jsonb; item jsonb; detail jsonb; opt jsonb;
 detail_id uuid; sched_id uuid; sel_id uuid; proc uuid; act uuid; keys text[]; t text; basis text; h text; signer_proof jsonb;
 misstatement text; performance numeric;
 uid_pattern text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
BEGIN
 IF a IS NULL OR a NOT IN ('PREPARE_SCHEDULE','APPROVE_SCHEDULE','SAMPLE','REVIEW_SELECTION','RECORD_CUTOFF') OR r IS NULL
  OR r='00000000-0000-0000-0000-000000000000' OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>26000
 THEN RAISE EXCEPTION 'Invalid GL cut-off command' USING ERRCODE='22023'; END IF;
 ctx:=public.native_gl_cutoff_authority(f,c,g,u,s,e,a); act:=(ctx->>'activationId')::uuid;
 keys:=CASE a WHEN 'PREPARE_SCHEDULE' THEN ARRAY['periodId','accountCode','asOfDate']
 WHEN 'APPROVE_SCHEDULE' THEN ARRAY['scheduleId','conclusion'] WHEN 'SAMPLE' THEN ARRAY['scheduleId','procedureId','keyItemThreshold','tolerableMisstatement','rationale']
 WHEN 'REVIEW_SELECTION' THEN ARRAY['selectionId','decision','conclusion']
 ELSE ARRAY['selectionItemId','periodEndDate','transactionDate','documentDate','shipReceiveDate','workPerformed','evidenceReferences','expectedRevision'] END;
 IF NOT v?&keys OR EXISTS(SELECT FROM jsonb_each(v) j WHERE NOT j.key=ANY(keys) OR
  (j.key NOT IN ('shipReceiveDate','evidenceReferences','expectedRevision') AND jsonb_typeof(j.value) IS DISTINCT FROM 'string'))
 THEN RAISE EXCEPTION 'Invalid cut-off field shapes' USING ERRCODE='22023'; END IF;
 IF a='PREPARE_SCHEDULE' THEN
  IF v->>'periodId'!~uid_pattern OR v->>'asOfDate'!~'^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'Invalid exact GL scope' USING ERRCODE='22023'; END IF;
  p:=public.native_gl_cutoff_population(f,c,g,(v->>'periodId')::uuid,v->>'accountCode',(v->>'asOfDate')::date);
  IF p IS NULL THEN RAISE EXCEPTION 'Complete current accepted GL with explicit document dates and current planning is required' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT FROM public."NativeGlCutOffEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.action,x."sourceDigest")=
     (f,c,g,'PREPARE_SCHEDULE',p->>'sourceDigest')) THEN RAISE EXCEPTION 'A schedule already pins this exact population' USING ERRCODE='40001'; END IF;
  signer_proof:=jsonb_build_object('source',p);
  sched:=jsonb_build_object('scheduleId',NULL,'status','DRAFT','sourceDigest',p->'sourceDigest','periodId',p->'periodId',
   'accountCode',p->'accountCode','asOfDate',p->'asOfDate','currency','QAR','populationCount',p->'retainedLineCount','rows',p->'rows');
 ELSIF a IN ('APPROVE_SCHEDULE','SAMPLE') THEN
  IF v->>'scheduleId'!~uid_pattern THEN RAISE EXCEPTION 'Invalid schedule ID' USING ERRCODE='22023'; END IF;
  sched_id:=(v->>'scheduleId')::uuid;
  sched:=public.native_gl_cutoff_schedule(f,c,g,sched_id);
  IF sched IS NULL OR sched->>'__activationId' IS DISTINCT FROM act::text THEN RAISE EXCEPTION 'Current GL source is unavailable' USING ERRCODE='40001'; END IF;
  p:=sched->'__source';
  IF a='APPROVE_SCHEDULE' THEN
   IF public.native_manual_procedure_text(v->>'conclusion',4000,false) IS DISTINCT FROM true THEN RAISE EXCEPTION 'A bounded conclusion is required' USING ERRCODE='22023'; END IF;
   IF sched->>'__makerId'=u::text THEN RAISE EXCEPTION 'Independent schedule reviewer required' USING ERRCODE='42501'; END IF;
   IF sched->>'status'<>'DRAFT' THEN RAISE EXCEPTION 'Schedule already reviewed' USING ERRCODE='40001'; END IF;
   signer_proof:=jsonb_build_object('source',p);
  ELSE
   IF v->>'procedureId'!~uid_pattern OR v->>'keyItemThreshold'!~'^(0|[1-9][0-9]{0,12})\.[0-9]{6}$' OR
     public.native_manual_procedure_text(v->>'rationale',4000,false) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Exact bounded posted-transaction KEY_ITEM intent required' USING ERRCODE='22023'; END IF;
   proc:=(v->>'procedureId')::uuid; d:=public.native_tb_schedule_procedure(f,c,g,act,proc);
   IF d IS NULL OR sched->>'status'<>'APPROVED' THEN RAISE EXCEPTION 'Current approved schedule and applicable supplemental procedure required' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT FROM public."NativeGlCutOffEvent" x WHERE (x."scheduleId",x."procedureId",x.action)=(sched_id,proc,'SAMPLE'))
    THEN RAISE EXCEPTION 'Selection already exists' USING ERRCODE='40001'; END IF;
   misstatement:=v->>'tolerableMisstatement';
   IF misstatement !~ '^(0|[1-9][0-9]{0,12})\.[0-9]{6}$' THEN RAISE EXCEPTION 'A positive exact F6 tolerable misstatement is required' USING ERRCODE='22023'; END IF;
   SELECT m."tolerableError" INTO performance FROM public."MaterialityAssessment" m
     WHERE (m."firmId",m."clientId",m."engagementId",m.id)=(f,c,g,(p->'planning'->>'assessmentId')::uuid);
   IF performance IS NULL OR misstatement::numeric<=0 OR misstatement::numeric>performance THEN
    RAISE EXCEPTION 'Tolerable misstatement must be above zero and not exceed performance materiality' USING ERRCODE='23514'; END IF;
   opt:=public.native_tb_schedule_outcome(p,(v->>'keyItemThreshold')::numeric);
   IF opt IS NULL THEN RAISE EXCEPTION 'No exact rows meet the threshold' USING ERRCODE='23514'; END IF;
   SELECT jsonb_agg(z.v||jsonb_build_object('absoluteAmount',picked->'absoluteAmount','cumulativeAbsoluteAmount',picked->'cumulativeAbsoluteAmount',
     'inclusionReason',picked->'inclusionReason','periodEndDate',p->'asOfDate','transactionDate',z.v->'postingDate',
     'evidenceReferences',jsonb_build_array(z.v->'evidenceReference'),'selectionItemId',NULL,'cutOff',NULL) ORDER BY ord),
    jsonb_agg(z.v||jsonb_build_object('absoluteAmount',picked->'absoluteAmount','cumulativeAbsoluteAmount',picked->'cumulativeAbsoluteAmount',
     'inclusionReason',picked->'inclusionReason') ORDER BY ord)
   INTO chosen,item FROM jsonb_array_elements(opt->'items') WITH ORDINALITY j(picked,ord)
   JOIN jsonb_array_elements(p->'rows') z(v) ON z.v->>'sourceRowId'=picked->>'sourceRowId';
   signer_proof:=jsonb_build_object('sourceDigest',p->'sourceDigest','scheduleReviewId',sched->'__reviewId','scheduleReviewHash',sched->'__reviewHash',
    'procedure',d,'outcome',opt,'selectedRows',item);
   sel:=jsonb_build_object('selectionId',NULL,'scheduleId',sched_id,'procedureId',proc,'status','SUBMITTED','sourceDigest',p->'sourceDigest',
    'selectedCount',opt->'selectedCount','populationCount',opt->'populationCount','selectedAbsoluteTotal',opt->'selectedAbsoluteTotal',
    'selectedSignedTotal',opt->'selectedSignedTotal','coveragePercent',opt->'coveragePercent','items',chosen);
  END IF;
 ELSE
  IF a='REVIEW_SELECTION' THEN
   IF v->>'selectionId'!~uid_pattern OR v->>'decision' IS DISTINCT FROM 'REVIEWED' OR
    public.native_manual_procedure_text(v->>'conclusion',4000,false) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Exact independent selection review is required' USING ERRCODE='22023'; END IF;
   sel_id:=(v->>'selectionId')::uuid;
  ELSE
   IF v->>'selectionItemId'!~uid_pattern OR v->'shipReceiveDate' IS DISTINCT FROM 'null'::jsonb OR v->'expectedRevision' IS DISTINCT FROM '0'::jsonb OR
    jsonb_typeof(v->'evidenceReferences') IS DISTINCT FROM 'array' OR public.native_manual_procedure_text(v->>'workPerformed',20000,false) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Exact imported date only and retained row evidence are required' USING ERRCODE='22023'; END IF;
   detail_id:=(v->>'selectionItemId')::uuid;
   SELECT i."selectionId" INTO sel_id FROM public."NativeGlCutOffSampleItem" i WHERE (i."firmId",i."clientId",i."engagementId",i.id)=(f,c,g,detail_id);
   IF sel_id IS NULL THEN RAISE EXCEPTION 'Selection item scope denied' USING ERRCODE='42501'; END IF;
  END IF;
  sel:=public.native_gl_cutoff_selection(f,c,g,sel_id);
  IF sel IS NULL OR sel->>'__activationId' IS DISTINCT FROM act::text THEN RAISE EXCEPTION 'Current selected GL population unavailable' USING ERRCODE='40001'; END IF;
  sched_id:=(sel->>'scheduleId')::uuid; proc:=(sel->>'procedureId')::uuid; d:=sel->'__procedure';
  signer_proof:=jsonb_build_object('sourceDigest',sel->'sourceDigest','sampleReceiptId',sel_id,'sampleRequestHash',sel->'__sampleHash','procedure',d);
  IF a='REVIEW_SELECTION' THEN
   IF sel->>'__makerId'=u::text THEN RAISE EXCEPTION 'Independent selection reviewer required' USING ERRCODE='42501'; END IF;
   IF sel->>'status'<>'SUBMITTED' THEN RAISE EXCEPTION 'Selection already reviewed' USING ERRCODE='40001'; END IF;
  ELSE
   IF sel->>'status'<>'REVIEWED' THEN RAISE EXCEPTION 'Current reviewed selection is required' USING ERRCODE='23514'; END IF;
   SELECT o INTO item FROM jsonb_array_elements(sel->'items') o WHERE o->>'selectionItemId'=detail_id::text;
   IF item IS NULL THEN RAISE EXCEPTION 'Selected item no longer current' USING ERRCODE='40001'; END IF;
   IF item->'cutOff' IS DISTINCT FROM 'null'::jsonb THEN RAISE EXCEPTION 'Initial cut-off record already exists' USING ERRCODE='40001'; END IF;
   IF v->'periodEndDate' IS DISTINCT FROM item->'periodEndDate' OR v->'transactionDate' IS DISTINCT FROM item->'postingDate'
    OR v->'documentDate' IS DISTINCT FROM item->'documentDate' OR v->'evidenceReferences' IS DISTINCT FROM item->'evidenceReferences'
   THEN RAISE EXCEPTION 'Review exact imported document and booked dates and sealed row evidence' USING ERRCODE='22023'; END IF;
   result:=jsonb_build_object('selectionItemId',detail_id,'sourceRowId',item->'sourceRowId','periodEndDate',item->'periodEndDate',
    'transactionDate',item->'postingDate','documentDate',item->'documentDate','evidenceReferences',item->'evidenceReferences',
    'periodEndIndicator',CASE WHEN item->>'postingDate'<=item->>'periodEndDate' THEN 'BEFORE_PERIOD_END' ELSE 'AFTER_PERIOD_END' END,
    'isCutOffException',(item->>'postingDate'<=item->>'periodEndDate')<>(item->>'documentDate'<=item->>'periodEndDate'),'revision',1);
   signer_proof:=signer_proof||jsonb_build_object('reviewId',sel->'__reviewId','reviewHash',sel->'__reviewHash','selectedCutOff',result);
  END IF;
 END IF;
 IF a IN ('PREPARE_SCHEDULE','SAMPLE') AND (SELECT count(*) FROM (SELECT 1 FROM public."NativeGlCutOffEvent" x WHERE
   (x."firmId",x."clientId",x."engagementId",x.action)=(f,c,g,a) LIMIT 100) y)>=100
 THEN RAISE EXCEPTION 'Population command cap reached' USING ERRCODE='23514'; END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('native-posted-gl-cutoff-basis-v1',f,c,g,u,s,e,a,ctx,signer_proof));
 h:=public.native_manual_procedure_hash(jsonb_build_array('native-posted-gl-cutoff-command-v1',basis,r,v));
 RETURN public.native_gl_cutoff_flags()||jsonb_build_object('action',a,'requestId',r,'engagementId',g,'fields',v,'reviewBasis',basis,'requestHash',h,
  'canProceed',true,'schedule',sched-ARRAY['__source','__makerId','__reviewId','__reviewHash','__activationId'],
  'selection',sel-ARRAY['__makerId','__reviewId','__reviewHash','__activationId','__procedure','__sampleHash'],
  'cutOff',result,'sourceDigest',coalesce(p->'sourceDigest',sel->'sourceDigest'),
  '__scope',jsonb_build_object('activationId',act,'scheduleId',sched_id,'selectionId',sel_id,'procedureId',proc,'selectionItemId',detail_id),
  '__proof',signer_proof);
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'Invalid period date' USING ERRCODE='22023';
END $$;
COMMIT;
