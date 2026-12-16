BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT'
));

CREATE TABLE "NativeOperationalJournalDraft" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "periodId" uuid NOT NULL, "nativeProfileId" uuid NOT NULL,
  "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1), "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "chartVersionId" uuid NOT NULL, "chartPublicationDigest" char(64) NOT NULL CHECK ("chartPublicationDigest" ~ '^[a-f0-9]{64}$'),
  "journalNumber" varchar(100) NOT NULL CHECK ("journalNumber" ~ '[^[:space:]]' AND "journalNumber" !~ '^[[:space:]]|[[:space:]]$'),
  description varchar(1000) NOT NULL CHECK (description ~ '[^[:space:]]' AND description !~ '^[[:space:]]|[[:space:]]$'),
  "postingDate" date NOT NULL CHECK (isfinite("postingDate")),
  currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
  "lineCount" integer NOT NULL CHECK ("lineCount" BETWEEN 2 AND 100),
  status varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status='DRAFT'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision=1),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Integrity-only transaction seal; this is not an identifier for client-visible evidence.
  "creationXid" xid8 NOT NULL DEFAULT pg_current_xact_id(),
  CONSTRAINT native_manual_journal_chart_scope_key UNIQUE ("firmId","clientId",id,"chartVersionId"),
  CONSTRAINT native_manual_journal_number_key UNIQUE ("firmId","clientId","periodId","journalNumber"),
  CONSTRAINT native_manual_journal_period_fk FOREIGN KEY ("firmId","clientId","periodId")
    REFERENCES "NativeBookkeepingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_manual_journal_profile_fk FOREIGN KEY ("firmId","clientId","nativeProfileId","profileRevision")
    REFERENCES "AccountingProfileRevision"("firmId","clientId","profileId",revision) ON DELETE RESTRICT,
  CONSTRAINT native_manual_journal_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId")
    REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_manual_journal_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
    REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_manual_journal_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT,
  CONSTRAINT native_manual_journal_chart_fk FOREIGN KEY ("firmId","clientId","chartVersionId")
    REFERENCES "ClientLedgerChart"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE INDEX native_manual_journal_history_idx ON "NativeOperationalJournalDraft" ("firmId","clientId","createdAt" DESC,id DESC);
CREATE TABLE "NativeOperationalJournalDraftLine" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "journalId" uuid NOT NULL, "chartVersionId" uuid NOT NULL, "accountId" uuid NOT NULL,
  "lineNumber" integer NOT NULL CHECK ("lineNumber" BETWEEN 1 AND 100),
  "accountCode" varchar(100) NOT NULL CHECK ("accountCode" ~ '[^[:space:]]'),
  "accountName" varchar(200) NOT NULL CHECK ("accountName" ~ '[^[:space:]]'),
  description varchar(1000) NOT NULL CHECK (description !~ '^[[:space:]]|[[:space:]]$'),
  -- Do not cast to numeric(19,6), which silently rounds invalid input before constraints see it.
  debit numeric NOT NULL CHECK (scale(debit)<=6 AND debit BETWEEN 0 AND 9999999999999.999999),
  credit numeric NOT NULL CHECK (scale(credit)<=6 AND credit BETWEEN 0 AND 9999999999999.999999),
  CHECK ((debit>0)<>(credit>0)),
  CONSTRAINT native_manual_journal_line_number_key UNIQUE ("firmId","clientId","journalId","lineNumber"),
  CONSTRAINT native_manual_journal_line_journal_fk FOREIGN KEY ("firmId","clientId","journalId","chartVersionId")
    REFERENCES "NativeOperationalJournalDraft"("firmId","clientId",id,"chartVersionId") ON DELETE RESTRICT,
  CONSTRAINT native_manual_journal_line_account_fk FOREIGN KEY ("firmId","clientId","chartVersionId","accountId")
    REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT
);

