BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE'
));

-- Isolated native period identity: no generic ClientReportingPeriod row is produced, so all
-- existing reporting fund/book, external TB/GL intake and period workflow remain unchanged.
ALTER TABLE "AccountingProfileRevision" ADD CONSTRAINT native_period_profile_identity_key
  UNIQUE ("firmId","clientId","profileId",revision);
CREATE TABLE "NativeBookkeepingPeriod" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "nativeProfileId" uuid NOT NULL,
  "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1), "mandateId" uuid NOT NULL,
  "authorityEngagementId" uuid NOT NULL, "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "periodCode" varchar(50) NOT NULL CHECK ("periodCode" ~ '[^[:space:]]' AND "periodCode" !~ '^[[:space:]]|[[:space:]]$'),
  basis varchar(50) NOT NULL CHECK (basis ~ '[^[:space:]]' AND basis !~ '^[[:space:]]|[[:space:]]$'),
  currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
  "startDate" date NOT NULL, "endDate" date NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status='DRAFT'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision=1),
  "priorPeriodId" uuid CHECK ("priorPeriodId" IS NULL),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (isfinite("startDate") AND isfinite("endDate") AND "startDate">=DATE '0001-01-01' AND "endDate"<=DATE '9999-12-31' AND "startDate"<="endDate"),
  CONSTRAINT native_bookkeeping_period_scope_key UNIQUE ("firmId","clientId",id),
  CONSTRAINT native_bookkeeping_period_one_client_key UNIQUE ("firmId","clientId"),
  CONSTRAINT native_bookkeeping_period_profile_fk FOREIGN KEY ("firmId","clientId","nativeProfileId","profileRevision")
    REFERENCES "AccountingProfileRevision"("firmId","clientId","profileId",revision) ON DELETE RESTRICT,
  CONSTRAINT native_bookkeeping_period_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId")
    REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_bookkeeping_period_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
    REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_bookkeeping_period_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);

CREATE FUNCTION check_native_bookkeeping_period() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint;
  newest public."ClientAcceptanceDecision"%ROWTYPE; profile_currency varchar(3);
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Native period writes must read a fresh client-wide acceptance basis' USING ERRCODE='23514';
  END IF;
  -- Serialize the first period with current mandate/profile writers for this Client.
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
      AND u.role IN ('REVIEWER','APPROVER')
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."authorityEngagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current native period staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Native period command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE','NATIVE_PERIOD_MANAGE'] LOOP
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

  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;
CREATE TRIGGER native_bookkeeping_period_verify BEFORE INSERT ON "NativeBookkeepingPeriod"
  FOR EACH ROW EXECUTE FUNCTION check_native_bookkeeping_period();
CREATE TRIGGER native_bookkeeping_period_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeBookkeepingPeriod"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
