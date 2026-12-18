-- Operator commands for background operations (source OperationCommandWorkspace, OperationRecoveryService,
-- firm_safety_states, recovery_sessions, operation_events, operator_command_events and operator_command_receipts;
-- docs/parity D-P68). Supersedes docs/parity/handoff/2026-12-17-operator-commands-dependency.md.
-- Every recovery action needs a current preview, explicit assent and an immutable receipt. Evidence rows are
-- append-only; a receipt records a local operator transition, never a successful provider effect.

ALTER TABLE background_operations
  ADD COLUMN "operatorRevision" BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN "rearmedAt" TIMESTAMPTZ(6),
  ADD COLUMN "cancellationDisposition" VARCHAR(2000),
  ADD CONSTRAINT background_operations_operator_check CHECK (
    "operatorRevision" >= 1 AND
    ("cancellationDisposition" IS NULL OR
      ("state" = 'CANCELLED' AND length(btrim("cancellationDisposition")) BETWEEN 1 AND 2000)));

CREATE TABLE "FirmOperationSafety" (
  "firmId" UUID NOT NULL PRIMARY KEY REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "operatingMode" VARCHAR(30) NOT NULL DEFAULT 'LOCAL_ONLY',
  "deploymentEpoch" BIGINT NOT NULL DEFAULT 1,
  "recoveryEpoch" BIGINT NOT NULL DEFAULT 0,
  "policyGeneration" BIGINT NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "FirmOperationSafety_values_check" CHECK (
    "operatingMode" IN ('LOCAL_ONLY', 'RECOVERY_QUARANTINE') AND
    "deploymentEpoch" >= 1 AND "recoveryEpoch" >= 0 AND "policyGeneration" >= 1)
);
-- Every firm has its persisted safety state from creation (source FirmSafetyStateBootstrapBackfill and onboarding).
INSERT INTO "FirmOperationSafety" ("firmId") SELECT "id" FROM "Firm" ON CONFLICT ("firmId") DO NOTHING;
CREATE FUNCTION firm_operation_safety_bootstrap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "FirmOperationSafety" ("firmId") VALUES (NEW."id") ON CONFLICT ("firmId") DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER firm_operation_safety_bootstrapped AFTER INSERT ON "Firm"
  FOR EACH ROW EXECUTE FUNCTION firm_operation_safety_bootstrap();

CREATE TABLE "OperationRecoverySession" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "restorePoint" VARCHAR(500) NOT NULL,
  "externalEpoch" BIGINT NOT NULL,
  "reconciliationScope" VARCHAR(2000) NOT NULL,
  "findings" VARCHAR(10000) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "approvedRestartAt" TIMESTAMPTZ(6),
  "approvedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "OperationRecoverySession_values_check" CHECK (
    "externalEpoch" >= 1 AND length(btrim("restorePoint")) >= 1 AND length(btrim("reconciliationScope")) >= 1 AND
    length(btrim("findings")) >= 1 AND ("approvedRestartAt" IS NULL) = ("approvedByUserId" IS NULL))
);
CREATE UNIQUE INDEX "OperationRecoverySession_firmId_externalEpoch_key" ON "OperationRecoverySession"("firmId", "externalEpoch");

-- A session's identity never changes; only its findings may be updated, once, by the restart approval.
CREATE FUNCTION operation_recovery_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD."approvedRestartAt" IS NOT NULL OR NEW."approvedRestartAt" IS NULL OR
     NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."restorePoint" <> OLD."restorePoint" OR
     NEW."externalEpoch" <> OLD."externalEpoch" OR NEW."reconciliationScope" <> OLD."reconciliationScope" OR
     NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Recovery sessions change only through one restart approval.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER operation_recovery_session_guarded BEFORE UPDATE OR DELETE ON "OperationRecoverySession"
  FOR EACH ROW EXECUTE FUNCTION operation_recovery_session_guard();

CREATE TABLE "BackgroundOperationEvent" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "operationId" UUID NOT NULL REFERENCES background_operations("id") ON DELETE RESTRICT,
  "kind" VARCHAR(100) NOT NULL,
  "executorUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "BackgroundOperationEvent_kind_check" CHECK ("kind" IN ('operation.recovery-retry.v1', 'operation.cancelled.v1'))
);
CREATE INDEX "BackgroundOperationEvent_operationId_occurredAt_idx" ON "BackgroundOperationEvent"("operationId", "occurredAt");

