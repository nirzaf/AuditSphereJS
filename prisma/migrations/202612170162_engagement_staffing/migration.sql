-- Engagement staffing (source StaffingService and StaffingChangeWorkspace, EngagementStaffAssignment and StaffingChange,
-- docs/parity D-P61). An assignment staffs one active internal user on one engagement at one of the four source staffing
-- levels. Its engagement membership and engagement-scoped grants carry the access; the assignment row is the staffing
-- record. Rows are never deleted, and the only change ever made is the one-time revocation stamp. A reviewed staffing
-- change leaves one append-only receipt per actor request.
CREATE TABLE "EngagementStaffAssignment" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "staffingLevel" VARCHAR(32) NOT NULL,
  "membershipRole" VARCHAR(16) NOT NULL,
  "assignedAt" TIMESTAMPTZ(6) NOT NULL,
  "assignedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "revokedAt" TIMESTAMPTZ(6),
  "revokedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "EngagementStaffAssignment_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "EngagementStaffAssignment_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "EngagementStaffAssignment_values_check" CHECK (
    (("staffingLevel" = 'ENGAGEMENT_PARTNER' AND "membershipRole" = 'APPROVER') OR
     ("staffingLevel" = 'AUDIT_MANAGER' AND "membershipRole" = 'REVIEWER') OR
     ("staffingLevel" IN ('SENIOR_AUDITOR', 'STAFF_ASSOCIATE') AND "membershipRole" = 'PREPARER')) AND
    "assignedByUserId" <> "userId" AND
    (("revokedAt" IS NULL AND "revokedByUserId" IS NULL) OR
     ("revokedAt" IS NOT NULL AND "revokedByUserId" IS NOT NULL AND "revokedAt" >= "assignedAt")))
);
-- Source rules: one active assignment per person and one active Engagement Partner per engagement.
CREATE UNIQUE INDEX "EngagementStaffAssignment_active_user_key"
  ON "EngagementStaffAssignment"("firmId", "engagementId", "userId") WHERE "revokedAt" IS NULL;
CREATE UNIQUE INDEX "EngagementStaffAssignment_active_partner_key"
  ON "EngagementStaffAssignment"("firmId", "engagementId") WHERE "revokedAt" IS NULL AND "staffingLevel" = 'ENGAGEMENT_PARTNER';

CREATE FUNCTION engagement_staff_assignment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'engagement staff assignments are retained' USING ERRCODE = '55000';
  END IF;
  IF OLD."revokedAt" IS NOT NULL OR NEW."revokedAt" IS NULL OR
     NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" <> OLD."clientId" OR
     NEW."engagementId" <> OLD."engagementId" OR NEW."userId" <> OLD."userId" OR NEW."staffingLevel" <> OLD."staffingLevel" OR
     NEW."membershipRole" <> OLD."membershipRole" OR NEW."assignedAt" <> OLD."assignedAt" OR
     NEW."assignedByUserId" <> OLD."assignedByUserId" THEN
    RAISE EXCEPTION 'an engagement staff assignment changes only by its one revocation' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EngagementStaffAssignment_guard" BEFORE UPDATE OR DELETE ON "EngagementStaffAssignment"
  FOR EACH ROW EXECUTE FUNCTION engagement_staff_assignment_guard();

-- Reviewed staffing change receipts, bound to the actor's session generation in place of the source epoch (D-P30).
CREATE TABLE "EngagementStaffingChange" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "assignmentId" UUID NOT NULL,
  "targetUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "actorId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "actorGeneration" VARCHAR(32) NOT NULL,
  "requestId" UUID NOT NULL,
  "action" VARCHAR(8) NOT NULL,
  "requestHash" VARCHAR(64) NOT NULL,
  "reviewBasis" VARCHAR(64) NOT NULL,
  "previewJson" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "EngagementStaffingChange_request_key" UNIQUE ("firmId", "actorId", "requestId"),
  CONSTRAINT "EngagementStaffingChange_assignment_fkey" FOREIGN KEY ("firmId", "assignmentId")
    REFERENCES "EngagementStaffAssignment"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "EngagementStaffingChange_values_check" CHECK (
    length("actorGeneration") > 0 AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid AND
    "action" IN ('ASSIGN', 'REVOKE') AND "requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$' AND
    length("previewJson") BETWEEN 1 AND 20000)
);

CREATE FUNCTION engagement_staffing_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE assignment "EngagementStaffAssignment"%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'staffing change receipts are append-only' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO assignment FROM "EngagementStaffAssignment" WHERE "firmId" = NEW."firmId" AND "id" = NEW."assignmentId";
  IF assignment."engagementId" <> NEW."engagementId" OR assignment."userId" <> NEW."targetUserId" OR
     (NEW."action" = 'REVOKE' AND assignment."revokedAt" IS NULL) THEN
    RAISE EXCEPTION 'a staffing change receipt must name its exact assignment' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EngagementStaffingChange_guard" BEFORE INSERT OR UPDATE OR DELETE ON "EngagementStaffingChange"
  FOR EACH ROW EXECUTE FUNCTION engagement_staffing_change_guard();
