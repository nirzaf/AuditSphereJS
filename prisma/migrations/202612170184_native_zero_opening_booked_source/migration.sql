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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW','NATIVE_MANAGEMENT_LETTER_PREPARE','NATIVE_MANAGEMENT_LETTER_SHARE','NATIVE_REPRESENTATION_PREPARE','NATIVE_REPRESENTATION_DISCLOSE','NATIVE_REPRESENTATION_SCAN_VERIFY','NATIVE_BANK_SCHEDULE_PREPARE','NATIVE_BANK_SCHEDULE_REVIEW','NATIVE_GL_CUTOFF_PREPARE','NATIVE_GL_CUTOFF_REVIEW','NATIVE_BANK_SOURCE_APPROVE'
));

CREATE FUNCTION native_booked_source_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE role_name text; t timestamp; created timestamp; required text[]; perm text; ctx jsonb; actor_grade jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed'
 THEN RAISE EXCEPTION 'A locked independent booked-source approval is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 SELECT usr.role INTO role_name FROM public."User" usr WHERE usr.id=u AND usr.active
   AND usr.role='APPROVER' FOR SHARE;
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
 required:=ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_BANK_SOURCE_APPROVE'];
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g)
    AND (perm<>'NATIVE_BANK_SOURCE_APPROVE' OR (x."clientId",x."engagementId")=(c,g))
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



CREATE TABLE "NativeZeroOpeningBookedSourceApproval"(
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL,"reconciliationId" uuid NOT NULL,"reconciliationReviewId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 reason varchar(2000) NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 "sourceFingerprint" char(64) NOT NULL,"snapshotSha256" char(64) NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_booked_source_once UNIQUE("firmId","clientId","engagementId","reconciliationId"),
 CONSTRAINT native_booked_source_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_booked_source_activation FOREIGN KEY("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_booked_source_recon FOREIGN KEY("firmId","clientId","engagementId","reconciliationId")
  REFERENCES "NativeBankReconciliationEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_booked_source_review FOREIGN KEY("firmId","clientId","engagementId","reconciliationReviewId")
  REFERENCES "NativeBankReconciliationEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("reconciliationId"<>"reconciliationReviewId" AND "reviewBasis"~'^[0-9a-f]{64}$' AND "requestHash"~'^[0-9a-f]{64}$'
  AND "sourceFingerprint"~'^[0-9a-f]{64}$' AND "snapshotSha256"~'^[0-9a-f]{64}$')
);

CREATE FUNCTION native_booked_source_flags() RETURNS jsonb
 LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT '{"nativeZeroOpeningBookedSourceOnly":true,"openingVerified":false,"statementExternallyVerified":false,"canDispatch":false}'::jsonb
$$;

