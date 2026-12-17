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
 'NATIVE_CREDIT_APPROVE'
));

CREATE TABLE "NativeOperationalCreditApproval" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,
 kind varchar(8) NOT NULL CHECK (kind IN ('SALES','PURCHASE')),"submissionId" uuid NOT NULL UNIQUE,
 "actorId" uuid NOT NULL CONSTRAINT "native_credit_approval_actorId_fkey" REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),"authorityEngagementId" uuid NOT NULL,
 "commandId" uuid NOT NULL CHECK ("commandId"<>'00000000-0000-0000-0000-000000000000'),
 reason varchar(2000) NOT NULL,"duplicateResolutionReason" varchar(2000) NOT NULL DEFAULT '',
 "previewDigest" char(64) NOT NULL CHECK ("previewDigest" ~ '^[a-f0-9]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT repeat('0',64) CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
 "journalRevision" bigint NOT NULL DEFAULT 3 CHECK ("journalRevision"=3),
 "postingSequence" bigint NOT NULL DEFAULT 0 CHECK ("postingSequence">0),
 "reviewContextJson" text NOT NULL DEFAULT '',"createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_credit_approval_post_key UNIQUE ("firmId","clientId","commandId"),
 CONSTRAINT native_credit_approval_sequence UNIQUE ("firmId","clientId","postingSequence"),
 CONSTRAINT native_credit_approval_submit UNIQUE ("firmId","clientId",kind,"submissionId"),
 CONSTRAINT native_credit_approval_exact UNIQUE ("firmId","clientId",kind,"submissionId",id),
 CONSTRAINT native_credit_approval_fk FOREIGN KEY ("firmId","clientId",kind,"submissionId")
 REFERENCES "NativeOperationalCreditSubmission"("firmId","clientId",kind,id) ON DELETE RESTRICT,
 CONSTRAINT native_credit_approval_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
 REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);

CREATE TABLE "NativeOperationalCreditOpenItem" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,
 kind varchar(8) NOT NULL CHECK(kind IN ('SALES','PURCHASE')),"submissionId" uuid NOT NULL UNIQUE,"approvalId" uuid NOT NULL UNIQUE,
 "originalInvoiceId" uuid NOT NULL,"originalOpenItemId" uuid NOT NULL,
 "creditNoteId" uuid NOT NULL,"journalId" uuid NOT NULL,"periodId" uuid NOT NULL,"partyId" uuid NOT NULL,
 "controlRoleId" uuid NOT NULL,"controlAccountId" uuid NOT NULL,"chartVersionId" uuid NOT NULL,
 direction varchar(6) NOT NULL CHECK((kind='SALES' AND direction='CREDIT') OR (kind='PURCHASE' AND direction='DEBIT')),
 currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
 "originalAmount" numeric(19,6) NOT NULL CHECK ("originalAmount">0),"postingDate" date NOT NULL CHECK(isfinite("postingDate")),
 "postedAt" timestamptz(6) NOT NULL,
 CONSTRAINT native_credit_open_approval_key UNIQUE ("firmId","clientId",kind,"submissionId","approvalId"),
 CONSTRAINT native_credit_open_origin_key UNIQUE ("firmId","clientId",kind,"creditNoteId"),
 CONSTRAINT native_credit_open_approval_fk FOREIGN KEY ("firmId","clientId",kind,"submissionId","approvalId")
 REFERENCES "NativeOperationalCreditApproval"("firmId","clientId",kind,"submissionId",id) ON DELETE RESTRICT,
 CONSTRAINT native_credit_open_original_fk FOREIGN KEY ("originalOpenItemId") REFERENCES "NativeOperationalInvoiceOpenItem"(id) ON DELETE RESTRICT,
 CONSTRAINT native_credit_open_party_fk FOREIGN KEY ("firmId","clientId","partyId")
 REFERENCES "NativeBookkeepingCounterparty"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_credit_open_period_fk FOREIGN KEY ("firmId","clientId","periodId")
 REFERENCES "NativeBookkeepingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_credit_open_role_fk FOREIGN KEY ("firmId","clientId","controlRoleId")
 REFERENCES "NativeClientAccountRoleConfiguration"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_credit_open_account_fk FOREIGN KEY ("firmId","clientId","chartVersionId","controlAccountId")
 REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT
);

