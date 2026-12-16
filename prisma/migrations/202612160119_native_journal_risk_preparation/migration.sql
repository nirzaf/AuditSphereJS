BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD'
));
-- A new flag is a staff-recorded open indicator, never automatic rule output or clearance.
ALTER TABLE "RetainedJournalRisk" ADD CONSTRAINT "RetainedJournalRisk_native_identity_key"
  UNIQUE ("batchId","transactionId",id);
CREATE TABLE "NativeJournalRiskFlagPreparation" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "evidenceId" uuid NOT NULL CHECK ("evidenceId"<>id AND "evidenceId"<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "periodId" uuid NOT NULL,
  "batchId" uuid NOT NULL, "transactionId" uuid NOT NULL, "sourceDecisionId" uuid NOT NULL,
  "sourceIdentityHash" char(64) NOT NULL CHECK ("sourceIdentityHash" ~ '^[0-9a-f]{64}$'),
  "periodRevision" bigint NOT NULL CHECK ("periodRevision">0),
  "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0),
  "inputGeneration" bigint NOT NULL CHECK ("inputGeneration" BETWEEN 1 AND 9007199254740991),
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "requestHash" char(64) NOT NULL CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  "ruleCode" varchar(100) NOT NULL CHECK ("ruleCode" ~ '[^[:space:]]' AND btrim("ruleCode")="ruleCode" AND upper("ruleCode")="ruleCode"),
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND btrim(reason)=reason),
  score numeric(19,6) NOT NULL CHECK (score BETWEEN 0 AND 100),
  "selectedForTesting" boolean NOT NULL,
  "managementExplanation" varchar(4000) NOT NULL CHECK (btrim("managementExplanation")="managementExplanation"),
  "corroborationReference" varchar(2000) NOT NULL CHECK (btrim("corroborationReference")="corroborationReference"),
  "evidenceReference" varchar(2000) NOT NULL CHECK ("evidenceReference" ~ '[^[:space:]]' AND btrim("evidenceReference")="evidenceReference"),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "NativeJournalRiskFlagPreparation_evidence_key" UNIQUE ("evidenceId"),
  CONSTRAINT "NativeJournalRiskFlagPreparation_evidence_scope_key" UNIQUE ("batchId","transactionId","evidenceId"),
  CONSTRAINT "NativeJournalRiskFlagPreparation_request_key" UNIQUE ("firmId","actorId","requestHash"),
  CONSTRAINT "NativeJournalRiskFlagPreparation_actor_rule_key" UNIQUE ("batchId","transactionId","actorId","ruleCode"),
  CONSTRAINT "NativeJournalRiskFlagPreparation_proof_fkey" FOREIGN KEY ("firmId","clientId","engagementId","batchId")
    REFERENCES "ClientLedgerRiskProvenance"("firmId","clientId","engagementId","batchId") ON DELETE RESTRICT,
  CONSTRAINT "NativeJournalRiskFlagPreparation_journal_fkey" FOREIGN KEY ("batchId","transactionId")
    REFERENCES "ClientLedgerJournal"("batchId",id) ON DELETE RESTRICT,
  CONSTRAINT "NativeJournalRiskFlagPreparation_decision_fkey" FOREIGN KEY ("sourceDecisionId")
    REFERENCES "ClientLedgerDecision"(id) ON DELETE RESTRICT,
  CONSTRAINT "NativeJournalRiskFlagPreparation_period_fkey" FOREIGN KEY ("firmId","clientId","periodId")
    REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT "NativeJournalRiskFlagPreparation_evidence_fkey" FOREIGN KEY ("batchId","transactionId","evidenceId")
    REFERENCES "RetainedJournalRisk"("batchId","transactionId",id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);

CREATE FUNCTION validate_native_journal_risk_flag() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE e public."Engagement"%ROWTYPE; c public."Client"%ROWTYPE; b public."ClientLedgerBatch"%ROWTYPE;
  selected public."ClientLedgerDecision"%ROWTYPE; permission text; generation bigint; at_time timestamptz;
