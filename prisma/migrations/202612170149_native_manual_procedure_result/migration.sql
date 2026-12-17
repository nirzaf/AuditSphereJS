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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW'
));
CREATE OR REPLACE FUNCTION native_manual_procedure_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,mode text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE allowed_role text; session_created timestamp; ctx jsonb; required text[]; perm text; t timestamp;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR mode IS NULL OR mode NOT IN ('AUTHOR','REVIEW','RESULT_SUBMIT','RESULT_REVIEW')
 THEN RAISE EXCEPTION 'A current locked procedure context is required' USING ERRCODE='23514'; END IF;
 allowed_role:=CASE WHEN mode IN ('AUTHOR','RESULT_SUBMIT') THEN 'PREPARER' ELSE 'APPROVER' END;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."User" WHERE id=u AND active AND role=allowed_role FOR SHARE;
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
 ELSE ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_MANUAL_RESULT_REVIEW'] END;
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
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('firmId',f,'clientId',c,'engagementId',g,'activationId',ctx->'activationId',
  'activationBasis',ctx->'activationBasis','engagementVersion',ctx->'engagementVersion','inputGeneration',ctx->'inputGeneration',
  'state',ctx->'state','intentId',ctx->'intentId','intentUpdated',ctx->'intentUpdated');
END $$;
CREATE TABLE "NativeManualProcedureResult" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "definitionId" uuid NOT NULL, "applicabilityId" uuid NOT NULL REFERENCES "NativeManualProcedureDecision"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "publicationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "NativeManualProcedureDecision"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 "workPerformed" varchar(20000) NOT NULL, conclusion varchar(4000) NOT NULL, "manualEvidence" jsonb NOT NULL,
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT '', "contentHash" char(64) NOT NULL DEFAULT '',
 "planningHash" char(64) NOT NULL DEFAULT '', "evidenceDigest" char(64) NOT NULL DEFAULT '',
 "previewJson" jsonb NOT NULL DEFAULT '{}', "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_manual_result_scope_key UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_manual_result_definition_once UNIQUE("definitionId"),
 CONSTRAINT native_manual_result_request_key UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_manual_result_definition_fkey FOREIGN KEY("firmId","clientId","engagementId","definitionId")
  REFERENCES "NativeManualProcedureDefinition"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("intentHash"~'^[0-9a-f]{64}$' AND "contentHash"~'^[0-9a-f]{64}$' AND "planningHash"~'^[0-9a-f]{64}$' AND "evidenceDigest"~'^[0-9a-f]{64}$')
);
CREATE TABLE "NativeManualProcedureResultReview" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL, "resultId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 rationale varchar(2000) NOT NULL,
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT '', "contentHash" char(64) NOT NULL DEFAULT '',
 "planningHash" char(64) NOT NULL DEFAULT '', "evidenceDigest" char(64) NOT NULL DEFAULT '',
 "previewJson" jsonb NOT NULL DEFAULT '{}', "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_manual_result_review_once UNIQUE("resultId"),
 CONSTRAINT native_manual_result_review_scope_key UNIQUE("firmId","clientId","engagementId","resultId"),
 CONSTRAINT native_manual_result_review_request_key UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_manual_result_review_result_fkey FOREIGN KEY("firmId","clientId","engagementId","resultId")
  REFERENCES "NativeManualProcedureResult"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("intentHash"~'^[0-9a-f]{64}$' AND "contentHash"~'^[0-9a-f]{64}$' AND "planningHash"~'^[0-9a-f]{64}$' AND "evidenceDigest"~'^[0-9a-f]{64}$')
);

