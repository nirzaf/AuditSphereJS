BEGIN;
-- CreateTable
CREATE TABLE "ConsolidationOwnership" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "parentClientId" UUID NOT NULL,
    "childClientId" UUID NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "ownershipPercent" DECIMAL(9,6) NOT NULL,
    "economicInterestPercent" DECIMAL(9,6) NOT NULL,
    "controlAssessment" VARCHAR(100) NOT NULL,
    "method" VARCHAR(100) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsolidationOwnership_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ConsolidationOwnership_scopeId_effectiveFrom_id_idx" ON "ConsolidationOwnership"("scopeId", "effectiveFrom" DESC, "id");

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationOwnership_scopeId_parentClientId_childClientId_key" ON "ConsolidationOwnership"("scopeId", "parentClientId", "childClientId");

-- AddForeignKey
ALTER TABLE "ConsolidationOwnership" ADD CONSTRAINT "ConsolidationOwnership_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationOwnership" ADD CONSTRAINT "ConsolidationOwnership_firmId_groupId_scopeId_fkey" FOREIGN KEY ("firmId", "groupId", "scopeId") REFERENCES "ConsolidationScope"("firmId", "groupId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ConsolidationOwnership" ADD CONSTRAINT "ConsolidationOwnership_firmId_parentClientId_fkey" FOREIGN KEY ("firmId", "parentClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ConsolidationOwnership" ADD CONSTRAINT "ConsolidationOwnership_firmId_childClientId_fkey" FOREIGN KEY ("firmId", "childClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "ConsolidationOwnership"
  ADD CHECK ("parentClientId" <> "childClientId" AND ("effectiveTo" IS NULL OR "effectiveFrom" <= "effectiveTo")),
  ADD CHECK ("ownershipPercent" BETWEEN 0 AND 100 AND "economicInterestPercent" BETWEEN 0 AND 100),
  ADD CHECK (btrim("controlAssessment") <> '' AND btrim(method) <> '' AND btrim("evidenceReference") <> '');

-- Edges are immutable for the lifetime of a scope, including historical windows.
CREATE FUNCTION ownership_cycle(scope_id uuid, parent_id uuid, child_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE descendants(id) AS (
    SELECT child_id
    UNION
    SELECT o."childClientId" FROM "ConsolidationOwnership" o JOIN descendants d ON o."parentClientId" = d.id
      WHERE o."scopeId" = scope_id
  )
  SELECT EXISTS (SELECT FROM descendants WHERE id = parent_id)
$$;

CREATE FUNCTION validate_consolidation_ownership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM "Firm" WHERE id = NEW."firmId" FOR UPDATE;
  IF NOT EXISTS (SELECT FROM "ConsolidationScope" s JOIN "ClientReportingPeriod" p ON p.id = s."periodId"
    WHERE s.id = NEW."scopeId" AND s."groupId" = NEW."groupId" AND s."firmId" = NEW."firmId"
      AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId")
      AND 2 = (SELECT count(DISTINCT m."clientId") FROM "ConsolidationMember" m
        WHERE m."groupId" = s."groupId" AND m."clientId" IN (NEW."parentClientId", NEW."childClientId")
          AND m."effectiveFrom" <= p."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= p."startDate")
          AND m."effectiveFrom" <= NEW."effectiveFrom"
          AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= NEW."effectiveTo")))
    THEN RAISE EXCEPTION 'Ineligible ownership membership'; END IF;
  IF ownership_cycle(NEW."scopeId", NEW."parentClientId", NEW."childClientId")
    THEN RAISE EXCEPTION 'Circular ownership'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_ownership BEFORE INSERT ON "ConsolidationOwnership" FOR EACH ROW EXECUTE FUNCTION validate_consolidation_ownership();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ConsolidationOwnership" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
