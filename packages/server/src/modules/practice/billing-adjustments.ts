// Credit notes, write-offs and refunds: finance asks for them and a Partner decides (R23-D07, docs/parity D-P75).
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { denied, exactMoney, isUniqueViolation, lockAccount, lockClient, lockFirm, refusal, requireCreditable, requireFinance } from './billing.js';
import { billingDecimal, intentHash, lockReceipt, netAppliedToReceipt, REFUND_RECEIPT, replay, retain } from './billing-commands.js';

type Tx = Prisma.TransactionClient;
export const PENDING = 'PENDING_REVIEW';
const text = (most: number) => z.string().trim().min(1).max(most);
const refund = z.strictObject({ requestId: z.guid(), amount: z.string().regex(/^\d{1,13}(\.\d{1,6})?$/), reference: text(200), reason: text(1000), reviewed: z.literal(true) });
const decision = z.strictObject({ approve: z.boolean(), reason: text(1000), reviewed: z.literal(true) });

@Injectable()
export class BillingAdjustmentService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** A finance manager asks to pay back money of a receipt that no invoice uses. */
  async requestRefund(actor: StaffSessionActor, receiptId: string, input: unknown): Promise<string> {
    const parsed = refund.safeParse(input), amount = parsed.success ? new Prisma.Decimal(parsed.data.amount) : null;
    if (!parsed.success || !amount?.gt(0) || !exactMoney(amount)) throw refusal('billing.invalid', 'Review a positive refund amount, its bank reference and a reason.');
    const { reference, reason } = parsed.data, requestId = parsed.data.requestId.toLowerCase();
    try {
      return await this.database.$transaction(async tx => {
        const { receipt, clientId } = await this.receiptForUpdate(tx, actor.firmId, receiptId);
        await requireFinance(tx, actor, 'MANAGER', clientId);
        const hash = intentHash(REFUND_RECEIPT, actor.firmId, clientId, [receipt.id, billingDecimal(amount), reference, reason]);
        const retained = await replay(tx, actor, clientId, requestId, REFUND_RECEIPT, hash);
        if (retained) return retained.resultId;
        await this.requireUnused(tx, receipt, amount);
        const id = randomUUID(), now = this.clock.now();
        await tx.billingAdjustment.create({ data: { id, firmId: actor.firmId, billingAccountId: receipt.billingAccountId, kind: 'REFUND', receiptId: receipt.id,
          reference, currency: receipt.currency, amount, reason, requestId, submittedBy: actor.userId, submittedAt: now }, select: { id: true } });
        await retain(tx, actor, clientId, requestId, REFUND_RECEIPT, hash, { action: REFUND_RECEIPT, resultId: id, receiptId: receipt.id, invoiceId: null,
          amount: billingDecimal(amount), createdAt: now.toISOString() });
        return id;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw refusal('billing.duplicate', 'Another request already uses this reference.');
      throw error;
    }
  }

  /** A Partner who did not ask for it decides. An approved credit note or write-off takes effect at once. */
  async review(actor: StaffSessionActor, id: string, input: unknown): Promise<void> {
    const parsed = decision.safeParse(input);
    if (!parsed.success) throw refusal('request.invalid', 'Confirm the review and give a reason of at most 1,000 characters.');
    const { approve, reason } = parsed.data, status = approve ? 'APPROVED' : 'REJECTED', firmId = actor.firmId;
    await this.database.$transaction(async tx => {
      await lockFirm(tx, firmId);
      if (!await firmPartnerAuthority(actor, true, this.clock.now(), tx)) throw denied();
      const request = await tx.billingAdjustment.findFirst({ where: { firmId, id } });
      if (!request) throw denied();
      if (request.status === status && request.reviewedBy === actor.userId && request.reviewReason === reason) return;
      if (request.status !== PENDING) throw refusal('protected-state.denied', 'This request is already decided.');
      if (request.submittedBy === actor.userId) throw refusal('protected-state.denied', 'Another Partner must decide the request you made.');
      const now = this.clock.now();
      if (approve) {
        if (request.receiptId) await this.requireUnused(tx, (await this.receiptForUpdate(tx, firmId, request.receiptId)).receipt, request.amount);
        else {
          await requireCreditable(tx, firmId, request.invoiceId!, request.amount);
          await tx.billingCreditNote.create({ data: { id: randomUUID(), firmId, billingAccountId: request.billingAccountId, invoiceId: request.invoiceId!,
            noteNumber: request.reference, kind: request.kind, currency: request.currency, amount: request.amount, reason: request.reason,
            status: 'ISSUED', createdByUserId: request.submittedBy, createdAt: now }, select: { id: true } });
        }
      }
      await tx.billingAdjustment.update({ where: { id }, data: { status, reviewedBy: actor.userId, reviewedAt: now, reviewReason: reason }, select: { id: true } });
    });
  }

  private async receiptForUpdate(tx: Tx, firmId: string, receiptId: string) {
    await lockFirm(tx, firmId);
    const found = await tx.billingReceipt.findFirst({ where: { firmId, id: receiptId }, select: { billingAccountId: true } });
    const account = found && await tx.billingAccount.findFirst({ where: { firmId, id: found.billingAccountId } });
    if (!account) throw denied();
    await lockClient(tx, firmId, account.clientId);
    await lockAccount(tx, firmId, account.id);
    const receipt = await lockReceipt(tx, firmId, receiptId);
    if (!receipt) throw denied();
    return { receipt, clientId: account.clientId };
  }

  private async requireUnused(tx: Tx, receipt: { firmId: string; id: string; amount: Prisma.Decimal }, amount: Prisma.Decimal) {
    if (amount.gt(receipt.amount.minus(await netAppliedToReceipt(tx, receipt.firmId, receipt.id))))
      throw refusal('billing.over-refund', 'The refund is more than the money of this receipt that no invoice uses. Reverse its allocation first.');
  }
}
