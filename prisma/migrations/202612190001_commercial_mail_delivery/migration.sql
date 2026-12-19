-- Commercial mail delivery attempts (source CommercialMailDeliveryHandler / CommercialMailDiscovery).
-- One row per delivery attempt of a queued CommercialNotification. A STARTED attempt is the
-- dispatch-authorization boundary: it is written in the same transaction that rechecks the artifact and
-- the recipient's current authority and marks the notification DISPATCHED. It ends exactly once as
-- ACCEPTED (provider receipt), REJECTED (definite refusal), UNKNOWN (ambiguous outcome or expired lease)
-- or BLOCKED (refused before dispatch, with a stable code). Attempts are retained.
CREATE TABLE "CommercialMailDeliveryAttempt" (
  "id"              UUID         NOT NULL,
  "firmId"          UUID         NOT NULL,
  "notificationId"  UUID         NOT NULL,
  "sequence"        INTEGER      NOT NULL,
  "state"           VARCHAR(16)  NOT NULL,
  "code"            VARCHAR(120),
  "providerReceipt" VARCHAR(500),
  "startedAt"       TIMESTAMPTZ(6) NOT NULL,
  "leaseExpiresAt"  TIMESTAMPTZ(6) NOT NULL,
  "completedAt"     TIMESTAMPTZ(6),
  CONSTRAINT "CommercialMailDeliveryAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CommercialMailDeliveryAttempt_notification_fkey" FOREIGN KEY ("firmId", "notificationId")
    REFERENCES "CommercialNotification"("firmId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "commercial_mail_attempt_check" CHECK (
    "sequence" >= 1
    AND "state" IN ('STARTED', 'ACCEPTED', 'REJECTED', 'UNKNOWN', 'BLOCKED')
    AND (("state" = 'STARTED') = ("completedAt" IS NULL))
    AND ("state" IN ('STARTED', 'ACCEPTED') OR ("code" IS NOT NULL AND "code" ~ '^[A-Z0-9_.:-]{1,120}$'))
    AND ("providerReceipt" IS NULL OR "state" = 'ACCEPTED')
    AND "leaseExpiresAt" > "startedAt"
    AND ("completedAt" IS NULL OR "completedAt" >= "startedAt")
  )
);

CREATE UNIQUE INDEX "CommercialMailDeliveryAttempt_sequence_key"
  ON "CommercialMailDeliveryAttempt"("firmId", "notificationId", "sequence");
-- At most one attempt of a notification is in flight.
CREATE UNIQUE INDEX "CommercialMailDeliveryAttempt_one_started"
  ON "CommercialMailDeliveryAttempt"("notificationId") WHERE "state" = 'STARTED';
CREATE INDEX "CommercialMailDeliveryAttempt_lease_idx"
  ON "CommercialMailDeliveryAttempt"("state", "leaseExpiresAt");

CREATE FUNCTION guard_commercial_mail_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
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

CREATE TRIGGER commercial_mail_attempt_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "CommercialMailDeliveryAttempt"
  FOR EACH ROW EXECUTE FUNCTION guard_commercial_mail_attempt();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT ON "CommercialMailDeliveryAttempt" TO auditsphere_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_report') THEN
    GRANT SELECT ON "CommercialMailDeliveryAttempt" TO auditsphere_report;
  END IF;
END $$;
