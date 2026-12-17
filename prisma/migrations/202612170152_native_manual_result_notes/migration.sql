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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND'
));
CREATE OR REPLACE FUNCTION native_manual_procedure_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,mode text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE allowed_role text; session_created timestamp; ctx jsonb; required text[]; perm text; t timestamp;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR mode IS NULL OR mode NOT IN ('AUTHOR','REVIEW','RESULT_SUBMIT','RESULT_REVIEW','GC_PREPARE','GC_REVIEW','GC_STATE','VAR_PREPARE','VAR_REVIEW','VAR_STATE','NOTE_REVIEW','NOTE_RESPOND')
 THEN RAISE EXCEPTION 'A current locked procedure context is required' USING ERRCODE='23514'; END IF;
 allowed_role:=CASE WHEN mode IN ('AUTHOR','RESULT_SUBMIT','GC_PREPARE','VAR_PREPARE','NOTE_RESPOND') THEN 'PREPARER' WHEN mode IN ('GC_STATE','VAR_STATE') THEN NULL ELSE 'APPROVER' END;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 SELECT role INTO allowed_role FROM public."User" WHERE id=u AND active AND ((allowed_role IS NULL AND role IN ('PREPARER','APPROVER')) OR role=allowed_role) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure actor denied' USING ERRCODE='42501'; END IF;
 SELECT q."createdAt" INTO session_created FROM public."StaffSession" q WHERE (q.id,q."userId")=(s,u)
  AND q."revokedAt" IS NULL AND q."expiresAt">(clock_timestamp() AT TIME ZONE 'UTC') FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND session_created<x."revokedBefore")
 THEN RAISE EXCEPTION 'Procedure session unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,allowed_role) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure seat denied' USING ERRCODE='42501'; END IF;
 required:=CASE WHEN mode='AUTHOR' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_MANUAL_PROCEDURE_AUTHOR']
 WHEN mode='REVIEW' THEN ARRAY['ENGAGEMENT_READ','REVIEW_RESOLVE','NATIVE_MANUAL_PROCEDURE_PUBLISH']
 WHEN mode='RESULT_SUBMIT' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_MANUAL_RESULT_SUBMIT']
 WHEN mode='RESULT_REVIEW' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_MANUAL_RESULT_REVIEW']
 WHEN mode='GC_PREPARE' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_GOING_CONCERN_PREPARE']
 WHEN mode='GC_REVIEW' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_GOING_CONCERN_REVIEW']
 WHEN mode='VAR_PREPARE' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_VARIANCE_PREPARE']
 WHEN mode='VAR_REVIEW' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_VARIANCE_REVIEW']
 WHEN mode='NOTE_REVIEW' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_MANUAL_NOTE_REVIEW']
 WHEN mode='NOTE_RESPOND' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_NOTE_RESPOND']
 WHEN mode='GC_STATE' AND allowed_role='PREPARER' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_GOING_CONCERN_PREPARE']
 WHEN mode='GC_STATE' AND allowed_role='APPROVER' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_GOING_CONCERN_REVIEW']
 WHEN mode='VAR_STATE' AND allowed_role='PREPARER' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_VARIANCE_PREPARE']
 WHEN mode='VAR_STATE' AND allowed_role='APPROVER' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_VARIANCE_REVIEW']
 ELSE ARRAY['ENGAGEMENT_READ'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM a.id FROM public."RoleGrant" a WHERE (a."firmId",a."userId",a.capability)=(f,u,perm)
   AND (a."clientId"=c OR (a."clientId" IS NULL AND a."engagementId" IS NULL))
   AND (a."engagementId" IS NULL OR a."engagementId"=g)
   AND a."grantedAt"<=t AND a."revokedAt" IS NULL AND (a."expiresAt" IS NULL OR a."expiresAt">t)
   ORDER BY a.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procedure action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 ctx:=public.native_audit_finding_context(f,c,g,u,e);
 IF mode NOT IN ('GC_STATE','VAR_STATE') AND (ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW'))
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('firmId',f,'clientId',c,'engagementId',g,'activationId',ctx->'activationId',
  'activationBasis',ctx->'activationBasis','engagementVersion',ctx->'engagementVersion','inputGeneration',ctx->'inputGeneration',
  'state',ctx->'state','intentId',ctx->'intentId','intentUpdated',ctx->'intentUpdated')
  || CASE WHEN mode LIKE 'GC_%' OR mode LIKE 'VAR_%' THEN jsonb_build_object('professionalWorkBlocked',ctx->'professionalWorkBlocked','staffRole',ctx->'staffRole') ELSE '{}'::jsonb END;
END $$;
CREATE TABLE "NativeManualResultNote" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"resultId" uuid NOT NULL,
 "resultRevision" bigint NOT NULL DEFAULT 1 CHECK("resultRevision"=1),
 field varchar(15) NOT NULL CHECK(field IN ('WORK_PERFORMED','CONCLUSION')),
 excerpt varchar(500) NOT NULL,"startOffset" integer NOT NULL DEFAULT 0 CHECK("startOffset">=0),body varchar(4000) NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_manual_result_note_scope_key UNIQUE("firmId","clientId","engagementId","resultId",id),
 CONSTRAINT native_manual_result_note_result_fkey FOREIGN KEY("firmId","clientId","engagementId","resultId")
  REFERENCES "NativeManualProcedureResult"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX native_manual_result_notes_order ON "NativeManualResultNote"("firmId","clientId","engagementId","resultId","createdAt",id);

CREATE TABLE "NativeManualResultNoteEvent" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"resultId" uuid NOT NULL,"noteId" uuid NOT NULL,
 ordinal bigint NOT NULL DEFAULT 1 CHECK(ordinal>0),
 kind varchar(8) NOT NULL CHECK(kind IN ('RESPONSE','RESOLVED')),
 body varchar(4000) NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_manual_result_note_event_order UNIQUE("noteId",ordinal),
 CONSTRAINT native_manual_result_note_event_scope_fkey FOREIGN KEY("firmId","clientId","engagementId","resultId","noteId")
  REFERENCES "NativeManualResultNote"("firmId","clientId","engagementId","resultId",id) ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX native_manual_result_note_resolution_once ON "NativeManualResultNoteEvent"("noteId") WHERE kind='RESOLVED';

-- Internal scoped currentness check for the submitted-only review-note lane; unlike the reviewed-proof
-- helper this requires absence of the immutable independent review. The service also replays exact TS planning.
CREATE FUNCTION native_manual_note_submitted(f uuid,c uuid,g uuid,rs uuid,ctx jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(
  SELECT FROM public."NativeManualProcedureResult" x
  JOIN public."NativeManualProcedureDefinition" d
   ON (d."firmId",d."clientId",d."engagementId",d.id)=(f,c,g,x."definitionId")
  JOIN public."NativeManualProcedureDecision" a
   ON (a."firmId",a."clientId",a."engagementId",a."definitionId",a.id,a.kind,a."publicationId")=(f,c,g,d.id,x."applicabilityId",'APPLICABLE',x."publicationId")
  WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,rs)
   AND (d."activationId"::text,d."engagementVersion"::text,d."inputGeneration"::text,d."contentHash")=
     (ctx->>'activationId',ctx->>'engagementVersion',ctx->>'inputGeneration',x."contentHash")
   AND x."previewJson"->'planningBasis'=public.native_manual_result_planning_basis(f,c,g)
   AND NOT EXISTS (SELECT FROM public."NativeManualProcedureResultReview" v WHERE v."resultId"=x.id))
$$;

CREATE FUNCTION native_manual_note_utf16_length(v text) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT length(v)+count(*)::int
 FROM regexp_split_to_table(v,'') x(ch) WHERE octet_length(convert_to(x.ch,'UTF8'))=4
$$;

CREATE FUNCTION validate_native_manual_result_note() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; orig public."NativeManualProcedureResult"%ROWTYPE; target text; pos integer;
BEGIN
 ctx:=public.native_manual_procedure_authority(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
    NEW."actorSessionId",NEW."actorEpoch",'NOTE_REVIEW');
 SELECT * INTO orig FROM public."NativeManualProcedureResult" x
  WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId");
 IF NOT FOUND OR orig."actorUserId"=NEW."actorUserId"
 THEN RAISE EXCEPTION 'An independent exact-scope reviewer is required' USING ERRCODE='42501'; END IF;
 IF NOT public.native_manual_note_submitted(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId",ctx)
 THEN RAISE EXCEPTION 'Review notes require a current submitted result' USING ERRCODE='23514'; END IF;
 IF NEW.field NOT IN ('WORK_PERFORMED','CONCLUSION') OR
  public.native_manual_procedure_text(NEW.excerpt,500,false) IS DISTINCT FROM TRUE OR
  public.native_manual_procedure_text(NEW.body,4000,false) IS DISTINCT FROM TRUE OR
  public.native_manual_note_utf16_length(NEW.excerpt)>500 OR public.native_manual_note_utf16_length(NEW.body)>4000
 THEN RAISE EXCEPTION 'Choose the field, exact excerpt and review note text' USING ERRCODE='22023'; END IF;
 target:=CASE WHEN NEW.field='WORK_PERFORMED' THEN orig."workPerformed" ELSE orig.conclusion END;
 pos:=strpos(target COLLATE "C",NEW.excerpt COLLATE "C");
 IF pos=0 THEN RAISE EXCEPTION 'The excerpt does not occur in the exact result text' USING ERRCODE='23514'; END IF;
 IF (SELECT count(*) FROM public."NativeManualResultNote" v WHERE
  (v."firmId",v."clientId",v."engagementId",v."resultId")=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId"))>=50
 THEN RAISE EXCEPTION 'The exact result reached its retained note limit' USING ERRCODE='23514'; END IF;
 -- PostgreSQL counts Unicode scalars; the original workpaper wire counts UTF-16 code units.
 NEW."startOffset":=public.native_manual_note_utf16_length(left(target,pos-1));
 NEW."resultRevision":=1;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION validate_native_manual_result_note_event() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; orig uuid; reviewer uuid; n bigint;
BEGIN
 IF NEW.kind IS NULL OR NEW.kind NOT IN ('RESPONSE','RESOLVED') OR
  public.native_manual_procedure_text(NEW.body,4000,false) IS DISTINCT FROM TRUE OR public.native_manual_note_utf16_length(NEW.body)>4000
 THEN RAISE EXCEPTION 'Respond to or resolve the note with a bounded message' USING ERRCODE='22023'; END IF;
 ctx:=public.native_manual_procedure_authority(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
    NEW."actorSessionId",NEW."actorEpoch",CASE WHEN NEW.kind='RESPONSE' THEN 'NOTE_RESPOND' ELSE 'NOTE_REVIEW' END);
 SELECT r."actorUserId",a."actorUserId" INTO orig,reviewer
 FROM public."NativeManualResultNote" a JOIN public."NativeManualProcedureResult" r
 ON (r."firmId",r."clientId",r."engagementId",r.id)=(a."firmId",a."clientId",a."engagementId",a."resultId")
 WHERE (a."firmId",a."clientId",a."engagementId",a."resultId",a.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId",NEW."noteId");
 IF NOT FOUND OR NEW."actorUserId" IS DISTINCT FROM (CASE WHEN NEW.kind='RESPONSE' THEN orig ELSE reviewer END) OR orig=reviewer
 THEN RAISE EXCEPTION 'Only the exact preparer or assigned independent reviewer may perform this action' USING ERRCODE='42501'; END IF;
 IF NOT public.native_manual_note_submitted(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."resultId",ctx)
 THEN RAISE EXCEPTION 'Review notes require a current submitted result' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT FROM public."NativeManualResultNoteEvent" x WHERE x."noteId"=NEW."noteId" AND x.kind='RESOLVED')
 THEN RAISE EXCEPTION 'This review note is already resolved' USING ERRCODE='23514'; END IF;
 SELECT coalesce(max(x.ordinal),0) INTO n FROM public."NativeManualResultNoteEvent" x WHERE x."noteId"=NEW."noteId";
 IF n>=100 OR (n>=99 AND NEW.kind='RESPONSE') THEN RAISE EXCEPTION 'The review note thread reached its retained event limit' USING ERRCODE='23514'; END IF;
 NEW.ordinal:=n+1;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION native_manual_note_utf16_length(text),native_manual_note_submitted(uuid,uuid,uuid,uuid,jsonb),validate_native_manual_result_note(),
 validate_native_manual_result_note_event() FROM PUBLIC;
CREATE TRIGGER native_manual_result_note_insert BEFORE INSERT ON "NativeManualResultNote" FOR EACH ROW EXECUTE FUNCTION validate_native_manual_result_note();
CREATE TRIGGER native_manual_result_note_event_insert BEFORE INSERT ON "NativeManualResultNoteEvent" FOR EACH ROW EXECUTE FUNCTION validate_native_manual_result_note_event();
CREATE TRIGGER native_manual_result_note_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualResultNote" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_manual_result_note_event_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualResultNoteEvent" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE OR REPLACE FUNCTION native_manual_result_review_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,rs uuid,why text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; orig public."NativeManualProcedureResult"%ROWTYPE; pb jsonb; ph text; ih text;
BEGIN
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,'RESULT_REVIEW');
 IF r IS NULL OR public.native_manual_procedure_text(why,2000,false) IS DISTINCT FROM TRUE
 THEN RAISE EXCEPTION 'A bounded review rationale is required' USING ERRCODE='22023'; END IF;
 SELECT * INTO orig FROM public."NativeManualProcedureResult" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,rs);
 IF NOT FOUND OR orig."actorUserId"=u THEN RAISE EXCEPTION 'An independent reviewer is required' USING ERRCODE='42501'; END IF;
 IF ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW') OR EXISTS(
  SELECT FROM public."ReviewNote" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x.status='OPEN') OR EXISTS (
  SELECT FROM public."NativeManualResultNote" x WHERE (x."firmId",x."clientId",x."engagementId",x."resultId")=(f,c,g,rs)
    AND NOT EXISTS (SELECT FROM public."NativeManualResultNoteEvent" v WHERE v."noteId"=x.id AND v.kind='RESOLVED'))
 THEN RAISE EXCEPTION 'Native review requires open fieldwork and no open engagement review notes' USING ERRCODE='23514'; END IF;
 pb:=public.native_manual_result_planning_basis(f,c,g);
 ph:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-result.planning.v1',pb));
 IF pb IS NULL OR ph IS DISTINCT FROM orig."planningHash" OR pb IS DISTINCT FROM orig."previewJson"->'planningBasis' OR
  (ctx->'activationId',ctx->'engagementVersion',ctx->'inputGeneration') IS DISTINCT FROM
  (orig."previewJson"->'activationId',orig."previewJson"->'engagementVersion',orig."previewJson"->'inputGeneration')
 THEN RAISE EXCEPTION 'The source result planning basis is no longer current' USING ERRCODE='40001'; END IF;
 ih:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-result.review-intent.v1',f,c,g,u,r,rs,why));
 RETURN orig."previewJson"||jsonb_build_object('kind','REVIEW','state',ctx->'state','resultId',rs,'requestId',r,'rationale',why,
  'intentHash',ih,'reviewBasis',public.native_manual_procedure_hash(jsonb_build_array('audit.manual-result.review-review.v1',
     ctx,u,s,e::text,ih,orig.id,orig."reviewBasis",orig."contentHash",orig."evidenceDigest",ph)));
END $$;
COMMIT;
