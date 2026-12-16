BEGIN;
-- CreateTable
CREATE TABLE "ExternalPack" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "priorPackId" UUID,
    "version" INTEGER NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "framework" VARCHAR(100) NOT NULL,
    "reportingCurrency" CHAR(3) NOT NULL,
    "periodBasis" VARCHAR(100) NOT NULL,
    "taxonomyVersion" VARCHAR(100) NOT NULL,
    "mappingVersion" VARCHAR(100) NOT NULL,
    "sourceReference" VARCHAR(2000) NOT NULL,
    "rawSourceHash" CHAR(64) NOT NULL,
    "normalizedSourceDigest" CHAR(64) NOT NULL,
    "packDigest" CHAR(64) NOT NULL,
    "declaredSignedTotal" DECIMAL(19,6) NOT NULL,
    "compatibilityBridgeReference" VARCHAR(2000) NOT NULL,
    "bridgeRequired" BOOLEAN NOT NULL,
    "submittedByUserId" UUID NOT NULL,
    "submittedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lines" JSONB NOT NULL,

    CONSTRAINT "ExternalPack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalPackDecision" (
    "id" UUID NOT NULL,
    "packId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "evidence" VARCHAR(2000) NOT NULL,
    "actorId" UUID NOT NULL,
    "decidedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalPackDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExternalPack_priorPackId_key" ON "ExternalPack"("priorPackId");

-- CreateIndex
CREATE INDEX "ExternalPack_scopeId_submittedAt_id_idx" ON "ExternalPack"("scopeId", "submittedAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ExternalPack_scopeId_clientId_version_key" ON "ExternalPack"("scopeId", "clientId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalPackDecision_packId_action_key" ON "ExternalPackDecision"("packId", "action");

-- AddForeignKey
ALTER TABLE "ExternalPack" ADD CONSTRAINT "ExternalPack_firmId_groupId_scopeId_fkey" FOREIGN KEY ("firmId", "groupId", "scopeId") REFERENCES "ConsolidationScope"("firmId", "groupId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ExternalPack" ADD CONSTRAINT "ExternalPack_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ExternalPack" ADD CONSTRAINT "ExternalPack_priorPackId_fkey" FOREIGN KEY ("priorPackId") REFERENCES "ExternalPack"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ExternalPack" ADD CONSTRAINT "ExternalPack_submittedByUserId_fkey" FOREIGN KEY ("submittedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalPackDecision" ADD CONSTRAINT "ExternalPackDecision_packId_fkey" FOREIGN KEY ("packId") REFERENCES "ExternalPack"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ExternalPackDecision" ADD CONSTRAINT "ExternalPackDecision_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ExternalPack"
  ADD CHECK ("periodStart" <= "periodEnd" AND "reportingCurrency" ~ '^[A-Z]{3}$'),
  ADD CHECK ("rawSourceHash" ~ '^[a-f0-9]{64}$' AND "normalizedSourceDigest" ~ '^[a-f0-9]{64}$' AND "packDigest" ~ '^[a-f0-9]{64}$'),
  ADD CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 500),
  ADD CHECK ("declaredSignedTotal" <> 'NaN'::numeric AND (NOT "bridgeRequired" OR btrim("compatibilityBridgeReference") <> '')),
  ADD CHECK ((version = 1 AND "priorPackId" IS NULL AND NOT "bridgeRequired") OR (version > 1 AND "priorPackId" IS NOT NULL));
ALTER TABLE "ExternalPackDecision"
  ADD CHECK (action IN ('RECONCILE','RETURN','APPROVE') AND (action = 'APPROVE' OR btrim(evidence) <> ''));
CREATE UNIQUE INDEX external_pack_terminal ON "ExternalPackDecision" ("packId") WHERE action IN ('RETURN','APPROVE');

CREATE FUNCTION validate_external_pack() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM "Firm" WHERE id = NEW."firmId" FOR UPDATE;
  IF NOT EXISTS (SELECT FROM "ConsolidationScope" s JOIN "ClientReportingPeriod" p ON p.id = s."periodId"
    JOIN "ConsolidationMember" m ON m."groupId" = s."groupId" AND m."clientId" = NEW."clientId"
    WHERE s.id = NEW."scopeId" AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId")
      AND m."effectiveFrom" <= p."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= p."startDate")
      AND (NEW."reportingCurrency" = s."reportingCurrency" OR EXISTS (SELECT FROM "CurrencyConfiguration" c
        WHERE c.id = s."translationPolicyVersionId" AND c."functionalCurrency" = NEW."reportingCurrency")))
    THEN RAISE EXCEPTION 'Invalid external pack perimeter'; END IF;
  IF NEW."priorPackId" IS NOT NULL AND NOT EXISTS (
    SELECT FROM "ExternalPack" p JOIN "ExternalPackDecision" d ON d."packId" = p.id AND d.action = 'RETURN'
    WHERE p.id = NEW."priorPackId" AND p."scopeId" = NEW."scopeId" AND p."clientId" = NEW."clientId"
      AND NEW.version = p.version + 1 AND NEW."bridgeRequired" = (p."periodStart" <> NEW."periodStart"
        OR p."periodEnd" <> NEW."periodEnd" OR p."periodBasis" <> NEW."periodBasis"))
    THEN RAISE EXCEPTION 'Invalid external pack lineage'; END IF;
  IF EXISTS (SELECT FROM jsonb_array_elements(NEW.lines) l WHERE l->>'currency' IS DISTINCT FROM NEW."reportingCurrency"
      OR coalesce(l->>'amount','') !~ '^-?[0-9]{1,13}[.][0-9]{6}$'
      OR coalesce(btrim(l->>'taxonomyCode'),'') = '' OR coalesce(btrim(l->>'sourceLineReference'),'') = '')
    OR (SELECT sum((l->>'amount')::numeric) FROM jsonb_array_elements(NEW.lines) l) <> NEW."declaredSignedTotal"
    THEN RAISE EXCEPTION 'External pack lines do not reconcile'; END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION validate_external_pack_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM f.id FROM "Firm" f JOIN "ExternalPack" p ON f.id = p."firmId" WHERE p.id = NEW."packId" FOR UPDATE OF f;
  IF NOT EXISTS (SELECT FROM "ExternalPack" p JOIN "ConsolidationScope" s ON s.id = p."scopeId"
      WHERE p.id = NEW."packId" AND p."submittedByUserId" <> NEW."actorId"
        AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId"))
    OR EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = NEW."packId" AND action IN ('APPROVE','RETURN'))
    OR (NEW.action = 'APPROVE' AND NOT EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = NEW."packId" AND action = 'RECONCILE'))
    THEN RAISE EXCEPTION 'External pack decision requires current independent review'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_pack BEFORE INSERT ON "ExternalPack" FOR EACH ROW EXECUTE FUNCTION validate_external_pack();
CREATE TRIGGER check_pack_decision BEFORE INSERT ON "ExternalPackDecision" FOR EACH ROW EXECUTE FUNCTION validate_external_pack_decision();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ExternalPack" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ExternalPackDecision" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
