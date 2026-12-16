BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT','NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE'
));

CREATE TABLE "NativeOperationalInvoiceApproval" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL,
 kind varchar(8) NOT NULL CHECK (kind IN ('SALES','PURCHASE')), "submissionId" uuid NOT NULL UNIQUE,
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "commandId" uuid NOT NULL CHECK ("commandId"<>'00000000-0000-0000-0000-000000000000'),
 "authorityEngagementId" uuid NOT NULL, reason varchar(2000) NOT NULL, "duplicateResolutionReason" varchar(2000) NOT NULL,
 "previewDigest" char(64) NOT NULL CHECK ("previewDigest" ~ '^[a-f0-9]{64}$'),
 "intentHash" char(64) NOT NULL CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
 "journalRevision" bigint NOT NULL DEFAULT 0 CHECK ("journalRevision">2),
 "postingSequence" bigint NOT NULL DEFAULT 0 CHECK ("postingSequence">0),
 "reviewContextJson" text NOT NULL DEFAULT '',
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_invoice_approval_command UNIQUE ("firmId","clientId","commandId"),
 CONSTRAINT native_invoice_approval_sequence UNIQUE ("firmId","clientId","postingSequence"),
 CONSTRAINT native_invoice_approval_exact_submit UNIQUE ("firmId","clientId",kind,"submissionId"),
 CONSTRAINT native_invoice_approval_exact UNIQUE ("firmId","clientId",kind,"submissionId",id),
 CONSTRAINT native_invoice_approval_submission_fk FOREIGN KEY ("firmId","clientId",kind,"submissionId")
 REFERENCES "NativeOperationalInvoiceSubmission"("firmId","clientId",kind,id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_approval_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
 REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE TABLE "NativeOperationalInvoiceOpenItem" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL,
 kind varchar(8) NOT NULL CHECK (kind IN ('SALES','PURCHASE')),
 "submissionId" uuid NOT NULL UNIQUE, "approvalId" uuid NOT NULL UNIQUE,
 "invoiceId" uuid NOT NULL, "journalId" uuid NOT NULL, "partyId" uuid NOT NULL, "periodId" uuid NOT NULL,
 "controlRoleId" uuid NOT NULL, "chartVersionId" uuid NOT NULL, "controlAccountId" uuid NOT NULL,
 currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
 "originalAmount" numeric(19,6) NOT NULL CHECK ("originalAmount">0), "dueDate" date NOT NULL,
 "postedAt" timestamptz(6) NOT NULL,
 CONSTRAINT native_invoice_open_exact_approval UNIQUE ("firmId","clientId",kind,"submissionId","approvalId"),
 CONSTRAINT native_invoice_open_origin_key UNIQUE ("firmId","clientId",kind,"invoiceId"),
 CONSTRAINT native_invoice_open_approval_fk FOREIGN KEY ("firmId","clientId",kind,"submissionId","approvalId")
 REFERENCES "NativeOperationalInvoiceApproval"("firmId","clientId",kind,"submissionId",id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_open_party_fk FOREIGN KEY ("firmId","clientId","partyId")
 REFERENCES "NativeBookkeepingCounterparty"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_open_period_fk FOREIGN KEY ("firmId","clientId","periodId")
 REFERENCES "NativeBookkeepingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_open_role_fk FOREIGN KEY ("firmId","clientId","controlRoleId")
 REFERENCES "NativeClientAccountRoleConfiguration"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_invoice_open_account_fk FOREIGN KEY ("firmId","clientId","chartVersionId","controlAccountId")
 REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT
);
CREATE TRIGGER native_invoice_approval_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalInvoiceApproval"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_invoice_open_item_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalInvoiceOpenItem"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION native_operational_invoice_approve_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,text,text,text)
 RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('native-invoice-approve-v1',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)::text,'UTF8')),'hex')
$$;

CREATE FUNCTION native_invoice_approval_power(p_firm uuid,p_client uuid,p_actor uuid)
 RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public."RoleGrant" g WHERE g."userId"=p_actor AND g."firmId"=p_firm
 AND g.capability='NATIVE_INVOICE_APPROVE' AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
 AND g."grantedAt"<=statement_timestamp() AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">statement_timestamp()))
$$;

