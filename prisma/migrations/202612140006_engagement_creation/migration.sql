-- Reviewed engagement creation for the ported AuditSphere UI (source EngagementCreationWorkspace).

-- Source ClientSafetyState.InputGeneration: advances when the client's maintained details change.
ALTER TABLE "Client" ADD COLUMN "inputGeneration" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "Client" ADD CONSTRAINT "Client_inputGeneration_check" CHECK ("inputGeneration" >= 1);

CREATE TABLE "EngagementCreation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorGeneration" VARCHAR(64) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "clientGeneration" BIGINT NOT NULL,
    "engagementGeneration" BIGINT NOT NULL,
    "fields" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "EngagementCreation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EngagementCreation_hash_check" CHECK ("requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "EngagementCreation_generation_check" CHECK ("clientGeneration" >= 1 AND "engagementGeneration" >= 1)
);

CREATE UNIQUE INDEX "EngagementCreation_engagementId_key" ON "EngagementCreation"("engagementId");
CREATE UNIQUE INDEX "EngagementCreation_firmId_actorId_requestId_key" ON "EngagementCreation"("firmId", "actorId", "requestId");

ALTER TABLE "EngagementCreation" ADD CONSTRAINT "EngagementCreation_engagementId_fkey" FOREIGN KEY ("engagementId") REFERENCES "Engagement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EngagementCreation" ADD CONSTRAINT "EngagementCreation_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- The receipt names the engagement's own firm and client, never another's.
ALTER TABLE "EngagementCreation" ADD CONSTRAINT "EngagementCreation_engagement_scope_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT;

-- Receipts are immutable once written.
CREATE FUNCTION prevent_engagement_creation_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Engagement creation receipts are append-only'; END;
$$;
CREATE TRIGGER engagement_creation_append_only BEFORE UPDATE OR DELETE ON "EngagementCreation"
FOR EACH ROW EXECUTE FUNCTION prevent_engagement_creation_mutation();
