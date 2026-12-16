BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT','NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW'
));



CREATE TABLE "NativeOperationalInvoiceSubmission" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL,
 kind varchar(8) NOT NULL CHECK (kind IN ('SALES','PURCHASE')),
 "invoiceId" uuid NOT NULL, "draftId" uuid NOT NULL, "draftRevision" bigint NOT NULL CHECK ("draftRevision">0),
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "commandId" uuid NOT NULL CHECK ("commandId"<>'00000000-0000-0000-0000-000000000000'),
 "authorityEngagementId" uuid NOT NULL,
 "controlRoleId" uuid NOT NULL, "controlRoleDecisionId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "chartVersionId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "journalId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "journalSubmittedRevision" bigint NOT NULL DEFAULT 0 CHECK ("journalSubmittedRevision">=2),
 "journalNumber" text NOT NULL DEFAULT '',
 "journalDescription" text NOT NULL DEFAULT '',
 "noTaxReason" varchar(2000) NOT NULL, "sourceBasis" varchar(2000) NOT NULL,
 "previewDigest" char(64) NOT NULL CHECK ("previewDigest" ~ '^[a-f0-9]{64}$'),
 "intentHash" char(64) NOT NULL CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
 manifest jsonb NOT NULL DEFAULT '{}', "manifestHash" char(64) NOT NULL DEFAULT repeat('0',64),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_invoice_submission_command UNIQUE ("firmId","clientId",kind,"actorId","commandId"),
 CONSTRAINT native_invoice_one_submission_per_draft UNIQUE ("firmId","clientId",kind,"invoiceId","draftRevision"),
 CONSTRAINT native_invoice_submission_journal_revision UNIQUE ("journalId","journalSubmittedRevision"),
 CONSTRAINT native_invoice_submission_exact UNIQUE ("firmId","clientId",kind,id),
 CONSTRAINT native_invoice_submission_exact_chart UNIQUE ("firmId","clientId",id,"chartVersionId"),
 CONSTRAINT native_invoice_submission_draft_fk FOREIGN KEY ("firmId","clientId",kind,"invoiceId","draftId","draftRevision")
 REFERENCES "NativeOperationalInvoiceDraft"("firmId","clientId",kind,"invoiceId",id,revision) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_submission_role_fk FOREIGN KEY ("firmId","clientId","controlRoleId")
 REFERENCES "NativeClientAccountRoleConfiguration"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_submission_decision_fk FOREIGN KEY ("controlRoleDecisionId")
 REFERENCES "NativeClientAccountRoleDecision"(id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_submission_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
 REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE TABLE "NativeOperationalInvoiceSubmissionLine" (
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "submissionId" uuid NOT NULL, "chartVersionId" uuid NOT NULL,
 "lineNumber" integer NOT NULL CHECK ("lineNumber" BETWEEN 1 AND 101),
 "accountId" uuid NOT NULL, "accountCode" text NOT NULL, "accountName" text NOT NULL, description text NOT NULL,
 debit numeric(19,6) NOT NULL, credit numeric(19,6) NOT NULL,
 PRIMARY KEY ("submissionId","lineNumber"),
 CHECK ((debit>0 AND credit=0) OR (credit>0 AND debit=0)),
 CONSTRAINT native_invoice_sub_line_submission_fk FOREIGN KEY ("firmId","clientId","submissionId","chartVersionId")
 REFERENCES "NativeOperationalInvoiceSubmission"("firmId","clientId",id,"chartVersionId") ON DELETE RESTRICT,
 CONSTRAINT native_invoice_sub_line_account_fk FOREIGN KEY ("firmId","clientId","chartVersionId","accountId")
 REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT
);
CREATE TABLE "NativeOperationalInvoiceReturn" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL,
 kind varchar(8) NOT NULL CHECK (kind IN ('SALES','PURCHASE')), "submissionId" uuid NOT NULL UNIQUE,
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "commandId" uuid NOT NULL CHECK ("commandId"<>'00000000-0000-0000-0000-000000000000'),
 "authorityEngagementId" uuid NOT NULL, reason varchar(2000) NOT NULL, "duplicateResolutionReason" varchar(2000) NOT NULL,
 "previewDigest" char(64) NOT NULL CHECK ("previewDigest" ~ '^[a-f0-9]{64}$'),
 "intentHash" char(64) NOT NULL CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
 "journalRevision" bigint NOT NULL DEFAULT 0 CHECK ("journalRevision">2),
 "reviewContextJson" text NOT NULL DEFAULT '',
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_invoice_return_exact_unique UNIQUE ("firmId","clientId",kind,"submissionId"),
 CONSTRAINT native_invoice_return_command UNIQUE ("firmId","clientId",kind,"actorId","commandId"),
 CONSTRAINT native_invoice_return_exact_submission_fk FOREIGN KEY ("firmId","clientId",kind,"submissionId")
 REFERENCES "NativeOperationalInvoiceSubmission"("firmId","clientId",kind,id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_return_exact_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
 REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE TRIGGER native_invoice_submission_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalInvoiceSubmission"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_invoice_submission_line_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalInvoiceSubmissionLine"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_invoice_return_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalInvoiceReturn"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION native_operational_invoice_submit_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,bigint,uuid,text,text,text)
 RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('native-invoice-submit-v1',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)::text,'UTF8')),'hex')
