BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE'
));
-- Internal, staff-recorded offline evidence only; no portal identity or authority to post.
CREATE TABLE "NativeJournalManagementDecision" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "actionId" uuid NOT NULL CHECK ("actionId"<>id AND "actionId"<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "journalId" uuid NOT NULL,
  "journalRevision" int NOT NULL CHECK ("journalRevision">0),
  status varchar(12) NOT NULL DEFAULT 'DRAFT' CHECK (status='DRAFT'),
  "sourceDecisionId" uuid NOT NULL,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "actorEpoch" varchar(19) NOT NULL CHECK ("actorEpoch" ~ '^(0|[1-9][0-9]{0,18})$'),
  "requestId" uuid NOT NULL CHECK ("requestId"<>'00000000-0000-0000-0000-000000000000'),
  "requestHash" char(64) NOT NULL CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  "reviewBasis" char(64) NOT NULL CHECK ("reviewBasis" ~ '^[0-9a-f]{64}$'),
  decision varchar(12) NOT NULL CHECK (decision IN ('ACCEPTED','PARTIAL','REJECTED')),
  "evidenceMode" varchar(12) NOT NULL DEFAULT 'OFFLINE' CHECK ("evidenceMode"='OFFLINE'),
  reason varchar(4000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND btrim(reason)=reason),
  "evidenceReference" varchar(2000) NOT NULL CHECK ("evidenceReference" ~ '[^[:space:]]' AND btrim("evidenceReference")="evidenceReference"),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "NativeJournalManagementDecision_action_key" UNIQUE ("actionId"),
  CONSTRAINT "NativeJournalManagementDecision_request_key" UNIQUE ("firmId","actorId","requestId"),
  CONSTRAINT "NativeJournalManagementDecision_revision_key" UNIQUE ("firmId","clientId","engagementId","journalId","journalRevision"),
  CONSTRAINT "NativeJournalManagementDecision_creation_fkey" FOREIGN KEY ("firmId","clientId","engagementId","journalId")
    REFERENCES "PeriodJournalCreation"("firmId","clientId","engagementId","journalId") ON DELETE RESTRICT,
  CONSTRAINT "NativeJournalManagementDecision_source_fkey" FOREIGN KEY ("firmId","clientId","engagementId","sourceDecisionId")
    REFERENCES "PeriodSourceDecision"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

CREATE FUNCTION validate_native_journal_management() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE e public."Engagement"%ROWTYPE; j public."AdjustmentJournal"%ROWTYPE;
  origin public."PeriodJournalCreation"%ROWTYPE; source public."PeriodSourceDecision"%ROWTYPE;
  dataset public."PeriodDataset"%ROWTYPE; period public."ClientReportingPeriod"%ROWTYPE;
  book public."ClientReportingBook"%ROWTYPE; head public."PeriodJournalAction"%ROWTYPE;
  permission text; at_time timestamptz := clock_timestamp();
  total_debit numeric; total_credit numeric; line_count int;
BEGIN
  -- Match app lock order (firm/client/engagement before request key and journal).
  PERFORM f.id FROM public."Firm" f WHERE f.id=NEW."firmId" FOR SHARE;
  PERFORM c.id FROM public."Client" c WHERE (c."firmId",c.id)=(NEW."firmId",NEW."clientId")
    AND c.status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'offline journal evidence needs an active scoped client' USING ERRCODE='23514'; END IF;
  SELECT * INTO e FROM public."Engagement" x WHERE
    (x."firmId",x."clientId",x.id)=(NEW."firmId",NEW."clientId",NEW."engagementId")
    AND x.state IN ('FIELDWORK_EXECUTION','MANAGERIAL_REVIEW') FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public."EngagementHold" h WHERE
    (h."firmId",h."clientId",h."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId") AND h."releasedAt" IS NULL)
  THEN RAISE EXCEPTION 'offline journal evidence needs an active unheld adjustment workspace' USING ERRCODE='23514'; END IF;

  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
   WHERE u.id=NEW."actorId" AND u.active AND u.role IN ('PREPARER','REVIEWER','APPROVER') AND u.role=m.role
     AND m.role IN ('PREPARER','REVIEWER','APPROVER')
     AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId")
   FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'offline journal evidence needs an exact current staff seat' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint::text
     FROM public."IdentitySessionRevocation" i WHERE i."userId"=NEW."actorId"),'0')
  THEN RAISE EXCEPTION 'offline journal evidence belongs to a stale staff session' USING ERRCODE='23514'; END IF;
  FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ','ADJUSTMENT_MANAGE','ADJUSTMENT_MANAGEMENT_EVIDENCE'] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g.capability=permission
      AND g."firmId"=NEW."firmId" AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
      AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
     ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'offline journal evidence is missing exact current capability' USING ERRCODE='23514'; END IF;
  END LOOP;
  PERFORM pg_advisory_xact_lock(hashtextextended(format('journal:%s:%s:%s',NEW."firmId",NEW."actorId",NEW."requestId"),0));
  IF EXISTS (SELECT 1 FROM public."PeriodJournalCreation" x WHERE (x."firmId",x."actorId",x."requestId")=(NEW."firmId",NEW."actorId",NEW."requestId"))
      OR EXISTS (SELECT 1 FROM public."PeriodJournalAction" x WHERE (x."firmId",x."actorId",x."requestId")=(NEW."firmId",NEW."actorId",NEW."requestId"))
      OR EXISTS (SELECT 1 FROM public."JournalReflection" x WHERE (x."firmId",x."actorId",x."requestId")=(NEW."firmId",NEW."actorId",NEW."requestId"))
  THEN RAISE EXCEPTION 'offline journal evidence request belongs to another exact intent' USING ERRCODE='23505'; END IF;

  SELECT * INTO j FROM public."AdjustmentJournal" x
   WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."journalId")
     AND x.status='DRAFT' AND x.version=NEW."journalRevision" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'offline journal evidence requires the exact draft revision' USING ERRCODE='23514'; END IF;
  SELECT * INTO head FROM public."PeriodJournalAction" a WHERE a."journalId"=j.id ORDER BY a.sequence DESC LIMIT 1;
  IF coalesce(head."newStatus",'Draft')<>'Draft' OR coalesce(head."newRevision",1)<>j.version THEN
    RAISE EXCEPTION 'offline journal evidence cannot change a submitted, returned, or posted journal' USING ERRCODE='23514';
  END IF;
  SELECT * INTO origin FROM public."PeriodJournalCreation" c WHERE
     (c."firmId",c."clientId",c."engagementId",c."journalId",c."decisionId")=
     (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."journalId",NEW."sourceDecisionId") AND
     c.purpose IN ('REPORTING_ADJUSTMENT','PRESENTATION_RECLASSIFICATION','CLIENT_BOOK_CORRECTION');
  IF NOT FOUND THEN RAISE EXCEPTION 'offline journal evidence requires retained native source provenance' USING ERRCODE='23514'; END IF;
  SELECT * INTO STRICT source FROM public."PeriodSourceDecision" s
    WHERE (s."firmId",s."clientId",s."engagementId",s.id)=(origin."firmId",origin."clientId",origin."engagementId",origin."decisionId");
  SELECT * INTO dataset FROM public."PeriodDataset" d WHERE
    (d."firmId",d."clientId",d."engagementId",d.id,d."periodId",d.currency,d."normalizedDatasetDigest")=
    (source."firmId",source."clientId",source."engagementId",source."datasetId",source."periodId",source.currency,source."sourceIdentityHash")
    AND d."importState"='SEALED';
  IF NOT FOUND OR dataset."importedByUserId"=source."acceptedByUserId" OR NOT EXISTS (
    SELECT 1 FROM public.background_operations o WHERE
      (o."firmId",o."clientId",o."engagementId",o.id)=(dataset."firmId",dataset."clientId",dataset."engagementId",dataset."operationId")
      AND o.type='ValidateTrialBalance.v1' AND o.state='COMPLETED'
      AND o.result=jsonb_build_object(
        'datasetId',dataset.id::text,'revision',dataset.revision::text,'controlTotal','0.000000',
        'balanced',true,'validationStatus','Accepted','issues','[]'::jsonb,
        'digest',encode(public.digest(convert_to(format(
          '{"datasetId":"%s","revision":"%s","controlTotal":"0.000000","balanced":true,"validationStatus":"Accepted","issues":[]}',
          dataset.id,dataset.revision),'UTF8'),'sha256'),'hex'))
  ) OR EXISTS (
    SELECT 1 FROM public."PeriodSourceDecision" s JOIN public."PeriodDataset" d ON d.id=s."datasetId"
    WHERE (s."firmId",s."clientId",s."engagementId",s."periodId",s.currency,s.entity)=
      (source."firmId",source."clientId",source."engagementId",source."periodId",source.currency,source.entity)
      AND d."bookId" IS NOT DISTINCT FROM dataset."bookId" AND s.generation>source.generation)
    OR NOT EXISTS (SELECT 1 FROM public."PeriodDatasetRow" r WHERE r."datasetId"=dataset.id)
    OR EXISTS (SELECT 1 FROM public."PeriodDatasetRow" r WHERE r."datasetId"=dataset.id
      AND (r.entity<>source.entity OR r.currency<>dataset.currency OR r.amount='NaN'::numeric))
    OR (SELECT sum(r.amount) FROM public."PeriodDatasetRow" r WHERE r."datasetId"=dataset.id)<>0
  THEN RAISE EXCEPTION 'offline journal evidence needs the current sealed balanced accepted source' USING ERRCODE='23514'; END IF;
  SELECT * INTO period FROM public."ClientReportingPeriod" p WHERE
    (p."firmId",p."clientId",p.id,p.currency)=(source."firmId",source."clientId",source."periodId",source.currency)
    AND p.status IN ('DRAFT','ACTIVE');
  IF NOT FOUND THEN RAISE EXCEPTION 'offline journal evidence needs an open exact reporting period' USING ERRCODE='23514'; END IF;
  IF dataset."bookId" IS NOT NULL THEN
    SELECT * INTO book FROM public."ClientReportingBook" b WHERE
      (b."firmId",b."clientId",b."periodId",b.id,b.currency)=(period."firmId",period."clientId",period.id,dataset."bookId",period.currency)
      AND upper(b.basis)=upper(period.basis) AND b.status IN ('DRAFT','ACTIVE');
    IF NOT FOUND THEN RAISE EXCEPTION 'offline journal evidence needs an open matching book' USING ERRCODE='23514'; END IF;
  END IF;
  SELECT count(*)::int,sum(l.debit),sum(l.credit) INTO line_count,total_debit,total_credit
    FROM public."AdjustmentJournalLine" l WHERE l."journalId"=j.id AND l."draftRevision"=j.version;
  IF line_count NOT BETWEEN 2 AND 500 OR total_debit<>total_credit OR total_debit<=0 OR EXISTS (
     SELECT 1 FROM public."AdjustmentJournalLine" l WHERE l."journalId"=j.id AND l."draftRevision"=j.version
       AND (l.debit='NaN'::numeric OR l.credit='NaN'::numeric OR l.debit<0 OR l.credit<0 OR (l.debit=0)=(l.credit=0)
       OR NOT EXISTS (SELECT 1 FROM public."PeriodDatasetRow" r WHERE
         r."datasetId"=dataset.id AND r.entity=source.entity AND r."accountCode"=l."accountCode")))
  THEN RAISE EXCEPTION 'offline journal evidence needs its exact balanced eligible lines' USING ERRCODE='23514'; END IF;
  NEW."createdAt":=clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION validate_native_journal_management() FROM PUBLIC;
