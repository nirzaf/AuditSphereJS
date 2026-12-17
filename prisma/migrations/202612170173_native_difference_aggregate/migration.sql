BEGIN;
CREATE TABLE "NativeDifferenceAggregateEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "assessmentId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "ratificationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 action varchar(7) NOT NULL CHECK(action IN ('PREPARE','REVIEW')),
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "requestId" uuid NOT NULL,"expectedRevision" bigint NOT NULL,"revision" bigint NOT NULL DEFAULT 0,
 conclusion varchar(4000),reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "requestHash" char(64) NOT NULL CHECK("requestHash"~'^[0-9a-f]{64}$'),
 "populationHash" char(64) NOT NULL DEFAULT '', snapshot jsonb NOT NULL DEFAULT '{}',
 "previewJson" jsonb NOT NULL DEFAULT '{}',"receiptJson" jsonb NOT NULL DEFAULT '{}',
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_difference_aggregate_scope_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT native_difference_aggregate_actor_request UNIQUE ("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_difference_aggregate_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
 REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_difference_aggregate_ratification_fk FOREIGN KEY ("firmId","clientId","engagementId","ratificationId")
 REFERENCES "NativeAuditDifferenceEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_difference_aggregate_origin_fk FOREIGN KEY ("firmId","clientId","engagementId","assessmentId")
 REFERENCES "NativeDifferenceAggregateEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK ((action='PREPARE' AND "assessmentId"=id AND "expectedRevision"=0 AND revision=1)
   OR (action='REVIEW' AND "assessmentId"<>id AND "expectedRevision"=1 AND revision=2)),
 CHECK (conclusion IS NOT NULL AND "populationHash"~'^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX native_difference_aggregate_review_once ON "NativeDifferenceAggregateEvent"("assessmentId") WHERE action='REVIEW';
CREATE INDEX native_difference_aggregate_read ON "NativeDifferenceAggregateEvent"("firmId","clientId","engagementId",action,"createdAt",id);

CREATE FUNCTION native_difference_grade_locked(f uuid,c uuid,g uuid,u uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE bound_authority jsonb;
BEGIN
 PERFORM 1 FROM public."User" x WHERE x.id=u AND x.active FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId")=(f,c,g,u) FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 bound_authority:=public.native_qualitative_risk_staff(f,c,g,u);
 IF bound_authority IS NULL THEN RETURN NULL; END IF;
 PERFORM 1 FROM public."PracticeStaffGradeAssignment" x WHERE (x."firmId",x."userId",x.id)=(f,u,(bound_authority->>'gradeAssignmentId')::uuid) FOR SHARE;
 IF NOT FOUND OR bound_authority IS DISTINCT FROM public.native_qualitative_risk_staff(f,c,g,u) THEN RETURN NULL; END IF;
 RETURN bound_authority;
END $$;

CREATE FUNCTION native_difference_snapshot(f uuid,c uuid,g uuid,activation uuid,locking boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; ph text; partner public."NativeAuditDifferenceEvent"%ROWTYPE; grade jsonb; req text; t timestamp;
 items jsonb; total int; invalid_count int; net numeric; gross numeric; snapshot jsonb;
BEGIN
 p:=public.native_difference_planning(f,c,g);
 IF p IS NULL THEN RETURN NULL; END IF;
 ph:=public.native_manual_procedure_hash(p);
 SELECT * INTO partner FROM public."NativeAuditDifferenceEvent" x WHERE
  (x."firmId",x."clientId",x."engagementId",x.action,x."planningHash",x."activationId")=(f,c,g,'RATIFY_MATERIALITY',ph,activation);
 IF NOT FOUND OR partner."planningProof" IS DISTINCT FROM p OR partner."actorUserId" IN ((p->>'materialityAuthorId')::uuid,(p->>'materialityApproverId')::uuid)
 THEN RETURN NULL; END IF;
 IF locking THEN grade:=public.native_difference_grade_locked(f,c,g,partner."actorUserId");
 ELSE grade:=public.native_qualitative_risk_staff(f,c,g,partner."actorUserId"); END IF;
 IF grade->>'grade' IS DISTINCT FROM 'ENGAGEMENT_PARTNER' OR
  grade->>'gradeAssignmentId' IS DISTINCT FROM partner."previewJson"->'basis'->>'partnerGradeAssignmentId' OR NOT EXISTS(
  SELECT 1 FROM public."User" u JOIN public."Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u.id,'APPROVER')
  WHERE u.id=partner."actorUserId" AND u.active AND u.role='APPROVER') THEN RETURN NULL; END IF;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH req IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','MATERIALITY_APPROVE','NATIVE_DIFFERENCE_PARTNER'] LOOP
  IF locking THEN
   PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,partner."actorUserId",req)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g) AND x."grantedAt"<=t
    AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) ORDER BY id LIMIT 1 FOR SHARE;
  ELSE
   PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,partner."actorUserId",req)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g) AND x."grantedAt"<=t
    AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t) LIMIT 1;
  END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
 END LOOP;
 SELECT count(*)::int, count(*) FILTER (WHERE d."planningHash"<>ph OR d."activationId"<>activation
  OR d.fields->>'currency' IS DISTINCT FROM p->>'currency' OR ev.id IS NULL OR ev."planningHash"<>ph
  OR ev."activationId"<>activation OR ev."actorUserId"=d."actorUserId" OR d."actorUserId"=partner."actorUserId"),
  sum((d.fields->>'amount')::numeric),sum(abs((d.fields->>'amount')::numeric)),
  jsonb_agg(jsonb_build_array(d.id,d."requestHash",d.fields,ev.id,ev."requestHash",ev.fields) ORDER BY d.id)
 INTO total,invalid_count,net,gross,items
 FROM public."NativeAuditDifferenceEvent" d LEFT JOIN public."NativeAuditDifferenceEvent" ev ON
 (ev."firmId",ev."clientId",ev."engagementId",ev."differenceId",ev.action)=(f,c,g,d.id,'EVALUATE')
 WHERE (d."firmId",d."clientId",d."engagementId",d.action)=(f,c,g,'DECLARE');
 IF total NOT BETWEEN 1 AND 500 OR invalid_count>0 OR gross>9999999999999999999.999999 THEN RETURN NULL; END IF;
 snapshot:=jsonb_build_object('planning',p,'ratificationId',partner.id,'ratificationHash',partner."requestHash",'partnerStaffGrade',grade,'differences',items);
 RETURN jsonb_build_object('rowCount',total,'currency',p->'currency','grossUncorrected',gross::numeric(28,6)::text,
  'netUncorrected',net::numeric(28,6)::text,'materialityAssessmentId',p->'assessmentId','ratificationId',partner.id,
  'populationHash',public.native_manual_procedure_hash(snapshot),'__snapshot',snapshot);
