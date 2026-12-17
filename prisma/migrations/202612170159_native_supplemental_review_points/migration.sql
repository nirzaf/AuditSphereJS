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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT'
));
CREATE TABLE "NativeSupplementalReviewPoint" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "workpaperId" uuid NOT NULL REFERENCES "NativeSupplementalWorkpaper"(id) ON DELETE RESTRICT,
 "resultId" uuid NOT NULL,
 "resultReviewId" uuid NOT NULL,
 "submissionCommandId" uuid NOT NULL REFERENCES "NativeSupplementalProcedureCommand"(id) ON DELETE RESTRICT,
 "reviewCommandId" uuid NOT NULL REFERENCES "NativeSupplementalProcedureCommand"(id) ON DELETE RESTRICT,
 "targetRevision" bigint NOT NULL CHECK ("targetRevision"=1),
 "workpaperSnapshotHash" char(64) NOT NULL,
 "planningHash" char(64) NOT NULL,
 "evidenceDigest" char(64) NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL,"requestId" uuid NOT NULL,
 significant boolean NOT NULL, comment varchar(4000) NOT NULL,
 reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 "originSnapshot" jsonb NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_point_scope_key UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_point_request_key UNIQUE("firmId","actorUserId","requestId"),
 CONSTRAINT native_point_result_fkey FOREIGN KEY("firmId","clientId","engagementId","resultId")
  REFERENCES "NativeManualProcedureResult"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT native_point_review_fkey FOREIGN KEY("resultReviewId")
  REFERENCES "NativeManualProcedureResultReview"(id) ON DELETE RESTRICT
);
CREATE INDEX native_point_workpaper_search ON "NativeSupplementalReviewPoint"("firmId","clientId","engagementId","workpaperId","createdAt",id);

CREATE TABLE "NativeSupplementalReviewPointEvent" (
 id uuid PRIMARY KEY,
 "amendmentId" uuid NOT NULL UNIQUE,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"reviewPointId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL,"requestId" uuid NOT NULL,
 "expectedDispositionRevision" bigint NOT NULL CHECK("expectedDispositionRevision">0),
 "dispositionRevision" bigint NOT NULL CHECK("dispositionRevision"="expectedDispositionRevision"+1),
 action varchar(6) NOT NULL CHECK(action IN ('CLEAR','REOPEN')),
 reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 preview jsonb NOT NULL,"afterSnapshot" jsonb NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_point_event_sequence UNIQUE("reviewPointId","dispositionRevision"),
 CONSTRAINT native_point_event_request_key UNIQUE("firmId","actorUserId","requestId"),
 CONSTRAINT native_point_event_origin_fkey FOREIGN KEY("firmId","clientId","engagementId","reviewPointId")
  REFERENCES "NativeSupplementalReviewPoint"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
-- Actor-owned commands from both tables serialize on an immutable shared request key.
CREATE TABLE "NativeSupplementalReviewPointRequestKey" (
 "firmId" uuid NOT NULL,"actorUserId" uuid NOT NULL,"requestId" uuid NOT NULL,
 PRIMARY KEY("firmId","actorUserId","requestId")
);

CREATE FUNCTION public.native_supplemental_point_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb;
BEGIN
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,'RESULT_REVIEW');
 PERFORM id FROM public."RoleGrant" a
  WHERE a."firmId"=f AND a."userId"=u
   AND (a."clientId"=c OR (a."clientId" IS NULL AND a."engagementId" IS NULL))
   AND (a."engagementId"=g OR a."engagementId" IS NULL)
   AND a.capability='NATIVE_SUPPLEMENTAL_REVIEW_POINT'
   AND a."revokedAt" IS NULL AND a."grantedAt"<=clock_timestamp()
   AND (a."expiresAt" IS NULL OR a."expiresAt">clock_timestamp())
  ORDER BY id LIMIT 1 FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Scoped review point authority is required' USING ERRCODE='42501'; END IF;
 RETURN ctx;
END $$;

