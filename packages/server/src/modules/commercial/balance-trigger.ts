// When the balance of an agreed fee may be invoiced, and the fee note of the final bundle (R23-D01, docs/parity D-P76).
import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { CLOCK, type Clock } from '../../platform/clock.js';
import { DATABASE, type Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { statementsReleasedAt } from '../governance/public.js';
import { financeAuthority, finalInvoiceEvidence, INVOICE_POSTED, INVOICE_SENT } from '../practice/public.js';

type Tx = Prisma.TransactionClient;
type AgreementKey = { firmId: string; id: string; engagementId: string | null };
export type BalanceTrigger = { version: number; clause: string | null; recordedBy: string; recordedAt: string };

const latest = (tx: Tx, firmId: string, agreementId: string) => tx.feeBalanceTrigger.findFirst({ where: { firmId, agreementId }, orderBy: { version: 'desc' } });

/** The report is released, or the signed letter names a trigger of its own, which then wins. */
export async function balanceMayBeInvoiced(tx: Tx, agreement: AgreementKey): Promise<{ released: boolean; letterClause: string | null }> {
  const [trigger, releasedAt] = [await latest(tx, agreement.firmId, agreement.id), agreement.engagementId && await statementsReleasedAt(tx, agreement.engagementId)];
  return { released: !!releasedAt, letterClause: trigger?.clause ?? null };
}

export async function balanceTriggerView(tx: Tx, firmId: string, agreementId: string): Promise<BalanceTrigger | null> {
  const row = await latest(tx, firmId, agreementId);
  if (!row) return null;
  const person = await tx.user.findUnique({ where: { id: row.recordedBy }, select: { displayName: true, email: true } });
  return { version: row.version, clause: row.clause, recordedBy: person?.displayName ?? person?.email ?? 'Unavailable', recordedAt: row.recordedAt.toISOString() };
}

export type FinalFeeNote = { kind: 'BALANCE_INVOICE' | 'LETTER_TRIGGER' | 'EARLIER_INVOICE'; id: string; number: string | number | null; status: string; clause?: string };

/**
 * The fee note of the final bundle. With a fee agreement it is the posted balance invoice, paid or not. Until that
 * exists, only a signed letter that sets a later day lets the bundle go, and the bundle then names the clause.
 * Engagements billed by the earlier service keep its final invoice.
 */
export async function finalFeeNote(tx: Tx, scope: { firmId: string; engagementId: string }): Promise<FinalFeeNote | null> {
  const agreements = await tx.engagementFeeAgreement.findMany({ where: { firmId: scope.firmId, engagementId: scope.engagementId }, select: { id: true, milestones: { where: { kind: 'BALANCE' }, select: { invoiceId: true } } }, orderBy: { id: 'asc' }, take: 2 });
  if (agreements.length === 0) {
    const invoice = await finalInvoiceEvidence(tx, scope.engagementId);
    return invoice && { kind: 'EARLIER_INVOICE', id: invoice.invoiceId, number: invoice.number, status: invoice.status };
  }
  if (agreements.length > 1) return null;
  const [agreement] = agreements, invoiceId = agreement!.milestones[0]?.invoiceId;
  const invoice = invoiceId ? await tx.billingInvoice.findFirst({ where: { firmId: scope.firmId, id: invoiceId, status: { in: [INVOICE_POSTED, INVOICE_SENT] } }, select: { id: true, invoiceNumber: true, status: true } }) : null;
  if (invoice) return { kind: 'BALANCE_INVOICE', id: invoice.id, number: invoice.invoiceNumber, status: invoice.status };
  const trigger = await latest(tx, scope.firmId, agreement!.id);
  return trigger?.clause ? { kind: 'LETTER_TRIGGER', id: trigger.id, number: null, status: 'LATER', clause: trigger.clause } : null;
}

const request = z.strictObject({ version: z.number().int().nonnegative(), clause: z.string().trim().min(10).max(1000).nullable(), reviewed: z.literal(true) });
const refuse = (code: string, message: string) => new UiError(code === 'scope.denied' ? 403 : 400, code, message);

@Injectable()
export class BalanceTriggerService {
  constructor(@Inject(DATABASE) private readonly database: Pick<Database, '$transaction'>, @Inject(CLOCK) private readonly clock: Clock) {}

  /** Whoever may draft the client's invoices records the clause of the signed letter, or withdraws it, until the balance is invoiced. */
  async record(actor: StaffSessionActor, agreementId: string, input: unknown): Promise<{ version: number }> {
    const parsed = request.safeParse(input);
    if (!parsed.success) throw refuse('request.invalid', 'Name the clause of the signed letter in at least 10 characters and confirm that you read it.');
    const { version, clause } = parsed.data, { firmId } = actor;
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
      const agreement = await tx.engagementFeeAgreement.findFirst({ where: { firmId, id: agreementId }, include: { milestones: true } });
      if (!agreement || !await financeAuthority(actor, 'BILLING', agreement.practiceClientId, tx)) throw refuse('scope.denied', 'Fee agreement unavailable.');
      if (agreement.milestones.some(milestone => milestone.kind === 'BALANCE' && milestone.invoiceId)) throw refuse('gate.blocked', 'The balance is already invoiced.');
      const current = await latest(tx, firmId, agreementId);
      if ((current?.version ?? 0) !== version) throw refuse('revision.stale', 'The invoice trigger changed. Review it again.');
      if ((current?.clause ?? null) === clause) throw refuse('request.invalid', 'This is already the recorded trigger.');
      const letter = await tx.commercialDocument.findFirst({ where: { firmId, proposalId: agreement.proposalId, kind: 'ENGAGEMENT_LETTER', supersededBy: { none: {} } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
      if (!letter) throw refuse('gate.blocked', 'The engagement letter of this fee agreement is missing.');
      await tx.feeBalanceTrigger.create({ data: { id: randomUUID(), firmId, agreementId, version: version + 1, letterId: letter.id, clause, recordedBy: actor.userId, recordedAt: this.clock.now() }, select: { id: true } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'BALANCE_TRIGGER_RECORDED', detail: { firmId, agreementId, version: version + 1, letterId: letter.id, letterSetsTrigger: clause !== null } });
      return { version: version + 1 };
    });
  }
}
