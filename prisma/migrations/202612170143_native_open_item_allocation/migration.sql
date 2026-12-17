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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW'
));

ALTER TABLE "NativeOperationalCreditOpenItem" ADD CONSTRAINT native_allocation_credit_item_scope UNIQUE("firmId","clientId",id);
ALTER TABLE "NativeOperationalInvoiceOpenItem" ADD CONSTRAINT native_allocation_invoice_item_scope UNIQUE("firmId","clientId",id);

CREATE TABLE "NativeOpenItemAllocationSubmission" (
 id uuid PRIMARY KEY CHECK(id<>'00000000-0000-0000-0000-000000000000'),"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,
 "periodId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',"actorId"  uuid NOT NULL CONSTRAINT "native_allocation_submit_actorId_fkey" REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),"authorityEngagementId" uuid NOT NULL,
 "commandId" uuid NOT NULL CHECK ("commandId"<>'00000000-0000-0000-0000-000000000000'),
 "sourceKind" varchar(16) NOT NULL CHECK ("sourceKind" IN ('SALES_CREDIT','PURCHASE_CREDIT')),"sourceItemId" uuid NOT NULL,
 "targetKind" varchar(16) NOT NULL CHECK ("targetKind" IN ('SALES_INVOICE','PURCHASE_INVOICE')),"targetOpenItemId" uuid NOT NULL,
 disposition varchar(10) NOT NULL CHECK(disposition IN ('ALLOCATE','UNALLOCATE')),
 reference varchar(200) NOT NULL,reason varchar(2000) NOT NULL,amount numeric NOT NULL CHECK(amount>0 AND amount<=9999999999999.999999 AND scale(amount)<=6),
 "reversesAllocationLineId" uuid,"previewDigest" char(64) NOT NULL CHECK ("previewDigest" ~ '^[a-f0-9]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT repeat('0',64) CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
 manifest jsonb NOT NULL DEFAULT '{}',"manifestHash" char(64) NOT NULL DEFAULT repeat('0',64) CHECK ("manifestHash" ~ '^[a-f0-9]{64}$'),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_allocation_submission_scope UNIQUE ("firmId","clientId",id),
 CONSTRAINT native_allocation_submit_command UNIQUE ("firmId","clientId","actorId","commandId"),
 CONSTRAINT native_allocation_source_fk FOREIGN KEY ("firmId","clientId","sourceItemId")
 REFERENCES "NativeOperationalCreditOpenItem"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_allocation_target_fk FOREIGN KEY ("firmId","clientId","targetOpenItemId")
 REFERENCES "NativeOperationalInvoiceOpenItem"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_allocation_period_fk FOREIGN KEY ("firmId","clientId","periodId")
 REFERENCES "NativeBookkeepingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_allocation_submit_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
 REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
 CHECK ((disposition='ALLOCATE' AND "reversesAllocationLineId" IS NULL) OR (disposition='UNALLOCATE' AND "reversesAllocationLineId" IS NOT NULL)),
 CHECK (("sourceKind"='SALES_CREDIT' AND "targetKind"='SALES_INVOICE') OR ("sourceKind"='PURCHASE_CREDIT' AND "targetKind"='PURCHASE_INVOICE'))
);

CREATE TABLE "NativeOpenItemAllocationLine" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"submissionId" uuid NOT NULL UNIQUE,
 "lineNumber" int NOT NULL DEFAULT 1 CHECK("lineNumber"=1),"targetKind" varchar(16) NOT NULL,"targetOpenItemId" uuid NOT NULL,
 amount numeric NOT NULL CHECK(amount>0 AND amount<=9999999999999.999999 AND scale(amount)<=6),
 "reversesAllocationLineId" uuid,
 CONSTRAINT native_allocation_line_scope UNIQUE ("firmId","clientId",id),
 CONSTRAINT native_allocation_line_submit_scope UNIQUE ("firmId","clientId","submissionId"),
 CONSTRAINT native_allocation_line_submit_fk FOREIGN KEY ("firmId","clientId","submissionId")
 REFERENCES "NativeOpenItemAllocationSubmission"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_allocation_line_prev_fk FOREIGN KEY ("firmId","clientId","reversesAllocationLineId")
 REFERENCES "NativeOpenItemAllocationLine"("firmId","clientId",id) ON DELETE RESTRICT
);
ALTER TABLE "NativeOpenItemAllocationSubmission" ADD CONSTRAINT native_allocation_submit_prev_fk
 FOREIGN KEY ("firmId","clientId","reversesAllocationLineId") REFERENCES "NativeOpenItemAllocationLine"("firmId","clientId",id) ON DELETE RESTRICT;

