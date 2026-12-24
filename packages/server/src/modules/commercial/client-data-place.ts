// Where client data is kept, and what the engagement letter says about it (R23-D08, docs/parity D-P74).
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';

type Tx = Prisma.TransactionClient;
type Place = { id: string; outsideQatar: boolean; place: string; provider: string };

export const DATA_PLACE_REQUIRED = 'Record where client data is kept in Commercial settings.';
const text = (most: number) => z.string().trim().min(2).max(most);
const approval = z.strictObject({ version: z.number().int().nonnegative(), outsideQatar: z.boolean(), place: text(300), provider: text(200),
  reason: text(1000).nullable(), approved: z.literal(true) }).refine(value => value.outsideQatar === (value.reason !== null));

export const currentDataPlace = (tx: Tx | Database, firmId: string) => tx.clientDataPlace.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });
const sameNews = (a: Place, b: Place) => a.outsideQatar === b.outsideQatar && a.place === b.place && a.provider === b.provider;

/** What the letter tells the client. Data that stays in Qatar needs no word. */
export const dataPlaceSection = (place: Place) => place.outsideQatar
  ? { heading: 'Where your information is kept', paragraphs: [`We keep the information you give us outside Qatar: ${place.place}. It is kept by ${place.provider}. The Partner has approved this.`] }
  : null;
/** A letter stays right as long as its client was told what is true now. */
export function letterTellsPlace(letterPlace: Place | null, current: Place): boolean {
  return letterPlace ? sameNews(letterPlace, current) || (!letterPlace.outsideQatar && !current.outsideQatar) : !current.outsideQatar;
}

@Injectable()
export class ClientDataPlaceService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The recorded place, and the clients with an open engagement whose letter says something else. */
  async read(actor: StaffSessionActor) {
    return this.database.$transaction(async tx => {
      await this.partner(actor, tx);
      const { firmId } = actor, current = await currentDataPlace(tx, firmId);
      const letters = current ? await tx.commercialDocument.findMany({
        where: { firmId, kind: 'ENGAGEMENT_LETTER', supersededBy: { none: {} }, proposal: { feeAgreements: { some: { engagement: { state: { notIn: ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'] } } } } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { proposalId: true, clientDataPlace: true, proposal: { select: { practiceClientId: true, periodStart: true, periodEnd: true } } },
      }) : [];
      const latest = [...new Map(letters.map(letter => [letter.proposalId, letter] as const).reverse()).values()].reverse();
      const outdated = current ? latest.filter(letter => !letterTellsPlace(letter.clientDataPlace, current)) : [];
      const names = new Map((await tx.client.findMany({ where: { firmId, id: { in: outdated.map(letter => letter.proposal!.practiceClientId!) } }, select: { id: true, name: true } })).map(row => [row.id, row.name]));
      const approver = current && await tx.user.findUnique({ where: { id: current.approvedBy }, select: { displayName: true, email: true } });
      return {
        current: current && { version: current.version, outsideQatar: current.outsideQatar, place: current.place, provider: current.provider, reason: current.reason,
          approvedBy: approver?.displayName ?? approver?.email ?? 'Unavailable', approvedAt: current.approvedAt.toISOString() },
        outdatedLetters: outdated.slice(0, 200).map(({ proposalId, proposal }) => ({ proposalId: proposalId!, clientName: names.get(proposal!.practiceClientId!) ?? 'Unavailable',
          periodStart: proposal!.periodStart.toISOString().slice(0, 10), periodEnd: proposal!.periodEnd.toISOString().slice(0, 10) })),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** The Partner approves where client data is kept from now on. */
  approve(actor: StaffSessionActor, input: unknown) {
    const parsed = approval.safeParse(input);
    if (!parsed.success) throw new UiError(400, 'request.invalid', 'Review the entered values.');
    const { version, outsideQatar, place, provider, reason } = parsed.data;
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
      await this.partner(actor, tx);
      const current = await currentDataPlace(tx, actor.firmId);
      if ((current?.version ?? 0) !== version) throw new UiError(409, 'revision.stale', 'The recorded place changed. Review it again.');
      if (current && sameNews(current, { ...current, outsideQatar, place, provider }) && current.reason === reason) return { version };
      const created = await tx.clientDataPlace.create({ data: { firmId: actor.firmId, version: version + 1, outsideQatar, place, provider, reason, approvedBy: actor.userId, approvedAt: this.clock.now() } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'CLIENT_DATA_PLACE_APPROVED', detail: { firmId: actor.firmId, clientDataPlaceId: created.id, version: created.version, outsideQatar } });
      return { version: created.version };
    });
  }

  private async partner(actor: StaffSessionActor, tx: Tx) {
    if (!await firmCommercialAuthority(actor, this.clock.now(), tx)) throw new UiError(403, 'scope.denied', 'Only a firm-wide Partner approves where client data is kept.');
  }
}