-- Both POST paths already serialize on this same exact active Client in READ COMMITTED.
-- This second acquisition documents/enforces the allocator's own lock precondition.
-- Reading the committed maxima after that lock yields one ordered cursor sequence.
CREATE FUNCTION next_native_operational_posting(p_firm uuid,p_client uuid,p_command uuid)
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
 THEN RAISE EXCEPTION 'Posting command already used in client scope' USING ERRCODE='23505'; END IF;
 SELECT greatest(
 coalesce((SELECT max(t."postingSequence") FROM public."NativeOperationalJournalTransition" t WHERE
  (t."firmId",t."clientId")=(p_firm,p_client) AND t.action='POST'),0),
 coalesce((SELECT max(a."postingSequence") FROM public."NativeOperationalInvoiceApproval" a WHERE
  (a."firmId",a."clientId")=(p_firm,p_client)),0)) INTO latest;
 -- Opening reserves one logical (not physical) cursor value.
 IF latest>=9223372036854775807-(CASE WHEN EXISTS (SELECT FROM public."NativeOperationalOpeningApproval" o
 WHERE (o."firmId",o."clientId")=(p_firm,p_client)) THEN 1 ELSE 0 END)
 THEN RAISE EXCEPTION 'Native posting sequence exhausted' USING ERRCODE='23514'; END IF;
 RETURN latest+1;
END $$;
CREATE FUNCTION assign_unified_native_manual_post_sequence() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.action='POST' THEN
  NEW."postingSequence":=public.next_native_operational_posting(NEW."firmId",NEW."clientId",NEW."commandId");
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zzz_native_manual_unified_post_sequence BEFORE INSERT ON "NativeOperationalJournalTransition" FOR EACH ROW
 EXECUTE FUNCTION assign_unified_native_manual_post_sequence();

CREATE FUNCTION block_opening_after_native_invoice_post() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS (SELECT FROM public."NativeOperationalInvoiceApproval" a WHERE ("firmId","clientId")=(NEW."firmId",NEW."clientId"))
 THEN RAISE EXCEPTION 'Opening requires no prior operational posting' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zzz_native_opening_after_invoice_post BEFORE INSERT ON "NativeOperationalOpeningBalance" FOR EACH ROW
 EXECUTE FUNCTION block_opening_after_native_invoice_post();
CREATE TRIGGER zzz_native_opening_approval_after_invoice_post BEFORE INSERT ON "NativeOperationalOpeningApproval" FOR EACH ROW
 EXECUTE FUNCTION block_opening_after_native_invoice_post();

