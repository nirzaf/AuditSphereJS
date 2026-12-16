BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW'
));

CREATE TABLE "NativeOperationalJournalTransition" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "journalId" uuid NOT NULL, "chartVersionId" uuid NOT NULL,
  "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  action varchar(16) NOT NULL CHECK (action IN ('SUBMIT','RETURN')),
  "sourceRevision" bigint NOT NULL CHECK ("sourceRevision" BETWEEN 1 AND 9223372036854775806),
  "resultRevision" bigint NOT NULL CONSTRAINT native_journal_transition_result_increment CHECK ("resultRevision">1 AND "resultRevision"-1="sourceRevision"),
  "sourceStatus" varchar(20) NOT NULL,
  status varchar(20) NOT NULL,
  "previewDigest" char(64),
  reason varchar(2000),
  snapshot jsonb,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT native_journal_submit_return_payload CHECK ((action='SUBMIT' AND "sourceStatus" IN ('DRAFT','RETURNED') AND status='SUBMITTED'
      AND "previewDigest" IS NOT NULL AND "previewDigest" ~ '^[a-f0-9]{64}$'
      AND reason IS NULL AND snapshot IS NOT NULL AND jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=1000000)
    OR (action='RETURN' AND "sourceStatus"='SUBMITTED' AND status='RETURNED' AND "previewDigest" IS NULL
      AND snapshot IS NULL AND reason IS NOT NULL AND reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$')),
  CONSTRAINT native_journal_transition_revision_key UNIQUE ("firmId","clientId","journalId","resultRevision"),
  CONSTRAINT native_journal_transition_origin_fk FOREIGN KEY ("firmId","clientId","journalId","chartVersionId")
    REFERENCES "NativeOperationalJournalDraft"("firmId","clientId",id,"chartVersionId") ON DELETE RESTRICT,
  CONSTRAINT native_journal_transition_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId")
    REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_journal_transition_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
    REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_journal_transition_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);

-- DTO is intentionally returned under this installation's stable JSON hash namespace. The
-- server and storage call the exact same function; no client calculates or asserts snapshot bytes.
-- SECURITY INVOKER: restricted API only, never an authority bypass or row access escalation.
CREATE FUNCTION native_operational_journal_preview(
  p_firm_id uuid,p_client_id uuid,p_journal_id uuid,p_actor_id uuid,p_actor_epoch bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE draft public."NativeOperationalJournalDraft"%ROWTYPE; period public."NativeBookkeepingPeriod"%ROWTYPE;
  chart public."ClientLedgerChart"%ROWTYPE; mandate public."ClientAcceptanceDecision"%ROWTYPE;
  head public."NativeOperationalJournalTransition"%ROWTYPE;
  at_time timestamptz:=clock_timestamp(); current_generation bigint; current_rev bigint; current_status text;
  line_data jsonb; row_count integer; accounts_matched integer; chart_count integer; d numeric; c numeric; payload jsonb; proof jsonb;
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
  SELECT * INTO period FROM public."NativeBookkeepingPeriod"
    WHERE ("firmId","clientId",id,"nativeProfileId","profileRevision")=
      (p_firm_id,p_client_id,draft."periodId",draft."nativeProfileId",draft."profileRevision")
      AND status='DRAFT' AND revision=1 AND currency=draft.currency AND draft."postingDate" BETWEEN "startDate" AND "endDate";
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT count(*)::integer INTO chart_count FROM (
    SELECT 1 FROM public."ClientLedgerChart" WHERE ("firmId","clientId")=(p_firm_id,p_client_id)
      AND status='APPROVED' AND "effectiveFrom"<=draft."postingDate" AND ("effectiveTo" IS NULL OR "effectiveTo">=draft."postingDate") LIMIT 2
  ) charts;
  IF chart_count<>1 THEN RETURN NULL; END IF;
  SELECT * INTO chart FROM public."ClientLedgerChart" WHERE ("firmId","clientId",id)=(p_firm_id,p_client_id,draft."chartVersionId")
    AND status='APPROVED' AND "effectiveFrom"<=draft."postingDate" AND ("effectiveTo" IS NULL OR "effectiveTo">=draft."postingDate")
    AND "publicationDigest"=draft."chartPublicationDigest" AND "publishedAt"<=at_time AND "publishedByUserId"<>"createdByUserId";
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*)::integer,count(a.id)::integer,sum(l.debit),sum(l.credit),jsonb_agg(jsonb_build_object(
      'lineNumber',l."lineNumber",'accountId',l."accountId",'accountCode',l."accountCode",'accountName',l."accountName",
      'description',l.description,'debit',l.debit::numeric(19,6)::text,'credit',l.credit::numeric(19,6)::text
    ) ORDER BY l."lineNumber") INTO row_count,accounts_matched,d,c,line_data
  FROM public."NativeOperationalJournalDraftLine" l
  LEFT JOIN public."ClientLedgerAccount" a ON (a."firmId",a."clientId",a."chartId",a.id)=(l."firmId",l."clientId",l."chartVersionId",l."accountId")
    AND a."isPosting" AND a.status='ACTIVE' AND a."accountCode" COLLATE "C"=l."accountCode" COLLATE "C"
    AND a."accountName" COLLATE "C"=l."accountName" COLLATE "C"
  WHERE (l."firmId",l."clientId",l."journalId",l."chartVersionId")=(p_firm_id,p_client_id,p_journal_id,chart.id);
  IF row_count<>draft."lineCount" OR accounts_matched<>row_count OR d IS NULL OR d<=0 OR d IS DISTINCT FROM c THEN RETURN NULL; END IF;

  SELECT * INTO head FROM public."NativeOperationalJournalTransition"
    WHERE ("firmId","clientId","journalId")=(p_firm_id,p_client_id,p_journal_id) ORDER BY "resultRevision" DESC LIMIT 1;
  current_rev:=coalesce(head."resultRevision",draft.revision);
  current_status:=coalesce(head.status,draft.status);
  payload:=jsonb_build_object('journalId',p_journal_id,'clientId',p_client_id,'periodId',period.id,
    'revision',current_rev::text,'status',current_status,'currency',draft.currency,'totalDebit',d::numeric(21,6)::text,
    'totalCredit',c::numeric(21,6)::text,'lines',line_data);
  proof:=jsonb_build_object('version','auditspherejs-native-journal-preview-v1','firmId',p_firm_id,'journal',payload,
    'journalNumber',draft."journalNumber",'description',draft.description,'postingDate',to_char(draft."postingDate",'YYYY-MM-DD'),
    'createdByUserId',draft."actorId",'profileId',draft."nativeProfileId",'profileRevision',draft."profileRevision"::text,
    'sourceMode','NATIVE_BOOKKEEPING','chartId',chart.id,'chartPublicationDigest',chart."publicationDigest",
    'chartEffectiveFrom',to_char(chart."effectiveFrom",'YYYY-MM-DD'),'chartEffectiveTo',to_char(chart."effectiveTo",'YYYY-MM-DD'),
    'periodStatus',period.status,'periodRevision',period.revision::text,'periodStart',to_char(period."startDate",'YYYY-MM-DD'),
    'periodEnd',to_char(period."endDate",'YYYY-MM-DD'),'periodBasis',period.basis,
    'mandateId',mandate.id,'mandateGeneration',mandate.generation::text,'mandateDecision',mandate.decision,'mandateConditions',mandate.conditions,
    'mandateEvidenceDigest',mandate."evaluationSnapshotDigest",'actorId',p_actor_id,'actorEpoch',p_actor_epoch::text);
  RETURN payload || jsonb_build_object('digest',encode(sha256(convert_to(proof::text,'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION native_operational_journal_preview(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC;

CREATE FUNCTION check_native_operational_journal_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint; profile_currency varchar(3);
  newest public."ClientAcceptanceDecision"%ROWTYPE; draft public."NativeOperationalJournalDraft"%ROWTYPE;
  head public."NativeOperationalJournalTransition"%ROWTYPE; exact_preview jsonb;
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
      AND (u.role IN ('REVIEWER','APPROVER') OR (NEW.action='SUBMIT' AND u.role='PREPARER'))
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."authorityEngagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current journal transition staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Journal transition command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE',CASE WHEN NEW.action='RETURN' THEN 'NATIVE_OPERATIONAL_JOURNAL_REVIEW' ELSE 'NATIVE_OPERATIONAL_JOURNAL_DRAFT' END] LOOP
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
    NEW.snapshot:=jsonb_build_object(
      'journalId',draft.id,'clientId',draft."clientId",'revision',NEW."resultRevision"::text,
      'capturedAt',to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'journalNumber',draft."journalNumber",'description',draft.description,'postingDate',to_char(draft."postingDate",'YYYY-MM-DD'),
      'currency',draft.currency,'lines',exact_preview->'lines','invoiceOrigin',NULL,'sourceOrigins','[]'::jsonb);
  ELSE
    IF NEW."actorId"=draft."actorId" OR head.action IS DISTINCT FROM 'SUBMIT' OR head.snapshot IS NULL THEN
      RAISE EXCEPTION 'Return requires an independent reviewer and retained submitted evidence' USING ERRCODE='23514';
    END IF;
  END IF;
  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;
CREATE TRIGGER native_journal_transition_verify BEFORE INSERT ON "NativeOperationalJournalTransition"
  FOR EACH ROW EXECUTE FUNCTION check_native_operational_journal_transition();
CREATE TRIGGER native_journal_transition_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalJournalTransition"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