CREATE INDEX native_credit_orig_lookup ON "NativeOperationalCreditSubmission" ("firmId","clientId",kind,"originalInvoiceId");
CREATE INDEX native_credit_open_asof_lookup ON "NativeOperationalCreditOpenItem" ("firmId","clientId","periodId","postingDate");

CREATE TRIGGER native_credit_approval_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalCreditApproval"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_credit_open_item_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalCreditOpenItem"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

ALTER TABLE native_credit_command_registry DROP CONSTRAINT native_credit_command_registry_action_check;
ALTER TABLE native_credit_command_registry ALTER COLUMN action TYPE varchar(7);
ALTER TABLE native_credit_command_registry ADD CONSTRAINT native_credit_command_registry_action_check
 CHECK (action IN ('SUBMIT','RETURN','APPROVE'));

CREATE FUNCTION native_credit_approval_power(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint)
 RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT public.native_credit_authority(p_firm,p_client,p_actor,p_epoch,true,NULL)
 AND EXISTS(SELECT FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(p_firm,p_actor,'NATIVE_CREDIT_APPROVE')
 AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL) AND g."grantedAt"<=statement_timestamp()
 AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">statement_timestamp()))
$$;

CREATE OR REPLACE FUNCTION native_credit_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_review boolean,p_seat uuid DEFAULT NULL)
 RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT p_epoch=coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
   FROM public."IdentitySessionRevocation" i WHERE i."userId"=p_actor),0)
 AND EXISTS (SELECT FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(m."firmId",m."clientId",m."engagementId")
 JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId") AND c.status='ACTIVE'
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId")=(p_firm,p_client)
 AND (p_seat IS NULL OR m."engagementId"=p_seat)
 AND (u.role IN ('REVIEWER','APPROVER') OR (NOT p_review AND u.role='PREPARER')))
 AND NOT EXISTS (SELECT FROM unnest((CASE WHEN p_review THEN ARRAY['FIELDWORK_WRITE','NATIVE_CREDIT_REVIEW','NATIVE_INVOICE_REVIEW']
           ELSE ARRAY['FIELDWORK_WRITE','NATIVE_CREDIT_SUBMIT','NATIVE_INVOICE_DRAFT','COUNTERPARTY_MANAGE','NATIVE_INVOICE_SUBMIT'] END)) cap(permission)
 WHERE NOT EXISTS (SELECT FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(p_firm,p_actor,cap.permission)
 AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
 AND g."grantedAt"<=statement_timestamp() AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">statement_timestamp())))
$$;

CREATE OR REPLACE FUNCTION lock_native_credit_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_review boolean,p_seat uuid)
 RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz:=clock_timestamp();
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
   RAISE EXCEPTION 'Credit commands require a current client snapshot' USING ERRCODE='23514';
 END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) AND status='ACTIVE' FOR UPDATE;
 IF NOT FOUND OR public.native_credit_authority(p_firm,p_client,p_actor,p_epoch,p_review,p_seat) IS DISTINCT FROM TRUE THEN
   RAISE EXCEPTION 'Credit scope denied' USING ERRCODE='42501';
 END IF;
 PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_seat)
 AND (u.role IN ('REVIEWER','APPROVER') OR (NOT p_review AND u.role='PREPARER')) FOR SHARE OF u,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Credit scope denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY (CASE WHEN p_review THEN ARRAY['FIELDWORK_WRITE','NATIVE_CREDIT_REVIEW','NATIVE_INVOICE_REVIEW']
           ELSE ARRAY['FIELDWORK_WRITE','NATIVE_CREDIT_SUBMIT','NATIVE_INVOICE_DRAFT','COUNTERPARTY_MANAGE','NATIVE_INVOICE_SUBMIT'] END) LOOP
   PERFORM g.id FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(p_firm,p_actor,permission)
   AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
   AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
   ORDER BY g.id LIMIT 1 FOR SHARE OF g;
   IF NOT FOUND THEN RAISE EXCEPTION 'Credit scope denied' USING ERRCODE='42501'; END IF;
 END LOOP;