-- Replay exactly the persisted scope, approval identities and source lineage. The owning service
-- additionally verifies the same mapping/benchmark/policy against governance/planning-basis.ts.
CREATE FUNCTION native_manual_result_planning_basis(f uuid,c uuid,g uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE a public."MaterialityAssessment"%ROWTYPE; d public."PeriodDataset"%ROWTYPE; src public."PeriodSourceDecision"%ROWTYPE;
 m public."PeriodMapping"%ROWTYPE; r public."PeriodMappingReview"%ROWTYPE; n bigint; balance numeric; stamp jsonb; ag bigint;
BEGIN
 IF EXISTS(SELECT FROM public."TbImport" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x.status='FINALIZED')
 THEN RETURN NULL; END IF;
 SELECT * INTO a FROM public."MaterialityAssessment" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g)
 ORDER BY x."calculatedAt" DESC,x.id DESC LIMIT 1;
 IF a.id IS NULL OR a.status<>'APPROVED' OR a."periodMappingId" IS NULL OR a."roundedFromId" IS NOT NULL
  OR a."approvedBy" IS NULL OR a."approvedAt" IS NULL OR a."calculatedBy"=a."approvedBy" OR a."approvedAt"<a."calculatedAt"
  OR EXISTS(SELECT FROM public."MaterialityInvalidation" x WHERE x."assessmentId"=a.id)
  OR NOT EXISTS(SELECT FROM public."RoleGrant" q WHERE (q."firmId",q."userId",q.capability)=(f,a."approvedBy",'MATERIALITY_APPROVE')
  AND (q."clientId" IS NULL OR q."clientId"=c) AND (q."engagementId" IS NULL OR q."engagementId"=g)
  AND q."grantedAt"<=a."approvedAt" AND (q."revokedAt" IS NULL OR q."revokedAt">=a."approvedAt") AND (q."expiresAt" IS NULL OR q."expiresAt">a."approvedAt"))
 THEN RETURN NULL; END IF;
 SELECT * INTO m FROM public."PeriodMapping" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x.version,x."taxonomyId")=
  (f,c,g,a."periodMappingId",a."mappingVersion",a."taxonomyVersionId");
 IF m.id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO r FROM public."PeriodMappingReview" x WHERE x."mappingId"=m.id;
 IF r."mappingId" IS NULL OR r."reviewedByUserId"=m."createdByUserId" THEN RETURN NULL; END IF;
 SELECT * INTO src FROM public."PeriodSourceDecision" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."datasetId",x."sourceIdentityHash",x.currency)=
  (f,c,g,m."decisionId",a."datasetId",a."datasetDigest",a.currency);
 IF src.id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO d FROM public."PeriodDataset" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."periodId",x.currency,x."normalizedDatasetDigest",x."importState")=
  (f,c,g,src."datasetId",src."periodId",src.currency,src."sourceIdentityHash",'SEALED');
 IF d.id IS NULL OR src."acceptedByUserId"=d."importedByUserId" OR d."rowCount" NOT BETWEEN 1 AND 20000 OR m."allocationCount" NOT BETWEEN 1 AND 5000 OR
  NOT EXISTS(SELECT FROM public."ClientReportingPeriod" p JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(f,c,g)
       WHERE (p."firmId",p."clientId",p.id,p.currency)=(f,c,d."periodId",d.currency) AND p.status IN ('DRAFT','ACTIVE')
       AND e.currency=d.currency AND e."periodStart"::date=p."startDate"::date AND e."periodEnd"::date=p."endDate"::date
       AND (d."bookId" IS NULL OR EXISTS(SELECT FROM public."ClientReportingBook" b
          WHERE (b."firmId",b."clientId",b."periodId",b.id,b.currency)=(f,c,p.id,d."bookId",d.currency)
            AND b.status IN ('DRAFT','ACTIVE') AND upper(b.basis)=upper(p.basis))))
  OR NOT EXISTS(SELECT FROM public."TaxonomyVersion" t WHERE (t."firmId",t.id,t.status)=(f,m."taxonomyId",'APPROVED'))
  OR NOT EXISTS(SELECT FROM public."ClientLedgerChart" t WHERE (t."firmId",t."clientId",t.id,t.status)=(f,c,m."chartId",'APPROVED'))
  OR EXISTS(SELECT FROM public."PeriodSourceDecision" x JOIN public."PeriodDataset" y ON y.id=x."datasetId"
      WHERE (x."firmId",x."clientId",x."engagementId",x."periodId",x.entity,x.currency)=(f,c,g,src."periodId",src.entity,src.currency)
      AND y."bookId" IS NOT DISTINCT FROM d."bookId" AND x.generation>src.generation)
  OR EXISTS(SELECT FROM public."PeriodMapping" x JOIN public."PeriodMappingReview" v ON v."mappingId"=x.id
      WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x.id<>m.id)
 THEN RETURN NULL; END IF;
 SELECT count(*),sum(x.amount) INTO n,balance FROM public."PeriodDatasetRow" x WHERE x."datasetId"=d.id AND (x.entity,x.currency)=(src.entity,d.currency);
 IF n<>d."rowCount" OR balance IS DISTINCT FROM 0::numeric OR
    m."allocationCount"<>(SELECT count(*) FROM public."PeriodMappingAllocation" x WHERE x."mappingId"=m.id)
 THEN RETURN NULL; END IF;
 SELECT x."inputGeneration" + coalesce((SELECT max(q.generation) FROM public."PeriodSourceDecision" q WHERE (q."firmId",q."clientId")=(f,c)),0)
  + coalesce((SELECT max(q.generation) FROM public."ClientLedgerDecision" q WHERE (q."firmId",q."clientId")=(f,c)),0)
  + (SELECT count(*) FROM public."PeriodMappingReview" q JOIN public."PeriodMapping" v ON v.id=q."mappingId" WHERE (v."firmId",v."clientId")=(f,c))
 INTO ag FROM public."Client" x WHERE (x."firmId",x.id)=(f,c);
 IF ag IS NULL OR ag NOT BETWEEN 1 AND 9007199254740991 THEN RETURN NULL; END IF;
 stamp:=jsonb_build_object('assessmentId',a.id,'assessmentInputHash',a."inputHash",'materialityPolicyVersion',a."policyVersion",
  'materialityApproverId',a."approvedBy",'currency',a.currency,'mappingId',m.id,'mappingVersion',m.version,
  'mappingReviewRevision',r."reviewRevision",'mappingReviewerId',r."reviewedByUserId",'taxonomyId',m."taxonomyId",
  'sourceDecisionId',src.id,'sourceDecisionGeneration',src.generation::text,'datasetId',d.id,'datasetRevision',d.revision::text,
  'datasetDigest',d."normalizedDatasetDigest",'periodId',d."periodId",'bookId',d."bookId",'legalEntityKey',src.entity,
  'accountingGeneration',ag::text);
 RETURN stamp;
