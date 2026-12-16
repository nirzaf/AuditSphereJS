BEGIN;

ALTER TABLE "NativeClientAccountRoleConfiguration"
 DROP CONSTRAINT "NativeClientAccountRoleConfiguration_role_check",
 ADD CONSTRAINT native_account_role_allowed_check CHECK (role IN
 ('AR','AP','TAX_RECOVERABLE','TAX_PAYABLE','REVENUE','PURCHASE_EXPENSE','PURCHASE_ASSET','RETAINED_EARNINGS','ROUNDING','FX'));

-- Used by trusted scoped API reads and non-escalating trigger validation.
CREATE FUNCTION native_operational_control_account(p_firm uuid,p_client uuid,p_chart uuid,p_account uuid,p_date date)
 RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
 SELECT FROM public."NativeClientAccountRoleConfiguration" r JOIN public."NativeClientAccountRoleDecision" d
 ON (d."firmId",d."clientId",d."configurationId")=(r."firmId",r."clientId",r.id)
 WHERE (r."firmId",r."clientId",r."chartVersionId",r."accountId")=(p_firm,p_client,p_chart,p_account)
   AND r.role IN ('AR','AP') AND d.decision='APPROVE' AND d."actorId"<>r."actorId"
   AND r."effectiveFrom"<=p_date AND (r."effectiveTo" IS NULL OR r."effectiveTo">=p_date))
