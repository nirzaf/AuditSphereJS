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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW'
));
CREATE OR REPLACE FUNCTION native_manual_procedure_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,mode text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE allowed_role text; session_created timestamp; ctx jsonb; required text[]; perm text; t timestamp;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR mode IS NULL OR mode NOT IN ('AUTHOR','REVIEW','RESULT_SUBMIT','RESULT_REVIEW','GC_PREPARE','GC_REVIEW','GC_STATE')
 THEN RAISE EXCEPTION 'A current locked procedure context is required' USING ERRCODE='23514'; END IF;
 allowed_role:=CASE WHEN mode IN ('AUTHOR','RESULT_SUBMIT','GC_PREPARE') THEN 'PREPARER' WHEN mode='GC_STATE' THEN NULL ELSE 'APPROVER' END;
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
 WHEN mode='GC_PREPARE' OR (mode='GC_STATE' AND allowed_role='PREPARER') THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_GOING_CONCERN_PREPARE']
 WHEN mode='GC_REVIEW' OR (mode='GC_STATE' AND allowed_role='APPROVER') THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_GOING_CONCERN_REVIEW']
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
 IF mode<>'GC_STATE' AND (ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW'))
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('firmId',f,'clientId',c,'engagementId',g,'activationId',ctx->'activationId',
  'activationBasis',ctx->'activationBasis','engagementVersion',ctx->'engagementVersion','inputGeneration',ctx->'inputGeneration',
  'state',ctx->'state','intentId',ctx->'intentId','intentUpdated',ctx->'intentUpdated')
  || CASE WHEN mode LIKE 'GC_%' THEN jsonb_build_object('professionalWorkBlocked',ctx->'professionalWorkBlocked','staffRole',ctx->'staffRole') ELSE '{}'::jsonb END;
END $$;
CREATE TABLE "NativeGoingConcernRevision" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "assessmentId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',"assessmentDate" date NOT NULL,
 revision bigint NOT NULL DEFAULT 0,"expectedRevision" bigint NOT NULL CHECK("expectedRevision">=0),
 action varchar(7) NOT NULL CHECK(action IN ('PREPARE','REVIEW')), fields jsonb,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "requestHash" char(64) NOT NULL CHECK("requestHash"~'^[0-9a-f]{64}$'),
 "resultId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "resultReviewId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "NativeManualProcedureResultReview"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "evidenceIdentityHash" char(64) NOT NULL DEFAULT '',
 "previewJson" jsonb NOT NULL DEFAULT '{}',"resultJson" jsonb NOT NULL DEFAULT '{}',
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_going_concern_exact_revision_key UNIQUE("firmId","clientId","engagementId","assessmentDate",revision),
 CONSTRAINT native_going_concern_request_key UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_going_concern_result_scope_fkey FOREIGN KEY("firmId","clientId","engagementId","resultId")
  REFERENCES "NativeManualProcedureResult"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK(revision="expectedRevision"+1 AND "evidenceIdentityHash"~'^[0-9a-f]{64}$'),
 CHECK((action='REVIEW' AND fields IS NULL) OR (action='PREPARE' AND jsonb_typeof(fields)='object'))
);
CREATE INDEX native_going_concern_assessment_idx ON "NativeGoingConcernRevision"("firmId","clientId","engagementId","assessmentId",revision);

