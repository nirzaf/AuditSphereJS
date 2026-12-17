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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW','NATIVE_MANAGEMENT_LETTER_PREPARE','NATIVE_MANAGEMENT_LETTER_SHARE','NATIVE_REPRESENTATION_PREPARE','NATIVE_REPRESENTATION_DISCLOSE','NATIVE_REPRESENTATION_SCAN_VERIFY','NATIVE_BANK_SCHEDULE_PREPARE','NATIVE_BANK_SCHEDULE_REVIEW','NATIVE_GL_CUTOFF_PREPARE','NATIVE_GL_CUTOFF_REVIEW'
));

CREATE FUNCTION native_gl_cutoff_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,a text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE role_name text; t timestamp; created timestamp; required text[]; perm text; ctx jsonb; actor_grade jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR a IS NULL OR a NOT IN ('PREPARE_SCHEDULE','APPROVE_SCHEDULE','SAMPLE','REVIEW_SELECTION','RECORD_CUTOFF')
 THEN RAISE EXCEPTION 'A locked posted GL cut-off command is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 SELECT usr.role INTO role_name FROM public."User" usr WHERE usr.id=u AND usr.active
   AND usr.role=CASE WHEN a IN ('PREPARE_SCHEDULE','SAMPLE','RECORD_CUTOFF') THEN 'PREPARER' ELSE 'APPROVER' END FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule actor denied' USING ERRCODE='42501'; END IF;
 SELECT ss."createdAt" INTO created FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u)
    AND ss."revokedAt" IS NULL AND ss."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND created<x."revokedBefore")
 THEN RAISE EXCEPTION 'Schedule session unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,role_name) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule seat denied' USING ERRCODE='42501'; END IF;
 IF e IS DISTINCT FROM (SELECT coalesce(floor(extract(epoch FROM (max(x."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint,0)
 FROM public."IdentitySessionRevocation" x WHERE x."userId"=u) THEN RAISE EXCEPTION 'Schedule epoch changed' USING ERRCODE='42501'; END IF;
 IF role_name='APPROVER' THEN
  actor_grade:=public.native_difference_grade_locked(f,c,g,u);
  IF actor_grade IS NULL OR (actor_grade->>'rank')::int<3 THEN RAISE EXCEPTION 'Current independent Manager grade required' USING ERRCODE='42501'; END IF;
 END IF;
 required:=CASE WHEN a IN ('PREPARE_SCHEDULE','SAMPLE','RECORD_CUTOFF') THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_GL_CUTOFF_PREPARE']
 ELSE ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_GL_CUTOFF_REVIEW'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g)
    AND (perm NOT IN ('NATIVE_GL_CUTOFF_PREPARE','NATIVE_GL_CUTOFF_REVIEW') OR (x."clientId",x."engagementId")=(c,g))
    AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t)
    ORDER BY x.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Schedule action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 ctx:=public.native_audit_finding_context(f,c,g,u,e);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb
   OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
   OR (ctx->>'inputGeneration')::bigint<=0
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN (ctx-'responseBlockers'-'designationBlockers')||jsonb_build_object('actorGrade',actor_grade);
END $$;


CREATE FUNCTION native_gl_cutoff_population(f uuid,c uuid,g uuid,p uuid,a text,d date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE gl record; planning jsonb; acc record; pr record; lines jsonb; n int; bad int; total numeric; all_bad int; result jsonb;
BEGIN
 IF a IS NULL OR a!~'^[A-Za-z0-9_.-]{1,32}$' OR d IS NULL THEN RETURN NULL; END IF;
 SELECT q."startDate",q."endDate",q.revision,
 (x."inputGeneration"+coalesce((SELECT max(t.generation) FROM public."PeriodSourceDecision" t WHERE (t."firmId",t."clientId")=(f,c)),0)
  +coalesce((SELECT max(t.generation) FROM public."ClientLedgerDecision" t WHERE (t."firmId",t."clientId")=(f,c)),0)
  +(SELECT count(*) FROM public."PeriodMappingReview" r JOIN public."PeriodMapping" m ON m.id=r."mappingId" WHERE (m."firmId",m."clientId")=(f,c))) AS "inputGeneration",
 e.version AS "engagementVersion",ap."profileId" AS "accountingProfileId",ap.revision AS "accountingProfileRevision"
 INTO pr FROM public."ClientReportingPeriod" q JOIN public."Client" x ON (x."firmId",x.id)=(f,c)
 JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(f,c,g)
 JOIN LATERAL (
  SELECT z."profileId",z.revision,z."sourceMode",z.currency FROM public."AccountingProfileRevision" z
  WHERE (z."firmId",z."clientId")=(f,c) ORDER BY z.revision DESC LIMIT 1
 ) ap ON true
 WHERE (q."firmId",q."clientId",q.id,q."endDate")=(f,c,p,d)
  AND ap."sourceMode"='EXTERNAL_SOURCE' AND ap.currency='QAR'
  AND e."periodEnd"=d AND e."periodStart"=q."startDate" AND q.currency='QAR' AND q.status IN ('DRAFT','ACTIVE')
  AND NOT EXISTS(SELECT FROM public."ClientReportingBook" b WHERE (b."firmId",b."clientId",b."periodId")=(f,c,p));
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT b.id,b."chartId",b."rawFileSha256",b."normalizedDatasetDigest",b."reviewRevision",b."rowCount",b."importedByUserId",
  t.id AS "decisionId",t.generation,t."acceptedByUserId",t."sourceIdentityHash"
 INTO gl FROM (SELECT * FROM public."ClientLedgerDecision" t WHERE (t."firmId",t."clientId",t."engagementId",t."periodId")=(f,c,g,p)
   ORDER BY t.generation DESC LIMIT 1)t
 JOIN public."ClientLedgerBatch" b ON (b."firmId",b."clientId",b."engagementId",b."periodId",b.id)=(f,c,g,p,t."batchId")
 WHERE b."bookId" IS NULL AND b."importState"='SEALED' AND (b.currency,b.entity)=('QAR','HQ')
  AND b."importedByUserId"<>t."acceptedByUserId" AND b."normalizedDatasetDigest"=t."sourceIdentityHash"
  AND t."reviewRevision"~'^[0-9a-f]{64}$' AND b."rawFileSha256"~'^[0-9a-f]{64}$'
  AND b."rowCount" BETWEEN 1 AND 10000;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT x.id,x."accountName",x."stableIdentity",ch.version INTO acc
 FROM public."ClientLedgerAccount" x JOIN public."ClientLedgerChart" ch ON (ch."firmId",ch."clientId",ch.id)=(f,c,x."chartId")
 WHERE (x."firmId",x."clientId",x."chartId",x."accountCode")=(f,c,gl."chartId",a) AND x.status='ACTIVE' AND x."isPosting"
  AND ch.status='APPROVED' AND ch."effectiveFrom"<=d AND (ch."effectiveTo" IS NULL OR ch."effectiveTo">=d)
  AND (SELECT count(*) FROM public."ClientLedgerAccount" u WHERE (u."firmId",u."clientId",u."chartId",u."accountCode")=(f,c,gl."chartId",a))=1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 planning:=public.native_manual_result_planning_basis(f,c,g);
 IF planning IS NULL OR planning->>'periodId' IS DISTINCT FROM p::text OR planning->>'bookId' IS NOT NULL
 OR planning->>'currency' IS DISTINCT FROM 'QAR' OR planning->>'legalEntityKey' IS DISTINCT FROM 'HQ'
 OR planning->>'accountingGeneration' IS DISTINCT FROM pr."inputGeneration"::text
 OR NOT EXISTS(SELECT FROM public."PeriodMapping" m WHERE
  (m."firmId",m."clientId",m."engagementId",m.id,m."chartId")=(f,c,g,(planning->>'mappingId')::uuid,gl."chartId"))
 THEN RETURN NULL; END IF;
 SELECT count(*)::int,count(*) FILTER(WHERE j."postingDate"<pr."startDate" OR j."postingDate">d
     OR j."documentDate" IS NULL OR l."originalCurrency"<>'QAR' OR l.debit<0 OR l.credit<0 OR ((l.debit=0)=(l.credit=0))
     OR l."functionalAmount"<>l.debit-l.credit OR length(l."stableLineId") NOT BETWEEN 1 AND 200
     OR length(j."documentNumber") NOT BETWEEN 1 AND 200),sum(l.debit-l.credit),
   jsonb_agg(jsonb_build_object('sourceRowId',l.id,'journalId',j.id,'stableRowId',l."stableLineId",
      'postingDate',j."postingDate"::text,'documentDate',j."documentDate"::text,
      'evidenceReference','sealed-local-gl:'||gl."decisionId"::text||':'||l.id::text||':'||gl."normalizedDatasetDigest",
      'signedAmount',(l.debit-l.credit)::numeric(28,6)::text) ORDER BY j."postingDate",l.id)
 INTO n,bad,total,lines FROM public."ClientLedgerLine" l JOIN public."ClientLedgerJournal" j ON (j."batchId",j.id)=(l."batchId",l."journalId")
 WHERE (l."batchId",l."accountCode")=(gl.id,a);
 SELECT CASE WHEN count(*)=gl."rowCount" THEN 0 ELSE 1 END INTO all_bad FROM public."ClientLedgerLine" l WHERE l."batchId"=gl.id;
 IF n NOT BETWEEN 1 AND 500 OR bad<>0 OR all_bad<>0 OR abs(total)>9999999999999.999999  THEN RETURN NULL; END IF;
 result:=jsonb_build_object('ledgerBatchId',gl.id,'ledgerDecisionId',gl."decisionId",'ledgerGeneration',gl.generation::text,
  'ledgerNormalizedDigest',gl."normalizedDatasetDigest",'ledgerRawSha256',gl."rawFileSha256",'ledgerReviewer',gl."acceptedByUserId",
  'planning',planning,'chartId',gl."chartId",
  'chartVersion',acc.version,'accountId',acc.id,'accountCode',a,'accountName',acc."accountName",'accountIdentity',acc."stableIdentity",
  'periodId',p,'periodStart',pr."startDate"::text,'asOfDate',d::text,'periodRevision',pr.revision::text,
  'engagementVersion',pr."engagementVersion",'inputGeneration',pr."inputGeneration"::text,'entity','HQ','currency','QAR',
  'accountingProfileId',pr."accountingProfileId",'accountingProfileRevision',pr."accountingProfileRevision"::text,
  'signedControlTotal',total::numeric(28,6)::text,'retainedLineCount',n,'rows',lines);
 RETURN result||jsonb_build_object('sourceDigest',public.native_manual_procedure_hash(result));
END $$;



CREATE TABLE "NativeGlCutOffEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"activationId" uuid NOT NULL,
 "scheduleId" uuid NOT NULL,"selectionId" uuid,"selectionItemId" uuid,"procedureId" uuid,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 action varchar(20) NOT NULL CHECK(action IN ('PREPARE_SCHEDULE','APPROVE_SCHEDULE','SAMPLE','REVIEW_SELECTION','RECORD_CUTOFF')),
 fields jsonb NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 "sourceDigest" char(64) NOT NULL,"proofJson" jsonb NOT NULL,"receiptJson" jsonb NOT NULL,"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_gl_cutoff_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_gl_cutoff_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_gl_cutoff_schedule FOREIGN KEY("firmId","clientId","engagementId","scheduleId")
  REFERENCES "NativeGlCutOffEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_gl_cutoff_selection FOREIGN KEY("firmId","clientId","engagementId","selectionId")
  REFERENCES "NativeGlCutOffEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_gl_cutoff_procedure FOREIGN KEY("firmId","clientId","engagementId","procedureId")
  REFERENCES "NativeManualProcedureDefinition"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_gl_cutoff_activation FOREIGN KEY("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("sourceDigest"~'^[a-f0-9]{64}$' AND "reviewBasis"~'^[a-f0-9]{64}$' AND "requestHash"~'^[a-f0-9]{64}$'),
 CHECK(("selectionId" IS NOT NULL)=(action IN('SAMPLE','REVIEW_SELECTION','RECORD_CUTOFF')) AND
       ("procedureId" IS NOT NULL)=("selectionId" IS NOT NULL) AND ("selectionItemId" IS NOT NULL)=(action='RECORD_CUTOFF'))
);
CREATE UNIQUE INDEX native_gl_cutoff_prepare_once ON "NativeGlCutOffEvent"("firmId","clientId","engagementId","sourceDigest") WHERE action='PREPARE_SCHEDULE';
CREATE UNIQUE INDEX native_gl_cutoff_approve_once ON "NativeGlCutOffEvent"("scheduleId") WHERE action='APPROVE_SCHEDULE';
CREATE UNIQUE INDEX native_gl_cutoff_sample_once ON "NativeGlCutOffEvent"("scheduleId","procedureId") WHERE action='SAMPLE';
CREATE UNIQUE INDEX native_gl_cutoff_review_once ON "NativeGlCutOffEvent"("selectionId") WHERE action='REVIEW_SELECTION';
CREATE UNIQUE INDEX native_gl_cutoff_test_once ON "NativeGlCutOffEvent"("selectionItemId") WHERE action='RECORD_CUTOFF';
CREATE INDEX native_gl_cutoff_scope_read ON "NativeGlCutOffEvent"("firmId","clientId","engagementId",action,"createdAt",id);
CREATE TABLE "NativeGlCutOffSampleItem" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"selectionId" uuid NOT NULL,
 "sourceRowId" uuid NOT NULL REFERENCES "ClientLedgerLine"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,ordinal integer NOT NULL,
 "sourceSnapshot" jsonb NOT NULL,CONSTRAINT native_gl_cutoff_item_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_gl_cutoff_item_selection FOREIGN KEY("firmId","clientId","engagementId","selectionId")
  REFERENCES "NativeGlCutOffEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_gl_cutoff_item_ordinal UNIQUE("selectionId",ordinal),
 CONSTRAINT native_gl_cutoff_item_source UNIQUE("selectionId","sourceRowId"),CHECK(ordinal BETWEEN 1 AND 500)
);
ALTER TABLE "NativeGlCutOffEvent" ADD CONSTRAINT native_gl_cutoff_event_item FOREIGN KEY("firmId","clientId","engagementId","selectionItemId")
 REFERENCES "NativeGlCutOffSampleItem"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE FUNCTION native_gl_cutoff_flags() RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT '{"nativeGlCutOffOnly":true,"documentArtifactVerified":false,"shippingEvidenceAvailable":false,"balancesReconciled":false,"cutOffClearanceAvailable":false}'::jsonb
$$;


CREATE FUNCTION native_gl_cutoff_schedule(f uuid,c uuid,g uuid,k uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE x public."NativeGlCutOffEvent"%ROWTYPE; p jsonb; rv record;
BEGIN
 SELECT * INTO x FROM public."NativeGlCutOffEvent" z WHERE (z."firmId",z."clientId",z."engagementId",z.id,z.action)=(f,c,g,k,'PREPARE_SCHEDULE');
 IF NOT FOUND THEN RETURN NULL; END IF;
 p:=public.native_gl_cutoff_population(f,c,g,(x.fields->>'periodId')::uuid,x.fields->>'accountCode',(x.fields->>'asOfDate')::date);
 IF p IS NULL OR x."proofJson"->'source' IS DISTINCT FROM p OR p->>'sourceDigest' IS DISTINCT FROM x."sourceDigest" THEN RETURN NULL; END IF;
 SELECT id,"actorUserId","requestHash" INTO rv FROM public."NativeGlCutOffEvent" q
 WHERE (q."firmId",q."clientId",q."engagementId",q."scheduleId",q.action,q."sourceDigest")=(f,c,g,k,'APPROVE_SCHEDULE',x."sourceDigest")
  AND q."actorUserId"<>x."actorUserId" AND q."proofJson"->'source'=p;
 RETURN jsonb_build_object('scheduleId',k,'status',CASE WHEN rv.id IS NULL THEN 'DRAFT' ELSE 'APPROVED' END,'sourceDigest',p->'sourceDigest',
  'periodId',p->'periodId','accountCode',p->'accountCode','asOfDate',p->'asOfDate','currency','QAR',
  'populationCount',p->'retainedLineCount','rows',p->'rows','__source',p,'__makerId',x."actorUserId",
  '__reviewId',rv.id,'__reviewHash',rv."requestHash",'__activationId',x."activationId");
END $$;

CREATE FUNCTION native_gl_cutoff_selection(f uuid,c uuid,g uuid,k uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE x public."NativeGlCutOffEvent"%ROWTYPE; s jsonb; d jsonb; selection_outcome jsonb; actual_items jsonb; chosen jsonb; rv record;
BEGIN
 SELECT * INTO x FROM public."NativeGlCutOffEvent" z WHERE (z."firmId",z."clientId",z."engagementId",z.id,z.action)=(f,c,g,k,'SAMPLE');
 IF NOT FOUND THEN RETURN NULL; END IF;
 s:=public.native_gl_cutoff_schedule(f,c,g,x."scheduleId");
 d:=public.native_tb_schedule_procedure(f,c,g,x."activationId",x."procedureId");
 IF s IS NULL OR s->>'status'<>'APPROVED' OR d IS NULL OR d IS DISTINCT FROM x."proofJson"->'procedure'
  OR s->>'sourceDigest' IS DISTINCT FROM x."sourceDigest" OR s->'__reviewId' IS DISTINCT FROM x."proofJson"->'scheduleReviewId'
  OR s->'__reviewHash' IS DISTINCT FROM x."proofJson"->'scheduleReviewHash' THEN RETURN NULL; END IF;
 selection_outcome:=public.native_tb_schedule_outcome(s->'__source',(x.fields->>'keyItemThreshold')::numeric);
 IF selection_outcome IS NULL OR selection_outcome IS DISTINCT FROM x."proofJson"->'outcome' THEN RETURN NULL; END IF;
 SELECT jsonb_agg(v||jsonb_build_object('absoluteAmount',picked->'absoluteAmount','cumulativeAbsoluteAmount',picked->'cumulativeAbsoluteAmount',
     'inclusionReason',picked->'inclusionReason') ORDER BY ord)
 INTO chosen FROM jsonb_array_elements(selection_outcome->'items') WITH ORDINALITY a(picked,ord)
 JOIN jsonb_array_elements(s->'rows') z(v) ON z.v->>'sourceRowId'=a.picked->>'sourceRowId';
 SELECT jsonb_agg(i."sourceSnapshot" ORDER BY i.ordinal) INTO actual_items FROM public."NativeGlCutOffSampleItem" i
 WHERE (i."firmId",i."clientId",i."engagementId",i."selectionId")=(f,c,g,k);
 IF chosen IS NULL OR chosen IS DISTINCT FROM x."proofJson"->'selectedRows' OR actual_items IS DISTINCT FROM chosen THEN RETURN NULL; END IF;
 SELECT id,"actorUserId","requestHash" INTO rv FROM public."NativeGlCutOffEvent" y
 WHERE (y."firmId",y."clientId",y."engagementId",y."selectionId",y.action,y."sourceDigest")=(f,c,g,k,'REVIEW_SELECTION',x."sourceDigest")
  AND y."actorUserId"<>x."actorUserId" AND y."proofJson"->'sampleReceiptId'=to_jsonb(x.id);
 SELECT jsonb_agg(i."sourceSnapshot"||jsonb_build_object('selectionItemId',i.id,'periodEndDate',s->'asOfDate',
   'transactionDate',i."sourceSnapshot"->'postingDate','evidenceReferences',jsonb_build_array(i."sourceSnapshot"->'evidenceReference'),
   'cutOff',cert."receiptJson"->'cutOff') ORDER BY i.ordinal)
 INTO chosen FROM public."NativeGlCutOffSampleItem" i LEFT JOIN public."NativeGlCutOffEvent" cert ON
   (cert."firmId",cert."clientId",cert."engagementId",cert."selectionItemId",cert.action,cert."sourceDigest")=(f,c,g,i.id,'RECORD_CUTOFF',x."sourceDigest")
 WHERE (i."firmId",i."clientId",i."engagementId",i."selectionId")=(f,c,g,k);
 RETURN jsonb_build_object('selectionId',k,'scheduleId',x."scheduleId",'procedureId',x."procedureId",
   'status',CASE WHEN rv.id IS NULL THEN 'SUBMITTED' ELSE 'REVIEWED' END,'sourceDigest',x."sourceDigest",
   'selectedCount',selection_outcome->'selectedCount','populationCount',selection_outcome->'populationCount',
   'selectedSignedTotal',selection_outcome->'selectedSignedTotal','selectedAbsoluteTotal',selection_outcome->'selectedAbsoluteTotal',
   'coveragePercent',selection_outcome->'coveragePercent','items',chosen,'__makerId',x."actorUserId",'__reviewId',rv.id,
   '__reviewHash',rv."requestHash",'__activationId',x."activationId",'__procedure',d,'__sampleHash',x."requestHash");
END $$;

CREATE FUNCTION native_gl_cutoff_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,v jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; p jsonb; d jsonb; sched jsonb; sel jsonb; chosen jsonb; result jsonb; item jsonb; detail jsonb; opt jsonb;
 detail_id uuid; sched_id uuid; sel_id uuid; proc uuid; act uuid; keys text[]; t text; basis text; h text; signer_proof jsonb;
 uid_pattern text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
BEGIN
 IF a IS NULL OR a NOT IN ('PREPARE_SCHEDULE','APPROVE_SCHEDULE','SAMPLE','REVIEW_SELECTION','RECORD_CUTOFF') OR r IS NULL
  OR r='00000000-0000-0000-0000-000000000000' OR jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>26000
 THEN RAISE EXCEPTION 'Invalid GL cut-off command' USING ERRCODE='22023'; END IF;
 ctx:=public.native_gl_cutoff_authority(f,c,g,u,s,e,a); act:=(ctx->>'activationId')::uuid;
 keys:=CASE a WHEN 'PREPARE_SCHEDULE' THEN ARRAY['periodId','accountCode','asOfDate']
 WHEN 'APPROVE_SCHEDULE' THEN ARRAY['scheduleId','conclusion'] WHEN 'SAMPLE' THEN ARRAY['scheduleId','procedureId','keyItemThreshold','rationale']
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


CREATE FUNCTION native_gl_cutoff_insert() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb; sc jsonb; detail jsonb; status text;
BEGIN
 p:=public.native_gl_cutoff_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
  NEW."actorEpoch",NEW."requestId",NEW.action,NEW.fields);
 IF NEW.reviewed IS DISTINCT FROM true OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR
  NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
 THEN RAISE EXCEPTION 'Reviewed GL date command changed' USING ERRCODE='40001'; END IF;
 sc:=p->'__scope';
 NEW."activationId":=(sc->>'activationId')::uuid;
 NEW."scheduleId":=CASE NEW.action WHEN 'PREPARE_SCHEDULE' THEN NEW.id ELSE (sc->>'scheduleId')::uuid END;
 NEW."selectionId":=CASE NEW.action WHEN 'SAMPLE' THEN NEW.id ELSE (sc->>'selectionId')::uuid END;
 NEW."procedureId":=(sc->>'procedureId')::uuid; NEW."selectionItemId":=(sc->>'selectionItemId')::uuid;
 NEW."sourceDigest":=p->>'sourceDigest'; NEW."proofJson":=p->'__proof'; NEW."createdAt":=clock_timestamp();
 status:=CASE NEW.action WHEN 'PREPARE_SCHEDULE' THEN 'DRAFT' WHEN 'APPROVE_SCHEDULE' THEN 'APPROVED'
  WHEN 'SAMPLE' THEN 'SUBMITTED' WHEN 'REVIEW_SELECTION' THEN 'REVIEWED' ELSE 'RECORDED' END;
 IF NEW.action='RECORD_CUTOFF' THEN
  detail:=public.native_gl_cutoff_flags()||((p->'cutOff')-ARRAY['sourceRowId','periodEndDate','transactionDate','documentDate','evidenceReferences'])||
    jsonb_build_object('cutOffTestId',NEW.id);
 END IF;
 NEW."receiptJson":=public.native_gl_cutoff_flags()||jsonb_build_object('id',NEW.id,'engagementId',NEW."engagementId",
   'action',NEW.action,'requestId',NEW."requestId",'actorUserId',NEW."actorUserId",'actorEpoch',NEW."actorEpoch"::text,
   'reviewBasis',NEW."reviewBasis",'requestHash',NEW."requestHash",'sourceDigest',NEW."sourceDigest",'status',status,'createdAt',NEW."createdAt",
   'scheduleId',NEW."scheduleId",'selectionId',NEW."selectionId",'selectionItemId',NEW."selectionItemId",
   'cutOffTestId',CASE WHEN NEW.action='RECORD_CUTOFF' THEN NEW.id END,'cutOff',detail);
 RETURN NEW;
END $$;

CREATE FUNCTION native_gl_cutoff_derive_items() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.action='SAMPLE' THEN
  INSERT INTO public."NativeGlCutOffSampleItem"(id,"firmId","clientId","engagementId","selectionId","sourceRowId",ordinal,"sourceSnapshot")
  SELECT gen_random_uuid(),NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,(j.v->>'sourceRowId')::uuid,j.ord,j.v
  FROM jsonb_array_elements(NEW."proofJson"->'selectedRows') WITH ORDINALITY j(v,ord);
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION native_gl_cutoff_item_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF pg_trigger_depth()<>2 OR NOT EXISTS(SELECT FROM public."NativeGlCutOffEvent" x WHERE
    (x."firmId",x."clientId",x."engagementId",x.id,x.action)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."selectionId",'SAMPLE')
    AND x."proofJson"->'selectedRows'->(NEW.ordinal-1)=NEW."sourceSnapshot"
    AND NEW."sourceSnapshot"->>'sourceRowId'=NEW."sourceRowId"::text)
 THEN RAISE EXCEPTION 'Selected transaction must originate in the exact atomic GL selection' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER native_gl_cutoff_guard BEFORE INSERT ON "NativeGlCutOffEvent" FOR EACH ROW EXECUTE FUNCTION native_gl_cutoff_insert();
CREATE TRIGGER native_gl_cutoff_sample_items AFTER INSERT ON "NativeGlCutOffEvent" FOR EACH ROW EXECUTE FUNCTION native_gl_cutoff_derive_items();
CREATE TRIGGER native_gl_cutoff_item_guard BEFORE INSERT ON "NativeGlCutOffSampleItem" FOR EACH ROW EXECUTE FUNCTION native_gl_cutoff_item_guard();
CREATE TRIGGER native_gl_cutoff_immutable_event BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeGlCutOffEvent" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
CREATE TRIGGER native_gl_cutoff_immutable_item BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeGlCutOffSampleItem" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON FUNCTION native_gl_cutoff_authority(uuid,uuid,uuid,uuid,uuid,bigint,text),native_gl_cutoff_flags(),
 native_gl_cutoff_population(uuid,uuid,uuid,uuid,text,date),native_gl_cutoff_schedule(uuid,uuid,uuid,uuid),
 native_gl_cutoff_selection(uuid,uuid,uuid,uuid),native_gl_cutoff_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,jsonb),
 native_gl_cutoff_insert(),native_gl_cutoff_derive_items(),native_gl_cutoff_item_guard() FROM PUBLIC;
COMMIT;