END $$;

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

CREATE OR REPLACE FUNCTION native_credit_return_preview(p_firm uuid,p_client uuid,p_kind text,p_submission uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE s public."NativeOperationalCreditSubmission"%ROWTYPE; draft public."NativeOperationalInvoiceDraft"%ROWTYPE;
 snapshot jsonb; checked jsonb; block text; observed_total numeric; observed_count integer; digest text; can_post boolean;
BEGIN
 IF public.native_credit_authority(p_firm,p_client,p_actor,p_epoch,true,NULL) IS DISTINCT FROM TRUE THEN
 RAISE EXCEPTION 'Credit review scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM public."NativeOperationalCreditSubmission" c WHERE
 (c."firmId",c."clientId",c.kind,c.id)=(p_firm,p_client,p_kind,p_submission) AND c."actorId"<>p_actor;
 IF s.id IS NULL THEN RAISE EXCEPTION 'Independent credit review scope denied' USING ERRCODE='42501'; END IF;
 SELECT d.* INTO draft FROM public."NativeOperationalInvoiceSubmission" o JOIN public."NativeOperationalInvoiceDraft" d
 ON (d."firmId",d."clientId",d.kind,d."invoiceId",d.id,d.revision)=(o."firmId",o."clientId",o.kind,o."invoiceId",o."draftId",o."draftRevision")
 WHERE (o."firmId",o."clientId",o.kind,o.id)=(p_firm,p_client,p_kind,s."originalSubmissionId");
 IF draft.id IS NULL OR public.native_invoice_current_mandate(p_firm,p_client,draft."mandateId") IS NULL THEN
 RAISE EXCEPTION 'Current native bookkeeping review scope denied' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT FROM public."NativeOperationalCreditReturn" r WHERE r."submissionId"=s.id) OR EXISTS(SELECT FROM public."NativeOperationalCreditApproval" a WHERE a."submissionId"=s.id) THEN
 RAISE EXCEPTION 'A credit review outcome already exists' USING ERRCODE='23505'; END IF;
 SELECT count(*),sum(l.debit-l.credit) INTO observed_count,observed_total FROM public."NativeOperationalCreditJournalLine" l
 WHERE (l."firmId",l."clientId",l."submissionId",l."chartVersionId")=(p_firm,p_client,s.id,s."chartVersionId");
 IF s."manifestHash"::text<>encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex')
 OR observed_total IS DISTINCT FROM 0 OR observed_count<>jsonb_array_length(s.manifest->'lines') THEN
 RAISE EXCEPTION 'Verified immutable submitted credit journal is required' USING ERRCODE='23514'; END IF;

 BEGIN
  checked:=public.build_native_credit_basis(p_firm,p_client,p_kind,s."originalInvoiceId",p_actor,p_epoch,s."creditNoteId",s."creditNoteReference",
   s."periodId",s."postingDate",s.reason,s."sourceBasis",s."requestedLines",s.id);
  IF checked->'manifest' IS DISTINCT FROM s.manifest THEN block:='The current original invoice basis changed since submission.'; END IF;
 EXCEPTION WHEN check_violation OR unique_violation THEN
  block:='The current original invoice basis cannot be verified for posting.';
 END;
 IF block IS NULL AND NOT coalesce(public.native_credit_approval_power(p_firm,p_client,p_actor,p_epoch),false) THEN
 block:='Independent credit posting authority is required.'; END IF;
 can_post:=block IS NULL AND checked IS NOT NULL;
 snapshot:=jsonb_build_object('version','native-credit-review-preview-v2' ,'firmId',p_firm,'clientId',p_client,'actorId',p_actor,
 'actorEpoch',p_epoch::text,'kind',p_kind,'submissionId',s.id,'creditNoteId',s."creditNoteId",'originalInvoiceId',s."originalInvoiceId",
 'journalId',s."journalId",'journalRevision',s."journalSubmittedRevision"::text,'journalStatus','SUBMITTED','manifestHash',s."manifestHash",
 'submittedDigest',s."previewDigest",'currentBasisDigest',checked->>'digest','canPost',can_post,'postingBlock',block);
 digest:=encode(sha256(convert_to(snapshot::text,'UTF8')),'hex');
 RETURN jsonb_build_object('creditNoteId',s."creditNoteId",'invoiceId',s."originalInvoiceId",'originalInvoiceId',s."originalInvoiceId",
 'submissionId',s.id,'journalId',s."journalId",'journalRevision',s."journalSubmittedRevision"::text,'digest',digest,
 'canPost',can_post,'postingBlock',block,'canReturn',true,
 'duplicateWarning',coalesce(jsonb_array_length(checked->'duplicateWarnings')>0,false),'reviewContextJson',snapshot::text,'manifest',s.manifest);
