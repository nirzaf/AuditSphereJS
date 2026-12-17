BEGIN;
CREATE TABLE "NativeSupplementalProcedureCommand" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"definitionId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch" BETWEEN 0 AND 9007199254740991),
 "requestId" uuid NOT NULL,
 action varchar(13) NOT NULL CHECK(action IN ('SUBMIT_RESULT','REVIEW_RESULT')),
 "expectedRequestHash" char(64) NOT NULL CHECK("expectedRequestHash"~'^[0-9a-f]{64}$'),
 reviewed boolean NOT NULL CHECK(reviewed), "inputJson" jsonb NOT NULL,
 "resultId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "workpaperId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',"reviewId" uuid,
 "nativeReviewBasis" char(64) NOT NULL DEFAULT '',"receiptJson" jsonb NOT NULL DEFAULT '{}',
 "committedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT supplemental_procedure_command_definition_fk FOREIGN KEY("firmId","clientId","engagementId","definitionId")
  REFERENCES "NativeManualProcedureDefinition"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT supplemental_procedure_actor_request_key UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT supplemental_procedure_action_once UNIQUE("definitionId",action),
 CHECK((action='REVIEW_RESULT')=("reviewId" IS NOT NULL))
);
ALTER TABLE "NativeManualProcedureResult" ADD COLUMN "sourceCommandId" uuid UNIQUE REFERENCES "NativeSupplementalProcedureCommand"(id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "NativeManualProcedureResultReview" ADD COLUMN "sourceCommandId" uuid UNIQUE REFERENCES "NativeSupplementalProcedureCommand"(id) ON DELETE RESTRICT ON UPDATE NO ACTION;

-- This is a first-class frozen supplemental workpaper, not a fabricated ID or legacy imported row.
CREATE TABLE "NativeSupplementalWorkpaper" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"definitionId" uuid NOT NULL,
 "resultId" uuid NOT NULL UNIQUE,"submissionCommandId" uuid NOT NULL UNIQUE REFERENCES "NativeSupplementalProcedureCommand"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "createdByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "definitionRevision" int NOT NULL DEFAULT 1 CHECK("definitionRevision"=1),
 "inputGeneration" bigint NOT NULL DEFAULT 0 CHECK("inputGeneration">0),
 "resultRevision" bigint NOT NULL DEFAULT 1 CHECK("resultRevision"=1),
 "status" varchar(20) NOT NULL DEFAULT 'SUBMITTED_SNAPSHOT' CHECK(status='SUBMITTED_SNAPSHOT'),
 title varchar(200) NOT NULL DEFAULT '',"workPerformed" varchar(20000) NOT NULL DEFAULT '',conclusion varchar(4000) NOT NULL DEFAULT '',
 "structuredResultJson" text NOT NULL DEFAULT '',"evidenceDigest" char(64) NOT NULL DEFAULT '',
 "snapshotHash" char(64) NOT NULL DEFAULT '',"submittedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT supplemental_workpaper_result_fk FOREIGN KEY("firmId","clientId","engagementId","resultId")
  REFERENCES "NativeManualProcedureResult"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT supplemental_workpaper_definition_fk FOREIGN KEY("firmId","clientId","engagementId","definitionId")
  REFERENCES "NativeManualProcedureDefinition"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK(length(title)>0 AND length("workPerformed")>0 AND length(conclusion)>0 AND "snapshotHash"~'^[0-9a-f]{64}$')
);

