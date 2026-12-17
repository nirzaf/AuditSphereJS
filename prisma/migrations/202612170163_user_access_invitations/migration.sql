-- Copyable access invitations (source UserAccessInvitation, RoleAssignmentService.AssignWithInvitationAsync,
-- docs/parity D-P62). An invitation is the notification intent that goes with one reviewed role grant: the safe
-- landing path the administrator copies and shares through an approved channel. It is never an authentication
-- token. One invitation per grant; rows are never deleted, and only the delivery state, attempt count, the
-- recipient address and the one-time first access stamp change.
CREATE TABLE "UserAccessInvitation" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "roleGrantId" UUID NOT NULL REFERENCES "RoleGrant"("id") ON DELETE RESTRICT,
  "recipientEmail" VARCHAR(320) NOT NULL,
  "destinationPath" VARCHAR(200) NOT NULL,
  "deliveryState" VARCHAR(30) NOT NULL,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  "firstAccessAt" TIMESTAMPTZ(6),
  "lastAttemptAt" TIMESTAMPTZ(6),
  CONSTRAINT "UserAccessInvitation_values_check" CHECK (
    length(btrim("recipientEmail")) BETWEEN 3 AND 320 AND "destinationPath" = '/auth/landing' AND
    "deliveryState" IN ('NOT_SENT', 'QUEUED', 'PROVIDER_ACCEPTED', 'FAILED', 'UNKNOWN', 'COPIED') AND
    "attemptCount" >= 0 AND "updatedAt" >= "createdAt" AND
    ("firstAccessAt" IS NULL OR "firstAccessAt" >= "createdAt") AND
    ("lastAttemptAt" IS NULL OR "lastAttemptAt" >= "createdAt"))
);
CREATE UNIQUE INDEX "UserAccessInvitation_firmId_roleGrantId_key" ON "UserAccessInvitation"("firmId", "roleGrantId");
CREATE INDEX "UserAccessInvitation_firmId_userId_createdAt_idx" ON "UserAccessInvitation"("firmId", "userId", "createdAt");

CREATE FUNCTION user_access_invitation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE grant_row RECORD;
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'access invitations are retained' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT "userId", "firmId" INTO grant_row FROM "RoleGrant" WHERE id = NEW."roleGrantId";
    IF grant_row."userId" IS DISTINCT FROM NEW."userId" OR grant_row."firmId" IS DISTINCT FROM NEW."firmId" THEN
      RAISE EXCEPTION 'an invitation must belong to its grant''s user and firm' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW."firmId" <> OLD."firmId" OR NEW."userId" <> OLD."userId" OR
     NEW."roleGrantId" <> OLD."roleGrantId" OR NEW."destinationPath" <> OLD."destinationPath" OR
     NEW."createdAt" <> OLD."createdAt" OR NEW."attemptCount" < OLD."attemptCount" OR
     (OLD."firstAccessAt" IS NOT NULL AND NEW."firstAccessAt" IS DISTINCT FROM OLD."firstAccessAt") OR
     NEW."updatedAt" < OLD."updatedAt" THEN
    RAISE EXCEPTION 'only delivery, recipient and first access details of an invitation change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_access_invitation_guard BEFORE INSERT OR UPDATE OR DELETE ON "UserAccessInvitation"
  FOR EACH ROW EXECUTE FUNCTION user_access_invitation_guard();
CREATE TRIGGER user_access_invitation_no_truncate BEFORE TRUNCATE ON "UserAccessInvitation"
  FOR EACH STATEMENT EXECUTE FUNCTION user_access_invitation_guard();