END $$;

CREATE OR REPLACE FUNCTION next_native_operational_posting(p_firm uuid,p_client uuid,p_command uuid)
 RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE latest bigint;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
 RAISE EXCEPTION 'Operational posting requires fresh client scope' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) AND status='ACTIVE' FOR UPDATE;
 IF NOT FOUND OR p_command IS NULL OR p_command='00000000-0000-0000-0000-000000000000'
 THEN RAISE EXCEPTION 'Active posting scope and command required' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT FROM public."NativeOperationalJournalTransition" t WHERE
  (t."firmId",t."clientId",t."commandId")=(p_firm,p_client,p_command) AND t.action='POST')
 OR EXISTS (SELECT FROM public."NativeOperationalInvoiceApproval" a WHERE
  (a."firmId",a."clientId",a."commandId")=(p_firm,p_client,p_command))
 OR EXISTS (SELECT FROM public."NativeOperationalCreditApproval" a WHERE
  (a."firmId",a."clientId",a."commandId")=(p_firm,p_client,p_command))
 THEN RAISE EXCEPTION 'Posting command already used in client scope' USING ERRCODE='23505'; END IF;
 SELECT greatest(
 coalesce((SELECT max(t."postingSequence") FROM public."NativeOperationalJournalTransition" t WHERE
  (t."firmId",t."clientId")=(p_firm,p_client) AND t.action='POST'),0),
 coalesce((SELECT max(a."postingSequence") FROM public."NativeOperationalInvoiceApproval" a WHERE
  (a."firmId",a."clientId")=(p_firm,p_client)),0),
 coalesce((SELECT max(a."postingSequence") FROM public."NativeOperationalCreditApproval" a WHERE
  (a."firmId",a."clientId")=(p_firm,p_client)),0)) INTO latest;
 -- Opening reserves one logical (not physical) cursor value.
 IF latest>=9223372036854775807-(CASE WHEN EXISTS (SELECT FROM public."NativeOperationalOpeningApproval" o
 WHERE (o."firmId",o."clientId")=(p_firm,p_client)) THEN 1 ELSE 0 END)
 THEN RAISE EXCEPTION 'Native posting sequence exhausted' USING ERRCODE='23514'; END IF;
 RETURN latest+1;
END $$;