END $$;

CREATE FUNCTION native_difference_aggregate_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,aid uuid,rev bigint,con text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; p jsonb; origin public."NativeDifferenceAggregateEvent"%ROWTYPE; basis text; h text;
 reviewer jsonb; preparer jsonb; wording text;
BEGIN
 IF a NOT IN ('PREPARE','REVIEW') OR a IS NULL OR r IS NULL OR r='00000000-0000-0000-0000-000000000000'
 THEN RAISE EXCEPTION 'Invalid aggregate request' USING ERRCODE='22023'; END IF;
 ctx:=public.native_difference_authority(f,c,g,u,s,e,CASE WHEN a='PREPARE' THEN 'AGGREGATE' ELSE 'REVIEW_AGGREGATE' END);
 IF rev IS DISTINCT FROM (CASE WHEN a='PREPARE' THEN 0::bigint ELSE 1::bigint END) THEN
  RAISE EXCEPTION 'Aggregate revision changed' USING ERRCODE='40001'; END IF;
 IF a='PREPARE' THEN
  IF aid IS NOT NULL OR public.native_manual_procedure_text(con,4000,false) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'An exact aggregate conclusion is required' USING ERRCODE='22023'; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public."NativeDifferenceAggregateEvent" x WHERE
   (x."firmId",x."clientId",x."engagementId",x.action)=(f,c,g,'PREPARE') LIMIT 100) x)>=100 THEN
   RAISE EXCEPTION 'Aggregate register limit reached' USING ERRCODE='23514'; END IF;
  preparer:=public.native_difference_grade_locked(f,c,g,u);
  IF preparer IS NULL THEN RAISE EXCEPTION 'Current preparer grade required' USING ERRCODE='42501'; END IF;
  wording:=con;
 ELSE
  IF con IS NOT NULL OR aid IS NULL THEN RAISE EXCEPTION 'Invalid review fields' USING ERRCODE='22023'; END IF;
  SELECT * INTO origin FROM public."NativeDifferenceAggregateEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x.action)=(f,c,g,aid,'PREPARE');
  IF NOT FOUND OR origin."actorUserId"=u THEN RAISE EXCEPTION 'Independent aggregate reviewer required' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT FROM public."NativeDifferenceAggregateEvent" x WHERE x."assessmentId"=aid AND x.action='REVIEW') THEN
   RAISE EXCEPTION 'Aggregate already reviewed' USING ERRCODE='40001'; END IF;
  reviewer:=public.native_difference_grade_locked(f,c,g,u); preparer:=public.native_difference_grade_locked(f,c,g,origin."actorUserId");
  IF reviewer IS NULL OR preparer IS NULL OR (reviewer->>'rank')::int<3 OR (reviewer->>'rank')::int<=(preparer->>'rank')::int
   THEN RAISE EXCEPTION 'A higher independent reviewer is required' USING ERRCODE='42501'; END IF;
  wording:=origin.conclusion;
 END IF;
 p:=public.native_difference_snapshot(f,c,g,(ctx->>'activationId')::uuid,true);
 IF p IS NULL THEN RAISE EXCEPTION 'Current complete independently evaluated homogeneous population and separate Partner ratification required' USING ERRCODE='23514'; END IF;
 IF a='REVIEW' AND (origin."populationHash"<>p->>'populationHash' OR origin.snapshot IS DISTINCT FROM p->'__snapshot')
 THEN RAISE EXCEPTION 'Aggregate population changed' USING ERRCODE='40001'; END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('difference-aggregate-v1',f,c,g,u,s,e,ctx,aid,origin."requestHash",preparer,reviewer,p->>'populationHash'));
 h:=public.native_manual_procedure_hash(jsonb_build_array('difference-aggregate-v1',r,a,rev,wording,basis));
 RETURN jsonb_build_object('requestId',r,'engagementId',g,'assessmentId',aid,'action',a,'expectedRevision',rev::text,'conclusion',wording,
  'reviewBasis',basis,'requestHash',h,'basis',p-'__snapshot','canProceed',true,'blockers',jsonb_build_array(),
  '__snapshot',p->'__snapshot','__activationId',ctx->'activationId');
