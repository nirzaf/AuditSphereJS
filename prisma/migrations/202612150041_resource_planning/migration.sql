-- Practice resource planning (source ResourcePlanning, ResourcePlanningReceipts and StaffCertificationReviewEvidence,
-- docs/parity D-P30): staff profiles, certifications with independent administrative review, availability, week
-- allocations to staffed engagements, and append-only receipts for reviewed planning commands. Planning data is not
-- evidence and grants no role; certification reviews and receipts are retained evidence and never change.
CREATE TABLE "StaffProfile" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "department" VARCHAR(100) NOT NULL,
  "skills" TEXT NOT NULL,
  "weeklyCapacityMinutes" INTEGER NOT NULL,
  "targetUtilizationPercent" DECIMAL(5, 2) NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  "updatedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "StaffProfile_firmId_userId_key" UNIQUE ("firmId", "userId"),
  CONSTRAINT "StaffProfile_values_check" CHECK (
    "weeklyCapacityMinutes" BETWEEN 0 AND 4800 AND "targetUtilizationPercent" BETWEEN 0 AND 100 AND
    length("department") > 0 AND "department" = btrim("department"))
);

CREATE TABLE "StaffCertification" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "name" VARCHAR(100) NOT NULL,
  "issuer" VARCHAR(200),
  "expiresOn" DATE,
  "recordedAt" TIMESTAMPTZ(6) NOT NULL,
  "recordedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "StaffCertification_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "StaffCertification_values_check" CHECK (length("name") > 0)
);
CREATE INDEX "StaffCertification_firmId_userId_idx" ON "StaffCertification"("firmId", "userId");

CREATE TABLE "StaffCertificationReview" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "certificationId" UUID NOT NULL,
  "revision" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "requestDigest" VARCHAR(64) NOT NULL,
  "subjectUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "sourceName" VARCHAR(100) NOT NULL,
  "sourceIssuer" VARCHAR(200),
  "sourceExpiresOn" DATE,
  "sourceRecordedAt" TIMESTAMPTZ(6) NOT NULL,
  "sourceRecordedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "sourceDigest" VARCHAR(64) NOT NULL,
  "decision" VARCHAR(16) NOT NULL,
  "reviewedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "reviewedAt" TIMESTAMPTZ(6) NOT NULL,
  "evidenceReference" VARCHAR(1000) NOT NULL,
  "reason" VARCHAR(4000) NOT NULL,
  CONSTRAINT "StaffCertificationReview_firmId_certificationId_revision_key" UNIQUE ("firmId", "certificationId", "revision"),
  CONSTRAINT "StaffCertificationReview_firmId_requestId_key" UNIQUE ("firmId", "requestId"),
  CONSTRAINT "StaffCertificationReview_certification_fkey" FOREIGN KEY ("firmId", "certificationId")
    REFERENCES "StaffCertification"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "StaffCertificationReview_values_check" CHECK (
    "revision" >= 1 AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "requestDigest" ~ '^[0-9a-f]{64}$' AND "sourceDigest" ~ '^[0-9a-f]{64}$' AND
    "decision" IN ('VERIFIED', 'REJECTED', 'REVOKED') AND length(trim("sourceName")) > 0 AND length(trim("reason")) > 0 AND
    ("decision" <> 'VERIFIED' OR length(trim("evidenceReference")) > 0) AND "reviewedAt" >= "sourceRecordedAt" AND
    "reviewedByUserId" <> "subjectUserId" AND "reviewedByUserId" <> "sourceRecordedByUserId")
);

CREATE TABLE "StaffAvailability" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "startDate" DATE NOT NULL,
  "endDate" DATE NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "minutesPerDay" INTEGER NOT NULL,
  "recordedAt" TIMESTAMPTZ(6) NOT NULL,
  "recordedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "StaffAvailability_values_check" CHECK (
    "endDate" >= "startDate" AND "minutesPerDay" BETWEEN 1 AND 1440 AND "kind" IN ('LEAVE', 'TRAINING', 'PUBLIC_HOLIDAY'))
);
CREATE INDEX "StaffAvailability_firmId_userId_startDate_idx" ON "StaffAvailability"("firmId", "userId", "startDate");

CREATE TABLE "StaffAllocation" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "weekStart" DATE NOT NULL,
  "phase" VARCHAR(30) NOT NULL,
  "riskArea" VARCHAR(100) NOT NULL,
  "plannedMinutes" INTEGER NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  "updatedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "StaffAllocation_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "StaffAllocation_slot_key" UNIQUE ("firmId", "engagementId", "userId", "weekStart", "phase", "riskArea"),
  CONSTRAINT "StaffAllocation_values_check" CHECK (
    "plannedMinutes" BETWEEN 1 AND 4800 AND extract(dow FROM "weekStart") = 0 AND
    "phase" IN ('PLANNING', 'FIELDWORK', 'COMPLETION', 'REPORTING', 'UNASSIGNED') AND
    "riskArea" = btrim("riskArea") AND length("riskArea") <= 100)
);
CREATE INDEX "StaffAllocation_firmId_weekStart_idx" ON "StaffAllocation"("firmId", "weekStart");

