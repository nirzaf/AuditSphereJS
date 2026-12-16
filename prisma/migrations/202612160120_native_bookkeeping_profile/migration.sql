BEGIN;

ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE'
));

ALTER TABLE "AccountingProfileRevision" DROP CONSTRAINT "AccountingProfileRevision_sourceMode_check";
ALTER TABLE "AccountingProfileRevision"
  ADD COLUMN "nativeAcceptanceDecisionId" uuid,
  ADD COLUMN "nativeAuthorityEngagementId" uuid,
  ADD COLUMN "nativeActorEpoch" bigint,
  ADD CONSTRAINT "AccountingProfileRevision_native_mandate_fkey"
    FOREIGN KEY ("firmId","clientId","nativeAcceptanceDecisionId")
    REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  ADD CONSTRAINT "AccountingProfileRevision_native_seat_fkey"
    FOREIGN KEY ("firmId","clientId","nativeAuthorityEngagementId")
    REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_profile_source_mode_scope CHECK (
    ("sourceMode"='EXTERNAL_SOURCE' AND "nativeAcceptanceDecisionId" IS NULL
      AND "nativeAuthorityEngagementId" IS NULL AND "nativeActorEpoch" IS NULL)
    OR ("sourceMode"='NATIVE_BOOKKEEPING' AND revision=1 AND "nativeAcceptanceDecisionId" IS NOT NULL
      AND "nativeAuthorityEngagementId" IS NOT NULL AND "nativeActorEpoch" IS NOT NULL AND "nativeActorEpoch">=0)
  );

-- This private barrier records occupied *scopes* only. Existing reporting periods keep their exact
-- history and become external-period occupants; no mandate/profile is inferred or backfilled.
-- Do not grant application roles any table access or trigger function EXECUTE on this registry.
LOCK TABLE "ClientReportingPeriod" IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE "AccountingProfileModeClaim" (
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, mode text NOT NULL,
  PRIMARY KEY ("firmId","clientId"),
  CHECK (mode IN ('EXTERNAL_PERIOD','NATIVE_PROFILE')),
  FOREIGN KEY ("firmId","clientId") REFERENCES "Client"("firmId",id) ON DELETE RESTRICT
);
REVOKE ALL ON TABLE "AccountingProfileModeClaim" FROM PUBLIC;
INSERT INTO "AccountingProfileModeClaim" ("firmId","clientId",mode)
SELECT DISTINCT "firmId","clientId",'EXTERNAL_PERIOD' FROM "ClientReportingPeriod";

CREATE FUNCTION claim_preperiod_native_profile() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE claim text;
BEGIN
  IF TG_RELID='public."AccountingProfileRevision"'::regclass THEN
    IF NEW."sourceMode"<>'NATIVE_BOOKKEEPING' THEN RETURN NEW; END IF;
    claim:='NATIVE_PROFILE';
  ELSIF TG_RELID='public."ClientReportingPeriod"'::regclass THEN
    claim:='EXTERNAL_PERIOD';
  ELSE
    RAISE EXCEPTION 'Unexpected accounting profile scope' USING ERRCODE='23514';
  END IF;
  INSERT INTO public."AccountingProfileModeClaim" AS current_claim ("firmId","clientId",mode)
    VALUES(NEW."firmId",NEW."clientId",claim)
  ON CONFLICT ("firmId","clientId") DO UPDATE SET mode=EXCLUDED.mode
    WHERE current_claim.mode=EXCLUDED.mode AND EXCLUDED.mode='EXTERNAL_PERIOD';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Native profile must remain isolated from existing external reporting periods' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION claim_preperiod_native_profile() FROM PUBLIC;
-- AFTER INSERT avoids claim writes for rows skipped through ON CONFLICT DO NOTHING.
CREATE TRIGGER accounting_profile_native_mode_claim AFTER INSERT ON "AccountingProfileRevision"
  FOR EACH ROW EXECUTE FUNCTION claim_preperiod_native_profile();
CREATE TRIGGER client_period_external_mode_claim AFTER INSERT ON "ClientReportingPeriod"
  FOR EACH ROW EXECUTE FUNCTION claim_preperiod_native_profile();

CREATE INDEX client_latest_bookkeeping_acceptance_idx ON "ClientAcceptanceDecision"
  ("firmId","clientId",generation DESC,"decidedAt" DESC NULLS LAST,id DESC)
  WHERE "engagementId" IS NULL AND "serviceRoute"='BOOKKEEPING';

