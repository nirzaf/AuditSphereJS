// Administrators open, renew and end the logins of a client's contacts (R23-D08, docs/parity D-P70).
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { firmAdministrator } from '../../platform/authorization.js';
import { effectiveContact } from '../../platform/client-contact.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { issuePortalInvitation } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { UnitOfWork } from '../../platform/unit-of-work.js';
import { commercialOnboardingCleared } from './activation-evidence.js';
import { clientPortalLink } from './client-login-mail.js';
import { endLogin, loginAddress, openPlace, placeStage, requestLoginLink, sendsClientMail, type LoginProblem } from './client-login-records.js';

type Actor = { userId: string; firmId: string };
type Tx = Prisma.TransactionClient;

const uuid = z.uuid().toLowerCase();
const openRequest = z.strictObject({ contactId: uuid, engagementId: uuid });
const linkRequest = z.strictObject({ loginId: uuid });
const endRequest = z.strictObject({ loginId: uuid, place: z.strictObject({ id: uuid, version: z.number().int().positive() }).nullable(),
  reason: z.string().trim().min(5).max(500) });

const PROBLEMS: Record<LoginProblem, string> = {
  ADDRESS_INVALID: 'This contact needs one valid e-mail address first. Change it on the client page.',
  ADDRESS_IN_USE: 'Another login already uses this e-mail address. Every contact needs an address of their own, and a login opens one company only.',
  EARLIER_ADDRESS: 'This contact still has a login under an earlier e-mail address. End that login first.',
  ENGAGEMENT_CLOSED: 'This engagement no longer takes client logins.',
};
const blocked = (message: string) => new UiError(400, 'login.blocked', message);
const changed = () => new UiError(409, 'revision.stale', 'This login changed. Review it again.');
const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Review the entered values.');
  return parsed.data;
};