CREATE FUNCTION native_supplemental_procedure_state(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,d uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE staffrole text; ctx jsonb; orig public."NativeManualProcedureDefinition"%ROWTYPE; app uuid; gen bigint;
 submitted public."NativeManualProcedureResult"%ROWTYPE; rv public."NativeManualProcedureResultReview"%ROWTYPE; wp uuid;
 note_open boolean; planning boolean; can_s boolean; can_r boolean; blockers jsonb:='[]'; b jsonb;
BEGIN
 SELECT x.role INTO staffrole FROM public."User" x WHERE x.id=u AND x.active;
 IF staffrole IS NULL OR staffrole NOT IN ('PREPARER','APPROVER')
 THEN RAISE EXCEPTION 'Supplemental procedure scope denied' USING ERRCODE='42501'; END IF;
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,CASE WHEN staffrole='PREPARER' THEN 'RESULT_SUBMIT' ELSE 'RESULT_REVIEW' END);
 SELECT * INTO orig FROM public."NativeManualProcedureDefinition" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,d);
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplemental procedure scope denied' USING ERRCODE='42501'; END IF;
 gen:=(ctx->>'inputGeneration')::bigint;
 IF gen NOT BETWEEN 1 AND 9007199254740991 OR e NOT BETWEEN 0 AND 9007199254740991
 THEN RAISE EXCEPTION 'Supplemental procedure revisions exceed the supported wire range' USING ERRCODE='23514'; END IF;
 SELECT x.id INTO app FROM public."NativeManualProcedureDecision" x JOIN public."NativeManualProcedureDecision" p
   ON (p."firmId",p."clientId",p."engagementId",p."definitionId",p.id,p.kind)=(f,c,g,d,x."publicationId",'PUBLISH')
 WHERE (x."firmId",x."clientId",x."engagementId",x."definitionId",x.kind)=(f,c,g,d,'APPLICABLE')
 AND (x."activationId"::text,x."engagementVersion"::text,x."inputGeneration",x."contentHash")=
   (ctx->>'activationId',ctx->>'engagementVersion',gen,orig."contentHash")
 AND (p."activationId",p."engagementVersion",p."inputGeneration",p."contentHash")=
   (x."activationId",x."engagementVersion",x."inputGeneration",x."contentHash")
 AND orig."actorUserId" NOT IN (p."actorUserId",x."actorUserId");
 SELECT * INTO submitted FROM public."NativeManualProcedureResult" x
 WHERE (x."firmId",x."clientId",x."engagementId",x."definitionId")=(f,c,g,d);
 IF submitted.id IS NOT NULL THEN
  IF submitted."sourceCommandId" IS NULL THEN
   RAISE EXCEPTION 'This result has no original supplemental workpaper command' USING ERRCODE='23514'; END IF;
  SELECT x.id INTO wp FROM public."NativeSupplementalWorkpaper" x
  WHERE (x."firmId",x."clientId",x."engagementId",x."definitionId",x."resultId",x."submissionCommandId")=
   (f,c,g,d,submitted.id,submitted."sourceCommandId");
  IF wp IS NULL THEN RAISE EXCEPTION 'The exact supplemental workpaper is unavailable' USING ERRCODE='23514'; END IF;
  SELECT * INTO rv FROM public."NativeManualProcedureResultReview" x
   WHERE (x."firmId",x."clientId",x."engagementId",x."resultId")=(f,c,g,submitted.id);
  IF rv.id IS NOT NULL AND rv."sourceCommandId" IS NULL THEN
   RAISE EXCEPTION 'This review has no supplemental command origin' USING ERRCODE='23514'; END IF;
 END IF;
 planning:=public.native_manual_result_planning_basis(f,c,g) IS NOT NULL;
 note_open:=EXISTS(SELECT FROM public."ReviewNote" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x.status='OPEN')
 OR EXISTS (SELECT FROM public."NativeManualResultNote" n WHERE (n."firmId",n."clientId",n."engagementId",n."resultId")=(f,c,g,submitted.id)
   AND NOT EXISTS(SELECT FROM public."NativeManualResultNoteEvent" y WHERE y."noteId"=n.id AND y.kind='RESOLVED'));
 IF app IS NULL THEN RAISE EXCEPTION 'The exact currently applicable supplemental definition is required' USING ERRCODE='23514'; END IF;
 IF NOT planning THEN RAISE EXCEPTION 'A current approved supplemental planning basis is required' USING ERRCODE='23514'; END IF;
 IF note_open THEN blockers:=blockers||jsonb_build_array('Resolve the open review notes before independent review.'); END IF;
 IF submitted.id IS NOT NULL AND NOT EXISTS (
   SELECT FROM public."NativeManualProcedureResult" x WHERE x.id=submitted.id AND
   x."previewJson"->'planningBasis'=public.native_manual_result_planning_basis(f,c,g)
    AND (x."previewJson"->>'activationId',x."previewJson"->>'engagementVersion',x."previewJson"->>'inputGeneration')=
    (ctx->>'activationId',ctx->>'engagementVersion',ctx->>'inputGeneration'))
 THEN blockers:=blockers||jsonb_build_array('The result planning basis changed.'); planning:=false; END IF;
 can_s:=staffrole='PREPARER' AND submitted.id IS NULL AND app IS NOT NULL AND planning;
 can_r:=staffrole='APPROVER' AND submitted.id IS NOT NULL AND submitted."actorUserId"<>u
  AND rv.id IS NULL AND app IS NOT NULL AND planning AND NOT note_open;
 b:=jsonb_build_object('procedureId',d,'sourceProcedureId',orig.code,'title',orig.title,
   'applicabilityStatus',CASE WHEN app IS NULL THEN 'PENDING' ELSE 'APPLICABLE' END,
   'procedureStatus',CASE WHEN rv.id IS NOT NULL THEN 'REVIEWED' WHEN submitted.id IS NOT NULL THEN 'SUBMITTED' ELSE 'IN_PROGRESS' END,
   'definitionRevision',orig.revision,'inputGeneration',gen,'currentResultRevision',CASE WHEN submitted.id IS NULL THEN 0 ELSE 1 END,
   'latestResultId',submitted.id,'latestResultRevision',CASE WHEN submitted.id IS NULL THEN 0 ELSE 1 END,
   'latestResultStatus',CASE WHEN rv.id IS NOT NULL THEN 'REVIEWED' WHEN submitted.id IS NOT NULL THEN 'SUBMITTED' END,
   'latestReviewId',rv.id,'latestReviewDecision',CASE WHEN rv.id IS NOT NULL THEN 'REVIEWED' END,
   'canSubmit',can_s,'canReview',can_r,'blockers',blockers);
 RETURN jsonb_build_object('basis',b,'nativeSupplementalOnly',true,'stateHash',
   public.native_manual_procedure_hash(jsonb_build_array('audit.supplemental-procedure.state.v1',ctx,u,s,e::text,
      b,orig."contentHash",app,wp,submitted."planningHash",public.native_manual_result_planning_basis(f,c,g))));