CREATE TABLE "ResourcePlanningReceipt" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "actorId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "actorGeneration" VARCHAR(32) NOT NULL,
  "targetUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "requestId" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "requestHash" VARCHAR(64) NOT NULL,
  "reviewBasis" VARCHAR(64) NOT NULL,
  "previewJson" TEXT NOT NULL,
  "resourceId" UUID,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ResourcePlanningReceipt_firmId_actorId_requestId_key" UNIQUE ("firmId", "actorId", "requestId"),
  CONSTRAINT "ResourcePlanningReceipt_values_check" CHECK (
    length("actorGeneration") > 0 AND "kind" IN ('PROFILE', 'CERTIFICATION', 'AVAILABILITY', 'ALLOCATION') AND
    "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$' AND
    length("previewJson") BETWEEN 1 AND 100000 AND ("resourceId" IS NOT NULL OR "kind" = 'ALLOCATION'))
);

-- A certification is retained evidence once recorded: reviews bind to its exact snapshot.
CREATE FUNCTION staff_certification_retained() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'staff certifications are retained once recorded' USING ERRCODE = '23514'; END $$;
CREATE TRIGGER "StaffCertification_retained" BEFORE UPDATE OR DELETE ON "StaffCertification"
  FOR EACH ROW EXECUTE FUNCTION staff_certification_retained();

-- Source guard_staff_certification_review_insert: serialise on the firm, bind the exact source snapshot and the next
-- revision, and require current staff identities (here an active user whose role is not CLIENT).
CREATE FUNCTION staff_certification_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source "StaffCertification"%ROWTYPE; latest bigint;
BEGIN
  PERFORM 1 FROM "Firm" WHERE "id" = NEW."firmId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'certification review requires the firm' USING ERRCODE = '23514'; END IF;
  SELECT * INTO source FROM "StaffCertification" WHERE "firmId" = NEW."firmId" AND "id" = NEW."certificationId" FOR SHARE;
  IF NOT FOUND OR NEW."subjectUserId" IS DISTINCT FROM source."userId" OR NEW."sourceName" IS DISTINCT FROM source."name"
    OR NEW."sourceIssuer" IS DISTINCT FROM source."issuer" OR NEW."sourceExpiresOn" IS DISTINCT FROM source."expiresOn"
    OR NEW."sourceRecordedAt" IS DISTINCT FROM source."recordedAt"
    OR NEW."sourceRecordedByUserId" IS DISTINCT FROM source."recordedByUserId"
  THEN RAISE EXCEPTION 'certification review source snapshot differs' USING ERRCODE = '23514'; END IF;
  SELECT COALESCE(MAX("revision"), 0) INTO latest FROM "StaffCertificationReview"
    WHERE "firmId" = NEW."firmId" AND "certificationId" = NEW."certificationId";
  IF NEW."revision" <> latest + 1 OR (NEW."decision" = 'REVOKED' AND latest = 0)
  THEN RAISE EXCEPTION 'certification review head changed' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "User" WHERE "id" = NEW."reviewedByUserId" AND "active" AND "role" = 'ADMIN')
    OR (NEW."decision" = 'VERIFIED' AND NOT EXISTS (
      SELECT 1 FROM "User" WHERE "id" = NEW."subjectUserId" AND "active" AND "role" <> 'CLIENT'))
  THEN RAISE EXCEPTION 'certification review requires current staff identities' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "StaffCertificationReview_source_guard" BEFORE INSERT ON "StaffCertificationReview"
  FOR EACH ROW EXECUTE FUNCTION staff_certification_review_guard();
CREATE FUNCTION staff_certification_review_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'certification reviews are append-only' USING ERRCODE = '23514'; END $$;
CREATE TRIGGER "StaffCertificationReview_append_only" BEFORE UPDATE OR DELETE ON "StaffCertificationReview"
  FOR EACH ROW EXECUTE FUNCTION staff_certification_review_append_only();

