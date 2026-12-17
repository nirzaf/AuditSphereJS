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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED'
));
CREATE TABLE public."NativePbcSimulationPolicy" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 mode varchar(12) NOT NULL DEFAULT 'SIMULATED' CHECK(mode='SIMULATED'),
 "termsDigest" char(64) NOT NULL CHECK("termsDigest"~'^[a-f0-9]{64}$'),
 "approvedByUserId" uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
 "approvedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),"validUntil" timestamptz(6) NOT NULL,
 CHECK ("validUntil">"approvedAt" AND "validUntil"<="approvedAt"+interval '1 day'),
 UNIQUE("firmId","clientId","engagementId",id),
 FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES public."Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE TABLE public."NativePbcSimulationPolicyRevocation" (
 "policyId" uuid PRIMARY KEY REFERENCES public."NativePbcSimulationPolicy"(id) ON DELETE RESTRICT,
 "revokedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 "revokedByUserId" uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT
);
CREATE TABLE public."NativeSimulatedPbcObject" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "policyId" uuid NOT NULL,"uploadId" uuid NOT NULL UNIQUE, "byteCount" integer NOT NULL CHECK("byteCount" BETWEEN 1 AND 2097152),
 "contentSha256" char(64) NOT NULL CHECK("contentSha256"~'^[a-f0-9]{64}$'), bytes bytea NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CHECK(octet_length(bytes)="byteCount"),
 UNIQUE("firmId","clientId","engagementId","policyId","uploadId",id),
 FOREIGN KEY("firmId","clientId","engagementId","policyId")
   REFERENCES public."NativePbcSimulationPolicy"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 FOREIGN KEY("firmId","clientId","engagementId","uploadId")
   REFERENCES public."NativePbcPdfUpload"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE public."NativePbcVerifiedTransferEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "policyId" uuid NOT NULL,"pbcRequestId" uuid NOT NULL,"uploadId" uuid NOT NULL,
 "stageId" uuid NOT NULL REFERENCES public."NativePbcPdfStage"("stageId") ON DELETE RESTRICT,
 "objectId" uuid NOT NULL,"operationId" uuid NOT NULL,"verificationId" uuid NOT NULL,"previousEventId" uuid REFERENCES public."NativePbcVerifiedTransferEvent"(id) ON DELETE RESTRICT,
 action varchar(12) NOT NULL, state varchar(12) NOT NULL,"expectedRevision" integer NOT NULL,"revision" integer NOT NULL,
 "uploadRevision" integer NOT NULL CHECK("uploadRevision">1),
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,"actorSessionId" uuid NOT NULL,
 "actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"requestId" uuid NOT NULL,
 "contentSha256" char(64) NOT NULL CHECK("contentSha256"~'^[a-f0-9]{64}$'),
 "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[a-f0-9]{64}$'),
 "requestHash" char(64) NOT NULL CHECK("requestHash"~'^[a-f0-9]{64}$'),
 binding jsonb NOT NULL, fields jsonb NOT NULL,"createdAt" timestamptz(6) NOT NULL,
 CHECK ((action,state,"expectedRevision",revision)=('VERIFY','RECEIVED',2,3)
     OR (action,state,"expectedRevision",revision)=('UNDER_REVIEW','UNDER_REVIEW',3,4)
     OR (action,state,"expectedRevision",revision)=('ACCEPTED','ACCEPTED',4,5)),
 CHECK ((action='VERIFY' AND "verificationId"=id AND "previousEventId" IS NULL) OR
        (action<>'VERIFY' AND "verificationId"<>id AND "previousEventId" IS NOT NULL)),
 UNIQUE("firmId","clientId","engagementId","pbcRequestId",revision),
 UNIQUE("firmId","actorUserId","requestId"),
 CONSTRAINT native_pbc_sim_event_request_fk FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId")
    REFERENCES public."NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT native_pbc_sim_event_object_fk FOREIGN KEY("firmId","clientId","engagementId","policyId","uploadId","objectId")
    REFERENCES public."NativeSimulatedPbcObject"("firmId","clientId","engagementId","policyId","uploadId",id) ON DELETE RESTRICT,
 CONSTRAINT native_pbc_sim_event_operation_fk FOREIGN KEY("firmId","clientId","engagementId","operationId")
    REFERENCES public.background_operations("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE INDEX native_pbc_sim_transfer_current ON public."NativePbcVerifiedTransferEvent"("firmId","pbcRequestId",revision DESC);

-- Bind every completed simulated operation to its real exact evidence event.
-- Other worker/operation kinds keep their existing write behavior.
CREATE FUNCTION public.native_pbc_sim_operation_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.type='VerifySimulatedPbcTransfer.v1'
   OR (TG_OP='UPDATE' AND NEW.type='VerifySimulatedPbcTransfer.v1')
 THEN RAISE EXCEPTION 'Verified simulated PBC operation is immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER native_pbc_sim_operation_no_edit BEFORE UPDATE OR DELETE ON public.background_operations
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_sim_operation_immutable();
CREATE FUNCTION public.native_pbc_sim_operation_lineage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."NativePbcVerifiedTransferEvent" e JOIN public."NativeSimulatedPbcObject" o
  ON (o."firmId",o."clientId",o."engagementId",o."policyId",o."uploadId",o.id)
   =(e."firmId",e."clientId",e."engagementId",e."policyId",e."uploadId",e."objectId")
  WHERE e.action='VERIFY' AND (e."firmId",e."clientId",e."engagementId",e."operationId")
    =(NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id)
   AND e."verificationId"=e.id AND NEW.state='COMPLETED' AND NEW."attemptCount"=1 AND NEW."completedAt" IS NOT NULL
   AND NEW.result=jsonb_build_object('mode','SIMULATED','objectId',o.id,'verificationId',e.id,'contentSha256',o."contentSha256"::text)
   AND e."contentSha256"=o."contentSha256" AND e."createdAt"=NEW."completedAt")
 THEN RAISE EXCEPTION 'Scoped simulated operation requires exact verified transfer lineage' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER native_pbc_sim_operation_origin AFTER INSERT ON public.background_operations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.type='VerifySimulatedPbcTransfer.v1')
 EXECUTE FUNCTION public.native_pbc_sim_operation_lineage();

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['NativePbcSimulationPolicy','NativePbcSimulationPolicyRevocation','NativeSimulatedPbcObject','NativePbcVerifiedTransferEvent'] LOOP
  EXECUTE format('CREATE TRIGGER native_pbc_sim_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation()',t);
 END LOOP;
