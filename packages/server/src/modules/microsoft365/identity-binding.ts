import { z } from 'zod';
import { recordSecurityEvent } from '../../platform/audit.js';
import { db } from '../../platform/db.js';
import { mailAddress } from '../../platform/mail-address.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uuidv7 } from '../practice/firm-ledger.js';
import { withGrantLock } from './access-revocation.js';
import { currentAdministrator } from './tenant-administration.js';

/**
 * Manual identity binding (source POST administration/access/bind-manual and RoleAdministrationService.EnsureUserAsync,
 * D-P63). A firm-wide Administrator records one exact Microsoft identity from an approved roster or a verified sign-in so
 * that it can be reviewed and given access. The binding grants nothing; access still needs a reviewed assignment.
 */
const INVALID = 'Tenant, immutable subject, email, user kind and approved identity source are required.';
const guid = z.string().trim().pipe(z.guid().toLowerCase()).refine(value => value !== '00000000-0000-0000-0000-000000000000');
const text = (max: number) => z.string().trim().min(1).max(max);
const binding = z.object({
  tenantId: guid, subject: guid, email: text(320), displayName: text(200),
  userKind: z.string(), source: z.string(),
});

export async function bindIdentity(actor: StaffSessionActor, body: unknown) {
  if (!await currentAdministrator(actor)) throw new UiError(403, 'scope.denied');
  const raw = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  if (raw.source !== 'APPROVED_ROSTER' && raw.source !== 'VERIFIED_SIGN_IN')
    throw new UiError(400, 'roles.invalid', 'Record whether this exact identity came from an approved roster or a verified sign-in.');
  const parsed = binding.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'roles.invalid', INVALID);
  const { tenantId, subject, displayName, source } = parsed.data;
  // Client identities sign in through the client portal here, which keeps its own accounts (D-P63).
  if (parsed.data.userKind !== 'Staff') throw new UiError(400, 'roles.invalid', 'Only staff identities are bound here. Client users join through the client portal.');
  const email = parsed.data.email;
  if (mailAddress(email) !== email) throw new UiError(400, 'roles.invalid', 'The staff email is invalid.');

  const existing = await db.user.findFirst({ where: { tenantId, entraObjectId: subject }, select: { id: true } });
  return withGrantLock(actor, existing?.id ?? actor.userId, async tx => {
    const { firmId, userId: actorId } = actor;
    const now = new Date();
    // The grant lock only covers users already known to this firm. Serialize a first
    // binding here with contact changes by the firm that currently owns the record.
    if (existing) await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${existing.id}::uuid
      AND "tenantId" = ${tenantId}::uuid AND "entraObjectId" = ${subject}::uuid FOR UPDATE`;
    const found = await tx.user.findFirst({ where: { tenantId, entraObjectId: subject },
      select: { id: true, email: true, displayName: true } });
    if ((found?.id ?? null) !== (existing?.id ?? null)) throw new UiError(409, 'revision.stale');
    if (found?.id === actorId) throw new UiError(400, 'roles.self-admin-change', 'Another administrator must bind your identity.');
    const conflict = await tx.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' },
      ...(found ? { id: { not: found.id } } : {}) }, select: { id: true } });
    if (conflict) throw new UiError(409, 'roles.identity-conflict', 'The email is already bound to a different immutable identity.');
    let userId: string;
    if (found) {
      userId = found.id;
      // The identity is shared by every firm that knows it, so only a firm that alone knows it refreshes its details.
      const elsewhere = await tx.roleGrant.findFirst({ where: { userId, firmId: { not: firmId } }, select: { id: true } }) ??
        await tx.firmIdentityBinding.findFirst({ where: { userId, firmId: { not: firmId } }, select: { id: true } });
      if (elsewhere && found.email.trim().toLowerCase() !== email.toLowerCase())
        throw new UiError(409, 'roles.identity-conflict', 'The email does not match the recorded identity. Verify the roster before binding.');
      if (!elsewhere && (found.email !== email || found.displayName !== displayName))
        await tx.user.update({ where: { id: userId }, data: { email, displayName } });
    } else {
      // The least identity role: a new identity can then be reviewed for Staff access only (D-P63).
      try {
        userId = (await tx.user.create({ data: { email, displayName, role: 'PREPARER', tenantId, entraObjectId: subject } })).id;
      } catch (error) {
        // Another firm bound the same new identity at the same moment.
        if ((error as { code?: string }).code === 'P2002') throw new UiError(409, 'revision.stale');
        throw error;
      }
    }
    await tx.firmIdentityBinding.create({ data: { id: uuidv7(), firmId, userId, tenantId, objectId: subject, email,
      displayName, source, created: !found, boundByUserId: actorId, boundAt: now } });
    await recordSecurityEvent(tx, { actorId, action: 'IDENTITY_BOUND',
      detail: { firmId, targetUserId: userId, tenantId, objectId: subject, source, created: !found } });
    return { userId };
  });
}