CREATE TABLE "NativeOpenItemAllocationDecision" (
 id uuid PRIMARY KEY CHECK(id<>'00000000-0000-0000-0000-000000000000'),"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,
 "submissionId" uuid NOT NULL UNIQUE,
 "actorId" uuid NOT NULL CONSTRAINT "native_allocation_review_actorId_fkey" REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),"authorityEngagementId" uuid NOT NULL,
 "commandId" uuid NOT NULL CHECK ("commandId"<>'00000000-0000-0000-0000-000000000000'),
 decision varchar(8) NOT NULL CHECK (decision IN ('APPROVE','RETURN')),reason varchar(2000) NOT NULL,
 "previewDigest" char(64) NOT NULL CHECK ("previewDigest" ~ '^[a-f0-9]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT repeat('0',64) CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
 "reviewContextJson" text NOT NULL DEFAULT '',"createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_allocation_decision_key UNIQUE("firmId","clientId","actorId","commandId"),
 CONSTRAINT native_allocation_decision_submit_scope UNIQUE("firmId","clientId","submissionId"),
 CONSTRAINT native_allocation_decision_submit_fk FOREIGN KEY ("firmId","clientId","submissionId")
 REFERENCES "NativeOpenItemAllocationSubmission"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_allocation_decision_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
 REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE INDEX native_allocation_by_source ON "NativeOpenItemAllocationSubmission"("firmId","clientId","sourceItemId");
CREATE INDEX native_allocation_by_target ON "NativeOpenItemAllocationSubmission"("firmId","clientId","targetOpenItemId");
CREATE INDEX native_allocation_by_prev ON "NativeOpenItemAllocationLine"("firmId","clientId","reversesAllocationLineId");

CREATE TABLE native_open_item_allocation_keys (
 firm_id uuid NOT NULL,client_id uuid NOT NULL,actor_id uuid NOT NULL,command_id uuid NOT NULL,
 action varchar(6) NOT NULL CHECK(action IN ('SUBMIT','REVIEW')),outcome_id uuid NOT NULL UNIQUE,
 PRIMARY KEY(firm_id,client_id,actor_id,command_id)
);
REVOKE ALL ON TABLE native_open_item_allocation_keys FROM PUBLIC;

CREATE TRIGGER native_allocation_submission_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOpenItemAllocationSubmission"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_allocation_line_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOpenItemAllocationLine"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_allocation_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOpenItemAllocationDecision"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_allocation_registry_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON native_open_item_allocation_keys
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

-- This projection is current approved subledger activity only; there is no ledger movement or business-effective allocation date.
CREATE VIEW "NativeOpenItemAllocationEffect" WITH (security_invoker=true) AS
 SELECT s."firmId",s."clientId",s."periodId",s.id AS "submissionId",l.id AS "lineId",d.id AS "decisionId",
 s."sourceKind",s."sourceItemId",l."targetKind",l."targetOpenItemId",s.disposition,l."reversesAllocationLineId",
 (CASE WHEN s.disposition='ALLOCATE' THEN l.amount ELSE -l.amount END)::numeric(19,6) AS "signedAmount",d."createdAt" AS "approvedAt"
 FROM "NativeOpenItemAllocationSubmission" s
 JOIN "NativeOpenItemAllocationLine" l ON (l."firmId",l."clientId",l."submissionId")=(s."firmId",s."clientId",s.id)
 JOIN "NativeOpenItemAllocationDecision" d ON (d."firmId",d."clientId",d."submissionId")=(s."firmId",s."clientId",s.id)
 WHERE d.decision='APPROVE';

CREATE FUNCTION native_open_item_allocation_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_review boolean,p_seat uuid DEFAULT NULL)
 RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT p_epoch=coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
 FROM public."IdentitySessionRevocation" i WHERE i."userId"=p_actor),0)
 AND EXISTS(SELECT FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(m."firmId",m."clientId",m."engagementId")
 JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId") AND c.status='ACTIVE'
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId")=(p_firm,p_client)
 AND (p_seat IS NULL OR m."engagementId"=p_seat) AND (u.role IN ('REVIEWER','APPROVER') OR (NOT p_review AND u.role='PREPARER')))
 AND NOT EXISTS (SELECT FROM unnest(ARRAY['FIELDWORK_WRITE','NATIVE_OPEN_ITEM_READ',
  CASE WHEN p_review THEN 'NATIVE_OPEN_ITEM_ALLOCATE_REVIEW' ELSE 'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE' END]) cap(permission)
 WHERE NOT EXISTS (SELECT FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(p_firm,p_actor,cap.permission)
 AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
 AND g."grantedAt"<=statement_timestamp() AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">statement_timestamp())))
$$;

CREATE FUNCTION lock_native_open_item_allocation_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_review boolean,p_seat uuid)
 RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz:=clock_timestamp();
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
 RAISE EXCEPTION 'Allocation commands require a fresh exact client basis' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) AND status='ACTIVE' FOR UPDATE;
 IF NOT FOUND OR public.native_open_item_allocation_authority(p_firm,p_client,p_actor,p_epoch,p_review,p_seat) IS DISTINCT FROM TRUE THEN
 RAISE EXCEPTION 'Allocation scope denied' USING ERRCODE='42501'; END IF;
 PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_seat)
 AND (u.role IN ('REVIEWER','APPROVER') OR (NOT p_review AND u.role='PREPARER')) FOR SHARE OF u,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Allocation scope denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE','NATIVE_OPEN_ITEM_READ',
    CASE WHEN p_review THEN 'NATIVE_OPEN_ITEM_ALLOCATE_REVIEW' ELSE 'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE' END] LOOP
  PERFORM g.id FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(p_firm,p_actor,permission)
  AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
  AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
  ORDER BY g.id LIMIT 1 FOR SHARE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Allocation scope denied' USING ERRCODE='42501'; END IF;
 END LOOP;