BEGIN
  PERFORM f.id FROM public."Firm" f WHERE f.id=NEW."firmId" FOR SHARE;
  SELECT * INTO c FROM public."Client" x WHERE (x."firmId",x.id)=(NEW."firmId",NEW."clientId") AND x.status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'journal risk preparation needs an active scoped client' USING ERRCODE='23514'; END IF;

  SELECT * INTO e FROM public."Engagement" x WHERE
    (x."firmId",x."clientId",x.id,x.version)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."engagementVersion")
    AND x.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION') FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public."EngagementHold" h WHERE
    (h."firmId",h."clientId",h."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId") AND h."releasedAt" IS NULL)
  THEN RAISE EXCEPTION 'journal risk preparation needs the exact open unheld engagement' USING ERRCODE='23514'; END IF;

  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
   WHERE u.id=NEW."actorId" AND u.active AND u.role IN ('PREPARER','REVIEWER','APPROVER') AND m.role=u.role
     AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId") FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'journal risk preparation needs an exact staff seat' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
     FROM public."IdentitySessionRevocation" i WHERE i."userId"=NEW."actorId"),0)
  THEN RAISE EXCEPTION 'journal risk preparation belongs to a stale session' USING ERRCODE='23514'; END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD'] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g.capability=permission
      AND g."firmId"=NEW."firmId" AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
      AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
     ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'journal risk preparation is missing exact current capability' USING ERRCODE='23514'; END IF;
  END LOOP;

  SELECT x.* INTO b FROM public."ClientLedgerBatch" x
  JOIN public."ClientReportingPeriod" p ON (p."firmId",p."clientId",p.id,p.currency)=(x."firmId",x."clientId",x."periodId",x.currency)
  JOIN public."ClientLedgerRiskProvenance" proof ON
    (proof."firmId",proof."clientId",proof."engagementId",proof."batchId",proof."rowCount",proof."journalCount",
     proof."parserVersion",proof."rawFileSha256",proof."normalizedDatasetDigest",proof."reviewRevision")=
    (x."firmId",x."clientId",x."engagementId",x.id,x."rowCount",x."journalCount",
     x."parserVersion",x."rawFileSha256",x."normalizedDatasetDigest",x."reviewRevision")
   WHERE (x."firmId",x."clientId",x."engagementId",x."periodId",x.id,x."normalizedDatasetDigest")=
     (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."periodId",NEW."batchId",NEW."sourceIdentityHash")
     AND x."importState"='SEALED' AND x."profileVersion"='gl-csv-v1'
     AND x."parserVersion"='gl-csv-v1-explicit-journal-metadata.v1'
     AND p.revision=NEW."periodRevision" AND p.status IN ('DRAFT','ACTIVE') FOR SHARE OF x,p;
  IF NOT FOUND THEN RAISE EXCEPTION 'journal risk preparation needs exact current strict GL provenance' USING ERRCODE='23514'; END IF;
  -- Match the target's selectedLedger policy: one latest decision in the exact engagement/period.
  SELECT * INTO selected FROM public."ClientLedgerDecision" d WHERE
    (d."firmId",d."clientId",d."engagementId",d."periodId")=(b."firmId",b."clientId",b."engagementId",b."periodId")
    ORDER BY d.generation DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND OR (selected.id,selected."batchId",selected."sourceIdentityHash") IS DISTINCT FROM
    (NEW."sourceDecisionId",NEW."batchId",NEW."sourceIdentityHash") OR selected."acceptedByUserId"=b."importedByUserId"
  THEN RAISE EXCEPTION 'journal risk preparation needs the current independently accepted ledger' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."ClientLedgerJournal" j WHERE (j."batchId",j.id)=(b.id,NEW."transactionId"))
  THEN RAISE EXCEPTION 'journal risk preparation requires the exact native journal, not a line' USING ERRCODE='23514'; END IF;

  generation := c."inputGeneration"
    + coalesce((SELECT max(d.generation) FROM public."PeriodSourceDecision" d WHERE (d."firmId",d."clientId")=(c."firmId",c.id)),0)
    + coalesce((SELECT max(d.generation) FROM public."ClientLedgerDecision" d WHERE (d."firmId",d."clientId")=(c."firmId",c.id)),0)
    + (SELECT count(*) FROM public."PeriodMappingReview" r JOIN public."PeriodMapping" m ON m.id=r."mappingId"
       WHERE (m."firmId",m."clientId")=(c."firmId",c.id));
  IF generation<>NEW."inputGeneration" THEN RAISE EXCEPTION 'journal risk preparation accounting generation is stale' USING ERRCODE='23514'; END IF;
  NEW."createdAt":=clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION validate_native_journal_risk_flag() FROM PUBLIC;
CREATE TRIGGER "NativeJournalRiskFlagPreparation_validate" BEFORE INSERT ON "NativeJournalRiskFlagPreparation"
 FOR EACH ROW EXECUTE FUNCTION validate_native_journal_risk_flag();

CREATE FUNCTION materialize_native_journal_risk_flag() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  -- Legacy risk rows cannot acquire native provenance: the evidence id must be new.
  INSERT INTO public."RetainedJournalRisk" (
   id,"batchId","transactionId","ruleCode",reason,score,"selectedForTesting","managementExplanation","corroborationReference",
   status,disposition,"evidenceReference","createdByUserId","createdAt")
  VALUES (NEW."evidenceId",NEW."batchId",NEW."transactionId",NEW."ruleCode",NEW.reason,NEW.score,NEW."selectedForTesting",
    NEW."managementExplanation",NEW."corroborationReference",'OPEN','',NEW."evidenceReference",NEW."actorId",NEW."createdAt");
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION materialize_native_journal_risk_flag() FROM PUBLIC;
CREATE TRIGGER "NativeJournalRiskFlagPreparation_materialize" AFTER INSERT ON "NativeJournalRiskFlagPreparation"
 FOR EACH ROW EXECUTE FUNCTION materialize_native_journal_risk_flag();
CREATE TRIGGER "NativeJournalRiskFlagPreparation_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeJournalRiskFlagPreparation"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON TABLE "NativeJournalRiskFlagPreparation" FROM PUBLIC;
COMMIT;
