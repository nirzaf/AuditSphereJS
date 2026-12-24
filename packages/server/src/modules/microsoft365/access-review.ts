// Access rights are checked every quarter (R23-D08, docs/parity D-P73).
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { firmAdministrator } from '../../platform/authorization.js';
import { AccountingDate, CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { UiError } from '../../platform/ui-errors.js';

type Actor = { userId: string; firmId: string };
type Tx = Prisma.TransactionClient;
type Kind = 'STAFF' | 'CLIENT';
type Right = { scope: 'FIRM' | 'CLIENT' | 'ENGAGEMENT'; id: string | null; name: string | null; closed: boolean; team: string | null;
  capabilities: string[]; from: string | null; until: string | null };

/** The rule was adopted on 2026-12-23, so this is the first full quarter it covers. */
const FIRST_QUARTER = '2027-Q1';
const MOST_PEOPLE = 2000;

const confirmation = z.strictObject({ kind: z.enum(['STAFF', 'CLIENT']), id: z.uuid().toLowerCase(), rights: z.string().regex(/^[0-9a-f]{64}$/) });
const completion = z.strictObject({ microsoftCheck: z.string().trim().min(5).max(1000) });
const blocked = (message: string) => new UiError(400, 'review.blocked', message);
const digest = (lines: string[]) => createHash('sha256').update(lines.join('\n')).digest('hex');
const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Review the entered values.');
  return parsed.data;
};

/** The quarter of the calendar in Qatar, with its first and last day. */
export function accessReviewQuarter(at: Date) {
  const { year, month } = AccountingDate.fromDohaInstant(at), number = Math.ceil(month / 3);
  const starts = (y: number, m: number) => AccountingDate.fromISO(`${y}-${String(m).padStart(2, '0')}-01`);
  return { quarter: `${year}-Q${number}`, first: starts(year, number * 3 - 2), last: (number === 4 ? starts(year + 1, 1) : starts(year, number * 3 + 1)).addDays(-1) };
}

