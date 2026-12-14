-- Client archive and restore history for the ported AuditSphere UI (source ClientLifecycleEvent).
CREATE TABLE "ClientLifecycleEvent" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "revision" BIGINT NOT NULL,
    "eventKind" VARCHAR(20) NOT NULL,
    "actorId" UUID NOT NULL,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientLifecycleEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientLifecycleEvent_kind_check" CHECK ("eventKind" IN ('ARCHIVED', 'RESTORED')),
    CONSTRAINT "ClientLifecycleEvent_revision_check" CHECK ("revision" >= 1)
);

CREATE UNIQUE INDEX "ClientLifecycleEvent_clientId_revision_key" ON "ClientLifecycleEvent"("clientId", "revision");

ALTER TABLE "ClientLifecycleEvent" ADD CONSTRAINT "ClientLifecycleEvent_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientLifecycleEvent" ADD CONSTRAINT "ClientLifecycleEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION prevent_client_lifecycle_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Client lifecycle events are append-only'; END;
$$;
CREATE TRIGGER client_lifecycle_append_only BEFORE UPDATE OR DELETE ON "ClientLifecycleEvent"
FOR EACH ROW EXECUTE FUNCTION prevent_client_lifecycle_mutation();
