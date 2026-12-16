BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW'
));
CREATE TABLE "NativeBookkeepingCounterparty" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
  "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0), "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "legalName" varchar(300) NOT NULL CHECK ("legalName" ~ '[^[:space:]]'),
  "normalizedLegalName" varchar(300) COLLATE "C" NOT NULL CHECK ("normalizedLegalName" ~ '[^[:space:]]'),
  "displayName" varchar(300) NOT NULL CHECK ("displayName" ~ '[^[:space:]]'),
  role varchar(20) NOT NULL CHECK (role IN ('CUSTOMER','SUPPLIER','BOTH')),
  address varchar(2000) NOT NULL, country varchar(2) NOT NULL CHECK (country COLLATE "C" ~ '^[A-Z]{2}$'),
  "taxIdentifier" varchar(200) NOT NULL, "contactDetails" varchar(1000) NOT NULL, "paymentTerms" varchar(500) NOT NULL,
  "defaultCurrency" varchar(3) NOT NULL CHECK ("defaultCurrency"='' OR "defaultCurrency" COLLATE "C" ~ '^[A-Z]{3}$'),
  "externalSystem" varchar(100) NOT NULL, "externalReference" varchar(200) NOT NULL,
  "normalizedExternalSystem" text, "normalizedExternalReference" text, "normalizedExternalIdentity" char(64),
  CONSTRAINT native_party_scope_key UNIQUE ("firmId","clientId",id),
  CONSTRAINT native_party_legal_country_key UNIQUE ("firmId","clientId","normalizedLegalName",country),
  CONSTRAINT native_party_external_key UNIQUE ("firmId","clientId","normalizedExternalIdentity"),
  CONSTRAINT native_party_external_shape CHECK (
    ("externalSystem"='' AND "externalReference"='' AND "normalizedExternalSystem" IS NULL
      AND "normalizedExternalReference" IS NULL AND "normalizedExternalIdentity" IS NULL)
    OR ("externalSystem" ~ '[^[:space:]]' AND "externalReference" ~ '[^[:space:]]'
      AND "normalizedExternalSystem" IS NOT NULL AND "normalizedExternalSystem" ~ '[^[:space:]]'
      AND "normalizedExternalReference" IS NOT NULL AND "normalizedExternalReference" ~ '[^[:space:]]'
      AND "normalizedExternalIdentity" IS NOT NULL AND "normalizedExternalIdentity" ~ '^[a-f0-9]{64}$')
  ),
  CONSTRAINT native_party_profile_fk FOREIGN KEY ("firmId","clientId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId",revision) ON DELETE RESTRICT,
  CONSTRAINT native_party_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_party_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_party_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);
CREATE TABLE "NativeCounterpartyAmendment" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
  "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0), "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "counterpartyId" uuid NOT NULL, revision bigint NOT NULL CHECK (revision>=2),
  "displayName" varchar(300) NOT NULL CHECK ("displayName" ~ '[^[:space:]]'),
  address varchar(2000) NOT NULL, "taxIdentifier" varchar(200) NOT NULL,
  "contactDetails" varchar(1000) NOT NULL, "paymentTerms" varchar(500) NOT NULL,
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]'),
  CONSTRAINT native_party_proposal_scope_key UNIQUE ("firmId","clientId","counterpartyId",id,revision),
  CONSTRAINT native_party_proposal_party_fk FOREIGN KEY ("firmId","clientId","counterpartyId") REFERENCES "NativeBookkeepingCounterparty"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_party_proposal_profile_fk FOREIGN KEY ("firmId","clientId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId",revision) ON DELETE RESTRICT,
  CONSTRAINT native_party_proposal_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_party_proposal_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_party_proposal_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);
CREATE INDEX native_party_proposal_history_idx ON "NativeCounterpartyAmendment" ("firmId","clientId","counterpartyId",revision DESC,id DESC);

CREATE TABLE "NativeCounterpartyAmendmentDecision" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
  "mandateId" uuid NOT NULL, "authorityEngagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0), "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "counterpartyId" uuid NOT NULL, "amendmentId" uuid NOT NULL, revision bigint NOT NULL CHECK (revision>=2),
  decision varchar(20) NOT NULL CHECK (decision IN ('APPROVE','REJECT')),
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]'),
  CONSTRAINT native_party_decision_one_proposal_key UNIQUE ("firmId","clientId","counterpartyId","amendmentId",revision),
  CONSTRAINT native_party_decision_proposal_fk FOREIGN KEY ("firmId","clientId","counterpartyId","amendmentId",revision)
    REFERENCES "NativeCounterpartyAmendment"("firmId","clientId","counterpartyId",id,revision) ON DELETE RESTRICT,
  CONSTRAINT native_party_decision_profile_fk FOREIGN KEY ("firmId","clientId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId",revision) ON DELETE RESTRICT,
  CONSTRAINT native_party_decision_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_party_decision_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_party_decision_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX native_party_one_effective_revision ON "NativeCounterpartyAmendmentDecision" ("firmId","clientId","counterpartyId",revision) WHERE decision='APPROVE';