END $$;

CREATE FUNCTION native_manual_result_submit_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,d uuid,a uuid,wp text,con text,ev jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; orig public."NativeManualProcedureDefinition"%ROWTYPE; app public."NativeManualProcedureDecision"%ROWTYPE;
 pb jsonb; eh text; ph text; intent jsonb; ih text; refs jsonb;
BEGIN
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,'RESULT_SUBMIT');
 IF ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW') THEN
  RAISE EXCEPTION 'Native manual fieldwork is not open' USING ERRCODE='23514'; END IF;
 IF r IS NULL OR public.native_manual_procedure_text(wp,20000,false) IS DISTINCT FROM TRUE OR
   public.native_manual_procedure_text(con,4000,false) IS DISTINCT FROM TRUE OR jsonb_typeof(ev) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'Invalid manual procedure result' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(ev) NOT BETWEEN 1 AND 50 OR octet_length(ev::text)>80000
 THEN RAISE EXCEPTION 'Manual evidence exceeds retained bounds' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(ev) x(v) WHERE jsonb_typeof(x.v)<>'object' OR
   jsonb_typeof(x.v->'reference') IS DISTINCT FROM 'string' OR jsonb_typeof(x.v->'observation') IS DISTINCT FROM 'string')
 THEN RAISE EXCEPTION 'Manual evidence requires a bounded reference and observation' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(ev) x(v) WHERE (x.v-ARRAY['reference','observation'])<>'{}'::jsonb
  OR public.native_manual_procedure_text(x.v->>'reference',500,true) IS DISTINCT FROM TRUE
  OR public.native_manual_procedure_text(x.v->>'observation',4000,false) IS DISTINCT FROM TRUE)
  OR (SELECT count(DISTINCT (x.v->>'reference') COLLATE "C") FROM jsonb_array_elements(ev) x(v))<>jsonb_array_length(ev)
 THEN RAISE EXCEPTION 'Invalid, unrecognized or duplicate manual evidence' USING ERRCODE='22023'; END IF;
 SELECT * INTO orig FROM public."NativeManualProcedureDefinition" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,d);
 IF NOT FOUND THEN RAISE EXCEPTION 'Manual procedure scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO app FROM public."NativeManualProcedureDecision" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."definitionId",x.id,x.kind)=(f,c,g,d,a,'APPLICABLE')
   AND (x."activationId",x."engagementVersion",x."inputGeneration",x."contentHash")=
       (orig."activationId",orig."engagementVersion",orig."inputGeneration",orig."contentHash");
 IF NOT FOUND OR (orig."activationId"::text,orig."engagementVersion"::text,orig."inputGeneration"::text)
  IS DISTINCT FROM (ctx->>'activationId',ctx->>'engagementVersion',ctx->>'inputGeneration')
 THEN RAISE EXCEPTION 'The current approved applicable definition is required' USING ERRCODE='40001'; END IF;
 pb:=public.native_manual_result_planning_basis(f,c,g);
 IF pb IS NULL THEN RAISE EXCEPTION 'Current reviewed balanced reporting basis and approved materiality are required' USING ERRCODE='23514'; END IF;
 ph:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-result.planning.v1',pb));
 eh:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-result.evidence.v1',ev));
 SELECT jsonb_agg(x.v->>'reference' ORDER BY x.n) INTO refs FROM jsonb_array_elements(ev) WITH ORDINALITY x(v,n);
 intent:=jsonb_build_object('definitionId',d,'applicabilityId',a,'workPerformed',wp,'conclusion',con,'manualEvidence',ev);
 ih:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-result.submit-intent.v1',f,c,g,u,r,intent));
 RETURN (ctx-'activationBasis'-'intentId'-'intentUpdated')||intent||jsonb_build_object('kind','SUBMIT','publicationId',app."publicationId",
  'requestId',r,'contentHash',orig."contentHash",'evidenceReferences',refs,'evidenceDigest',eh,'accountingGeneration',pb->'accountingGeneration',
  'planningBasis',pb,'planningHash',ph,'intentHash',ih,'reviewBasis',public.native_manual_procedure_hash(
  jsonb_build_array('audit.manual-result.submit-review.v1',ctx,u,s,e::text,ih,orig."contentHash",app.id,app."publicationId",ph,eh)));
