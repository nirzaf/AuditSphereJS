BEGIN;
CREATE TABLE "NativeTbSelectionReview" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"selectionId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 decision varchar(16) NOT NULL CHECK(decision IN ('REVIEWED','CHANGES_REQUIRED')),comment varchar(4000),
 "expectedRevision" bigint NOT NULL CHECK("expectedRevision"=1),revision bigint NOT NULL DEFAULT 2 CHECK(revision=2),
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "requestHash" char(64) NOT NULL CHECK("requestHash"~'^[0-9a-f]{64}$'),"proofJson" jsonb NOT NULL DEFAULT '{}',
 "receiptJson" jsonb NOT NULL DEFAULT '{}',"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_tb_selection_review_once UNIQUE("firmId","clientId","engagementId","selectionId"),
 CONSTRAINT native_tb_selection_review_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_tb_selection_review_origin_fk FOREIGN KEY("firmId","clientId","engagementId","selectionId")
  REFERENCES "NativeTbScheduleEvent"("firmId","clientId","engagementId","selectionId") ON DELETE RESTRICT ON UPDATE NO ACTION
);

-- Only retained, current and exactly reproducible account balance selections may be relied on.
-- The HTTP boundary also replays the higher-level 149 planning calculation under the owning locks.
CREATE FUNCTION native_tb_selection_current(f uuid,c uuid,g uuid,act uuid,sel uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE run public."NativeTbScheduleEvent"%ROWTYPE; draft public."NativeTbScheduleEvent"%ROWTYPE; approval public."NativeTbScheduleEvent"%ROWTYPE;
  pop jsonb; proc jsonb; outcome jsonb; items jsonb; n int; bad int; threshold text;
BEGIN
 SELECT * INTO run FROM public."NativeTbScheduleEvent" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."activationId",x."selectionId",x.action)=(f,c,g,act,sel,'SAMPLE');
 IF NOT FOUND OR run.id<>sel THEN RETURN NULL; END IF;
 SELECT * INTO draft FROM public."NativeTbScheduleEvent" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."activationId",x.id,x.action)=(f,c,g,act,run."scheduleId",'PREPARE');
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO approval FROM public."NativeTbScheduleEvent" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."activationId",x."scheduleId",x.action)=(f,c,g,act,draft.id,'APPROVE');
 IF NOT FOUND OR draft."actorUserId"=approval."actorUserId" OR draft."sourceDigest"<>approval."sourceDigest" OR draft."sourceDigest"<>run."sourceDigest"
  OR run.population IS DISTINCT FROM draft.population OR run.population IS DISTINCT FROM approval.population THEN RETURN NULL; END IF;
 pop:=public.native_tb_schedule_population(f,c,g);
 proc:=public.native_tb_schedule_procedure(f,c,g,act,run."procedureId");
 IF pop IS NULL OR proc IS NULL OR pop->>'sourceDigest' IS DISTINCT FROM run."sourceDigest" OR
  pop->'__proof' IS DISTINCT FROM run.population OR proc IS DISTINCT FROM run."previewJson"->'__procedure'
  THEN RETURN NULL; END IF;
 threshold:=run.fields->>'keyItemThreshold';
 IF threshold IS NULL OR threshold !~ '^(0|[1-9][0-9]{0,12})\.[0-9]{6}$' THEN RETURN NULL; END IF;
 outcome:=public.native_tb_schedule_outcome(pop,threshold::numeric);
 IF outcome IS NULL OR outcome IS DISTINCT FROM run."previewJson"->'outcome' THEN RETURN NULL; END IF;
 SELECT count(*)::int,count(*) FILTER (WHERE x.item_json IS NULL OR
   (i."stableRowId",i."sourceRowId",i."signedAmount",i."cumulativeAbsoluteAmount",i.currency::text,i."inclusionReason") IS DISTINCT FROM
   (x.item_json->>'stableRowId',(x.item_json->>'sourceRowId')::uuid,(x.item_json->>'signedAmount')::numeric,(x.item_json->>'cumulativeAbsoluteAmount')::numeric,
    pop->>'currency',x.item_json->>'inclusionReason')),
   jsonb_agg(jsonb_build_array(i.id,i.ordinal,i."sourceRowId",i."stableRowId",i."signedAmount"::text,i."cumulativeAbsoluteAmount"::text,i.currency,i."inclusionReason") ORDER BY i.ordinal)
 INTO n,bad,items
 FROM public."NativeTbSampleItem" i
 LEFT JOIN LATERAL (SELECT outcome->'items'->(i.ordinal-1) AS item_json) x ON true
 WHERE (i."firmId",i."clientId",i."engagementId",i."selectionId")=(f,c,g,sel);
 IF n IS DISTINCT FROM (outcome->>'selectedCount')::int OR n NOT BETWEEN 1 AND 500 OR bad<>0 THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('selectionId',sel,'makerId',run."actorUserId",'scheduleId',run."scheduleId",'procedureId',run."procedureId",
  'selectionRequestHash',run."requestHash",'scheduleRequestHash',draft."requestHash",'approvalRequestHash',approval."requestHash",
  'sourceDigest',run."sourceDigest",'procedure',proc,'selectedCount',n,'selectedSignedTotal',outcome->>'selectedSignedTotal',
  'items',items,'itemDigest',public.native_manual_procedure_hash(items));
