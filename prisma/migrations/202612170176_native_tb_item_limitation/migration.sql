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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW'
));
CREATE TABLE "NativeTbItemLimitationEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "selectionId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "selectionItemId" uuid NOT NULL REFERENCES "NativeTbSampleItem"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "selectionReviewId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "NativeTbSelectionReview"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "testId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 action varchar(6) NOT NULL CHECK(action IN ('RECORD','REVIEW')),decision varchar(16),
 "expectedRevision" bigint NOT NULL,revision bigint NOT NULL DEFAULT 0,fields jsonb NOT NULL,
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "requestHash" char(64) NOT NULL CHECK("requestHash"~'^[0-9a-f]{64}$'),"proofJson" jsonb NOT NULL DEFAULT '{}',
 "receiptJson" jsonb NOT NULL DEFAULT '{}',"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_tb_limitation_event_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_tb_limitation_actor_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_tb_limitation_test_origin FOREIGN KEY("firmId","clientId","engagementId","testId")
  REFERENCES "NativeTbItemLimitationEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_tb_limitation_selection_fk FOREIGN KEY("firmId","clientId","engagementId","selectionId")
  REFERENCES "NativeTbScheduleEvent"("firmId","clientId","engagementId","selectionId") ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK ((action='RECORD' AND "testId"=id AND decision IS NULL AND "expectedRevision"=0 AND revision=1)
     OR (action='REVIEW' AND "testId"<>id AND decision IN ('REVIEWED','CHANGES_REQUIRED') AND decision IS NOT NULL AND "expectedRevision"=1 AND revision=2))
);
CREATE UNIQUE INDEX native_tb_limitation_record_once ON "NativeTbItemLimitationEvent"("selectionItemId") WHERE action='RECORD';
CREATE UNIQUE INDEX native_tb_limitation_review_once ON "NativeTbItemLimitationEvent"("testId") WHERE action='REVIEW';

CREATE FUNCTION native_tb_limitation_current(f uuid,c uuid,g uuid,act uuid,item uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE i public."NativeTbSampleItem"%ROWTYPE; rv public."NativeTbSelectionReview"%ROWTYPE; proof jsonb;
BEGIN
 SELECT * INTO i FROM public."NativeTbSampleItem" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,item);
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO rv FROM public."NativeTbSelectionReview" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."selectionId",x.decision)=(f,c,g,i."selectionId",'REVIEWED');
 IF NOT FOUND OR rv.revision<>2 OR NOT rv.reviewed THEN RETURN NULL; END IF;
 proof:=public.native_tb_selection_current(f,c,g,act,i."selectionId");
 IF proof IS NULL OR (rv."proofJson"-'reviewerGrade') IS DISTINCT FROM proof OR rv."actorUserId"=(proof->>'makerId')::uuid
  THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('selectionId',i."selectionId",'selectionReviewId',rv.id,'selectionReviewRequestHash',rv."requestHash",
  'selectionItemId',i.id,'sourceRowId',i."sourceRowId",'signedAmount',i."signedAmount"::text,'currency',i.currency,'selectionProof',proof);
END $$;

CREATE FUNCTION native_tb_limitation_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,item uuid,test uuid,rev bigint,v jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; current_proof jsonb; grade jsonb; t timestamp; permission text; word text; keys text[];
 original public."NativeTbItemLimitationEvent"%ROWTYPE; basis text; h text;