END $$;

CREATE FUNCTION native_open_item_allocation_intent(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_command uuid,p_action text,p_digest text,p_payload jsonb)
 RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('native-open-item-allocation-intent-v1',p_firm,p_client,p_actor,p_epoch::text,
 p_command,p_action,p_digest,p_payload)::text,'UTF8')),'hex')
$$;

CREATE FUNCTION build_native_open_item_allocation_basis(p_firm uuid,p_client uuid,p_source_kind text,p_source uuid,
 p_target_kind text,p_target uuid,p_disposition text,p_reference text,p_reason text,p_amount numeric,p_reverses uuid,
 p_actor uuid,p_epoch bigint,p_review boolean)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE src public."NativeOperationalCreditOpenItem"%ROWTYPE; tgt public."NativeOperationalInvoiceOpenItem"%ROWTYPE;
 credit_sub public."NativeOperationalCreditSubmission"%ROWTYPE; credit_decision public."NativeOperationalCreditApproval"%ROWTYPE;
 invoice_sub public."NativeOperationalInvoiceSubmission"%ROWTYPE; invoice_decision public."NativeOperationalInvoiceApproval"%ROWTYPE;
 invoice public."NativeOperationalInvoiceDraft"%ROWTYPE; period public."NativeBookkeepingPeriod"%ROWTYPE;
 setup public."NativeClientAccountRoleConfiguration"%ROWTYPE;
 source_applied numeric; target_applied numeric; original_allocation numeric; reversed numeric; event_basis jsonb;
 source_available numeric; target_available numeric; relevant_event_count bigint; reversal_available numeric; basis jsonb; digest text; legal_name text;
