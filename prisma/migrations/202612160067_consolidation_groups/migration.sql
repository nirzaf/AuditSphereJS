BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE'
));
-- CreateTable
CREATE TABLE "ConsolidationGroup" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "name" VARCHAR(300) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsolidationGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsolidationGrant" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "grantedByUserId" UUID NOT NULL,
    "grantedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3),
    "role" TEXT NOT NULL,

    CONSTRAINT "ConsolidationGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsolidationRevocation" (
    "grantId" UUID NOT NULL,
    "revokedByUserId" UUID NOT NULL,
    "revokedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsolidationRevocation_pkey" PRIMARY KEY ("grantId")
);

-- CreateTable
CREATE TABLE "ConsolidationMember" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "controlMethod" VARCHAR(100) NOT NULL,
    "ownershipPercent" DECIMAL(9,6) NOT NULL,
    "economicInterestPercent" DECIMAL(9,6) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsolidationMember_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationGroup_firmId_id_key" ON "ConsolidationGroup"("firmId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationGroup_firmId_code_key" ON "ConsolidationGroup"("firmId", "code");

-- CreateIndex
CREATE INDEX "ConsolidationGrant_firmId_userId_groupId_idx" ON "ConsolidationGrant"("firmId", "userId", "groupId");

-- CreateIndex
CREATE INDEX "ConsolidationMember_groupId_effectiveFrom_clientId_id_idx" ON "ConsolidationMember"("groupId", "effectiveFrom" DESC, "clientId", "id");

-- AddForeignKey
ALTER TABLE "ConsolidationGroup" ADD CONSTRAINT "ConsolidationGroup_firmId_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationGroup" ADD CONSTRAINT "ConsolidationGroup_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationGrant" ADD CONSTRAINT "ConsolidationGrant_firmId_groupId_fkey" FOREIGN KEY ("firmId", "groupId") REFERENCES "ConsolidationGroup"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationGrant" ADD CONSTRAINT "ConsolidationGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationGrant" ADD CONSTRAINT "ConsolidationGrant_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationRevocation" ADD CONSTRAINT "ConsolidationRevocation_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "ConsolidationGrant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationRevocation" ADD CONSTRAINT "ConsolidationRevocation_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationMember" ADD CONSTRAINT "ConsolidationMember_firmId_groupId_fkey" FOREIGN KEY ("firmId", "groupId") REFERENCES "ConsolidationGroup"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationMember" ADD CONSTRAINT "ConsolidationMember_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationMember" ADD CONSTRAINT "ConsolidationMember_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "ConsolidationGroup" ADD CHECK (btrim(code) <> '' AND btrim(name) <> '');
ALTER TABLE "ConsolidationGrant" ADD CHECK (role IN ('READ','MANAGE') AND "expiresAt" > "grantedAt");
ALTER TABLE "ConsolidationMember"
  ADD CHECK ("effectiveTo" >= "effectiveFrom"),
  ADD CHECK (btrim("controlMethod") <> '' AND btrim("evidenceReference") <> ''),
  ADD CHECK ("ownershipPercent" BETWEEN 0 AND 100 AND "economicInterestPercent" BETWEEN 0 AND 100),
  ADD CONSTRAINT member_interval_exclusive EXCLUDE USING gist
    ("groupId" WITH =, "clientId" WITH =, daterange("effectiveFrom", "effectiveTo", '[]') WITH &&);

-- Revocation serializes with group reads and writes even when issued outside the UI.
CREATE FUNCTION fence_group_revocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM f.id FROM "Firm" f JOIN "ConsolidationGrant" g ON g."firmId" = f.id
    WHERE g.id = NEW."grantId" FOR UPDATE OF f;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fence_revocation BEFORE INSERT ON "ConsolidationRevocation" FOR EACH ROW EXECUTE FUNCTION fence_group_revocation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ConsolidationGroup" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ConsolidationGrant" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ConsolidationMember" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ConsolidationRevocation" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
