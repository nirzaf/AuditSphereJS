BEGIN;

ALTER TABLE "NativeOperationalInvoiceDraft"
 DROP CONSTRAINT "NativeOperationalInvoiceDraft_revision_check",
 DROP CONSTRAINT native_invoice_reference_key,
 DROP CONSTRAINT native_invoice_id_key,
 ADD COLUMN "previousRevisionId" uuid,
 ADD COLUMN "previousRevision" bigint,
 ADD CONSTRAINT native_invoice_distinct_row_check CHECK (id<>"invoiceId"),
 ADD CONSTRAINT native_invoice_revision_chain_check CHECK (
  (revision=1 AND "previousRevisionId" IS NULL AND "previousRevision" IS NULL)
  OR (revision>1 AND "previousRevisionId" IS NOT NULL AND "previousRevision" IS NOT NULL AND "previousRevision"=revision-1)
 ),
 ADD CONSTRAINT native_invoice_revision_key UNIQUE ("firmId","clientId",kind,"invoiceId",revision),
 ADD CONSTRAINT native_invoice_previous_target_key UNIQUE ("firmId","clientId",kind,"invoiceId",id,revision),
 ADD CONSTRAINT native_invoice_previous_fk FOREIGN KEY ("firmId","clientId",kind,"invoiceId","previousRevisionId","previousRevision")
 REFERENCES "NativeOperationalInvoiceDraft"("firmId","clientId",kind,"invoiceId",id,revision) ON DELETE RESTRICT;