$$;
REVOKE ALL ON FUNCTION native_operational_control_account(uuid,uuid,uuid,uuid,date) FROM PUBLIC;
CREATE OR REPLACE FUNCTION check_native_client_account_role() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint;
  newest public."ClientAcceptanceDecision"%ROWTYPE; profile_currency varchar(3);
  deciding boolean:=TG_RELID='public."NativeClientAccountRoleDecision"'::regclass;
  proposal public."NativeClientAccountRoleConfiguration"%ROWTYPE;
  active_account_type text; checking_conflicts boolean:=true;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Account role writes must read a fresh client-wide acceptance basis' USING ERRCODE='23514';
  END IF;
  -- Reuse the mandate/profile Client lock for proposal approval/competing writers as well.
  SELECT "inputGeneration" INTO current_generation FROM public."Client"
    WHERE id=NEW."clientId" AND "firmId"=NEW."firmId" AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active client required' USING ERRCODE='23514'; END IF;
  SELECT currency INTO profile_currency FROM public."AccountingProfileRevision"
    WHERE ("firmId","clientId",revision)=(NEW."firmId",NEW."clientId",NEW."profileRevision")
      AND "sourceMode"='NATIVE_BOOKKEEPING' AND "nativeAcceptanceDecisionId" IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Actual native bookkeeping profile required' USING ERRCODE='23514'; END IF;
  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
    WHERE u.id=NEW."actorId" AND u.active AND m.role=u.role
      AND (u.role IN ('REVIEWER','APPROVER') OR (NOT deciding AND u.role='PREPARER'))
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."authorityEngagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current account-role staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Account role command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE',CASE WHEN deciding THEN 'NATIVE_ACCOUNT_ROLE_REVIEW' ELSE 'NATIVE_ACCOUNT_ROLE_MANAGE' END] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
      AND g.capability=permission AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL)
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
    ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'Separate current client-wide account-role authority required' USING ERRCODE='23514'; END IF;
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

  IF deciding THEN
    SELECT * INTO proposal FROM public."NativeClientAccountRoleConfiguration"
      WHERE ("firmId","clientId",id)=(NEW."firmId",NEW."clientId",NEW."configurationId");
    IF NOT FOUND OR proposal."actorId"=NEW."actorId" THEN
      RAISE EXCEPTION 'Exact account-role proposal and independent reviewer required' USING ERRCODE='23514';
    END IF;
  ELSE
    proposal."chartVersionId":=NEW."chartVersionId";
    proposal."chartPublicationDigest":=NEW."chartPublicationDigest";
    proposal."accountId":=NEW."accountId";
    proposal.role:=NEW.role;
    proposal."effectiveFrom":=NEW."effectiveFrom";
    proposal."effectiveTo":=NEW."effectiveTo";
  END IF;

  -- Read exact publication and account identity, never an apparent match from another chart.
  -- No replacement/retired chart data, periods, control account assumptions or ledger side effects.
  SELECT a."accountType" INTO active_account_type
    FROM public."ClientLedgerChart" c JOIN public."ClientLedgerAccount" a
      ON (a."firmId",a."clientId",a."chartId")=(c."firmId",c."clientId",c.id)
    WHERE (c."firmId",c."clientId",c.id)=(NEW."firmId",NEW."clientId",proposal."chartVersionId")
      AND a.id=proposal."accountId" AND c.status='APPROVED' AND a.status='ACTIVE' AND a."isPosting"
      AND c."publishedByUserId" IS NOT NULL AND c."publishedByUserId"<>c."createdByUserId"
      AND c."publishedAt" IS NOT NULL AND c."publishedAt"<=at_time
      AND c."publicationDigest"=proposal."chartPublicationDigest"
      AND proposal."effectiveFrom">=c."effectiveFrom"
      AND (c."effectiveTo" IS NULL OR proposal."effectiveTo"<=c."effectiveTo");
  IF NOT FOUND OR NOT (CASE proposal.role
    WHEN 'AR' THEN active_account_type='ASSET'
    WHEN 'AP' THEN active_account_type='LIABILITY'
    WHEN 'TAX_RECOVERABLE' THEN active_account_type='ASSET'
    WHEN 'TAX_PAYABLE' THEN active_account_type='LIABILITY'
    WHEN 'REVENUE' THEN active_account_type='INCOME'
    WHEN 'PURCHASE_EXPENSE' THEN active_account_type='EXPENSE'
    WHEN 'PURCHASE_ASSET' THEN active_account_type='ASSET'
    WHEN 'RETAINED_EARNINGS' THEN active_account_type='EQUITY'
    WHEN 'ROUNDING' THEN active_account_type IN ('INCOME','EXPENSE')
    WHEN 'FX' THEN active_account_type IN ('INCOME','EXPENSE')
    ELSE FALSE END) THEN
    RAISE EXCEPTION 'Account role needs a compatible active posting account and approved chart interval' USING ERRCODE='23514';
  END IF;

  IF deciding THEN checking_conflicts:=NEW.decision='APPROVE'; END IF;
  IF checking_conflicts AND EXISTS (
    SELECT FROM public."NativeClientAccountRoleConfiguration" prev
    JOIN public."NativeClientAccountRoleDecision" approval ON (approval."firmId",approval."clientId",approval."configurationId")=(prev."firmId",prev."clientId",prev.id)
    WHERE (prev."firmId",prev."clientId",prev."chartVersionId")=(NEW."firmId",NEW."clientId",proposal."chartVersionId")
      AND approval.decision='APPROVE'
      AND ((deciding AND prev.role=proposal.role) OR
        ((prev.role IN ('AR','AP') OR proposal.role IN ('AR','AP')) AND (prev.role=proposal.role OR prev."accountId"=proposal."accountId")))
      AND (proposal."effectiveTo" IS NULL OR prev."effectiveFrom"<=proposal."effectiveTo")
      AND (prev."effectiveTo" IS NULL OR prev."effectiveTo">=proposal."effectiveFrom")
  ) THEN RAISE EXCEPTION 'Approved account role conflicts with the exact effective interval' USING ERRCODE='23514'; END IF;

  IF proposal.role IN ('AR','AP') AND checking_conflicts THEN
    IF EXISTS (
      SELECT FROM public."NativeOperationalPostedLedgerLine" l
      WHERE (l."firmId",l."clientId",l."accountId")=(NEW."firmId",NEW."clientId",proposal."accountId")
        AND l."postingDate">=proposal."effectiveFrom" AND (proposal."effectiveTo" IS NULL OR l."postingDate"<=proposal."effectiveTo")
    ) OR EXISTS (
      SELECT FROM public."NativeOperationalOpeningBalance" o
      CROSS JOIN LATERAL jsonb_array_elements(o.lines) l(value)
      WHERE (o."firmId",o."clientId")=(NEW."firmId",NEW."clientId")
        AND (l.value->>'accountId')::uuid=proposal."accountId"
        AND (l.value->>'debit')::numeric<>(l.value->>'credit')::numeric
    ) THEN RAISE EXCEPTION 'Existing posted or opening activity needs a reviewed subledger cutover' USING ERRCODE='23514'; END IF;
  END IF;
  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;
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

  IF EXISTS (SELECT FROM jsonb_array_elements(line_data) l(value)
    WHERE public.native_operational_control_account(p_firm_id,p_client_id,chart.id,(l.value->>'accountId')::uuid,current_date_of_posting)) THEN
    RETURN NULL;
  END IF;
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

