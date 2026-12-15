BEGIN;
-- CreateTable
CREATE TABLE "AdjustmentPlan" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorEpoch" VARCHAR(19) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "decisionId" UUID NOT NULL,
    "members" JSONB NOT NULL,

    CONSTRAINT "AdjustmentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdjustedSnapshot" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorEpoch" VARCHAR(19) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "planId" UUID NOT NULL,
    "membershipDigest" CHAR(64) NOT NULL,
    "resultHash" CHAR(64) NOT NULL,
    "debits" DECIMAL(28,6) NOT NULL,
    "credits" DECIMAL(28,6) NOT NULL,
    "appliedCount" INTEGER NOT NULL,
    "balances" JSONB NOT NULL,

    CONSTRAINT "AdjustedSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdjustmentPlan_decisionId_idx" ON "AdjustmentPlan"("decisionId");

-- CreateIndex
CREATE INDEX "AdjustmentPlan_firmId_engagementId_createdAt_idx" ON "AdjustmentPlan"("firmId", "engagementId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AdjustmentPlan_firmId_actorId_requestId_key" ON "AdjustmentPlan"("firmId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "adjustment_plan_scope" ON "AdjustmentPlan"("firmId", "clientId", "engagementId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AdjustedSnapshot_planId_key" ON "AdjustedSnapshot"("planId");

-- CreateIndex
CREATE UNIQUE INDEX "AdjustedSnapshot_firmId_actorId_requestId_key" ON "AdjustedSnapshot"("firmId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "adjusted_snapshot_scope" ON "AdjustedSnapshot"("firmId", "clientId", "engagementId", "planId");

-- AddForeignKey
ALTER TABLE "AdjustmentPlan" ADD CONSTRAINT "AdjustmentPlan_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdjustmentPlan" ADD CONSTRAINT "adjustment_plan_source" FOREIGN KEY ("firmId", "clientId", "engagementId", "decisionId") REFERENCES "PeriodSourceDecision"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AdjustedSnapshot" ADD CONSTRAINT "AdjustedSnapshot_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdjustedSnapshot" ADD CONSTRAINT "adjusted_snapshot_plan" FOREIGN KEY ("firmId", "clientId", "engagementId", "planId") REFERENCES "AdjustmentPlan"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "AdjustmentPlan" ADD CONSTRAINT plan_intent CHECK (
  "requestHash" ~ '^[a-f0-9]{64}$' AND "reviewBasis" ~ '^[a-f0-9]{64}$'
  AND btrim(reason) <> '' AND btrim("evidenceReference") <> ''
  AND jsonb_typeof(members) = 'array' AND jsonb_array_length(members) <= 100);
ALTER TABLE "AdjustedSnapshot" ADD CONSTRAINT snapshot_intent CHECK (
  "requestHash" ~ '^[a-f0-9]{64}$' AND "reviewBasis" ~ '^[a-f0-9]{64}$'
  AND btrim(reason) <> '' AND btrim("evidenceReference") <> ''
  AND "membershipDigest" ~ '^[a-f0-9]{64}$' AND "resultHash" ~ '^[a-f0-9]{64}$'
  AND debits = credits AND debits >= 0 AND "appliedCount" BETWEEN 0 AND 100
  AND jsonb_typeof(balances) = 'array' AND jsonb_array_length(balances) BETWEEN 1 AND 20000);
CREATE TRIGGER retain_plan BEFORE UPDATE OR DELETE OR TRUNCATE ON "AdjustmentPlan"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_snapshot BEFORE UPDATE OR DELETE OR TRUNCATE ON "AdjustedSnapshot"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION validate_plan_members(members jsonb, decision uuid) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF jsonb_array_length(members) <> (
    SELECT count(DISTINCT j.id) FROM jsonb_array_elements(members) m
    JOIN "AdjustmentJournal" j ON j.id = (m->>'journalId')::uuid AND j.version = (m->>'revision')::integer
    JOIN "PeriodJournalCreation" c ON c."journalId" = j.id AND c."decisionId" = decision
    JOIN LATERAL (SELECT * FROM "JournalReflection" r WHERE r."journalId" = j.id ORDER BY r.sequence DESC LIMIT 1) r ON true
    WHERE j.status = 'POSTED' AND r.revision = j.version AND r.id = (m->>'reflectionId')::uuid
      AND r.state = m->>'state' AND r.state IN ('NOT_REFLECTED','REFLECTED','NOT_APPLICABLE')
  ) THEN RAISE EXCEPTION 'Plan membership requires unique posted revisions and current source decisions'; END IF;
END $$;
CREATE FUNCTION check_plan_members() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM validate_plan_members(NEW.members, NEW."decisionId");
  RETURN NEW;
END $$;
CREATE TRIGGER check_members BEFORE INSERT ON "AdjustmentPlan" FOR EACH ROW EXECUTE FUNCTION check_plan_members();

CREATE FUNCTION check_adjusted_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE p "AdjustmentPlan"; dataset uuid; expected jsonb;
BEGIN
  SELECT * INTO STRICT p FROM "AdjustmentPlan" WHERE id = NEW."planId";
  PERFORM validate_plan_members(p.members, p."decisionId");
  SELECT "datasetId" INTO STRICT dataset FROM "PeriodSourceDecision" WHERE id = p."decisionId";
  IF NEW."appliedCount" <> (SELECT count(*) FROM jsonb_array_elements(p.members) m WHERE m->>'state' = 'NOT_REFLECTED')
    THEN RAISE EXCEPTION 'Incorrect adjusted membership count'; END IF;
  WITH delta AS (
    SELECT l."accountCode", sum(l.debit - l.credit) AS amount FROM jsonb_array_elements(p.members) m
    JOIN "AdjustmentJournalLine" l ON l."journalId" = (m->>'journalId')::uuid AND l."draftRevision" = (m->>'revision')::integer
    WHERE m->>'state' = 'NOT_REFLECTED' GROUP BY l."accountCode"
  ), adjusted AS (
    SELECT r."accountCode", (r.amount + coalesce(d.amount, 0))::numeric(28,6) AS amount FROM "PeriodDatasetRow" r
    LEFT JOIN delta d ON d."accountCode" = r."accountCode" WHERE r."datasetId" = dataset
  )
  SELECT jsonb_object_agg("accountCode", amount::text) INTO expected FROM adjusted;
  IF (SELECT count(*) FROM jsonb_object_keys(expected)) <> jsonb_array_length(NEW.balances)
    OR expected IS DISTINCT FROM (SELECT jsonb_object_agg(b->>'accountCode', b->>'amount') FROM jsonb_array_elements(NEW.balances) b)
    OR NEW.debits <> (SELECT sum(greatest(value::numeric,0)) FROM jsonb_each_text(expected))
    OR NEW."resultHash" <> (SELECT encode(sha256(convert_to(string_agg((b->>'accountCode') || '|' || (b->>'amount'), E'\n' ORDER BY pos), 'UTF8')), 'hex')
        FROM jsonb_array_elements(NEW.balances) WITH ORDINALITY AS entries(b, pos))
    THEN RAISE EXCEPTION 'Adjusted snapshot does not match its exact source and posted revisions'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_snapshot BEFORE INSERT ON "AdjustedSnapshot" FOR EACH ROW EXECUTE FUNCTION check_adjusted_snapshot();
COMMIT;
