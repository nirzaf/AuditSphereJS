// Client logins (R23-D08, docs/parity D-P70): one named login for each contact, for their own company only. A login has
// one place for each engagement. A place may be prepared early; it opens when the advance is paid and the engagement starts.
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { effectiveContact } from '../../platform/client-contact.js';
import { mailAddress } from '../../platform/mail-address.js';
import { endSignInApp } from '../../platform/portal-second-step.js';

type Tx = Prisma.TransactionClient;
type EngagementRow = { id: string; firmId: string; clientId: string; state: string };
type ContactRow = { id: string; email: string };

/** Work with the client has begun, and the final documents are not out yet. */
const OPEN = ['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'];
const CLOSED = ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'];
export const placeStage = (state: string) => CLOSED.includes(state) ? 'CLOSED' : OPEN.includes(state) ? 'OPEN' : 'NOT_STARTED';

export type LoginProblem = 'ADDRESS_INVALID' | 'ADDRESS_IN_USE' | 'EARLIER_ADDRESS' | 'ENGAGEMENT_CLOSED';
export const loginAddress = (email: string) => mailAddress(email)?.toLowerCase() ?? null;
/** Client e-mail is sent by the worker, from the same settings. */
export const sendsClientMail = (env = process.env) => env.NOTIFICATION_PROVIDER === 'graph';

/**
 * Gives a contact a login, if they have none, and a place on one engagement. Repeating it changes nothing, and a place
 * that was ended opens again as a new version: the client accepts the portal terms for it again.
 * The caller holds the lock on the client's row.
 */
export async function openPlace(tx: Tx, actorId: string, engagement: EngagementRow, contact: ContactRow, at: Date):
Promise<{ problem: LoginProblem } | { problem: null; loginId: string; membershipId: string; needsLink: boolean }> {
  const { firmId, clientId, id: engagementId } = engagement;
  const stage = placeStage(engagement.state);
  if (stage === 'CLOSED') return { problem: 'ENGAGEMENT_CLOSED' };
  const email = loginAddress(contact.email);
  if (!email || email.length > 320) return { problem: 'ADDRESS_INVALID' };
  if (await tx.portalUser.findFirst({ where: { clientContactId: contact.id, active: true, email: { not: email } }, select: { id: true } }))
    return { problem: 'EARLIER_ADDRESS' };
  const owner = { firmId, clientId, clientContactId: contact.id };
  const { count: created } = await tx.portalUser.createMany({ data: [{ email, ...owner }], skipDuplicates: true });
  const found = await tx.portalUser.findUnique({ where: { email },
    select: { id: true, active: true, firmId: true, clientId: true, clientContactId: true, mustChangePassword: true, memberships: { select: { clientId: true } } } });
  if (!found) return { problem: 'EARLIER_ADDRESS' };
  // The same address, and so the same person, may return under a new contact of the same company. Nobody else gets it.
  const elsewhere = found.clientId ? found.clientId !== clientId : found.memberships.some(place => place.clientId !== clientId);
  if (elsewhere || (found.clientContactId && found.clientContactId !== contact.id && found.active)) return { problem: 'ADDRESS_IN_USE' };
  if (!found.active || found.clientContactId !== contact.id)
    await tx.portalUser.update({ where: { id: found.id }, data: { ...owner, active: true, ...(found.active ? {} : { passwordHash: null, mustChangePassword: true }) } });

  const advanceClearedAt = stage === 'OPEN' ? at : null;
  const { count: added } = await tx.portalMembership.createMany({ data: [{ portalUserId: found.id, firmId, clientId, engagementId, advanceClearedAt }], skipDuplicates: true });
  const place = await tx.portalMembership.findUniqueOrThrow({ where: { portalUserId_engagementId: { portalUserId: found.id, engagementId } },
    select: { id: true, revokedAt: true, releasedAt: true, advanceClearedAt: true, version: true } });
  if (place.releasedAt) return { problem: 'ENGAGEMENT_CLOSED' };
  if (place.revokedAt) await tx.portalMembership.update({ where: { id: place.id }, data: { revokedAt: null, advanceClearedAt, version: { increment: 1 } } });
  else if (!place.advanceClearedAt && advanceClearedAt) await tx.portalMembership.update({ where: { id: place.id }, data: { advanceClearedAt } });
  if (created || added || place.revokedAt || !found.active)
    await recordSecurityEvent(tx, { actorId, engagementId, action: 'CLIENT_LOGIN_OPENED',
      detail: { clientId, clientContactId: contact.id, portalUserId: found.id, portalMembershipId: place.id, email, newLogin: !!created || !found.active } });
  return { problem: null, loginId: found.id, membershipId: place.id, needsLink: stage === 'OPEN' && (found.mustChangePassword || !found.active) };
}

/** Asks for one sign-in link by e-mail. At most one waits for each login. */
export async function requestLoginLink(tx: Tx, actorId: string, engagementId: string, portalUserId: string, portalMembershipId: string): Promise<void> {
  const { count } = await tx.clientLoginLink.createMany({ data: [{ portalUserId, portalMembershipId, requestedBy: actorId }], skipDuplicates: true });
  if (count) await recordSecurityEvent(tx, { actorId, engagementId, action: 'CLIENT_LOGIN_LINK_REQUESTED', detail: { portalUserId, portalMembershipId } });
}

