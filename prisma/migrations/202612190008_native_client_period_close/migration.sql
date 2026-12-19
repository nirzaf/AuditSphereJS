BEGIN;

-- AC-19 closed-period control for a client's native bookkeeping period.
--
-- A native bookkeeping profile and a ClientReportingPeriod cannot coexist
-- (AccountingProfileModeClaim + client_period_external_mode_claim, migration 202612160120),
-- so the CLOSED reporting-period lifecycle cannot be created for a native client. This
-- additive, append-only record is the explicit closed-for-posting state of the one native
-- bookkeeping period; it never changes any posted invoice, credit, journal or ledger row.
--
-- native_client_period_closed() refuses invoice/credit posting while the closure record
-- exists, and also refuses when a same-client ClientReportingPeriod whose dates cover the
-- posting date is CLOSED (defensive branch; unreachable while AC-18 isolation holds).

CREATE TABLE "NativeClientPeriodClose" (
  id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "periodId" uuid NOT NULL,
  "periodRevision" bigint NOT NULL DEFAULT 1 CHECK ("periodRevision" = 1),
  "commandId" uuid NOT NULL CHECK ("commandId" <> '00000000-0000-0000-0000-000000000000'),
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "actorEpoch" bigint NOT NULL CHECK ("actorEpoch" >= 0),
  "authorityEngagementId" uuid NOT NULL,
  "mandateId" uuid NOT NULL,
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$'),
  "closedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "native_client_period_close_scope_key" UNIQUE ("firmId","clientId","periodId"),
  CONSTRAINT "native_client_period_close_command_key" UNIQUE ("firmId","clientId","commandId"),
  CONSTRAINT "native_client_period_close_period_fk" FOREIGN KEY ("firmId","clientId","periodId")
    REFERENCES "NativeBookkeepingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT "native_client_period_close_seat_fk" FOREIGN KEY ("firmId","clientId","authorityEngagementId")
    REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT "native_client_period_close_mandate_fk" FOREIGN KEY ("firmId","clientId","mandateId")
    REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT
);

CREATE TRIGGER native_client_period_close_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeClientPeriodClose"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION native_client_period_closed(p_firm uuid,p_client uuid,p_period uuid,p_date date)
 RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public."NativeClientPeriodClose" c
   WHERE (c."firmId",c."clientId",c."periodId")=(p_firm,p_client,p_period))
   OR EXISTS (SELECT FROM public."ClientReportingPeriod" p
   WHERE (p."firmId",p."clientId")=(p_firm,p_client) AND p.status='CLOSED'
     AND p_date BETWEEN p."startDate" AND p."endDate")
$$;

-- Every invoice submit preview, submission, reviewer preview and approval recomputes this
-- basis function, so the closed-period check covers the whole posting path in the database.