BEGIN
 IF public.native_open_item_allocation_authority(p_firm,p_client,p_actor,p_epoch,p_review,NULL) IS DISTINCT FROM TRUE THEN
 RAISE EXCEPTION 'Allocation scope denied' USING ERRCODE='42501'; END IF;
 IF p_source_kind IS NULL OR p_target_kind IS NULL OR
 ((p_source_kind,p_target_kind) NOT IN (('SALES_CREDIT','SALES_INVOICE'),('PURCHASE_CREDIT','PURCHASE_INVOICE'))) OR
 p_source IS NULL OR p_target IS NULL OR p_disposition IS NULL OR p_disposition NOT IN ('ALLOCATE','UNALLOCATE') OR
 (p_disposition='ALLOCATE') IS DISTINCT FROM (p_reverses IS NULL) OR
 p_amount IS NULL OR p_amount<0.000001 OR p_amount>9999999999999.999999 OR scale(p_amount)>6 OR
 p_reference IS NULL OR p_reference !~ '[^[:space:]]' OR p_reference ~ '^[[:space:]]|[[:space:]]$' OR char_length(p_reference)>200 OR
 p_reason IS NULL OR p_reason !~ '[^[:space:]]' OR p_reason ~ '^[[:space:]]|[[:space:]]$' OR char_length(p_reason)>2000 THEN
 RAISE EXCEPTION 'Exact one-line linked credit allocation intent required' USING ERRCODE='22023'; END IF;

 SELECT * INTO src FROM public."NativeOperationalCreditOpenItem" x WHERE
 (x."firmId",x."clientId",x.id)=(p_firm,p_client,p_source);
 SELECT * INTO tgt FROM public."NativeOperationalInvoiceOpenItem" x WHERE
 (x."firmId",x."clientId",x.id)=(p_firm,p_client,p_target);
 IF src.id IS NULL OR tgt.id IS NULL THEN RAISE EXCEPTION 'Allocation source or target scope denied' USING ERRCODE='42501'; END IF;
 IF (src."originalOpenItemId",src."originalInvoiceId",src.kind,src."partyId",src."periodId",src."controlRoleId",src."controlAccountId",src."chartVersionId",src.currency)
 IS DISTINCT FROM (tgt.id,tgt."invoiceId",tgt.kind,tgt."partyId",tgt."periodId",tgt."controlRoleId",tgt."controlAccountId",tgt."chartVersionId",tgt.currency)
 OR NOT ((src.kind='SALES' AND src.direction='CREDIT' AND p_source_kind='SALES_CREDIT')
 OR (src.kind='PURCHASE' AND src.direction='DEBIT' AND p_source_kind='PURCHASE_CREDIT'))
 THEN RAISE EXCEPTION 'Choose the exact same-client original invoice of this native posted credit' USING ERRCODE='22023'; END IF;

 SELECT * INTO credit_sub FROM public."NativeOperationalCreditSubmission" s WHERE
 (s."firmId",s."clientId",s.kind,s.id,s."originalInvoiceId",s."originalOpenItemId",s."creditNoteId",s."journalId",s."periodId",
  s."partyId",s."controlRoleId",s."controlAccountId",s."chartVersionId",s.currency,s.amount,s."postingDate")=
 (p_firm,p_client,src.kind,src."submissionId",tgt."invoiceId",tgt.id,src."creditNoteId",src."journalId",src."periodId",
 src."partyId",src."controlRoleId",src."controlAccountId",src."chartVersionId",src.currency,src."originalAmount",src."postingDate")
 AND s."manifestHash"::text=encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex');
 SELECT * INTO credit_decision FROM public."NativeOperationalCreditApproval" a WHERE
 (a."firmId",a."clientId",a.kind,a.id,a."submissionId",a."createdAt")=(p_firm,p_client,src.kind,src."approvalId",credit_sub.id,src."postedAt")
 AND a."actorId"<>credit_sub."actorId" AND a."journalRevision"=credit_sub."journalSubmittedRevision"+1;
 SELECT * INTO invoice_sub FROM public."NativeOperationalInvoiceSubmission" s WHERE
 (s."firmId",s."clientId",s.kind,s.id,s."invoiceId",s."journalId",s."controlRoleId",s."chartVersionId")=
 (p_firm,p_client,tgt.kind,tgt."submissionId",tgt."invoiceId",tgt."journalId",tgt."controlRoleId",tgt."chartVersionId")
 AND s."manifestHash"::text=encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex')
 AND s.id=credit_sub."originalSubmissionId" AND s."controlRoleDecisionId"=credit_sub."controlRoleDecisionId";
 SELECT * INTO invoice_decision FROM public."NativeOperationalInvoiceApproval" a WHERE
 (a."firmId",a."clientId",a.kind,a.id,a."submissionId",a."createdAt")=(p_firm,p_client,tgt.kind,tgt."approvalId",invoice_sub.id,tgt."postedAt")
 AND a.id=credit_sub."originalApprovalId" AND a."actorId"<>invoice_sub."actorId" AND a."journalRevision"=invoice_sub."journalSubmittedRevision"+1;
 SELECT * INTO invoice FROM public."NativeOperationalInvoiceDraft" d WHERE
 (d."firmId",d."clientId",d.kind,d.id,d."invoiceId",d.revision,d."periodId",d."partyId",d."chartVersionId",d.currency,d.gross)=
 (p_firm,p_client,tgt.kind,invoice_sub."draftId",tgt."invoiceId",invoice_sub."draftRevision",tgt."periodId",tgt."partyId",tgt."chartVersionId",tgt.currency,tgt."originalAmount")
 AND d."snapshotHash"::text=encode(sha256(convert_to(d.snapshot::text,'UTF8')),'hex');
 SELECT * INTO period FROM public."NativeBookkeepingPeriod" p WHERE
 (p."firmId",p."clientId",p.id,p."nativeProfileId",p."profileRevision",p."mandateId",p.currency)=
 (p_firm,p_client,tgt."periodId",invoice."nativeProfileId",invoice."profileRevision",invoice."mandateId",tgt.currency)
 AND p.status='DRAFT' AND p.revision=1 AND invoice."accountingDate" BETWEEN p."startDate" AND p."endDate"
 AND src."postingDate" BETWEEN invoice."accountingDate" AND p."endDate";
 IF credit_decision.id IS NULL OR invoice_decision.id IS NULL OR period.id IS NULL OR
 credit_decision."postingSequence"<=invoice_decision."postingSequence"
 OR public.native_invoice_current_mandate(p_firm,p_client,period."mandateId") IS NULL
 OR NOT EXISTS(SELECT FROM public."AccountingProfileRevision" a WHERE
 (a."firmId",a."clientId",a."profileId",a.revision,a.currency)=(p_firm,p_client,period."nativeProfileId",period."profileRevision",period.currency)
 AND a."sourceMode"='NATIVE_BOOKKEEPING' AND a."nativeAcceptanceDecisionId" IS NOT NULL
 AND NOT EXISTS(SELECT FROM public."AccountingProfileRevision" later WHERE (later."firmId",later."clientId")=(p_firm,p_client) AND later.revision>a.revision))
 THEN RAISE EXCEPTION 'Both exact independently posted principals and current bookkeeping mandate are required' USING ERRCODE='23514'; END IF;

 SELECT * INTO setup FROM public."NativeClientAccountRoleConfiguration" r WHERE
 (r."firmId",r."clientId",r.id,r."accountId",r."chartVersionId",r."profileRevision",r."mandateId")=
 (p_firm,p_client,tgt."controlRoleId",tgt."controlAccountId",tgt."chartVersionId",period."profileRevision",period."mandateId")
 AND r.role=CASE WHEN tgt.kind='SALES' THEN 'AR' ELSE 'AP' END
 AND r."effectiveFrom"<=invoice."accountingDate" AND (r."effectiveTo" IS NULL OR r."effectiveTo">=src."postingDate");
 IF setup.id IS NULL OR NOT EXISTS (SELECT FROM public."NativeClientAccountRoleDecision" r WHERE
 (r."firmId",r."clientId",r.id,r."configurationId",r."profileRevision",r."mandateId")=
 (p_firm,p_client,invoice_sub."controlRoleDecisionId",setup.id,period."profileRevision",period."mandateId") AND r.decision='APPROVE' AND r."actorId"<>setup."actorId")
 OR NOT EXISTS (SELECT FROM public."ClientLedgerAccount" a JOIN public."ClientLedgerChart" c ON (c."firmId",c."clientId",c.id)=(a."firmId",a."clientId",a."chartId")
 WHERE (a."firmId",a."clientId",a.id,a."chartId",c."publicationDigest")=(p_firm,p_client,tgt."controlAccountId",tgt."chartVersionId",setup."chartPublicationDigest")
 AND a."isPosting" AND a.status='ACTIVE' AND a."accountType"=CASE WHEN tgt.kind='SALES' THEN 'ASSET' ELSE 'LIABILITY' END
 AND c.status='APPROVED' AND c."publishedAt"<=statement_timestamp() AND c."effectiveFrom"<=invoice."accountingDate"
 AND (c."effectiveTo" IS NULL OR c."effectiveTo">=src."postingDate"))
 THEN RAISE EXCEPTION 'Exact retained control account and independent authorization required' USING ERRCODE='23514'; END IF;

 IF 1<>(SELECT count(*) FROM public."NativeOperationalPostedLedgerLine" l WHERE
 (l."firmId",l."clientId",l."periodId",l."journalId",l."postingSequence",l."postedRevision",l."postingDate",l.currency,l."accountId",l."invoiceSubmissionId")=
 (p_firm,p_client,period.id,tgt."journalId",invoice_decision."postingSequence",invoice_decision."journalRevision",invoice."accountingDate",tgt.currency,tgt."controlAccountId",invoice_sub.id)
 AND l."sourceType"=p_target_kind
 AND CASE WHEN tgt.kind='SALES' THEN l.debit=tgt."originalAmount" AND l.credit=0 ELSE l.credit=tgt."originalAmount" AND l.debit=0 END)
 OR 1<>(SELECT count(*) FROM public."NativeOperationalPostedLedgerLine" l WHERE
 (l."firmId",l."clientId",l."periodId",l."journalId",l."postingSequence",l."postedRevision",l."postingDate",l.currency,l."accountId",l."creditSubmissionId")=
 (p_firm,p_client,period.id,src."journalId",credit_decision."postingSequence",credit_decision."journalRevision",src."postingDate",src.currency,src."controlAccountId",credit_sub.id)
 AND l."sourceType"=p_source_kind||'_NOTE'
 AND CASE WHEN src.kind='SALES' THEN l.credit=src."originalAmount" AND l.debit=0 ELSE l.debit=src."originalAmount" AND l.credit=0 END)
 THEN RAISE EXCEPTION 'Exact opposing posted ledger control legs required' USING ERRCODE='23514'; END IF;
 SELECT CASE WHEN tgt.kind='SALES' THEN invoice.snapshot->'customer'->>'displayName'
   ELSE invoice.snapshot->>'supplierName' END INTO legal_name FROM public."NativeBookkeepingCounterparty" cp WHERE
 (cp."firmId",cp."clientId",cp.id)=(p_firm,p_client,tgt."partyId") AND
 cp.role IN(CASE WHEN tgt.kind='SALES' THEN 'CUSTOMER' ELSE 'SUPPLIER' END,'BOTH');
 IF NOT FOUND OR legal_name IS NULL OR legal_name !~ '[^[:space:]]' THEN
 RAISE EXCEPTION 'Exact native counterparty is required' USING ERRCODE='23514'; END IF;

 SELECT coalesce(sum(e."signedAmount") FILTER (WHERE e."sourceItemId"=p_source),0),
 coalesce(sum(e."signedAmount") FILTER (WHERE e."targetOpenItemId"=p_target),0),
 coalesce(jsonb_agg(jsonb_build_array(e."lineId",e."decisionId",e."signedAmount"::text) ORDER BY e."lineId"),'[]'::jsonb),count(*)
 INTO source_applied,target_applied,event_basis,relevant_event_count FROM (
  SELECT e.* FROM public."NativeOpenItemAllocationEffect" e
  WHERE (e."firmId",e."clientId",e."periodId")=(p_firm,p_client,period.id)
  AND (e."sourceItemId"=p_source OR e."targetOpenItemId"=p_target) LIMIT 10001) e;
 IF relevant_event_count>10000 THEN RAISE EXCEPTION 'Linked allocation evidence exceeds the interactive limit' USING ERRCODE='23514'; END IF;
 source_available:=src."originalAmount"-source_applied;
 target_available:=tgt."originalAmount"-target_applied;
 IF source_applied<0 OR target_applied<0 OR source_available<0 OR target_available<0 THEN
 RAISE EXCEPTION 'Approved allocation basis has violated original principal bounds' USING ERRCODE='23514'; END IF;
 IF p_disposition='ALLOCATE' THEN
  IF p_amount>least(source_available,target_available) THEN RAISE EXCEPTION 'Allocation exceeds exact available source or target' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT e."signedAmount" INTO original_allocation FROM public."NativeOpenItemAllocationEffect" e WHERE
  (e."firmId",e."clientId",e."periodId",e."lineId",e."sourceKind",e."sourceItemId",e."targetKind",e."targetOpenItemId")=
  (p_firm,p_client,period.id,p_reverses,p_source_kind,p_source,p_target_kind,p_target)
  AND e.disposition='ALLOCATE' AND e."reversesAllocationLineId" IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reversal must reference an exact approved allocation line' USING ERRCODE='22023'; END IF;
  SELECT -coalesce(sum(e."signedAmount"),0) INTO reversed FROM public."NativeOpenItemAllocationEffect" e WHERE
  (e."firmId",e."clientId",e."periodId",e."reversesAllocationLineId",e."sourceItemId",e."targetOpenItemId")=
  (p_firm,p_client,period.id,p_reverses,p_source,p_target) AND e.disposition='UNALLOCATE';
  reversal_available:=original_allocation-reversed;
  IF reversal_available<0 OR p_amount>least(reversal_available,source_applied,target_applied) THEN
  RAISE EXCEPTION 'Reversal exceeds exact still-approved allocation amount' USING ERRCODE='23514'; END IF;
 END IF;

 basis:=jsonb_build_object('submissionId','00000000-0000-0000-0000-000000000000','disposition',p_disposition,'sourceKind',p_source_kind,
 'sourceItemId',p_source,'counterpartyId',tgt."partyId",'currency',tgt.currency,'sourceOriginalAmount',trunc(src."originalAmount",6)::text,
 'sourceAvailableAmount',trunc(source_available,6)::text,'targetAvailableAmounts',jsonb_build_array(trunc(target_available,6)::text),
 'lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'targetKind',p_target_kind,'targetOpenItemId',p_target,
 'amount',trunc(p_amount,6)::text,'reversesAllocationLineId',p_reverses)));
 digest:=encode(sha256(convert_to(jsonb_build_array('native-open-item-allocation-basis-v1',p_firm,p_client,period.id,
  period.revision::text,period."mandateId",credit_sub.id,credit_decision.id,credit_decision."postingSequence"::text,invoice_sub.id,
  invoice_decision.id,invoice_decision."postingSequence"::text,setup.id,invoice_sub."controlRoleDecisionId",p_reference,p_reason,
  basis,legal_name,event_basis,trunc(reversal_available,6)::text)::text,'UTF8')),'hex');
 RETURN basis||jsonb_build_object('digest',digest,'periodId',period.id,'counterpartyName',legal_name);