@Injectable()
export class AccessReviewService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Who has which rights now, and what is confirmed in this quarter. */
  read(actor: Actor) {
    return this.database.$transaction(async tx => {
      await this.administrator(actor, tx);
      const now = this.clock.now(), { quarter, last } = accessReviewQuarter(now);
      const people = await this.people(tx, actor.firmId, quarter, now);
      const [firm, reviews] = await Promise.all([
        tx.firm.findUniqueOrThrow({ where: { id: actor.firmId }, select: { createdAt: true } }),
        tx.accessReview.findMany({ where: { firmId: actor.firmId }, orderBy: { completedAt: 'desc' }, take: 20, include: { completer: { select: { displayName: true, email: true } } } }),
      ]);
      const completed = new Set(reviews.map(review => review.quarter)), missed: string[] = [];
      // Eight quarters back is enough to act on; the completed reviews stay listed for five years.
      for (let day = accessReviewQuarter(now).first.addDays(-1); missed.length < 8; ) {
        const past = accessReviewQuarter(day.startOfDohaDay());
        if (past.quarter < FIRST_QUARTER || past.first.startOfDohaDay() < firm.createdAt) break;
        if (!completed.has(past.quarter)) missed.push(past.quarter);
        day = past.first.addDays(-1);
      }
      await this.administrator(actor, tx);
      return {
        quarter, dueOn: last.toISO(), missed,
        people: people.map(({ lines: _lines, ...person }) => ({ ...person, own: person.kind === 'STAFF' && person.id === actor.userId })),
        completed: reviews.map(({ quarter, staff, clientLogins, microsoftCheck, completer, completedAt }) =>
          ({ quarter, staff, clientLogins, microsoftCheck, by: completer.displayName ?? completer.email, at: completedAt.toISOString() })),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** The rights of one person are right as they are shown. A right that is not needed is taken away first. */
  confirm(actor: Actor, input: unknown) {
    const { kind, id, rights } = parse(confirmation, input);
    return this.change(actor, async (tx, quarter, now) => {
      if (kind === 'STAFF' && id === actor.userId) throw blocked('Another administrator must confirm your rights.');
      const person = (await this.people(tx, actor.firmId, quarter, now)).find(row => row.kind === kind && row.id === id);
      if (person?.rights !== rights) throw blocked('These rights have changed. Review them again.');
      if (person.confirmed) return true;
      await tx.accessReviewConfirmation.create({ data: { firmId: actor.firmId, quarter, ...(kind === 'STAFF' ? { userId: id } : { portalUserId: id }),
        rights: person.lines, confirmedBy: actor.userId, confirmedAt: now } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'ACCESS_REVIEW_CONFIRMED', detail: { firmId: actor.firmId, quarter, kind, id, rights } });
      return true;
    });
  }

  /** Closes the quarter once the rights of every person are confirmed. */
  complete(actor: Actor, input: unknown) {
    const { microsoftCheck } = parse(completion, input);
    return this.change(actor, async (tx, quarter, now) => {
      const people = await this.people(tx, actor.firmId, quarter, now), open = people.filter(person => !person.confirmed).length;
      if (open) throw blocked(open === 1 ? 'The rights of one person are not confirmed yet.' : `The rights of ${open} people are not confirmed yet.`);
      const staff = people.filter(person => person.kind === 'STAFF').length, clientLogins = people.length - staff;
      await tx.accessReview.create({ data: { firmId: actor.firmId, quarter, staff, clientLogins, microsoftCheck, completedBy: actor.userId, completedAt: now } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'ACCESS_REVIEW_COMPLETED', detail: { firmId: actor.firmId, quarter, staff, clientLogins } });
      return true;
    });
  }

  private async administrator(actor: Actor, tx: Tx) {
    if (!await firmAdministrator(actor, tx)) throw new UiError(403, 'scope.denied', 'Only a firm-wide administrator reviews access rights.');
  }

  /** Changes to staff rights take the same lock on the firm (access-revocation.ts). */
  private change<T>(actor: Actor, work: (tx: Tx, quarter: string, now: Date) => Promise<T>): Promise<T> {
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
      await this.administrator(actor, tx);
      const now = this.clock.now(), { quarter } = accessReviewQuarter(now);
      if (await tx.accessReview.findUnique({ where: { firmId_quarter: { firmId: actor.firmId, quarter } }, select: { id: true } }))
        throw blocked('The review of this quarter is complete.');
      return work(tx, quarter, now);
    }, { timeout: 20_000 });
  }

  /**
   * Everyone who has a right in this firm now or at a set later time. A confirmation of this quarter counts as long as the
   * person has gained nothing since; a right that ended needs no second look.
   */
  private async people(tx: Tx, firmId: string, quarter: string, now: Date) {
    const current = { firmId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
    const staff = await tx.user.findMany({ where: { OR: [{ grants: { some: current } }, { memberships: { some: { firmId } } }] }, take: MOST_PEOPLE + 1,
      orderBy: [{ displayName: 'asc' }, { email: 'asc' }], select: { id: true, displayName: true, email: true, role: true, active: true, grants: { where: current }, memberships: { where: { firmId } } } });
    const places = { firmId, revokedAt: null, archivedAt: null, engagement: { state: { not: 'ARCHIVED_READ_ONLY' as const } } };
    const clients = await tx.portalUser.findMany({ where: { active: true, memberships: { some: places } }, take: MOST_PEOPLE + 1, orderBy: { email: 'asc' },
      select: { id: true, email: true, clientContact: { select: { name: true } }, memberships: { where: places, select: { id: true, clientId: true, engagementId: true } } } });
    if (staff.length > MOST_PEOPLE || clients.length > MOST_PEOPLE) throw new UiError(409, 'access.limit', 'Access records exceed the review window.');
    const [engagementRows, clientRows, confirmations] = await Promise.all([
      tx.engagement.findMany({ where: { firmId }, select: { id: true, name: true, state: true } }),
      tx.client.findMany({ where: { firmId }, select: { id: true, name: true } }),
      tx.accessReviewConfirmation.findMany({ where: { firmId, quarter }, include: { confirmer: { select: { displayName: true, email: true } } }, orderBy: { confirmedAt: 'desc' } }),
    ]);
    const engagements = new Map(engagementRows.map(row => [row.id, row])), companies = new Map(clientRows.map(row => [row.id, row.name]));
    const engagementRight = (id: string) => ({ scope: 'ENGAGEMENT' as const, id, name: engagements.get(id)?.name ?? null, closed: engagements.get(id)?.state === 'ARCHIVED_READ_ONLY' });
    const row = (kind: Kind, id: string, name: string, email: string, role: string | null, active: boolean, shown: Right[], lines: string[]) => {
      lines.sort();
      const found = confirmations.find(item => (kind === 'STAFF' ? item.userId : item.portalUserId) === id && lines.every(line => item.rights.includes(line)));
      return { kind, id, name, email, role, active, shown, lines, rights: digest(lines),
        confirmed: found ? { by: found.confirmer.displayName ?? found.confirmer.email, at: found.confirmedAt.toISOString() } : null };
    };
    return [
      ...staff.map(user => {
        // Rights that were given together, for the same place and time, are shown as one.
        const shown = new Map<string, Right>();
        for (const { capability, clientId, engagementId, grantedAt, expiresAt } of user.grants) {
          const place = engagementId ? engagementRight(engagementId)
            : { scope: clientId ? 'CLIENT' as const : 'FIRM' as const, id: clientId, name: clientId ? companies.get(clientId) ?? null : null, closed: false };
          const from = grantedAt > now ? grantedAt.toISOString() : null, until = expiresAt?.toISOString() ?? null, key = [place.scope, place.id, from, until].join();
          if (!shown.has(key)) shown.set(key, { ...place, team: null, capabilities: [], from, until });
          shown.get(key)!.capabilities.push(capability);
        }
        for (const { engagementId, role } of user.memberships) {
          const own = [...shown.values()].filter(right => right.id === engagementId);
          for (const right of own) right.team = role;
          if (!own.length) shown.set('TEAM,' + engagementId, { ...engagementRight(engagementId), team: role, capabilities: [], from: null, until: null });
        }
        const order = ['FIRM', 'CLIENT', 'ENGAGEMENT'];
        const list = [...shown.values()].map(right => ({ ...right, capabilities: [...new Set(right.capabilities)].sort() }))
          .sort((a, b) => order.indexOf(a.scope) - order.indexOf(b.scope) || (a.name ?? '').localeCompare(b.name ?? ''));
        return row('STAFF', user.id, user.displayName ?? user.email, user.email, user.role, user.active, list, [
          'ROLE ' + user.role,
          ...user.grants.map(g => ['GRANT', g.capability, g.engagementId ? 'ENGAGEMENT ' + g.engagementId : g.clientId ? 'CLIENT ' + g.clientId : 'FIRM',
            'FROM', g.grantedAt.toISOString(), 'UNTIL', g.expiresAt?.toISOString() ?? 'REVOKED'].join(' ')),
          ...user.memberships.map(m => `TEAM ${m.engagementId} ${m.role}`),
        ]);
      }),
      ...clients.map(user => row('CLIENT', user.id, user.clientContact?.name ?? user.email, user.email, null, true,
        user.memberships.map(place => ({ ...engagementRight(place.engagementId), team: null, capabilities: [], from: null, until: null })),
        user.memberships.map(place => `PLACE ${place.engagementId} CLIENT ${place.clientId} ${place.id}`))),
    ];
  }
}