END $$;

CREATE FUNCTION native_supplemental_procedure_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,d uuid,body jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE st jsonb; b jsonb; r uuid; act text; refs jsonb; entries jsonb; ev jsonb; structured json; app uuid;
 internal jsonb; requested text; can_run boolean; blockers jsonb; request_digest text;
BEGIN
 st:=public.native_supplemental_procedure_state(f,c,g,u,s,e,d);
 b:=st->'basis';
 IF jsonb_typeof(body) IS DISTINCT FROM 'object' OR octet_length(body::text)>85000 OR
  (body-ARRAY['requestId','action','expectedDefinitionRevision','expectedInputGeneration','expectedResultRevision',
    'resultId','workPerformed','structuredResultJson','evidenceReferences','conclusion','decision','comment','evidenceSelections'])<>'{}'::jsonb OR
  jsonb_typeof(body->'requestId') IS DISTINCT FROM 'string' OR
  (body->>'requestId')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
  jsonb_typeof(body->'expectedDefinitionRevision') IS DISTINCT FROM 'number' OR
  jsonb_typeof(body->'expectedInputGeneration') IS DISTINCT FROM 'number' OR
  jsonb_typeof(body->'expectedResultRevision') IS DISTINCT FROM 'number'
 THEN RAISE EXCEPTION 'Provide one exact supplemental procedure action' USING ERRCODE='22023'; END IF;
 r:=(body->>'requestId')::uuid; act:=body->>'action';
 IF r='00000000-0000-0000-0000-000000000000' OR act IS NULL OR act NOT IN ('SUBMIT_RESULT','REVIEW_RESULT')
 THEN RAISE EXCEPTION 'Provide one exact supplemental procedure action' USING ERRCODE='22023'; END IF;
 IF (body->'expectedDefinitionRevision',body->'expectedInputGeneration',body->'expectedResultRevision')
 IS DISTINCT FROM (b->'definitionRevision',b->'inputGeneration',b->'currentResultRevision')
 THEN RAISE EXCEPTION 'The exact supplemental procedure basis changed' USING ERRCODE='40001'; END IF;
 IF act='SUBMIT_RESULT' THEN
  IF body->>'resultId' IS NOT NULL OR body->>'decision' IS NOT NULL OR body->>'comment' IS NOT NULL OR
   jsonb_typeof(body->'workPerformed') IS DISTINCT FROM 'string' OR jsonb_typeof(body->'conclusion') IS DISTINCT FROM 'string' OR
   jsonb_typeof(body->'structuredResultJson') IS DISTINCT FROM 'string' OR
   jsonb_typeof(body->'evidenceReferences') IS DISTINCT FROM 'array' OR jsonb_typeof(body->'evidenceSelections') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'Provide declared work, conclusion and exact manual evidence' USING ERRCODE='22023'; END IF;
  requested:=body->>'structuredResultJson';
  IF octet_length(requested)>18000 THEN RAISE EXCEPTION 'Structured observation is too large' USING ERRCODE='22023'; END IF;
  BEGIN structured:=requested::json;
  EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Malformed structured observation' USING ERRCODE='22023'; END;
  IF json_typeof(structured) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'A structured observation object is required' USING ERRCODE='22023'; END IF;
  IF (SELECT count(*) FROM json_each(structured))<>1 OR json_typeof(structured->'observation') IS DISTINCT FROM 'string'
    OR public.native_manual_procedure_text(structured->>'observation',4000,false) IS DISTINCT FROM TRUE
  THEN RAISE EXCEPTION 'Only an exact declared observation is supported' USING ERRCODE='22023'; END IF;
  entries:=body->'evidenceSelections'; refs:=body->'evidenceReferences';
  IF jsonb_array_length(entries) NOT BETWEEN 1 AND 50 OR jsonb_array_length(entries)<>jsonb_array_length(refs)
  THEN RAISE EXCEPTION 'Select exact bounded manual references' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(entries) p(x) WHERE jsonb_typeof(p.x)<>'object')
  THEN RAISE EXCEPTION 'Manual selections must be objects' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(entries) p(x) WHERE (p.x-ARRAY['kind','linkId','physicalLinkId','manualReference','observation'])<>'{}'::jsonb
   OR p.x->>'kind' IS DISTINCT FROM 'MANUAL_REFERENCE' OR p.x->>'linkId' IS NOT NULL OR p.x->>'physicalLinkId' IS NOT NULL
   OR jsonb_typeof(p.x->'manualReference') IS DISTINCT FROM 'string' OR jsonb_typeof(p.x->'observation') IS DISTINCT FROM 'string'
   OR public.native_manual_procedure_text(p.x->>'manualReference',500,true) IS DISTINCT FROM TRUE
   OR public.native_manual_procedure_text(p.x->>'observation',4000,false) IS DISTINCT FROM TRUE)
  THEN RAISE EXCEPTION 'Only exact declared manual references are supported' USING ERRCODE='22023'; END IF;
  IF (SELECT jsonb_agg(p.x->>'manualReference' ORDER BY p.n) FROM jsonb_array_elements(entries) WITH ORDINALITY p(x,n)) IS DISTINCT FROM refs
  THEN RAISE EXCEPTION 'Evidence references must exactly match the selected manual references' USING ERRCODE='22023'; END IF;
  SELECT jsonb_agg(jsonb_build_object('reference',p.x->>'manualReference','observation',p.x->>'observation') ORDER BY p.n)
   INTO ev FROM jsonb_array_elements(entries) WITH ORDINALITY p(x,n);
  can_run:=(b->>'canSubmit')::boolean;
  IF can_run THEN
   SELECT x.id INTO app FROM public."NativeManualProcedureDecision" x WHERE x."definitionId"=d AND x.kind='APPLICABLE';
   internal:=public.native_manual_result_submit_preview(f,c,g,u,s,e,r,d,app,body->>'workPerformed',body->>'conclusion',ev);
  END IF;
 ELSE
  IF body->>'resultId' IS NULL OR jsonb_typeof(body->'resultId') IS DISTINCT FROM 'string' OR
    (body->>'resultId')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR body->>'resultId' IS DISTINCT FROM b->>'latestResultId' OR body->>'decision' IS DISTINCT FROM 'REVIEWED' OR
    body->>'workPerformed' IS NOT NULL OR body->>'structuredResultJson' IS NOT NULL OR body->>'conclusion' IS NOT NULL OR
    body->>'evidenceReferences' IS NOT NULL OR (body->>'evidenceSelections' IS NOT NULL AND body->'evidenceSelections'<>'[]'::jsonb)
    OR (body->>'comment' IS NOT NULL AND (jsonb_typeof(body->'comment')<>'string' OR public.native_manual_procedure_text(body->>'comment',2000,false) IS DISTINCT FROM TRUE))
  THEN RAISE EXCEPTION 'Only independent approval of the exact submitted supplemental result is supported' USING ERRCODE='22023'; END IF;
  can_run:=(b->>'canReview')::boolean;
  IF can_run THEN
   internal:=public.native_manual_result_review_preview(f,c,g,u,s,e,r,(body->>'resultId')::uuid,
    coalesce(body->>'comment','Independent review confirmed.'));
  END IF;
 END IF;
 blockers:=CASE WHEN can_run THEN '[]'::jsonb WHEN jsonb_array_length(b->'blockers')>0 THEN b->'blockers'
  ELSE jsonb_build_array('Current actor and supplemental result must be eligible for this action.') END;
 request_digest:=public.native_manual_procedure_hash(jsonb_build_array('audit.supplemental-procedure.command.v1',f,c,g,u,s,e::text,d,
   body,st->>'stateHash',internal->>'reviewBasis'));
 RETURN jsonb_build_object('requestId',r,'requestHash',request_digest,'action',act,'basis',b,'canProceed',can_run,'blockers',blockers,
  'nativeSupplementalOnly',true,'__native',internal,'__evidence',ev);