CREATE FUNCTION public.native_supplemental_point_workpaper(f uuid,c uuid,g uuid,u uuid,w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE proof jsonb;
BEGIN
 SELECT jsonb_build_object('workpaperId',p.id,'targetRevision',p."resultRevision"::text,'definitionId',p."definitionId",
    'publicationId',r."publicationId",'applicabilityId',r."applicabilityId",'resultId',r.id,'resultReviewId',v.id,
    'submissionCommandId',sub.id,'reviewCommandId',rv.id,'workpaperSnapshotHash',p."snapshotHash",'planningHash',r."planningHash",
    'evidenceDigest',r."evidenceDigest",'contentHash',r."contentHash",'planningBasis',r."previewJson"->'planningBasis')
 INTO proof
 FROM public."NativeSupplementalWorkpaper" p
 JOIN public."NativeManualProcedureResult" r
  ON (r."firmId",r."clientId",r."engagementId",r.id,r."definitionId",r."sourceCommandId")=
     (f,c,g,p."resultId",p."definitionId",p."submissionCommandId")
 JOIN public."NativeManualProcedureResultReview" v
  ON (v."firmId",v."clientId",v."engagementId",v."resultId")=(f,c,g,r.id)
 JOIN public."NativeManualProcedureDecision" published
  ON (published."firmId",published."clientId",published."engagementId",published.id,published."definitionId",published."contentHash")=
     (f,c,g,r."publicationId",r."definitionId",r."contentHash") AND published.kind='PUBLISH' AND published.reviewed
 JOIN public."NativeManualProcedureDecision" app
  ON (app."firmId",app."clientId",app."engagementId",app.id,app."definitionId",app."publicationId",app."contentHash")=
     (f,c,g,r."applicabilityId",r."definitionId",published.id,r."contentHash") AND app.kind='APPLICABLE' AND app.reviewed
 JOIN public."NativeSupplementalProcedureCommand" sub
  ON (sub."firmId",sub."clientId",sub."engagementId",sub.id,sub."definitionId",sub."resultId",sub."workpaperId",sub."actorUserId")=
     (f,c,g,p."submissionCommandId",p."definitionId",r.id,p.id,r."actorUserId") AND sub.action='SUBMIT_RESULT' AND sub.reviewed
 JOIN public."NativeSupplementalProcedureCommand" rv
  ON (rv."firmId",rv."clientId",rv."engagementId",rv.id,rv."definitionId",rv."resultId",rv."workpaperId",rv."reviewId",rv."actorUserId")=
     (f,c,g,v."sourceCommandId",p."definitionId",r.id,p.id,v.id,v."actorUserId") AND rv.action='REVIEW_RESULT' AND rv.reviewed
 WHERE (p."firmId",p."clientId",p."engagementId",p.id)=(f,c,g,w)
   AND p."createdByUserId"=r."actorUserId" AND r."actorUserId"<>u AND r."actorUserId"<>v."actorUserId"
   AND p."resultRevision"=1 AND p."definitionRevision"=1 AND p.status='SUBMITTED_SNAPSHOT'
   AND p."evidenceDigest"=r."evidenceDigest" AND p."snapshotHash"=public.native_manual_procedure_hash(jsonb_build_array('audit.supplemental-workpaper.v1',
     p.id,r.id,sub.id,r."contentHash",r."planningHash",r."evidenceDigest",p.title,p."workPerformed",p.conclusion,p."structuredResultJson"))
   AND sub."receiptJson"->>'resultStatus'='SUBMITTED' AND rv."receiptJson"->>'resultStatus'='REVIEWED'
   AND public.native_manual_result_current(f,c,g,r.id);
 IF proof IS NULL THEN RAISE EXCEPTION 'A current independently reviewed source-command workpaper is required' USING ERRCODE='23514'; END IF;
 RETURN proof;
END $$;

CREATE FUNCTION public.native_supplemental_point_raise_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,w uuid,q uuid,
  expected bigint,significant boolean,comment text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; proof jsonb; basis text;
BEGIN
 IF (expected IS NULL OR expected<1) OR q IS NULL OR q='00000000-0000-0000-0000-000000000000' OR significant IS NULL
  OR comment IS NULL OR comment<>btrim(comment) OR length(comment) NOT BETWEEN 1 AND 4000
  THEN RAISE EXCEPTION 'Invalid reviewed point origin' USING ERRCODE='22023'; END IF;
 ctx:=public.native_supplemental_point_authority(f,c,g,u,s,e);
 proof:=public.native_supplemental_point_workpaper(f,c,g,u,w);
 IF expected<>1 THEN RAISE EXCEPTION 'Exact workpaper revision changed' USING ERRCODE='40001'; END IF;
 IF (SELECT count(*) FROM public."NativeSupplementalReviewPoint" p WHERE (p."firmId",p."clientId",p."engagementId",p."workpaperId")=(f,c,g,w))>=50
  THEN RAISE EXCEPTION 'The review point limit for this exact workpaper is reached' USING ERRCODE='23514'; END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('supplemental-point-origin-v1',ctx,u,s,e,proof));
 RETURN jsonb_build_object('requestId',q,'reviewBasis',basis,
   'requestHash',public.native_manual_procedure_hash(jsonb_build_array(basis,q,expected,significant,comment)),
   'workpaperId',w,'targetRevision','1','fields',jsonb_build_object('significant',significant,'comment',comment),'canProceed',true,'blockers','[]'::jsonb,
   '__proof',proof);