$$;
CREATE FUNCTION native_operational_invoice_return_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,text,text,text)
 RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('native-invoice-return-v1',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)::text,'UTF8')),'hex')
$$;

-- Scope checks deliberately use client/firm-wide grants, not a broad staff role by itself.
CREATE FUNCTION native_invoice_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,
 p_review boolean,p_seat uuid DEFAULT NULL) RETURNS boolean
 LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz:=statement_timestamp();
BEGIN
 IF p_epoch IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=p_actor),0) OR NOT EXISTS (
 SELECT FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(m."firmId",m."clientId",m."engagementId")
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId")=(p_firm,p_client)
 AND (p_seat IS NULL OR m."engagementId"=p_seat)
 AND (u.role IN ('REVIEWER','APPROVER') OR (NOT p_review AND u.role='PREPARER'))
 ) THEN RETURN false; END IF;
 FOREACH permission IN ARRAY (CASE WHEN p_review THEN ARRAY['FIELDWORK_WRITE','NATIVE_INVOICE_REVIEW']
 ELSE ARRAY['FIELDWORK_WRITE','NATIVE_INVOICE_DRAFT','COUNTERPARTY_MANAGE','NATIVE_INVOICE_SUBMIT'] END) LOOP
 IF NOT EXISTS (SELECT FROM public."RoleGrant" g WHERE g."userId"=p_actor AND g."firmId"=p_firm AND g.capability=permission
  AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
  AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time))
 THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;

CREATE FUNCTION native_invoice_current_mandate(p_firm uuid,p_client uuid,p_id uuid)
 RETURNS bigint LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT a.generation FROM (SELECT * FROM public."ClientAcceptanceDecision"
  WHERE ("firmId","clientId")=(p_firm,p_client) AND "engagementId" IS NULL AND "serviceRoute"='BOOKKEEPING'
  ORDER BY generation DESC,"decidedAt" DESC NULLS LAST,id DESC LIMIT 1) a
 JOIN public."Client" c ON (c."firmId",c.id,c."inputGeneration")=(a."firmId",a."clientId",a.generation)
 WHERE a.id=p_id AND a."opportunityId" IS NULL AND a.decision='Accepted' AND coalesce(a.conditions,'')=''
 AND a."decidedByUserId" IS NOT NULL AND a."decidedAt"<=statement_timestamp()
 AND a."evaluationSnapshotDigest" ~ '^[a-f0-9]{64}$' AND btrim(a."evaluationTemplateVersion") NOT IN ('','NONE')
 AND c.status='ACTIVE'
$$;

