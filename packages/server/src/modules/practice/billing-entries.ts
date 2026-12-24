// Ledger entries of invoices, receipts, credits and refunds, and the income entry after release (R23-D07, docs/parity D-P75).
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { AccountingDate, CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { uuidv7 } from '../../platform/uuid.js';
import { finalPackageReleasedAt } from '../governance/public.js';
import { denied, financeAuthority, INVOICE_POSTED, INVOICE_SENT, isUniqueViolation, lockFirm, refusal, requireFinance } from './billing.js';
import { createFirmJournalDraftIn, JOURNAL_CANCELLED, PERIOD_OPEN } from './firm-ledger.js';
import { invoicePolicyOn, latestInvoicePolicy } from './invoice-policy.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Line = { account: string | null; debit?: Prisma.Decimal; credit?: Prisma.Decimal };
const KINDS = ['INVOICE', 'RECEIPT', 'CREDIT', 'REFUND', 'INCOME'] as const;
type Kind = typeof KINDS[number];
type Entry = { day: AccountingDate; currency: string; text: string; lines: Line[]; income?: { letterId: string; releasedAt: Date; amount: Prisma.Decimal } };
const PAGE = 50;
const zero = () => new Prisma.Decimal(0);
const doha = (at: Date) => AccountingDate.fromDohaInstant(at);
const command = z.strictObject({ kind: z.enum(KINDS), sourceId: z.guid().transform(id => id.toLowerCase()),
  cashAccountId: z.guid().transform(id => id.toLowerCase()).nullable(), letterBasis: z.string().trim().min(10).max(1000).nullable(), reviewed: z.literal(true) });
const sourceKind = (kind: Kind) => `BILLING_${kind}`;

/** An entry stands until its journal is cancelled or its posting is reversed. */
const stands = (kind: Kind, firmId: string, key: Prisma.Sql) => Prisma.sql`EXISTS (SELECT FROM "FirmJournal" j WHERE j."firmId" = ${firmId}::uuid
  AND j."sourceKind" = ${sourceKind(kind)} AND j."sourceKey" = ${key}::text AND j.status <> 'CANCELLED' AND NOT EXISTS (
    SELECT FROM "FirmPosting" p JOIN "FirmPosting" r ON r."firmId" = p."firmId" AND r."reversalOfPostingId" = p.id
    WHERE p."firmId" = j."firmId" AND p."journalId" = j.id))`;

@Injectable()
export class BillingEntryService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Finance prepares one entry as a draft journal. It then takes the ordinary review and posting by someone else. */
  async prepare(actor: Actor, input: unknown): Promise<string> {
    const parsed = command.safeParse(input);
    if (!parsed.success) throw refusal('request.invalid', 'Review the entered values.');
    const { kind, sourceId, cashAccountId, letterBasis } = parsed.data, firmId = actor.firmId;
    if ((kind === 'INCOME') !== (letterBasis !== null))
      throw refusal('request.invalid', 'Confirm that the signed letter supports booking the fee on release, and name the clause.');
    if ((kind === 'RECEIPT' || kind === 'REFUND') !== (cashAccountId !== null)) throw refusal('request.invalid', 'Choose the bank or cash account.');
    try {
      return await this.database.$transaction(async tx => {
        await lockFirm(tx, firmId);
        await requireFinance(tx, actor, 'MANAGER', null);
        const earlier = await this.journals(tx, firmId, kind, sourceId), standing = earlier.find(journal => journal.stands);
        if (standing) return standing.id;
        const entry = kind === 'INVOICE' ? await this.invoiceEntry(tx, firmId, sourceId)
          : kind === 'RECEIPT' ? await this.receiptEntry(tx, firmId, sourceId, cashAccountId!)
          : kind === 'CREDIT' ? await this.creditEntry(tx, firmId, sourceId)
          : kind === 'REFUND' ? await this.refundEntry(tx, firmId, sourceId, cashAccountId!)
          : await this.incomeEntry(tx, firmId, sourceId);
        const period = await tx.firmPeriod.findFirst({ where: { firmId, status: PERIOD_OPEN, periodCode: { gte: entry.day.toISO().slice(0, 7) } }, orderBy: { periodCode: 'asc' }, select: { id: true } });
        if (!period) throw refusal('gate.blocked', `Open the firm period ${entry.day.toISO().slice(0, 7)} or a later one first.`);
        const revision = earlier.length + 1;
        const id = await createFirmJournalDraftIn(tx, actor, {
          periodId: period.id, journalNumber: `${kind}-${sourceId.replaceAll('-', '')}-${revision}`, sourceKind: sourceKind(kind), sourceKey: sourceId,
          sourceRevision: revision, postingPurpose: 'BILLING', currency: entry.currency, evidence: null,
          lines: entry.lines.map(({ account, debit = zero(), credit = zero() }) => ({ firmAccountId: account!, description: entry.text.slice(0, 300), debit, credit }))
            .filter(line => !line.debit.isZero() || !line.credit.isZero()),
        });
        if (entry.income) await tx.feeIncomeEntry.create({ data: { id: uuidv7(), firmId, agreementId: sourceId, journalId: id, ...entry.income,
          letterBasis: letterBasis!, confirmedBy: actor.userId, confirmedAt: this.clock.now() }, select: { id: true } });
        return id;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw refusal('ledger.duplicate', 'Journal or source identity is already used.');
      throw error;
    }
  }

  private async journals(tx: Tx, firmId: string, kind: Kind, key: string) {
    const journals = await tx.firmJournal.findMany({ where: { firmId, sourceKind: sourceKind(kind), sourceKey: key }, select: { id: true, status: true } });
    const postings = await tx.firmPosting.findMany({ where: { firmId, journalId: { in: journals.map(journal => journal.id) } }, select: { id: true, journalId: true } });
    const reversed = new Set((await tx.firmPosting.findMany({ where: { firmId, reversalOfPostingId: { in: postings.map(posting => posting.id) } }, select: { reversalOfPostingId: true } })).map(row => row.reversalOfPostingId));
    return journals.map(({ id, status }) => ({ id, stands: status !== JOURNAL_CANCELLED && !postings.some(posting => posting.journalId === id && reversed.has(posting.id)) }));
  }

  private async setting(tx: Tx, firmId: string, on: AccountingDate) {
    const policy = await invoicePolicyOn(tx, firmId, on);
    if (!policy) throw refusal('gate.blocked', `No confirmed invoice setting covers ${on.toISO()}. Record one and let a Partner confirm it.`);
    return policy;
  }

  /** The posted invoice of a fee agreement. Other invoices have no release that could earn them. */
  private async feeInvoice(tx: Tx, firmId: string, id: string) {
    const [invoice, milestone] = await Promise.all([
      tx.billingInvoice.findFirst({ where: { firmId, id, status: { in: [INVOICE_POSTED, INVOICE_SENT] } } }),
      tx.feeMilestone.findFirst({ where: { firmId, invoiceId: id }, select: { agreementId: true } }),
    ]);
    if (!invoice?.postedAt || !milestone) throw refusal('gate.blocked', 'Only a posted invoice of a fee agreement has a prepared ledger entry.');
    return { ...invoice, postedAt: invoice.postedAt, agreementId: milestone.agreementId };
  }

  /** The client owes the invoice. The fee is an advance until the report is released. */
  private async invoiceEntry(tx: Tx, firmId: string, id: string): Promise<Entry> {
    const invoice = await this.feeInvoice(tx, firmId, id), day = doha(invoice.postedAt), policy = await this.setting(tx, firmId, day);
    return { day, currency: invoice.currency, text: `Invoice ${invoice.invoiceNumber}`, lines: [
      { account: policy.receivableAccountId, debit: invoice.total }, { account: policy.advanceAccountId, credit: invoice.subtotal },
      ...await this.vat(tx, firmId, invoice, vat => ({ credit: vat }), invoice.tax)] };
  }

  private async receiptEntry(tx: Tx, firmId: string, id: string, cash: string): Promise<Entry> {
    const receipt = await tx.billingReceipt.findFirst({ where: { firmId, id, status: 'RECORDED' } });
    if (!receipt) throw denied();
    const day = doha(receipt.receivedAt), policy = await this.setting(tx, firmId, day);
    await this.requireCash(tx, firmId, cash, policy.receivableAccountId);
    return { day, currency: receipt.currency, text: `Receipt ${receipt.reference}`, lines: [{ account: cash, debit: receipt.amount }, { account: policy.receivableAccountId, credit: receipt.amount }] };
  }

  private async refundEntry(tx: Tx, firmId: string, id: string, cash: string): Promise<Entry> {
    const refund = await tx.billingAdjustment.findFirst({ where: { firmId, id, kind: 'REFUND', status: 'APPROVED' } });
    if (!refund?.reviewedAt) throw denied();
    const day = doha(refund.reviewedAt), policy = await this.setting(tx, firmId, day);
    await this.requireCash(tx, firmId, cash, policy.receivableAccountId);
    return { day, currency: refund.currency, text: `Refund ${refund.reference}`, lines: [{ account: policy.receivableAccountId, debit: refund.amount }, { account: cash, credit: refund.amount }] };
  }

  /** A credit note takes back the advance, or income once it is booked, and its share of VAT. A write-off is an expense. */
  private async creditEntry(tx: Tx, firmId: string, id: string): Promise<Entry> {
    const note = await tx.billingCreditNote.findFirst({ where: { firmId, id, status: 'ISSUED' } });
    if (!note) throw denied();
    const invoice = await this.feeInvoice(tx, firmId, note.invoiceId), day = doha(note.createdAt), policy = await this.setting(tx, firmId, day);
    const owed: Line = { account: policy.receivableAccountId, credit: note.amount };
    if (note.kind === 'WRITE_OFF') return { day, currency: note.currency, text: `Write-off ${note.noteNumber}`, lines: [{ account: policy.writeOffAccountId, debit: note.amount }, owed] };
    const vat = note.amount.mul(invoice.tax).div(invoice.total).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const earned = (await this.journals(tx, firmId, 'INCOME', invoice.agreementId)).some(journal => journal.stands);
    return { day, currency: note.currency, text: `Credit note ${note.noteNumber}`, lines: [
      { account: earned ? policy.incomeAccountId : policy.advanceAccountId, debit: note.amount.minus(vat) },
      ...await this.vat(tx, firmId, invoice, amount => ({ debit: amount }), vat), owed] };
  }

  /** The agreed fee without VAT, less what credit notes already took off the advance, becomes income on release. */
  private async incomeEntry(tx: Tx, firmId: string, id: string): Promise<Entry> {
    const agreement = await tx.engagementFeeAgreement.findFirst({ where: { firmId, id }, include: { milestones: { select: { invoiceId: true } } } });
    if (!agreement) throw denied();
    const releasedAt = agreement.engagementId && await finalPackageReleasedAt(tx, agreement.engagementId);
    if (!releasedAt) throw refusal('gate.blocked', 'The fee stays an advance until the report is released.');
    const letter = await tx.commercialDocument.findFirst({ where: { firmId, proposalId: agreement.proposalId, kind: 'ENGAGEMENT_LETTER', supersededBy: { none: {} } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    if (!letter) throw refusal('gate.blocked', 'The engagement letter of this fee agreement is missing.');
    const day = doha(releasedAt), policy = await this.setting(tx, firmId, day);
    const notes = await tx.billingCreditNote.findMany({ where: { firmId, status: 'ISSUED', invoiceId: { in: agreement.milestones.flatMap(milestone => milestone.invoiceId ?? []) } }, select: { id: true } });
    let credited = zero();
    for (const note of notes) {
      const entry = (await this.journals(tx, firmId, 'CREDIT', note.id)).find(journal => journal.stands);
      if (!entry) throw refusal('gate.blocked', 'Prepare the ledger entry of each credit note of this fee agreement first.');
      const lines = await tx.firmJournalLine.findMany({ where: { firmId, journalId: entry.id, firmAccountId: policy.advanceAccountId }, select: { debit: true } });
      credited = lines.reduce((sum, line) => sum.plus(line.debit), credited);
    }
    const amount = agreement.agreedFee.minus(credited);
    if (!amount.gt(0)) throw refusal('gate.blocked', 'Credit notes took back the whole fee. There is no income to book.');
    return { day, currency: agreement.currency, text: 'Fee earned on release of the report', income: { letterId: letter.id, releasedAt, amount },
      lines: [{ account: policy.advanceAccountId, debit: amount }, { account: policy.incomeAccountId, credit: amount }] };
  }

  /** VAT goes back to the account that was in force when the invoice was drafted. */
  private async vat(tx: Tx, firmId: string, invoice: { createdAt: Date }, side: (vat: Prisma.Decimal) => Omit<Line, 'account'>, vat: Prisma.Decimal): Promise<Line[]> {
    if (vat.isZero()) return [];
    const { vatAccountId } = await this.setting(tx, firmId, doha(invoice.createdAt));
    if (!vatAccountId) throw refusal('gate.blocked', 'The invoice carries VAT, but the setting of its date names no VAT account.');
    return [{ account: vatAccountId, ...side(vat) }];
  }

  private async requireCash(tx: Tx, firmId: string, id: string, receivable: string) {
    const account = await tx.firmAccount.findFirst({ where: { firmId, id } });
    if (account?.accountType !== 'ASSET' || account.normalSide !== 'DEBIT' || !account.postingAllowed || id === receivable)
      throw refusal('request.invalid', 'Choose a bank or cash account that is open for posting.');
  }

  /** The setting, the requests a Partner decides, and what still needs a ledger entry. Firm-wide finance and Partners only. */
  async workspace(actor: Actor) {
    return this.database.$transaction(async tx => {
      const { firmId } = actor, now = this.clock.now();
      const [reader, manager, partner] = [await financeAuthority(actor, 'BILLING', null, tx), await financeAuthority(actor, 'MANAGER', null, tx), await firmPartnerAuthority(actor, true, now, tx)];
      if (!reader && !partner) throw refusal('scope.denied', 'Invoice accounting requires a firm-wide finance or Partner assignment.');
      const today = doha(now);
      const [latest, current, history, accounts, profile, requests, missing] = [
        await latestInvoicePolicy(tx, firmId), await invoicePolicyOn(tx, firmId, today),
        await tx.firmInvoicePolicy.findMany({ where: { firmId }, orderBy: { version: 'desc' }, take: 20 }),
        await tx.firmAccount.findMany({ where: { firmId, postingAllowed: true }, orderBy: { code: 'asc' }, take: 1000 }),
        await tx.firmFinanceProfile.findFirst({ where: { firmId, approved: true }, select: { functionalCurrency: true } }),
        await tx.$queryRaw<{ id: string; kind: string; clientName: string; invoiceId: string | null; subject: string; reference: string; currency: string; amount: Prisma.Decimal; reason: string;
          status: string; submittedBy: string; submittedAt: Date; reviewedBy: string | null; reviewedAt: Date | null; reviewReason: string | null }[]>`
          SELECT a.id, a.kind, COALESCE(c."legalName", c.name) AS "clientName", a."invoiceId", COALESCE(i."invoiceNumber", r.reference) AS subject, a.reference, a.currency, a.amount,
            a.reason, a.status, a."submittedBy", a."submittedAt", a."reviewedBy", a."reviewedAt", a."reviewReason"
          FROM "BillingAdjustment" a JOIN "BillingAccount" b ON b."firmId" = a."firmId" AND b.id = a."billingAccountId"
          JOIN "Client" c ON c."firmId" = b."firmId" AND c.id = b."clientId"
          LEFT JOIN "BillingInvoice" i ON i."firmId" = a."firmId" AND i.id = a."invoiceId"
          LEFT JOIN "BillingReceipt" r ON r."firmId" = a."firmId" AND r.id = a."receiptId"
          WHERE a."firmId" = ${firmId}::uuid ORDER BY a.status = 'PENDING_REVIEW' DESC, a."submittedAt" DESC, a.id LIMIT ${PAGE + 1}`,
        await this.missing(tx, firmId),
      ];
      const people = new Map((await tx.user.findMany({ where: { id: { in: [...history.flatMap(row => [row.recordedBy, row.confirmedBy ?? []].flat()), ...requests.flatMap(row => [row.submittedBy, row.reviewedBy ?? []].flat())] } },
        select: { id: true, displayName: true, email: true } })).map(user => [user.id, user.displayName ?? user.email]));
      const person = (id: string | null) => id && (people.get(id) ?? 'Unavailable'), names = new Map(accounts.map(row => [row.id, `${row.code} · ${row.name}`]));
      const name = (id: string | null) => id && (names.get(id) ?? 'Account closed for posting');
      const choices = (type: string) => accounts.filter(row => row.accountType === type && row.normalSide === (type === 'ASSET' || type === 'EXPENSE' ? 'DEBIT' : 'CREDIT')).map(row => ({ id: row.id, label: names.get(row.id)! }));
      return {
        today: today.toISO(), currency: profile?.functionalCurrency ?? null, version: latest?.version ?? 0, currentVersion: current?.version ?? null,
        canRecord: manager, canConfirm: partner && !!latest && !latest.confirmedBy && latest.recordedBy !== actor.userId, canPrepare: manager,
        settings: history.map(row => ({ version: row.version, effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10), vatRatePercent: row.vatRatePercent.toString(),
          vatAccount: name(row.vatAccountId), receivableAccount: name(row.receivableAccountId)!, advanceAccount: name(row.advanceAccountId)!, incomeAccount: name(row.incomeAccountId)!,
          writeOffAccount: name(row.writeOffAccountId)!, receivableAccountId: row.receivableAccountId, advanceAccountId: row.advanceAccountId, incomeAccountId: row.incomeAccountId,
          writeOffAccountId: row.writeOffAccountId, vatAccountId: row.vatAccountId, reason: row.reason, recordedBy: person(row.recordedBy)!, recordedAt: row.recordedAt.toISOString(),
          confirmedBy: person(row.confirmedBy), confirmedAt: row.confirmedAt?.toISOString() ?? null })),
        assets: choices('ASSET'), liabilities: choices('LIABILITY'), incomes: choices('REVENUE'), expenses: choices('EXPENSE'),
        requests: requests.slice(0, PAGE).map(({ submittedBy, reviewedBy, ...row }) => ({ ...row, amount: row.amount.toFixed(6), submittedAt: row.submittedAt.toISOString(), reviewedAt: row.reviewedAt?.toISOString() ?? null,
          submittedBy: person(submittedBy)!, reviewedBy: person(reviewedBy), canReview: partner && row.status === 'PENDING_REVIEW' && submittedBy !== actor.userId })),
        moreRequests: requests.length > PAGE,
        missing: missing.slice(0, PAGE).map(row => ({ ...row, amount: row.amount.toFixed(6), at: row.at.toISOString() })),
        moreMissing: missing.length > PAGE,
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** Oldest first, so that finance works in order of date. */
  private missing(tx: Tx, firmId: string) {
    return tx.$queryRaw<{ kind: Kind; id: string; reference: string; clientName: string; currency: string; amount: Prisma.Decimal; at: Date }[]>`
      SELECT open.kind, open.id, open.reference, COALESCE(c."legalName", c.name) AS "clientName", open.currency, open.amount, open.at FROM (
        SELECT 'INVOICE' AS kind, i.id, i."invoiceNumber" AS reference, b."clientId", i.currency::text, i.total AS amount, i."postedAt" AS at
          FROM "BillingInvoice" i JOIN "BillingAccount" b ON b."firmId" = i."firmId" AND b.id = i."billingAccountId" JOIN "FeeMilestone" m ON m."firmId" = i."firmId" AND m."invoiceId" = i.id
          WHERE i."firmId" = ${firmId}::uuid AND i."postedAt" IS NOT NULL AND NOT ${stands('INVOICE', firmId, Prisma.sql`i.id`)}
        UNION ALL SELECT 'RECEIPT', r.id, r.reference, b."clientId", r.currency::text, r.amount, r."receivedAt"
          FROM "BillingReceipt" r JOIN "BillingAccount" b ON b."firmId" = r."firmId" AND b.id = r."billingAccountId"
          WHERE r."firmId" = ${firmId}::uuid AND r.status = 'RECORDED' AND NOT ${stands('RECEIPT', firmId, Prisma.sql`r.id`)}
        UNION ALL SELECT 'CREDIT', n.id, n."noteNumber", b."clientId", n.currency::text, n.amount, n."createdAt"
          FROM "BillingCreditNote" n JOIN "BillingAccount" b ON b."firmId" = n."firmId" AND b.id = n."billingAccountId" JOIN "FeeMilestone" m ON m."firmId" = n."firmId" AND m."invoiceId" = n."invoiceId"
          WHERE n."firmId" = ${firmId}::uuid AND n.status = 'ISSUED' AND NOT ${stands('CREDIT', firmId, Prisma.sql`n.id`)}
        UNION ALL SELECT 'REFUND', a.id, a.reference, b."clientId", a.currency::text, a.amount, a."reviewedAt"
          FROM "BillingAdjustment" a JOIN "BillingAccount" b ON b."firmId" = a."firmId" AND b.id = a."billingAccountId"
          WHERE a."firmId" = ${firmId}::uuid AND a.kind = 'REFUND' AND a.status = 'APPROVED' AND NOT ${stands('REFUND', firmId, Prisma.sql`a.id`)}
        UNION ALL SELECT 'INCOME', g.id, e.name, g."practiceClientId", g.currency::text, g."agreedFee", t.at
          FROM "EngagementFeeAgreement" g JOIN "Engagement" e ON e."firmId" = g."firmId" AND e.id = g."engagementId"
          JOIN LATERAL (SELECT min(t."createdAt") AS at FROM "EngagementTransition" t WHERE t."engagementId" = e.id AND t.command = 'RELEASE_FINAL_PACKAGE') t ON t.at IS NOT NULL
          WHERE g."firmId" = ${firmId}::uuid AND NOT ${stands('INCOME', firmId, Prisma.sql`g.id`)}
      ) open JOIN "Client" c ON c."firmId" = ${firmId}::uuid AND c.id = open."clientId" ORDER BY open.at, open.id LIMIT ${PAGE + 1}`;
  }
}