CREATE OR REPLACE FUNCTION native_operational_invoice_return_preview(p_firm uuid,p_client uuid,p_submission uuid,p_kind text,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE s public."NativeOperationalInvoiceSubmission"%ROWTYPE; d public."NativeOperationalInvoiceDraft"%ROWTYPE;
 fresh jsonb; source_lines jsonb; ctx jsonb; posting_block text; can_post boolean;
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
 OR EXISTS (SELECT FROM public."NativeOperationalInvoiceApproval" x WHERE x."submissionId"=s.id)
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
 IF posting_block IS NULL AND (fresh IS NULL OR fresh->'manifest'->'lines' IS DISTINCT FROM s.manifest->'lines'
 OR ((fresh->'manifest')-'possibleDuplicateCount') IS DISTINCT FROM (s.manifest-'possibleDuplicateCount'))
 THEN posting_block:='revision.stale'; END IF;
 IF posting_block IS NULL AND NOT public.native_invoice_approval_power(p_firm,p_client,p_actor)
 THEN posting_block:='scope.denied'; END IF;
 IF posting_block IS NULL AND EXISTS (SELECT FROM public."NativeOperationalOpeningBalance" o
 WHERE (o."firmId",o."clientId",o."periodId")=(p_firm,p_client,d."periodId") AND NOT EXISTS (
 SELECT FROM public."NativeOperationalOpeningApproval" a WHERE (a."firmId",a."clientId",a."periodId",a."openingId",a."manifestSha256")=
 (o."firmId",o."clientId",o."periodId",o.id,o."manifestSha256")))
 THEN posting_block:='gate.blocked'; END IF;
 can_post:=posting_block IS NULL;
 ctx:=jsonb_build_object('version','native-invoice-decision-preview-v2','firmId',p_firm,'clientId',p_client,'actorId',p_actor,'epoch',p_epoch,
  'invoiceId',s."invoiceId",'submissionId',s.id,'manifestHash',s."manifestHash",'journalId',s."journalId",
  'journalRevision',s."journalSubmittedRevision"::text,'journalStatus','SUBMITTED','freshPreview',fresh->>'digest',
  'duplicateWarnings',fresh->'duplicateWarnings','postingBlock',posting_block,
  'acceptedService',public.native_invoice_current_mandate(p_firm,p_client,d."mandateId") IS NOT NULL);
 RETURN jsonb_build_object('invoiceId',s."invoiceId",'submissionId',s.id,'journalId',s."journalId",
  'journalRevision',s."journalSubmittedRevision"::text,'digest',encode(sha256(convert_to(ctx::text,'UTF8')),'hex'),
  'canPost',can_post,'postingBlock',posting_block,'reviewContextJson',ctx::text,'manifest',s.manifest)
 || CASE WHEN p_kind='PURCHASE' THEN jsonb_build_object('duplicateWarning',coalesce(jsonb_array_length(fresh->'duplicateWarnings'),(s.manifest->>'possibleDuplicateCount')::integer,0)>0)
 ELSE '{}'::jsonb END;
END $$;

-- RETURN and APPROVE share one reviewed decision command namespace and one decision per exact submission.
CREATE FUNCTION fence_native_invoice_return_against_approval() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS (SELECT FROM public."NativeOperationalInvoiceApproval" a WHERE (a."firmId",a."clientId",a.kind)=(NEW."firmId",NEW."clientId",NEW.kind)
 AND (a."submissionId"=NEW."submissionId" OR (a."actorId",a."commandId")=(NEW."actorId",NEW."commandId"))) THEN
 RAISE EXCEPTION 'Invoice review command or decision already retained' USING ERRCODE='23505'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER z_native_invoice_return_one_decision BEFORE INSERT ON "NativeOperationalInvoiceReturn" FOR EACH ROW
 EXECUTE FUNCTION fence_native_invoice_return_against_approval();

CREATE FUNCTION check_native_invoice_approval() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE fresh jsonb; at_time timestamptz;
BEGIN
 PERFORM public.lock_native_invoice_authority(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",true,NEW."authorityEngagementId");
 at_time:=clock_timestamp();
 PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
 AND g.capability='NATIVE_INVOICE_APPROVE' AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL)
 AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
 ORDER BY g.id LIMIT 1 FOR SHARE OF g;
 IF NOT FOUND THEN RAISE EXCEPTION 'Independent invoice approval authority required' USING ERRCODE='42501'; END IF;
 IF NEW.reason !~ '[^[:space:]]' OR NEW.reason ~ '^[[:space:]]|[[:space:]]$'
 OR NEW."duplicateResolutionReason" ~ '^[[:space:]]|[[:space:]]$' OR (NEW.kind='SALES' AND NEW."duplicateResolutionReason"<>'')
 OR NEW."intentHash"::text IS DISTINCT FROM public.native_operational_invoice_approve_intent(
 NEW."firmId",NEW."clientId",NEW.kind,NEW."actorId",NEW."actorEpoch",NEW."commandId",NEW."submissionId",NEW.reason,
 NEW."duplicateResolutionReason",NEW."previewDigest"::text)
 THEN RAISE EXCEPTION 'Exact independent approval intent and reason required' USING ERRCODE='22023'; END IF;
 IF EXISTS (SELECT FROM public."NativeOperationalInvoiceReturn" r WHERE (r."firmId",r."clientId",r.kind)=(NEW."firmId",NEW."clientId",NEW.kind)
 AND (r."submissionId"=NEW."submissionId" OR (r."actorId",r."commandId")=(NEW."actorId",NEW."commandId"))) THEN
 RAISE EXCEPTION 'Invoice review command or decision already retained' USING ERRCODE='23505'; END IF;
 fresh:=public.native_operational_invoice_return_preview(NEW."firmId",NEW."clientId",NEW."submissionId",NEW.kind,NEW."actorId",NEW."actorEpoch");
 IF NEW."previewDigest"::text IS DISTINCT FROM fresh->>'digest' THEN
 RAISE EXCEPTION 'Invoice approval preview stale' USING ERRCODE='40001'; END IF;
 IF fresh->'canPost' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Verified invoice posting basis required' USING ERRCODE='23514'; END IF;
 IF NEW.kind='PURCHASE' AND fresh->'duplicateWarning'='true'::jsonb AND NEW."duplicateResolutionReason" !~ '[^[:space:]]'
 THEN RAISE EXCEPTION 'Current potential supplier duplicate requires an explicit rationale' USING ERRCODE='22023'; END IF;
 NEW."journalRevision":=(fresh->>'journalRevision')::bigint+1;
 NEW."postingSequence":=public.next_native_operational_posting(NEW."firmId",NEW."clientId",NEW."commandId");
 NEW."reviewContextJson":=fresh->>'reviewContextJson';
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION verify_native_invoice_open_item() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (
 SELECT FROM public."NativeOperationalInvoiceApproval" p
 JOIN public."NativeOperationalInvoiceSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(p."firmId",p."clientId",p.kind,p."submissionId")
 JOIN public."NativeOperationalInvoiceDraft" d ON (d."firmId",d."clientId",d.kind,d.id,d.revision,d."invoiceId")=
 (s."firmId",s."clientId",s.kind,s."draftId",s."draftRevision",s."invoiceId")
 JOIN public."NativeClientAccountRoleConfiguration" c ON (c."firmId",c."clientId",c.id,c."chartVersionId")=
 (s."firmId",s."clientId",s."controlRoleId",s."chartVersionId")
 WHERE (p."firmId",p."clientId",p.kind,p."submissionId",p.id,s."invoiceId",s."journalId",d."partyId",d."periodId",c.id,c."chartVersionId",c."accountId",d.currency,d.gross,d."dueDate",p."createdAt")
 IS NOT DISTINCT FROM
 (NEW."firmId",NEW."clientId",NEW.kind,NEW."submissionId",NEW."approvalId",NEW."invoiceId",NEW."journalId",NEW."partyId",NEW."periodId",
 NEW."controlRoleId",NEW."chartVersionId",NEW."controlAccountId",NEW.currency,NEW."originalAmount",NEW."dueDate",NEW."postedAt")
 AND EXISTS (SELECT FROM public."NativeOperationalInvoiceSubmissionLine" l WHERE (l."firmId",l."clientId",l."submissionId",l."chartVersionId",l."accountId")=
 (s."firmId",s."clientId",s.id,c."chartVersionId",c."accountId") AND
  (CASE WHEN s.kind='SALES' THEN l.debit=d.gross AND l.credit=0 ELSE l.credit=d.gross AND l.debit=0 END))
 ) THEN RAISE EXCEPTION 'Open item requires exact typed posted invoice source, control leg, party and due date' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION retain_native_posted_invoice_open_item() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public."NativeOperationalInvoiceOpenItem"
 (id,"firmId","clientId",kind,"submissionId","approvalId","invoiceId","journalId","partyId","periodId","controlRoleId","chartVersionId","controlAccountId",currency,"originalAmount","dueDate","postedAt")
 SELECT gen_random_uuid(),NEW."firmId",NEW."clientId",NEW.kind,NEW."submissionId",NEW.id,s."invoiceId",s."journalId",
 d."partyId",d."periodId",s."controlRoleId",s."chartVersionId",c."accountId",d.currency,d.gross,d."dueDate",NEW."createdAt"
 FROM public."NativeOperationalInvoiceSubmission" s
 JOIN public."NativeOperationalInvoiceDraft" d ON (d."firmId",d."clientId",d.kind,d.id,d.revision,d."invoiceId")=
 (s."firmId",s."clientId",s.kind,s."draftId",s."draftRevision",s."invoiceId")
 JOIN public."NativeClientAccountRoleConfiguration" c ON (c."firmId",c."clientId",c.id,c."chartVersionId")=
 (s."firmId",s."clientId",s."controlRoleId",s."chartVersionId")
 WHERE (s."firmId",s."clientId",s.kind,s.id)=(NEW."firmId",NEW."clientId",NEW.kind,NEW."submissionId");
 IF NOT FOUND THEN RAISE EXCEPTION 'Unable to retain exact invoice open item' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER native_invoice_approval_validate BEFORE INSERT ON "NativeOperationalInvoiceApproval" FOR EACH ROW
 EXECUTE FUNCTION check_native_invoice_approval();
CREATE TRIGGER native_invoice_open_item_validate BEFORE INSERT ON "NativeOperationalInvoiceOpenItem" FOR EACH ROW
 EXECUTE FUNCTION verify_native_invoice_open_item();
CREATE TRIGGER native_invoice_open_item_retained AFTER INSERT ON "NativeOperationalInvoiceApproval" FOR EACH ROW
 EXECUTE FUNCTION retain_native_posted_invoice_open_item();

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
  NULL::uuid AS "invoiceId",NULL::uuid AS "invoiceSubmissionId"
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
 NULL::uuid,NULL::uuid,NULL::varchar,NULL::bigint,s."invoiceId",s.id
FROM public."NativeOperationalInvoiceApproval" a
JOIN public."NativeOperationalInvoiceSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
JOIN public."NativeOperationalInvoiceOpenItem" o ON (o."firmId",o."clientId",o.kind,o."submissionId",o."approvalId")=
 (a."firmId",a."clientId",a.kind,a."submissionId",a.id)
JOIN public."NativeOperationalInvoiceDraft" d ON (d."firmId",d."clientId",d.kind,d."invoiceId",d.id,d.revision)=
 (s."firmId",s."clientId",s.kind,s."invoiceId",s."draftId",s."draftRevision")
JOIN public."NativeOperationalInvoiceSubmissionLine" l ON (l."firmId",l."clientId",l."submissionId",l."chartVersionId")=
 (s."firmId",s."clientId",s.id,s."chartVersionId");

REVOKE ALL ON FUNCTION native_operational_invoice_approve_intent(uuid,uuid,text,uuid,bigint,uuid,uuid,text,text,text),
 native_invoice_approval_power(uuid,uuid,uuid),
 next_native_operational_posting(uuid,uuid,uuid),
 assign_unified_native_manual_post_sequence(),block_opening_after_native_invoice_post(),
 fence_native_invoice_return_against_approval(),check_native_invoice_approval(),
 verify_native_invoice_open_item(),retain_native_posted_invoice_open_item()
 FROM PUBLIC;
-- Include new function/table permissions only in the existing API role provisioner.
COMMIT;