END $$;

CREATE FUNCTION prepare_native_supplemental_command() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; native jsonb; b jsonb; wp uuid; rs uuid; rv uuid; ts timestamptz;
BEGIN
 IF NOT NEW.reviewed OR NEW."inputJson"->>'requestId' IS DISTINCT FROM NEW."requestId"::text OR NEW."inputJson"->>'action' IS DISTINCT FROM NEW.action
 THEN RAISE EXCEPTION 'Assent must bind the exact supplemental command' USING ERRCODE='22023'; END IF;
 p:=public.native_supplemental_procedure_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
    NEW."actorSessionId",NEW."actorEpoch",NEW."definitionId",NEW."inputJson");
 IF EXISTS(SELECT FROM public."NativeManualProcedureResult" y WHERE (y."firmId",y."clientId",y."engagementId",y."actorUserId",y."requestId")=
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId")) OR
   EXISTS(SELECT FROM public."NativeManualProcedureResultReview" y WHERE (y."firmId",y."clientId",y."engagementId",y."actorUserId",y."requestId")=
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId"))
 THEN RAISE EXCEPTION 'Native result request key already used on another command' USING ERRCODE='23505'; END IF;
 IF p->'canProceed' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'Supplemental procedure command is blocked' USING ERRCODE='23514'; END IF;
 IF NEW."expectedRequestHash" IS DISTINCT FROM p->>'requestHash' THEN RAISE EXCEPTION 'The reviewed supplemental command changed' USING ERRCODE='40001'; END IF;
 native:=p->'__native'; b:=p->'basis'; ts:=clock_timestamp();
 IF NEW.action='SUBMIT_RESULT' THEN
  rs:=gen_random_uuid(); wp:=gen_random_uuid();
 ELSE
  rs:=(NEW."inputJson"->>'resultId')::uuid; rv:=gen_random_uuid();
  SELECT x.id INTO wp FROM public."NativeSupplementalWorkpaper" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."definitionId",x."resultId")=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."definitionId",rs);
  IF wp IS NULL THEN RAISE EXCEPTION 'The exact supplemental workpaper is unavailable' USING ERRCODE='23514'; END IF;
 END IF;
 NEW."resultId":=rs; NEW."workpaperId":=wp; NEW."reviewId":=rv;
 NEW."nativeReviewBasis":=native->>'reviewBasis'; NEW."committedAt":=ts;
 NEW."receiptJson":=jsonb_build_object('id',NEW.id,'procedureId',NEW."definitionId",'sourceProcedureId',b->>'sourceProcedureId',
  'action',NEW.action,'actorUserId',NEW."actorUserId",'actorEpoch',NEW."actorEpoch",'requestId',NEW."requestId",
  'requestHash',NEW."expectedRequestHash",'definitionRevision',b->'definitionRevision','inputGeneration',b->'inputGeneration',
  'expectedResultRevision',b->'currentResultRevision','resultId',rs,'workpaperId',wp,'reviewId',rv,'resultRevision',1,
  'resultStatus',CASE WHEN rv IS NULL THEN 'SUBMITTED' ELSE 'REVIEWED' END,
  'decision',CASE WHEN rv IS NULL THEN NULL ELSE 'REVIEWED' END,'evidenceDigest',native->'evidenceDigest',
  'committedAt',to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
 RETURN NEW;
END $$;

CREATE FUNCTION validate_supplemental_result_origin() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE cmd public."NativeSupplementalProcedureCommand"%ROWTYPE; prior uuid; ev jsonb;
BEGIN
 -- The existing result/review trigger has already locked current authority and planning.
 SELECT * INTO cmd FROM public."NativeSupplementalProcedureCommand" x WHERE
 (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=
 (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId");
 IF (NEW."sourceCommandId" IS NULL AND cmd.id IS NOT NULL) OR
    (NEW."sourceCommandId" IS NOT NULL AND NEW."sourceCommandId" IS DISTINCT FROM cmd.id)
 THEN RAISE EXCEPTION 'Supplemental request key belongs to another command surface' USING ERRCODE='23505'; END IF;
 IF TG_TABLE_NAME='NativeManualProcedureResultReview' THEN
  SELECT x."sourceCommandId" INTO prior FROM public."NativeManualProcedureResult" x WHERE
   (x."firmId",x."clientId",x."engagementId",x.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId");
  IF (prior IS NOT NULL) IS DISTINCT FROM (cmd.id IS NOT NULL)
  THEN RAISE EXCEPTION 'The result may be reviewed only through its original command surface' USING ERRCODE='42501'; END IF;
  IF cmd.id IS NOT NULL AND (cmd.action,cmd."reviewId",cmd."resultId",cmd."actorSessionId",cmd."actorEpoch",cmd."nativeReviewBasis",
    coalesce(cmd."inputJson"->>'comment','Independent review confirmed.')) IS DISTINCT FROM
   ('REVIEW_RESULT',NEW.id,NEW."resultId",NEW."actorSessionId",NEW."actorEpoch",NEW."reviewBasis",NEW.rationale)
  THEN RAISE EXCEPTION 'Supplemental review origin does not match its authorized command' USING ERRCODE='23514'; END IF;
 ELSIF cmd.id IS NOT NULL THEN
  SELECT jsonb_agg(jsonb_build_object('reference',p.x->>'manualReference','observation',p.x->>'observation') ORDER BY p.n)
   INTO ev FROM jsonb_array_elements(cmd."inputJson"->'evidenceSelections') WITH ORDINALITY p(x,n);
  IF (cmd.action,cmd."resultId",cmd."definitionId",cmd."actorSessionId",cmd."actorEpoch",cmd."nativeReviewBasis",
    cmd."inputJson"->>'workPerformed',cmd."inputJson"->>'conclusion',ev) IS DISTINCT FROM
   ('SUBMIT_RESULT',NEW.id,NEW."definitionId",NEW."actorSessionId",NEW."actorEpoch",NEW."reviewBasis",NEW."workPerformed",NEW.conclusion,NEW."manualEvidence")
  THEN RAISE EXCEPTION 'Supplemental result origin does not match its authorized command' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION retain_native_supplemental_workpaper() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE src public."NativeManualProcedureResult"%ROWTYPE; cmd public."NativeSupplementalProcedureCommand"%ROWTYPE; ttl text;
BEGIN
 SELECT * INTO src FROM public."NativeManualProcedureResult" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."definitionId",x."sourceCommandId")=
 (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId",NEW."definitionId",NEW."submissionCommandId");
 IF NOT FOUND THEN RAISE EXCEPTION 'The exact submitted supplemental result is required' USING ERRCODE='42501'; END IF;
 SELECT * INTO cmd FROM public."NativeSupplementalProcedureCommand" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."definitionId",x.id,x."resultId",x."workpaperId",x.action,x."actorUserId")=
  (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."definitionId",NEW."submissionCommandId",NEW."resultId",NEW.id,'SUBMIT_RESULT',NEW."createdByUserId");
 IF NOT FOUND THEN RAISE EXCEPTION 'The workpaper must belong to its exact submission command' USING ERRCODE='42501'; END IF;
 SELECT d.title INTO ttl FROM public."NativeManualProcedureDefinition" d WHERE d.id=NEW."definitionId";
 NEW.title:=ttl; NEW."workPerformed":=src."workPerformed"; NEW.conclusion:=src.conclusion;
 NEW."inputGeneration":=(src."previewJson"->>'inputGeneration')::bigint;
 NEW."structuredResultJson":=cmd."inputJson"->>'structuredResultJson'; NEW."evidenceDigest":=src."evidenceDigest";
 NEW."submittedAt":=cmd."committedAt";
 NEW."snapshotHash":=public.native_manual_procedure_hash(jsonb_build_array('audit.supplemental-workpaper.v1',
  NEW.id,src.id,cmd.id,src."contentHash",src."planningHash",src."evidenceDigest",NEW.title,NEW."workPerformed",NEW.conclusion,NEW."structuredResultJson"));
 RETURN NEW;
END $$;

CREATE FUNCTION execute_native_supplemental_command() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ev jsonb; app uuid;
BEGIN
 IF NEW.action='SUBMIT_RESULT' THEN
  SELECT x.id INTO app FROM public."NativeManualProcedureDecision" x WHERE x."definitionId"=NEW."definitionId" AND x.kind='APPLICABLE';
  SELECT jsonb_agg(jsonb_build_object('reference',p.x->>'manualReference','observation',p.x->>'observation') ORDER BY p.n)
   INTO ev FROM jsonb_array_elements(NEW."inputJson"->'evidenceSelections') WITH ORDINALITY p(x,n);
  INSERT INTO public."NativeManualProcedureResult"(id,"firmId","clientId","engagementId","definitionId","applicabilityId",
      "actorUserId","actorSessionId","actorEpoch","requestId","workPerformed",conclusion,"manualEvidence",reviewed,"reviewBasis","sourceCommandId")
  VALUES(NEW."resultId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."definitionId",app,NEW."actorUserId",
    NEW."actorSessionId",NEW."actorEpoch",NEW."requestId",NEW."inputJson"->>'workPerformed',NEW."inputJson"->>'conclusion',ev,true,NEW."nativeReviewBasis",NEW.id);
  INSERT INTO public."NativeSupplementalWorkpaper"(id,"firmId","clientId","engagementId","definitionId","resultId","submissionCommandId","createdByUserId")
  VALUES(NEW."workpaperId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."definitionId",NEW."resultId",NEW.id,NEW."actorUserId");
 ELSE
  INSERT INTO public."NativeManualProcedureResultReview"(id,"firmId","clientId","engagementId","resultId","actorUserId",
    "actorSessionId","actorEpoch","requestId",rationale,reviewed,"reviewBasis","sourceCommandId")
  VALUES(NEW."reviewId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId",NEW."actorUserId",NEW."actorSessionId",NEW."actorEpoch",
    NEW."requestId",coalesce(NEW."inputJson"->>'comment','Independent review confirmed.'),true,NEW."nativeReviewBasis",NEW.id);
 END IF;
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION native_supplemental_procedure_state(uuid,uuid,uuid,uuid,uuid,bigint,uuid),
 native_supplemental_procedure_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,jsonb),prepare_native_supplemental_command(),
 validate_supplemental_result_origin(),retain_native_supplemental_workpaper(),execute_native_supplemental_command() FROM PUBLIC;
CREATE TRIGGER supplemental_command_prepare BEFORE INSERT ON "NativeSupplementalProcedureCommand" FOR EACH ROW EXECUTE FUNCTION prepare_native_supplemental_command();
CREATE TRIGGER supplemental_command_execute AFTER INSERT ON "NativeSupplementalProcedureCommand" FOR EACH ROW EXECUTE FUNCTION execute_native_supplemental_command();
CREATE TRIGGER supplemental_workpaper_prepare BEFORE INSERT ON "NativeSupplementalWorkpaper" FOR EACH ROW EXECUTE FUNCTION retain_native_supplemental_workpaper();
CREATE TRIGGER supplemental_result_origin BEFORE INSERT ON "NativeManualProcedureResult" FOR EACH ROW EXECUTE FUNCTION validate_supplemental_result_origin();
CREATE TRIGGER supplemental_result_review_origin BEFORE INSERT ON "NativeManualProcedureResultReview" FOR EACH ROW EXECUTE FUNCTION validate_supplemental_result_origin();
CREATE TRIGGER supplemental_command_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSupplementalProcedureCommand" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER supplemental_workpaper_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSupplementalWorkpaper" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
