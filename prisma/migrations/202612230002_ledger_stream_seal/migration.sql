BEGIN;
ALTER TABLE "ClientLedgerBatch" ADD COLUMN "stagedStreamId" uuid,
  DROP CONSTRAINT client_gl_shape,
  ADD CONSTRAINT client_gl_shape CHECK (
    "importState" IN ('STAGING','SEALED') AND currency ~ '^[A-Z]{3}$' AND length(btrim(entity)) > 0
    AND "rawFileSha256" ~ '^[a-f0-9]{64}$' AND "normalizedDatasetDigest" ~ '^[a-f0-9]{64}$'
    AND "reviewRevision" ~ '^[a-f0-9]{64}$'
    AND (("stagedStreamId" IS NULL AND "profileVersion" <> 'gl-stream-v2'
          AND "journalCount" BETWEEN 1 AND 1000 AND "rowCount" BETWEEN "journalCount" AND 5000)
      OR ("stagedStreamId" IS NOT NULL AND "profileVersion" = 'gl-stream-v2'
          AND "parserVersion" IN ('gl-stream-v2','gl-stream-v2-explicit')
          AND "journalCount" BETWEEN 1 AND 100000 AND "rowCount" BETWEEN "journalCount" AND 500000))
  );
CREATE UNIQUE INDEX client_gl_stream_owner ON "ClientLedgerBatch" ("engagementId","importedByUserId","stagedStreamId");

-- Keep the existing balance, period, chart, book, hold and immutability triggers in force.
CREATE FUNCTION check_ledger_stream_manifest() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."ClientLedgerPart" p
    WHERE (p."firmId",p."clientId",p."engagementId",p."actorId",p."streamId") =
          (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."importedByUserId",NEW."stagedStreamId")
    HAVING count(*) > 0 AND count(DISTINCT p."contextHash") = 1
      AND min(p."expectedParts") = count(*) AND max(p."expectedParts") = count(*)
      AND bool_and(p."expectedJournals" = NEW."journalCount" AND p."expectedLines" = NEW."rowCount")
      AND sum(p."journalCount") = NEW."journalCount" AND sum(p."lineCount") = NEW."rowCount"
      AND NEW."rawFileSha256" = encode(sha256(convert_to(E'gl-import.files.v2\n' ||
          string_agg(p."partNumber"::text || ':' || p."fileSha256", E'\n' ORDER BY p."partNumber"),'UTF8')),'hex')
      AND NEW."normalizedDatasetDigest" = encode(sha256(convert_to(E'gl-import.stream.v2\n' ||
          string_agg(p."partNumber"::text || ':' || p."chunkDigest", E'\n' ORDER BY p."partNumber"),'UTF8')),'hex')
  ) THEN RAISE EXCEPTION 'GL stream requires complete reviewed parts' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION check_ledger_stream_manifest() FROM PUBLIC;
CREATE TRIGGER client_gl_stream_manifest BEFORE INSERT OR UPDATE ON "ClientLedgerBatch"
 FOR EACH ROW WHEN (NEW."stagedStreamId" IS NOT NULL) EXECUTE FUNCTION check_ledger_stream_manifest();
CREATE TRIGGER client_gl_parts_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerPart"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE OR REPLACE FUNCTION guard_client_ledger_batch() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."importState" <> 'STAGING' THEN RAISE EXCEPTION 'Client GL must start in staging' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."importState" <> 'STAGING' OR NEW."importState" <> 'SEALED'
    OR (to_jsonb(NEW) - 'importState') IS DISTINCT FROM (to_jsonb(OLD) - 'importState') THEN
    RAISE EXCEPTION 'Invalid client GL transition' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "ClientReportingPeriod" p
    JOIN "ClientLedgerChart" c ON c."firmId" = p."firmId" AND c."clientId" = p."clientId"
    WHERE p.id = NEW."periodId" AND c.id = NEW."chartId" AND p."firmId" = NEW."firmId" AND p."clientId" = NEW."clientId"
      AND p.status IN ('ACTIVE','DRAFT') AND p.currency = NEW.currency AND c.status = 'APPROVED'
      AND c."effectiveFrom" <= p."endDate" AND (c."effectiveTo" IS NULL OR c."effectiveTo" >= p."startDate")
      AND NOT EXISTS (SELECT 1 FROM "ClientLedgerJournal" j WHERE j."batchId" = NEW.id AND j."postingDate" NOT BETWEEN p."startDate" AND p."endDate")
  ) THEN RAISE EXCEPTION 'Invalid client GL period or chart' USING ERRCODE = '23514'; END IF;

  IF (SELECT count(*) FROM "ClientLedgerJournal" WHERE "batchId" = NEW.id) <> NEW."journalCount"
    OR (SELECT count(*) FROM "ClientLedgerLine" WHERE "batchId" = NEW.id) <> NEW."rowCount"
    -- Every line references a journal in this batch by the composite foreign key.
    -- Count nonempty, balanced groups once. Matching the checked journal count
    -- excludes both missing and unbalanced journals without a nested-loop rescan.
    OR (SELECT count(*) FROM (
      SELECT "journalId" FROM "ClientLedgerLine" WHERE "batchId" = NEW.id
      GROUP BY "journalId" HAVING sum("functionalAmount") = 0
    ) balanced) <> NEW."journalCount"
    OR EXISTS (
      SELECT 1 FROM "ClientLedgerLine" l WHERE l."batchId" = NEW.id AND
        ((l."originalCurrency" = NEW.currency AND l."originalAmount" <> l."functionalAmount")
        OR NOT EXISTS (SELECT 1 FROM "ClientLedgerAccount" a WHERE a."chartId" = NEW."chartId"
          AND upper(btrim(a."accountCode")) = upper(l."accountCode") AND a."isPosting" AND a.status = 'ACTIVE'))
    ) OR EXISTS (
      SELECT 1 FROM "ClientLedgerLine" l
      CROSS JOIN LATERAL (VALUES ('BRANCH',l.branch), ('COST_CENTRE',l."costCentre"),
        ('DEPARTMENT',l.department), ('PROJECT',l.project), ('INTERCOMPANY_COUNTERPARTY',l."intercompanyCounterparty")) d(kind,code)
      WHERE l."batchId" = NEW.id AND d.code <> '' AND NOT EXISTS (
        SELECT 1 FROM "ClientLedgerDimension" v WHERE v."firmId" = NEW."firmId" AND v."clientId" = NEW."clientId"
          AND v."dimensionType" = d.kind AND upper(btrim(v.code)) = upper(d.code) AND v.status = 'ACTIVE'
      )
    ) OR EXISTS (
      SELECT 1 FROM "EngagementHold" WHERE "engagementId" = NEW."engagementId" AND "releasedAt" IS NULL
    ) THEN RAISE EXCEPTION 'Unbalanced, incomplete or invalid client ledger' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

COMMIT;