CREATE FUNCTION native_booked_source_current(f uuid,c uuid,g uuid,k uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE orig public."NativeBankReconciliationEvent"%ROWTYPE; rv public."NativeBankReconciliationEvent"%ROWTYPE; p jsonb; live jsonb;
 ledger jsonb; statement jsonb; src jsonb; lsum numeric; ssum numeric; value numeric; fp text; att text;
BEGIN
 SELECT * INTO orig FROM public."NativeBankReconciliationEvent" q WHERE
  (q."firmId",q."clientId",q."engagementId",q.id,q.action)=(f,c,g,k,'CREATE');
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO rv FROM public."NativeBankReconciliationEvent" q WHERE
  (q."firmId",q."clientId",q."engagementId",q."reconciliationId",q.action,q."sourceFingerprint")=(f,c,g,k,'REVIEW',orig."sourceFingerprint")
  AND q."actorUserId"<>orig."actorUserId" AND q.reviewed;
 IF NOT FOUND THEN RETURN NULL; END IF;
 live:=public.native_bank_reconciliation_current(f,c,g,k);
 p:=public.native_bank_pair(f,c,g,orig."ledgerScheduleId",orig."statementScheduleId");
 IF live IS NULL OR live IS DISTINCT FROM rv."resultJson" OR live->>'status' IS DISTINCT FROM 'APPROVED'
  OR live->>'residual' IS DISTINCT FROM '0.000000' OR live->>'timingItemTotal' IS DISTINCT FROM '0.000000'
  OR live->>'proposedCorrectionTotal' IS DISTINCT FROM '0.000000' OR p IS NULL
  OR p->>'sourceFingerprint' IS DISTINCT FROM rv."sourceFingerprint"
  OR orig."activationId"<>rv."activationId"
  OR NOT EXISTS(SELECT FROM public."EngagementActivation" a WHERE (a."firmId",a."clientId",a."engagementId",a.id)=(f,c,g,rv."activationId"))
 THEN RETURN NULL; END IF;
 ledger:=p->'ledger'; statement:=p->'statement'; src:=statement->'__source';
 IF (src->>'declaredOpening')::numeric IS DISTINCT FROM 0::numeric OR src->>'origin' IS DISTINCT FROM 'DECLARED_LOCAL'
   OR src->>'trialBalanceDecisionId' IS NULL OR (src->>'statementDigest' ~ '^[0-9a-f]{64}$') IS DISTINCT FROM true
   OR ledger->'__source'->>'ledgerDecisionId' IS NULL OR ledger->'__source'->>'trialBalanceDecisionId' IS NULL
 THEN RETURN NULL; END IF;
 SELECT sum((x->>'signedAmount')::numeric) INTO lsum FROM jsonb_array_elements(ledger->'rows') x;
 SELECT sum((x->>'signedAmount')::numeric) INTO ssum FROM jsonb_array_elements(statement->'rows') x;
 value:=(live->>'ledgerBalance')::numeric;
 IF value IS NULL OR lsum IS DISTINCT FROM value OR ssum IS DISTINCT FROM value
  OR (live->>'statementBalance')::numeric IS DISTINCT FROM value OR (src->>'declaredClosing')::numeric IS DISTINCT FROM value
  OR jsonb_array_length(p->'items') IS DISTINCT FROM jsonb_array_length(live->'items')
  OR EXISTS(SELECT FROM jsonb_array_elements(live->'items') WITH ORDINALITY j(item,ord) WHERE
    (j.item-ARRAY['id','currency']) IS DISTINCT FROM p->'items'->((j.ord-1)::int))
 THEN RETURN NULL; END IF;
 -- Equal grand totals are insufficient. Match duplicate counts for each
 -- exact signed amount and corresponding posting / value date; no transaction identity is inferred.
 IF EXISTS (
  WITH l AS (
   SELECT r.v->>'sourceDate' AS relevant_date,(r.v->>'signedAmount')::numeric AS amount,count(*) AS occurrences
   FROM jsonb_array_elements(ledger->'rows') AS r(v) GROUP BY 1,2
  ), s AS (
   SELECT r.v->>'sourceDate' AS relevant_date,(r.v->>'signedAmount')::numeric AS amount,count(*) AS occurrences
   FROM jsonb_array_elements(statement->'rows') AS r(v) GROUP BY 1,2
  )
  SELECT 1 FROM l FULL OUTER JOIN s USING (relevant_date,amount)
  WHERE l.occurrences IS DISTINCT FROM s.occurrences
 ) THEN RETURN NULL; END IF;
 fp:=public.native_manual_procedure_hash(jsonb_build_array('native-local-booked-source-v1',f,c,g,k,orig."sourceFingerprint",
   rv.id,rv."requestHash",rv."actorUserId",live,ledger->'sourceDigest',statement->'sourceDigest',src->'statementDigest',
   src->'trialBalanceDecisionId',ledger->'__source'->'ledgerDecisionId'));
 IF fp IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('reconciliationId',k,'sourceAsOfDate',live->'asOfDate','entityIdentifier','HQ',
  'currency','QAR','bookedAmount',value::numeric(19,6)::text,'snapshotSha256',fp,'ledgerScheduleId',orig."ledgerScheduleId",
  'statementScheduleId',orig."statementScheduleId",'inputGeneration',live->'inputGeneration',
  '__fingerprint',rv."sourceFingerprint",'__reviewId',rv.id,'__activationId',rv."activationId",'__makerId',orig."actorUserId",'__reviewerId',rv."actorUserId");
END $$;

CREATE FUNCTION native_booked_source_option(f uuid,c uuid,g uuid,k uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE approved public."NativeBankReconciliationEvent"%ROWTYPE; grant_row public."NativeZeroOpeningBookedSourceApproval"%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO approved FROM public."NativeBankReconciliationEvent" q WHERE
  (q."firmId",q."clientId",q."engagementId",q."reconciliationId",q.action)=(f,c,g,k,'REVIEW')
  AND q."resultJson"->>'status'='APPROVED';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO grant_row FROM public."NativeZeroOpeningBookedSourceApproval" q WHERE
  (q."firmId",q."clientId",q."engagementId",q."reconciliationId")=(f,c,g,k);
 result:=public.native_booked_source_current(f,c,g,k);
 IF result IS NOT NULL AND grant_row.id IS NOT NULL AND
  (grant_row."activationId",grant_row."reconciliationReviewId",grant_row."sourceFingerprint",grant_row."snapshotSha256")=
   ((result->>'__activationId')::uuid,(result->>'__reviewId')::uuid,result->>'__fingerprint',result->>'snapshotSha256')
 THEN RETURN public.native_booked_source_flags()||(result-ARRAY['__fingerprint','__reviewId','__activationId','__makerId','__reviewerId'])||
  jsonb_build_object('eligible',true,'blocker',NULL); END IF;
 RETURN public.native_booked_source_flags()||jsonb_build_object('reconciliationId',k,'sourceAsOfDate',approved."resultJson"->'asOfDate',
   'currency',approved."resultJson"->'currency','entityIdentifier','HQ','ledgerScheduleId',approved."ledgerScheduleId",
   'statementScheduleId',approved."statementScheduleId",'inputGeneration',approved."expectedGeneration"::text,
   'eligible',false,'bookedAmount',NULL,'snapshotSha256',NULL,'blocker',CASE WHEN grant_row.id IS NOT NULL
   THEN 'The retained booked-source approval no longer matches the current controls.'
   ELSE 'A separate current zero-opening source approval is required.' END);
END $$;

CREATE FUNCTION native_booked_source_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,k uuid,reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; p jsonb; basis text; req text;
BEGIN
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' OR
  public.native_manual_procedure_text(reason,2000,false) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'Exact reviewed booked-source intent required' USING ERRCODE='22023'; END IF;
 ctx:=public.native_booked_source_authority(f,c,g,u,s,e);
 IF EXISTS(SELECT FROM public."NativeZeroOpeningBookedSourceApproval" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."reconciliationId")=(f,c,g,k))
 THEN RAISE EXCEPTION 'Booked-source approval already exists' USING ERRCODE='40001'; END IF;
 p:=public.native_booked_source_current(f,c,g,k);
 IF p IS NULL OR p->>'__activationId' IS DISTINCT FROM ctx->>'activationId' THEN
  RAISE EXCEPTION 'Exact current independently reviewed matched zero-opening controls are required' USING ERRCODE='23514'; END IF;
 IF u::text IN (p->>'__makerId',p->>'__reviewerId') THEN RAISE EXCEPTION 'The preparer and reconciliation reviewer cannot approve this booked source' USING ERRCODE='42501'; END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('native-local-booked-source-basis-v1',f,c,g,u,s,e,k,ctx,p));
 req:=public.native_manual_procedure_hash(jsonb_build_array('native-local-booked-source-approval-v1',r,basis,reason));
 RETURN public.native_booked_source_flags()||jsonb_build_object('requestId',r,'engagementId',g,'reconciliationId',k,'reason',reason,
  'reviewBasis',basis,'requestHash',req,'canProceed',true,'candidate',p-ARRAY['__fingerprint','__reviewId','__activationId','__makerId','__reviewerId'],
  '__proof',p);