END $$;
-- Serialize any independently provisioned policy invalidation with verified
-- transfer/read/accept, even when done by the owner outside the app.
CREATE FUNCTION public.native_pbc_sim_policy_revoke_lock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM public."NativePbcSimulationPolicy" WHERE id=NEW."policyId" FOR UPDATE;
 RETURN NEW;
END $$;
CREATE TRIGGER native_pbc_sim_policy_revoke_guard BEFORE INSERT ON public."NativePbcSimulationPolicyRevocation"
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_sim_policy_revoke_lock();

CREATE FUNCTION public.native_pbc_sim_basis(f uuid,p uuid,u uuid,s uuid,e bigint,l uuid,d text,tv text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE pub public."NativeSharedPbcEvent"%ROWTYPE; pol public."NativePbcSimulationPolicy"%ROWTYPE;
 a public."NativePbcPdfUpload"%ROWTYPE; st public."NativePbcPdfStage"%ROWTYPE; parked public."NativeParkedPbcPdfTransfer"%ROWTYPE;
 h public."NativePbcVerifiedTransferEvent"%ROWTYPE; v public."NativePbcVerifiedTransferEvent"%ROWTYPE;
 o public."NativeSimulatedPbcObject"%ROWTYPE; op public.background_operations%ROWTYPE;
 ctx jsonb; bound jsonb; proof record; head_more uuid; clock timestamptz:=clock_timestamp();
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR s IS NULL OR tv IS NULL OR length(tv) NOT BETWEEN 1 AND 80 OR d IS NULL OR d!~'^[a-f0-9]{64}$'
 THEN RAISE EXCEPTION 'Current staff session and consent required' USING ERRCODE='42501'; END IF;
 SELECT * INTO pub FROM public."NativeSharedPbcEvent" x WHERE x.id=p AND x."firmId"=f AND x.action='PUBLISH' AND x."reviewerUserId"=u;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable exact assigned reviewer' USING ERRCODE='42501'; END IF;
 ctx:=public.native_shared_pbc_context(f,pub."clientId",pub."engagementId");
 PERFORM public.native_pbc_pdf_reviewer(f,pub."clientId",pub."engagementId",u,s,e,p);
 PERFORM 1 FROM public."RoleGrant" x WHERE
  (x."firmId",x."clientId",x."engagementId",x."userId")=(f,pub."clientId",pub."engagementId",u)
  AND x.capability='NATIVE_PBC_VERIFY_SIMULATED' AND x."revokedAt" IS NULL
  AND x."grantedAt"<=clock AND (x."expiresAt" IS NULL OR x."expiresAt">clock) ORDER BY x.id LIMIT 1 FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact simulated review grant required' USING ERRCODE='42501'; END IF;
 SELECT * INTO pol FROM public."NativePbcSimulationPolicy" x WHERE x.id=l AND x.mode='SIMULATED'
   AND (x."firmId",x."clientId",x."engagementId",x."termsDigest"::text)=(f,pub."clientId",pub."engagementId",d)
   AND x."approvedByUserId"<>u AND x."approvedAt"<=clock AND x."validUntil">clock FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."NativePbcSimulationPolicyRevocation" x WHERE x."policyId"=l)
 THEN RAISE EXCEPTION 'Approved isolated simulation is unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."User" x JOIN public."RoleGrant" g ON g."userId"=x.id
  WHERE x.id=pol."approvedByUserId" AND x.active AND x.role='ADMIN' AND g."firmId"=f
    AND g."clientId" IS NULL AND g."engagementId" IS NULL AND g.capability='ENGAGEMENT_READ' AND g."revokedAt" IS NULL
    AND g."grantedAt"<=clock AND (g."expiresAt" IS NULL OR g."expiresAt">clock) ORDER BY g.id LIMIT 1 FOR SHARE OF x,g;
 IF NOT FOUND THEN RAISE EXCEPTION 'Independent simulation installation approval unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."NativeSharedPbcEvent" x WHERE x.id=p FOR UPDATE;
 SELECT * INTO a FROM public."NativePbcPdfUpload" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."pbcRequestId")=(f,pub."clientId",pub."engagementId",p) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actual uploaded file is required' USING ERRCODE='23514'; END IF;
 IF a."portalUserId"=u OR a."portalUserId" IS DISTINCT FROM pub."recipientUserId" OR pub."termsDigest"::text IS DISTINCT FROM d
   OR (a."termsReceiptId",a."termsDigest"::text) IS DISTINCT FROM (pub."termsReceiptId",d) THEN
  -- 158 verifies the selected current recipient below without requiring its
  -- historical upload session still be logged in at the time of staff review.
  RAISE EXCEPTION 'Current exact original uploader and independent reviewer required' USING ERRCODE='42501';
 END IF;
 IF public.native_portal_journal_member(f,pub."clientId",pub."engagementId",pub."recipientMembershipId",a."termsReceiptId",d,NULL,NULL)
   IS DISTINCT FROM pub."recipientMembershipVersion"
   OR NOT EXISTS(SELECT 1 FROM public."PortalFirstSignInReceipt" rr WHERE rr.id=a."termsReceiptId" AND rr."termsVersion"=tv)
 THEN RAISE EXCEPTION 'Uploader membership or current approved terms version changed' USING ERRCODE='42501'; END IF;
 SELECT * INTO st FROM public."NativePbcPdfStage" WHERE "uploadId"=a.id;
 SELECT * INTO parked FROM public."NativeParkedPbcPdfTransfer" WHERE "uploadId"=a.id;
 IF st."stageId" IS NULL OR parked."uploadId" IS NULL OR parked."dispatchEnabled" OR parked.state<>'QUEUED'
  OR (parked."firmId",parked."clientId",parked."engagementId",parked."pbcRequestId",parked."contentSha256")
    IS DISTINCT FROM (f,pub."clientId",pub."engagementId",p,st."contentSha256") THEN
  RAISE EXCEPTION 'Exact immutable staged PDF and parked intent required' USING ERRCODE='23514'; END IF;
 SELECT * INTO proof FROM public.native_pbc_pdf_bytes(a.id);
 IF (proof.amount,proof.sha,proof.fingerprint,proof.revision+1)
  IS DISTINCT FROM (a."declaredByteCount",a."declaredSha256"::text,st."bytesFingerprint"::text,st."finalRevision")
   OR st."contentSha256" IS DISTINCT FROM a."declaredSha256" THEN
  RAISE EXCEPTION 'Staged content changed' USING ERRCODE='23514'; END IF;
 SELECT x.id INTO head_more FROM public."NativeSharedPbcEvent" x WHERE x."firmId"=f AND x."pbcRequestId"=p
   AND x.action='MORE_FILES' ORDER BY x."conversationRevision" DESC LIMIT 1;
 IF EXISTS(SELECT 1 FROM public."NativeSharedPbcEvent" x WHERE x.id=head_more AND x."createdAt">st."createdAt")
  THEN RAISE EXCEPTION 'A later request for files superseded the uploaded source' USING ERRCODE='40001'; END IF;
 bound:=jsonb_build_object('firmId',f,'clientId',pub."clientId",'engagementId',pub."engagementId",
  'pbcRequestId',p,'policyId',l,'context',ctx,'uploadId',a.id,'stageId',st."stageId",
  'stageRevision',st."finalRevision",'uploadFingerprint',st."bytesFingerprint"::text,'termsReceiptId',a."termsReceiptId",
  'termsDigest',d,'termsVersion',tv,'membershipId',pub."recipientMembershipId",'membershipVersion',pub."recipientMembershipVersion",
  'uploaderId',a."portalUserId",'assignedReviewerId',u,'lastMoreFilesId',head_more);
 SELECT * INTO h FROM public."NativePbcVerifiedTransferEvent" x WHERE x."firmId"=f AND x."pbcRequestId"=p ORDER BY x.revision DESC LIMIT 1;
 IF h.id IS NOT NULL THEN
  IF h.binding<>bound THEN RAISE EXCEPTION 'Verified source is stale' USING ERRCODE='40001'; END IF;
  SELECT * INTO v FROM public."NativePbcVerifiedTransferEvent" x WHERE x.id=h."verificationId" AND x.action='VERIFY';
  SELECT * INTO o FROM public."NativeSimulatedPbcObject" x WHERE x.id=h."objectId";
  SELECT * INTO op FROM public.background_operations x WHERE x.id=h."operationId";
  IF v.id IS NULL OR v.binding<>bound OR v."operationId"<>op.id OR v."objectId"<>o.id OR op.id IS NULL
    OR op.type IS DISTINCT FROM 'VerifySimulatedPbcTransfer.v1' OR op.state IS DISTINCT FROM 'COMPLETED'
    OR op."attemptCount" IS DISTINCT FROM 1 OR op."completedAt" IS NULL OR op.result->>'mode' IS DISTINCT FROM 'SIMULATED'
    OR op.result->>'contentSha256' IS DISTINCT FROM proof.sha OR op.result->>'objectId' IS DISTINCT FROM o.id::text
    OR op.result->>'verificationId' IS DISTINCT FROM v.id::text OR o.id IS NULL OR o."byteCount"<>proof.amount
    OR o."contentSha256"::text IS DISTINCT FROM proof.sha OR encode(public.digest(o.bytes,'sha256'),'hex') IS DISTINCT FROM proof.sha
  THEN RAISE EXCEPTION 'Retained independent transfer proof is not current' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN jsonb_build_object('binding',bound,'headId',h.id,'state',coalesce(h.state,'STAGED'),'revision',coalesce(h.revision,2)::text,
  'uploadRevision',(st."finalRevision"+CASE WHEN h.id IS NULL THEN 0 ELSE 1 END)::text,
  'uploadId',a.id,'engagementId',pub."engagementId",'pbcRequestId',p,'contentSha256',proof.sha,'byteCount',proof.amount,'fileName',a."fileName",
  'verification',CASE WHEN h.id IS NOT NULL THEN jsonb_build_object('verificationId',v.id,'operationId',op.id,'objectId',o.id,'contentSha256',proof.sha) END,
  'nativeVerifiedSimulatedTransferOnly',true,'externalProviderVerified',false,'providerDispatchEnabled',false,
  'canVerify',h.id IS NULL,'canReview',h.state IS NOT DISTINCT FROM 'RECEIVED','canAccept',h.state IS NOT DISTINCT FROM 'UNDER_REVIEW');
