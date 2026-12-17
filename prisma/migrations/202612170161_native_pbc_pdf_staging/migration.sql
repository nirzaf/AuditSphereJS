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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF'
));
CREATE TABLE "NativePbcPdfUpload" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "pbcRequestId" uuid NOT NULL UNIQUE,"portalUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
 "initialSessionId" uuid NOT NULL,"requestId" uuid NOT NULL,
 "termsReceiptId" uuid NOT NULL REFERENCES "NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
 "termsDigest" char(64) NOT NULL,"fileName" varchar(120) NOT NULL,
 "declaredByteCount" integer NOT NULL CHECK("declaredByteCount" BETWEEN 1 AND 2097152),
 "declaredSha256" char(64) NOT NULL,"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_pbc_pdf_scope_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT native_pbc_pdf_request_key UNIQUE ("firmId","portalUserId","requestId"),
 CONSTRAINT "NativePbcPdfUpload_firmId_clientId_engagementId_pbcRequest_fkey" FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId") REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE "NativePbcPdfCapability" (
 "uploadId" uuid NOT NULL REFERENCES "NativePbcPdfUpload"(id) ON DELETE RESTRICT,
 ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 100),
 "portalUserId" uuid NOT NULL,"portalSessionId" uuid NOT NULL,
 "capabilityHash" char(64) NOT NULL,"transportHash" char(64) NOT NULL UNIQUE,"expiresAt" timestamptz(6) NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY("uploadId",ordinal)
);
CREATE TABLE "NativePbcPdfChunk" (
 "uploadId" uuid NOT NULL REFERENCES "NativePbcPdfUpload"(id) ON DELETE RESTRICT,
 "chunkIndex" integer NOT NULL CHECK("chunkIndex" BETWEEN 0 AND 15),
 "uploadOffset" integer NOT NULL CHECK("uploadOffset">=0),
 "byteCount" integer NOT NULL CHECK("byteCount" BETWEEN 1 AND 524288),
 "contentSha256" char(64) NOT NULL, bytes bytea NOT NULL,
 "portalUserId" uuid NOT NULL,"portalSessionId" uuid NOT NULL,
 "capabilityOrdinal" integer NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY("uploadId","chunkIndex"),
 FOREIGN KEY("uploadId","capabilityOrdinal") REFERENCES "NativePbcPdfCapability"("uploadId",ordinal) ON DELETE RESTRICT
);
CREATE TABLE "NativePbcPdfStage" (
 "uploadId" uuid PRIMARY KEY REFERENCES "NativePbcPdfUpload"(id) ON DELETE RESTRICT,
 "stageId" uuid NOT NULL UNIQUE,
 "staffUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,"staffSessionId" uuid NOT NULL,"staffEpoch" bigint NOT NULL,
 "expectedRevision" integer NOT NULL,"finalRevision" integer NOT NULL CHECK("finalRevision"="expectedRevision"+1),
 "contentSha256" char(64) NOT NULL,"bytesFingerprint" char(64) NOT NULL,
 admission varchar(25) NOT NULL CHECK(admission='LOCAL_PDF_READABILITY_V1'),
 reviewed boolean NOT NULL CHECK(reviewed),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE "NativeParkedPbcPdfTransfer" (
 "uploadId" uuid PRIMARY KEY REFERENCES "NativePbcPdfStage"("uploadId") ON DELETE RESTRICT,
 "pbcRequestId" uuid NOT NULL,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 state varchar(6) NOT NULL DEFAULT 'QUEUED' CHECK(state='QUEUED'),
 "dispatchEnabled" boolean NOT NULL DEFAULT false CHECK(NOT "dispatchEnabled"),
 "contentSha256" char(64) NOT NULL,"createdAt" timestamptz(6) NOT NULL,
 CONSTRAINT "NativeParkedPbcPdfTransfer_firmId_clientId_engagementId_pb_fkey" FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId") REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

CREATE FUNCTION public.native_pbc_pdf_reviewer(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,p uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE basis jsonb;
BEGIN
 basis:=public.native_shared_pbc_context(f,c,g);
 IF NOT EXISTS(SELECT 1 FROM public."NativeSharedPbcEvent" x
  WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."reviewerUserId")=(f,c,g,p,u)
    AND x."activationId"::text=basis->>'activationId' AND x.action='PUBLISH')
  THEN RAISE EXCEPTION 'The exact named PBC reviewer is required' USING ERRCODE='42501'; END IF;
 PERFORM public.native_shared_pbc_staff(f,c,g,u,s,e,true);
 PERFORM id FROM public."RoleGrant" x WHERE x."firmId"=f AND x."userId"=u AND x.capability='NATIVE_PBC_STAGE_PDF'
  AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
  AND (x."engagementId"=g OR x."engagementId" IS NULL)
  AND x."revokedAt" IS NULL AND x."grantedAt"<=clock_timestamp() AND (x."expiresAt" IS NULL OR x."expiresAt">clock_timestamp())
 ORDER BY id LIMIT 1 FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Local PDF staging is not granted' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION public.native_pbc_pdf_participant(f uuid,c uuid,g uuid,u uuid,s uuid,p uuid,r uuid,d text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE reviewer uuid;
BEGIN
 PERFORM public.native_shared_pbc_participant(f,c,g,u,s,p,r,d);
 SELECT "reviewerUserId" INTO STRICT reviewer FROM public."NativeSharedPbcEvent"
   WHERE ("firmId","clientId","engagementId",id)=(f,c,g,p) AND action='PUBLISH';
 PERFORM public.native_pbc_pdf_reviewer(f,c,g,reviewer,NULL,NULL,p);
END $$;

CREATE FUNCTION public.native_pbc_pdf_bytes(x uuid) RETURNS TABLE(content bytea, amount integer, sha text, fingerprint text, chunks integer, revision integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT pack.content,octet_length(pack.content),encode(public.digest(pack.content,'sha256'),'hex'),
   public.native_manual_procedure_hash(pack.pins),pack.chunks,
   pack.chunks+coalesce((SELECT max(c.ordinal) FROM public."NativePbcPdfCapability" c WHERE c."uploadId"=x),0)
 FROM (
   SELECT string_agg(z.bytes,''::bytea ORDER BY z."chunkIndex") AS content,
     jsonb_agg(jsonb_build_array(z."chunkIndex",z."uploadOffset",z."byteCount",z."contentSha256") ORDER BY z."chunkIndex") AS pins,
     count(*)::int AS chunks
   FROM public."NativePbcPdfChunk" z WHERE z."uploadId"=x
 ) pack
$$;

CREATE FUNCTION public.native_pbc_pdf_client_status(x uuid,u uuid,s uuid,presented text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public."NativePbcPdfUpload"%ROWTYPE; h public."NativePbcPdfCapability"%ROWTYPE; staged public."NativePbcPdfStage"%ROWTYPE;
 n int; total int;
BEGIN
 SELECT * INTO a FROM public."NativePbcPdfUpload" WHERE id=x AND "portalUserId"=u;
 IF NOT FOUND OR s IS NULL THEN RAISE EXCEPTION 'Exact upload unavailable' USING ERRCODE='42501'; END IF;
 PERFORM public.native_pbc_pdf_participant(a."firmId",a."clientId",a."engagementId",u,s,a."pbcRequestId",a."termsReceiptId",a."termsDigest");
 SELECT * INTO h FROM public."NativePbcPdfCapability" c WHERE c."uploadId"=x ORDER BY ordinal DESC LIMIT 1;
 SELECT * INTO staged FROM public."NativePbcPdfStage" z WHERE z."uploadId"=x;
 IF presented IS NOT NULL AND (presented!~'^[a-f0-9]{64}$' OR h."capabilityHash"::text IS DISTINCT FROM presented
  OR h."portalSessionId" IS DISTINCT FROM s OR h."expiresAt"<=clock_timestamp() OR staged."uploadId" IS NOT NULL)
  THEN RAISE EXCEPTION 'Current bound upload capability is required' USING ERRCODE='42501'; END IF;
 SELECT count(*)::int,coalesce(sum(c."byteCount"),0)::int INTO n,total FROM public."NativePbcPdfChunk" c WHERE c."uploadId"=x;
 RETURN jsonb_build_object('state',CASE WHEN staged."uploadId" IS NOT NULL THEN 'STAGED' WHEN n>0 THEN 'CHUNKING' ELSE 'STARTED' END,
   'receivedByteCount',total,'nextChunkIndex',n,'revision',coalesce(staged."finalRevision",n+coalesce(h.ordinal,0)),'capabilityOrdinal',h.ordinal);
END $$;

CREATE FUNCTION public.native_pbc_pdf_staff_read(x uuid,f uuid,u uuid,s uuid,e bigint,need_staged boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public."NativePbcPdfUpload"%ROWTYPE; st public."NativePbcPdfStage"%ROWTYPE; p public."NativeSharedPbcEvent"%ROWTYPE; d record;
BEGIN
 SELECT * INTO a FROM public."NativePbcPdfUpload" WHERE id=x AND "firmId"=f;
 IF NOT FOUND OR s IS NULL THEN RAISE EXCEPTION 'Exact upload unavailable' USING ERRCODE='42501'; END IF;
 PERFORM public.native_pbc_pdf_reviewer(f,a."clientId",a."engagementId",u,s,e,a."pbcRequestId");
 SELECT * INTO STRICT p FROM public."NativeSharedPbcEvent" WHERE id=a."pbcRequestId" AND action='PUBLISH';
 IF public.native_portal_journal_member(f,a."clientId",a."engagementId",p."recipientMembershipId",
    a."termsReceiptId",a."termsDigest",NULL,NULL) IS DISTINCT FROM p."recipientMembershipVersion"
  THEN RAISE EXCEPTION 'Exact current consented request unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO st FROM public."NativePbcPdfStage" WHERE "uploadId"=x;
 IF need_staged AND st."uploadId" IS NULL THEN RAISE EXCEPTION 'Only retained staged local bytes can be downloaded' USING ERRCODE='23514'; END IF;
 SELECT * INTO d FROM public.native_pbc_pdf_bytes(x);
 IF coalesce(d.amount,0)<>a."declaredByteCount" OR d.sha IS DISTINCT FROM a."declaredSha256"::text
  OR (st."uploadId" IS NOT NULL AND (st."bytesFingerprint"::text,st."contentSha256"::text) IS DISTINCT FROM (d.fingerprint,d.sha))
  THEN RAISE EXCEPTION 'Exact staged content integrity not proven' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('bytesHex',encode(d.content,'hex'),'contentSha256',d.sha,'bytesFingerprint',d.fingerprint,
   'byteCount',d.amount,'revision',coalesce(st."finalRevision",d.revision),'staged',st."uploadId" IS NOT NULL);
END $$;
CREATE FUNCTION public.native_pbc_pdf_start_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Fresh upload transaction required' USING ERRCODE='40001'; END IF;
 IF NEW."fileName"!~*'^[a-z0-9][a-z0-9 _.-]{0,111}\.pdf$' OR position('..' in NEW."fileName")>0
  OR NEW."declaredSha256"!~'^[a-f0-9]{64}$' OR NEW."requestId"='00000000-0000-0000-0000-000000000000'
  THEN RAISE EXCEPTION 'Bounded PDF upload metadata required' USING ERRCODE='22023'; END IF;
 PERFORM public.native_pbc_pdf_participant(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."portalUserId",
   NEW."initialSessionId",NEW."pbcRequestId",NEW."termsReceiptId",NEW."termsDigest");
 PERFORM pg_advisory_xact_lock(hashtextextended('native-pbc-pdf-quota-v1:'||NEW."firmId"::text,0));
 IF (SELECT coalesce(sum(x."declaredByteCount"),0) FROM public."NativePbcPdfUpload" x WHERE x."firmId"=NEW."firmId")
    +NEW."declaredByteCount">209715200
  THEN RAISE EXCEPTION 'Firm local PDF staging limit reached' USING ERRCODE='54000'; END IF;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION public.native_pbc_pdf_issue_cap(x uuid,u uuid,s uuid,h text,transport text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current jsonb; seq int;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR h IS NULL OR h!~'^[a-f0-9]{64}$' OR transport IS NULL OR transport!~'^[a-f0-9]{64}$' THEN
  RAISE EXCEPTION 'Fresh capability request required' USING ERRCODE='22023'; END IF;
 current:=public.native_pbc_pdf_client_status(x,u,s,NULL);
 IF current->>'state'='STAGED' THEN RAISE EXCEPTION 'Completed PDF cannot be resumed' USING ERRCODE='23514'; END IF;
 seq:=coalesce((current->>'capabilityOrdinal')::int,0)+1;
 IF seq>100 THEN RAISE EXCEPTION 'Upload resume limit reached' USING ERRCODE='23514'; END IF;
 INSERT INTO public."NativePbcPdfCapability"("uploadId",ordinal,"portalUserId","portalSessionId","capabilityHash","transportHash","expiresAt")
 VALUES(x,seq,u,s,h,transport,clock_timestamp()+interval '1 hour');
 RETURN public.native_pbc_pdf_client_status(x,u,s,NULL);
END $$;

CREATE FUNCTION public.native_pbc_pdf_append_chunk(x uuid,u uuid,s uuid,h text,i integer,o integer,d text,b bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE cur jsonb; prior public."NativePbcPdfChunk"%ROWTYPE; declared integer; n integer;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR h IS NULL OR i IS NULL OR o IS NULL OR i<0 OR i>15 OR o<0
  OR b IS NULL OR octet_length(b) NOT BETWEEN 1 AND 524288 OR d IS NULL OR d!~'^[a-f0-9]{64}$'
  OR encode(public.digest(b,'sha256'),'hex') IS DISTINCT FROM d
  THEN RAISE EXCEPTION 'Exact chunk integrity is required' USING ERRCODE='22023'; END IF;
 cur:=public.native_pbc_pdf_client_status(x,u,s,h);
 SELECT "declaredByteCount" INTO STRICT declared FROM public."NativePbcPdfUpload" WHERE id=x;
 n:=octet_length(b);
 SELECT * INTO prior FROM public."NativePbcPdfChunk" WHERE ("uploadId","chunkIndex")=(x,i);
 IF FOUND THEN
  IF (prior."uploadOffset",prior."byteCount",prior."contentSha256"::text,prior.bytes) IS DISTINCT FROM (o,n,d,b)
    THEN RAISE EXCEPTION 'An existing chunk index cannot be replaced' USING ERRCODE='23505'; END IF;
 ELSE
  IF i<>(cur->>'nextChunkIndex')::int OR o<>(cur->>'receivedByteCount')::int OR o+n>declared
    THEN RAISE EXCEPTION 'Exact next chunk offset is required' USING ERRCODE='40001'; END IF;
  INSERT INTO public."NativePbcPdfChunk"("uploadId","chunkIndex","uploadOffset","byteCount","contentSha256",bytes,
    "portalUserId","portalSessionId","capabilityOrdinal") VALUES(x,i,o,n,d,b,u,s,(cur->>'capabilityOrdinal')::int);
 END IF;
 RETURN jsonb_build_object('uploadId',x,'chunkIndex',i,'offset',o,'byteCount',n,'state','CHUNKING');
END $$;

CREATE FUNCTION public.native_pbc_pdf_stage_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public."NativePbcPdfUpload"%ROWTYPE; proof jsonb; content bytea;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR NOT NEW.reviewed
  THEN RAISE EXCEPTION 'Fresh reviewed PDF staging required' USING ERRCODE='22023'; END IF;
 SELECT * INTO a FROM public."NativePbcPdfUpload" WHERE id=NEW."uploadId";
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact PDF intent unavailable' USING ERRCODE='42501'; END IF;
 proof:=public.native_pbc_pdf_staff_read(a.id,a."firmId",NEW."staffUserId",NEW."staffSessionId",NEW."staffEpoch",false);
 content:=decode(proof->>'bytesHex','hex');
 IF (proof->>'staged')::boolean OR NEW."expectedRevision" IS DISTINCT FROM (proof->>'revision')::int
  OR NEW."contentSha256" IS DISTINCT FROM proof->>'contentSha256'
  OR NEW."bytesFingerprint" IS DISTINCT FROM proof->>'bytesFingerprint'
  THEN RAISE EXCEPTION 'Exact upload revision changed' USING ERRCODE='40001'; END IF;
 IF substring(content FROM 1 FOR 5)<>convert_to('%PDF-','UTF8') OR
  position(convert_to('%%EOF','UTF8') IN substring(content FROM greatest(1,octet_length(content)-1024)))=0
  THEN RAISE EXCEPTION 'The staged bytes are not bounded PDF content' USING ERRCODE='23514'; END IF;
 NEW."finalRevision":=NEW."expectedRevision"+1;
 NEW."createdAt":=clock_timestamp(); NEW."stageId":=gen_random_uuid();
 RETURN NEW;
END $$;

CREATE FUNCTION public.native_pbc_pdf_park_transfer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public."NativeParkedPbcPdfTransfer"("uploadId","pbcRequestId","firmId","clientId","engagementId","contentSha256","createdAt")
  SELECT a.id,a."pbcRequestId",a."firmId",a."clientId",a."engagementId",NEW."contentSha256",NEW."createdAt"
  FROM public."NativePbcPdfUpload" a WHERE a.id=NEW."uploadId";
 RETURN NULL;
END $$;
CREATE TRIGGER native_pbc_pdf_start BEFORE INSERT ON "NativePbcPdfUpload"
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_pdf_start_guard();
CREATE TRIGGER native_pbc_pdf_stage BEFORE INSERT ON "NativePbcPdfStage"
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_pdf_stage_guard();
CREATE TRIGGER native_pbc_pdf_park AFTER INSERT ON "NativePbcPdfStage"
 FOR EACH ROW EXECUTE FUNCTION public.native_pbc_pdf_park_transfer();
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['NativePbcPdfUpload','NativePbcPdfCapability','NativePbcPdfChunk','NativePbcPdfStage','NativeParkedPbcPdfTransfer'] LOOP
  EXECUTE format('CREATE TRIGGER native_pbc_pdf_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation()',t);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_reviewer(uuid,uuid,uuid,uuid,uuid,bigint,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_participant(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_bytes(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_client_status(uuid,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_staff_read(uuid,uuid,uuid,uuid,bigint,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_start_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_issue_cap(uuid,uuid,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_append_chunk(uuid,uuid,uuid,text,integer,integer,text,bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_stage_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_park_transfer() FROM PUBLIC;
CREATE FUNCTION public.native_pbc_pdf_staff_summary(x uuid,f uuid,u uuid,s uuid,e bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public."NativePbcPdfUpload"%ROWTYPE; st public."NativePbcPdfStage"%ROWTYPE; caps int;n int;total int;
BEGIN
 SELECT * INTO a FROM public."NativePbcPdfUpload" WHERE id=x AND "firmId"=f;
 IF NOT FOUND OR s IS NULL THEN RAISE EXCEPTION 'Exact upload unavailable' USING ERRCODE='42501'; END IF;
 PERFORM public.native_pbc_pdf_reviewer(f,a."clientId",a."engagementId",u,s,e,a."pbcRequestId");
 SELECT * INTO st FROM public."NativePbcPdfStage" WHERE "uploadId"=x;
 SELECT coalesce(max(ordinal),0) INTO caps FROM public."NativePbcPdfCapability" WHERE "uploadId"=x;
 SELECT count(*)::int,coalesce(sum("byteCount"),0)::int INTO n,total FROM public."NativePbcPdfChunk" WHERE "uploadId"=x;
 RETURN jsonb_build_object('state',CASE WHEN st."uploadId" IS NOT NULL THEN 'STAGED' WHEN n>0 THEN 'CHUNKING' ELSE 'STARTED' END,
   'receivedByteCount',total,'nextChunkIndex',n,'revision',coalesce(st."finalRevision",n+caps),'capabilityOrdinal',null);
END $$;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_staff_summary(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC;
CREATE FUNCTION public.native_pbc_pdf_transport(x uuid,transport text,csrf text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c public."NativePbcPdfCapability"%ROWTYPE; a public."NativePbcPdfUpload"%ROWTYPE;
BEGIN
 IF transport IS NULL OR transport!~'^[a-f0-9]{64}$' OR csrf IS NULL OR csrf!~'^[a-f0-9]{64}$'
  THEN RAISE EXCEPTION 'Purpose-bound upload authorization unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM public."NativePbcPdfUpload" WHERE id=x;
 IF NOT FOUND THEN RAISE EXCEPTION 'Purpose-bound upload authorization unavailable' USING ERRCODE='42501'; END IF;
 PERFORM public.native_shared_pbc_context(a."firmId",a."clientId",a."engagementId");
 SELECT * INTO c FROM public."NativePbcPdfCapability" WHERE "uploadId"=x ORDER BY ordinal DESC LIMIT 1;
 IF NOT FOUND OR c."transportHash"::text IS DISTINCT FROM transport OR c."expiresAt"<=clock_timestamp()
   OR EXISTS(SELECT 1 FROM public."NativePbcPdfStage" st WHERE st."uploadId"=x)
   OR NOT EXISTS(SELECT 1 FROM public."PortalSession" ps WHERE (ps.id,ps."portalUserId",ps."csrfHash")=(c."portalSessionId",c."portalUserId",csrf)
     AND NOT ps."mustChangePassword" AND ps."revokedAt" IS NULL AND ps."expiresAt">clock_timestamp() AT TIME ZONE 'UTC')
  THEN RAISE EXCEPTION 'Purpose-bound upload authorization unavailable' USING ERRCODE='42501'; END IF;
 PERFORM public.native_pbc_pdf_participant(a."firmId",a."clientId",a."engagementId",c."portalUserId",c."portalSessionId",
     a."pbcRequestId",a."termsReceiptId",a."termsDigest");
 RETURN jsonb_build_object('portalUserId',c."portalUserId",'sessionId',c."portalSessionId");
END $$;
REVOKE ALL ON FUNCTION public.native_pbc_pdf_transport(uuid,text,text) FROM PUBLIC;
CREATE FUNCTION public.native_pbc_pdf_requires_initial_cap() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."NativePbcPdfCapability" c WHERE c."uploadId"=NEW.id AND c.ordinal=1
   AND c."portalUserId"=NEW."portalUserId" AND c."portalSessionId"=NEW."initialSessionId")
  THEN RAISE EXCEPTION 'The exact initial capability receipt is required in the upload transaction' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER native_pbc_pdf_requires_initial_cap AFTER INSERT ON "NativePbcPdfUpload"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.native_pbc_pdf_requires_initial_cap();
REVOKE ALL ON FUNCTION public.native_pbc_pdf_requires_initial_cap() FROM PUBLIC;
COMMIT;