CREATE FUNCTION check_native_bookkeeping_counterparty() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint; effective_revision bigint; proposer uuid;
  newest public."ClientAcceptanceDecision"%ROWTYPE; profile_currency varchar(3);
  creating boolean:=TG_RELID='public."NativeBookkeepingCounterparty"'::regclass;
  deciding boolean:=TG_RELID='public."NativeCounterpartyAmendmentDecision"'::regclass;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Counterparty writes must read a fresh client-wide acceptance basis' USING ERRCODE='23514';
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
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current counterparty staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Counterparty command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE',CASE WHEN deciding THEN 'COUNTERPARTY_REVIEW' ELSE 'COUNTERPARTY_MANAGE' END] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
      AND g.capability=permission AND g."engagementId" IS NULL AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL)
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
    ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'Separate current client-wide counterparty authority required' USING ERRCODE='23514'; END IF;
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

  IF creating THEN
    -- Explicit PostgreSQL Unicode casing and NFKC; exact comparison is bytewise, never locale-folded. If
    -- deployment lacks this collation or the submitted canonical bytes disagree, refuse, not an ASCII fallback.
    IF to_regcollation('pg_catalog."pg_unicode_fast"') IS NULL THEN
      RAISE EXCEPTION 'Unicode normalization evidence unavailable' USING ERRCODE='23514';
    END IF;
    IF NEW."normalizedLegalName" COLLATE "C" IS DISTINCT FROM
       upper(normalize(NEW."legalName",NFKC) COLLATE pg_catalog."pg_unicode_fast") COLLATE "C"
      OR NEW."legalName" ~ '^[[:space:]]|[[:space:]]$'
      OR (NEW."defaultCurrency"<>'' AND NEW."defaultCurrency"<>profile_currency)
      OR NEW."externalSystem" ~ '^[[:space:]]|[[:space:]]$' OR NEW."externalReference" ~ '^[[:space:]]|[[:space:]]$' THEN
      RAISE EXCEPTION 'Exact bounded legal identity and native functional currency required' USING ERRCODE='23514';
    END IF;
    IF NEW."externalSystem"<>'' AND NEW."externalReference"<>'' THEN
      IF NEW."normalizedExternalSystem" COLLATE "C" IS DISTINCT FROM upper(normalize(NEW."externalSystem",NFKC) COLLATE pg_catalog."pg_unicode_fast") COLLATE "C"
        OR NEW."normalizedExternalReference" COLLATE "C" IS DISTINCT FROM upper(normalize(NEW."externalReference",NFKC) COLLATE pg_catalog."pg_unicode_fast") COLLATE "C" THEN
        RAISE EXCEPTION 'Exact external counterparty label pair required' USING ERRCODE='23514';
      END IF;
      IF NEW."normalizedExternalIdentity" IS NOT NULL THEN
        RAISE EXCEPTION 'External label digest is database derived' USING ERRCODE='23514';
      END IF;
      NEW."normalizedExternalIdentity":=encode(sha256(
        int4send(octet_length(convert_to(NEW."normalizedExternalSystem",'UTF8'))) || convert_to(NEW."normalizedExternalSystem",'UTF8')
        || int4send(octet_length(convert_to(NEW."normalizedExternalReference",'UTF8'))) || convert_to(NEW."normalizedExternalReference",'UTF8')
      ),'hex');
    END IF;
  ELSE
    SELECT coalesce(max(revision),1) INTO effective_revision FROM public."NativeCounterpartyAmendmentDecision"
      WHERE ("firmId","clientId","counterpartyId")=(NEW."firmId",NEW."clientId",NEW."counterpartyId") AND decision='APPROVE';
    IF deciding THEN
      SELECT "actorId" INTO proposer FROM public."NativeCounterpartyAmendment"
        WHERE ("firmId","clientId","counterpartyId",id,revision)=(NEW."firmId",NEW."clientId",NEW."counterpartyId",NEW."amendmentId",NEW.revision);
      IF NOT FOUND OR proposer=NEW."actorId" THEN
        RAISE EXCEPTION 'Exact proposal and independent reviewer required' USING ERRCODE='23514';
      END IF;
      IF NEW.decision='APPROVE' AND NEW.revision-1<>effective_revision THEN
        RAISE EXCEPTION 'Counterparty approval supersedes a stale effective revision' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.revision-1<>effective_revision THEN
      RAISE EXCEPTION 'Counterparty proposal is based on a stale effective revision' USING ERRCODE='23514';
    END IF;
    IF NEW.reason ~ '^[[:space:]]|[[:space:]]$' THEN
      RAISE EXCEPTION 'Counterparty change needs a bounded trimmed reason' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NOT deciding THEN
    IF (
    NEW."displayName" ~ '^[[:space:]]|[[:space:]]$' OR NEW.address ~ '^[[:space:]]|[[:space:]]$'
    OR NEW."taxIdentifier" ~ '^[[:space:]]|[[:space:]]$' OR NEW."contactDetails" ~ '^[[:space:]]|[[:space:]]$'
    OR NEW."paymentTerms" ~ '^[[:space:]]|[[:space:]]$') THEN
      RAISE EXCEPTION 'Counterparty details must retain reviewed trimmed values' USING ERRCODE='23514';
    END IF;
  END IF;
  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;
CREATE TRIGGER native_party_verify BEFORE INSERT ON "NativeBookkeepingCounterparty"
  FOR EACH ROW EXECUTE FUNCTION check_native_bookkeeping_counterparty();
CREATE TRIGGER native_party_proposal_verify BEFORE INSERT ON "NativeCounterpartyAmendment"
  FOR EACH ROW EXECUTE FUNCTION check_native_bookkeeping_counterparty();
CREATE TRIGGER native_party_decision_verify BEFORE INSERT ON "NativeCounterpartyAmendmentDecision"
  FOR EACH ROW EXECUTE FUNCTION check_native_bookkeeping_counterparty();
CREATE TRIGGER native_party_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeBookkeepingCounterparty"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_party_proposal_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeCounterpartyAmendment"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_party_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeCounterpartyAmendmentDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