CREATE FUNCTION verify_native_credit_approval() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v jsonb; at_time timestamptz;
BEGIN
 PERFORM public.lock_native_credit_authority(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",true,NEW."authorityEngagementId");
 at_time:=clock_timestamp();
 PERFORM g.id FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(NEW."firmId",NEW."actorId",'NATIVE_CREDIT_APPROVE')
 AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL) AND g."grantedAt"<=at_time
 AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
 ORDER BY g.id LIMIT 1 FOR SHARE OF g;
 IF NOT FOUND THEN RAISE EXCEPTION 'Independent credit approval authority required' USING ERRCODE='42501'; END IF;
 IF NEW.reason !~ '[^[:space:]]' OR NEW.reason ~ '^[[:space:]]|[[:space:]]$'
 OR NEW."duplicateResolutionReason" ~ '^[[:space:]]|[[:space:]]$' OR (NEW.kind='SALES' AND NEW."duplicateResolutionReason"<>'') THEN
 RAISE EXCEPTION 'Exact independent approval reason required' USING ERRCODE='22023'; END IF;
 v:=public.native_credit_return_preview(NEW."firmId",NEW."clientId",NEW.kind,NEW."submissionId",NEW."actorId",NEW."actorEpoch");
 IF NEW."previewDigest"::text IS DISTINCT FROM v->>'digest' THEN RAISE EXCEPTION 'Credit approval review stale' USING ERRCODE='40001'; END IF;
 IF v->'canPost' IS DISTINCT FROM 'true'::jsonb OR v->>'postingBlock' IS NOT NULL THEN
 RAISE EXCEPTION 'Exact current credit journal cannot be posted' USING ERRCODE='23514'; END IF;
 IF NEW.kind='PURCHASE' AND v->'duplicateWarning'='true'::jsonb AND NEW."duplicateResolutionReason" !~ '[^[:space:]]' THEN
 RAISE EXCEPTION 'Potential duplicate supplier credit requires explicit rationale' USING ERRCODE='22023'; END IF;
 NEW."reviewContextJson":=v->>'reviewContextJson'; NEW."journalRevision":=3; NEW."createdAt":=clock_timestamp();
 NEW."intentHash":=public.native_credit_intent(NEW."firmId",NEW."clientId",NEW.kind,NEW."actorId",NEW."actorEpoch",NEW."commandId",
 NEW."submissionId",'APPROVE',NEW."previewDigest"::text,jsonb_build_object('reason',NEW.reason,'duplicateResolutionReason',NEW."duplicateResolutionReason"));
 NEW."postingSequence":=public.next_native_operational_posting(NEW."firmId",NEW."clientId",NEW."commandId");
 RETURN NEW;
END $$;
CREATE TRIGGER native_credit_approval_check BEFORE INSERT ON "NativeOperationalCreditApproval"
 FOR EACH ROW EXECUTE FUNCTION verify_native_credit_approval();

-- Append-only, direction specific, mechanically tied to the posted source and exact principal.
CREATE FUNCTION verify_native_credit_open_item() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public."NativeOperationalCreditApproval" a
 JOIN public."NativeOperationalCreditSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
 WHERE (a."firmId",a."clientId",a.kind,a."submissionId",a.id)=(NEW."firmId",NEW."clientId",NEW.kind,NEW."submissionId",NEW."approvalId")
 AND a."actorId"<>s."actorId" AND a."journalRevision"=s."journalSubmittedRevision"+1
 AND (s."originalInvoiceId",s."originalOpenItemId",s."creditNoteId",s."journalId",s."periodId",s."partyId",
  s."controlRoleId",s."controlAccountId",s."chartVersionId",s.currency,s.amount,s."postingDate",a."createdAt")=
 (NEW."originalInvoiceId",NEW."originalOpenItemId",NEW."creditNoteId",NEW."journalId",NEW."periodId",NEW."partyId",
  NEW."controlRoleId",NEW."controlAccountId",NEW."chartVersionId",NEW.currency,NEW."originalAmount",NEW."postingDate",NEW."postedAt")
 AND EXISTS(SELECT FROM public."NativeOperationalCreditJournalLine" l WHERE
   (l."firmId",l."clientId",l."submissionId",l."chartVersionId",l."accountId")=(s."firmId",s."clientId",s.id,s."chartVersionId",s."controlAccountId")
   AND l."originalLineNumber" IS NULL
   AND CASE WHEN s.kind='SALES' THEN l.credit=s.amount AND l.debit=0 ELSE l.debit=s.amount AND l.credit=0 END))
 THEN RAISE EXCEPTION 'Only exact retained credit control principal may be posted' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER native_credit_posted_principal_check BEFORE INSERT ON "NativeOperationalCreditOpenItem"
 FOR EACH ROW EXECUTE FUNCTION verify_native_credit_open_item();