END $$;

CREATE FUNCTION native_difference_aggregate_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_difference_aggregate_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
  NEW."actorEpoch",NEW."requestId",NEW.action,CASE WHEN NEW.action='REVIEW' THEN NEW."assessmentId" END,NEW."expectedRevision",NEW.conclusion);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
 THEN RAISE EXCEPTION 'Aggregate review changed' USING ERRCODE='40001'; END IF;
 NEW."activationId":=(p->>'__activationId')::uuid;
 NEW."ratificationId":=(p->'basis'->>'ratificationId')::uuid;
 IF NEW.action='PREPARE' THEN NEW."assessmentId":=NEW.id; END IF;
 NEW.revision:=NEW."expectedRevision"+1; NEW."populationHash":=p->'basis'->>'populationHash';
 NEW.conclusion:=p->>'conclusion'; NEW.snapshot:=p->'__snapshot'; NEW."createdAt":=clock_timestamp();
 NEW."previewJson":=p-'__snapshot'-'__activationId';
 NEW."receiptJson":=(NEW."previewJson"-'canProceed'-'blockers')||jsonb_build_object('assessmentId',NEW."assessmentId",
  'revision',NEW.revision::text,'eventId',NEW.id,'status',CASE NEW.action WHEN 'PREPARE' THEN 'SUBMITTED' ELSE 'REVIEWED' END);
 RETURN NEW;
END $$;
CREATE TRIGGER native_difference_aggregate_insert BEFORE INSERT ON "NativeDifferenceAggregateEvent" FOR EACH ROW EXECUTE FUNCTION native_difference_aggregate_insert();
CREATE TRIGGER native_difference_aggregate_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeDifferenceAggregateEvent" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON "NativeDifferenceAggregateEvent" FROM PUBLIC;
REVOKE ALL ON FUNCTION native_difference_grade_locked(uuid,uuid,uuid,uuid), native_difference_snapshot(uuid,uuid,uuid,uuid,boolean),
 native_difference_aggregate_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,uuid,bigint,text),native_difference_aggregate_insert() FROM PUBLIC;
COMMIT;