-- Returns the actual current preview evidence, scoped either to the maker, or to
-- an independent reviewer holding a real submitted receipt for that exact draft.
CREATE FUNCTION native_invoice_preview_basis(p_firm uuid,p_client uuid,p_invoice uuid,p_kind text,p_actor uuid,p_epoch bigint,
 p_expected bigint,p_control uuid,p_no_tax text,p_source text,p_submission uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE d public."NativeOperationalInvoiceDraft"%ROWTYPE; cp public."NativeBookkeepingCounterparty"%ROWTYPE;
 s public."NativeOperationalInvoiceSubmission"%ROWTYPE; role_cfg public."NativeClientAccountRoleConfiguration"%ROWTYPE;
 role_decision uuid; control public."ClientLedgerAccount"%ROWTYPE; period public."NativeBookkeepingPeriod"%ROWTYPE;
 party_rev bigint; party_amendment uuid; mandate bigint; checked_count integer;
 line_list jsonb; result_manifest jsonb; result_digest text; warnings jsonb:='[]'; places int;
 total numeric; group_count int;
BEGIN
 IF p_kind NOT IN ('SALES','PURCHASE') OR NOT public.native_invoice_authority(p_firm,p_client,p_actor,p_epoch,p_submission IS NOT NULL)
 THEN RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO d FROM public."NativeOperationalInvoiceDraft" x WHERE
 (x."firmId",x."clientId",x.kind,x."invoiceId")=(p_firm,p_client,p_kind,p_invoice)
 ORDER BY x.revision DESC LIMIT 1;
 IF NOT FOUND OR (p_submission IS NULL AND d."actorId"<>p_actor) THEN
  RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501';
 END IF;
 IF p_submission IS NOT NULL THEN
  SELECT * INTO s FROM public."NativeOperationalInvoiceSubmission" x WHERE
   (x."firmId",x."clientId",x.kind,x.id,x."invoiceId",x."draftId",x."draftRevision")=(p_firm,p_client,p_kind,p_submission,p_invoice,d.id,d.revision)
   AND x."controlRoleId"=p_control AND x."noTaxReason" IS NOT DISTINCT FROM p_no_tax AND x."sourceBasis" IS NOT DISTINCT FROM p_source
   AND x."actorId"<>p_actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501'; END IF;
 END IF;
 IF d.revision IS DISTINCT FROM p_expected OR d.status<>'DRAFT'
 OR d."snapshotHash"::text<>encode(sha256(convert_to(d.snapshot::text,'UTF8')),'hex')
 THEN RAISE EXCEPTION 'Invoice revision stale' USING ERRCODE='40001'; END IF;
 IF p_submission IS NULL AND EXISTS (
 SELECT FROM public."NativeOperationalInvoiceSubmission" x LEFT JOIN public."NativeOperationalInvoiceReturn" r ON r."submissionId"=x.id
 WHERE (x."firmId",x."clientId",x.kind,x."invoiceId")=(p_firm,p_client,p_kind,p_invoice)
 AND (r.id IS NULL OR x."draftRevision">=d.revision)
 ) THEN RAISE EXCEPTION 'Invoice already submitted or no revised draft after return' USING ERRCODE='23514'; END IF;
 IF p_no_tax IS NULL OR p_source IS NULL OR length(p_no_tax)>2000 OR length(p_source)>2000
 OR p_no_tax ~ '^[[:space:]]|[[:space:]]$' OR p_source ~ '^[[:space:]]|[[:space:]]$'
 OR (p_kind='SALES' AND p_source !~ '[^[:space:]]')
 OR (p_kind='PURCHASE' AND (p_no_tax<>'' OR p_source<>'' OR d."evidenceReference" !~ '[^[:space:]]'))
 THEN RAISE EXCEPTION 'Exact manual invoice evidence required' USING ERRCODE='22023'; END IF;
 mandate:=public.native_invoice_current_mandate(p_firm,p_client,d."mandateId");
 IF mandate IS NULL OR NOT EXISTS (SELECT FROM public."AccountingProfileRevision" a WHERE
  (a."firmId",a."clientId",a."profileId",a.revision,a.currency)=(p_firm,p_client,d."nativeProfileId",d."profileRevision",d.currency)
  AND a."sourceMode"='NATIVE_BOOKKEEPING' AND a."nativeAcceptanceDecisionId" IS NOT NULL
  AND NOT EXISTS (SELECT FROM public."AccountingProfileRevision" later WHERE (later."firmId",later."clientId")=(p_firm,p_client) AND later.revision>a.revision))
 THEN RAISE EXCEPTION 'Current native invoice mandate/profile required' USING ERRCODE='23514'; END IF;
 SELECT * INTO period FROM public."NativeBookkeepingPeriod" p WHERE (p."firmId",p."clientId",p.id,p."nativeProfileId",p."profileRevision",p.currency)=
 (p_firm,p_client,d."periodId",d."nativeProfileId",d."profileRevision",d.currency)
 AND p.status='DRAFT' AND d."accountingDate" BETWEEN p."startDate" AND p."endDate";
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact native period required' USING ERRCODE='23514'; END IF;
 SELECT * INTO cp FROM public."NativeBookkeepingCounterparty" p WHERE (p."firmId",p."clientId",p.id)=(p_firm,p_client,d."partyId")
  AND (p.role='BOTH' OR (p_kind='SALES' AND p.role='CUSTOMER') OR (p_kind='PURCHASE' AND p.role='SUPPLIER'));
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact current invoice party required' USING ERRCODE='23514'; END IF;
 SELECT a.revision,a.id INTO party_rev,party_amendment FROM public."NativeCounterpartyAmendment" a
 JOIN public."NativeCounterpartyAmendmentDecision" b ON (b."firmId",b."clientId",b."counterpartyId",b."amendmentId",b.revision)=
 (a."firmId",a."clientId",a."counterpartyId",a.id,a.revision)
 WHERE (a."firmId",a."clientId",a."counterpartyId")=(p_firm,p_client,cp.id)
 AND b.decision='APPROVE' AND b."actorId"<>a."actorId" ORDER BY a.revision DESC LIMIT 1;
 IF d."partyRevision" IS DISTINCT FROM coalesce(party_rev,1) OR d."partyAmendmentId" IS DISTINCT FROM party_amendment
 THEN RAISE EXCEPTION 'Invoice counterparty basis changed' USING ERRCODE='23514'; END IF;

 IF 1<>(SELECT count(*) FROM (SELECT FROM public."ClientLedgerChart" c WHERE
 (c."firmId",c."clientId")=(p_firm,p_client) AND c.status='APPROVED' AND c."effectiveFrom"<=d."accountingDate"
 AND (c."effectiveTo" IS NULL OR c."effectiveTo">=d."accountingDate") LIMIT 2) c)
 OR NOT EXISTS (SELECT FROM public."ClientLedgerChart" c WHERE
 (c."firmId",c."clientId",c.id,c."publicationDigest")=(p_firm,p_client,d."chartVersionId",d."chartPublicationDigest")
 AND c.status='APPROVED' AND c."publishedAt"<=statement_timestamp() AND c."effectiveFrom"<=d."accountingDate"
 AND (c."effectiveTo" IS NULL OR c."effectiveTo">=d."accountingDate"))
 THEN RAISE EXCEPTION 'Current approved chart required' USING ERRCODE='23514'; END IF;
 SELECT * INTO role_cfg FROM public."NativeClientAccountRoleConfiguration" c WHERE
 (c."firmId",c."clientId",c.id,c."chartVersionId",c."chartPublicationDigest",c."profileRevision",c."mandateId")=
 (p_firm,p_client,p_control,d."chartVersionId",d."chartPublicationDigest",d."profileRevision",d."mandateId")
 AND c.role=CASE WHEN p_kind='SALES' THEN 'AR' ELSE 'AP' END
 AND c."effectiveFrom"<=d."accountingDate" AND (c."effectiveTo" IS NULL OR c."effectiveTo">=d."accountingDate");
 IF NOT FOUND THEN RAISE EXCEPTION 'Current invoice control role required' USING ERRCODE='23514'; END IF;
 SELECT b.id INTO role_decision FROM public."NativeClientAccountRoleDecision" b WHERE
 (b."firmId",b."clientId",b."configurationId",b."profileRevision",b."mandateId")=
 (p_firm,p_client,role_cfg.id,d."profileRevision",d."mandateId") AND b.decision='APPROVE' AND b."actorId"<>role_cfg."actorId"
 AND b."createdAt"<=statement_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'Independent approval of exact control account required' USING ERRCODE='23514'; END IF;
 SELECT * INTO control FROM public."ClientLedgerAccount" a WHERE
 (a."firmId",a."clientId",a."chartId",a.id)=(p_firm,p_client,d."chartVersionId",role_cfg."accountId")
 AND a.status='ACTIVE' AND a."isPosting" AND a."accountType"=CASE WHEN p_kind='SALES' THEN 'ASSET' ELSE 'LIABILITY' END;
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact active invoice control account required' USING ERRCODE='23514'; END IF;

 -- Retained draft lines/totals were independently calculated and sealed by the 130/131 writer.
 -- Recheck their actual current accounts and exact summed money, not the client's preview or any new totals.
 SELECT count(*),sum((x.value->>'net')::numeric) INTO checked_count,total
 FROM jsonb_array_elements(d.lines) x JOIN public."ClientLedgerAccount" a ON
 (a."firmId",a."clientId",a."chartId",a.id)=(p_firm,p_client,d."chartVersionId",(x.value->>'accountId')::uuid)
 WHERE a."accountCode"=x.value->>'accountCode' AND a."accountName"=x.value->>'accountName' AND a.status='ACTIVE' AND a."isPosting"
 AND ((p_kind='SALES' AND a."accountType"='INCOME') OR (p_kind='PURCHASE' AND a."accountType" IN ('EXPENSE','ASSET')))
 AND NOT public.native_operational_control_account(p_firm,p_client,d."chartVersionId",a.id,d."accountingDate")
 AND (x.value->>'net')::numeric=(x.value->>'gross')::numeric AND (x.value->>'tax')::numeric=0;
 IF checked_count<>jsonb_array_length(d.lines) OR total IS DISTINCT FROM d.net OR total IS DISTINCT FROM d.gross OR total<=0
 OR d.lines IS DISTINCT FROM d.snapshot->'lines' OR d.snapshot->>'sourceReceiptId' IS NOT NULL OR d.snapshot->>'sourceReceiptHash' IS NOT NULL
 OR (p_kind='PURCHASE' AND (d."statedNet" IS DISTINCT FROM total OR d."statedGross" IS DISTINCT FROM total OR d."statedTax" IS DISTINCT FROM 0))
 THEN RAISE EXCEPTION 'Verified and balanced frozen invoice lines required' USING ERRCODE='22023'; END IF;
 WITH amount_groups AS (
 SELECT (v->>'accountId')::uuid account_id,v->>'accountCode' code,v->>'accountName' name,sum((v->>'net')::numeric) amount
 FROM jsonb_array_elements(d.lines) AS raw(v) GROUP BY 1,2,3
 ), numbered AS (
 SELECT *,row_number() OVER (ORDER BY code COLLATE "C") n FROM amount_groups WHERE amount>0
 ), legs AS (
 SELECT n+CASE WHEN p_kind='SALES' THEN 1 ELSE 0 END ordinal,account_id,code,name,
 CASE WHEN p_kind='SALES' THEN 'Invoice revenue' ELSE 'Supplier invoice purchase' END label,
 CASE WHEN p_kind='SALES' THEN 0 ELSE amount END debit,CASE WHEN p_kind='SALES' THEN amount ELSE 0 END credit FROM numbered
 UNION ALL
 SELECT CASE WHEN p_kind='SALES' THEN 1 ELSE 1+(SELECT count(*) FROM numbered) END,control.id,control."accountCode",control."accountName",
 CASE WHEN p_kind='SALES' THEN 'Invoice receivable' ELSE 'Supplier payable' END,
 CASE WHEN p_kind='SALES' THEN total ELSE 0 END,CASE WHEN p_kind='SALES' THEN 0 ELSE total END
 )
 SELECT jsonb_agg(jsonb_build_object('lineNumber',ordinal,'accountId',account_id,'accountCode',code,'accountName',name,'description',label,
 'debit',trunc(debit,6)::text,'credit',trunc(credit,6)::text) ORDER BY ordinal),count(*) INTO line_list,group_count FROM legs;
 IF group_count NOT BETWEEN 2 AND 100 OR (p_kind='PURCHASE' AND EXISTS (
 SELECT FROM jsonb_array_elements(d.lines) x GROUP BY x.value->>'accountId' HAVING sum((x.value->>'net')::numeric)=0
 )) THEN RAISE EXCEPTION 'Supported invoice journal line bounds required' USING ERRCODE='22023'; END IF;

 IF p_kind='SALES' THEN
  result_manifest:=jsonb_build_object('version','client-sales-submission-v1','draftId',d.id,'draftHash',d."snapshotHash",
  'profileId',d."nativeProfileId",'profileRevision',d."profileRevision"::text,'receivableRoleId',role_cfg.id,
  'receivableDecisionId',role_decision,'receivableAccountId',control.id,'noTaxReason',p_no_tax,
  'sourceReceiptId',NULL,'sourceReceiptHash',NULL,'sourceBasis',p_source,
  'mandateId',d."mandateId",'mandateGeneration',mandate::text,'lines',line_list);
 ELSE
  WITH candidates AS MATERIALIZED (
   SELECT x."invoiceId",x.revision,x.reference,x.gross,x."documentDate" FROM public."NativeOperationalInvoiceDraft" x
   WHERE (x."firmId",x."clientId",x.kind,x."partyId",x."normalizedSupplierReference")=
   (p_firm,p_client,'PURCHASE',d."partyId",d."normalizedSupplierReference") AND x."invoiceId"<>p_invoice
   ORDER BY x."invoiceId",x.revision DESC LIMIT 601
  ), distinct_invoices AS (
   SELECT DISTINCT ON ("invoiceId") * FROM candidates ORDER BY "invoiceId",revision DESC
  ), first_six AS (
   SELECT * FROM distinct_invoices ORDER BY "documentDate","invoiceId" LIMIT 6
  )
  SELECT (SELECT count(*) FROM candidates),coalesce(jsonb_agg(reference||' · '||trunc(gross,6)::text||' · '||to_char("documentDate",'YYYY-MM-DD')
    ORDER BY "documentDate","invoiceId"),'[]'::jsonb) INTO checked_count,warnings FROM first_six;
  IF checked_count>600 THEN RAISE EXCEPTION 'Reviewable supplier duplicate history exceeds supported bounds' USING ERRCODE='23514'; END IF;
  result_manifest:=jsonb_build_object('version','client-purchase-submission-v1','invoiceId',d."invoiceId",'draftId',d.id,'draftHash',d."snapshotHash",
  'supplierId',d."partyId",'supplierInvoiceReference',d."sourceReference",'normalizedSupplierReference',d."normalizedSupplierReference",
  'voucherReference',d.reference,'currency',d.currency,'profileId',d."nativeProfileId",'profileRevision',d."profileRevision"::text,
  'payableRoleId',role_cfg.id,'payableAccountId',control.id,'periodId',d."periodId",'accountingDate',to_char(d."accountingDate",'YYYY-MM-DD'),
  'supplyDate',to_char(d."supplyDate",'YYYY-MM-DD'),'documentDate',to_char(d."documentDate",'YYYY-MM-DD'),
  'receiptDate',to_char(d."receiptDate",'YYYY-MM-DD'),'dueDate',to_char(d."dueDate",'YYYY-MM-DD'),
  'mandateId',d."mandateId",'mandateGeneration',mandate::text,'lateArrival',d."receiptDate">d."documentDate",
  'possibleDuplicateCount',jsonb_array_length(warnings),'statedNet',trunc(d."statedNet",6)::text,'statedTax',trunc(d."statedTax",6)::text,
  'statedGross',trunc(d."statedGross",6)::text,'sourceReceiptId',NULL,'sourceReceiptHash',NULL,'evidenceReference',d."evidenceReference",'lines',line_list);
 END IF;
 result_digest:=encode(sha256(convert_to(jsonb_build_array('native-invoice-preview-v1',p_firm,p_client,p_kind,p_actor,p_epoch,
 p_invoice,d.id,d.revision,p_submission,d."periodId",period.status,period.revision,period."startDate",period."endDate",d."chartPublicationDigest",
 d."partyId",d."partyRevision",d."partyAmendmentId",role_decision,result_manifest,warnings)::text,'UTF8')),'hex');
 places:=(d.policy->>'decimalPlaces')::int;
 IF p_kind='SALES' THEN
  RETURN jsonb_build_object('invoiceId',p_invoice,'draftId',d.id,'draftRevision',d.revision::text,'submissionId',p_submission,
   'currency',d.currency,'gross',trunc(total,places)::text,'digest',result_digest,'manifest',result_manifest);
 END IF;
 RETURN jsonb_build_object('invoiceId',p_invoice,'revision',d.revision::text,'currency',d.currency,'net',trunc(total,6)::text,'tax','0.000000',
 'gross',trunc(total,6)::text,'digest',result_digest,'lateArrival',d."receiptDate">d."documentDate",'duplicateWarnings',warnings,'manifest',result_manifest);
END $$;

CREATE FUNCTION native_operational_invoice_submit_preview(uuid,uuid,uuid,text,uuid,bigint,bigint,uuid,text,text)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT public.native_invoice_preview_basis($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL)
$$;

CREATE FUNCTION native_operational_invoice_return_preview(p_firm uuid,p_client uuid,p_submission uuid,p_kind text,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE s public."NativeOperationalInvoiceSubmission"%ROWTYPE; d public."NativeOperationalInvoiceDraft"%ROWTYPE;
 fresh jsonb; source_lines jsonb; ctx jsonb; posting_block text:='invoice.native-posting-unsupported';
BEGIN
 IF NOT public.native_invoice_authority(p_firm,p_client,p_actor,p_epoch,true) THEN
 RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM public."NativeOperationalInvoiceSubmission" x WHERE
 (x."firmId",x."clientId",x.kind,x.id)=(p_firm,p_client,p_kind,p_submission) AND x."actorId"<>p_actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO d FROM public."NativeOperationalInvoiceDraft" x WHERE
 (x."firmId",x."clientId",x.kind,x."invoiceId")=(p_firm,p_client,p_kind,s."invoiceId")
 ORDER BY x.revision DESC LIMIT 1;
 IF d.id IS DISTINCT FROM s."draftId" OR d.revision IS DISTINCT FROM s."draftRevision"
 OR EXISTS (SELECT FROM public."NativeOperationalInvoiceReturn" x WHERE x."submissionId"=s.id)
 OR EXISTS (SELECT FROM public."NativeOperationalInvoiceSubmission" x WHERE
 (x."firmId",x."clientId",x.kind,x."invoiceId")=(p_firm,p_client,p_kind,s."invoiceId") AND x."draftRevision">s."draftRevision")
 THEN RAISE EXCEPTION 'Submission is no longer the exact current journal revision' USING ERRCODE='40001'; END IF;
 SELECT jsonb_agg(jsonb_build_object('lineNumber',x."lineNumber",'accountId',x."accountId",'accountCode',x."accountCode",
  'accountName',x."accountName",'description',x.description,'debit',trunc(x.debit,6)::text,'credit',trunc(x.credit,6)::text) ORDER BY x."lineNumber")
 INTO source_lines FROM public."NativeOperationalInvoiceSubmissionLine" x WHERE
 (x."firmId",x."clientId",x."submissionId",x."chartVersionId")=(p_firm,p_client,s.id,s."chartVersionId");
 IF source_lines IS NULL OR source_lines IS DISTINCT FROM s.manifest->'lines' OR s.manifest->>'draftId' IS DISTINCT FROM d.id::text
 OR s.manifest->>'draftHash' IS DISTINCT FROM d."snapshotHash"::text
 OR s."manifestHash"::text<>encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex')
 THEN RAISE EXCEPTION 'Immutable submitted invoice evidence invalid' USING ERRCODE='23514'; END IF;
 BEGIN
  fresh:=public.native_invoice_preview_basis(p_firm,p_client,s."invoiceId",p_kind,p_actor,p_epoch,
   s."draftRevision",s."controlRoleId",s."noTaxReason",s."sourceBasis",p_submission);
 EXCEPTION WHEN check_violation THEN posting_block:='gate.blocked';
  WHEN invalid_parameter_value THEN posting_block:='mapping.invalid';
 END;
 ctx:=jsonb_build_object('version','native-invoice-return-preview-v1','firmId',p_firm,'clientId',p_client,'actorId',p_actor,'epoch',p_epoch,
  'invoiceId',s."invoiceId",'submissionId',s.id,'manifestHash',s."manifestHash",'journalId',s."journalId",
  'journalRevision',s."journalSubmittedRevision"::text,'journalStatus','SUBMITTED','freshPreview',fresh->>'digest',
  'duplicateWarnings',fresh->'duplicateWarnings','postingBlock',posting_block,
  'acceptedService',public.native_invoice_current_mandate(p_firm,p_client,d."mandateId") IS NOT NULL);
 RETURN jsonb_build_object('invoiceId',s."invoiceId",'submissionId',s.id,'journalId',s."journalId",
  'journalRevision',s."journalSubmittedRevision"::text,'digest',encode(sha256(convert_to(ctx::text,'UTF8')),'hex'),
  'canPost',false,'postingBlock',posting_block,'reviewContextJson',ctx::text,'manifest',s.manifest)
 || CASE WHEN p_kind='PURCHASE' THEN jsonb_build_object('duplicateWarning',coalesce(jsonb_array_length(fresh->'duplicateWarnings'),(s.manifest->>'possibleDuplicateCount')::integer,0)>0)
 ELSE '{}'::jsonb END;
END $$;

-- Each command and the additive draft freeze share the existing client writer lock.
-- Writer role row locks keep grants/seat stable until completion. No writes in BEFORE except NEW.
CREATE FUNCTION lock_native_invoice_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_review boolean,p_seat uuid)
 RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz:=clock_timestamp();
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
 RAISE EXCEPTION 'Native invoice commands require current client basis' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) AND status='ACTIVE' FOR UPDATE;
 IF NOT FOUND OR NOT public.native_invoice_authority(p_firm,p_client,p_actor,p_epoch,p_review,p_seat) THEN
 RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501'; END IF;
 PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_seat)
 AND (u.role IN ('REVIEWER','APPROVER') OR (NOT p_review AND u.role='PREPARER')) FOR SHARE OF u,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY (CASE WHEN p_review THEN ARRAY['FIELDWORK_WRITE','NATIVE_INVOICE_REVIEW']
 ELSE ARRAY['FIELDWORK_WRITE','NATIVE_INVOICE_DRAFT','COUNTERPARTY_MANAGE','NATIVE_INVOICE_SUBMIT'] END) LOOP
 PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=p_actor AND g."firmId"=p_firm AND g.capability=permission
 AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
 AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
 ORDER BY g.id LIMIT 1 FOR SHARE OF g;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invoice scope denied' USING ERRCODE='42501'; END IF;
 END LOOP;
