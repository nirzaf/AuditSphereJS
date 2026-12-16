BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE'
));
-- Versioned parser attestation for new reviewed external GL imports only. A retained
-- v1 boolean does not establish whether its original input cell was missing.
ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT "ClientLedgerBatch_risk_scope_key" UNIQUE ("firmId","clientId","engagementId",id);
ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT client_ledger_risk_parser_profile CHECK (
  "parserVersion"<>'gl-csv-v1-explicit-journal-metadata.v1' OR "profileVersion"='gl-csv-v1'
);

CREATE TABLE "ClientLedgerRiskProvenance" (
  "batchId" uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  "rowCount" integer NOT NULL CHECK ("rowCount" BETWEEN 1 AND 5000),
  "journalCount" integer NOT NULL CHECK ("journalCount" BETWEEN 1 AND 1000 AND "journalCount"<="rowCount"),
  "parserVersion" varchar(100) NOT NULL CHECK ("parserVersion"='gl-csv-v1-explicit-journal-metadata.v1'),
  "rawFileSha256" char(64) NOT NULL CHECK ("rawFileSha256" ~ '^[0-9a-f]{64}$'),
  "normalizedDatasetDigest" char(64) NOT NULL CHECK ("normalizedDatasetDigest" ~ '^[0-9a-f]{64}$'),
  "reviewRevision" char(64) NOT NULL CHECK ("reviewRevision" ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest)='array' AND octet_length(manifest::text)<=9500000),
  CONSTRAINT "ClientLedgerRiskProvenance_scope_key" UNIQUE ("firmId","clientId","engagementId","batchId"),
  CONSTRAINT "ClientLedgerRiskProvenance_scope_fkey" FOREIGN KEY ("firmId","clientId","engagementId","batchId")
    REFERENCES "ClientLedgerBatch"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION validate_client_ledger_risk_provenance() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  PERFORM b.id FROM public."ClientLedgerBatch" b WHERE
    (b."firmId",b."clientId",b."engagementId",b.id,b."rowCount",b."journalCount",b."parserVersion",
     b."rawFileSha256",b."normalizedDatasetDigest",b."reviewRevision")=
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."batchId",NEW."rowCount",NEW."journalCount",
     NEW."parserVersion",NEW."rawFileSha256",NEW."normalizedDatasetDigest",NEW."reviewRevision")
    AND b."importState"='STAGING' AND b."profileVersion"='gl-csv-v1'
    AND b."parserVersion"='gl-csv-v1-explicit-journal-metadata.v1' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GL risk provenance requires the exact staged strict reviewed file' USING ERRCODE='23514';
  END IF;

  IF jsonb_typeof(NEW.manifest) IS DISTINCT FROM 'array' OR octet_length(NEW.manifest::text)>9500000 THEN
    RAISE EXCEPTION 'GL risk provenance requires a bounded array' USING ERRCODE='23514';
  END IF;
  IF jsonb_array_length(NEW.manifest)<>NEW."rowCount" OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.manifest) AS rows(entry)
    WHERE CASE WHEN jsonb_typeof(entry)='object' THEN
      entry-ARRAY['stableLineId','stableJournalId','isManual','isYearEnd'] <> '{}'::jsonb
      OR jsonb_typeof(entry->'stableLineId') IS DISTINCT FROM 'string'
      OR jsonb_typeof(entry->'stableJournalId') IS DISTINCT FROM 'string'
      OR jsonb_typeof(entry->'isManual') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(entry->'isYearEnd') IS DISTINCT FROM 'boolean'
      OR length(entry->>'stableLineId') NOT BETWEEN 1 AND 200
      OR length(entry->>'stableJournalId') NOT BETWEEN 1 AND 200
      ELSE true END
  ) THEN RAISE EXCEPTION 'GL risk provenance must explicitly cover both source flags on each row' USING ERRCODE='23514'; END IF;

  IF (SELECT count(*) FROM public."ClientLedgerLine" l WHERE l."batchId"=NEW."batchId")<>NEW."rowCount"
     OR (SELECT count(*) FROM public."ClientLedgerJournal" j WHERE j."batchId"=NEW."batchId")<>NEW."journalCount"
     OR EXISTS (
       WITH expected AS MATERIALIZED (
         SELECT l."stableLineId",j."stableJournalId",j."isManual",j."isYearEnd" FROM public."ClientLedgerLine" l
         JOIN public."ClientLedgerJournal" j ON (j."batchId",j.id)=(l."batchId",l."journalId")
         WHERE l."batchId"=NEW."batchId"
       ), supplied AS MATERIALIZED (
         SELECT * FROM jsonb_to_recordset(NEW.manifest) AS r("stableLineId" text,"stableJournalId" text,"isManual" boolean,"isYearEnd" boolean)
       )
       (SELECT * FROM expected EXCEPT ALL SELECT * FROM supplied)
       UNION ALL (SELECT * FROM supplied EXCEPT ALL SELECT * FROM expected)
     )
  THEN RAISE EXCEPTION 'GL risk provenance differs from exact staged line membership or flags' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION validate_client_ledger_risk_provenance() FROM PUBLIC;
CREATE TRIGGER "ClientLedgerRiskProvenance_validate" BEFORE INSERT ON "ClientLedgerRiskProvenance"
 FOR EACH ROW EXECUTE FUNCTION validate_client_ledger_risk_provenance();

CREATE FUNCTION require_client_ledger_risk_provenance_on_seal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW."importState"='SEALED' AND NEW."parserVersion"='gl-csv-v1-explicit-journal-metadata.v1' AND NOT EXISTS (
    SELECT 1 FROM public."ClientLedgerRiskProvenance" p WHERE
      (p."firmId",p."clientId",p."engagementId",p."batchId",p."rowCount",p."journalCount",p."parserVersion",
       p."rawFileSha256",p."normalizedDatasetDigest",p."reviewRevision")=
      (NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,NEW."rowCount",NEW."journalCount",NEW."parserVersion",
       NEW."rawFileSha256",NEW."normalizedDatasetDigest",NEW."reviewRevision")
  ) THEN RAISE EXCEPTION 'strict GL sealing requires its exact retained flag provenance' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION require_client_ledger_risk_provenance_on_seal() FROM PUBLIC;
CREATE TRIGGER "ClientLedgerBatch_require_risk_provenance" BEFORE UPDATE OF "importState" ON "ClientLedgerBatch"
 FOR EACH ROW EXECUTE FUNCTION require_client_ledger_risk_provenance_on_seal();

CREATE FUNCTION require_sealed_client_ledger_risk_provenance() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."ClientLedgerBatch" b JOIN public."ClientLedgerRiskProvenance" p
    ON (p."firmId",p."clientId",p."engagementId",p."batchId")=(b."firmId",b."clientId",b."engagementId",b.id)
    WHERE (b."firmId",b."clientId",b."engagementId",b.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id)
      AND b."importState"='SEALED' AND b."parserVersion"='gl-csv-v1-explicit-journal-metadata.v1'
  ) THEN RAISE EXCEPTION 'strict GL import and its flag provenance must seal in the same transaction' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION require_sealed_client_ledger_risk_provenance() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER "ClientLedgerBatch_risk_provenance_covered" AFTER INSERT ON "ClientLedgerBatch"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."parserVersion"='gl-csv-v1-explicit-journal-metadata.v1')
 EXECUTE FUNCTION require_sealed_client_ledger_risk_provenance();

CREATE TRIGGER "ClientLedgerRiskProvenance_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerRiskProvenance"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON TABLE "ClientLedgerRiskProvenance" FROM PUBLIC;
COMMIT;