/** Nobody gets in with what the contact had: not the password, a link, a sign-in or the app on their phone. */
async function forget(tx: Tx, actorId: string, portalUserId: string, reason: string, at: Date): Promise<void> {
  await tx.portalUser.update({ where: { id: portalUserId }, data: { passwordHash: null, mustChangePassword: true } });
  await tx.portalSession.updateMany({ where: { portalUserId, revokedAt: null }, data: { revokedAt: at } });
  await tx.portalCredentialToken.updateMany({ where: { portalUserId, consumedAt: null }, data: { consumedAt: at } });
  await tx.clientLoginLink.updateMany({ where: { portalUserId, state: 'QUEUED' }, data: { state: 'WITHDRAWN', completedAt: at } });
  await endSignInApp(tx, portalUserId, actorId, reason, at);
}

/** The phone with the sign-in app is lost or replaced: the contact starts again with their next link. */
export async function endLostPhone(tx: Tx, actorId: string, scope: { firmId: string; clientId: string }, portalUserId: string, at: Date): Promise<void> {
  await forget(tx, actorId, portalUserId, 'The phone was lost or replaced', at);
  await recordSecurityEvent(tx, { actorId, action: 'CLIENT_LOGIN_APP_ENDED', detail: { ...scope, portalUserId } });
}

/** Ends a login: its open engagements, sign-ins and links. Opened again, it starts with a new link, password and app. */
export async function endLogin(tx: Tx, actorId: string, scope: { firmId: string; clientId: string }, portalUserId: string, reason: string, at: Date): Promise<void> {
  const places = await tx.portalMembership.findMany({ where: { portalUserId, revokedAt: null }, select: { id: true } });
  await tx.portalMembership.updateMany({ where: { portalUserId, revokedAt: null }, data: { revokedAt: at, version: { increment: 1 } } });
  await tx.portalUser.update({ where: { id: portalUserId }, data: { active: false } });
  await forget(tx, actorId, portalUserId, reason, at);
  await recordSecurityEvent(tx, { actorId, action: 'CLIENT_LOGIN_ENDED', detail: { ...scope, portalUserId, portalMembershipIds: places.map(place => place.id), reason } });
}

/** A contact with a new e-mail address may be another person, so the login under the earlier address ends. */
export async function endLoginOfEarlierAddress(tx: Tx, actorId: string, scope: { firmId: string; clientId: string }, contactId: string, email: string, at: Date): Promise<void> {
  const login = await tx.portalUser.findFirst({ where: { ...scope, clientContactId: contactId, active: true, email: { not: loginAddress(email) ?? '' } }, select: { id: true } });
  if (login) await endLogin(tx, actorId, scope, login.id, 'The contact has a new e-mail address.', at);
}

/** The client's audit liaison: who receives the requests of the fieldwork, otherwise the client's main contact. */
async function auditLiaison(tx: Tx, { id, firmId, clientId }: EngagementRow, at: Date): Promise<ContactRow | null> {
  const current = { firmId, clientId, ...effectiveContact(at) }, day = new Date(at.toISOString().slice(0, 10));
  const select = { id: true, email: true };
  const route = await tx.clientContactRouting.findFirst({
    where: { firmId, clientId, purpose: 'AUDIT_FIELDWORK', revokedAt: null, contact: current,
      AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: day } }] }, { OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] }] },
    orderBy: [{ isPrimaryForPurpose: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }], select: { contact: { select } },
  });
  return route?.contact
    ?? await tx.clientContact.findFirst({ where: { ...current, role: 'AUDIT_LIAISON', isPrimary: true }, select })
    ?? await tx.clientContact.findFirst({ where: { ...current, portalIntents: { some: { activatedEngagementId: id } } }, select })
    ?? await tx.clientContact.findFirst({ where: { ...current, clientPrimary: true }, orderBy: { id: 'asc' }, select });
}

/**
 * The paid advance opens the client portal: every place prepared for the engagement, and the audit liaison's login with
 * its first sign-in link. A contact whose address cannot be used never holds up the engagement; Users & Access shows
 * that they have no login. The client's row is locked by the activation.
 */
export async function openClientPortal(tx: Tx, actorId: string, engagement: EngagementRow, at: Date): Promise<void> {
  const { id: engagementId, clientId } = engagement;
  await tx.portalMembership.updateMany({ where: { engagementId, revokedAt: null, advanceClearedAt: null }, data: { advanceClearedAt: at } });
  const liaison = await auditLiaison(tx, engagement, at);
  const place = liaison && await openPlace(tx, actorId, engagement, liaison, at);
  if (!place || place.problem)
    await recordSecurityEvent(tx, { actorId, engagementId, action: 'CLIENT_LOGIN_NOT_OPENED',
      detail: { clientId, clientContactId: liaison?.id ?? null, reason: place?.problem ?? 'NO_CONTACT' } });
  if (!sendsClientMail()) return;
  const waiting = await tx.portalMembership.findMany({
    where: { engagementId, revokedAt: null, portalUser: { active: true, mustChangePassword: true, clientContact: effectiveContact(at) } },
    select: { id: true, portalUserId: true }, orderBy: { id: 'asc' },
  });
  for (const { id, portalUserId } of waiting) await requestLoginLink(tx, actorId, engagementId, portalUserId, id);
}