CREATE FUNCTION retain_native_credit_posted_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_RELID<>'public."NativeOperationalCreditApproval"'::regclass OR TG_OP<>'INSERT' OR TG_WHEN<>'AFTER' OR TG_LEVEL<>'ROW' THEN
 RAISE EXCEPTION 'Invalid credit trigger source' USING ERRCODE='42501'; END IF;
 INSERT INTO public.native_credit_command_registry(firm_id,client_id,kind,actor_id,command_id,action,outcome_id)
 VALUES(NEW."firmId",NEW."clientId",NEW.kind,NEW."actorId",NEW."commandId",'APPROVE',NEW.id);
 INSERT INTO public."NativeOperationalCreditOpenItem" (id,"firmId","clientId",kind,"submissionId","approvalId","originalInvoiceId","originalOpenItemId",
 "creditNoteId","journalId","periodId","partyId","controlRoleId","controlAccountId","chartVersionId",direction,currency,"originalAmount","postingDate","postedAt")
 SELECT gen_random_uuid(),s."firmId",s."clientId",s.kind,s.id,NEW.id,s."originalInvoiceId",s."originalOpenItemId",
 s."creditNoteId",s."journalId",s."periodId",s."partyId",s."controlRoleId",s."controlAccountId",s."chartVersionId",
 CASE WHEN s.kind='SALES' THEN 'CREDIT' ELSE 'DEBIT' END,s.currency,s.amount,s."postingDate",NEW."createdAt"
 FROM public."NativeOperationalCreditSubmission" s
 WHERE (s."firmId",s."clientId",s.kind,s.id)=(NEW."firmId",NEW."clientId",NEW.kind,NEW."submissionId");
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact native credit approval principal required' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION retain_native_credit_posted_item() FROM PUBLIC;
CREATE TRIGGER native_credit_approved_principal AFTER INSERT ON "NativeOperationalCreditApproval"
 FOR EACH ROW EXECUTE FUNCTION retain_native_credit_posted_item();

REVOKE ALL ON FUNCTION native_credit_approval_power(uuid,uuid,uuid,bigint),verify_native_credit_approval(),verify_native_credit_open_item() FROM PUBLIC;

CREATE OR REPLACE VIEW "NativeOperationalPostedLedgerLine" WITH (security_invoker=true) AS
SELECT t."firmId",t."clientId",d."periodId",d.id AS "journalId",t."postingSequence",
  t."resultRevision" AS "postedRevision",t."createdAt" AS "postedAt",
  t."ledgerSnapshot"->>'journalNumber' AS "journalNumber",t."ledgerSnapshot"->>'journalDescription' AS "journalDescription",
  (t."ledgerSnapshot"->>'postingDate')::date AS "postingDate",t."ledgerSnapshot"->>'currency' AS currency,
  (line.value->>'lineNumber')::integer AS "lineNumber",(line.value->>'accountId')::uuid AS "accountId",
  line.value->>'accountCode' AS "accountCode",line.value->>'accountName' AS "accountName",
  line.value->>'description' AS description,(line.value->>'debit')::numeric(19,6) AS debit,
  (line.value->>'credit')::numeric(19,6) AS credit,
  ((line.value->>'debit')::numeric(19,6)-(line.value->>'credit')::numeric(19,6))::numeric(19,6) AS "signedAmount",
  t."ledgerSnapshot"->>'source' AS "sourceType",
  (t."ledgerSnapshot"->>'reversesJournalId')::uuid AS "reversesJournalId",
  reversing."reversalJournalId" AS "reversedByJournalId",
  CASE WHEN reversing.id IS NULL THEN NULL ELSE coalesce(reversal_head.status,'DRAFT') END AS "reversedByStatus",
  reversal_head."postingSequence" AS "reversedByPostingSequence",
  NULL::uuid AS "invoiceId",NULL::uuid AS "invoiceSubmissionId",
  NULL::uuid AS "creditNoteId",NULL::uuid AS "creditSubmissionId"