-- These secondary guards run after the existing authority and content normalization guards.
-- All writers have already acquired the common Client lock.
CREATE FUNCTION native_control_guard_draft_line() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE d public."NativeOperationalJournalDraft"%ROWTYPE;
BEGIN
 SELECT * INTO d FROM public."NativeOperationalJournalDraft" WHERE
 ("firmId","clientId",id,"chartVersionId")=(NEW."firmId",NEW."clientId",NEW."journalId",NEW."chartVersionId");
 IF FOUND AND public.native_operational_control_account(NEW."firmId",NEW."clientId",d."chartVersionId",NEW."accountId",d."postingDate") THEN
  RAISE EXCEPTION 'Generic native journal lines cannot touch effective AR/AP control accounts' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zz_native_control_guard_draft_line BEFORE INSERT ON "NativeOperationalJournalDraftLine"
 FOR EACH ROW EXECUTE FUNCTION native_control_guard_draft_line();

CREATE FUNCTION native_control_guard_journal_edit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.action IN ('EDIT','REWORK') AND EXISTS(
  SELECT FROM jsonb_array_elements(NEW.content->'lines') l(value)
  WHERE public.native_operational_control_account(NEW."firmId",NEW."clientId",NEW."chartVersionId",
    (l.value->>'accountId')::uuid,(NEW.content->>'postingDate')::date)
 ) THEN RAISE EXCEPTION 'Generic invoice control lines require a separately verified workflow' USING ERRCODE='23514'; END IF;
 -- SUBMIT/POST revalidate the current role predicate via native_operational_journal_preview.
 -- RETURN intentionally remains available to independent reviewers without posting.
 RETURN NEW;
END $$;
CREATE TRIGGER zz_native_control_guard_journal_edit BEFORE INSERT ON "NativeOperationalJournalTransition"
 FOR EACH ROW EXECUTE FUNCTION native_control_guard_journal_edit();

CREATE FUNCTION native_control_guard_opening() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE lines_to_check jsonb; chart_key uuid; opening public."NativeOperationalOpeningBalance"%ROWTYPE;
BEGIN
 IF TG_RELID='public."NativeOperationalOpeningBalance"'::regclass THEN
  lines_to_check:=NEW.lines; chart_key:=NEW."chartVersionId";
 ELSE
  SELECT * INTO opening FROM public."NativeOperationalOpeningBalance" WHERE ("firmId","clientId",id)=
    (NEW."firmId",NEW."clientId",NEW."openingId");
  lines_to_check:=opening.lines; chart_key:=opening."chartVersionId";
 END IF;
 -- A first opening carries into future intervals. No opening item reconciliation exists yet.
 IF EXISTS (
  SELECT FROM jsonb_array_elements(lines_to_check) l(value)
  JOIN public."NativeClientAccountRoleConfiguration" r ON (r."firmId",r."clientId",r."chartVersionId",r."accountId")=
   (NEW."firmId",NEW."clientId",chart_key,(l.value->>'accountId')::uuid)
  JOIN public."NativeClientAccountRoleDecision" d ON (d."firmId",d."clientId",d."configurationId")=(r."firmId",r."clientId",r.id)
  WHERE r.role IN ('AR','AP') AND d.decision='APPROVE' AND (l.value->>'debit')::numeric<>(l.value->>'credit')::numeric
 ) THEN RAISE EXCEPTION 'AR/AP openings require retained reconciled subledger detail' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zz_native_control_guard_opening BEFORE INSERT ON "NativeOperationalOpeningBalance"
 FOR EACH ROW EXECUTE FUNCTION native_control_guard_opening();
CREATE TRIGGER zz_native_control_guard_opening BEFORE INSERT ON "NativeOperationalOpeningApproval"
 FOR EACH ROW EXECUTE FUNCTION native_control_guard_opening();
COMMIT;