END $$;

CREATE FUNCTION native_manual_result_review_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,rs uuid,why text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; orig public."NativeManualProcedureResult"%ROWTYPE; pb jsonb; ph text; ih text;
BEGIN
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,'RESULT_REVIEW');
 IF r IS NULL OR public.native_manual_procedure_text(why,2000,false) IS DISTINCT FROM TRUE
 THEN RAISE EXCEPTION 'A bounded review rationale is required' USING ERRCODE='22023'; END IF;
 SELECT * INTO orig FROM public."NativeManualProcedureResult" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,rs);
 IF NOT FOUND OR orig."actorUserId"=u THEN RAISE EXCEPTION 'An independent reviewer is required' USING ERRCODE='42501'; END IF;
 IF ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW') OR EXISTS(
  SELECT FROM public."ReviewNote" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g) AND x.status='OPEN')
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

-- Pure currentness predicate for an already-authorized exact-scope caller, not an authority grant.
CREATE FUNCTION native_manual_result_current(f uuid,c uuid,g uuid,rs uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM public."NativeManualProcedureResult" x
 JOIN public."NativeManualProcedureResultReview" v ON (v."firmId",v."clientId",v."engagementId",v."resultId")=(f,c,g,x.id)
 JOIN public."Client" cl ON (cl."firmId",cl.id)=(f,c) AND cl.status='ACTIVE'
 JOIN public."Engagement" en ON (en."firmId",en."clientId",en.id)=(f,c,g)
 JOIN public."EngagementActivation" act ON (act."firmId",act."clientId",act."engagementId")=(f,c,g)
 JOIN public."ClientPortalIntent" i ON (i."firmId",i."clientId",i."activatedEngagementId")=(f,c,g) AND i.state='READY_TO_INVITE'
 WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,rs) AND x."actorUserId"<>v."actorUserId"
 AND (x."planningHash",x."contentHash",x."evidenceDigest")=(v."planningHash",v."contentHash",v."evidenceDigest")
 AND en."serviceRoute"='FinancialStatementAudit' AND en.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL')
 AND (act.id::text,en.version::text,cl."inputGeneration"::text)=(x."previewJson"->>'activationId',x."previewJson"->>'engagementVersion',x."previewJson"->>'inputGeneration')
 AND x."previewJson"->'planningBasis'=public.native_manual_result_planning_basis(f,c,g)
 AND NOT EXISTS(SELECT FROM public."EngagementHold" h WHERE (h."firmId",h."clientId",h."engagementId")=(f,c,g) AND h."releasedAt" IS NULL)
 AND NOT EXISTS(SELECT FROM public."ReviewNote" h WHERE (h."firmId",h."clientId",h."engagementId")=(f,c,g) AND h.status='OPEN'))