CREATE OR REPLACE FUNCTION native_invoice_preview_basis(p_firm uuid,p_client uuid,p_invoice uuid,p_kind text,p_actor uuid,p_epoch bigint,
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
 IF public.native_client_period_closed(p_firm,p_client,d."periodId",d."accountingDate") THEN
  RAISE EXCEPTION 'Native client period is closed for posting' USING ERRCODE='23514';
 END IF;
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

-- Every credit submit preview, submission, reviewer preview and approval recomputes this
-- basis function, so the closed-period check covers the whole credit posting path.
CREATE OR REPLACE FUNCTION build_native_credit_basis(p_firm uuid,p_client uuid,p_kind text,p_invoice uuid,p_actor uuid,p_epoch bigint,
 p_credit uuid,p_reference text,p_period uuid,p_post_date date,p_reason text,p_source text,p_requested jsonb,
 p_current_submission uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE invoice public."NativeOperationalInvoiceDraft"%ROWTYPE; orig public."NativeOperationalInvoiceSubmission"%ROWTYPE;
 approval public."NativeOperationalInvoiceApproval"%ROWTYPE; principal public."NativeOperationalInvoiceOpenItem"%ROWTYPE;
 period public."NativeBookkeepingPeriod"%ROWTYPE; cfg public."NativeClientAccountRoleConfiguration"%ROWTYPE;
 ctl public."ClientLedgerAccount"%ROWTYPE; acc public."ClientLedgerAccount"%ROWTYPE;
 mandate bigint; item jsonb; quoted jsonb; normalized jsonb; rows jsonb:='[]'; m jsonb; amt numeric; max_amt numeric;
 total numeric:=0; n int; previous int:=0; ordinal int:=0; dd text; pending boolean; warnings jsonb:='[]'; prior_basis jsonb; prior_by_line jsonb; prior_total numeric; prior_missing boolean;
BEGIN
 IF public.native_credit_authority(p_firm,p_client,p_actor,p_epoch,p_current_submission IS NOT NULL,NULL) IS DISTINCT FROM TRUE THEN
   RAISE EXCEPTION 'Credit scope denied' USING ERRCODE='42501';
 END IF;
 IF p_kind NOT IN ('SALES','PURCHASE') OR p_credit IS NULL OR p_credit='00000000-0000-0000-0000-000000000000'
   OR p_post_date IS NULL OR NOT isfinite(p_post_date) OR p_reference IS NULL OR p_reference !~ '[^[:space:]]' OR p_reference ~ '^[[:space:]]|[[:space:]]$'
   OR char_length(p_reference)>(CASE WHEN p_kind='SALES' THEN 100 ELSE 200 END)
   OR p_reason IS NULL OR p_reason !~ '[^[:space:]]' OR p_reason ~ '^[[:space:]]|[[:space:]]$' OR char_length(p_reason)>2000
   OR p_source IS NULL OR p_source !~ '[^[:space:]]' OR p_source ~ '^[[:space:]]|[[:space:]]$' OR char_length(p_source)>2000
   OR p_requested IS NULL OR jsonb_typeof(p_requested)<>'array' OR octet_length(p_requested::text)>51200
 THEN RAISE EXCEPTION 'Invalid exact linked-credit input' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_requested) NOT BETWEEN 1 AND 99 THEN
   RAISE EXCEPTION 'Credit line count invalid' USING ERRCODE='22023';
 END IF;

 SELECT * INTO orig FROM public."NativeOperationalInvoiceSubmission" s
 WHERE (s."firmId",s."clientId",s.kind,s."invoiceId")=(p_firm,p_client,p_kind,p_invoice)
 ORDER BY s."draftRevision" DESC LIMIT 1;
 IF NOT FOUND OR (p_current_submission IS NULL AND orig."actorId"<>p_actor) THEN RAISE EXCEPTION 'Original invoice scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO invoice FROM public."NativeOperationalInvoiceDraft" d WHERE
 (d."firmId",d."clientId",d.kind,d."invoiceId",d.id,d.revision)=(p_firm,p_client,p_kind,p_invoice,orig."draftId",orig."draftRevision")
 AND NOT EXISTS(SELECT FROM public."NativeOperationalInvoiceDraft" x WHERE
   (x."firmId",x."clientId",x.kind,x."invoiceId")=(p_firm,p_client,p_kind,p_invoice) AND x.revision>d.revision);
 SELECT * INTO approval FROM public."NativeOperationalInvoiceApproval" a WHERE
 (a."firmId",a."clientId",a.kind,a."submissionId")=(p_firm,p_client,p_kind,orig.id) AND a."actorId"<>orig."actorId"
 AND a."postingSequence">0 AND a."journalRevision"=orig."journalSubmittedRevision"+1;
 SELECT * INTO principal FROM public."NativeOperationalInvoiceOpenItem" o WHERE
 (o."firmId",o."clientId",o.kind,o."submissionId",o."approvalId",o."invoiceId",o."journalId",o."partyId",o."periodId",o."controlRoleId",o."chartVersionId")=
 (p_firm,p_client,p_kind,orig.id,approval.id,p_invoice,orig."journalId",invoice."partyId",p_period,orig."controlRoleId",orig."chartVersionId")
 AND o."postedAt"=approval."createdAt" AND o.currency=invoice.currency AND o."originalAmount"=invoice.gross;
 IF invoice.id IS NULL OR principal.id IS NULL OR approval.id IS NULL OR invoice."periodId"<>p_period
 OR ((invoice.snapshot->>'tax') IS DISTINCT FROM '0.000000' OR coalesce(invoice."statedTax",0)<>0) OR invoice.net<>invoice.gross OR orig."manifestHash"::text<>encode(sha256(convert_to(orig.manifest::text,'UTF8')),'hex')
 OR invoice."snapshotHash"::text<>encode(sha256(convert_to(invoice.snapshot::text,'UTF8')),'hex')
 OR (NOT EXISTS (SELECT FROM public."NativeOperationalInvoiceSubmissionLine" l WHERE
        (l."firmId",l."clientId",l."submissionId",l."chartVersionId",l."accountId")=
        (p_firm,p_client,orig.id,orig."chartVersionId",principal."controlAccountId")
        AND (CASE WHEN p_kind='SALES' THEN l.debit ELSE l.credit END)=principal."originalAmount"))
 THEN RAISE EXCEPTION 'Credit requires a verified original native posted untaxed invoice' USING ERRCODE='23514'; END IF;

 mandate:=public.native_invoice_current_mandate(p_firm,p_client,invoice."mandateId");
 IF mandate IS NULL OR NOT EXISTS (SELECT FROM public."AccountingProfileRevision" a WHERE
 (a."firmId",a."clientId",a."profileId",a.revision,a.currency)=(p_firm,p_client,invoice."nativeProfileId",invoice."profileRevision",invoice.currency)
 AND a."sourceMode"='NATIVE_BOOKKEEPING' AND a."nativeAcceptanceDecisionId" IS NOT NULL AND NOT EXISTS (SELECT FROM public."AccountingProfileRevision" later WHERE
 (later."firmId",later."clientId")=(p_firm,p_client) AND later.revision>a.revision)) THEN
 RAISE EXCEPTION 'Current accepted native bookkeeping service required' USING ERRCODE='23514'; END IF;
 SELECT * INTO period FROM public."NativeBookkeepingPeriod" p WHERE
 (p."firmId",p."clientId",p.id,p."nativeProfileId",p."profileRevision",p."mandateId",p.currency)=
 (p_firm,p_client,p_period,invoice."nativeProfileId",invoice."profileRevision",invoice."mandateId",invoice.currency)
 AND p.status='DRAFT' AND p.revision=1 AND p_post_date BETWEEN p."startDate" AND p."endDate";
 IF period.id IS NULL OR p_post_date<invoice."accountingDate" THEN
 RAISE EXCEPTION 'Credit must be within the open exact period, not before its original accounting date' USING ERRCODE='23514'; END IF;
 IF public.native_client_period_closed(p_firm,p_client,p_period,p_post_date) THEN
  RAISE EXCEPTION 'Native client period is closed for posting' USING ERRCODE='23514';
 END IF;
 IF 1<>(SELECT count(*) FROM public."ClientLedgerChart" c WHERE (c."firmId",c."clientId")=(p_firm,p_client)
 AND c.status='APPROVED' AND c."effectiveFrom"<=p_post_date AND (c."effectiveTo" IS NULL OR c."effectiveTo">=p_post_date))
 OR NOT EXISTS(SELECT FROM public."ClientLedgerChart" c WHERE
 (c."firmId",c."clientId",c.id,c."publicationDigest")=(p_firm,p_client,invoice."chartVersionId",invoice."chartPublicationDigest")
 AND c.status='APPROVED' AND c."publishedAt"<=statement_timestamp() AND c."effectiveFrom"<=p_post_date
 AND (c."effectiveTo" IS NULL OR c."effectiveTo">=p_post_date)) THEN
 RAISE EXCEPTION 'Exact independently approved chart is no longer current at credit date' USING ERRCODE='23514'; END IF;
 SELECT * INTO cfg FROM public."NativeClientAccountRoleConfiguration" c WHERE
 (c."firmId",c."clientId",c.id,c."chartVersionId",c."chartPublicationDigest",c."profileRevision",c."mandateId",c."accountId")=
 (p_firm,p_client,orig."controlRoleId",invoice."chartVersionId",invoice."chartPublicationDigest",invoice."profileRevision",invoice."mandateId",principal."controlAccountId")
 AND c.role=CASE WHEN p_kind='SALES' THEN 'AR' ELSE 'AP' END
 AND c."effectiveFrom"<=p_post_date AND (c."effectiveTo" IS NULL OR c."effectiveTo">=p_post_date);
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public."NativeClientAccountRoleDecision" b WHERE
 (b."firmId",b."clientId",b.id,b."configurationId",b."profileRevision",b."mandateId")=
 (p_firm,p_client,orig."controlRoleDecisionId",cfg.id,invoice."profileRevision",invoice."mandateId")
 AND b.decision='APPROVE' AND b."actorId"<>cfg."actorId" AND b."createdAt"<=statement_timestamp()) THEN
 RAISE EXCEPTION 'Exact original control authorization is not current' USING ERRCODE='23514'; END IF;
 SELECT * INTO ctl FROM public."ClientLedgerAccount" a WHERE
 (a."firmId",a."clientId",a."chartId",a.id)=(p_firm,p_client,invoice."chartVersionId",cfg."accountId")
 AND a.status='ACTIVE' AND a."isPosting" AND a."accountType"=CASE WHEN p_kind='SALES' THEN 'ASSET' ELSE 'LIABILITY' END;
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact original control account is not available' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS (SELECT FROM public."NativeBookkeepingCounterparty" cp WHERE (cp."firmId",cp."clientId",cp.id)=(p_firm,p_client,invoice."partyId")
 AND cp.role IN (CASE WHEN p_kind='SALES' THEN 'CUSTOMER' ELSE 'SUPPLIER' END,'BOTH')) THEN
 RAISE EXCEPTION 'Exact original client counterparty is not available' USING ERRCODE='23514'; END IF;

 IF EXISTS(SELECT FROM public."NativeOperationalCreditSubmission" c WHERE
 (c."firmId",c."clientId",c.kind)=(p_firm,p_client,p_kind) AND c.id IS DISTINCT FROM p_current_submission
 AND (c."creditNoteId"=p_credit OR c."creditNoteReference"=p_reference)) THEN
 RAISE EXCEPTION 'Credit identity or reference already reserved' USING ERRCODE='23505'; END IF;
 SELECT EXISTS(SELECT FROM public."NativeOperationalCreditSubmission" s WHERE
 (s."firmId",s."clientId",s.kind,s."originalInvoiceId")=(p_firm,p_client,p_kind,p_invoice)
 AND s.id IS DISTINCT FROM p_current_submission AND NOT EXISTS(SELECT FROM public."NativeOperationalCreditReturn" r WHERE r."submissionId"=s.id) AND NOT EXISTS(SELECT FROM public."NativeOperationalCreditApproval" a WHERE a."submissionId"=s.id)) INTO pending;
 IF pending THEN RAISE EXCEPTION 'Resolve the prior submitted credit for this invoice' USING ERRCODE='23514'; END IF;
 IF p_kind='PURCHASE' AND EXISTS(SELECT FROM public."NativeOperationalCreditSubmission" c WHERE
 (c."firmId",c."clientId",c.kind,c."partyId")=(p_firm,p_client,p_kind,invoice."partyId") AND c.id IS DISTINCT FROM p_current_submission
 AND upper(c."creditNoteReference" COLLATE pg_catalog."pg_unicode_fast")=upper(p_reference COLLATE pg_catalog."pg_unicode_fast")) THEN
 warnings:=jsonb_build_array('An existing supplier credit uses this reference for this client and supplier.');
 END IF;


 SELECT coalesce(jsonb_agg(jsonb_build_array(a.id,a."postingSequence"::text,s."manifestHash",o.id,o."originalAmount"::text)
   ORDER BY a."postingSequence"),'[]'::jsonb),coalesce(sum(o."originalAmount"),0),coalesce(bool_or(o.id IS NULL),false)
 INTO prior_basis,prior_total,prior_missing
 FROM public."NativeOperationalCreditApproval" a
 JOIN public."NativeOperationalCreditSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
 LEFT JOIN public."NativeOperationalCreditOpenItem" o ON (o."firmId",o."clientId",o.kind,o."submissionId",o."approvalId")=
 (a."firmId",a."clientId",a.kind,a."submissionId",a.id)
 WHERE (s."firmId",s."clientId",s.kind,s."originalInvoiceId")=(p_firm,p_client,p_kind,p_invoice) AND s.id IS DISTINCT FROM p_current_submission;
 IF prior_missing THEN
 RAISE EXCEPTION 'Prior approved credit principal is not proven' USING ERRCODE='23514'; END IF;

 SELECT coalesce(jsonb_object_agg(x."originalLineNumber",x.amount),'{}'::jsonb) INTO prior_by_line FROM (
 SELECT l."originalLineNumber",sum(CASE WHEN s.kind='SALES' THEN l.debit ELSE l.credit END) amount
 FROM public."NativeOperationalCreditApproval" a
 JOIN public."NativeOperationalCreditSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
 JOIN public."NativeOperationalCreditJournalLine" l ON (l."firmId",l."clientId",l."submissionId",l."chartVersionId")=(s."firmId",s."clientId",s.id,s."chartVersionId")
 WHERE (s."firmId",s."clientId",s.kind,s."originalInvoiceId")=(p_firm,p_client,p_kind,p_invoice)
 AND s.id IS DISTINCT FROM p_current_submission AND l."originalLineNumber" IS NOT NULL
 GROUP BY l."originalLineNumber") x;
 IF prior_total>principal."originalAmount" OR prior_total IS DISTINCT FROM
   (SELECT coalesce(sum(v.value::text::numeric),0) FROM jsonb_each(prior_by_line) v) THEN
 RAISE EXCEPTION 'Cumulative original credit ledger is not proven' USING ERRCODE='23514'; END IF;

 FOR item IN SELECT q.value FROM jsonb_array_elements(p_requested) q LOOP
   IF jsonb_typeof(item)<>'object' OR jsonb_typeof(item->'originalLineNumber') IS DISTINCT FROM 'number'
   OR (item->>'originalLineNumber') !~ '^[1-9][0-9]{0,2}$' OR jsonb_typeof(item->'amount') IS DISTINCT FROM 'string'
   OR (item->>'amount') !~ '^(0|[1-9][0-9]{0,12})\.[0-9]{6}$'
   OR (CASE WHEN p_kind='SALES' THEN item-'originalLineNumber'-'amount' ELSE item-'originalLineNumber'-'amount'-'accountCode' END)<>'{}'::jsonb
   THEN RAISE EXCEPTION 'Positive exact original credit line required' USING ERRCODE='22023'; END IF;
 END LOOP;
 SELECT jsonb_agg(q.value ORDER BY (q.value->>'originalLineNumber')::int) INTO normalized FROM jsonb_array_elements(p_requested) q;
 IF p_requested IS DISTINCT FROM normalized THEN
   RAISE EXCEPTION 'Credit input must be normalized and sorted by original line' USING ERRCODE='22023'; END IF;

 FOR item IN SELECT q.value FROM jsonb_array_elements(normalized) q LOOP
   n:=(item->>'originalLineNumber')::int; amt:=(item->>'amount')::numeric;
   IF n<=previous OR n>100 OR amt<=0 THEN RAISE EXCEPTION 'Credit lines must be positive and unique' USING ERRCODE='22023'; END IF;
   previous:=n;
   SELECT q.value INTO quoted FROM jsonb_array_elements(invoice.lines) q WHERE (q.value->>'lineNumber')::int=n;
   IF NOT FOUND OR (p_kind='PURCHASE' AND item->>'accountCode' IS DISTINCT FROM quoted->>'accountCode') THEN
   RAISE EXCEPTION 'Credit line must refer to exact original invoice account' USING ERRCODE='22023'; END IF;
   max_amt:=(quoted->>(CASE WHEN p_kind='SALES' THEN 'net' ELSE 'gross' END))::numeric;
   IF max_amt IS NULL OR amt>max_amt-coalesce((prior_by_line->>n::text)::numeric,0) THEN RAISE EXCEPTION 'Credit exceeds its exact original line amount' USING ERRCODE='23514'; END IF;
   SELECT * INTO acc FROM public."ClientLedgerAccount" a WHERE
   (a."firmId",a."clientId",a."chartId",a.id)=(p_firm,p_client,invoice."chartVersionId",(quoted->>'accountId')::uuid)
   AND a."accountCode"=quoted->>'accountCode' AND a."accountName"=quoted->>'accountName' AND a.status='ACTIVE' AND a."isPosting"
   AND ((p_kind='SALES' AND a."accountType"='INCOME') OR (p_kind='PURCHASE' AND a."accountType" IN ('EXPENSE','ASSET')))
   AND NOT public.native_operational_control_account(p_firm,p_client,invoice."chartVersionId",a.id,p_post_date);
   IF NOT FOUND THEN RAISE EXCEPTION 'Original credit account unavailable' USING ERRCODE='23514'; END IF;
   ordinal:=ordinal+1; total:=total+amt;
   rows:=rows||jsonb_build_array(jsonb_build_object('lineNumber',ordinal,'originalLineNumber',n,'accountId',acc.id,
    'accountCode',acc."accountCode",'accountName',acc."accountName",
    'description',(CASE WHEN p_kind='SALES' THEN 'Credit note against original invoice line ' ELSE 'Supplier credit against purchase line ' END)||n::text,
    'debit',CASE WHEN p_kind='SALES' THEN trunc(amt,6)::text ELSE '0.000000' END,
    'credit',CASE WHEN p_kind='PURCHASE' THEN trunc(amt,6)::text ELSE '0.000000' END,'creditAmount',trunc(amt,6)::text));
 END LOOP;
 IF p_kind='SALES' THEN
  SELECT jsonb_agg(q.value||jsonb_build_object('lineNumber',q.ord) ORDER BY q.ord) INTO rows
  FROM (SELECT x.value,row_number() OVER(ORDER BY (x.value->>'accountCode') COLLATE "C",(x.value->>'originalLineNumber')::int) ord
    FROM jsonb_array_elements(rows) x) q;
 END IF;
 IF total<=0 OR total>principal."originalAmount"-prior_total THEN RAISE EXCEPTION 'Credit exceeds original principal' USING ERRCODE='23514'; END IF;
 rows:=rows||jsonb_build_array(jsonb_build_object('lineNumber',ordinal+1,'originalLineNumber',0,'accountId',ctl.id,
   'accountCode',ctl."accountCode",'accountName',ctl."accountName",
   'description',CASE WHEN p_kind='SALES' THEN 'Client sales credit receivable reduction' ELSE 'Supplier credit · AP reduction' END,
   'debit',CASE WHEN p_kind='PURCHASE' THEN trunc(total,6)::text ELSE '0.000000' END,
   'credit',CASE WHEN p_kind='SALES' THEN trunc(total,6)::text ELSE '0.000000' END,'creditAmount',trunc(total,6)::text));
 m:=jsonb_build_object('version',CASE WHEN p_kind='SALES' THEN 'client-sales-credit-v1' ELSE 'client-purchase-credit-v1' END,
 'creditNoteId',p_credit,'creditNoteReference',p_reference,'originalSubmissionId',orig.id,'originalOpenItemId',principal.id,
 'currency',invoice.currency,'originalManifestHash',orig."manifestHash",'profileId',invoice."nativeProfileId",'profileRevision',invoice."profileRevision"::text,
 'periodId',period.id,'postingDate',to_char(p_post_date,'YYYY-MM-DD'),'mandateId',invoice."mandateId",'mandateGeneration',mandate::text,
 'reason',p_reason,'sourceReceiptId',NULL,'sourceReceiptHash',NULL,'sourceBasis',p_source,'totalCredit',trunc(total,6)::text,'lines',rows)
 || CASE WHEN p_kind='SALES' THEN jsonb_build_object('invoiceId',p_invoice,'customerId',principal."partyId",'originalTaxTreatment','NONE',
 'receivableRoleId',cfg.id,'receivableAccountId',ctl.id) ELSE jsonb_build_object('originalInvoiceId',p_invoice,'supplierId',principal."partyId",
 'chartVersionId',invoice."chartVersionId",'payableRoleId',cfg.id,'payableAccountId',ctl.id,'unlinkedExceptionRationale','') END;
 dd:=encode(sha256(convert_to(jsonb_build_array('native-credit-submit-preview-v1',p_firm,p_client,p_kind,p_actor,p_epoch::text,p_current_submission,
  approval.id,approval."postingSequence"::text,invoice."snapshotHash",invoice."chartPublicationDigest",orig."controlRoleDecisionId",
  period.revision::text,period.status,principal."originalAmount"::text,m,normalized,warnings,prior_basis,prior_by_line)::text,'UTF8')),'hex');
 RETURN jsonb_build_object('digest',dd,'manifest',m,'originalSubmissionId',orig.id,'originalApprovalId',approval.id,'originalOpenItemId',principal.id,
 'chartVersionId',invoice."chartVersionId",'partyId',principal."partyId",'controlRoleId',cfg.id,'controlRoleDecisionId',orig."controlRoleDecisionId",
 'controlAccountId',ctl.id,'originalAmount',trunc(principal."originalAmount",6)::text,'previouslyCredited',trunc(prior_total,6)::text,
 'remainingCreditLimit',trunc(principal."originalAmount"-prior_total,6)::text,'duplicateWarnings',warnings);
END $$;

-- Fresh databases migrate before db:roles. Keep the upgrade grants for roles already
-- provisioned; db:roles applies the same grants later.
DO $native_period_close_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "NativeClientPeriodClose" TO auditsphere_api;
  END IF;
END;
$native_period_close_grants$;

COMMIT;