CREATE UNIQUE INDEX native_invoice_first_reference_key ON "NativeOperationalInvoiceDraft" ("firmId","clientId",kind,reference) WHERE revision=1;
CREATE FUNCTION native_operational_invoice_edit_intent(uuid,uuid,uuid,text,uuid,bigint,jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_object('version','auditspherejs-native-invoice-edit-v2',
 'firmId',$1,'clientId',$2,'actorId',$3,'kind',$4,'invoiceId',$5,'expectedRevision',$6::text,'intent',$7)::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION native_operational_invoice_edit_intent(uuid,uuid,uuid,text,uuid,bigint,jsonb) FROM PUBLIC;
CREATE OR REPLACE FUNCTION check_native_operational_invoice_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint; newest public."ClientAcceptanceDecision"%ROWTYPE; profile_currency varchar(3);
 party public."NativeBookkeepingCounterparty"%ROWTYPE; amendment public."NativeCounterpartyAmendment"%ROWTYPE; account public."ClientLedgerAccount"%ROWTYPE;
 row jsonb; ord bigint; places integer; factor numeric; qty numeric; price numeric; discount numeric; raw numeric; whole numeric; tail numeric;
 amount numeric; total numeric:=0; built jsonb[]:=ARRAY[]::jsonb[]; intent jsonb; customer jsonb; seller jsonb; duplicate_count bigint; prior public."NativeOperationalInvoiceDraft"%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Invoice drafts require a current client-wide mandate' USING ERRCODE='23514';
  END IF;
  -- Serialize invoice commands with mandate and chart changes on this client.
  SELECT "inputGeneration" INTO current_generation FROM public."Client"
    WHERE id=NEW."clientId" AND "firmId"=NEW."firmId" AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active client required' USING ERRCODE='23514'; END IF;
  SELECT currency INTO profile_currency FROM public."AccountingProfileRevision"
    WHERE ("firmId","clientId","profileId",revision)=(NEW."firmId",NEW."clientId",NEW."nativeProfileId",NEW."profileRevision")
      AND "sourceMode"='NATIVE_BOOKKEEPING' AND "nativeAcceptanceDecisionId" IS NOT NULL;
  IF NOT FOUND OR NEW.currency<>profile_currency THEN
    RAISE EXCEPTION 'Exact native profile and functional currency required' USING ERRCODE='23514';
  END IF;
  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
    WHERE u.id=NEW."actorId" AND u.active AND m.role=u.role
      AND u.role IN ('PREPARER','REVIEWER','APPROVER')
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."authorityEngagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current native period staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Native period command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE','NATIVE_INVOICE_DRAFT','COUNTERPARTY_MANAGE'] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
      AND g.capability=permission AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL)
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
    ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'Separate current client-wide native period authority required' USING ERRCODE='23514'; END IF;
  END LOOP;
  SELECT * INTO newest FROM public."ClientAcceptanceDecision"
    WHERE "firmId"=NEW."firmId" AND "clientId"=NEW."clientId" AND "engagementId" IS NULL AND "serviceRoute"='BOOKKEEPING'
    ORDER BY generation DESC,"decidedAt" DESC NULLS LAST,id DESC LIMIT 1;
  IF NOT FOUND OR newest.id IS DISTINCT FROM NEW."mandateId" OR newest."opportunityId" IS NOT NULL
    OR newest.generation IS DISTINCT FROM current_generation OR newest.decision<>'Accepted' OR coalesce(newest.conditions,'')<>''
    OR newest."decidedByUserId" IS NULL OR newest."decidedAt" IS NULL OR newest."decidedAt">at_time
    OR newest."evaluationSnapshotDigest" !~ '^[a-f0-9]{64}$' OR btrim(newest."evaluationTemplateVersion") IN ('','NONE') THEN
    RAISE EXCEPTION 'Current unconditional client-level BOOKKEEPING decision required' USING ERRCODE='23514';
  END IF;



 IF NEW.revision>1 THEN
  SELECT * INTO prior FROM public."NativeOperationalInvoiceDraft"
  WHERE ("firmId","clientId",kind,"invoiceId")=(NEW."firmId",NEW."clientId",NEW.kind,NEW."invoiceId")
  ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND OR prior.status<>'DRAFT' OR prior."actorId"<>NEW."actorId" OR prior.reference IS DISTINCT FROM NEW.reference
   OR NEW."previousRevisionId" IS DISTINCT FROM prior.id OR NEW."previousRevision" IS DISTINCT FROM prior.revision
   OR NEW.revision-1<>prior.revision THEN
   RAISE EXCEPTION 'Exact current maker-owned native invoice draft predecessor required' USING ERRCODE='23514';
  END IF;
 END IF;
 IF NOT EXISTS(SELECT FROM public."NativeBookkeepingPeriod" p WHERE (p."firmId",p."clientId",p.id,p."nativeProfileId",p."profileRevision",p.currency)=
 (NEW."firmId",NEW."clientId",NEW."periodId",NEW."nativeProfileId",NEW."profileRevision",NEW.currency)
 AND p.status='DRAFT' AND NEW."accountingDate" BETWEEN p."startDate" AND p."endDate") THEN
 RAISE EXCEPTION 'Exact native accounting period and currency required' USING ERRCODE='23514'; END IF;
 SELECT * INTO party FROM public."NativeBookkeepingCounterparty" p WHERE (p."firmId",p."clientId",p.id)=(NEW."firmId",NEW."clientId",NEW."partyId")
 AND (p.role='BOTH' OR (NEW.kind='SALES' AND p.role='CUSTOMER') OR (NEW.kind='PURCHASE' AND p.role='SUPPLIER'));
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact eligible native counterparty required' USING ERRCODE='23514'; END IF;
 SELECT p.* INTO amendment FROM public."NativeCounterpartyAmendment" p
 JOIN public."NativeCounterpartyAmendmentDecision" d ON (d."firmId",d."clientId",d."counterpartyId",d."amendmentId",d.revision)=
 (p."firmId",p."clientId",p."counterpartyId",p.id,p.revision)
 WHERE (p."firmId",p."clientId",p."counterpartyId")=(NEW."firmId",NEW."clientId",party.id)
 AND d.decision='APPROVE' AND d."actorId"<>p."actorId" ORDER BY p.revision DESC LIMIT 1;
 IF NEW."partyRevision" IS DISTINCT FROM coalesce(amendment.revision,1) OR NEW."partyAmendmentId" IS DISTINCT FROM amendment.id THEN
 RAISE EXCEPTION 'Counterparty basis changed' USING ERRCODE='23514'; END IF;
 IF 1<>(SELECT count(*) FROM (SELECT FROM public."ClientLedgerChart" WHERE ("firmId","clientId")=(NEW."firmId",NEW."clientId")
 AND status='APPROVED' AND "effectiveFrom"<=NEW."accountingDate" AND ("effectiveTo" IS NULL OR "effectiveTo">=NEW."accountingDate") LIMIT 2) c)
 OR NOT EXISTS(SELECT FROM public."ClientLedgerChart" WHERE ("firmId","clientId",id,"publicationDigest")=
 (NEW."firmId",NEW."clientId",NEW."chartVersionId",NEW."chartPublicationDigest")
 AND status='APPROVED' AND "publishedAt"<=at_time AND "effectiveFrom"<=NEW."accountingDate" AND ("effectiveTo" IS NULL OR "effectiveTo">=NEW."accountingDate"))
 THEN RAISE EXCEPTION 'One independently approved chart is required' USING ERRCODE='23514'; END IF;
 IF jsonb_typeof(NEW.policy)<>'object' OR (NEW.policy->>'decimalPlaces')!~'^[0-6]$' OR NEW.policy IS DISTINCT FROM
 jsonb_build_object('currency',NEW.currency,'decimalPlaces',(NEW.policy->>'decimalPlaces')::integer,'midpointRule','TO_EVEN','residualTreatment','REJECT','maximumResidualMinorUnits',0,'roundingAccountCode','')
 OR jsonb_typeof(NEW.lines)<>'array' OR octet_length(NEW.lines::text)>2000000 OR NEW.snapshot<>'{}'::jsonb OR NEW."snapshotHash"<>repeat('0',64)
 OR NEW.net<>0 OR NEW.gross<>0 OR NEW."normalizedSupplierReference" IS NOT NULL
 THEN RAISE EXCEPTION 'Only reviewed untaxed policy and raw draft lines are accepted' USING ERRCODE='23514'; END IF;
 IF jsonb_array_length(NEW.lines) NOT BETWEEN 1 AND (CASE WHEN NEW.kind='PURCHASE' THEN 99 ELSE 100 END)
 THEN RAISE EXCEPTION 'Invoice line count out of bounds' USING ERRCODE='23514'; END IF;
 places:=(NEW.policy->>'decimalPlaces')::integer; factor:=power(10::numeric,places);
 FOR row,ord IN SELECT value,ordinality FROM jsonb_array_elements(NEW.lines) WITH ORDINALITY LOOP
  IF jsonb_typeof(row)<>'object' OR NOT (row ?& ARRAY['accountCode','description','quantity','unitPrice','discount'])
   OR row-ARRAY['accountCode','description','quantity','unitPrice','discount']<>'{}'::jsonb
   OR jsonb_typeof(row->'accountCode')<>'string' OR jsonb_typeof(row->'description')<>'string'
   OR length(row->>'description') NOT BETWEEN 1 AND 2000 OR (row->>'description') !~ '[^[:space:]]' OR (row->>'description') ~ '^[[:space:]]|[[:space:]]$'
   OR EXISTS (SELECT FROM unnest(ARRAY['quantity','unitPrice','discount']) f WHERE jsonb_typeof(row->f)<>'string'
    OR (row->>f) COLLATE "C" !~ '^(0|[1-9][0-9]{0,12})[.][0-9]{6}$')
   THEN RAISE EXCEPTION 'Invalid exact invoice line input' USING ERRCODE='23514'; END IF;
  qty:=(row->>'quantity')::numeric; price:=(row->>'unitPrice')::numeric; discount:=(row->>'discount')::numeric;
  raw:=qty*price-discount;
  IF qty<=0 OR qty>1000000000 OR raw<0 OR raw>9999999999999.999999 THEN RAISE EXCEPTION 'Invoice amount outside exact bounds' USING ERRCODE='23514'; END IF;
  whole:=trunc(raw*factor); tail:=raw*factor-whole;
  amount:=(whole+CASE WHEN tail>0.5 OR (tail=0.5 AND mod(whole,2)=1) THEN 1 ELSE 0 END)/factor;
  total:=total+amount;
  SELECT * INTO account FROM public."ClientLedgerAccount" a WHERE (a."firmId",a."clientId",a."chartId")=
   (NEW."firmId",NEW."clientId",NEW."chartVersionId") AND a."accountCode" COLLATE "C"=(row->>'accountCode') COLLATE "C" AND a.status='ACTIVE' AND a."isPosting"
   AND ((NEW.kind='SALES' AND a."accountType"='INCOME') OR (NEW.kind='PURCHASE' AND a."accountType" IN ('EXPENSE','ASSET')));
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact eligible invoice posting account required' USING ERRCODE='23514'; END IF;
  built:=array_append(built,row || jsonb_build_object('lineNumber',ord,'accountId',account.id,'accountName',account."accountName",
    'net',trunc(amount,CASE WHEN NEW.kind='SALES' THEN places ELSE 6 END)::text,'gross',trunc(amount,CASE WHEN NEW.kind='SALES' THEN places ELSE 6 END)::text,'tax','0.000000'));
 END LOOP;
 IF total>9999999999999.999999 OR (NEW.kind='PURCHASE' AND
 (NEW."statedNet" IS DISTINCT FROM total OR NEW."statedGross" IS DISTINCT FROM total OR NEW."statedTax" IS DISTINCT FROM 0
 OR greatest(scale(NEW."statedNet"),scale(NEW."statedGross"),scale(NEW."statedTax"))>6)) THEN
 RAISE EXCEPTION 'Invoice totals disagree with the declared exact amounts' USING ERRCODE='23514'; END IF;
 intent:=jsonb_build_object('commandId',NEW."commandId",'periodId',NEW."periodId",'partyId',NEW."partyId",'reference',NEW.reference,
 'sourceReference',NEW."sourceReference",'evidenceReference',NEW."evidenceReference",'documentDate',to_char(NEW."documentDate",'YYYY-MM-DD'),
 'accountingDate',to_char(NEW."accountingDate",'YYYY-MM-DD'),'supplyDate',to_char(NEW."supplyDate",'YYYY-MM-DD'),
 'dueDate',to_char(NEW."dueDate",'YYYY-MM-DD'),'receiptDate',to_char(NEW."receiptDate",'YYYY-MM-DD'),'currency',NEW.currency,'policy',NEW.policy,
 'lines',NEW.lines,'statedNet',NEW."statedNet"::numeric(19,6)::text,'statedTax',NEW."statedTax"::numeric(19,6)::text,'statedGross',NEW."statedGross"::numeric(19,6)::text);
 IF NEW."intentHash"::text IS DISTINCT FROM (CASE WHEN NEW.revision=1 THEN
   public.native_operational_invoice_intent(NEW."firmId",NEW."clientId",NEW."actorId",NEW.kind,intent)
  ELSE public.native_operational_invoice_edit_intent(NEW."firmId",NEW."clientId",NEW."actorId",NEW.kind,NEW."invoiceId",NEW."previousRevision",intent) END)
 THEN RAISE EXCEPTION 'Exact actor-bound native invoice intent required' USING ERRCODE='23514'; END IF;
 customer:=jsonb_build_object('id',party.id,'clientId',party."clientId",'legalName',party."legalName",'displayName',coalesce(amendment."displayName",party."displayName"),
 'role',party.role,'country',party.country,'address',coalesce(amendment.address,party.address),'taxIdentifier',coalesce(amendment."taxIdentifier",party."taxIdentifier"),
 'contactDetails',coalesce(amendment."contactDetails",party."contactDetails"),'paymentTerms',coalesce(amendment."paymentTerms",party."paymentTerms"),
 'defaultCurrency',party."defaultCurrency",'externalSystem',party."externalSystem",'externalReference',party."externalReference",
 'createdByUserId',party."actorId",'createdAt',to_char(party."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'revision',NEW."partyRevision"::text,'effectiveAmendmentId',amendment.id);
 IF NEW.kind='PURCHASE' THEN
  NEW."normalizedSupplierReference":=regexp_replace(upper(normalize(NEW."sourceReference",NFKC) COLLATE pg_catalog.pg_unicode_fast) COLLATE pg_catalog.pg_unicode_fast,'[^[:alnum:]]','','g');
  IF NEW."normalizedSupplierReference"='' THEN RAISE EXCEPTION 'Supplier invoice reference lacks normalized identity' USING ERRCODE='23514'; END IF;
  SELECT count(DISTINCT d."invoiceId") INTO duplicate_count FROM public."NativeOperationalInvoiceDraft" d WHERE d."invoiceId"<>NEW."invoiceId" AND (d."firmId",d."clientId",d.kind,d."partyId",d."normalizedSupplierReference")=
   (NEW."firmId",NEW."clientId",'PURCHASE',party.id,NEW."normalizedSupplierReference");
 ELSE
  SELECT jsonb_build_object('clientId',id,'legalName',"legalName",'registrationNumber',"registrationNumber",'taxRegistrationNumber',"taxId",'jurisdiction',jurisdiction)
    INTO seller FROM public."Client" WHERE ( "firmId",id)=(NEW."firmId",NEW."clientId") AND "legalName" ~ '[^[:space:]]';
  IF NOT FOUND THEN RAISE EXCEPTION 'Authoritative seller legal name required' USING ERRCODE='23514'; END IF;
  SELECT count(DISTINCT d."invoiceId") INTO duplicate_count FROM public."NativeOperationalInvoiceDraft" d WHERE d."invoiceId"<>NEW."invoiceId" AND (d."firmId",d."clientId",d.kind,d."sourceReference")=
   (NEW."firmId",NEW."clientId",'SALES',NEW."sourceReference") AND NEW."sourceReference"<>'';
 END IF;
 NEW.net:=total; NEW.gross:=total; NEW.lines:=to_jsonb(built);
 NEW.snapshot:=(intent-'lines'-'commandId') || jsonb_build_object('version',CASE WHEN NEW.kind='SALES' THEN 'client-sales-draft-v1' ELSE 'client-purchase-invoice-v1' END,
 'engineVersion','native-invoice-line-net-v1','profileId',NEW."nativeProfileId",'profileRevision',NEW."profileRevision"::text,
 'chartVersionId',NEW."chartVersionId",'chartPublicationDigest',NEW."chartPublicationDigest",'lines',NEW.lines,
 'net',trunc(NEW.net,CASE WHEN NEW.kind='SALES' THEN places ELSE 6 END)::text,'gross',trunc(NEW.gross,CASE WHEN NEW.kind='SALES' THEN places ELSE 6 END)::text,'tax','0.000000','taxTreatment','NONE','seller',seller,
 'possibleDuplicateCount',duplicate_count,'possibleDuplicateSourceReference',duplicate_count>0,
 'lateArrival',NEW."receiptDate">NEW."documentDate",'sourceReceiptId',NULL,'sourceReceiptHash',NULL);
 IF NEW.kind='SALES' THEN
  NEW.snapshot:=NEW.snapshot || jsonb_build_object('draftReference',NEW.reference,'customer',customer);
 ELSE
  NEW.snapshot:=NEW.snapshot || jsonb_build_object('voucherReference',NEW.reference,'supplierId',party.id,'supplierName',customer->>'displayName',
    'supplierInvoiceReference',NEW."sourceReference",'normalizedSupplierReference',NEW."normalizedSupplierReference");
 END IF;
 NEW."snapshotHash":=encode(sha256(convert_to(NEW.snapshot::text,'UTF8')),'hex');
 NEW."createdAt":=at_time; RETURN NEW;
END $$;
COMMIT;
