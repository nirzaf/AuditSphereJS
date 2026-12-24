// The dated setting for VAT and for the ledger accounts of invoices and income (R23-D07, docs/parity D-P75).
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { AccountingDate, CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { uuidv7 } from '../../platform/uuid.js';
import { denied, financeAuthority, lockFirm, refusal } from './billing.js';

type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

const account = z.guid().transform(id => id.toLowerCase());
const day = z.string().refine(value => { try { return !!AccountingDate.fromISO(value); } catch { return false; } });
const setting = z.strictObject({
  version: z.number().int().nonnegative(), effectiveFrom: day, vatRatePercent: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/),
  vatAccountId: account.nullable(), receivableAccountId: account, advanceAccountId: account, incomeAccountId: account, writeOffAccountId: account,
  reason: z.string().trim().min(5).max(1000), reviewed: z.literal(true),
});
const confirmation = z.strictObject({ version: z.number().int().positive(), reviewed: z.literal(true) });
const invalid = () => refusal('request.invalid', 'Review the entered values.');

/** The confirmed setting in force on a day in Qatar, or null when none covers it. */
export const invoicePolicyOn = (client: Tx | Database, firmId: string, on: AccountingDate) => client.firmInvoicePolicy.findFirst({
  where: { firmId, confirmedBy: { not: null }, effectiveFrom: { lte: on.startOfUtcDay() } }, orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
});
export const latestInvoicePolicy = (client: Tx | Database, firmId: string) => client.firmInvoicePolicy.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });

/** VAT on a net amount for an invoice drafted now, to two decimals. No confirmed setting means no VAT. */
export async function vatOn(client: Tx | Database, firmId: string, net: Prisma.Decimal, at = new Date()): Promise<Prisma.Decimal> {
  const policy = await invoicePolicyOn(client, firmId, AccountingDate.fromDohaInstant(at));
  return net.mul(policy?.vatRatePercent ?? 0).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

const NEEDED = {
  receivableAccountId: ['ASSET', 'DEBIT', 'The receivables account must be an asset account with a debit balance.'],
  advanceAccountId: ['LIABILITY', 'CREDIT', 'An advance is a liability until it is earned. Choose a liability account with a credit balance.'],
  incomeAccountId: ['REVENUE', 'CREDIT', 'The income account must be a revenue account with a credit balance.'],
  writeOffAccountId: ['EXPENSE', 'DEBIT', 'The write-off account must be an expense account with a debit balance.'],
  vatAccountId: ['LIABILITY', 'CREDIT', 'The VAT account must be a liability account with a credit balance.'],
} as const;

@Injectable()
export class InvoicePolicyService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Finance records the setting. It counts for nothing until a Partner confirms it. */
  async record(actor: Actor, input: unknown): Promise<{ version: number }> {
    const parsed = setting.safeParse(input);
    if (!parsed.success) throw invalid();
    const { version, effectiveFrom, reviewed: _reviewed, ...values } = parsed.data;
    const rate = new Prisma.Decimal(values.vatRatePercent);
    if (rate.gt(100) || rate.gt(0) !== (values.vatAccountId !== null))
      throw refusal('finance.setting-invalid', 'Give a VAT rate from 0 to 100 percent, and a VAT account only when the rate is above zero.');
    if (values.vatAccountId === values.advanceAccountId) throw refusal('finance.setting-invalid', 'VAT and advances need separate accounts.');
    return this.database.$transaction(async tx => {
      await lockFirm(tx, actor.firmId);
      if (!await financeAuthority(actor, 'MANAGER', null, tx)) throw denied();
      const latest = await latestInvoicePolicy(tx, actor.firmId);
      if ((latest?.version ?? 0) !== version) throw refusal('revision.stale', 'The invoice setting changed. Review it again.');
      await this.checkAccounts(tx, actor.firmId, values);
      await this.checkChange(tx, actor.firmId, AccountingDate.fromISO(effectiveFrom), values);
      const created = await tx.firmInvoicePolicy.create({ data: { id: uuidv7(), firmId: actor.firmId, version: version + 1, ...values,
        effectiveFrom: AccountingDate.fromISO(effectiveFrom).startOfUtcDay(), recordedBy: actor.userId, recordedAt: this.clock.now() } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'INVOICE_SETTING_RECORDED', detail: { firmId: actor.firmId, version: created.version, effectiveFrom, vatRatePercent: values.vatRatePercent } });
      return { version: created.version };
    });
  }

  /** A Partner other than the recorder confirms the newest setting. */
  async confirm(actor: Actor, input: unknown): Promise<{ version: number }> {
    const parsed = confirmation.safeParse(input);
    if (!parsed.success) throw invalid();
    return this.database.$transaction(async tx => {
      await lockFirm(tx, actor.firmId);
      if (!await firmPartnerAuthority(actor, true, this.clock.now(), tx)) throw denied();
      const latest = await latestInvoicePolicy(tx, actor.firmId);
      if (latest?.version !== parsed.data.version) throw refusal('revision.stale', 'The invoice setting changed. Review it again.');
      if (latest.confirmedBy) {
        if (latest.confirmedBy === actor.userId) return { version: latest.version };
        throw refusal('protected-state.denied', 'This setting is already confirmed.');
      }
      if (latest.recordedBy === actor.userId) throw refusal('protected-state.denied', 'Another Partner must confirm the setting you recorded.');
      await this.checkAccounts(tx, actor.firmId, latest);
      await this.checkChange(tx, actor.firmId, AccountingDate.fromUtcInstant(latest.effectiveFrom), latest);
      await tx.firmInvoicePolicy.update({ where: { id: latest.id }, data: { confirmedBy: actor.userId, confirmedAt: this.clock.now() }, select: { id: true } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'INVOICE_SETTING_CONFIRMED', detail: { firmId: actor.firmId, version: latest.version } });
      return { version: latest.version };
    });
  }

  private async checkAccounts(tx: Tx, firmId: string, values: Record<keyof typeof NEEDED, string | null>) {
    const names = Object.keys(NEEDED) as (keyof typeof NEEDED)[], ids = names.flatMap(name => values[name] ?? []);
    const accounts = new Map((await tx.firmAccount.findMany({ where: { firmId, id: { in: ids } } })).map(row => [row.id, row]));
    for (const name of names) {
      const id = values[name], [type, side, message] = NEEDED[name];
      if (id === null) continue;
      const found = accounts.get(id);
      if (!found || !found.postingAllowed || found.accountType !== type || found.normalSide !== side) throw refusal('finance.setting-invalid', message);
    }
  }

  /** A later setting starts today or later, and keeps the two accounts that open invoices and advances sit on. */
  private async checkChange(tx: Tx, firmId: string, from: AccountingDate, values: { receivableAccountId: string; advanceAccountId: string }) {
    const confirmed = await tx.firmInvoicePolicy.findFirst({ where: { firmId, confirmedBy: { not: null } }, orderBy: { version: 'desc' } });
    if (!confirmed) return;
    if (from.isBefore(AccountingDate.fromDohaInstant(this.clock.now())))
      throw refusal('finance.setting-invalid', 'A changed setting must start today or later. Invoices already drafted keep the old one.');
    if (from.isBefore(AccountingDate.fromUtcInstant(confirmed.effectiveFrom)))
      throw refusal('finance.setting-invalid', 'A changed setting cannot start before the confirmed one.');
    if (confirmed.receivableAccountId !== values.receivableAccountId || confirmed.advanceAccountId !== values.advanceAccountId)
      throw refusal('finance.setting-invalid', 'Keep the same receivables and advance accounts, so that open balances clear.');
  }
}