END $$;

CREATE FUNCTION public.native_supplemental_point_state(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,pid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; p public."NativeSupplementalReviewPoint"%ROWTYPE; snap jsonb; blockers jsonb:='[]'; state jsonb;
BEGIN
 ctx:=public.native_supplemental_point_authority(f,c,g,u,s,e);
 SELECT * INTO p FROM public."NativeSupplementalReviewPoint" r WHERE (r."firmId",r."clientId",r."engagementId",r.id)=(f,c,g,pid);
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact review point unavailable' USING ERRCODE='42501'; END IF;
 SELECT x."afterSnapshot" INTO snap FROM public."NativeSupplementalReviewPointEvent" x
  WHERE (x."firmId",x."clientId",x."engagementId",x."reviewPointId")=(f,c,g,pid)
  ORDER BY x."dispositionRevision" DESC LIMIT 1;
 snap:=coalesce(snap,p."originSnapshot");
 IF (snap->>'dispositionRevision')::bigint=9223372036854775807 THEN blockers:=jsonb_build_array('The disposition revision limit has been reached.'); END IF;
 state:=jsonb_build_array('supplemental-point-disposition-v1',ctx,u,s,e,snap,blockers);
 RETURN jsonb_build_object('nativeSupplementalReviewPointsOnly',true,'reviewPoint',snap,
   'reviewBasis',public.native_manual_procedure_hash(state),'canChangeDisposition',jsonb_array_length(blockers)=0,'blockers',blockers);
END $$;

CREATE FUNCTION public.native_supplemental_point_disposition_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,pid uuid,q uuid,
  expected bigint,basis text,a text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE state jsonb; snap jsonb; next_rev bigint; cleared boolean;
BEGIN
 IF q IS NULL OR q='00000000-0000-0000-0000-000000000000' OR expected IS NULL OR expected<1
  OR basis IS NULL OR basis!~'^[a-f0-9]{64}$' OR a IS NULL OR a NOT IN ('CLEAR','REOPEN')
  THEN RAISE EXCEPTION 'Invalid exact disposition intent' USING ERRCODE='22023'; END IF;
 state:=public.native_supplemental_point_state(f,c,g,u,s,e,pid);
 snap:=state->'reviewPoint'; cleared:=(a='CLEAR');
 IF (snap->>'dispositionRevision')::bigint IS DISTINCT FROM expected OR state->>'reviewBasis' IS DISTINCT FROM basis
  THEN RAISE EXCEPTION 'Review point or current authority has changed' USING ERRCODE='40001'; END IF;
 IF NOT (state->>'canChangeDisposition')::boolean OR (snap->>'cleared')::boolean=cleared
  THEN RAISE EXCEPTION 'This disposition is already current or cannot advance' USING ERRCODE='23514'; END IF;
 next_rev:=expected+1;
 RETURN jsonb_build_object('requestId',q,'requestHash',public.native_manual_procedure_hash(jsonb_build_array(
   'supplemental-point-change-v1',f,c,g,u,s,e,pid,q,expected,basis,a)),
  'expectedDispositionRevision',expected::text,'reviewBasis',basis,'canonicalInput',jsonb_build_object('action',a),
  'before',snap,'nextDispositionRevision',next_rev::text,'cleared',cleared,'canProceed',true,'blockers','[]'::jsonb,
  'summary',CASE WHEN cleared THEN 'Clear' ELSE 'Reopen' END||' this point on the retained supplemental workpaper revision. Its history remains unchanged.');
END $$;
CREATE FUNCTION public.native_supplemental_point_write_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE proof jsonb; source jsonb;
BEGIN
 IF NOT NEW.reviewed THEN RAISE EXCEPTION 'Explicitly review the exact point command' USING ERRCODE='22023'; END IF;
 IF TG_TABLE_NAME='NativeSupplementalReviewPoint' THEN
  proof:=public.native_supplemental_point_raise_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
   NEW."actorEpoch",NEW."workpaperId",NEW."requestId",NEW."targetRevision",NEW.significant,NEW.comment);
  source:=proof->'__proof';
  NEW."resultId":=(source->>'resultId')::uuid;
  NEW."resultReviewId":=(source->>'resultReviewId')::uuid;
  NEW."submissionCommandId":=(source->>'submissionCommandId')::uuid;
  NEW."reviewCommandId":=(source->>'reviewCommandId')::uuid;
  NEW."workpaperSnapshotHash":=source->>'workpaperSnapshotHash';
  NEW."planningHash":=source->>'planningHash';
  NEW."evidenceDigest":=source->>'evidenceDigest';
  NEW."createdAt":=clock_timestamp();
  NEW."originSnapshot":=jsonb_build_object('reviewPointId',NEW.id,'clientId',NEW."clientId",'engagementId',NEW."engagementId",
   'dispositionRevision','1','targetKind','workpaper','targetId',NEW."workpaperId",'targetRevision','1','raisedByUserId',NEW."actorUserId",
   'raisedAt',to_char(NEW."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
   'significant',NEW.significant,'cleared',false,'comment',NEW.comment,'status',CASE WHEN NEW.significant THEN 'BLOCKING' ELSE 'OPEN' END);
 ELSE
  proof:=public.native_supplemental_point_disposition_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
   NEW."actorSessionId",NEW."actorEpoch",NEW."reviewPointId",NEW."requestId",NEW."expectedDispositionRevision",NEW."reviewBasis",NEW.action);
  NEW.preview:=proof;
  NEW."amendmentId":=gen_random_uuid();
  NEW."dispositionRevision":=(proof->>'nextDispositionRevision')::bigint;
  source:=proof->'before';
  NEW."afterSnapshot":=source||jsonb_build_object('dispositionRevision',NEW."dispositionRevision"::text,'cleared',(proof->>'cleared')::boolean,
    'status',CASE WHEN (proof->>'cleared')::boolean THEN 'CLEARED' WHEN (source->>'significant')::boolean THEN 'BLOCKING' ELSE 'OPEN' END);
  NEW."createdAt":=clock_timestamp();
 END IF;
 IF NEW."requestHash" IS DISTINCT FROM proof->>'requestHash' OR NEW."reviewBasis" IS DISTINCT FROM proof->>'reviewBasis'
  THEN RAISE EXCEPTION 'The reviewed point intent no longer matches' USING ERRCODE='40001'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.native_supplemental_point_request_reserve() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public."NativeSupplementalReviewPointRequestKey" VALUES(NEW."firmId",NEW."actorUserId",NEW."requestId");
 RETURN NULL;