END $$;

-- A separate isolated stored copy and a second byte read, not a matching
-- caller-submitted string, make up the simulation effect. This routine is
-- internal; eligible reviewed execution is the only API entry point.
CREATE FUNCTION public.native_pbc_sim_copy_and_readback(b jsonb,oid uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE source record; copy public."NativeSimulatedPbcObject"%ROWTYPE;
BEGIN
 SELECT * INTO source FROM public.native_pbc_pdf_bytes((b->>'uploadId')::uuid);
 IF source.amount IS DISTINCT FROM (b->>'byteCount')::int OR source.sha IS DISTINCT FROM b->>'contentSha256'
    OR source.content IS NULL THEN RAISE EXCEPTION 'Staged source integrity failed' USING ERRCODE='23514'; END IF;
 INSERT INTO public."NativeSimulatedPbcObject"(id,"firmId","clientId","engagementId","policyId","uploadId","byteCount","contentSha256",bytes)
 VALUES (oid,(b->'binding'->>'firmId')::uuid,(b->'binding'->>'clientId')::uuid,(b->>'engagementId')::uuid,
  (b->'binding'->>'policyId')::uuid,(b->>'uploadId')::uuid,source.amount,source.sha,source.content);
 -- No INSERT RETURNING: load the separately retained bytea back by its exact identity.
 SELECT * INTO STRICT copy FROM public."NativeSimulatedPbcObject" x WHERE x.id=oid;
 IF (copy."uploadId",copy."byteCount",copy."contentSha256"::text,octet_length(copy.bytes),encode(public.digest(copy.bytes,'sha256'),'hex'))
 IS DISTINCT FROM ((b->>'uploadId')::uuid,source.amount,source.sha,source.amount,source.sha)
 THEN RAISE EXCEPTION 'Simulated transfer readback did not match staged bytes' USING ERRCODE='23514'; END IF;
END $$;

CREATE FUNCTION public.native_pbc_sim_preview(b jsonb,u uuid,s uuid,e bigint,q uuid,a text, fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE nxt integer; next_u integer; basis text;
BEGIN
 IF q IS NULL OR q='00000000-0000-0000-0000-000000000000' OR a NOT IN ('VERIFY','UNDER_REVIEW','ACCEPTED') OR fields IS NULL
    OR jsonb_typeof(fields)<>'object' OR fields-ARRAY['expectedRevision','reviewedUploadIntentId','reviewedUploadRevision','reviewedContentSha256Hex']<>'{}'::jsonb
 THEN RAISE EXCEPTION 'Invalid reviewed simulation command' USING ERRCODE='22023'; END IF;
 IF fields->>'expectedRevision' IS DISTINCT FROM b->>'revision'
    OR fields->>'reviewedUploadIntentId' IS DISTINCT FROM b->>'uploadId'
    OR fields->>'reviewedUploadRevision' IS DISTINCT FROM b->>'uploadRevision'
    OR fields->>'reviewedContentSha256Hex' IS DISTINCT FROM b->>'contentSha256'
 THEN RAISE EXCEPTION 'Reviewed simulated source is stale' USING ERRCODE='40001'; END IF;
 IF (a='VERIFY' AND b->>'state'<>'STAGED') OR (a='UNDER_REVIEW' AND b->>'state'<>'RECEIVED')
  OR (a='ACCEPTED' AND b->>'state'<>'UNDER_REVIEW')
 THEN RAISE EXCEPTION 'Exact prior simulated phase required' USING ERRCODE='23514'; END IF;
 nxt:=(b->>'revision')::int+1;
 next_u:=(b->>'uploadRevision')::int+CASE WHEN a='VERIFY' THEN 1 ELSE 0 END;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('native-pbc-sim-review-v1',b->'binding',b->'headId',b->'verification',u,s,e,a));
 RETURN (b-ARRAY['binding','headId'])||jsonb_build_object('action',a,'requestId',q,'reviewBasis',basis,
  'requestHash',public.native_manual_procedure_hash(jsonb_build_array(basis,q,fields)),
  'canProceed',true,'nextState',CASE WHEN a='VERIFY' THEN 'RECEIVED' ELSE a END,'nextRevision',nxt::text,'nextUploadRevision',next_u::text);
END $$;

CREATE FUNCTION public.native_pbc_sim_receipt(r public."NativePbcVerifiedTransferEvent") RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',r.id,'pbcRequestId',r."pbcRequestId",'engagementId',r."engagementId",'state',r.state,
  'revision',r.revision::text,'uploadId',r."uploadId",'uploadRevision',r."uploadRevision"::text,'contentSha256',r."contentSha256"::text,
  'verification',jsonb_build_object('verificationId',r."verificationId",'operationId',r."operationId",'objectId',r."objectId",'contentSha256',r."contentSha256"::text),
  'action',r.action,'requestId',r."requestId",'reviewBasis',r."reviewBasis"::text,'requestHash',r."requestHash"::text,
  'actorUserId',r."actorUserId",'actorEpoch',r."actorEpoch"::text,'nativeVerifiedSimulatedTransferOnly',true,
  'externalProviderVerified',false,'providerDispatchEnabled',false)
