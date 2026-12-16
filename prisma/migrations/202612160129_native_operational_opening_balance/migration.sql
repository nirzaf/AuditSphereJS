BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE'
));
CREATE TABLE "NativeOperationalOpeningBalance" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "periodId" uuid NOT NULL,
 "nativeProfileId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
 "periodRevision" bigint NOT NULL CHECK ("periodRevision"=1), "mandateId" uuid NOT NULL,
 "authorityEngagementId" uuid NOT NULL, "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "manifestSha256" char(64) NOT NULL DEFAULT NULL CHECK ("manifestSha256" ~ '^[a-f0-9]{64}$'),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 "chartVersionId" uuid NOT NULL, "chartPublicationDigest" char(64) NOT NULL CHECK ("chartPublicationDigest" ~ '^[a-f0-9]{64}$'),
 "asOfDate" date NOT NULL, currency varchar(3) NOT NULL,
 "evidenceReference" varchar(1000) NOT NULL CHECK ("evidenceReference" ~ '[^[:space:]]' AND "evidenceReference" !~ '^[[:space:]]|[[:space:]]$'),
 "evidenceSha256" char(64) NOT NULL CHECK ("evidenceSha256" ~ '^[a-f0-9]{64}$'),
 lines jsonb NOT NULL CHECK (jsonb_typeof(lines)='array' AND octet_length(lines::text)<=4000000),
 CONSTRAINT native_opening_balance_scope_key UNIQUE ("firmId","clientId","periodId",id),
 CONSTRAINT native_opening_balance_one_period_key UNIQUE ("firmId","clientId","periodId"),
 FOREIGN KEY ("firmId","clientId","chartVersionId") REFERENCES "ClientLedgerChart"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_opening_balance_period_fk FOREIGN KEY ("firmId","clientId","periodId") REFERENCES "NativeBookkeepingPeriod"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_opening_balance_profile_fk FOREIGN KEY ("firmId","clientId","nativeProfileId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId","profileId","revision") ON DELETE RESTRICT,
 CONSTRAINT native_opening_balance_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_opening_balance_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_opening_balance_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT
);

CREATE TABLE "NativeOperationalOpeningApproval" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "periodId" uuid NOT NULL,
 "nativeProfileId" uuid NOT NULL, "profileRevision" bigint NOT NULL CHECK ("profileRevision"=1),
 "periodRevision" bigint NOT NULL CHECK ("periodRevision"=1), "mandateId" uuid NOT NULL,
 "authorityEngagementId" uuid NOT NULL, "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "manifestSha256" char(64) NOT NULL CHECK ("manifestSha256" ~ '^[a-f0-9]{64}$'),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 "openingId" uuid NOT NULL UNIQUE,
 CONSTRAINT native_opening_approval_exact_key UNIQUE ("firmId","clientId","periodId","openingId"),
 FOREIGN KEY ("firmId","clientId","periodId","openingId") REFERENCES "NativeOperationalOpeningBalance"("firmId","clientId","periodId",id) ON DELETE RESTRICT,
 CONSTRAINT native_opening_approval_period_fk FOREIGN KEY ("firmId","clientId","periodId") REFERENCES "NativeBookkeepingPeriod"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_opening_approval_profile_fk FOREIGN KEY ("firmId","clientId","nativeProfileId","profileRevision") REFERENCES "AccountingProfileRevision"("firmId","clientId","profileId","revision") ON DELETE RESTRICT,
 CONSTRAINT native_opening_approval_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId") REFERENCES "ClientAcceptanceDecision"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_opening_approval_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId") REFERENCES "Engagement"("firmId","clientId","id") ON DELETE RESTRICT,
 CONSTRAINT native_opening_approval_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT
);

