BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT'
));

CREATE TABLE "NativeOperationalInvoiceDraft" (
 id uuid PRIMARY KEY, "invoiceId" uuid NOT NULL, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "periodId" uuid NOT NULL,
 "nativeProfileId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
 "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL, "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 kind varchar(8) NOT NULL CHECK (kind IN ('SALES','PURCHASE')), "commandId" uuid NOT NULL CHECK ("commandId"<>'00000000-0000-0000-0000-000000000000'),
 "intentHash" char(64) NOT NULL CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
 revision bigint NOT NULL DEFAULT 1 CHECK (revision=1), status varchar(8) NOT NULL DEFAULT 'DRAFT' CHECK (status='DRAFT'),
 "partyId" uuid NOT NULL, "partyRevision" bigint NOT NULL CHECK ("partyRevision">0), "partyAmendmentId" uuid,
 "chartVersionId" uuid NOT NULL, "chartPublicationDigest" char(64) NOT NULL CHECK ("chartPublicationDigest" ~ '^[a-f0-9]{64}$'),
 currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
 "documentDate" date NOT NULL, "accountingDate" date NOT NULL,"supplyDate" date NOT NULL,"dueDate" date NOT NULL,"receiptDate" date,
 reference varchar(100) NOT NULL CHECK (reference ~ '[^[:space:]]' AND reference !~ '^[[:space:]]|[[:space:]]$'),
 "sourceReference" varchar(200) NOT NULL CHECK ("sourceReference" !~ '^[[:space:]]|[[:space:]]$'),
 "evidenceReference" varchar(2000) NOT NULL CHECK ("evidenceReference" !~ '^[[:space:]]|[[:space:]]$'),
 "normalizedSupplierReference" varchar(200),
 policy jsonb NOT NULL, lines jsonb NOT NULL,
 "statedNet" numeric, "statedTax" numeric,"statedGross" numeric,
 net numeric(19,6) NOT NULL DEFAULT 0, gross numeric(19,6) NOT NULL DEFAULT 0,
 snapshot jsonb NOT NULL DEFAULT '{}'::jsonb, "snapshotHash" char(64) NOT NULL DEFAULT repeat('0',64),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK ((kind='SALES' AND "receiptDate" IS NULL AND "statedNet" IS NULL AND "statedTax" IS NULL AND "statedGross" IS NULL AND "normalizedSupplierReference" IS NULL)
 OR (kind='PURCHASE' AND "receiptDate" IS NOT NULL AND "receiptDate">="documentDate" AND "statedNet" IS NOT NULL AND "statedTax"=0
  AND "statedGross" IS NOT NULL AND "normalizedSupplierReference" IS NOT NULL AND "evidenceReference" ~ '[^[:space:]]')),
 CHECK (("partyRevision"=1 AND "partyAmendmentId" IS NULL) OR ("partyRevision">1 AND "partyAmendmentId" IS NOT NULL)),
 CHECK ("dueDate">="documentDate" AND isfinite("documentDate") AND isfinite("accountingDate") AND isfinite("dueDate") AND isfinite("supplyDate") AND ("receiptDate" IS NULL OR isfinite("receiptDate"))),
 CONSTRAINT native_invoice_command_key UNIQUE ("firmId","clientId",kind,"actorId","commandId"),
 CONSTRAINT native_invoice_reference_key UNIQUE ("firmId","clientId",kind,reference),
 CONSTRAINT native_invoice_id_key UNIQUE ("firmId","clientId",kind,"invoiceId"),
 CONSTRAINT native_invoice_amendment_fk FOREIGN KEY ("firmId","clientId","partyId","partyAmendmentId","partyRevision") REFERENCES "NativeCounterpartyAmendment"("firmId","clientId","counterpartyId",id,revision) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_period_fk FOREIGN KEY ("firmId","clientId","periodId") REFERENCES "NativeBookkeepingPeriod"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_invoice_profile_fk FOREIGN KEY ("firmId","clientId","nativeProfileId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId","profileId","revision") ON DELETE RESTRICT,
 CONSTRAINT native_invoice_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_invoice_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_invoice_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT,
 CONSTRAINT native_invoice_chart_fk FOREIGN KEY ("firmId","clientId","chartVersionId") REFERENCES "ClientLedgerChart"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_invoice_party_fk FOREIGN KEY ("firmId","clientId","partyId") REFERENCES "NativeBookkeepingCounterparty"("firmId","clientId","id") ON DELETE RESTRICT
);

CREATE FUNCTION native_operational_invoice_intent(uuid,uuid,uuid,text,jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_object('version','auditspherejs-native-invoice-intent-v1',
 'firmId',$1,'clientId',$2,'actorId',$3,'kind',$4,'intent',$5)::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION native_operational_invoice_intent(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;

CREATE FUNCTION check_native_operational_invoice_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint; newest public."ClientAcceptanceDecision"%ROWTYPE; profile_currency varchar(3);
 party public."NativeBookkeepingCounterparty"%ROWTYPE; amendment public."NativeCounterpartyAmendment"%ROWTYPE; account public."ClientLedgerAccount"%ROWTYPE;
 row jsonb; ord bigint; places integer; factor numeric; qty numeric; price numeric; discount numeric; raw numeric; whole numeric; tail numeric;
 amount numeric; total numeric:=0; built jsonb[]:=ARRAY[]::jsonb[]; intent jsonb; customer jsonb; seller jsonb; duplicate_count bigint;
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
 IF NEW."intentHash"::text IS DISTINCT FROM public.native_operational_invoice_intent(NEW."firmId",NEW."clientId",NEW."actorId",NEW.kind,intent)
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
  SELECT count(*) INTO duplicate_count FROM public."NativeOperationalInvoiceDraft" d WHERE (d."firmId",d."clientId",d.kind,d."partyId",d."normalizedSupplierReference")=
   (NEW."firmId",NEW."clientId",'PURCHASE',party.id,NEW."normalizedSupplierReference");
 ELSE
  SELECT jsonb_build_object('clientId',id,'legalName',"legalName",'registrationNumber',"registrationNumber",'taxRegistrationNumber',"taxId",'jurisdiction',jurisdiction)
    INTO seller FROM public."Client" WHERE ( "firmId",id)=(NEW."firmId",NEW."clientId") AND "legalName" ~ '[^[:space:]]';
  IF NOT FOUND THEN RAISE EXCEPTION 'Authoritative seller legal name required' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO duplicate_count FROM public."NativeOperationalInvoiceDraft" d WHERE (d."firmId",d."clientId",d.kind,d."sourceReference")=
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
CREATE TRIGGER native_invoice_draft_verify BEFORE INSERT ON "NativeOperationalInvoiceDraft" FOR EACH ROW EXECUTE FUNCTION check_native_operational_invoice_draft();
CREATE TRIGGER native_invoice_draft_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalInvoiceDraft" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
