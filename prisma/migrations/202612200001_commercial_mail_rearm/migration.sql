-- Operator re-arm of refused commercial mail (source OperationCommandWorkspace Retry over a
-- CommercialMailDeliveryHandler operation). A re-arm is retained evidence that an Administrator reviewed one
-- exact refused attempt (BLOCKED before dispatch, or REJECTED by the provider) and allowed one more attempt.
-- An UNKNOWN outcome is never re-armed: the source reconciles it and never resends.
CREATE TABLE "CommercialMailRearm" (
  "id"                UUID           NOT NULL,
  "firmId"            UUID           NOT NULL,
  "notificationId"    UUID           NOT NULL,
  "afterSequence"     INTEGER        NOT NULL,
  "requestedByUserId" UUID           NOT NULL,
  "createdAt"         TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "CommercialMailRearm_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CommercialMailRearm_notification_fkey" FOREIGN KEY ("firmId", "notificationId")
    REFERENCES "CommercialNotification"("firmId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "CommercialMailRearm_attempt_fkey" FOREIGN KEY ("firmId", "notificationId", "afterSequence")
    REFERENCES "CommercialMailDeliveryAttempt"("firmId", "notificationId", "sequence") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "CommercialMailRearm_user_fkey" FOREIGN KEY ("requestedByUserId")
    REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "CommercialMailRearm_sequence_check" CHECK ("afterSequence" >= 1)
);
-- One re-arm per refused attempt.
CREATE UNIQUE INDEX "CommercialMailRearm_attempt_key" ON "CommercialMailRearm"("firmId", "notificationId", "afterSequence");
CREATE UNIQUE INDEX "CommercialMailRearm_firmId_id_key" ON "CommercialMailRearm"("firmId", "id");

CREATE FUNCTION guard_commercial_mail_rearm() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Commercial mail re-arms are retained and immutable';
  END IF;
  PERFORM 1 FROM "CommercialNotification" n WHERE n."firmId" = NEW."firmId" AND n."id" = NEW."notificationId" FOR UPDATE;
  SELECT a."sequence", a."state" INTO latest FROM "CommercialMailDeliveryAttempt" a
    WHERE a."firmId" = NEW."firmId" AND a."notificationId" = NEW."notificationId"
    ORDER BY a."sequence" DESC LIMIT 1;
  IF latest IS NULL OR latest."sequence" <> NEW."afterSequence" OR latest."state" NOT IN ('BLOCKED', 'REJECTED') THEN
    RAISE EXCEPTION 'A re-arm follows the latest attempt only when it was refused';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "CommercialNotification" n WHERE n."firmId" = NEW."firmId" AND n."id" = NEW."notificationId"
       AND n."deliveryState" IN ('QUEUED', 'REJECTED')) THEN
    RAISE EXCEPTION 'Only queued or rejected commercial mail can be re-armed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER commercial_mail_rearm_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "CommercialMailRearm"
  FOR EACH ROW EXECUTE FUNCTION guard_commercial_mail_rearm();

-- A later attempt is allowed only after a re-arm of the attempt before it.
CREATE OR REPLACE FUNCTION guard_commercial_mail_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Commercial mail delivery attempts are retained';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."state" NOT IN ('STARTED', 'BLOCKED') THEN
      RAISE EXCEPTION 'A commercial mail attempt starts STARTED or is recorded BLOCKED';
    END IF;
    IF NEW."sequence" <> COALESCE((SELECT max(a."sequence") FROM "CommercialMailDeliveryAttempt" a
         WHERE a."firmId" = NEW."firmId" AND a."notificationId" = NEW."notificationId"), 0) + 1 THEN
      RAISE EXCEPTION 'Commercial mail attempts are numbered in order';
    END IF;
    IF NEW."state" = 'STARTED' AND NOT EXISTS (SELECT 1 FROM "CommercialNotification" n
         WHERE n."firmId" = NEW."firmId" AND n."id" = NEW."notificationId" AND n."deliveryState" = 'DISPATCHED') THEN
      RAISE EXCEPTION 'A started commercial mail attempt needs its notification DISPATCHED';
    END IF;
    IF NEW."sequence" > 1 AND NOT EXISTS (SELECT 1 FROM "CommercialMailRearm" r
         WHERE r."firmId" = NEW."firmId" AND r."notificationId" = NEW."notificationId" AND r."afterSequence" = NEW."sequence" - 1) THEN
      RAISE EXCEPTION 'A repeated commercial mail attempt needs an operator re-arm';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."state" <> 'STARTED' THEN
    RAISE EXCEPTION 'A finished commercial mail attempt is immutable';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."notificationId" <> OLD."notificationId"
     OR NEW."sequence" <> OLD."sequence" OR NEW."startedAt" <> OLD."startedAt" OR NEW."leaseExpiresAt" <> OLD."leaseExpiresAt"
     OR NEW."state" NOT IN ('ACCEPTED', 'REJECTED', 'UNKNOWN') THEN
    RAISE EXCEPTION 'A started commercial mail attempt only records its outcome';
  END IF;
  RETURN NEW;
END;
$$;

-- The operator command event names the re-arm it recorded, in place of a background operation event.
ALTER TABLE "OperatorCommandEvent" ADD COLUMN "commercialMailRearmId" UUID;
ALTER TABLE "OperatorCommandEvent" ADD CONSTRAINT "OperatorCommandEvent_commercialMailRearm_fkey"
  FOREIGN KEY ("firmId", "commercialMailRearmId") REFERENCES "CommercialMailRearm"("firmId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "OperatorCommandEvent" DROP CONSTRAINT "OperatorCommandEvent_action_shape_check";
ALTER TABLE "OperatorCommandEvent" ADD CONSTRAINT "OperatorCommandEvent_action_shape_check" CHECK (
  ("action" IN ('RETRY', 'CANCEL') AND "operationId" IS NOT NULL AND "operationEventId" IS NOT NULL AND "recoverySessionId" IS NULL
     AND "commercialMailRearmId" IS NULL) OR
  ("action" = 'RETRY' AND "operationId" IS NULL AND "operationEventId" IS NULL AND "recoverySessionId" IS NULL
     AND "commercialMailRearmId" IS NOT NULL) OR
  ("action" = 'LIFT_QUARANTINE' AND "operationId" IS NULL AND "operationEventId" IS NULL AND "commercialMailRearmId" IS NULL) OR
  ("action" = 'APPROVE_RECOVERY_RESTART' AND "operationId" IS NULL AND "operationEventId" IS NULL AND "recoverySessionId" IS NOT NULL
     AND "commercialMailRearmId" IS NULL));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "CommercialMailRearm" TO auditsphere_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT SELECT ON "CommercialMailRearm" TO auditsphere_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_report') THEN
    GRANT SELECT ON "CommercialMailRearm" TO auditsphere_report;
  END IF;
END $$;