-- Compare exact case-sensitive labels, refusing multiple possible authoritative anchors.
-- This helper is safe only after exact scope auth, with the owning service replaying planningBasis.
CREATE FUNCTION native_going_concern_evidence(f uuid,c uuid,g uuid,refs jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE candidate jsonb; n bigint;
BEGIN
 IF jsonb_typeof(refs) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
 IF jsonb_array_length(refs) NOT BETWEEN 1 AND 100 OR octet_length(refs::text)>20000 THEN RETURN NULL; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(refs) x(v) WHERE jsonb_typeof(x.v)<>'string'
    OR public.native_manual_procedure_text(x.v#>>'{}',2000,true) IS DISTINCT FROM TRUE)
  OR (SELECT count(DISTINCT (x.v COLLATE "C")) FROM jsonb_array_elements_text(refs) x(v))<>jsonb_array_length(refs)
 THEN RETURN NULL; END IF;
 SELECT count(*),(jsonb_agg(z.fact)->0) INTO n,candidate FROM (
  SELECT jsonb_build_object('resultId',x.id,'resultReviewId',v.id,'definitionId',x."definitionId",
    'publicationId',x."publicationId",'applicabilityId',x."applicabilityId",'evidenceDigest',x."evidenceDigest",
    'planningHash',x."planningHash",'planningBasis',x."previewJson"->'planningBasis','reviewBasis',v."reviewBasis",
    'reviewerUserId',v."actorUserId",'evidenceReferences',x."previewJson"->'evidenceReferences') fact
  FROM public."NativeManualProcedureResult" x JOIN public."NativeManualProcedureResultReview" v
    ON (v."firmId",v."clientId",v."engagementId",v."resultId")=(f,c,g,x.id)
  WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g)
   AND EXISTS(SELECT FROM jsonb_array_elements_text(refs) p(ref) WHERE (x."previewJson"->'evidenceReferences') ? p.ref)
   AND public.native_manual_result_current(f,c,g,x.id)
  LIMIT 2
 ) z;
 IF n<>1 OR NOT (candidate->'evidenceReferences') @> refs THEN RETURN NULL; END IF;
 RETURN (candidate-'evidenceReferences')||jsonb_build_object('evidenceIdentityHash',
   public.native_manual_procedure_hash(jsonb_build_array('audit.going-concern.evidence.v1',f,c,g,candidate-'evidenceReferences',refs)));
END $$;

CREATE FUNCTION native_going_concern_state(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,dt date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; last public."NativeGoingConcernRevision"%ROWTYPE; all_heads jsonb; basis text; role text;
   can_prepare boolean; can_review boolean; blocked boolean; has_reviews boolean; proof jsonb; blockers jsonb:='[]'::jsonb;
BEGIN
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,'GC_STATE');
 IF dt IS NULL OR NOT isfinite(dt) OR dt NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
 THEN RAISE EXCEPTION 'Select an exact assessment date' USING ERRCODE='22023'; END IF;
 SELECT * INTO last FROM public."NativeGoingConcernRevision" x WHERE (x."firmId",x."clientId",x."engagementId",x."assessmentDate")=(f,c,g,dt)
 ORDER BY x.revision DESC LIMIT 1;
 SELECT jsonb_agg(y.facts ORDER BY y.dt) INTO all_heads FROM (
  SELECT DISTINCT ON (x."assessmentDate") x."assessmentDate" dt,
   jsonb_build_array(x."assessmentDate",x."assessmentId",x.revision::text,x."requestHash") facts
  FROM public."NativeGoingConcernRevision" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g)
  ORDER BY x."assessmentDate",x.revision DESC LIMIT 101
 ) y;
 IF jsonb_array_length(all_heads)>100 THEN RAISE EXCEPTION 'Narrow the assessment register' USING ERRCODE='23514'; END IF;
 IF last.id IS NOT NULL THEN proof:=public.native_going_concern_evidence(f,c,g,last."resultJson"->'evidenceReferences'); END IF;
 blocked:=ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW');
 role:=ctx->>'staffRole';
 can_prepare:=NOT blocked AND role='PREPARER' AND (last.id IS NULL OR last."resultJson"->>'recordedByUserId'=u::text)
   AND public.native_audit_finding_granted(f,c,g,u,'FIELDWORK_WRITE')
   AND public.native_audit_finding_granted(f,c,g,u,'NATIVE_GOING_CONCERN_PREPARE');
 has_reviews:=last.id IS NOT NULL AND last."resultJson"->>'reviewedByUserId' IS NOT NULL;
 can_review:=NOT blocked AND role='APPROVER' AND last.id IS NOT NULL AND NOT has_reviews
  AND last."resultJson"->>'recordedByUserId'<>u::text AND last."resultJson"->>'conclusion' NOT IN ('NOT_ASSESSED','INADEQUATE_DISCLOSURE')
  AND proof IS NOT NULL AND proof->>'evidenceIdentityHash'=last."evidenceIdentityHash"
  AND public.native_audit_finding_granted(f,c,g,u,'FIELDWORK_WRITE')
  AND public.native_audit_finding_granted(f,c,g,u,'REVIEW_RESOLVE')
  AND public.native_audit_finding_granted(f,c,g,u,'NATIVE_GOING_CONCERN_REVIEW');
 IF blocked THEN blockers:=blockers||jsonb_build_array('Professional work is blocked on this engagement.'); END IF;
 IF last.id IS NOT NULL THEN
  IF last."resultJson"->>'recordedByUserId'=u::text THEN blockers:=blockers||jsonb_build_array('The preparer cannot independently review this assessment.');
  ELSE blockers:=blockers||jsonb_build_array('Only the recording auditor may revise this assessment.'); END IF;
  IF has_reviews THEN blockers:=blockers||jsonb_build_array('A reviewed assessment must be revised against a new current basis.'); END IF;
  IF last."resultJson"->>'conclusion' IN ('NOT_ASSESSED','INADEQUATE_DISCLOSURE') THEN
   blockers:=blockers||jsonb_build_array('An assessed and adequately disclosed conclusion is required before independent review.'); END IF;
  IF proof IS NULL OR proof->>'evidenceIdentityHash' IS DISTINCT FROM last."evidenceIdentityHash"
  THEN blockers:=blockers||jsonb_build_array('Current independently reviewed supplemental evidence is required.'); END IF;
 END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('audit.going-concern.state.v1',ctx,u,s,e::text,dt,
   coalesce(all_heads,'[]'::jsonb),coalesce(last.revision,0)::text,proof->>'evidenceIdentityHash',can_prepare,can_review,blockers));
 RETURN jsonb_build_object('nativeReviewedManualEvidenceOnly',true,'engagementId',g,'clientId',c,'assessmentDate',dt,
  'expectedRevision',coalesce(last.revision,0)::text,'reviewBasis',basis,'record',last."resultJson",
  'canPrepare',can_prepare,'canReview',can_review,'blockers',blockers);
