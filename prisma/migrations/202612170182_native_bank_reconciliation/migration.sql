
BEGIN;
CREATE TABLE "NativeBankReconciliationEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"activationId" uuid NOT NULL,
 "reconciliationId" uuid NOT NULL,"ledgerScheduleId" uuid NOT NULL,"statementScheduleId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 action varchar(7) NOT NULL CHECK(action IN ('CREATE','REVIEW')),"expectedGeneration" bigint NOT NULL,fields jsonb NOT NULL,
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,"sourceFingerprint" char(64) NOT NULL,
 "receiptJson" jsonb NOT NULL,"resultJson" jsonb NOT NULL,"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_bank_reconciliation_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_bank_reconciliation_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_bank_reconciliation_origin FOREIGN KEY("firmId","clientId","engagementId","reconciliationId")
  REFERENCES "NativeBankReconciliationEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_bank_reconciliation_ledger FOREIGN KEY("firmId","clientId","engagementId","ledgerScheduleId")
  REFERENCES "NativeBankScheduleEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_bank_reconciliation_statement FOREIGN KEY("firmId","clientId","engagementId","statementScheduleId")
  REFERENCES "NativeBankScheduleEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_bank_reconciliation_activation FOREIGN KEY("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK(("reconciliationId"<>id)=(action='REVIEW') AND "ledgerScheduleId"<>"statementScheduleId"),
 CHECK("sourceFingerprint"~'^[a-f0-9]{64}$' AND "reviewBasis"~'^[a-f0-9]{64}$' AND "requestHash"~'^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX native_bank_reconciliation_pair ON "NativeBankReconciliationEvent"("ledgerScheduleId","statementScheduleId") WHERE action='CREATE';
CREATE UNIQUE INDEX native_bank_reconciliation_review ON "NativeBankReconciliationEvent"("reconciliationId") WHERE action='REVIEW';
CREATE INDEX native_bank_reconciliation_scope_read ON "NativeBankReconciliationEvent"("firmId","clientId","engagementId",action,"createdAt",id);

CREATE FUNCTION native_bank_control_flags() RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT '{"nativeBankReconciliationOnly":true,"openingVerified":false,"statementExternallyVerified":false,"bankConfirmationEligible":false,"currency":"QAR"}'::jsonb
$$;
CREATE FUNCTION native_bank_pair(f uuid,c uuid,g uuid,l uuid,b uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ledger jsonb; stmt jsonb; fp text;
BEGIN
 IF l IS NULL OR b IS NULL OR l=b THEN RETURN NULL; END IF;
 ledger:=public.native_bank_schedule_current(f,c,g,l); stmt:=public.native_bank_schedule_current(f,c,g,b);
 IF ledger IS NULL OR stmt IS NULL OR ledger->>'kind'<>'BANK_LEDGER' OR stmt->>'kind'<>'BANK_STATEMENT'
  OR ledger->>'status'<>'APPROVED' OR stmt->>'status'<>'APPROVED'
  OR ledger->>'periodId' IS DISTINCT FROM stmt->>'periodId' OR ledger->>'accountCode' IS DISTINCT FROM stmt->>'accountCode'
  OR ledger->>'asOfDate' IS DISTINCT FROM stmt->>'asOfDate' OR ledger->>'__activationId' IS DISTINCT FROM stmt->>'__activationId'
  OR ledger->>'sourceDigest' IS DISTINCT FROM stmt->'__source'->>'ledgerSourceDigest'
  OR ledger->'__source'->>'accountId' IS DISTINCT FROM stmt->'__source'->>'accountId'
  OR ledger->>'sourceDigest'=stmt->>'sourceDigest' THEN RETURN NULL; END IF;
 IF (ledger->>'signedControlTotal')::numeric IS DISTINCT FROM (stmt->>'signedControlTotal')::numeric THEN RETURN NULL; END IF;
 fp:=public.native_manual_procedure_hash(jsonb_build_array('native-bank-control-pair-v1',l,b,ledger->>'sourceDigest',stmt->>'sourceDigest',
  ledger->>'__approvalId',ledger->>'__approvalHash',stmt->>'__approvalId',stmt->>'__approvalHash'));
 RETURN jsonb_build_object('ledger',ledger,'statement',stmt,'sourceFingerprint',fp,'items',(ledger->'reconciliationItems')||(stmt->'reconciliationItems'));
END $$;

CREATE FUNCTION native_bank_reconciliation_current(f uuid,c uuid,g uuid,k uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE origin public."NativeBankReconciliationEvent"%ROWTYPE; p jsonb; head jsonb;
BEGIN
 SELECT * INTO origin FROM public."NativeBankReconciliationEvent" x
  WHERE (x."firmId",x."clientId",x."engagementId",x.id,x.action)=(f,c,g,k,'CREATE');
 IF NOT FOUND THEN RETURN NULL; END IF;
 p:=public.native_bank_pair(f,c,g,origin."ledgerScheduleId",origin."statementScheduleId");
 IF p IS NULL OR p->>'sourceFingerprint' IS DISTINCT FROM origin."sourceFingerprint" THEN RETURN NULL; END IF;
 SELECT "resultJson" INTO head FROM public."NativeBankReconciliationEvent" x
  WHERE (x."firmId",x."clientId",x."engagementId",x."reconciliationId",x.action,x."sourceFingerprint")=(f,c,g,k,'REVIEW',origin."sourceFingerprint");
 RETURN coalesce(head,origin."resultJson");
END $$;

CREATE FUNCTION native_bank_reconciliation_state(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,k uuid,make boolean,judge boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE n bigint; ev int; act uuid; record_value jsonb; source_options jsonb; state_hash text; make_available boolean;
BEGIN
 SELECT x."inputGeneration"+coalesce((SELECT max(t.generation) FROM public."PeriodSourceDecision" t WHERE (t."firmId",t."clientId")=(f,c)),0)
  +coalesce((SELECT max(t.generation) FROM public."ClientLedgerDecision" t WHERE (t."firmId",t."clientId")=(f,c)),0)
  +(SELECT count(*) FROM public."PeriodMappingReview" r JOIN public."PeriodMapping" m ON m.id=r."mappingId" WHERE (m."firmId",m."clientId")=(f,c)),z.version,a.id INTO n,ev,act FROM public."Client" x
 JOIN public."Engagement" z ON (z."firmId",z."clientId",z.id)=(f,c,g)
 JOIN public."EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(f,c,g)
 WHERE (x."firmId",x.id)=(f,c);
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF k IS NOT NULL THEN
  record_value:=public.native_bank_reconciliation_current(f,c,g,k);
  IF record_value IS NULL THEN RETURN NULL; END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'scheduleType',v->'kind','entityIdentifier','HQ','asOfDate',v->'asOfDate',
  'currency','QAR','signedControlTotal',v->'signedControlTotal','sourceHash',v->'sourceDigest','status','APPROVED','inputGeneration',n::text,
  'accountCode',v->'accountCode','periodId',v->'periodId','reconciliationItems',v->'reconciliationItems') ORDER BY id),'[]'::jsonb)
 INTO source_options FROM (SELECT x.id,public.native_bank_schedule_current(f,c,g,x.id) v FROM public."NativeBankScheduleEvent" x
  WHERE (x."firmId",x."clientId",x."engagementId",x."activationId")=(f,c,g,act) AND x.action IN ('PREPARE_LEDGER','PREPARE_STATEMENT')
  ORDER BY x.id LIMIT 100) rows WHERE v->>'status'='APPROVED';
 SELECT EXISTS(SELECT 1 FROM jsonb_array_elements(source_options) l(v)
  JOIN jsonb_array_elements(source_options) b(v) ON (l.v->>'accountCode',l.v->>'periodId',l.v->>'asOfDate',l.v->>'signedControlTotal')=
    (b.v->>'accountCode',b.v->>'periodId',b.v->>'asOfDate',b.v->>'signedControlTotal')
  WHERE l.v->>'scheduleType'='BANK_LEDGER' AND b.v->>'scheduleType'='BANK_STATEMENT'
   AND NOT EXISTS(SELECT FROM public."NativeBankReconciliationEvent" q WHERE
    (q."firmId",q."clientId",q."engagementId",q."ledgerScheduleId",q."statementScheduleId",q.action)=
    (f,c,g,(l.v->>'id')::uuid,(b.v->>'id')::uuid,'CREATE'))) INTO make_available;
 state_hash:=public.native_manual_procedure_hash(jsonb_build_array('native-bank-control-state-v1',f,c,g,u,s,e,k,n,ev,act,
   make,judge,source_options,record_value));
 RETURN public.native_bank_control_flags()||jsonb_build_object('engagementId',g,'clientId',c,'expectedGeneration',n::text,
   'reviewBasis',state_hash,'sources',source_options,'record',record_value,'canCreate',coalesce(make AND k IS NULL AND make_available,false),
   'canReview',coalesce(judge AND k IS NOT NULL AND record_value->>'createdByUserId'<>u::text AND record_value->>'status'='RECONCILED',false),
   'blockers',CASE WHEN (make AND k IS NULL AND make_available) OR (judge AND k IS NOT NULL AND record_value->>'createdByUserId'<>u::text AND record_value->>'status'='RECONCILED') THEN '[]'::jsonb
    ELSE '["A current independently approved exact source pair or a pending independent control review is required."]'::jsonb END);
END $$;

CREATE FUNCTION native_bank_reconciliation_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,
 n bigint,basis text,v jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; state jsonb; chosen jsonb; p jsonb; current_row jsonb; l uuid; b uuid; k uuid; calc jsonb; h text;
BEGIN
 IF a IS NULL OR a NOT IN ('CREATE','REVIEW') OR r IS NULL OR r='00000000-0000-0000-0000-000000000000'
  OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>2000000 THEN RAISE EXCEPTION 'Exact command required' USING ERRCODE='22023'; END IF;
 ctx:=public.native_bank_schedule_authority(f,c,g,u,s,e,CASE a WHEN 'CREATE' THEN 'RECONCILE' ELSE 'REVIEW' END);
 IF a='CREATE' THEN
  IF NOT v?&ARRAY['procedureId','ledgerScheduleId','statementScheduleId','asOfDate','items'] OR (SELECT count(*) FROM jsonb_object_keys(v))<>5
   OR v->'procedureId' IS DISTINCT FROM 'null'::jsonb OR jsonb_typeof(v->'items') IS DISTINCT FROM 'array'
   OR coalesce(v->>'ledgerScheduleId','')!~'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   OR coalesce(v->>'statementScheduleId','')!~'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Only an exact provider-free scoped control comparison is available' USING ERRCODE='22023'; END IF;
  l:=(v->>'ledgerScheduleId')::uuid; b:=(v->>'statementScheduleId')::uuid;
 ELSE
  IF NOT v?&ARRAY['reconciliationId','decision','conclusion'] OR (SELECT count(*) FROM jsonb_object_keys(v))<>3 OR v->>'decision' IS DISTINCT FROM 'APPROVED'
   OR coalesce(v->>'reconciliationId','')!~'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   OR public.native_manual_procedure_text(v->>'conclusion',4000,false) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Exact independent control review required' USING ERRCODE='22023'; END IF;
  k:=(v->>'reconciliationId')::uuid;
 END IF;
 state:=public.native_bank_reconciliation_state(f,c,g,u,s,e,k,a='CREATE',a='REVIEW');
 IF state IS NULL OR n IS DISTINCT FROM (state->>'expectedGeneration')::bigint OR basis IS DISTINCT FROM state->>'reviewBasis'
  THEN RAISE EXCEPTION 'Control review basis is stale' USING ERRCODE='40001'; END IF;
 current_row:=state->'record';
 IF a='REVIEW' THEN
  IF (current_row->>'createdByUserId')::uuid=u THEN RAISE EXCEPTION 'Independent reconciliation reviewer required' USING ERRCODE='42501'; END IF;
  IF NOT (state->>'canReview')::boolean THEN RAISE EXCEPTION 'Review unavailable' USING ERRCODE='40001'; END IF;
  l:=(current_row->>'ledgerScheduleId')::uuid; b:=(current_row->>'statementScheduleId')::uuid;
 ELSIF NOT (state->>'canCreate')::boolean THEN RAISE EXCEPTION 'Scope has no exact matched independent controls' USING ERRCODE='23514'; END IF;
 p:=public.native_bank_pair(f,c,g,l,b);
 IF p IS NULL OR p->'ledger'->>'__activationId' IS DISTINCT FROM ctx->>'activationId'
  THEN RAISE EXCEPTION 'Both approved controls must be exact, distinct and current' USING ERRCODE='23514'; END IF;
 IF a='CREATE' THEN
  IF EXISTS(SELECT FROM public."NativeBankReconciliationEvent" x WHERE (x."ledgerScheduleId",x."statementScheduleId",x.action)=(l,b,'CREATE'))
  THEN RAISE EXCEPTION 'Independent controls already compared' USING ERRCODE='40001'; END IF;
  IF v->>'asOfDate' IS DISTINCT FROM p->'ledger'->>'asOfDate' OR v->'items' IS DISTINCT FROM p->'items'
  THEN RAISE EXCEPTION 'Exact retained ordered source items required' USING ERRCODE='22023'; END IF;
 END IF;
 calc:=jsonb_build_object('bankReconciliationId',k,'status',CASE a WHEN 'CREATE' THEN 'RECONCILED' ELSE 'APPROVED' END,
  'currency','QAR','ledgerBalance',p->'ledger'->'signedControlTotal','statementBalance',p->'statement'->'signedControlTotal',
  'timingItemTotal','0.000000','proposedCorrectionTotal','0.000000','residual','0.000000');
 h:=public.native_manual_procedure_hash(jsonb_build_array('native-bank-control-request-v1',basis,r,a,v,p->>'sourceFingerprint'));
 RETURN public.native_bank_control_flags()||jsonb_build_object('action',a,'requestId',r,'requestHash',h,'reviewBasis',basis,
   'expectedGeneration',n::text,'canProceed',true,'blockers','[]'::jsonb,'currentRecord',current_row,'calculated',calc,
   'summary','Matching declared closing controls only. Opening, external statement and bank confirmation not verified.',
   '__pair',p,'__ledgerId',l,'__statementId',b,'__activationId',ctx->>'activationId');
END $$;
CREATE FUNCTION native_bank_reconciliation_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; result jsonb; item_array jsonb; stamp timestamptz;
BEGIN
 p:=public.native_bank_reconciliation_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
   NEW."actorEpoch",NEW."requestId",NEW.action,NEW."expectedGeneration",NEW."reviewBasis",NEW.fields);
 IF NEW.reviewed IS DISTINCT FROM true OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
  THEN RAISE EXCEPTION 'Reviewed control request is stale' USING ERRCODE='40001'; END IF;
 NEW."activationId":=(p->>'__activationId')::uuid; NEW."ledgerScheduleId":=(p->>'__ledgerId')::uuid;
 NEW."statementScheduleId":=(p->>'__statementId')::uuid; NEW."sourceFingerprint":=p->'__pair'->>'sourceFingerprint';
 stamp:=clock_timestamp(); NEW."createdAt":=stamp;
 IF NEW.action='CREATE' THEN
  IF (SELECT count(*) FROM (SELECT 1 FROM public."NativeBankReconciliationEvent" x WHERE
    (x."firmId",x."clientId",x."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId") LIMIT 100) q)>=100
  THEN RAISE EXCEPTION 'Control comparison retention cap reached' USING ERRCODE='23514'; END IF;
  NEW."reconciliationId":=NEW.id;
  SELECT jsonb_agg(v||jsonb_build_object('id',gen_random_uuid(),'currency','QAR') ORDER BY i) INTO item_array
   FROM jsonb_array_elements(p->'__pair'->'items') WITH ORDINALITY j(v,i);
  result:=public.native_bank_control_flags()||((p->'calculated')-'bankReconciliationId')||
   jsonb_build_object('id',NEW.id,'clientId',NEW."clientId",'engagementId',NEW."engagementId",'procedureId',NULL,
    'ledgerScheduleId',NEW."ledgerScheduleId",'statementScheduleId',NEW."statementScheduleId",'asOfDate',NEW.fields->'asOfDate',
    'inputGeneration',NEW."expectedGeneration"::text,'conclusion',NULL,'createdByUserId',NEW."actorUserId",
    'reviewedByUserId',NULL,'createdAt',stamp,'reviewedAt',NULL,'items',item_array);
 ELSE
  NEW."reconciliationId":=(NEW.fields->>'reconciliationId')::uuid;
  result:=(p->'currentRecord')||jsonb_build_object('status','APPROVED','reviewedByUserId',NEW."actorUserId",'reviewedAt',stamp,
    'conclusion',NEW.fields->'conclusion');
 END IF;
 NEW."resultJson":=result;
 NEW."receiptJson":=public.native_bank_control_flags()||jsonb_build_object('id',NEW.id,'clientId',NEW."clientId",'engagementId',NEW."engagementId",
   'bankReconciliationId',NEW."reconciliationId",'actorId',NEW."actorUserId",'actorEpoch',NEW."actorEpoch"::text,'requestId',NEW."requestId",
   'requestHash',NEW."requestHash",'reviewBasis',NEW."reviewBasis",'action',NEW.action,'createdAt',stamp,
   'preview',p-ARRAY['__pair','__ledgerId','__statementId','__activationId'],'result',result);
 RETURN NEW;
END $$;

CREATE TRIGGER native_bank_reconciliation_guard BEFORE INSERT ON "NativeBankReconciliationEvent" FOR EACH ROW EXECUTE FUNCTION native_bank_reconciliation_insert();
CREATE TRIGGER native_bank_reconciliation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeBankReconciliationEvent"
 FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON FUNCTION native_bank_control_flags(),native_bank_pair(uuid,uuid,uuid,uuid,uuid),
 native_bank_reconciliation_current(uuid,uuid,uuid,uuid),
 native_bank_reconciliation_state(uuid,uuid,uuid,uuid,uuid,bigint,uuid,boolean,boolean),
 native_bank_reconciliation_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,bigint,text,jsonb),native_bank_reconciliation_insert() FROM PUBLIC;
COMMIT;