END $$;

CREATE FUNCTION check_native_invoice_submission() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE d public."NativeOperationalInvoiceDraft"%ROWTYPE; old_submit public."NativeOperationalInvoiceSubmission"%ROWTYPE;
 fresh jsonb; role_decision uuid;
BEGIN
 PERFORM public.lock_native_invoice_authority(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",false,NEW."authorityEngagementId");
 IF NEW."intentHash"::text IS DISTINCT FROM public.native_operational_invoice_submit_intent(
  NEW."firmId",NEW."clientId",NEW.kind,NEW."actorId",NEW."actorEpoch",NEW."commandId",NEW."invoiceId",NEW."draftRevision",
  NEW."controlRoleId",NEW."noTaxReason",NEW."sourceBasis",NEW."previewDigest"::text)
 THEN RAISE EXCEPTION 'Invoice command intent mismatch' USING ERRCODE='22023'; END IF;
 fresh:=public.native_operational_invoice_submit_preview(NEW."firmId",NEW."clientId",NEW."invoiceId",NEW.kind,
 NEW."actorId",NEW."actorEpoch",NEW."draftRevision",NEW."controlRoleId",NEW."noTaxReason",NEW."sourceBasis");
 SELECT * INTO d FROM public."NativeOperationalInvoiceDraft" x WHERE
 (x."firmId",x."clientId",x.kind,x."invoiceId",x.id,x.revision,x."actorId")=
 (NEW."firmId",NEW."clientId",NEW.kind,NEW."invoiceId",NEW."draftId",NEW."draftRevision",NEW."actorId");
 IF NOT FOUND OR fresh->'manifest'->>'draftId' IS DISTINCT FROM d.id::text OR fresh->>'digest' IS DISTINCT FROM NEW."previewDigest"::text
 THEN RAISE EXCEPTION 'Invoice preview stale' USING ERRCODE='40001'; END IF;
 IF NEW.kind='SALES' AND d."sourceReference"<>'' AND EXISTS (
 SELECT FROM public."NativeOperationalInvoiceSubmission" x JOIN public."NativeOperationalInvoiceDraft" a ON
 (a."firmId",a."clientId",a.kind,a."invoiceId",a.id,a.revision)=(x."firmId",x."clientId",x.kind,x."invoiceId",x."draftId",x."draftRevision")
 LEFT JOIN public."NativeOperationalInvoiceReturn" r ON r."submissionId"=x.id
 WHERE (x."firmId",x."clientId",x.kind,a."sourceReference")=(NEW."firmId",NEW."clientId",NEW.kind,d."sourceReference")
 AND x."invoiceId"<>NEW."invoiceId" AND r.id IS NULL)
 THEN RAISE EXCEPTION 'This client source document is already submitted' USING ERRCODE='23505'; END IF;
 SELECT * INTO old_submit FROM public."NativeOperationalInvoiceSubmission" x WHERE
 (x."firmId",x."clientId",x.kind,x."invoiceId")=(NEW."firmId",NEW."clientId",NEW.kind,NEW."invoiceId")
 ORDER BY x."draftRevision" DESC LIMIT 1;
 IF FOUND AND (old_submit."draftRevision">=NEW."draftRevision" OR NOT EXISTS
 (SELECT FROM public."NativeOperationalInvoiceReturn" r WHERE r."submissionId"=old_submit.id AND r."journalRevision"=old_submit."journalSubmittedRevision"+1))
 THEN RAISE EXCEPTION 'Return and revise invoice before resubmission' USING ERRCODE='23514'; END IF;
 SELECT b.id INTO STRICT role_decision FROM public."NativeClientAccountRoleDecision" b
 WHERE (b."firmId",b."clientId",b."configurationId",b.decision)=(NEW."firmId",NEW."clientId",NEW."controlRoleId",'APPROVE');
 NEW."controlRoleDecisionId":=role_decision;
 NEW."chartVersionId":=d."chartVersionId";
 NEW."journalId":=coalesce(old_submit."journalId",gen_random_uuid());
 NEW."journalSubmittedRevision":=coalesce(old_submit."journalSubmittedRevision"+3,2);
 NEW."journalNumber":=(CASE WHEN NEW.kind='SALES' THEN 'CLIENT-SALES-' ELSE 'CLIENT-PURCHASE-' END)||replace(NEW."invoiceId"::text,'-','');
 NEW."journalDescription":=(CASE WHEN NEW.kind='SALES' THEN 'Client sales invoice ' ELSE 'Client supplier invoice ' END)||d.reference;
 NEW.manifest:=fresh->'manifest';
 NEW."manifestHash":=encode(sha256(convert_to(NEW.manifest::text,'UTF8')),'hex');
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION check_native_invoice_submission_line() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT FROM public."NativeOperationalInvoiceSubmission" s JOIN LATERAL jsonb_array_elements(s.manifest->'lines') l ON true
 WHERE (s."firmId",s."clientId",s.id,s."chartVersionId")=(NEW."firmId",NEW."clientId",NEW."submissionId",NEW."chartVersionId")
 AND (s.manifest->'lines'->(NEW."lineNumber"-1))=l.value
 AND ROW((l.value->>'lineNumber')::integer,(l.value->>'accountId')::uuid,l.value->>'accountCode',l.value->>'accountName',l.value->>'description',
  (l.value->>'debit')::numeric,(l.value->>'credit')::numeric)
 IS NOT DISTINCT FROM ROW(NEW."lineNumber",NEW."accountId",NEW."accountCode",NEW."accountName",NEW.description,NEW.debit,NEW.credit))
 THEN RAISE EXCEPTION 'Typed line does not match immutable submitted invoice' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION retain_native_invoice_submission_lines() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public."NativeOperationalInvoiceSubmissionLine" ("firmId","clientId","submissionId","chartVersionId","lineNumber",
  "accountId","accountCode","accountName",description,debit,credit)
 SELECT NEW."firmId",NEW."clientId",NEW.id,NEW."chartVersionId",(l.value->>'lineNumber')::int,(l.value->>'accountId')::uuid,
  l.value->>'accountCode',l.value->>'accountName',l.value->>'description',(l.value->>'debit')::numeric,(l.value->>'credit')::numeric
 FROM jsonb_array_elements(NEW.manifest->'lines') l;
 RETURN NULL;