CREATE FUNCTION check_native_operational_journal_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint; chart_count integer;
  newest public."ClientAcceptanceDecision"%ROWTYPE; profile_currency varchar(3);
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Operational journal draft writes must read a fresh client-wide acceptance basis' USING ERRCODE='23514';
  END IF;
  -- Serialize with exact mandate/profile and chart publication writers for this Client.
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
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current operational journal draft staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Operational journal draft command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE','NATIVE_OPERATIONAL_JOURNAL_DRAFT'] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
      AND g.capability=permission AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL)
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
    ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'Separate current client-wide operational journal draft authority required' USING ERRCODE='23514'; END IF;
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


  PERFORM 1 FROM public."NativeBookkeepingPeriod"
    WHERE ("firmId","clientId",id,"nativeProfileId","profileRevision")=
      (NEW."firmId",NEW."clientId",NEW."periodId",NEW."nativeProfileId",NEW."profileRevision")
      AND status='DRAFT' AND revision=1 AND currency=NEW.currency
      AND NEW."postingDate" BETWEEN "startDate" AND "endDate";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Draft requires exact open functional-currency native period and posting date' USING ERRCODE='23514';
  END IF;
  SELECT count(*)::integer INTO chart_count FROM (
    SELECT 1 FROM public."ClientLedgerChart" WHERE ("firmId","clientId")=(NEW."firmId",NEW."clientId")
      AND status='APPROVED' AND "effectiveFrom"<=NEW."postingDate"
      AND ("effectiveTo" IS NULL OR "effectiveTo">=NEW."postingDate") LIMIT 2
  ) charts;
  IF chart_count<>1 OR NOT EXISTS (
    SELECT FROM public."ClientLedgerChart" WHERE ("firmId","clientId",id)=(NEW."firmId",NEW."clientId",NEW."chartVersionId")
      AND status='APPROVED' AND "effectiveFrom"<=NEW."postingDate" AND ("effectiveTo" IS NULL OR "effectiveTo">=NEW."postingDate")
      AND "publicationDigest"=NEW."chartPublicationDigest" AND "publishedAt"<=at_time AND "publishedByUserId"<>"createdByUserId"
  ) THEN
    RAISE EXCEPTION 'Exactly one independently approved chart version must cover the draft posting date' USING ERRCODE='23514';
  END IF;
  NEW."creationXid":=pg_current_xact_id();
  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;

CREATE FUNCTION check_native_operational_journal_line() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public."NativeOperationalJournalDraft"
    WHERE ("firmId","clientId",id,"chartVersionId")=(NEW."firmId",NEW."clientId",NEW."journalId",NEW."chartVersionId")
    AND "creationXid"=pg_current_xact_id() AND NEW."lineNumber"<="lineCount")
  THEN RAISE EXCEPTION 'Draft lines can only be collected in the original transaction' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (SELECT FROM public."ClientLedgerAccount"
    WHERE ("firmId","clientId","chartId",id)=(NEW."firmId",NEW."clientId",NEW."chartVersionId",NEW."accountId")
      AND status='ACTIVE' AND "isPosting" AND "accountCode" COLLATE "C"=NEW."accountCode" COLLATE "C"
      AND "accountName" COLLATE "C"=NEW."accountName" COLLATE "C")
  THEN RAISE EXCEPTION 'Exact active posting account and retained identity required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION verify_native_operational_journal_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE n integer; d numeric; c numeric;
BEGIN
  SELECT count(*)::integer,sum(debit),sum(credit) INTO n,d,c FROM public."NativeOperationalJournalDraftLine"
    WHERE ("firmId","clientId","journalId")=(NEW."firmId",NEW."clientId",NEW.id);
  -- Unique lineNumber within 1..lineCount plus matching cardinality proves continuous sequence.
  IF n<>NEW."lineCount" OR d IS NULL OR c IS NULL OR d<=0 OR d<>c THEN
    RAISE EXCEPTION 'Draft requires its complete and exactly balanced journal lines' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER native_manual_journal_verify BEFORE INSERT ON "NativeOperationalJournalDraft"
  FOR EACH ROW EXECUTE FUNCTION check_native_operational_journal_draft();
CREATE TRIGGER native_manual_journal_line_verify BEFORE INSERT ON "NativeOperationalJournalDraftLine"
  FOR EACH ROW EXECUTE FUNCTION check_native_operational_journal_line();
CREATE CONSTRAINT TRIGGER native_manual_journal_balanced AFTER INSERT ON "NativeOperationalJournalDraft"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_native_operational_journal_draft();
CREATE TRIGGER native_manual_journal_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalJournalDraft"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_manual_journal_line_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalJournalDraftLine"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