END $$;

CREATE FUNCTION native_going_concern_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,dt date,a text,aid uuid,expected bigint,basis text,fields jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE state jsonb; ctx jsonb; rec jsonb; refs jsonb; proof jsonb; dh text; summary text; proceed boolean;
 blockers jsonb; covered date;
BEGIN
 IF r IS NULL OR expected IS NULL OR expected<0 OR expected=9223372036854775807 OR basis IS NULL OR basis!~'^[0-9a-f]{64}$'
   OR a IS NULL OR a NOT IN ('PREPARE','REVIEW')
 THEN RAISE EXCEPTION 'Provide the exact going-concern command' USING ERRCODE='22023'; END IF;
 state:=public.native_going_concern_state(f,c,g,u,s,e,dt);
 IF basis IS DISTINCT FROM state->>'reviewBasis' OR expected::text IS DISTINCT FROM state->>'expectedRevision'
 THEN RAISE EXCEPTION 'The going-concern basis changed' USING ERRCODE='40001'; END IF;
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,CASE WHEN a='PREPARE' THEN 'GC_PREPARE' ELSE 'GC_REVIEW' END);
 rec:=state->'record';
 IF a='PREPARE' THEN
  IF aid IS NOT NULL OR jsonb_typeof(fields) IS DISTINCT FROM 'object' OR NOT fields ?& ARRAY['procedureId','assessmentDate','periodCoveredTo',
    'forecastReviewOutcome','materialUncertaintyIdentified','disclosureAdequate','currency','rationale','evidenceReferences']
   OR (fields-ARRAY['procedureId','assessmentDate','periodCoveredTo','forecastReviewOutcome','materialUncertaintyIdentified',
    'disclosureAdequate','currency','rationale','evidenceReferences'])<>'{}'::jsonb OR fields->'procedureId' IS DISTINCT FROM 'null'::jsonb
   OR fields->>'assessmentDate' IS DISTINCT FROM dt::text OR jsonb_typeof(fields->'periodCoveredTo') IS DISTINCT FROM 'string'
   OR (fields->>'periodCoveredTo')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   OR jsonb_typeof(fields->'forecastReviewOutcome') IS DISTINCT FROM 'string' OR jsonb_typeof(fields->'rationale') IS DISTINCT FROM 'string'
   OR jsonb_typeof(fields->'materialUncertaintyIdentified') IS DISTINCT FROM 'boolean' OR jsonb_typeof(fields->'disclosureAdequate') IS DISTINCT FROM 'boolean'
   OR public.native_manual_procedure_text(fields->>'forecastReviewOutcome',4000,false) IS DISTINCT FROM TRUE
   OR public.native_manual_procedure_text(fields->>'rationale',4000,false) IS DISTINCT FROM TRUE
   OR NOT EXISTS(SELECT FROM public."Engagement" v WHERE (v."firmId",v."clientId",v.id,v.currency::text)=(f,c,g,fields->>'currency'))
  THEN RAISE EXCEPTION 'Provide bounded assessment inputs in the engagement currency' USING ERRCODE='22023'; END IF;
  covered:=(fields->>'periodCoveredTo')::date;
  IF covered<dt OR covered::text IS DISTINCT FROM fields->>'periodCoveredTo'
  THEN RAISE EXCEPTION 'Invalid assessment coverage date' USING ERRCODE='22023'; END IF;
  IF rec->>'recordedByUserId' IS NOT NULL AND rec->>'recordedByUserId'<>u::text
  THEN RAISE EXCEPTION 'Only the recording auditor may revise assessment' USING ERRCODE='42501'; END IF;
  refs:=fields->'evidenceReferences'; proceed:=(state->>'canPrepare')::boolean;
  summary:='Prepare the assessment dated '||dt::text||', covering through '||covered::text||'.';
 ELSE
  IF fields IS NOT NULL OR aid IS NULL OR aid::text IS DISTINCT FROM rec->>'id'
  THEN RAISE EXCEPTION 'Exact current assessment required' USING ERRCODE='42501'; END IF;
  IF rec->>'recordedByUserId'=u::text THEN RAISE EXCEPTION 'Independent reviewer required' USING ERRCODE='42501'; END IF;
  refs:=rec->'evidenceReferences'; proceed:=(state->>'canReview')::boolean;
  summary:='Independently review this exact going-concern revision.';
 END IF;
 proof:=public.native_going_concern_evidence(f,c,g,refs);
 IF proof IS NULL THEN RAISE EXCEPTION 'Exact current independently reviewed supplemental evidence is required' USING ERRCODE='23514'; END IF;
 blockers:=CASE WHEN proceed THEN '[]'::jsonb ELSE state->'blockers' END;
 dh:=public.native_manual_procedure_hash(jsonb_build_array('audit.going-concern.command.v1',ctx,u,s,e::text,r,dt,
  a,aid,expected::text,basis,fields,proof->>'evidenceIdentityHash'));
 RETURN jsonb_build_object('requestId',r,'action',a,'requestHash',dh,'reviewBasis',basis,'expectedRevision',expected::text,
  'canProceed',proceed,'blockers',blockers,'currentRecord',rec,'summary',summary);