END $$;

CREATE FUNCTION native_tb_selection_review_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,sel uuid,d text,comment_text text,rev bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; grade jsonb; truth jsonb; basis text; h text;
BEGIN
 ctx:=public.native_tb_schedule_authority(f,c,g,u,s,e,'APPROVE');
 grade:=public.native_difference_grade_locked(f,c,g,u);
 IF grade IS NULL OR (grade->>'rank')::int<3 THEN
  RAISE EXCEPTION 'Independent selection reviewer requires audit manager grade' USING ERRCODE='42501'; END IF;
 IF d IS NULL OR d NOT IN ('REVIEWED','CHANGES_REQUIRED') OR r IS NULL OR sel IS NULL OR r='00000000-0000-0000-0000-000000000000'
  OR (d='CHANGES_REQUIRED' AND comment_text IS NULL)
  OR (comment_text IS NOT NULL AND public.native_manual_procedure_text(comment_text,4000,false) IS DISTINCT FROM true) THEN
   RAISE EXCEPTION 'A valid bounded selection review decision is required' USING ERRCODE='22023'; END IF;
 IF rev IS DISTINCT FROM 1::bigint THEN RAISE EXCEPTION 'Review revision changed' USING ERRCODE='40001'; END IF;
 IF NOT EXISTS(SELECT FROM public."NativeTbScheduleEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."selectionId",x.action)=(f,c,g,sel,'SAMPLE') AND x."actorUserId"<>u)
  THEN RAISE EXCEPTION 'Independent selected scope is required' USING ERRCODE='42501'; END IF;
 truth:=public.native_tb_selection_current(f,c,g,(ctx->>'activationId')::uuid,sel);
 IF truth IS NULL THEN RAISE EXCEPTION 'Exact selected source or population changed' USING ERRCODE='40001'; END IF;
 IF EXISTS(SELECT FROM public."NativeTbSelectionReview" x WHERE (x."firmId",x."clientId",x."engagementId",x."selectionId")=(f,c,g,sel))
 THEN RAISE EXCEPTION 'This selection already has a terminal review' USING ERRCODE='40001'; END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('tb-selection-review-v1',f,c,g,u,s,e,ctx,grade,truth));
 h:=public.native_manual_procedure_hash(jsonb_build_array('tb-selection-review-v1',r,sel,d,comment_text,rev,basis));
 RETURN jsonb_build_object('nativeTbAccountSamplingOnly',true,'selectionId',sel,'engagementId',g,'requestId',r,'decision',d,
  'comment',comment_text,'expectedRevision',rev::text,'reviewBasis',basis,'requestHash',h,'canProceed',true,
  'selectedCount',truth->'selectedCount','selectedSignedTotal',truth->'selectedSignedTotal','sourceDigest',truth->'sourceDigest',
  '__proof',truth||jsonb_build_object('reviewerGrade',grade));
END $$;
CREATE FUNCTION native_tb_selection_review_insert() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_tb_selection_review_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
  NEW."actorEpoch",NEW."requestId",NEW."selectionId",NEW.decision,NEW.comment,NEW."expectedRevision");
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
 THEN RAISE EXCEPTION 'The exact selection review preview changed' USING ERRCODE='40001'; END IF;
 NEW.revision:=2; NEW."proofJson":=p->'__proof'; NEW."createdAt":=clock_timestamp();
 NEW."receiptJson":=(p-'__proof'-'canProceed'-'expectedRevision')||jsonb_build_object('id',NEW.id,'status',NEW.decision,
  'revision','2','reviewedAt',NEW."createdAt",'reviewerUserId',NEW."actorUserId");
 RETURN NEW;
END $$;
CREATE TRIGGER native_tb_selection_review_insert BEFORE INSERT ON "NativeTbSelectionReview" FOR EACH ROW EXECUTE FUNCTION native_tb_selection_review_insert();
CREATE TRIGGER native_tb_selection_review_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeTbSelectionReview" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON "NativeTbSelectionReview" FROM PUBLIC;
REVOKE ALL ON FUNCTION native_tb_selection_current(uuid,uuid,uuid,uuid,uuid),
 native_tb_selection_review_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text,text,bigint),native_tb_selection_review_insert() FROM PUBLIC;
COMMIT;