$$;

CREATE FUNCTION public.native_pbc_sim_state(f uuid,p uuid,u uuid,s uuid,e bigint,l uuid,d text,tv text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT public.native_pbc_sim_basis(f,p,u,s,e,l,d,tv)-ARRAY['binding','headId']
$$;
CREATE FUNCTION public.native_pbc_sim_prepare(f uuid,p uuid,u uuid,s uuid,e bigint,l uuid,d text,tv text,q uuid,a text,fields jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT public.native_pbc_sim_preview(public.native_pbc_sim_basis(f,p,u,s,e,l,d,tv),u,s,e,q,a,fields)
$$;
CREATE FUNCTION public.native_pbc_sim_lookup(f uuid,p uuid,u uuid,s uuid,e bigint,l uuid,d text,tv text,q uuid,h text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE b jsonb; r public."NativePbcVerifiedTransferEvent"%ROWTYPE;
BEGIN
 b:=public.native_pbc_sim_basis(f,p,u,s,e,l,d,tv);
 SELECT * INTO r FROM public."NativePbcVerifiedTransferEvent" x WHERE
   (x."firmId",x."pbcRequestId",x."actorUserId",x."actorSessionId",x."actorEpoch",x."requestId",x."policyId")=(f,p,u,s,e,q,l);
 IF NOT FOUND THEN RETURN jsonb_build_object('found',false,'receipt',NULL); END IF;
 IF r."requestHash"::text IS DISTINCT FROM h THEN RAISE EXCEPTION 'Different reviewed command hash for request' USING ERRCODE='23505'; END IF;
 IF r.binding IS DISTINCT FROM b->'binding' THEN RAISE EXCEPTION 'Recorded source was superseded' USING ERRCODE='40001'; END IF;
 RETURN jsonb_build_object('found',true,'receipt',public.native_pbc_sim_receipt(r));
END $$;
CREATE FUNCTION public.native_pbc_sim_run(f uuid,p uuid,u uuid,s uuid,e bigint,l uuid,d text,tv text,q uuid,a text,
 fields jsonb, reviewed boolean, expected_basis text, expected_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE b jsonb; prev jsonb; r public."NativePbcVerifiedTransferEvent"%ROWTYPE; op_id uuid; object_id uuid; verify_id uuid;
 row_id uuid:=gen_random_uuid(); at_time timestamptz; c uuid; g uuid; h text;
BEGIN
 IF reviewed IS DISTINCT FROM true OR expected_basis IS NULL OR expected_basis!~'^[a-f0-9]{64}$'
    OR expected_hash IS NULL OR expected_hash!~'^[a-f0-9]{64}$' OR q IS NULL
 THEN RAISE EXCEPTION 'Fresh explicit review is required' USING ERRCODE='22023'; END IF;
 b:=public.native_pbc_sim_basis(f,p,u,s,e,l,d,tv);
 -- Existing client/engagement/request locks serialize scope decisions.
 -- Keep one canonical request key across the actor's simulation requests.
 PERFORM pg_advisory_xact_lock(hashtextextended('pbc-sim-request:'||f::text||':'||u::text||':'||q::text,0));
 SELECT * INTO r FROM public."NativePbcVerifiedTransferEvent" x WHERE (x."firmId",x."actorUserId",x."requestId")=(f,u,q);
 IF FOUND THEN
  IF (r."pbcRequestId",r."actorSessionId",r."actorEpoch",r."policyId",r.action,r.fields,r."reviewBasis"::text,r."requestHash"::text)
    IS DISTINCT FROM (p,s,e,l,a,fields,expected_basis,expected_hash)
  THEN RAISE EXCEPTION 'Different simulation command under retained request ID' USING ERRCODE='23505'; END IF;
  IF r.binding IS DISTINCT FROM b->'binding' THEN RAISE EXCEPTION 'Recorded source was superseded' USING ERRCODE='40001'; END IF;
  RETURN public.native_pbc_sim_receipt(r);
 END IF;
 prev:=public.native_pbc_sim_preview(b,u,s,e,q,a,fields);
 IF (expected_basis,expected_hash) IS DISTINCT FROM (prev->>'reviewBasis',prev->>'requestHash')
 THEN RAISE EXCEPTION 'Current simulation command was not the reviewed version' USING ERRCODE='40001'; END IF;
 c:=(b->'binding'->>'clientId')::uuid;g:=(b->>'engagementId')::uuid;h:=b->>'contentSha256';
 IF a='VERIFY' THEN
  op_id:=gen_random_uuid();object_id:=gen_random_uuid();verify_id:=row_id;
  PERFORM public.native_pbc_sim_copy_and_readback(b,object_id);
  at_time:=clock_timestamp();
  INSERT INTO public.background_operations(id,"firmId","clientId","engagementId",type,state,"attemptCount",result,"startedAt","updatedAt","completedAt")
  VALUES(op_id,f,c,g,'VerifySimulatedPbcTransfer.v1','COMPLETED',1,
    jsonb_build_object('mode','SIMULATED','objectId',object_id,'verificationId',verify_id,'contentSha256',h),at_time,at_time,at_time);
 ELSE
  op_id:=(b->'verification'->>'operationId')::uuid;object_id:=(b->'verification'->>'objectId')::uuid;
  verify_id:=(b->'verification'->>'verificationId')::uuid;at_time:=clock_timestamp();
 END IF;
 -- Recheck exact live deployment, current membership/latch and exact source under
 -- the same serialization guard immediately before publication.
 IF b IS DISTINCT FROM public.native_pbc_sim_basis(f,p,u,s,e,l,d,tv)
 THEN RAISE EXCEPTION 'Simulated publish scope changed' USING ERRCODE='40001'; END IF;
 INSERT INTO public."NativePbcVerifiedTransferEvent"(id,"firmId","clientId","engagementId","policyId","pbcRequestId","uploadId",
   "stageId","objectId","operationId","verificationId","previousEventId",action,state,"expectedRevision",revision,"uploadRevision",
   "actorUserId","actorSessionId","actorEpoch","requestId","contentSha256","reviewBasis","requestHash",binding,fields,"createdAt")
 VALUES(row_id,f,c,g,l,p,(b->>'uploadId')::uuid,(b->'binding'->>'stageId')::uuid,object_id,op_id,verify_id,(b->>'headId')::uuid,a,
   prev->>'nextState',(b->>'revision')::int,(prev->>'nextRevision')::int,(prev->>'nextUploadRevision')::int,
   u,s,e,q,h,expected_basis,expected_hash,b->'binding',fields,at_time)
 RETURNING * INTO r;
 RETURN public.native_pbc_sim_receipt(r);
END $$;

REVOKE ALL ON FUNCTION public.native_pbc_sim_basis(uuid,uuid,uuid,uuid,bigint,uuid,text,text),
 public.native_pbc_sim_copy_and_readback(jsonb,uuid),
 public.native_pbc_sim_preview(jsonb,uuid,uuid,bigint,uuid,text,jsonb),
 public.native_pbc_sim_receipt(public."NativePbcVerifiedTransferEvent"),
 public.native_pbc_sim_state(uuid,uuid,uuid,uuid,bigint,uuid,text,text),
 public.native_pbc_sim_prepare(uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,text,jsonb),
 public.native_pbc_sim_lookup(uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,text),
 public.native_pbc_sim_run(uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,text,jsonb,boolean,text,text),
 public.native_pbc_sim_policy_revoke_lock(),public.native_pbc_sim_operation_immutable(),
 public.native_pbc_sim_operation_lineage() FROM PUBLIC;
COMMIT;