-- Source enforce_resource_planning_receipt: the receipt names its exact reviewed preview, a current firm-wide planner
-- (here the Partner: an active APPROVER with a current grant naming no client or engagement, D-P30) and the resource the
-- command produced. Receipts never change afterwards.
CREATE FUNCTION resource_planning_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p jsonb := NEW."previewJson"::jsonb; f jsonb := p->'fields';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."actorId" AND u."active" AND u."role" = 'APPROVER'
      AND EXISTS (SELECT 1 FROM "RoleGrant" g WHERE g."userId" = u."id" AND g."firmId" = NEW."firmId"
        AND g."clientId" IS NULL AND g."engagementId" IS NULL AND g."revokedAt" IS NULL
        AND (g."expiresAt" IS NULL OR g."expiresAt" > transaction_timestamp())))
    OR NOT EXISTS (SELECT 1 FROM "User" t WHERE t."id" = NEW."targetUserId" AND t."active" AND t."role" <> 'CLIENT')
    OR (p->>'requestId')::uuid IS DISTINCT FROM NEW."requestId"
    OR (f->>'userId')::uuid IS DISTINCT FROM NEW."targetUserId"
    OR p->>'requestHash' IS DISTINCT FROM NEW."requestHash" OR p->>'reviewBasis' IS DISTINCT FROM NEW."reviewBasis"
    OR f->>'kind' IS DISTINCT FROM NEW."kind"
  THEN RAISE EXCEPTION 'planning receipt requires current firm-wide authority and exact review' USING ERRCODE = '23514'; END IF;
  IF NOT (
    (NEW."kind" = 'PROFILE' AND EXISTS (SELECT 1 FROM "StaffProfile" r WHERE r."id" = NEW."resourceId"
      AND r."firmId" = NEW."firmId" AND r."userId" = NEW."targetUserId" AND r."updatedByUserId" = NEW."actorId"
      AND r."department" = f->>'department' AND r."skills" = coalesce(f->>'skills', '')
      AND r."weeklyCapacityMinutes" = (f->>'weeklyCapacityMinutes')::integer
      AND r."targetUtilizationPercent" = (f->>'targetUtilizationPercent')::numeric))
    OR (NEW."kind" = 'CERTIFICATION' AND EXISTS (SELECT 1 FROM "StaffCertification" r WHERE r."id" = NEW."resourceId"
      AND r."firmId" = NEW."firmId" AND r."userId" = NEW."targetUserId" AND r."recordedByUserId" = NEW."actorId"
      AND r."name" = f->>'name' AND r."issuer" IS NULL AND r."expiresOn" IS NOT DISTINCT FROM (f->>'expiresOn')::date))
    OR (NEW."kind" = 'AVAILABILITY' AND EXISTS (SELECT 1 FROM "StaffAvailability" r WHERE r."id" = NEW."resourceId"
      AND r."firmId" = NEW."firmId" AND r."userId" = NEW."targetUserId" AND r."recordedByUserId" = NEW."actorId"
      AND r."startDate" = (f->>'startDate')::date AND r."endDate" = (f->>'endDate')::date
      AND r."kind" = f->>'availabilityKind' AND r."minutesPerDay" = (f->>'minutesPerDay')::integer))
    OR (NEW."kind" = 'ALLOCATION' AND NOT ((f->>'plannedMinutes')::integer > 0 AND f->>'phase' = 'UNASSIGNED')
      AND EXISTS (SELECT 1 FROM "Engagement" e JOIN "Membership" m ON m."firmId" = e."firmId" AND m."engagementId" = e."id"
        WHERE e."firmId" = NEW."firmId" AND e."id" = (f->>'engagementId')::uuid AND m."userId" = NEW."targetUserId"
          AND e."state" IN ('PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL',
            'DELIVERABLE_RELEASE'))
      AND (((f->>'plannedMinutes')::integer = 0 AND NEW."resourceId" IS NULL AND NOT EXISTS (
        SELECT 1 FROM "StaffAllocation" r WHERE r."firmId" = NEW."firmId" AND r."userId" = NEW."targetUserId"
          AND r."engagementId" = (f->>'engagementId')::uuid AND r."weekStart" = (f->>'weekStart')::date
          AND r."phase" = f->>'phase' AND r."riskArea" = coalesce(f->>'riskArea', '')))
        OR ((f->>'plannedMinutes')::integer > 0 AND EXISTS (SELECT 1 FROM "StaffAllocation" r
          WHERE r."id" = NEW."resourceId" AND r."firmId" = NEW."firmId" AND r."userId" = NEW."targetUserId"
            AND r."engagementId" = (f->>'engagementId')::uuid AND r."weekStart" = (f->>'weekStart')::date
            AND r."phase" = f->>'phase' AND r."riskArea" = coalesce(f->>'riskArea', '')
            AND r."plannedMinutes" = (f->>'plannedMinutes')::integer AND r."updatedByUserId" = NEW."actorId"))))
  ) THEN RAISE EXCEPTION 'planning receipt must name the exact resulting resource' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ResourcePlanningReceipt_guard" BEFORE INSERT ON "ResourcePlanningReceipt"
  FOR EACH ROW EXECUTE FUNCTION resource_planning_receipt_guard();
CREATE FUNCTION resource_planning_receipt_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'planning receipts are append-only' USING ERRCODE = '23514'; END $$;
CREATE TRIGGER "ResourcePlanningReceipt_append_only" BEFORE UPDATE OR DELETE ON "ResourcePlanningReceipt"
  FOR EACH ROW EXECUTE FUNCTION resource_planning_receipt_append_only();
