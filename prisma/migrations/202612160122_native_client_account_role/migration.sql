BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW'
));

CREATE TABLE "NativeClientAccountRoleConfiguration" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
  "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$'),
  "chartVersionId" uuid NOT NULL,
  "chartPublicationDigest" char(64) NOT NULL CHECK ("chartPublicationDigest" ~ '^[a-f0-9]{64}$'),
  "accountId" uuid NOT NULL,
  role varchar(25) NOT NULL CHECK (role IN ('TAX_RECOVERABLE','TAX_PAYABLE','REVENUE','PURCHASE_EXPENSE','PURCHASE_ASSET','RETAINED_EARNINGS','ROUNDING','FX')),
  "effectiveFrom" date NOT NULL, "effectiveTo" date,
  CHECK (isfinite("effectiveFrom") AND "effectiveFrom">DATE '0001-01-01' AND "effectiveFrom"<=DATE '9999-12-31'
    AND ("effectiveTo" IS NULL OR (isfinite("effectiveTo") AND "effectiveTo">="effectiveFrom" AND "effectiveTo"<=DATE '9999-12-31'))),
  CONSTRAINT native_account_role_scope_key UNIQUE ("firmId","clientId",id),
  CONSTRAINT native_account_role_chart_fk FOREIGN KEY ("firmId","clientId","chartVersionId")
    REFERENCES "ClientLedgerChart"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_account_fk FOREIGN KEY ("firmId","clientId","chartVersionId","accountId")
    REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_proposal_profile_fk FOREIGN KEY ("firmId","clientId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId",revision) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_proposal_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_proposal_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_proposal_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);

CREATE TABLE "NativeClientAccountRoleDecision" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
  "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$'),
  "configurationId" uuid NOT NULL,
  decision varchar(20) NOT NULL CHECK (decision IN ('APPROVE','REJECT')),
  CONSTRAINT native_account_role_one_decision_key UNIQUE ("firmId","clientId","configurationId"),
  CONSTRAINT native_account_role_decision_configuration_fk FOREIGN KEY ("firmId","clientId","configurationId")
    REFERENCES "NativeClientAccountRoleConfiguration"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_decision_profile_fk FOREIGN KEY ("firmId","clientId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId",revision) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_decision_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_decision_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_account_role_decision_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);
CREATE INDEX native_account_role_history_idx ON "NativeClientAccountRoleConfiguration" ("firmId","clientId","createdAt" DESC,id DESC);
CREATE INDEX native_account_role_interval_idx ON "NativeClientAccountRoleConfiguration" ("firmId","clientId","chartVersionId",role,"effectiveFrom","effectiveTo");

CREATE FUNCTION check_native_client_account_role() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint;
  newest public."ClientAcceptanceDecision"%ROWTYPE; profile_currency varchar(3);
  deciding boolean:=TG_RELID='public."NativeClientAccountRoleDecision"'::regclass;
  proposal public."NativeClientAccountRoleConfiguration"%ROWTYPE;
  active_account_type text;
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
  IF deciding THEN
    IF NEW.decision='APPROVE' AND EXISTS (
      SELECT FROM public."NativeClientAccountRoleConfiguration" prev
      JOIN public."NativeClientAccountRoleDecision" dec ON ("dec"."firmId","dec"."clientId","dec"."configurationId")=(prev."firmId",prev."clientId",prev.id)
      WHERE (prev."firmId",prev."clientId",prev."chartVersionId",prev.role)=(NEW."firmId",NEW."clientId",proposal."chartVersionId",proposal.role)
        AND dec.decision='APPROVE'
        AND (proposal."effectiveTo" IS NULL OR prev."effectiveFrom"<=proposal."effectiveTo")
        AND (prev."effectiveTo" IS NULL OR prev."effectiveTo">=proposal."effectiveFrom")
    ) THEN
      RAISE EXCEPTION 'Existing approved account role overlaps the interval' USING ERRCODE='23514';
    END IF;
  END IF;
  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;
CREATE TRIGGER native_account_role_proposal_verify BEFORE INSERT ON "NativeClientAccountRoleConfiguration"
  FOR EACH ROW EXECUTE FUNCTION check_native_client_account_role();
CREATE TRIGGER native_account_role_decision_verify BEFORE INSERT ON "NativeClientAccountRoleDecision"
  FOR EACH ROW EXECUTE FUNCTION check_native_client_account_role();
CREATE TRIGGER native_account_role_proposal_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeClientAccountRoleConfiguration"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_account_role_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeClientAccountRoleDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
