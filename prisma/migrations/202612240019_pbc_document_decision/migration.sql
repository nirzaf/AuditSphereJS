-- A client's PDF for a request is accepted as evidence or sent back with a reason (docs/parity D-P99).
BEGIN;
CREATE TABLE "PbcDocumentDecision" (
 "uploadId" uuid PRIMARY KEY REFERENCES "NativePbcPdfStage"("uploadId") ON DELETE RESTRICT,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"pbcRequestId" uuid NOT NULL,
 "contentSha256" char(64) NOT NULL,
 decision varchar(8) NOT NULL CHECK (decision IN ('ACCEPTED','RETURNED')),
 reason varchar(2000),
 "documentId" uuid UNIQUE REFERENCES "Document"(id) ON DELETE RESTRICT,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL,
 "decidedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT pbc_document_decision_scope_fkey FOREIGN KEY ("firmId","clientId","engagementId","pbcRequestId")
  REFERENCES "NativeSharedPbcEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT pbc_document_decision_shape CHECK ((decision='ACCEPTED' AND "documentId" IS NOT NULL AND reason IS NULL)
  OR (decision='RETURNED' AND "documentId" IS NULL AND length(btrim(reason))>=5))
);
CREATE INDEX pbc_document_decision_request ON "PbcDocumentDecision" ("pbcRequestId");

-- The named reviewer of the request decides on exactly the checked file. An accepted file is filed as a document of this engagement.
CREATE FUNCTION public.pbc_document_decision_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public."NativePbcPdfUpload"%ROWTYPE; proof jsonb;
BEGIN
 SELECT * INTO a FROM public."NativePbcPdfUpload" WHERE id=NEW."uploadId" AND "firmId"=NEW."firmId";
 IF NOT FOUND THEN RAISE EXCEPTION 'The uploaded file is unavailable' USING ERRCODE='42501'; END IF;
 proof:=public.native_pbc_pdf_staff_read(a.id,a."firmId",NEW."actorUserId",NEW."actorSessionId",NEW."actorEpoch",true);
 IF (NEW."clientId",NEW."engagementId",NEW."pbcRequestId",NEW."contentSha256"::text)
   IS DISTINCT FROM (a."clientId",a."engagementId",a."pbcRequestId",proof->>'contentSha256')
  THEN RAISE EXCEPTION 'The decision names another file' USING ERRCODE='40001'; END IF;
 IF NEW."documentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public."Document" d
   WHERE d.id=NEW."documentId" AND d."engagementId"=NEW."engagementId" AND d.sha256=NEW."contentSha256"::text)
  THEN RAISE EXCEPTION 'The filed document is not this file' USING ERRCODE='23514'; END IF;
 NEW."decidedAt":=clock_timestamp();
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.pbc_document_decision_guard() FROM PUBLIC;
CREATE TRIGGER pbc_document_decision_guard BEFORE INSERT ON "PbcDocumentDecision" FOR EACH ROW EXECUTE FUNCTION public.pbc_document_decision_guard();
CREATE TRIGGER pbc_document_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "PbcDocumentDecision"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER closed_file_read_only BEFORE INSERT OR UPDATE OR DELETE ON "PbcDocumentDecision"
 FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change();

-- One open file per request: after a return the client sends another one. Files up to 8 MB fit the 16 parts of the transfer.
-- The limit of the firm counts files that still wait for a decision, so finished requests free their share.
ALTER TABLE "NativePbcPdfUpload" DROP CONSTRAINT "NativePbcPdfUpload_pbcRequestId_key";
CREATE INDEX "NativePbcPdfUpload_pbcRequestId_createdAt_idx" ON "NativePbcPdfUpload" ("pbcRequestId","createdAt" DESC);
ALTER TABLE "NativePbcPdfUpload" DROP CONSTRAINT "NativePbcPdfUpload_declaredByteCount_check";
ALTER TABLE "NativePbcPdfUpload" ADD CONSTRAINT "NativePbcPdfUpload_declaredByteCount_check" CHECK ("declaredByteCount" BETWEEN 1 AND 8388608);
CREATE OR REPLACE FUNCTION public.native_pbc_pdf_start_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Fresh upload transaction required' USING ERRCODE='40001'; END IF;
 IF NEW."fileName"!~*'^[a-z0-9][a-z0-9 _.-]{0,111}\.pdf$' OR position('..' in NEW."fileName")>0
  OR NEW."declaredSha256"!~'^[a-f0-9]{64}$' OR NEW."requestId"='00000000-0000-0000-0000-000000000000'
  THEN RAISE EXCEPTION 'Bounded PDF upload metadata required' USING ERRCODE='22023'; END IF;
 PERFORM public.native_pbc_pdf_participant(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."portalUserId",
   NEW."initialSessionId",NEW."pbcRequestId",NEW."termsReceiptId",NEW."termsDigest");
 PERFORM pg_advisory_xact_lock(hashtextextended('native-pbc-pdf-quota-v1:'||NEW."firmId"::text,0));
 IF EXISTS (SELECT 1 FROM public."NativePbcPdfUpload" x WHERE x."pbcRequestId"=NEW."pbcRequestId"
   AND NOT EXISTS (SELECT 1 FROM public."PbcDocumentDecision" d WHERE d."uploadId"=x.id AND d.decision='RETURNED'))
  THEN RAISE EXCEPTION 'The request already has a file' USING ERRCODE='23514'; END IF;
 IF (SELECT coalesce(sum(x."declaredByteCount"),0) FROM public."NativePbcPdfUpload" x WHERE x."firmId"=NEW."firmId"
    AND NOT EXISTS (SELECT 1 FROM public."PbcDocumentDecision" d WHERE d."uploadId"=x.id))+NEW."declaredByteCount">1073741824
  THEN RAISE EXCEPTION 'Firm local PDF staging limit reached' USING ERRCODE='54000'; END IF;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

-- A firm may ask for two people when it accepts a client (docs/parity D-P102). One is the rule of the requirements.
INSERT INTO "FirmSettingLimit" (category, key, min, max, decimals, levels) VALUES
  ('QUALITY', 'acceptancePeople', 1, 2, 0, '{FIRM}');
COMMIT;