CREATE TRIGGER "NativeJournalManagementDecision_validate" BEFORE INSERT ON "NativeJournalManagementDecision"
  FOR EACH ROW EXECUTE FUNCTION validate_native_journal_management();

CREATE TRIGGER "NativeJournalManagementDecision_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeJournalManagementDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

-- Management is not a technical action or a review/posting grant. Freeze amendments
-- to the acknowledged draft while keeping existing submission/return history intact.
CREATE FUNCTION retain_native_journal_management_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF (NEW.version<>OLD.version OR NEW.memo IS DISTINCT FROM OLD.memo) AND EXISTS (
    SELECT 1 FROM public."NativeJournalManagementDecision" d WHERE
     (d."firmId",d."clientId",d."engagementId",d."journalId",d."journalRevision")=
     (OLD."firmId",OLD."clientId",OLD."engagementId",OLD.id,OLD.version))
  THEN RAISE EXCEPTION 'a retained management decision protects the exact journal revision' USING ERRCODE='23514'; END IF;
  IF NEW.status='POSTED' AND OLD.status<>'POSTED' AND EXISTS (
    SELECT 1 FROM public."PeriodJournalCreation" c WHERE
     (c."firmId",c."clientId",c."engagementId",c."journalId")=(OLD."firmId",OLD."clientId",OLD."engagementId",OLD.id)
       AND c.purpose='CLIENT_BOOK_CORRECTION')
  THEN RAISE EXCEPTION 'client-book correction posting needs its own verified posting workflow' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retain_native_journal_management_revision() FROM PUBLIC;
