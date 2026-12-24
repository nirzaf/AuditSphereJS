-- Samples of ledger entries for a procedure of the workprogram: the draw, what each item showed, and the review (docs/parity D-P103).
BEGIN;
CREATE TABLE "AuditSample" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "procedureId" uuid NOT NULL,"batchId" uuid NOT NULL REFERENCES "ClientLedgerBatch"(id) ON DELETE RESTRICT,
 "accountCode" varchar(100) NOT NULL,
 side varchar(6) NOT NULL CHECK (side IN ('DEBIT','CREDIT')),
 method varchar(20) NOT NULL CHECK (method IN ('MONETARY_UNIT','SYSTEMATIC','STRATIFIED')),
 plan jsonb NOT NULL CHECK (jsonb_typeof(plan)='object'),
 objective varchar(1000) NOT NULL CHECK (length(btrim(objective))>=5),
 rationale varchar(2000) NOT NULL CHECK (length(btrim(rationale))>=5),
 tolerable numeric(20,6) NOT NULL CHECK (tolerable>0),
 "populationDigest" char(64) NOT NULL CHECK ("populationDigest"~'^[a-f0-9]{64}$'),
 selection jsonb NOT NULL CHECK (jsonb_typeof(selection)='object'),
 "createdBy" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT audit_sample_scope_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT audit_sample_engagement_fkey FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT audit_sample_procedure_fkey FOREIGN KEY ("firmId","clientId","engagementId","procedureId")
  REFERENCES "AuditWorkprogramProcedure"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE INDEX audit_sample_procedure ON "AuditSample" ("engagementId","procedureId");
CREATE TABLE "AuditSampleItem" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"sampleId" uuid NOT NULL,
 ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 2000),
 "ledgerLineId" uuid NOT NULL REFERENCES "ClientLedgerLine"(id) ON DELETE RESTRICT,
 amount numeric(20,6) NOT NULL CHECK (amount>0),
 stratum varchar(100),
 reason varchar(300) NOT NULL,
 CONSTRAINT audit_sample_item_scope_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT audit_sample_item_ordinal_key UNIQUE ("sampleId",ordinal),
 CONSTRAINT audit_sample_item_line_key UNIQUE ("sampleId","ledgerLineId"),
 CONSTRAINT audit_sample_item_sample_fkey FOREIGN KEY ("firmId","clientId","engagementId","sampleId")
  REFERENCES "AuditSample"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE "AuditSampleResult" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"itemId" uuid NOT NULL,
 revision integer NOT NULL CHECK (revision>0),
 deviation boolean NOT NULL,
 "auditedAmount" numeric(20,6),
 "workPerformed" varchar(4000) NOT NULL CHECK (length(btrim("workPerformed"))>=5),
 "evidenceReference" varchar(1000) NOT NULL CHECK (btrim("evidenceReference")<>''),
 "testedBy" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "testedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT audit_sample_result_revision_key UNIQUE ("itemId",revision),
 CONSTRAINT audit_sample_result_amount CHECK (deviation OR "auditedAmount" IS NULL),
 CONSTRAINT audit_sample_result_item_fkey FOREIGN KEY ("firmId","clientId","engagementId","itemId")
  REFERENCES "AuditSampleItem"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE "AuditSampleDecision" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"sampleId" uuid NOT NULL,
 decision varchar(9) NOT NULL CHECK (decision IN ('ACCEPTED','RETURNED','WITHDRAWN')),
 -- The results the reviewer read. A later result needs a new review.
 basis char(64) NOT NULL CHECK (basis~'^[a-f0-9]{64}$'),
 comment varchar(2000) NOT NULL CHECK (length(btrim(comment))>=5),
 "decidedBy" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "decidedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT audit_sample_decision_sample_fkey FOREIGN KEY ("firmId","clientId","engagementId","sampleId")
  REFERENCES "AuditSample"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE INDEX audit_sample_decision_sample ON "AuditSampleDecision" ("sampleId","decidedAt" DESC);

CREATE FUNCTION public.audit_sample_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE target uuid;
BEGIN
 IF TG_TABLE_NAME='AuditSampleItem' THEN
  IF NOT EXISTS (SELECT FROM public."AuditSample" s JOIN public."ClientLedgerLine" l ON l."batchId"=s."batchId" AND l."accountCode"=s."accountCode"
    WHERE s.id=NEW."sampleId" AND l.id=NEW."ledgerLineId" AND NEW.amount=CASE s.side WHEN 'DEBIT' THEN l."functionalAmount" ELSE -l."functionalAmount" END)
   THEN RAISE EXCEPTION 'The item is not an entry of this population' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 target:=CASE TG_TABLE_NAME WHEN 'AuditSampleDecision' THEN (to_jsonb(NEW)->>'sampleId')::uuid
  ELSE (SELECT i."sampleId" FROM public."AuditSampleItem" i WHERE i.id=(to_jsonb(NEW)->>'itemId')::uuid) END;
 PERFORM id FROM public."AuditSample" WHERE id=target FOR SHARE;
 IF EXISTS (SELECT FROM public."AuditSampleDecision" d WHERE d."sampleId"=target AND d.decision='WITHDRAWN')
  THEN RAISE EXCEPTION 'The sample was withdrawn' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='AuditSampleDecision' THEN
  IF EXISTS (SELECT FROM public."AuditSample" s WHERE s.id=target AND s."createdBy"=(to_jsonb(NEW)->>'decidedBy')::uuid)
   OR EXISTS (SELECT FROM public."AuditSampleResult" r JOIN public."AuditSampleItem" i ON i.id=r."itemId"
    WHERE i."sampleId"=target AND r."testedBy"=(to_jsonb(NEW)->>'decidedBy')::uuid)
   THEN RAISE EXCEPTION 'Nobody reviews their own sample' USING ERRCODE='23514'; END IF;
  -- What a sample found cannot disappear with it.
  IF NEW.decision='WITHDRAWN' AND EXISTS (SELECT FROM public."AuditSampleResult" r JOIN public."AuditSampleItem" i ON i.id=r."itemId"
    WHERE i."sampleId"=target AND r.deviation)
   THEN RAISE EXCEPTION 'A sample with exceptions stays' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.audit_sample_guard() FROM PUBLIC;
CREATE TRIGGER audit_sample_item_guard BEFORE INSERT ON "AuditSampleItem" FOR EACH ROW EXECUTE FUNCTION public.audit_sample_guard();
CREATE TRIGGER audit_sample_result_guard BEFORE INSERT ON "AuditSampleResult" FOR EACH ROW EXECUTE FUNCTION public.audit_sample_guard();
CREATE TRIGGER audit_sample_decision_guard BEFORE INSERT ON "AuditSampleDecision" FOR EACH ROW EXECUTE FUNCTION public.audit_sample_guard();
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['AuditSample','AuditSampleItem','AuditSampleResult','AuditSampleDecision'] LOOP
  EXECUTE format('CREATE TRIGGER audit_sample_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation()',t);
  EXECUTE format('CREATE TRIGGER closed_file_read_only BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change()',t);
 END LOOP;
END $$;
COMMIT;