CREATE TABLE "OperatorCommandEvent" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "actorId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "actorEpoch" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "action" VARCHAR(40) NOT NULL,
  "operationId" UUID REFERENCES background_operations("id") ON DELETE RESTRICT,
  "operationEventId" UUID REFERENCES "BackgroundOperationEvent"("id") ON DELETE RESTRICT,
  "recoverySessionId" UUID REFERENCES "OperationRecoverySession"("id") ON DELETE RESTRICT,
  "beforeJson" TEXT NOT NULL,
  "afterJson" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "OperatorCommandEvent_values_check" CHECK (
    "actorEpoch" >= 1 AND "requestId" <> '00000000-0000-0000-0000-000000000000' AND "requestHash" ~ '^[0-9a-f]{64}$' AND
    "action" IN ('RETRY', 'CANCEL', 'LIFT_QUARANTINE', 'APPROVE_RECOVERY_RESTART') AND
    length("beforeJson") BETWEEN 1 AND 150000 AND length("afterJson") BETWEEN 1 AND 150000 AND
    jsonb_typeof("beforeJson"::jsonb) = 'object' AND jsonb_typeof("afterJson"::jsonb) = 'object'),
  CONSTRAINT "OperatorCommandEvent_action_shape_check" CHECK (
    ("action" IN ('RETRY', 'CANCEL') AND "operationId" IS NOT NULL AND "operationEventId" IS NOT NULL AND "recoverySessionId" IS NULL) OR
    ("action" = 'LIFT_QUARANTINE' AND "operationId" IS NULL AND "operationEventId" IS NULL) OR
    ("action" = 'APPROVE_RECOVERY_RESTART' AND "operationId" IS NULL AND "operationEventId" IS NULL AND "recoverySessionId" IS NOT NULL))
);
CREATE UNIQUE INDEX "OperatorCommandEvent_firmId_actorId_requestId_key" ON "OperatorCommandEvent"("firmId", "actorId", "requestId");
CREATE UNIQUE INDEX "OperatorCommandEvent_firmId_actorId_id_key" ON "OperatorCommandEvent"("firmId", "actorId", "id");

CREATE TABLE "OperatorCommandReceipt" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "actorEpoch" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "action" VARCHAR(40) NOT NULL,
  "eventId" UUID NOT NULL,
  "inputJson" TEXT NOT NULL,
  "previewJson" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "OperatorCommandReceipt_event_fkey" FOREIGN KEY ("firmId", "actorId", "eventId")
    REFERENCES "OperatorCommandEvent"("firmId", "actorId", "id") ON DELETE RESTRICT,
  CONSTRAINT "OperatorCommandReceipt_values_check" CHECK (
    "actorEpoch" >= 1 AND "requestId" <> '00000000-0000-0000-0000-000000000000' AND "requestHash" ~ '^[0-9a-f]{64}$' AND
    "action" IN ('RETRY', 'CANCEL', 'LIFT_QUARANTINE', 'APPROVE_RECOVERY_RESTART') AND
    length("inputJson") BETWEEN 1 AND 65000 AND length("previewJson") BETWEEN 1 AND 250000 AND
    jsonb_typeof("inputJson"::jsonb) = 'object' AND jsonb_typeof("previewJson"::jsonb) = 'object')
);
CREATE UNIQUE INDEX "OperatorCommandReceipt_firmId_actorId_requestId_key" ON "OperatorCommandReceipt"("firmId", "actorId", "requestId");
CREATE UNIQUE INDEX "OperatorCommandReceipt_firmId_eventId_key" ON "OperatorCommandReceipt"("firmId", "eventId");

CREATE FUNCTION operator_command_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Operator command evidence is immutable.' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER background_operation_event_immutable BEFORE UPDATE OR DELETE ON "BackgroundOperationEvent"
  FOR EACH ROW EXECUTE FUNCTION operator_command_evidence_guard();
CREATE TRIGGER operator_command_event_immutable BEFORE UPDATE OR DELETE ON "OperatorCommandEvent"
  FOR EACH ROW EXECUTE FUNCTION operator_command_evidence_guard();
CREATE TRIGGER operator_command_receipt_immutable BEFORE UPDATE OR DELETE ON "OperatorCommandReceipt"
  FOR EACH ROW EXECUTE FUNCTION operator_command_evidence_guard();
CREATE TRIGGER background_operation_event_no_truncate BEFORE TRUNCATE ON "BackgroundOperationEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION operator_command_evidence_guard();
CREATE TRIGGER operator_command_event_no_truncate BEFORE TRUNCATE ON "OperatorCommandEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION operator_command_evidence_guard();
CREATE TRIGGER operator_command_receipt_no_truncate BEFORE TRUNCATE ON "OperatorCommandReceipt"
  FOR EACH STATEMENT EXECUTE FUNCTION operator_command_evidence_guard();