BEGIN
 IF a IS NULL OR a NOT IN ('RECORD','REVIEW') OR rev IS DISTINCT FROM (CASE a WHEN 'RECORD' THEN 0 ELSE 1 END)::bigint
  THEN RAISE EXCEPTION 'Limitation revision changed' USING ERRCODE='40001'; END IF;
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' OR item IS NULL OR (a='RECORD')<>(test IS NULL)
  OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>45000
  THEN RAISE EXCEPTION 'Invalid item limitation request' USING ERRCODE='22023'; END IF;
 ctx:=public.native_tb_schedule_authority(f,c,g,u,s,e,CASE WHEN a='RECORD' THEN 'SAMPLE' ELSE 'APPROVE' END);
 permission:=CASE WHEN a='RECORD' THEN 'NATIVE_TB_ITEM_LIMITATION_PREPARE' ELSE 'NATIVE_TB_ITEM_LIMITATION_REVIEW' END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,permission)
  AND x."clientId"=c AND x."engagementId"=g
  AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) ORDER BY id LIMIT 1 FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Limitation command denied' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT FROM public."NativeTbSampleItem" i WHERE (i."firmId",i."clientId",i."engagementId",i.id)=(f,c,g,item))
 THEN RAISE EXCEPTION 'Limitation item scope denied' USING ERRCODE='42501'; END IF;
 current_proof:=public.native_tb_limitation_current(f,c,g,(ctx->>'activationId')::uuid,item);
 IF current_proof IS NULL THEN RAISE EXCEPTION 'Exact current independently reviewed selection required' USING ERRCODE='23514'; END IF;
 IF a='RECORD' THEN
  keys:=ARRAY['result','workPerformed','followUp','evidenceReferences','exceptionAmount','contradictoryEvidence'];
  IF NOT v ?& keys OR EXISTS(SELECT FROM jsonb_object_keys(v) x WHERE NOT x=ANY(keys)) OR v->>'result' IS DISTINCT FROM 'LIMITATION'
    OR v->'evidenceReferences' IS DISTINCT FROM '[]'::jsonb OR v->'exceptionAmount' IS DISTINCT FROM 'null'::jsonb
    OR v->'contradictoryEvidence' IS DISTINCT FROM 'null'::jsonb OR jsonb_typeof(v->'workPerformed') IS DISTINCT FROM 'string'
    OR jsonb_typeof(v->'followUp') IS DISTINCT FROM 'string' OR public.native_manual_procedure_text(v->>'workPerformed',4000,false) IS DISTINCT FROM true
    OR public.native_manual_procedure_text(v->>'followUp',4000,false) IS DISTINCT FROM true
   THEN RAISE EXCEPTION 'Only an explicit untested limitation with recorded work and follow-up is supported' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT FROM public."NativeTbItemLimitationEvent" x WHERE x."selectionItemId"=item AND x.action='RECORD')
   THEN RAISE EXCEPTION 'This item already has a retained limitation' USING ERRCODE='40001'; END IF;
 ELSE
  grade:=public.native_difference_grade_locked(f,c,g,u);
  IF grade IS NULL OR (grade->>'rank')::int<3 THEN RAISE EXCEPTION 'Current Audit Manager grade required' USING ERRCODE='42501'; END IF;
  keys:=ARRAY['decision','comment']; word:=v->>'decision';
  IF NOT v ?& keys OR EXISTS(SELECT FROM jsonb_object_keys(v) x WHERE NOT x=ANY(keys)) OR word IS NULL
    OR word NOT IN ('REVIEWED','CHANGES_REQUIRED') OR (word='CHANGES_REQUIRED' AND v->'comment'='null'::jsonb)
    OR (v->'comment'<>'null'::jsonb AND (jsonb_typeof(v->'comment') IS DISTINCT FROM 'string'
      OR public.native_manual_procedure_text(v->>'comment',4000,false) IS DISTINCT FROM true))
   THEN RAISE EXCEPTION 'An exact bounded limitation review decision is required' USING ERRCODE='22023'; END IF;
  SELECT * INTO original FROM public."NativeTbItemLimitationEvent" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."selectionItemId",x.id,x.action)=(f,c,g,item,test,'RECORD');
  IF NOT FOUND OR original."actorUserId"=u THEN RAISE EXCEPTION 'An independent reviewer is required' USING ERRCODE='42501'; END IF;
  IF original."proofJson" IS DISTINCT FROM current_proof OR EXISTS(SELECT FROM public."NativeTbItemLimitationEvent" x WHERE x."testId"=test AND x.action='REVIEW')
   THEN RAISE EXCEPTION 'The limitation basis or review changed' USING ERRCODE='40001'; END IF;
 END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('tb-item-limitation-v1',f,c,g,u,s,e,ctx,a,test,rev,original."requestHash",current_proof,grade));
 h:=public.native_manual_procedure_hash(jsonb_build_array('tb-item-limitation-v1',r,basis,v));
 RETURN jsonb_build_object('nativeTbItemLimitationOnly',true,'engagementId',g,'selectionId',current_proof->'selectionId','selectionItemId',item,
   'sourceRowId',current_proof->'sourceRowId','signedAmount',current_proof->'signedAmount',
   'sourceDigest',current_proof->'selectionProof'->'sourceDigest','testId',test,'action',a,'requestId',r,'expectedRevision',rev::text,'fields',v,'reviewBasis',basis,'requestHash',h,'canProceed',true,'__proof',current_proof,
   '__grade',grade);
END $$;
CREATE FUNCTION native_tb_limitation_insert() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_tb_limitation_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",NEW."actorEpoch",
  NEW."requestId",NEW.action,NEW."selectionItemId",CASE WHEN NEW.action='REVIEW' THEN NEW."testId" END,NEW."expectedRevision",NEW.fields);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
  THEN RAISE EXCEPTION 'Current item limitation confirmation changed' USING ERRCODE='40001'; END IF;
 NEW."selectionId":=(p->>'selectionId')::uuid; NEW."selectionReviewId":=(p->'__proof'->>'selectionReviewId')::uuid;
 IF NEW.action='RECORD' THEN NEW."testId":=NEW.id; END IF;
 NEW.revision:=NEW."expectedRevision"+1; NEW.decision:=NEW.fields->>'decision'; NEW."createdAt":=clock_timestamp();
 NEW."proofJson":=CASE WHEN NEW.action='RECORD' THEN p->'__proof' ELSE p->'__proof'||jsonb_build_object('reviewerGrade',p->'__grade') END;
 NEW."receiptJson":=(p-'__proof'-'__grade'-'canProceed'-'expectedRevision')||jsonb_build_object('id',NEW.id,'testId',NEW."testId",
  'revision',NEW.revision::text,'actorUserId',NEW."actorUserId",'status',coalesce(NEW.decision,'RECORDED'),'result','LIMITATION','createdAt',NEW."createdAt");
 RETURN NEW;
END $$;
CREATE TRIGGER native_tb_limitation_insert BEFORE INSERT ON "NativeTbItemLimitationEvent" FOR EACH ROW EXECUTE FUNCTION native_tb_limitation_insert();
CREATE TRIGGER native_tb_limitation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeTbItemLimitationEvent" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON "NativeTbItemLimitationEvent" FROM PUBLIC;
REVOKE ALL ON FUNCTION native_tb_limitation_current(uuid,uuid,uuid,uuid,uuid),
 native_tb_limitation_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,uuid,bigint,jsonb),native_tb_limitation_insert() FROM PUBLIC;
COMMIT;