FROM "NativeOperationalJournalTransition" t
JOIN "NativeOperationalJournalDraft" d
  ON (d."firmId",d."clientId",d.id,d."chartVersionId")=(t."firmId",t."clientId",t."journalId",t."chartVersionId")
LEFT JOIN "NativeOperationalJournalReversal" reversing
  ON (reversing."firmId",reversing."clientId",reversing."originalJournalId")=(t."firmId",t."clientId",d.id)
LEFT JOIN LATERAL (
  SELECT h.status,h."postingSequence" FROM "NativeOperationalJournalTransition" h
  WHERE (h."firmId",h."clientId",h."journalId")=(reversing."firmId",reversing."clientId",reversing."reversalJournalId")
  ORDER BY h."resultRevision" DESC LIMIT 1
) reversal_head ON true
CROSS JOIN LATERAL jsonb_array_elements(t."ledgerSnapshot"->'lines') line(value)
WHERE t.action='POST' AND t.status='POSTED'
UNION ALL
SELECT a."firmId",a."clientId",d."periodId",s."journalId",a."postingSequence",
 a."journalRevision" AS "postedRevision",a."createdAt" AS "postedAt",
 s."journalNumber",s."journalDescription",d."accountingDate" AS "postingDate",d.currency::text,
 l."lineNumber",l."accountId",l."accountCode",l."accountName",l.description,l.debit,l.credit,
 (l.debit-l.credit)::numeric(19,6) AS "signedAmount",
 CASE WHEN a.kind='SALES' THEN 'SALES_INVOICE' ELSE 'PURCHASE_INVOICE' END AS "sourceType",
 NULL::uuid,NULL::uuid,NULL::varchar,NULL::bigint,s."invoiceId",s.id,NULL::uuid,NULL::uuid
FROM public."NativeOperationalInvoiceApproval" a
JOIN public."NativeOperationalInvoiceSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
JOIN public."NativeOperationalInvoiceOpenItem" o ON (o."firmId",o."clientId",o.kind,o."submissionId",o."approvalId")=
 (a."firmId",a."clientId",a.kind,a."submissionId",a.id)
JOIN public."NativeOperationalInvoiceDraft" d ON (d."firmId",d."clientId",d.kind,d."invoiceId",d.id,d.revision)=
 (s."firmId",s."clientId",s.kind,s."invoiceId",s."draftId",s."draftRevision")
JOIN public."NativeOperationalInvoiceSubmissionLine" l ON (l."firmId",l."clientId",l."submissionId",l."chartVersionId")=
 (s."firmId",s."clientId",s.id,s."chartVersionId")
UNION ALL
SELECT a."firmId",a."clientId",s."periodId",s."journalId",a."postingSequence",
 a."journalRevision",a."createdAt",s."journalNumber",s."journalDescription",s."postingDate",s.currency::text,
 l."lineNumber",l."accountId",l."accountCode",l."accountName",l.description,l.debit,l.credit,
 (l.debit-l.credit)::numeric(19,6),
 CASE WHEN a.kind='SALES' THEN 'SALES_CREDIT_NOTE' ELSE 'PURCHASE_CREDIT_NOTE' END,
 NULL::uuid,NULL::uuid,NULL::varchar,NULL::bigint,NULL::uuid,NULL::uuid,s."creditNoteId",s.id
FROM public."NativeOperationalCreditApproval" a
JOIN public."NativeOperationalCreditSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
JOIN public."NativeOperationalCreditOpenItem" o ON (o."firmId",o."clientId",o.kind,o."submissionId",o."approvalId")=
 (a."firmId",a."clientId",a.kind,a."submissionId",a.id)
JOIN public."NativeOperationalCreditJournalLine" l ON (l."firmId",l."clientId",l."submissionId",l."chartVersionId")=
 (s."firmId",s."clientId",s.id,s."chartVersionId");

COMMIT;