END $$;

CREATE FUNCTION native_booked_source_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_booked_source_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",NEW."actorEpoch",
   NEW."requestId",NEW."reconciliationId",NEW.reason);
 IF NEW.reviewed IS DISTINCT FROM true OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR
   NEW."requestHash" IS DISTINCT FROM p->>'requestHash' THEN RAISE EXCEPTION 'Reviewed booked-source basis changed' USING ERRCODE='40001'; END IF;
 NEW."activationId":=(p->'__proof'->>'__activationId')::uuid; NEW."reconciliationReviewId":=(p->'__proof'->>'__reviewId')::uuid;
 NEW."sourceFingerprint":=p->'__proof'->>'__fingerprint'; NEW."snapshotSha256":=p->'__proof'->>'snapshotSha256';
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;
CREATE TRIGGER native_booked_source_guard BEFORE INSERT ON "NativeZeroOpeningBookedSourceApproval" FOR EACH ROW EXECUTE FUNCTION native_booked_source_guard();
CREATE TRIGGER native_booked_source_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeZeroOpeningBookedSourceApproval"
 FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON FUNCTION native_booked_source_authority(uuid,uuid,uuid,uuid,uuid,bigint),native_booked_source_flags(),
 native_booked_source_current(uuid,uuid,uuid,uuid),native_booked_source_option(uuid,uuid,uuid,uuid),
 native_booked_source_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text),native_booked_source_guard() FROM PUBLIC;
COMMIT;