@Injectable()
export class ClientLoginService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The logins of one client, and whom and what a new one can be opened for. */
  async read(actor: Actor, clientId: string) {
    const id = parse(uuid, clientId), scope = { firmId: actor.firmId, clientId: id }, now = this.clock.now();
    const denied = async () => { if (!await firmAdministrator(actor, this.database)) throw new UiError(403, 'scope.denied', 'Only a firm-wide administrator manages client logins.'); };
    await denied();
    const [client, engagements, contacts, users] = await Promise.all([
      this.database.client.findFirst({ where: { id, firmId: actor.firmId }, select: { name: true, status: true } }),
      this.database.engagement.findMany({ where: scope, orderBy: [{ periodStart: 'desc' }, { id: 'asc' }], take: 200,
        select: { id: true, serviceRoute: true, periodStart: true, periodEnd: true, state: true } }),
      this.database.clientContact.findMany({ where: { ...scope, ...effectiveContact(now) }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 200, select: { id: true, name: true, email: true } }),
      // A login from before logins named their contact is listed by its places.
      this.database.portalUser.findMany({ where: { OR: [scope, { clientId: null, memberships: { some: scope } }] }, orderBy: [{ active: 'desc' }, { email: 'asc' }], take: 200,
        select: { id: true, email: true, active: true, mustChangePassword: true, lastLoginAt: true, clientContactId: true, clientContact: { select: { name: true, email: true } },
          memberships: { where: scope, orderBy: { createdAt: 'desc' }, select: { id: true, engagementId: true, version: true, revokedAt: true, advanceClearedAt: true } },
          credentialTokens: { where: { purpose: 'INVITATION', consumedAt: null, expiresAt: { gt: now } }, orderBy: { expiresAt: 'desc' }, take: 1, select: { expiresAt: true } },
          loginLinks: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: { state: true, code: true, createdAt: true, completedAt: true } } } }),
    ]);
    if (!client) throw new UiError(404, 'not.found', 'Client not found.');
    await denied();
    const current = new Set(contacts.map(contact => contact.id)), stages = new Map(engagements.map(row => [row.id, placeStage(row.state)]));
    const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
    return {
      clientId: id, clientName: client.name, archived: client.status === 'ARCHIVED', sendsEmail: sendsClientMail(),
      engagements: engagements.map(row => ({ id: row.id, serviceRoute: row.serviceRoute, periodStart: day(row.periodStart), periodEnd: day(row.periodEnd), stage: placeStage(row.state) })),
      contacts,
      logins: users.map(user => {
        const link = user.loginLinks[0], token = user.credentialTokens[0];
        return {
          id: user.id, email: user.email, contactId: user.clientContactId, contactName: user.clientContact?.name ?? null,
          state: !user.active ? 'ENDED' : user.clientContactId && !current.has(user.clientContactId) ? 'CONTACT_INACTIVE' : user.mustChangePassword ? 'NO_PASSWORD' : 'ACTIVE',
          addressChanged: !!user.clientContact && loginAddress(user.clientContact.email) !== user.email,
          lastSignInAt: user.lastLoginAt?.toISOString() ?? null,
          link: link ? { state: link.state, code: link.code, at: (link.completedAt ?? link.createdAt).toISOString() } : null,
          linkValidUntil: token?.expiresAt.toISOString() ?? null,
          places: user.memberships.map(place => ({ id: place.id, engagementId: place.engagementId, version: place.version,
            state: place.revokedAt ? 'ENDED' : stages.get(place.engagementId) === 'CLOSED' ? 'CLOSED' : place.advanceClearedAt ? 'OPEN' : 'NOT_STARTED' })),
        };
      }),
    };
  }

  /** Opens a contact's login for one engagement, and e-mails the first sign-in link when the engagement has started. */
  open(actor: Actor, clientId: string, input: unknown) {
    const { contactId, engagementId } = parse(openRequest, input);
    return this.change(actor, clientId, async (tx, scope, now) => {
      const contact = await tx.clientContact.findFirst({ where: { id: contactId, ...scope, ...effectiveContact(now) }, select: { id: true, email: true } });
      const engagement = await tx.engagement.findFirst({ where: { id: engagementId, ...scope }, select: { id: true, firmId: true, clientId: true, state: true } });
      if (!contact || !engagement) throw changed();
      const place = await openPlace(tx, actor.userId, engagement, contact, now);
      if (place.problem) throw blocked(PROBLEMS[place.problem]);
      const emailed = place.needsLink && sendsClientMail();
      if (emailed) await requestLoginLink(tx, actor.userId, engagementId, place.loginId, place.membershipId);
      return { loginId: place.loginId, link: emailed ? 'EMAILED' : place.needsLink ? 'NEEDED' : 'NONE' };
    });
  }

  /**
   * One new sign-in link, for a first password or a forgotten one. It goes to the contact by e-mail. Only a firm that
   * sends no e-mail from the application receives it here, once, to hand over.
   */
  link(actor: Actor, clientId: string, input: unknown) {
    const { loginId } = parse(linkRequest, input);
    return this.change(actor, clientId, async (tx, scope, now) => {
      const login = await tx.portalUser.findFirst({ where: { id: loginId, ...scope, active: true, clientContact: effectiveContact(now) },
        select: { id: true, email: true, clientContact: { select: { email: true } } } });
      if (!login) throw changed();
      if (loginAddress(login.clientContact!.email) !== login.email) throw blocked(PROBLEMS.EARLIER_ADDRESS);
      const places = await tx.portalMembership.findMany({ where: { portalUserId: login.id, ...scope, advanceClearedAt: { lte: now }, revokedAt: null, releasedAt: null, archivedAt: null },
        orderBy: [{ advanceClearedAt: 'desc' }, { id: 'asc' }], select: { id: true, engagementId: true, engagement: { select: { state: true } } } });
      let place;
      for (const candidate of places)
        if (placeStage(candidate.engagement.state) === 'OPEN' && await commercialOnboardingCleared(tx, { ...scope, engagementId: candidate.engagementId }, now)) { place = candidate; break; }
      if (!place) throw blocked('This contact has no open engagement in the client portal now, so a link would not work.');
      if (sendsClientMail()) {
        await requestLoginLink(tx, actor.userId, place.engagementId, login.id, place.id);
        return { link: null, validUntil: null };
      }
      const origin = process.env.WEB_ORIGIN;
      if (!origin) throw blocked('The address of the client portal is not configured.');
      await tx.clientLoginLink.updateMany({ where: { portalUserId: login.id, state: 'QUEUED' }, data: { state: 'WITHDRAWN', completedAt: now } });
      const { token, expiresAt } = await issuePortalInvitation(place.id, now, new UnitOfWork(tx));
      await tx.clientLoginLink.create({ data: { portalUserId: login.id, portalMembershipId: place.id, requestedBy: actor.userId, state: 'HANDED_OVER', completedAt: now } });
      await recordSecurityEvent(tx, { actorId: actor.userId, engagementId: place.engagementId, action: 'CLIENT_LOGIN_LINK_SHOWN', detail: { ...scope, portalUserId: login.id, portalMembershipId: place.id } });
      return { link: clientPortalLink(token, origin), validUntil: expiresAt.toISOString() };
    });
  }

  /** Ends one engagement for a contact, or the whole login. Whoever is signed in is signed out at once. */
  end(actor: Actor, clientId: string, input: unknown) {
    const { loginId, place, reason } = parse(endRequest, input);
    return this.change(actor, clientId, async (tx, scope, now) => {
      const login = await tx.portalUser.findFirst({ where: { id: loginId, active: true, OR: [scope, { clientId: null, memberships: { some: scope } }] },
        select: { id: true, memberships: { where: { revokedAt: null }, select: { id: true, clientId: true, engagementId: true, version: true } } } });
      if (!login) throw changed();
      if (place) {
        const ending = login.memberships.find(row => row.id === place.id && row.version === place.version && row.clientId === scope.clientId);
        if (!ending) throw changed();
        await tx.portalMembership.update({ where: { id: ending.id }, data: { revokedAt: now, version: { increment: 1 } } });
        await recordSecurityEvent(tx, { actorId: actor.userId, engagementId: ending.engagementId, action: 'CLIENT_LOGIN_PLACE_ENDED',
          detail: { ...scope, portalUserId: login.id, portalMembershipId: ending.id, reason } });
      } else {
        if (login.memberships.some(row => row.clientId !== scope.clientId)) throw blocked('This older login also opens another company. End its engagements one by one.');
        await endLogin(tx, actor.userId, scope, login.id, reason, now);
      }
      return { loginId: login.id };
    }, true);
  }

  /** One change at a time for a client: the activation of an engagement and changes to its contacts take the same lock. */
  private change<T>(actor: Actor, clientId: string, work: (tx: Tx, scope: { firmId: string; clientId: string }, now: Date) => Promise<T>, ending = false): Promise<T> {
    const id = parse(uuid, clientId);
    return this.database.$transaction(async tx => {
      const allowed = async () => { if (!await firmAdministrator(actor, tx)) throw new UiError(403, 'scope.denied', 'Only a firm-wide administrator manages client logins.'); };
      await allowed();
      const [client] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Client" WHERE id = ${id}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
      if (!client) throw new UiError(404, 'not.found', 'Client not found.');
      if (client.status === 'ARCHIVED' && !ending) throw blocked('This client is archived.');
      const result = await work(tx, { firmId: actor.firmId, clientId: id }, this.clock.now());
      await allowed();
      return result;
    }, { timeout: 30_000 });
  }
}