END $$;
CREATE TRIGGER native_point_raise_guard BEFORE INSERT ON "NativeSupplementalReviewPoint"
 FOR EACH ROW EXECUTE FUNCTION public.native_supplemental_point_write_guard();
CREATE TRIGGER native_point_event_guard BEFORE INSERT ON "NativeSupplementalReviewPointEvent"
 FOR EACH ROW EXECUTE FUNCTION public.native_supplemental_point_write_guard();
CREATE TRIGGER native_point_request_reserve AFTER INSERT ON "NativeSupplementalReviewPoint"
 FOR EACH ROW EXECUTE FUNCTION public.native_supplemental_point_request_reserve();
CREATE TRIGGER native_point_event_request_reserve AFTER INSERT ON "NativeSupplementalReviewPointEvent"
 FOR EACH ROW EXECUTE FUNCTION public.native_supplemental_point_request_reserve();
CREATE TRIGGER native_point_origin_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSupplementalReviewPoint"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER native_point_event_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSupplementalReviewPointEvent"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER native_point_request_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSupplementalReviewPointRequestKey"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();

REVOKE ALL ON FUNCTION public.native_supplemental_point_authority(uuid,uuid,uuid,uuid,uuid,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_supplemental_point_workpaper(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_supplemental_point_raise_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,boolean,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_supplemental_point_state(uuid,uuid,uuid,uuid,uuid,bigint,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_supplemental_point_disposition_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_supplemental_point_write_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_supplemental_point_request_reserve() FROM PUBLIC;
COMMIT;