CREATE TRIGGER "native_management_protect_revision" BEFORE UPDATE OF version,memo,status ON "AdjustmentJournal"
  FOR EACH ROW EXECUTE FUNCTION retain_native_journal_management_revision();

-- Existing 035 already rejects altering committed native lines and requires a version
-- transition at COMMIT for new lines. Refuse decided-draft inserts at the row boundary and
-- cover TRUNCATE (which does not fire the original row triggers).
CREATE FUNCTION retain_native_journal_management_lines() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE j public."AdjustmentJournal"%ROWTYPE;
BEGIN
  IF TG_OP='TRUNCATE' THEN
    IF EXISTS (SELECT 1 FROM public."NativeJournalManagementDecision") THEN
      RAISE EXCEPTION 'retained management evidence protects native journal lines' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  SELECT x.* INTO j FROM public."AdjustmentJournal" x
   JOIN public."PeriodJournalCreation" c ON (c."firmId",c."clientId",c."engagementId",c."journalId")=
     (x."firmId",x."clientId",x."engagementId",x.id)
   WHERE x.id=NEW."journalId" FOR SHARE OF x;
  IF FOUND AND EXISTS (SELECT 1 FROM public."NativeJournalManagementDecision" d WHERE
     (d."firmId",d."clientId",d."engagementId",d."journalId",d."journalRevision")=
     (j."firmId",j."clientId",j."engagementId",j.id,j.version))
  THEN RAISE EXCEPTION 'a retained management decision protects the exact journal lines' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retain_native_journal_management_lines() FROM PUBLIC;