END $$;

CREATE FUNCTION native_open_item_allocation_preview(p_firm uuid,p_client uuid,p_source_kind text,p_source uuid,
 p_target_kind text,p_target uuid,p_disposition text,p_reference text,p_reason text,p_amount numeric,p_reverses uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT public.build_native_open_item_allocation_basis(p_firm,p_client,p_source_kind,p_source,p_target_kind,p_target,p_disposition,
 p_reference,p_reason,p_amount,p_reverses,p_actor,p_epoch,false)
$$;

CREATE FUNCTION native_open_item_allocation_review_preview(p_firm uuid,p_client uuid,p_submission uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE s public."NativeOpenItemAllocationSubmission"%ROWTYPE; retained public."NativeOpenItemAllocationLine"%ROWTYPE;
 fresh jsonb; context jsonb; posting_block text; approval_possible boolean; digest text;
BEGIN
 IF public.native_open_item_allocation_authority(p_firm,p_client,p_actor,p_epoch,true,NULL) IS DISTINCT FROM TRUE THEN
 RAISE EXCEPTION 'Allocation review scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM public."NativeOpenItemAllocationSubmission" x WHERE
 (x."firmId",x."clientId",x.id)=(p_firm,p_client,p_submission) AND x."actorId"<>p_actor;
 IF s.id IS NULL THEN RAISE EXCEPTION 'Independent scoped allocation review required' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT FROM public."NativeBookkeepingPeriod" p WHERE
 (p."firmId",p."clientId",p.id)=(p_firm,p_client,s."periodId") AND public.native_invoice_current_mandate(p_firm,p_client,p."mandateId") IS NOT NULL)
 THEN RAISE EXCEPTION 'Current allocation mandate required' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT FROM public."NativeOpenItemAllocationDecision" d WHERE
 (d."firmId",d."clientId",d."submissionId")=(p_firm,p_client,s.id)) THEN
 RAISE EXCEPTION 'Allocation decision already retained' USING ERRCODE='23505'; END IF;
 SELECT * INTO retained FROM public."NativeOpenItemAllocationLine" l WHERE
 (l."firmId",l."clientId",l."submissionId",l."lineNumber",l."targetKind",l."targetOpenItemId",l.amount)=
 (p_firm,p_client,s.id,1,s."targetKind",s."targetOpenItemId",s.amount)
 AND l."reversesAllocationLineId" IS NOT DISTINCT FROM s."reversesAllocationLineId";
 IF retained.id IS NULL OR s."manifestHash"::text<>encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex')
 OR s.manifest->>'digest' IS DISTINCT FROM s."previewDigest"::text THEN
 RAISE EXCEPTION 'Retained allocation evidence is incomplete' USING ERRCODE='23514'; END IF;
 BEGIN
   fresh:=public.build_native_open_item_allocation_basis(p_firm,p_client,s."sourceKind",s."sourceItemId",s."targetKind",s."targetOpenItemId",
    s.disposition,s.reference,s.reason,s.amount,s."reversesAllocationLineId",p_actor,p_epoch,true);
   IF fresh->>'digest' IS DISTINCT FROM s."previewDigest"::text THEN
    posting_block:='Approved allocation availability changed after submission; return for a new reviewed request.';
   END IF;
 EXCEPTION WHEN invalid_parameter_value OR check_violation THEN
   posting_block:='Current linked open-item availability cannot be verified; return for a new reviewed request.';
 END;
 approval_possible:=posting_block IS NULL AND fresh IS NOT NULL;
 context:=jsonb_build_object('version','native-open-item-allocation-review-v1','firmId',p_firm,'clientId',p_client,
 'actorId',p_actor,'actorEpoch',p_epoch::text,'submissionId',s.id,'lineId',retained.id,'manifestHash',s."manifestHash",
 'makerDigest',s."previewDigest",'freshBasisDigest',fresh->>'digest','canApprove',approval_possible,'postingBlock',posting_block);
 digest:=encode(sha256(convert_to(context::text,'UTF8')),'hex');
 RETURN s.manifest||jsonb_build_object('submissionId',s.id,'digest',digest,'canApprove',approval_possible,
 'canReturn',true,'postingBlock',posting_block,'reviewContextJson',context::text);
