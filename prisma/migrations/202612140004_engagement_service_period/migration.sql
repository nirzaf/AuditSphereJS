-- Source-parity service route, service profile and reporting period on engagements.
-- Existing engagements keep NULL; new engagement creation records all of them.
-- createdAt is backfilled with the migration time for rows that predate it.
ALTER TABLE "Engagement"
  ADD COLUMN "serviceRoute" VARCHAR(50),
  ADD COLUMN "serviceProfileId" VARCHAR(100),
  ADD COLUMN "periodStart" DATE,
  ADD COLUMN "periodEnd" DATE,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "Engagement"
  ADD CONSTRAINT "Engagement_period_order_check" CHECK ("periodStart" IS NULL OR "periodEnd" IS NULL OR "periodStart" <= "periodEnd"),
  ADD CONSTRAINT "Engagement_service_route_length_check" CHECK ("serviceRoute" IS NULL OR char_length(btrim("serviceRoute")) BETWEEN 2 AND 50);
