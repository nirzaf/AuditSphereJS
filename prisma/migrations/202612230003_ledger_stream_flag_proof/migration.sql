BEGIN;
-- Preserve legacy stream readers and seals. Only a freshly parsed stream can carry this version.
ALTER TABLE "ClientLedgerBatch"
  DROP CONSTRAINT client_gl_shape,
  ADD CONSTRAINT client_gl_shape CHECK (
    "importState" IN ('STAGING','SEALED') AND currency ~ '^[A-Z]{3}$' AND length(btrim(entity)) > 0
    AND "rawFileSha256" ~ '^[a-f0-9]{64}$' AND "normalizedDatasetDigest" ~ '^[a-f0-9]{64}$'
    AND "reviewRevision" ~ '^[a-f0-9]{64}$'
    AND (("stagedStreamId" IS NULL AND "parserVersion" <> 'gl-stream-v2-attested' AND "profileVersion" <> 'gl-stream-v2'
          AND "journalCount" BETWEEN 1 AND 1000 AND "rowCount" BETWEEN "journalCount" AND 5000)
      OR ("stagedStreamId" IS NOT NULL AND "profileVersion" = 'gl-stream-v2'
          AND "parserVersion" IN ('gl-stream-v2','gl-stream-v2-explicit','gl-stream-v2-attested')
          AND "journalCount" BETWEEN 1 AND 100000 AND "rowCount" BETWEEN "journalCount" AND 500000))
  );

ALTER TABLE "ClientLedgerRiskProvenance"
 DROP CONSTRAINT "ClientLedgerRiskProvenance_rowCount_check",
 DROP CONSTRAINT "ClientLedgerRiskProvenance_check",
 DROP CONSTRAINT "ClientLedgerRiskProvenance_parserVersion_check",
 ADD CONSTRAINT strict_ledger_proof_counts CHECK ("journalCount" BETWEEN 1 AND "rowCount" AND (
   ("parserVersion"='gl-csv-v1-explicit-journal-metadata.v1' AND "rowCount"<=5000 AND "journalCount"<=1000)
   OR ("parserVersion"='gl-stream-v2-attested' AND "rowCount"<=500000 AND "journalCount"<=100000)
 ));
-- Bulk inserts are still uncommitted. Statistics can estimate one row for
-- a new batch and cause repeated scans of the other side of the join.
CREATE OR REPLACE FUNCTION validate_client_ledger_risk_provenance() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog SET enable_nestloop=off AS $$
BEGIN
  PERFORM b.id FROM public."ClientLedgerBatch" b WHERE
    (b."firmId",b."clientId",b."engagementId",b.id,b."rowCount",b."journalCount",b."parserVersion",
     b."rawFileSha256",b."normalizedDatasetDigest",b."reviewRevision")=
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."batchId",NEW."rowCount",NEW."journalCount",
     NEW."parserVersion",NEW."rawFileSha256",NEW."normalizedDatasetDigest",NEW."reviewRevision")
    AND b."importState"='STAGING' AND (b."profileVersion",b."parserVersion") IN
       (('gl-csv-v1','gl-csv-v1-explicit-journal-metadata.v1'),('gl-stream-v2','gl-stream-v2-attested')) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GL risk provenance requires the exact staged strict reviewed file' USING ERRCODE='23514';
  END IF;

  IF jsonb_typeof(NEW.manifest) IS DISTINCT FROM 'array' OR octet_length(NEW.manifest::text)>9500000 THEN
    RAISE EXCEPTION 'GL risk provenance requires a bounded array' USING ERRCODE='23514';
  END IF;
  IF NEW."parserVersion"='gl-stream-v2-attested' THEN
    -- Each leaf binds two UTF-8 identifiers (separated by NUL, forbidden in
    -- PostgreSQL text) and both flags. Sort fixed-width hex under C collation.
    IF NOT EXISTS (
      SELECT 1 FROM (
        SELECT count(*) AS lines, count(DISTINCT j.id) AS journals,
          encode(sha256(convert_to(string_agg(leaf,'' ORDER BY leaf COLLATE "C"),'UTF8')),'hex') AS root
        FROM public."ClientLedgerLine" l JOIN public."ClientLedgerJournal" j
          ON (j."batchId",j.id)=(l."batchId",l."journalId")
        CROSS JOIN LATERAL (SELECT encode(sha256(
          convert_to(j."stableJournalId",'UTF8') || decode('00','hex') ||
          convert_to(l."stableLineId",'UTF8') || decode('00','hex') ||
          convert_to(j."isManual"::int::text || j."isYearEnd"::int::text,'UTF8')
        ),'hex') AS leaf) h
        WHERE l."batchId"=NEW."batchId"
      ) verified WHERE lines=NEW."rowCount" AND journals=NEW."journalCount"
        AND NEW.manifest=jsonb_build_array(jsonb_build_object('flagRoot',root))
    ) THEN RAISE EXCEPTION 'GL stream flag proof differs from staged lines' USING ERRCODE='23514'; END IF;
    RETURN NEW;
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
CREATE OR REPLACE FUNCTION require_client_ledger_risk_provenance_on_seal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW."importState"='SEALED' AND NEW."parserVersion" IN ('gl-csv-v1-explicit-journal-metadata.v1','gl-stream-v2-attested') AND NOT EXISTS (
    SELECT 1 FROM public."ClientLedgerRiskProvenance" p WHERE
      (p."firmId",p."clientId",p."engagementId",p."batchId",p."rowCount",p."journalCount",p."parserVersion",
       p."rawFileSha256",p."normalizedDatasetDigest",p."reviewRevision")=
      (NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,NEW."rowCount",NEW."journalCount",NEW."parserVersion",
       NEW."rawFileSha256",NEW."normalizedDatasetDigest",NEW."reviewRevision")
  ) THEN RAISE EXCEPTION 'strict GL sealing requires its exact retained flag provenance' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION require_sealed_client_ledger_risk_provenance() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."ClientLedgerBatch" b JOIN public."ClientLedgerRiskProvenance" p
    ON (p."firmId",p."clientId",p."engagementId",p."batchId")=(b."firmId",b."clientId",b."engagementId",b.id)
    WHERE (b."firmId",b."clientId",b."engagementId",b.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id)
      AND b."importState"='SEALED' AND b."parserVersion" IN ('gl-csv-v1-explicit-journal-metadata.v1','gl-stream-v2-attested')
  ) THEN RAISE EXCEPTION 'strict GL import and its flag provenance must seal in the same transaction' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stream_risk_provenance_covered AFTER INSERT ON "ClientLedgerBatch"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."parserVersion"='gl-stream-v2-attested')
 EXECUTE FUNCTION require_sealed_client_ledger_risk_provenance();

CREATE OR REPLACE FUNCTION validate_native_journal_risk_flag() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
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
     AND x."importState"='SEALED' AND (x."profileVersion",x."parserVersion") IN
       (('gl-csv-v1','gl-csv-v1-explicit-journal-metadata.v1'),('gl-stream-v2','gl-stream-v2-attested'))
     AND x."journalCount"<=5000 AND p.revision=NEW."periodRevision" AND p.status IN ('DRAFT','ACTIVE') FOR SHARE OF x,p;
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
COMMIT;
