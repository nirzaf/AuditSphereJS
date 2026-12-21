import { db } from '../../platform/db.js';

/** Read side of copyable access invitations for the access workspace (source UserAccessWorkspaceQuery, D-P62). */
export type InvitationSummary = { id: string; roleGrantId: string; deliveryState: string; firstAccessAt: Date | null };

/** The latest invitation of each listed user in the firm, for the access workspace. */
export async function latestInvitations(firmId: string, userIds: string[]): Promise<Map<string, InvitationSummary>> {
  if (!userIds.length) return new Map();
  const rows = await db.$queryRaw<(InvitationSummary & { userId: string })[]>`SELECT DISTINCT ON ("userId")
      "userId", id, "roleGrantId", "deliveryState", "firstAccessAt" FROM "UserAccessInvitation"
    WHERE "firmId" = ${firmId}::uuid AND "userId" = ANY(${userIds}::uuid[])
    ORDER BY "userId", "createdAt" DESC, id DESC`;
  const latest = new Map<string, InvitationSummary>();
  for (const { userId, ...row } of rows) if (!latest.has(userId)) latest.set(userId, row);
  return latest;
}

/** Source UserAccessWorkspaceQuery: a copyable id only while unaccepted and its grant is active. */
export function invitationState(invitation: InvitationSummary | undefined, activeGrantIds: readonly string[], scheduled: boolean) {
  if (!invitation) return { invitationId: null, invitationStatus: 'NONE' };
  const grantActive = activeGrantIds.includes(invitation.roleGrantId);
  return {
    invitationId: invitation.firstAccessAt || !grantActive ? null : invitation.id,
    invitationStatus: invitation.firstAccessAt ? 'ACCEPTED' : grantActive ? invitation.deliveryState : scheduled ? 'SCHEDULED' : 'REVOKED',
  };
}