END $$;

CREATE FUNCTION verify_native_open_item_allocation_submit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE preview jsonb; payload jsonb;
BEGIN
 PERFORM public.lock_native_open_item_allocation_authority(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",false,NEW."authorityEngagementId");
 preview:=public.native_open_item_allocation_preview(NEW."firmId",NEW."clientId",NEW."sourceKind",NEW."sourceItemId",
 NEW."targetKind",NEW."targetOpenItemId",NEW.disposition,NEW.reference,NEW.reason,NEW.amount,NEW."reversesAllocationLineId",NEW."actorId",NEW."actorEpoch");
 IF NEW."previewDigest"::text IS DISTINCT FROM preview->>'digest' THEN
 RAISE EXCEPTION 'Allocation maker preview is stale' USING ERRCODE='40001'; END IF;
 NEW."periodId":=(preview->>'periodId')::uuid; NEW.manifest:=preview;
 NEW."manifestHash":=encode(sha256(convert_to(NEW.manifest::text,'UTF8')),'hex'); NEW."createdAt":=clock_timestamp();
 payload:=jsonb_build_object('sourceKind',NEW."sourceKind",'sourceItemId',NEW."sourceItemId",'disposition',NEW.disposition,
 'reference',NEW.reference,'reason',NEW.reason,'lines',preview->'lines');
 NEW."intentHash":=public.native_open_item_allocation_intent(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",
 NEW."commandId",'SUBMIT',NEW."previewDigest"::text,payload);
 RETURN NEW;
END $$;
CREATE TRIGGER native_open_item_allocation_on_submit BEFORE INSERT ON "NativeOpenItemAllocationSubmission"
 FOR EACH ROW EXECUTE FUNCTION verify_native_open_item_allocation_submit();

CREATE FUNCTION verify_native_open_item_allocation_line() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public."NativeOpenItemAllocationSubmission" s WHERE
 (s."firmId",s."clientId",s.id,s."targetKind",s."targetOpenItemId",s.amount)=
 (NEW."firmId",NEW."clientId",NEW."submissionId",NEW."targetKind",NEW."targetOpenItemId",NEW.amount)
 AND s."reversesAllocationLineId" IS NOT DISTINCT FROM NEW."reversesAllocationLineId") THEN
 RAISE EXCEPTION 'Allocation line must match exact submitted manifest' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER native_open_item_allocation_on_line BEFORE INSERT ON "NativeOpenItemAllocationLine"
 FOR EACH ROW EXECUTE FUNCTION verify_native_open_item_allocation_line();