$$;

CREATE FUNCTION retain_native_manual_procedure_result() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 IF TG_TABLE_NAME='NativeManualProcedureResult' THEN
  p:=public.native_manual_result_submit_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
      NEW."actorSessionId",NEW."actorEpoch",NEW."requestId",NEW."definitionId",NEW."applicabilityId",NEW."workPerformed",NEW.conclusion,NEW."manualEvidence");
  NEW."publicationId":=(p->>'publicationId')::uuid;
  IF EXISTS(SELECT FROM public."NativeManualProcedureResultReview" x WHERE (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=
     (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId"))
  THEN RAISE EXCEPTION 'Manual result command key already used' USING ERRCODE='23505'; END IF;
 ELSE
  p:=public.native_manual_result_review_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
      NEW."actorSessionId",NEW."actorEpoch",NEW."requestId",NEW."resultId",NEW.rationale);
  IF EXISTS(SELECT FROM public."NativeManualProcedureResult" x WHERE (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=
     (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId"))
  THEN RAISE EXCEPTION 'Manual result command key already used' USING ERRCODE='23505'; END IF;
 END IF;
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis'
 THEN RAISE EXCEPTION 'The exact manual result reviewed intent changed' USING ERRCODE='40001'; END IF;
 NEW."intentHash":=p->>'intentHash';
 NEW."contentHash":=p->>'contentHash';
 NEW."planningHash":=p->>'planningHash';
 NEW."evidenceDigest":=p->>'evidenceDigest';
 NEW."previewJson":=p;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION native_manual_result_planning_basis(uuid,uuid,uuid),
 native_manual_result_submit_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,uuid,text,text,jsonb),
 native_manual_result_review_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text),
 native_manual_result_current(uuid,uuid,uuid,uuid),retain_native_manual_procedure_result() FROM PUBLIC;
CREATE TRIGGER native_manual_result_insert BEFORE INSERT ON "NativeManualProcedureResult" FOR EACH ROW EXECUTE FUNCTION retain_native_manual_procedure_result();
CREATE TRIGGER native_manual_result_review_insert BEFORE INSERT ON "NativeManualProcedureResultReview" FOR EACH ROW EXECUTE FUNCTION retain_native_manual_procedure_result();
CREATE TRIGGER native_manual_result_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualProcedureResult" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_manual_result_review_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualProcedureResultReview" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