CREATE FUNCTION check_native_operational_opening() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; current_generation bigint; newest public."ClientAcceptanceDecision"%ROWTYPE;
 profile_currency varchar(3); approving boolean:=TG_RELID='public."NativeOperationalOpeningApproval"'::regclass;
 period public."NativeBookkeepingPeriod"%ROWTYPE; origin public."NativeOperationalOpeningBalance"%ROWTYPE;
 chart_id uuid; chart_digest text; a public."ClientLedgerAccount"%ROWTYPE; row jsonb; code text; prior_code text;
 d numeric(19,6); c numeric(19,6); td numeric:=0; tc numeric:=0; normalized jsonb[]:=ARRAY[]::jsonb[];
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
  IF NOT FOUND OR false THEN
    RAISE EXCEPTION 'Exact native profile and functional currency required' USING ERRCODE='23514';
  END IF;
  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
    WHERE u.id=NEW."actorId" AND u.active AND m.role=u.role
      AND (u.role IN ('REVIEWER','APPROVER') OR (NOT approving AND u.role='PREPARER'))
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."authorityEngagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact current native period staff seat required' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM
    (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=NEW."actorId"),0) THEN
    RAISE EXCEPTION 'Native period command belongs to a stale staff session' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE',CASE WHEN approving THEN 'NATIVE_OPERATIONAL_OPENING_APPROVE' ELSE 'NATIVE_OPERATIONAL_OPENING_PREPARE' END] LOOP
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

 SELECT * INTO period FROM public."NativeBookkeepingPeriod" p WHERE
 (p."firmId",p."clientId",p.id,p."nativeProfileId",p."profileRevision",p.revision,p.currency)=
 (NEW."firmId",NEW."clientId",NEW."periodId",NEW."nativeProfileId",NEW."profileRevision",NEW."periodRevision",profile_currency)
 AND p.status='DRAFT';
 IF NOT FOUND OR EXISTS (SELECT FROM public."NativeOperationalJournalTransition" t WHERE
 (t."firmId",t."clientId")=(NEW."firmId",NEW."clientId") AND t.action='POST') THEN
 RAISE EXCEPTION 'Opening requires the exact first native period before posting' USING ERRCODE='23514'; END IF;
 IF approving THEN
  SELECT * INTO origin FROM public."NativeOperationalOpeningBalance" b WHERE
  (b."firmId",b."clientId",b."periodId",b.id)=(NEW."firmId",NEW."clientId",NEW."periodId",NEW."openingId");
  IF NOT FOUND OR origin."actorId"=NEW."actorId" OR origin."manifestSha256" IS DISTINCT FROM NEW."manifestSha256"
    OR origin."periodRevision"<>NEW."periodRevision" THEN
   RAISE EXCEPTION 'Independent approval requires exact retained opening evidence' USING ERRCODE='23514'; END IF;
  chart_id:=origin."chartVersionId"; chart_digest:=origin."chartPublicationDigest";
 ELSE
  IF NEW."asOfDate"<>period."startDate" OR NEW.currency<>profile_currency OR NEW."manifestSha256" IS NOT NULL
    OR jsonb_typeof(NEW.lines) IS DISTINCT FROM 'array' OR octet_length(NEW.lines::text)>4000000 THEN
   RAISE EXCEPTION 'Exact first-day opening input required' USING ERRCODE='23514'; END IF;
  chart_id:=NEW."chartVersionId"; chart_digest:=NEW."chartPublicationDigest";
 END IF;
 IF 1<>(SELECT count(*) FROM (SELECT FROM public."ClientLedgerChart" WHERE
  ("firmId","clientId")=(NEW."firmId",NEW."clientId") AND status='APPROVED'
  AND "effectiveFrom"<=period."startDate" AND ("effectiveTo" IS NULL OR "effectiveTo">=period."startDate") LIMIT 2) charts)
 OR NOT EXISTS (SELECT FROM public."ClientLedgerChart" WHERE ("firmId","clientId",id,"publicationDigest")=
 (NEW."firmId",NEW."clientId",chart_id,chart_digest) AND status='APPROVED' AND "publishedAt"<=at_time
 AND "effectiveFrom"<=period."startDate" AND ("effectiveTo" IS NULL OR "effectiveTo">=period."startDate")) THEN
 RAISE EXCEPTION 'Exactly one approved opening chart required' USING ERRCODE='23514'; END IF;
 IF NOT approving THEN
  IF jsonb_array_length(NEW.lines) NOT BETWEEN 2 AND 5000 THEN RAISE EXCEPTION 'Opening lines out of bounds' USING ERRCODE='23514'; END IF;
  FOR row IN SELECT value FROM jsonb_array_elements(NEW.lines) ORDER BY (value->>'accountCode') COLLATE "C" LOOP
   IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR NOT (row ?& ARRAY['accountCode','debit','credit'])
     OR row-ARRAY['accountCode','debit','credit']<>'{}'::jsonb OR jsonb_typeof(row->'accountCode') IS DISTINCT FROM 'string'
     OR jsonb_typeof(row->'debit') IS DISTINCT FROM 'string' OR jsonb_typeof(row->'credit') IS DISTINCT FROM 'string'
     OR (row->>'debit') COLLATE "C" !~ '^[0-9]{1,13}([.][0-9]{1,6})?$'
     OR (row->>'credit') COLLATE "C" !~ '^[0-9]{1,13}([.][0-9]{1,6})?$' THEN
    RAISE EXCEPTION 'Exact bounded decimal opening inputs required' USING ERRCODE='23514'; END IF;
   code:=row->>'accountCode';
   IF code COLLATE "C" IS NOT DISTINCT FROM prior_code COLLATE "C" THEN RAISE EXCEPTION 'Duplicate opening account' USING ERRCODE='23514'; END IF;
   prior_code:=code; d:=(row->>'debit')::numeric(19,6); c:=(row->>'credit')::numeric(19,6);
   IF (d>0)=(c>0) THEN RAISE EXCEPTION 'Opening line needs one positive side' USING ERRCODE='23514'; END IF;
   SELECT * INTO a FROM public."ClientLedgerAccount" WHERE ("firmId","clientId","chartId")=(NEW."firmId",NEW."clientId",chart_id)
    AND "accountCode" COLLATE "C"=code COLLATE "C" AND status='ACTIVE' AND "isPosting" AND "accountType" IN ('ASSET','LIABILITY','EQUITY');
   IF NOT FOUND THEN RAISE EXCEPTION 'Exact balance-sheet posting account required' USING ERRCODE='23514'; END IF;
   td:=td+d; tc:=tc+c;
   normalized:=array_append(normalized,jsonb_build_object('accountId',a.id,'accountCode',a."accountCode",'accountName',a."accountName",'debit',d::text,'credit',c::text));
  END LOOP;
  IF td<=0 OR td<>tc THEN RAISE EXCEPTION 'Opening balance is not balanced' USING ERRCODE='23514'; END IF;
  NEW.lines:=to_jsonb(normalized);
  NEW."manifestSha256":=encode(sha256(convert_to(jsonb_build_object('version','auditspherejs-native-opening-v1',
   'firmId',NEW."firmId",'clientId',NEW."clientId",'periodId',NEW."periodId",'periodRevision',NEW."periodRevision"::text,
   'profileId',NEW."nativeProfileId",'profileRevision',NEW."profileRevision"::text,'chartId',chart_id,'chartDigest',chart_digest,
   'asOfDate',NEW."asOfDate",'currency',NEW.currency,'evidenceReference',NEW."evidenceReference",
   'evidenceSha256',NEW."evidenceSha256",'lines',NEW.lines)::text,'UTF8')),'hex');
 END IF;
 NEW."createdAt":=at_time; RETURN NEW;
END $$;
CREATE FUNCTION native_opening_guard_post() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.action='POST' AND EXISTS (SELECT FROM public."NativeOperationalOpeningBalance" b
  WHERE (b."firmId",b."clientId")=(NEW."firmId",NEW."clientId")
  AND NOT EXISTS (SELECT FROM public."NativeOperationalOpeningApproval" a WHERE a."openingId"=b.id)) THEN
  RAISE EXCEPTION 'Review retained opening before operational posting' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zz_native_opening_guard_post BEFORE INSERT ON "NativeOperationalJournalTransition" FOR EACH ROW EXECUTE FUNCTION native_opening_guard_post();
CREATE TRIGGER native_opening_validate BEFORE INSERT ON "NativeOperationalOpeningBalance" FOR EACH ROW EXECUTE FUNCTION check_native_operational_opening();
CREATE TRIGGER native_opening_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalOpeningBalance" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_opening_validate BEFORE INSERT ON "NativeOperationalOpeningApproval" FOR EACH ROW EXECUTE FUNCTION check_native_operational_opening();
CREATE TRIGGER native_opening_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalOpeningApproval" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