CREATE FUNCTION verify_native_open_item_allocation_decision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE preview jsonb;
BEGIN
 PERFORM public.lock_native_open_item_allocation_authority(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",true,NEW."authorityEngagementId");
 IF NEW.decision NOT IN ('APPROVE','RETURN') OR NEW.reason !~ '[^[:space:]]' OR NEW.reason ~ '^[[:space:]]|[[:space:]]$' THEN
 RAISE EXCEPTION 'Exact independent allocation decision and reason required' USING ERRCODE='22023'; END IF;
 preview:=public.native_open_item_allocation_review_preview(NEW."firmId",NEW."clientId",NEW."submissionId",NEW."actorId",NEW."actorEpoch");
 IF NEW."previewDigest"::text IS DISTINCT FROM preview->>'digest' THEN
 RAISE EXCEPTION 'Actor-bound allocation review preview is stale' USING ERRCODE='40001'; END IF;
 IF NEW.decision='APPROVE' AND (preview->'canApprove' IS DISTINCT FROM 'true'::jsonb OR preview->>'postingBlock' IS NOT NULL) THEN
 RAISE EXCEPTION 'Only current verified allocation availability can be approved' USING ERRCODE='23514'; END IF;
 NEW."reviewContextJson":=preview->>'reviewContextJson'; NEW."createdAt":=clock_timestamp();
 NEW."intentHash":=public.native_open_item_allocation_intent(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",
 NEW."commandId",'REVIEW',NEW."previewDigest"::text,jsonb_build_object('submissionId',NEW."submissionId",'decision',NEW.decision,'reason',NEW.reason));
 RETURN NEW;
END $$;
CREATE TRIGGER native_open_item_allocation_on_decision BEFORE INSERT ON "NativeOpenItemAllocationDecision"
 FOR EACH ROW EXECUTE FUNCTION verify_native_open_item_allocation_decision();

CREATE FUNCTION retain_native_open_item_allocation_command() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_RELID NOT IN ('public."NativeOpenItemAllocationSubmission"'::regclass,'public."NativeOpenItemAllocationDecision"'::regclass)
 OR TG_OP<>'INSERT' OR TG_WHEN<>'AFTER' OR TG_LEVEL<>'ROW' THEN RAISE EXCEPTION 'Invalid allocation trigger source' USING ERRCODE='42501'; END IF;
 INSERT INTO public.native_open_item_allocation_keys(firm_id,client_id,actor_id,command_id,action,outcome_id)
 VALUES(NEW."firmId",NEW."clientId",NEW."actorId",NEW."commandId",
 CASE WHEN TG_RELID='public."NativeOpenItemAllocationSubmission"'::regclass THEN 'SUBMIT' ELSE 'REVIEW' END,NEW.id);
 IF TG_RELID='public."NativeOpenItemAllocationSubmission"'::regclass THEN
 INSERT INTO public."NativeOpenItemAllocationLine"(id,"firmId","clientId","submissionId","lineNumber",
 "targetKind","targetOpenItemId",amount,"reversesAllocationLineId")
 VALUES(gen_random_uuid(),NEW."firmId",NEW."clientId",NEW.id,1,NEW."targetKind",NEW."targetOpenItemId",NEW.amount,NEW."reversesAllocationLineId");
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION retain_native_open_item_allocation_command() FROM PUBLIC;
CREATE TRIGGER native_allocation_after_submit AFTER INSERT ON "NativeOpenItemAllocationSubmission"
 FOR EACH ROW EXECUTE FUNCTION retain_native_open_item_allocation_command();
CREATE TRIGGER native_allocation_after_review AFTER INSERT ON "NativeOpenItemAllocationDecision"
 FOR EACH ROW EXECUTE FUNCTION retain_native_open_item_allocation_command();

REVOKE ALL ON FUNCTION native_open_item_allocation_authority(uuid,uuid,uuid,bigint,boolean,uuid),
 lock_native_open_item_allocation_authority(uuid,uuid,uuid,bigint,boolean,uuid),
 native_open_item_allocation_intent(uuid,uuid,uuid,bigint,uuid,text,text,jsonb),
 build_native_open_item_allocation_basis(uuid,uuid,text,uuid,text,uuid,text,text,text,numeric,uuid,uuid,bigint,boolean),
 native_open_item_allocation_preview(uuid,uuid,text,uuid,text,uuid,text,text,text,numeric,uuid,uuid,bigint),
 native_open_item_allocation_review_preview(uuid,uuid,uuid,uuid,bigint),verify_native_open_item_allocation_submit(),
 verify_native_open_item_allocation_line(),verify_native_open_item_allocation_decision() FROM PUBLIC;
COMMIT;
