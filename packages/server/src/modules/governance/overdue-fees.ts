import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { CLOCK, type Clock } from '../../platform/clock.js';
import { DATABASE, type Database } from '../../platform/data.module.js';
import { UiError } from '../../platform/ui-errors.js';
import { AUDIT } from '../../platform/team-separation.js';
import { overduePriorFees, type PriorFee } from '../practice/public.js';
import { partnerAssignmentAt } from './partner-authority.js';

/**
 * R23-D01: fees a client still owes for an earlier year are a threat to independence. They are settled, or the
 * Engagement Partner assesses them, before the next audit report is authorized (docs/parity D-P76).
 */
type Tx = Prisma.TransactionClient;
type Scope = { firmId: string; clientId: string; engagementId: string };
const latest = (tx: Tx, scope: Scope) => tx.overdueFeeAssessment.findFirst({ where: scope, orderBy: { version: 'desc' } });

/** An assessment covers an invoice while the client owes no more on it than was assessed. */
function uncovered(fees: PriorFee[], assessment: { accepted: boolean; invoices: Prisma.JsonValue } | null) {
  const owed = new Map(assessment?.accepted ? (assessment.invoices as PriorFee[]).map(fee => [fee.invoiceId, new Prisma.Decimal(fee.outstanding)]) : []);
  return fees.filter(fee => !(owed.get(fee.invoiceId)?.gte(fee.outstanding) ?? false));
}

/** What stops the report, or null when nothing is overdue or the Partner's assessment covers it. */
export async function overdueFeeBlocker(tx: Tx, scope: Scope, serviceRoute: string | null): Promise<string | null> {
  if (serviceRoute !== AUDIT) return null;
  const open = uncovered(await overduePriorFees(tx, scope), await latest(tx, scope));
  return open.length ? `The client still owes fees for earlier work (${open.slice(0, 5).map(fee => fee.invoiceNumber).join(', ')}${open.length > 5 ? ' and more' : ''}). `
    + 'Settle them, or the Engagement Partner assesses the threat to independence on the engagement page.' : null;
}

const uuid = z.uuid().toLowerCase();
const request = z.strictObject({ accepted: z.boolean(), rationale: z.string().trim().min(10).max(4000), requestKey: uuid, expectedVersion: z.number().int().min(0),
  invoiceIds: z.array(uuid).min(1).max(200) });

@Injectable()
export class OverdueFeeService {
  constructor(@Inject(DATABASE) private readonly database: Pick<Database, '$transaction'>, @Inject(CLOCK) private readonly clock: Clock) {}

  async view(actor: { userId: string; firmId: string }, engagementId: string) {
    return this.database.$transaction(async tx => {
      const { scope, closed } = await this.audit(tx, actor, engagementId), now = this.clock.now();
      if (!await hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw new UiError(403, 'access.denied', 'Engagement read access is required');
      const [fees, assessment] = [await overduePriorFees(tx, scope, now), await latest(tx, scope)];
      return { engagementId: scope.engagementId, fees, resolved: uncovered(fees, assessment).length === 0,
        assessment: assessment && { version: assessment.version, accepted: assessment.accepted, rationale: assessment.rationale, decidedAt: assessment.decidedAt.toISOString() },
        canDecide: !closed && fees.length > 0 && !!await partnerAssignmentAt(tx, scope, actor.userId, now) };
    });
  }

  /** The Partner decides on exactly the invoices they saw. */
  async record(actor: { userId: string; firmId: string }, engagementId: string, input: unknown) {
    const parsed = request.safeParse(input);
    if (!parsed.success) throw new UiError(400, 'request.invalid', 'Give a decision and a reason of at least 10 characters.');
    const body = parsed.data;
    return this.database.$transaction(async tx => {
      const { scope, closed } = await this.audit(tx, actor, engagementId), now = this.clock.now();
      if (!await partnerAssignmentAt(tx, scope, actor.userId, now)) throw new UiError(403, 'access.denied', 'Only the Engagement Partner of this audit assesses overdue fees');
      await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${scope.engagementId}::uuid FOR UPDATE`;
      const existing = await tx.overdueFeeAssessment.findUnique({ where: { requestKey: body.requestKey } });
      if (existing) {
        if (existing.engagementId !== scope.engagementId || existing.decidedByUserId !== actor.userId || existing.accepted !== body.accepted || existing.rationale !== body.rationale)
          throw new UiError(400, 'idempotency.conflict', 'This request key was already used for another decision.');
        return { version: existing.version, accepted: existing.accepted };
      }
      if (closed) throw new UiError(400, 'state.conflict', 'The audit file is closed.');
      const [fees, current] = [await overduePriorFees(tx, scope, now), await latest(tx, scope)];
      if ((current?.version ?? 0) !== body.expectedVersion || fees.map(fee => fee.invoiceId).sort().join() !== [...body.invoiceIds].sort().join())
        throw new UiError(400, 'revision.stale', 'The overdue fees or the assessment changed. Review them again.');
      const version = body.expectedVersion + 1;
      await tx.overdueFeeAssessment.create({ data: { id: randomUUID(), ...scope, version, requestKey: body.requestKey, accepted: body.accepted, invoices: fees,
        rationale: body.rationale, decidedByUserId: actor.userId, decidedAt: now }, select: { id: true } });
      await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId, action: 'OVERDUE_FEES_ASSESSED',
        payload: { version, accepted: body.accepted, invoiceIds: fees.map(fee => fee.invoiceId) } } });
      return { version, accepted: body.accepted };
    });
  }

  private async audit(tx: Tx, actor: { firmId: string }, rawId: string) {
    const id = uuid.safeParse(rawId);
    if (!id.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
    const audit = await tx.engagement.findFirst({ where: { id: id.data, firmId: actor.firmId }, select: { id: true, clientId: true, serviceRoute: true, state: true } });
    if (!audit) throw new UiError(404, 'not.found', 'Engagement not found');
    if (audit.serviceRoute !== AUDIT) throw new UiError(409, 'AUDIT_SERVICE_ROUTE_REQUIRED', 'This check belongs to a financial statement audit');
    return { scope: { firmId: actor.firmId, clientId: audit.clientId, engagementId: audit.id }, closed: audit.state === 'ARCHIVED_READ_ONLY' };
  }
}
