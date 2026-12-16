BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST'
));

ALTER TABLE "NativeOperationalJournalTransition"
  ADD COLUMN "commandId" uuid,
  ADD COLUMN "intentHash" char(64),
  ADD COLUMN "postingSequence" bigint,
  ADD COLUMN "ledgerSnapshot" jsonb;
ALTER TABLE "NativeOperationalJournalTransition"
  DROP CONSTRAINT native_journal_transition_action_check,
  ADD CONSTRAINT native_journal_transition_action_check CHECK (action IN ('SUBMIT','RETURN','EDIT','REWORK','POST')),
  DROP CONSTRAINT native_journal_transition_payload_check,
  ADD CONSTRAINT native_journal_transition_payload_check CHECK (
    (
      "commandId" IS NULL AND "intentHash" IS NULL AND "postingSequence" IS NULL AND "ledgerSnapshot" IS NULL AND (
        (action='SUBMIT' AND "sourceStatus" IN ('DRAFT','RETURNED') AND status='SUBMITTED'
          AND "previewDigest" IS NOT NULL AND "previewDigest" ~ '^[a-f0-9]{64}$' AND content IS NULL
          AND reason IS NULL AND snapshot IS NOT NULL AND jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=1000000)
        OR (action='RETURN' AND "sourceStatus"='SUBMITTED' AND status='RETURNED' AND "previewDigest" IS NULL
          AND content IS NULL AND snapshot IS NULL AND reason IS NOT NULL AND reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$')
        OR (status='DRAFT' AND ("sourceStatus",action) IN (('DRAFT','EDIT'),('RETURNED','REWORK'))
          AND "previewDigest" IS NULL AND snapshot IS NULL AND reason IS NULL
          AND content IS NOT NULL AND jsonb_typeof(content)='object' AND octet_length(content::text)<=1000000)
      )
    )
    OR (action='POST' AND "sourceStatus"='SUBMITTED' AND status='POSTED'
      AND "commandId" IS NOT NULL AND "commandId"<>'00000000-0000-0000-0000-000000000000'
      AND "intentHash" IS NOT NULL AND "intentHash" ~ '^[a-f0-9]{64}$'
      AND "postingSequence" IS NOT NULL AND "postingSequence">0
      AND "ledgerSnapshot" IS NOT NULL AND jsonb_typeof("ledgerSnapshot")='object' AND octet_length("ledgerSnapshot"::text)<=1000000
      AND "previewDigest" IS NOT NULL AND "previewDigest" ~ '^[a-f0-9]{64}$' AND snapshot IS NULL AND content IS NULL
      AND reason IS NOT NULL AND reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$')
  ),
  ADD CONSTRAINT native_journal_post_command_key UNIQUE ("firmId","clientId","commandId"),
  ADD CONSTRAINT native_journal_post_sequence_key UNIQUE ("firmId","clientId","postingSequence");
CREATE UNIQUE INDEX native_journal_post_once ON "NativeOperationalJournalTransition" ("firmId","clientId","journalId") WHERE action='POST';

-- Stable actor- and purpose-bound command identity, distinct from the submission/preview digest
-- and independent of the current browser session for recovery. No data reads or side effects.
CREATE FUNCTION native_operational_journal_post_intent(
  p_firm_id uuid,p_client_id uuid,p_journal_id uuid,p_actor_id uuid,p_revision bigint,p_reason text,p_preview_digest text
) RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT encode(sha256(convert_to(jsonb_build_object(
    'version','auditspherejs-native-journal-post-v1','firmId',p_firm_id,'clientId',p_client_id,'journalId',p_journal_id,
    'actorId',p_actor_id,'submittedRevision',p_revision::text,'operation','POST','decision','APPROVE',
    'reason',p_reason,'previewDigest',p_preview_digest
  )::text,'UTF8')),'hex');
$$;
REVOKE ALL ON FUNCTION native_operational_journal_post_intent(uuid,uuid,uuid,uuid,bigint,text,text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION native_operational_journal_preview(
  p_firm_id uuid,p_client_id uuid,p_journal_id uuid,p_actor_id uuid,p_actor_epoch bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE draft public."NativeOperationalJournalDraft"%ROWTYPE; period public."NativeBookkeepingPeriod"%ROWTYPE;
  chart public."ClientLedgerChart"%ROWTYPE; mandate public."ClientAcceptanceDecision"%ROWTYPE;
  head public."NativeOperationalJournalTransition"%ROWTYPE;
  at_time timestamptz:=clock_timestamp(); current_generation bigint; current_rev bigint; current_status text;
  line_data jsonb; effective public."NativeOperationalJournalTransition"%ROWTYPE;
  current_date_of_posting date; current_description text; row_count integer; accounts_matched integer; chart_count integer; d numeric; c numeric; payload jsonb; proof jsonb;
BEGIN
  SELECT * INTO draft FROM public."NativeOperationalJournalDraft" WHERE ("firmId","clientId",id)=(p_firm_id,p_client_id,p_journal_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT "inputGeneration" INTO current_generation FROM public."Client"
    WHERE ("firmId",id)=(p_firm_id,p_client_id) AND status='ACTIVE';
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_actor_epoch IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i WHERE i."userId"=p_actor_id),0) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
    WHERE u.id=p_actor_id AND u.active AND m.role=u.role AND (m."firmId",m."clientId")=(p_firm_id,p_client_id)
      AND u.role IN ('PREPARER','REVIEWER','APPROVER')
      AND EXISTS (SELECT FROM public."RoleGrant" g WHERE g."firmId"=p_firm_id AND g."userId"=p_actor_id
        AND (g."clientId"=p_client_id OR g."clientId" IS NULL) AND g."engagementId" IS NULL AND g.capability='FIELDWORK_WRITE'
        AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time))
      AND EXISTS (SELECT FROM public."RoleGrant" g WHERE g."firmId"=p_firm_id AND g."userId"=p_actor_id
        AND (g."clientId"=p_client_id OR g."clientId" IS NULL) AND g."engagementId" IS NULL
        AND ((g.capability='NATIVE_OPERATIONAL_JOURNAL_DRAFT' AND draft."actorId"=p_actor_id)
          OR (g.capability='NATIVE_OPERATIONAL_JOURNAL_REVIEW' AND u.role IN ('REVIEWER','APPROVER')))
        AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time))
  ) THEN RETURN NULL; END IF;

  IF NOT EXISTS (SELECT FROM public."AccountingProfileRevision" p
    WHERE (p."firmId",p."clientId",p."profileId",p.revision,p.currency)=
      (p_firm_id,p_client_id,draft."nativeProfileId",draft."profileRevision",draft.currency)
      AND p."sourceMode"='NATIVE_BOOKKEEPING' AND p."nativeAcceptanceDecisionId" IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT * INTO mandate FROM public."ClientAcceptanceDecision"
    WHERE ("firmId","clientId")=(p_firm_id,p_client_id) AND "engagementId" IS NULL AND "serviceRoute"='BOOKKEEPING'
    ORDER BY generation DESC,"decidedAt" DESC NULLS LAST,id DESC LIMIT 1;
  IF NOT FOUND OR mandate."opportunityId" IS NOT NULL OR mandate.generation IS DISTINCT FROM current_generation
    OR mandate.decision<>'Accepted' OR coalesce(mandate.conditions,'')<>'' OR mandate."decidedByUserId" IS NULL
    OR mandate."decidedAt" IS NULL OR mandate."decidedAt">at_time OR mandate."evaluationSnapshotDigest" !~ '^[a-f0-9]{64}$'
    OR btrim(mandate."evaluationTemplateVersion") IN ('','NONE') THEN RETURN NULL; END IF;
  SELECT * INTO effective FROM public."NativeOperationalJournalTransition"
    WHERE ("firmId","clientId","journalId")=(p_firm_id,p_client_id,p_journal_id)
      AND action IN ('EDIT','REWORK') ORDER BY "resultRevision" DESC LIMIT 1;
  current_date_of_posting:=coalesce((effective.content->>'postingDate')::date,draft."postingDate");
  current_description:=coalesce(effective.content->>'description',draft.description);
  SELECT * INTO period FROM public."NativeBookkeepingPeriod"
    WHERE ("firmId","clientId",id,"nativeProfileId","profileRevision")=
      (p_firm_id,p_client_id,draft."periodId",draft."nativeProfileId",draft."profileRevision")
      AND status='DRAFT' AND revision=1 AND currency=draft.currency AND current_date_of_posting BETWEEN "startDate" AND "endDate";
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT count(*)::integer INTO chart_count FROM (
    SELECT 1 FROM public."ClientLedgerChart" WHERE ("firmId","clientId")=(p_firm_id,p_client_id)
      AND status='APPROVED' AND "effectiveFrom"<=current_date_of_posting AND ("effectiveTo" IS NULL OR "effectiveTo">=current_date_of_posting) LIMIT 2
  ) charts;
  IF chart_count<>1 THEN RETURN NULL; END IF;
  SELECT * INTO chart FROM public."ClientLedgerChart" WHERE ("firmId","clientId",id)=(p_firm_id,p_client_id,draft."chartVersionId")
    AND status='APPROVED' AND "effectiveFrom"<=current_date_of_posting AND ("effectiveTo" IS NULL OR "effectiveTo">=current_date_of_posting)
    AND "publicationDigest"=draft."chartPublicationDigest" AND "publishedAt"<=at_time AND "publishedByUserId"<>"createdByUserId";
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF effective.id IS NULL THEN
    SELECT count(*)::integer,count(a.id)::integer,sum(l.debit),sum(l.credit),jsonb_agg(jsonb_build_object(
      'lineNumber',l."lineNumber",'accountId',l."accountId",'accountCode',l."accountCode",'accountName',l."accountName",
      'description',l.description,'debit',l.debit::numeric(19,6)::text,'credit',l.credit::numeric(19,6)::text
    ) ORDER BY l."lineNumber") INTO row_count,accounts_matched,d,c,line_data
  FROM public."NativeOperationalJournalDraftLine" l
  LEFT JOIN public."ClientLedgerAccount" a ON (a."firmId",a."clientId",a."chartId",a.id)=(l."firmId",l."clientId",l."chartVersionId",l."accountId")
    AND a."isPosting" AND a.status='ACTIVE' AND a."accountCode" COLLATE "C"=l."accountCode" COLLATE "C"
    AND a."accountName" COLLATE "C"=l."accountName" COLLATE "C"
  WHERE (l."firmId",l."clientId",l."journalId",l."chartVersionId")=(p_firm_id,p_client_id,p_journal_id,chart.id);
    IF row_count<>draft."lineCount" THEN RETURN NULL; END IF;
  ELSE
    line_data:=effective.content->'lines';
    SELECT count(*)::integer,count(a.id)::integer,sum((l.value->>'debit')::numeric),sum((l.value->>'credit')::numeric)
      INTO row_count,accounts_matched,d,c
      FROM jsonb_array_elements(line_data) l(value)
      LEFT JOIN public."ClientLedgerAccount" a ON (a."firmId",a."clientId",a."chartId",a.id)=
        (p_firm_id,p_client_id,chart.id,(l.value->>'accountId')::uuid)
        AND a."isPosting" AND a.status='ACTIVE' AND a."accountCode" COLLATE "C"=(l.value->>'accountCode') COLLATE "C"
        AND a."accountName" COLLATE "C"=(l.value->>'accountName') COLLATE "C";
  END IF;
  IF row_count NOT BETWEEN 2 AND 100 OR accounts_matched<>row_count OR d IS NULL OR d<=0 OR d IS DISTINCT FROM c THEN RETURN NULL; END IF;

  SELECT * INTO head FROM public."NativeOperationalJournalTransition"
    WHERE ("firmId","clientId","journalId")=(p_firm_id,p_client_id,p_journal_id) ORDER BY "resultRevision" DESC LIMIT 1;
  current_rev:=coalesce(head."resultRevision",draft.revision);
  current_status:=coalesce(head.status,draft.status);
  IF current_status NOT IN ('DRAFT','SUBMITTED','RETURNED') THEN RETURN NULL; END IF;
  payload:=jsonb_build_object('journalId',p_journal_id,'clientId',p_client_id,'periodId',period.id,
    'revision',current_rev::text,'status',current_status,'currency',draft.currency,'totalDebit',d::numeric(21,6)::text,
    'totalCredit',c::numeric(21,6)::text,'lines',line_data);
  proof:=jsonb_build_object('version','auditspherejs-native-journal-preview-v1','firmId',p_firm_id,'journal',payload,
    'journalNumber',draft."journalNumber",'description',current_description,'postingDate',to_char(current_date_of_posting,'YYYY-MM-DD'),
    'createdByUserId',draft."actorId",'profileId',draft."nativeProfileId",'profileRevision',draft."profileRevision"::text,
    'sourceMode','NATIVE_BOOKKEEPING','chartId',chart.id,'chartPublicationDigest',chart."publicationDigest",
    'chartEffectiveFrom',to_char(chart."effectiveFrom",'YYYY-MM-DD'),'chartEffectiveTo',to_char(chart."effectiveTo",'YYYY-MM-DD'),
    'periodStatus',period.status,'periodRevision',period.revision::text,'periodStart',to_char(period."startDate",'YYYY-MM-DD'),
    'periodEnd',to_char(period."endDate",'YYYY-MM-DD'),'periodBasis',period.basis,
    'mandateId',mandate.id,'mandateGeneration',mandate.generation::text,'mandateDecision',mandate.decision,'mandateConditions',mandate.conditions,
    'mandateEvidenceDigest',mandate."evaluationSnapshotDigest",'actorId',p_actor_id,'actorEpoch',p_actor_epoch::text);
  IF effective.id IS NOT NULL THEN
    proof:=proof || jsonb_build_object('contentRevision',effective."resultRevision"::text);
  END IF;
  RETURN payload || jsonb_build_object('digest',encode(sha256(convert_to(proof::text,'UTF8')),'hex'));
END $$;
CREATE OR REPLACE FUNCTION check_native_operational_journal_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint; profile_currency varchar(3);
  newest public."ClientAcceptanceDecision"%ROWTYPE; draft public."NativeOperationalJournalDraft"%ROWTYPE;
  head public."NativeOperationalJournalTransition"%ROWTYPE; effective public."NativeOperationalJournalTransition"%ROWTYPE; exact_preview jsonb;
  account public."ClientLedgerAccount"%ROWTYPE; new_date date; new_description text; row jsonb; line_no bigint;
  through_sequence bigint; effective_description text; effective_posting_date text;
  debit numeric; credit numeric; total_debit numeric:=0; total_credit numeric:=0; new_lines jsonb:='[]'::jsonb; chart_count integer;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Journal transition writes must read a fresh client-wide acceptance basis' USING ERRCODE='23514';
  END IF;
  -- Serialize with exact mandate/profile and chart publication writers for this Client.
  SELECT "inputGeneration" INTO current_generation FROM public."Client"
    WHERE id=NEW."clientId" AND "firmId"=NEW."firmId" AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active client required' USING ERRCODE='23514'; END IF;
  SELECT * INTO draft FROM public."NativeOperationalJournalDraft"
    WHERE ("firmId","clientId",id,"chartVersionId")=(NEW."firmId",NEW."clientId",NEW."journalId",NEW."chartVersionId");
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact native journal origin required' USING ERRCODE='23514'; END IF;
  SELECT currency INTO profile_currency FROM public."AccountingProfileRevision"
    WHERE ("firmId","clientId","profileId",revision)=(NEW."firmId",NEW."clientId",draft."nativeProfileId",draft."profileRevision")
      AND "sourceMode"='NATIVE_BOOKKEEPING' AND "nativeAcceptanceDecisionId" IS NOT NULL;
  IF NOT FOUND OR draft.currency<>profile_currency THEN
    RAISE EXCEPTION 'Exact native profile and functional currency required' USING ERRCODE='23514';
  END IF;
  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
    WHERE u.id=NEW."actorId" AND u.active AND m.role=u.role
      AND (u.role IN ('REVIEWER','APPROVER') OR (NEW.action IN ('SUBMIT','EDIT','REWORK') AND u.role='PREPARER'))
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."authorityEngagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current journal transition staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Journal transition command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY (
    CASE WHEN NEW.action='POST' THEN ARRAY['FIELDWORK_WRITE','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST']
      WHEN NEW.action='RETURN' THEN ARRAY['FIELDWORK_WRITE','NATIVE_OPERATIONAL_JOURNAL_REVIEW']
      ELSE ARRAY['FIELDWORK_WRITE','NATIVE_OPERATIONAL_JOURNAL_DRAFT'] END
  ) LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
      AND g.capability=permission AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL)
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
    ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'Separate current client-wide journal transition authority required' USING ERRCODE='23514'; END IF;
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


  SELECT * INTO head FROM public."NativeOperationalJournalTransition"
    WHERE ("firmId","clientId","journalId")=(NEW."firmId",NEW."clientId",NEW."journalId") ORDER BY "resultRevision" DESC LIMIT 1;
  IF NEW."sourceRevision"<>coalesce(head."resultRevision",draft.revision) OR NEW."sourceStatus"<>coalesce(head.status,draft.status) THEN
    RAISE EXCEPTION 'Only the exact current native journal revision can transition' USING ERRCODE='23514';
  END IF;
  IF NEW.snapshot IS NOT NULL THEN RAISE EXCEPTION 'Submitted evidence is database captured' USING ERRCODE='23514'; END IF;
  IF NEW.action='SUBMIT' THEN
    IF NEW."actorId"<>draft."actorId" THEN
      RAISE EXCEPTION 'Only the original journal preparer may submit' USING ERRCODE='23514';
    END IF;
    exact_preview:=public.native_operational_journal_preview(NEW."firmId",NEW."clientId",NEW."journalId",NEW."actorId",NEW."actorEpoch");
    IF exact_preview IS NULL OR exact_preview->>'digest' IS DISTINCT FROM NEW."previewDigest"::text THEN
      RAISE EXCEPTION 'Submit requires a fresh reviewed preview of the exact journal and scope' USING ERRCODE='23514';
    END IF;
    SELECT * INTO effective FROM public."NativeOperationalJournalTransition"
      WHERE ("firmId","clientId","journalId")=(NEW."firmId",NEW."clientId",NEW."journalId")
        AND action IN ('EDIT','REWORK') ORDER BY "resultRevision" DESC LIMIT 1;
    NEW.snapshot:=jsonb_build_object(
      'journalId',draft.id,'clientId',draft."clientId",'revision',NEW."resultRevision"::text,
      'capturedAt',to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'journalNumber',draft."journalNumber",'description',coalesce(effective.content->>'description',draft.description),
      'postingDate',coalesce(effective.content->>'postingDate',to_char(draft."postingDate",'YYYY-MM-DD')),
      'currency',draft.currency,'lines',exact_preview->'lines','invoiceOrigin',NULL,'sourceOrigins','[]'::jsonb);
  ELSIF NEW.action='RETURN' THEN
    IF NEW."actorId"=draft."actorId" OR head.action IS DISTINCT FROM 'SUBMIT' OR head.snapshot IS NULL THEN
      RAISE EXCEPTION 'Return requires an independent reviewer and retained submitted evidence' USING ERRCODE='23514';
    END IF;


  ELSIF NEW.action='POST' THEN
    IF NEW."actorId"=draft."actorId" OR head.action IS DISTINCT FROM 'SUBMIT' OR head.snapshot IS NULL
      OR NEW."commandId" IS NULL OR NEW."commandId"='00000000-0000-0000-0000-000000000000'
      OR NEW."postingSequence" IS NOT NULL OR NEW."ledgerSnapshot" IS NOT NULL THEN
      RAISE EXCEPTION 'Posting needs an independent current reviewer, exact submitted evidence and a stable new command' USING ERRCODE='23514';
    END IF;
    IF NEW."intentHash"::text IS DISTINCT FROM public.native_operational_journal_post_intent(
      NEW."firmId",NEW."clientId",NEW."journalId",NEW."actorId",NEW."sourceRevision",NEW.reason,NEW."previewDigest"::text
    ) THEN RAISE EXCEPTION 'Exact native journal posting intent required' USING ERRCODE='23514'; END IF;
    exact_preview:=public.native_operational_journal_preview(NEW."firmId",NEW."clientId",NEW."journalId",NEW."actorId",NEW."actorEpoch");
    IF exact_preview IS NULL OR exact_preview->>'digest' IS DISTINCT FROM NEW."previewDigest"::text
      OR exact_preview->>'status' IS DISTINCT FROM 'SUBMITTED'
      OR exact_preview->>'revision' IS DISTINCT FROM NEW."sourceRevision"::text
      OR exact_preview->'lines' IS DISTINCT FROM head.snapshot->'lines' THEN
      RAISE EXCEPTION 'Posting requires the fresh reviewed exact submitted content' USING ERRCODE='23514';
    END IF;

    SELECT * INTO effective FROM public."NativeOperationalJournalTransition"
      WHERE ("firmId","clientId","journalId")=(NEW."firmId",NEW."clientId",NEW."journalId")
        AND action IN ('EDIT','REWORK') ORDER BY "resultRevision" DESC LIMIT 1;
    effective_description:=coalesce(effective.content->>'description',draft.description);
    effective_posting_date:=coalesce(effective.content->>'postingDate',to_char(draft."postingDate",'YYYY-MM-DD'));
    IF head.snapshot->>'journalId' IS DISTINCT FROM draft.id::text OR head.snapshot->>'clientId' IS DISTINCT FROM draft."clientId"::text
      OR head.snapshot->>'revision' IS DISTINCT FROM NEW."sourceRevision"::text
      OR head.snapshot->>'journalNumber' IS DISTINCT FROM draft."journalNumber"
      OR head.snapshot->>'currency' IS DISTINCT FROM draft.currency
      OR head.snapshot->>'postingDate' IS DISTINCT FROM effective_posting_date
      OR head.snapshot->>'description' IS DISTINCT FROM effective_description
      OR head.snapshot->'invoiceOrigin' IS DISTINCT FROM 'null'::jsonb OR head.snapshot->'sourceOrigins' IS DISTINCT FROM '[]'::jsonb THEN
      RAISE EXCEPTION 'Operational ledger only accepts verified manual submitted journals without source document or reversal lineage' USING ERRCODE='23514';
    END IF;

    -- The native profile supports one isolated period per client. All writes hold the same
    -- freshly-read Client row through commit; its subsequent committed max is monotonic.
    SELECT coalesce(max("postingSequence"),0) INTO through_sequence FROM public."NativeOperationalJournalTransition"
      WHERE ("firmId","clientId")=(NEW."firmId",NEW."clientId") AND action='POST';
    IF through_sequence>=9223372036854775807 THEN
      RAISE EXCEPTION 'Native posting sequence exhausted' USING ERRCODE='23514';
    END IF;
    NEW."postingSequence":=through_sequence+1;
    NEW."ledgerSnapshot":=jsonb_build_object(
      'source','NATIVE_JOURNAL','journalId',draft.id,'periodId',draft."periodId",'postRevision',NEW."resultRevision"::text,
      'journalNumber',draft."journalNumber",'journalDescription',effective_description,'postingDate',effective_posting_date,
      'currency',draft.currency,'lines',head.snapshot->'lines');
  ELSIF NEW.action IN ('EDIT','REWORK') THEN
    IF NEW."actorId"<>draft."actorId" THEN
      RAISE EXCEPTION 'Only the original journal preparer may revise this content' USING ERRCODE='23514';
    END IF;
    IF NEW.action='REWORK' AND (head.action IS DISTINCT FROM 'RETURN' OR NOT EXISTS (
      SELECT FROM public."NativeOperationalJournalTransition" sub
      WHERE (sub."firmId",sub."clientId",sub."journalId",sub."resultRevision")=
            (NEW."firmId",NEW."clientId",NEW."journalId",head."sourceRevision")
        AND sub.action='SUBMIT' AND sub.snapshot IS NOT NULL AND head."resultRevision"=sub."resultRevision"+1
    )) THEN
      RAISE EXCEPTION 'Returned journal needs its actual retained submitted predecessor' USING ERRCODE='23514';
    END IF;
    IF NEW.content IS NULL OR jsonb_typeof(NEW.content) IS DISTINCT FROM 'object' OR octet_length(NEW.content::text)>1000000
      OR NOT (NEW.content ?& ARRAY['description','postingDate','lines'])
      OR (NEW.content-ARRAY['description','postingDate','lines'])<>'{}'::jsonb
      OR jsonb_typeof(NEW.content->'description') IS DISTINCT FROM 'string'
      OR jsonb_typeof(NEW.content->'postingDate') IS DISTINCT FROM 'string'
      OR jsonb_typeof(NEW.content->'lines') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Valid bounded reviewed journal content required' USING ERRCODE='23514';
    END IF;
    new_description:=NEW.content->>'description';
    IF new_description !~ '[^[:space:]]' OR new_description ~ '^[[:space:]]|[[:space:]]$' OR length(new_description)>1000
      OR (NEW.content->>'postingDate') COLLATE "C" !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR jsonb_array_length(NEW.content->'lines') NOT BETWEEN 2 AND 100 THEN
      RAISE EXCEPTION 'Exact description, civil date and two to one hundred lines required' USING ERRCODE='23514';
    END IF;
    new_date:=(NEW.content->>'postingDate')::date;
    IF to_char(new_date,'YYYY-MM-DD')<>NEW.content->>'postingDate' THEN
      RAISE EXCEPTION 'Exact Gregorian posting date required' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (
      SELECT FROM public."NativeBookkeepingPeriod"
      WHERE ("firmId","clientId",id,"nativeProfileId","profileRevision")=
        (NEW."firmId",NEW."clientId",draft."periodId",draft."nativeProfileId",draft."profileRevision")
        AND status='DRAFT' AND revision=1 AND currency=draft.currency AND new_date BETWEEN "startDate" AND "endDate"
    ) THEN RAISE EXCEPTION 'Journal needs the same open native bookkeeping period' USING ERRCODE='23514'; END IF;

    SELECT count(*)::integer INTO chart_count FROM (
      SELECT FROM public."ClientLedgerChart" WHERE ("firmId","clientId")=(NEW."firmId",NEW."clientId")
        AND status='APPROVED' AND "effectiveFrom"<=new_date AND ("effectiveTo" IS NULL OR "effectiveTo">=new_date) LIMIT 2
    ) charts;
    IF chart_count<>1 OR NOT EXISTS (
      SELECT FROM public."ClientLedgerChart" WHERE ("firmId","clientId",id)=(NEW."firmId",NEW."clientId",draft."chartVersionId")
        AND status='APPROVED' AND "effectiveFrom"<=new_date AND ("effectiveTo" IS NULL OR "effectiveTo">=new_date)
        AND "publicationDigest"=draft."chartPublicationDigest" AND "publishedAt"<=at_time AND "publishedByUserId"<>"createdByUserId"
    ) THEN RAISE EXCEPTION 'Journal content requires the same unique approved chart version' USING ERRCODE='23514'; END IF;

    FOR row,line_no IN SELECT value,ordinality FROM jsonb_array_elements(NEW.content->'lines') WITH ORDINALITY LOOP
      IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR NOT (row ?& ARRAY['accountCode','description','debit','credit'])
        OR row-ARRAY['accountCode','description','debit','credit']<>'{}'::jsonb
        OR jsonb_typeof(row->'accountCode') IS DISTINCT FROM 'string' OR jsonb_typeof(row->'description') IS DISTINCT FROM 'string'
        OR jsonb_typeof(row->'debit') IS DISTINCT FROM 'string' OR jsonb_typeof(row->'credit') IS DISTINCT FROM 'string'
        OR (row->>'accountCode') !~ '[^[:space:]]' OR (row->>'accountCode') ~ '^[[:space:]]|[[:space:]]$'
        OR length(row->>'accountCode')>100 OR (row->>'description') ~ '^[[:space:]]|[[:space:]]$' OR length(row->>'description')>1000
        OR (row->>'debit') COLLATE "C" !~ '^[0-9]{1,13}(\.[0-9]{1,6})?$'
        OR (row->>'credit') COLLATE "C" !~ '^[0-9]{1,13}(\.[0-9]{1,6})?$' THEN
        RAISE EXCEPTION 'Journal line needs exact bounded account code, description and decimal text' USING ERRCODE='23514';
      END IF;
      debit:=(row->>'debit')::numeric(19,6);
      credit:=(row->>'credit')::numeric(19,6);
      IF (debit>0)=(credit>0) THEN
        RAISE EXCEPTION 'Journal line requires exactly one positive side' USING ERRCODE='23514';
      END IF;
      SELECT * INTO account FROM public."ClientLedgerAccount"
        WHERE ("firmId","clientId","chartId")=(NEW."firmId",NEW."clientId",draft."chartVersionId")
          AND "accountCode" COLLATE "C"=(row->>'accountCode') COLLATE "C" AND status='ACTIVE' AND "isPosting";
      IF NOT FOUND THEN RAISE EXCEPTION 'Exact active posting account required' USING ERRCODE='23514'; END IF;
      total_debit:=total_debit+debit;
      total_credit:=total_credit+credit;
      new_lines:=new_lines || jsonb_build_array(jsonb_build_object(
        'lineNumber',line_no,'accountId',account.id,'accountCode',account."accountCode",'accountName',account."accountName",
        'description',row->>'description','debit',debit::numeric(19,6)::text,'credit',credit::numeric(19,6)::text));
    END LOOP;
    IF total_debit<=0 OR total_debit<>total_credit THEN
      RAISE EXCEPTION 'Journal requires exactly balanced replacement lines' USING ERRCODE='23514';
    END IF;
    NEW.content:=jsonb_build_object('description',new_description,'postingDate',to_char(new_date,'YYYY-MM-DD'),'lines',new_lines);
  END IF;
  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;