END $$;

CREATE FUNCTION retain_native_going_concern() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; rec jsonb; proof jsonb; aid uuid; ts timestamptz; conclusion text;
BEGIN
 p:=public.native_going_concern_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
   NEW."actorSessionId",NEW."actorEpoch",NEW."requestId",NEW."assessmentDate",NEW.action,
   CASE WHEN NEW.action='REVIEW' THEN NEW."assessmentId" ELSE NULL END,NEW."expectedRevision",NEW."reviewBasis",NEW.fields);
 IF NOT NEW.reviewed OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
 THEN RAISE EXCEPTION 'The exact evidence review changed' USING ERRCODE='40001'; END IF;
 IF p->'canProceed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Going-concern action blocked' USING ERRCODE='23514'; END IF;
 rec:=p->'currentRecord'; ts:=clock_timestamp();
 IF NEW.action='PREPARE' THEN
  IF rec->>'id' IS NULL AND (SELECT count(DISTINCT v."assessmentDate") FROM public."NativeGoingConcernRevision" v
      WHERE (v."firmId",v."clientId",v."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId"))>=100
  THEN RAISE EXCEPTION 'The native assessment register is full' USING ERRCODE='23514'; END IF;
  aid:=CASE WHEN rec->>'id' IS NOT NULL THEN (rec->>'id')::uuid ELSE gen_random_uuid() END;
  proof:=public.native_going_concern_evidence(NEW."firmId",NEW."clientId",NEW."engagementId",NEW.fields->'evidenceReferences');
  conclusion:=CASE WHEN NEW.fields->'materialUncertaintyIdentified'='false'::jsonb THEN 'NO_MATERIAL_UNCERTAINTY'
    WHEN NEW.fields->'disclosureAdequate'='true'::jsonb THEN 'MATERIAL_UNCERTAINTY_DISCLOSED' ELSE 'INADEQUATE_DISCLOSURE' END;
  rec:=NEW.fields||jsonb_build_object('id',aid,'clientId',NEW."clientId",'engagementId',NEW."engagementId",
    'conclusion',conclusion,'recordedByUserId',NEW."actorUserId",'recordedAt',to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'reviewedByUserId',NULL,'reviewedAt',NULL,'reviewedRevision',NULL);
 ELSE
  aid:=(rec->>'id')::uuid;
  proof:=public.native_going_concern_evidence(NEW."firmId",NEW."clientId",NEW."engagementId",rec->'evidenceReferences');
  rec:=rec||jsonb_build_object('reviewedByUserId',NEW."actorUserId",'reviewedAt',to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
     'reviewedRevision',NEW."expectedRevision"::text);
 END IF;
 IF proof IS NULL THEN RAISE EXCEPTION 'Supplemental evidence changed while saving' USING ERRCODE='40001'; END IF;
 NEW."assessmentId":=aid; NEW.revision:=NEW."expectedRevision"+1;
 NEW."resultId":=(proof->>'resultId')::uuid; NEW."resultReviewId":=(proof->>'resultReviewId')::uuid;
 NEW."evidenceIdentityHash":=proof->>'evidenceIdentityHash';
 NEW."previewJson":=p; NEW."resultJson":=rec||jsonb_build_object('revision',NEW.revision::text); NEW."createdAt":=ts;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION native_going_concern_evidence(uuid,uuid,uuid,jsonb),
 native_going_concern_state(uuid,uuid,uuid,uuid,uuid,bigint,date),
 native_going_concern_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,date,text,uuid,bigint,text,jsonb),
 retain_native_going_concern() FROM PUBLIC;
CREATE TRIGGER native_going_concern_insert BEFORE INSERT ON "NativeGoingConcernRevision" FOR EACH ROW EXECUTE FUNCTION retain_native_going_concern();
CREATE TRIGGER native_going_concern_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeGoingConcernRevision"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