END $$;

CREATE FUNCTION check_native_invoice_return() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE fresh jsonb; d public."NativeOperationalInvoiceDraft"%ROWTYPE;
BEGIN
 PERFORM public.lock_native_invoice_authority(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",true,NEW."authorityEngagementId");
 IF NEW.reason !~ '[^[:space:]]' OR NEW.reason ~ '^[[:space:]]|[[:space:]]$'
 OR NEW."duplicateResolutionReason" ~ '^[[:space:]]|[[:space:]]$' OR (NEW.kind='SALES' AND NEW."duplicateResolutionReason"<>'')
 OR NEW."intentHash"::text IS DISTINCT FROM public.native_operational_invoice_return_intent(
 NEW."firmId",NEW."clientId",NEW.kind,NEW."actorId",NEW."actorEpoch",NEW."commandId",NEW."submissionId",NEW.reason,
 NEW."duplicateResolutionReason",NEW."previewDigest"::text)
 THEN RAISE EXCEPTION 'Exact independent return intent and reason required' USING ERRCODE='22023'; END IF;
 fresh:=public.native_operational_invoice_return_preview(NEW."firmId",NEW."clientId",NEW."submissionId",NEW.kind,NEW."actorId",NEW."actorEpoch");
 IF NEW."previewDigest"::text IS DISTINCT FROM fresh->>'digest' THEN
 RAISE EXCEPTION 'Invoice review preview stale' USING ERRCODE='40001'; END IF;
 SELECT x.* INTO STRICT d FROM public."NativeOperationalInvoiceDraft" x JOIN public."NativeOperationalInvoiceSubmission" s ON
 (x."firmId",x."clientId",x.kind,x."invoiceId",x.id,x.revision)=(s."firmId",s."clientId",s.kind,s."invoiceId",s."draftId",s."draftRevision")
 WHERE (s."firmId",s."clientId",s.kind,s.id)=(NEW."firmId",NEW."clientId",NEW.kind,NEW."submissionId");
 IF public.native_invoice_current_mandate(NEW."firmId",NEW."clientId",d."mandateId") IS NULL THEN
 RAISE EXCEPTION 'Current accepted bookkeeping mandate required for return' USING ERRCODE='23514'; END IF;
 NEW."journalRevision":=(fresh->>'journalRevision')::bigint+1;
 NEW."reviewContextJson":=fresh->>'reviewContextJson';
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION freeze_submitted_native_invoice_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 -- This fires alphabetically after native_invoice_draft_verify to use its identical
 -- READ COMMITTED client lock and to leave the old draft revision rules intact.
 IF EXISTS (SELECT FROM public."NativeOperationalInvoiceSubmission" s LEFT JOIN public."NativeOperationalInvoiceReturn" r ON r."submissionId"=s.id
 WHERE (s."firmId",s."clientId",s.kind,s."invoiceId")=(NEW."firmId",NEW."clientId",NEW.kind,NEW."invoiceId")
 AND r.id IS NULL)
 THEN RAISE EXCEPTION 'Submitted invoice is frozen until independent return' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER native_invoice_submission_validate BEFORE INSERT ON "NativeOperationalInvoiceSubmission" FOR EACH ROW
 EXECUTE FUNCTION check_native_invoice_submission();
CREATE TRIGGER native_invoice_submission_line_validate BEFORE INSERT ON "NativeOperationalInvoiceSubmissionLine" FOR EACH ROW
 EXECUTE FUNCTION check_native_invoice_submission_line();
CREATE TRIGGER native_invoice_submission_lines_retained AFTER INSERT ON "NativeOperationalInvoiceSubmission" FOR EACH ROW
 EXECUTE FUNCTION retain_native_invoice_submission_lines();
CREATE TRIGGER native_invoice_return_validate BEFORE INSERT ON "NativeOperationalInvoiceReturn" FOR EACH ROW
 EXECUTE FUNCTION check_native_invoice_return();
CREATE TRIGGER z_native_invoice_draft_freeze BEFORE INSERT ON "NativeOperationalInvoiceDraft" FOR EACH ROW
 EXECUTE FUNCTION freeze_submitted_native_invoice_draft();

REVOKE ALL ON FUNCTION native_invoice_authority(uuid,uuid,uuid,bigint,boolean,uuid),
 native_invoice_current_mandate(uuid,uuid,uuid),
 native_invoice_preview_basis(uuid,uuid,uuid,text,uuid,bigint,bigint,uuid,text,text,uuid),
 native_operational_invoice_submit_preview(uuid,uuid,uuid,text,uuid,bigint,bigint,uuid,text,text),
 native_operational_invoice_return_preview(uuid,uuid,uuid,text,uuid,bigint),
 native_operational_invoice_submit_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,bigint,uuid,text,text,text),
 native_operational_invoice_return_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,text,text,text),
 lock_native_invoice_authority(uuid,uuid,uuid,bigint,boolean,uuid),
 check_native_invoice_submission(),check_native_invoice_submission_line(),retain_native_invoice_submission_lines(),
 check_native_invoice_return(),freeze_submitted_native_invoice_draft() FROM PUBLIC;
-- API grants are installed alongside existing runtime role provisioning by the application owner.
COMMIT;