CREATE TRIGGER "native_management_protect_line_insert" BEFORE INSERT ON "AdjustmentJournalLine"
 FOR EACH ROW EXECUTE FUNCTION retain_native_journal_management_lines();
CREATE TRIGGER "native_management_protect_line_truncate" BEFORE TRUNCATE ON "AdjustmentJournalLine"
 FOR EACH STATEMENT EXECUTE FUNCTION retain_native_journal_management_lines();

-- Preserve every old receipt, while reserving each exact key once for future writes.
LOCK TABLE "PeriodJournalCreation","PeriodJournalAction","JournalReflection" IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE "NativeJournalRequestKey" (
 "firmId" uuid NOT NULL, "actorId" uuid NOT NULL, "requestId" uuid NOT NULL,
 PRIMARY KEY ("firmId","actorId","requestId")
);
INSERT INTO "NativeJournalRequestKey" ("firmId","actorId","requestId")
 SELECT "firmId","actorId","requestId" FROM "PeriodJournalCreation"
 UNION SELECT "firmId","actorId","requestId" FROM "PeriodJournalAction"
 UNION SELECT "firmId","actorId","requestId" FROM "JournalReflection";
REVOKE ALL ON TABLE "NativeJournalRequestKey" FROM PUBLIC;
CREATE TRIGGER "NativeJournalRequestKey_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeJournalRequestKey"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE FUNCTION native_journal_reserve_request() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  -- AFTER INSERT only: skipped/conflicted rows must not reserve a key.
  INSERT INTO public."NativeJournalRequestKey" ("firmId","actorId","requestId")
   VALUES (NEW."firmId",NEW."actorId",NEW."requestId");
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION native_journal_reserve_request() FROM PUBLIC;
CREATE TRIGGER "native_journal_reserve_request" AFTER INSERT ON "PeriodJournalCreation"
 FOR EACH ROW EXECUTE FUNCTION native_journal_reserve_request();
CREATE TRIGGER "native_journal_reserve_request" AFTER INSERT ON "PeriodJournalAction"
 FOR EACH ROW EXECUTE FUNCTION native_journal_reserve_request();
CREATE TRIGGER "native_journal_reserve_request" AFTER INSERT ON "JournalReflection"
 FOR EACH ROW EXECUTE FUNCTION native_journal_reserve_request();
CREATE TRIGGER "native_journal_reserve_request" AFTER INSERT ON "NativeJournalManagementDecision"
 FOR EACH ROW EXECUTE FUNCTION native_journal_reserve_request();
REVOKE ALL ON TABLE "NativeJournalManagementDecision" FROM PUBLIC;
COMMIT;