CREATE OR REPLACE FUNCTION check_accounting_profile_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE prior public."AccountingProfileRevision"%ROWTYPE; latest public."ClientAcceptanceDecision"%ROWTYPE;
  permission text; at_time timestamptz; current_generation bigint;
BEGIN
  PERFORM 1 FROM public."Client" WHERE id = NEW."clientId" AND "firmId" = NEW."firmId" FOR UPDATE;
  SELECT * INTO prior FROM public."AccountingProfileRevision"
    WHERE "firmId"=NEW."firmId" AND "clientId"=NEW."clientId" ORDER BY revision DESC LIMIT 1;
  IF NEW.revision<>coalesce(prior.revision,0)+1 OR NEW."profileId"<>prior."profileId" THEN
    RAISE EXCEPTION 'Invalid accounting profile predecessor';
  END IF;
  IF prior.revision IS NOT NULL THEN
    IF (NEW.jurisdiction,NEW.currency,NEW."fiscalMonth",NEW."fiscalDay") IS DISTINCT FROM
       (prior.jurisdiction,prior.currency,prior."fiscalMonth",prior."fiscalDay") AND coalesce(btrim(NEW.reason),'')='' THEN
      RAISE EXCEPTION 'Accounting basis change requires a reason';
    END IF;
    IF (NEW.jurisdiction,NEW.currency,NEW."fiscalMonth",NEW."fiscalDay",NEW."sourceSystem",NEW."sourceIdentifier",NEW."sourceMode") IS DISTINCT FROM
       (prior.jurisdiction,prior.currency,prior."fiscalMonth",prior."fiscalDay",prior."sourceSystem",prior."sourceIdentifier",prior."sourceMode")
       AND EXISTS (SELECT FROM public."ClientReportingPeriod" WHERE "firmId"=NEW."firmId" AND "clientId"=NEW."clientId") THEN
      RAISE EXCEPTION 'Accounting book requires reviewed cutover';
    END IF;
    IF prior."sourceMode"='NATIVE_BOOKKEEPING' OR NEW."sourceMode"='NATIVE_BOOKKEEPING' THEN
      RAISE EXCEPTION 'Native bookkeeping only supports a new first profile with no cutover' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW."sourceMode"<>'NATIVE_BOOKKEEPING' THEN RETURN NEW; END IF;

  -- The current professional acceptance writer serializes on this same Client row.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Native bookkeeping activation must read a fresh acceptance basis' USING ERRCODE='23514';
  END IF;
  SELECT "inputGeneration" INTO current_generation FROM public."Client"
    WHERE id=NEW."clientId" AND "firmId"=NEW."firmId" AND status='ACTIVE';
  IF NOT FOUND OR EXISTS (SELECT FROM public."ClientReportingPeriod" WHERE "firmId"=NEW."firmId" AND "clientId"=NEW."clientId") THEN
    RAISE EXCEPTION 'Native bookkeeping needs an active client without reporting periods' USING ERRCODE='23514';
  END IF;
  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
    WHERE u.id=NEW."actorId" AND u.active AND u.role IN ('REVIEWER','APPROVER') AND m.role=u.role
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."nativeAuthorityEngagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Native bookkeeping needs the exact active internal reviewer seat' USING ERRCODE='23514';
  END IF;
  IF NEW."nativeActorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Native bookkeeping profile belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE','NATIVE_BOOKKEEPING_PROFILE'] LOOP
    PERFORM id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
      AND g.capability=permission AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL)
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
    ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Native bookkeeping needs separate current client-wide authority' USING ERRCODE='23514';
    END IF;
  END LOOP;
  SELECT * INTO latest FROM public."ClientAcceptanceDecision"
    WHERE "firmId"=NEW."firmId" AND "clientId"=NEW."clientId" AND "engagementId" IS NULL AND "serviceRoute"='BOOKKEEPING'
    ORDER BY generation DESC,"decidedAt" DESC NULLS LAST,id DESC LIMIT 1;
  IF NOT FOUND OR latest.id IS DISTINCT FROM NEW."nativeAcceptanceDecisionId" OR latest."opportunityId" IS NOT NULL
    OR latest.generation IS DISTINCT FROM current_generation OR latest.decision<>'Accepted' OR coalesce(latest.conditions,'')<>'' OR latest."decidedByUserId" IS NULL
    OR latest."decidedAt" IS NULL OR latest."decidedAt">at_time OR latest."evaluationSnapshotDigest" !~ '^[a-f0-9]{64}$'
    OR btrim(latest."evaluationTemplateVersion") IN ('','NONE') THEN
    RAISE EXCEPTION 'Native bookkeeping needs current unconditional client-wide BOOKKEEPING acceptance evidence' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
COMMIT;
