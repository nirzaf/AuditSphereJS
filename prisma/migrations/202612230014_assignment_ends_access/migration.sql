-- R23-D08: staff open only the client files they are assigned to, so leaving a team must end the assignment.
-- A notification belonged to its recipient's membership, which kept (or refused to delete) the membership of anyone who
-- had ever been notified. It now belongs to the person and the engagement; reading it still needs a current assignment.
ALTER TABLE "Notification" DROP CONSTRAINT "Notification_membership_scope_fkey";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_recipientUserId_fkey"
  FOREIGN KEY ("recipientUserId") REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_engagementId_fkey"
  FOREIGN KEY ("engagementId") REFERENCES "Engagement"(id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- As the old key did: only a person assigned to the engagement can be notified. The owner reads the assignment, so no
-- login needs a right for it, and the row lock keeps a removal waiting until the notification is written.
CREATE FUNCTION require_notification_recipient_assigned() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM public."Membership" WHERE "userId" = NEW."recipientUserId" AND "engagementId" = NEW."engagementId" FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a notification needs a recipient who is assigned to the engagement'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'notification_recipient_assigned';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION require_notification_recipient_assigned() FROM PUBLIC;
CREATE TRIGGER notification_recipient_assigned BEFORE INSERT ON "Notification"
  FOR EACH ROW EXECUTE FUNCTION require_notification_recipient_assigned();

-- End the memberships that only a notification kept: every right that named the engagement was revoked (none merely
-- expired), and no staffing assignment is left.
DELETE FROM "Membership" m
WHERE EXISTS (SELECT 1 FROM "Notification" n WHERE n."recipientUserId" = m."userId" AND n."engagementId" = m."engagementId")
  AND EXISTS (SELECT 1 FROM "RoleGrant" g WHERE g."userId" = m."userId" AND g."engagementId" = m."engagementId" AND g."revokedAt" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "RoleGrant" g WHERE g."userId" = m."userId" AND g."engagementId" = m."engagementId" AND g."revokedAt" IS NULL)
  AND NOT EXISTS (SELECT 1 FROM "EngagementStaffAssignment" a WHERE a."userId" = m."userId" AND a."engagementId" = m."engagementId"
    AND a."revokedAt" IS NULL);