-- The operational ledger is a physical retained posting projected, not an external import,
-- synthetic opening balance, or a posting into the firm's ledger. Require SELECT on this
-- view and exact scoped application read guards; it is not an independent privileged API.
CREATE VIEW "NativeOperationalPostedLedgerLine" WITH (security_invoker=true) AS
SELECT t."firmId",t."clientId",d."periodId",d.id AS "journalId",t."postingSequence",
  t."resultRevision" AS "postedRevision",t."createdAt" AS "postedAt",
  t."ledgerSnapshot"->>'journalNumber' AS "journalNumber",t."ledgerSnapshot"->>'journalDescription' AS "journalDescription",
  (t."ledgerSnapshot"->>'postingDate')::date AS "postingDate",t."ledgerSnapshot"->>'currency' AS currency,
  (line.value->>'lineNumber')::integer AS "lineNumber",(line.value->>'accountId')::uuid AS "accountId",
  line.value->>'accountCode' AS "accountCode",line.value->>'accountName' AS "accountName",
  line.value->>'description' AS description,(line.value->>'debit')::numeric(19,6) AS debit,
  (line.value->>'credit')::numeric(19,6) AS credit,
  ((line.value->>'debit')::numeric(19,6)-(line.value->>'credit')::numeric(19,6))::numeric(19,6) AS "signedAmount"
FROM "NativeOperationalJournalTransition" t
JOIN "NativeOperationalJournalDraft" d
  ON (d."firmId",d."clientId",d.id,d."chartVersionId")=(t."firmId",t."clientId",t."journalId",t."chartVersionId")
CROSS JOIN LATERAL jsonb_array_elements(t."ledgerSnapshot"->'lines') line(value)
WHERE t.action='POST' AND t.status='POSTED';
REVOKE ALL ON TABLE "NativeOperationalPostedLedgerLine" FROM PUBLIC;
COMMIT;
