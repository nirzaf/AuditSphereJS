import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uuidv7 } from '../practice/firm-ledger.js';
import { currentRecipient } from './access-invitation-state.js';
import { assignReviewed } from './access-assignment.js';
import { withGrantLock } from './access-revocation.js';
import { currentAdministrator } from './tenant-administration.js';

/**
 * Copyable access invitations (source RoleAssignmentService.AssignWithInvitationAsync,
 * FirmAdministrationQuery.GetCopyableInvitationAsync and RoleAdministrationService.MarkInvitationCopiedAsync, D-P62).
 * An invitation is the notification intent for one reviewed grant: the safe landing path that an administrator
 * copies and shares through an approved channel. It never carries a token or signs anyone in.
 */
export const INVITATION_DESTINATION = '/auth/landing';
const invitationId = z.guid().toLowerCase();
const scopeOnly = z.object({ request: z.object({ scopeKind: z.unknown() }).passthrough() }).passthrough();

/** Assigns the reviewed grant and records its invitation intent in the same transaction. */
export function assignWithInvitation(actor: StaffSessionActor, body: unknown) {
  const shape = scopeOnly.safeParse(body);
  if (!shape.success || typeof shape.data.request.scopeKind !== 'string' ||
      shape.data.request.scopeKind.trim().toUpperCase() === 'GROUP')
    throw new UiError(400, 'review.required', 'Review and confirm the complete non-group invitation assignment.');
  return assignReviewed(actor, body, async (tx, result, userId) => {
    const invitation = await ensureInvitation(tx, actor.firmId, userId, result.grantId, new Date());
    return { userId, roleGrantId: result.grantId, invitationId: invitation.id,
      destinationPath: invitation.destinationPath, deliveryState: invitation.deliveryState };
  });
}

async function ensureInvitation(tx: Prisma.TransactionClient, firmId: string, userId: string, roleGrantId: string, now: Date) {
  const target = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const recipientEmail = target.email.trim();
  const existing = await tx.userAccessInvitation.findUnique({ where: { firmId_roleGrantId: { firmId, roleGrantId } } });
  if (!existing)
    return tx.userAccessInvitation.create({ data: { id: uuidv7(), firmId, userId, roleGrantId, recipientEmail,
      destinationPath: INVITATION_DESTINATION, deliveryState: 'NOT_SENT', createdAt: now, updatedAt: now } });
  if (existing.recipientEmail.toLowerCase() === recipientEmail.toLowerCase()) return existing;
  return tx.userAccessInvitation.update({ where: { id: existing.id },
    data: { recipientEmail, updatedAt: now > existing.updatedAt ? now : existing.updatedAt } });
}

async function activeInvitation(tx: Prisma.TransactionClient, firmId: string, id: string, now: Date) {
  const invitation = await tx.userAccessInvitation.findFirst({ where: { id, firmId } });
  if (!invitation || invitation.firstAccessAt) return null;
  const grant = await tx.roleGrant.findFirst({ where: { id: invitation.roleGrantId, firmId, userId: invitation.userId,
    grantedAt: { lte: now }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    select: { user: { select: { email: true, active: true } } } });
  return grant && currentRecipient(invitation, grant.user) ? invitation : null;
}

/** The landing link uses the browser origin this deployment serves; without one the path stays relative, as in the source. */
export function invitationLink(path: string, origin = process.env.WEB_ORIGIN): string {
  if (!origin || !URL.canParse(origin)) return path;
  const base = new URL(origin);
  if (!['http:', 'https:'].includes(base.protocol)) return path;
  return new URL(path, base.origin + '/').toString();
}

export async function copyableInvitation(actor: StaffSessionActor, id: string) {
  const parsed = invitationId.safeParse(id);
  if (!parsed.success) throw new UiError(403, 'scope.denied');
  const deny = () => new UiError(403, 'scope.denied');
  if (!await currentAdministrator(actor)) throw deny();
  const invitation = await activeInvitation(db, actor.firmId, parsed.data, new Date());
  if (!invitation || !await currentAdministrator(actor)) throw deny();
  return { id: invitation.id, recipientEmail: invitation.recipientEmail, destinationPath: invitation.destinationPath,
    deliveryState: invitation.deliveryState, link: invitationLink(invitation.destinationPath) };
}

/** Records that the administrator copied the link. Copying is the delivery: nothing is sent by AuditSphere. */
export async function markInvitationCopied(actor: StaffSessionActor, id: string) {
  const parsed = invitationId.safeParse(id);
  if (!parsed.success) throw new UiError(400, 'invitation.invalid', 'The invitation is required.');
  const { firmId, userId: actorId } = actor;
  const located = await db.userAccessInvitation.findFirst({ where: { id: parsed.data, firmId }, select: { userId: true } });
  if (!located) throw new UiError(403, 'scope.denied');
  return withGrantLock(actor, located.userId, async tx => {
    const now = new Date();
    const invitation = await activeInvitation(tx, firmId, parsed.data, now);
    if (!invitation) throw new UiError(403, 'scope.denied', 'The invitation no longer has an active access grant.');
    const at = now > invitation.updatedAt ? now : invitation.updatedAt;
    // First sign-in can acknowledge the invitation independently of the grant lock.
    const copied = await tx.userAccessInvitation.updateMany({ where: { id: invitation.id, firstAccessAt: null }, data: { deliveryState: 'COPIED',
      attemptCount: { increment: 1 }, lastAttemptAt: at, updatedAt: at } });
    if (copied.count !== 1) throw new UiError(409, 'revision.stale');
    await recordSecurityEvent(tx, { actorId, action: 'ROLE_INVITATION_COPIED', detail: { firmId,
      invitationId: invitation.id, grantId: invitation.roleGrantId, targetUserId: invitation.userId } });
    return true;
  });
}
