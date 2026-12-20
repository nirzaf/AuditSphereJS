import { canReadGroupDelivery } from './group-delivery-access.js';
import { requireMatchExposure } from './internal-matches.js';
import { matchSource } from './intercompany-exposure.js';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { parse, scoped, type Context } from './consolidation-workspace.js';

const denied = () => new UiError(403, 'scope.denied');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const rejected = (message: string) => new UiError(400, 'reconciliation.rejected', message);
const text = (max: number) => z.string().max(max).trim().min(1);
const code = (max: number) => text(max).toUpperCase().max(max);
const optional = (max: number) => z.string().max(max).trim().nullish().transform(v => v ?? '');
const amount = z.string().regex(/^-?\d{1,13}(\.\d{1,6})?$/).transform(v => Decimal6.from(v));
const review = z.strictObject({ reviewed: z.literal(true), expectedGroupRevision: z.int().positive() });
const submission = review.extend({
  sellerClientId: z.uuid().toLowerCase(), buyerClientId: z.uuid().toLowerCase(), accountNature: code(100),
  sellerTaxonomyCode: code(100), buyerTaxonomyCode: code(100), periodCode: text(100), currency: code(3),
  transactionReference: text(200), evidenceReference: text(2000), differenceReason: optional(2000),
  matchMode: code(30).pipe(z.enum(['ONE_TO_ONE', 'GROUPED'])), matchGroupReference: optional(200),
  outsidePerimeterReview: z.boolean().default(false), sellerAmount: amount, buyerAmount: amount, matchedAmount: amount,
}).refine(v => v.sellerClientId !== v.buyerClientId && (v.matchMode !== 'GROUPED' || !!v.matchGroupReference));

function current(ctx: Context, expected: number) {
  if (expected !== ctx.scope.groupRevision || expected !== ctx.basis.currentGroupRevision)
    throw new UiError(409, 'generation.stale', 'The group perimeter changed; create a new scope version.');
}

export const addMatch = (a: Actor, scopeId: string, body: unknown) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare || (ctx.scope.approval && !await canReadGroupDelivery(tx, a, scopeId))) throw denied();
  const { reviewed, expectedGroupRevision, sellerAmount, buyerAmount, matchedAmount, ...fields } = parse(submission, body);
  current(ctx, expectedGroupRevision);
  if (ctx.scope.exchangeRateSetVersionId && [fields.sellerTaxonomyCode, fields.buyerTaxonomyCode].includes('CTA_RESERVE'))
    throw rejected('The cumulative translation reserve cannot be an intercompany match.');
  if (fields.currency !== ctx.scope.reportingCurrency || matchedAmount.minor < 0n ||
      matchedAmount.compare(sellerAmount.abs()) > 0 || matchedAmount.compare(buyerAmount.abs()) > 0)
    throw rejected('The match must fit both signed counterparty balances in the scope currency.');
  const difference = sellerAmount.add(buyerAmount);
  const residual = sellerAmount.abs().subtract(matchedAmount).add(buyerAmount.abs().subtract(matchedAmount));
  if ((difference.minor || residual.minor) && !fields.differenceReason)
    throw new UiError(400, 'mapping.invalid', 'A difference reason is required for unmatched amounts.');
  const firmId = a.firmId, groupId = ctx.scope.groupId;
  const ids = [fields.sellerClientId, fields.buyerClientId];
  const clients = await tx.client.findMany({ where: { firmId, id: { in: ids } },
    select: { _count: { select: { consolidationMembers: { where: ctx.window } } } } });
  if (clients.length !== 2) throw denied();
  const members = clients.filter(c => c._count.consolidationMembers > 0).length;
  if (fields.outsidePerimeterReview) {
    if (members !== 1) throw blocked('An outside review requires one member and one outside party.');
  } else {
    if (members !== 2) throw blocked('An outside party must be explicitly reviewed as outside-perimeter.');
    if (!['RECEIVABLE_PAYABLE', 'REVENUE_EXPENSE', 'DIVIDEND', 'INVESTMENT_EQUITY'].includes(fields.accountNature))
      throw blocked('Choose a supported intercompany nature.');
    if (await tx.componentPin.count({ where: { scopeId, clientId: { in: ids }, approval: { isNot: null } } }) !== 2)
      throw blocked('Both counterparties must have approved component packages before matching.');
  }
  // guarded() holds the firm write lock through this lookup and the insert.
  if (await tx.intercompanyMatch.findFirst({ where: matchSource(scopeId, fields), select: { id: true } }))
    throw new UiError(409, 'idempotency.conflict', 'This source transaction is already recorded in the perimeter.');
  if (!fields.outsidePerimeterReview)
    await requireMatchExposure(tx, a, scopeId, fields, sellerAmount.toString(), buyerAmount.toString());
  const match = await tx.intercompanyMatch.create({ data: { ...fields, firmId, groupId, scopeId, createdByUserId: a.userId,
    sellerAmount: sellerAmount.toString(), buyerAmount: buyerAmount.toString(), matchedAmount: matchedAmount.toString(),
    difference: difference.toString(), unmatchedResidual: residual.toString() }, select: { id: true } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.match.submitted',
    detail: { firmId, scopeId, matchId: match.id, expectedGroupRevision, reviewed } } });
  return { value: match.id };
});

export const approveMatch = (a: Actor, matchId: string, body: unknown) => scoped(a, async tx => {
  const match = await tx.intercompanyMatch.findFirst({ where: { id: matchId, firmId: a.firmId }, select: { scopeId: true } });
  if (!match) throw denied();
  return match.scopeId;
}, true, async (tx, ctx) => {
  if (!ctx.access.manage || (ctx.scope.approval && !await canReadGroupDelivery(tx, a, ctx.scope.id))) throw denied();
  const input = parse(review, body);
  current(ctx, input.expectedGroupRevision);
  const scopeId = ctx.scope.id;
  const row = await tx.intercompanyMatch.findFirst({ where: { id: matchId, scopeId, firmId: a.firmId }, include: { approval: true } });
  if (!row) throw denied();
  if (row.approval || row.createdByUserId === a.userId) throw rejected('Only a submitted match prepared by another user can be approved.');
  if (await tx.intercompanyMatch.findFirst({ where: { ...matchSource(scopeId, row), id: { not: row.id },
    approval: { isNot: null } }, select: { id: true } }))
    throw rejected('An approved match already consumes this source transaction.');
  if (row.matchMode === 'GROUPED') {
    const { matchMode, matchGroupReference, accountNature, periodCode, currency } = row;
    // Each nonnegative matched amount is bounded by both absolute balances in PostgreSQL.
    // Summing those inequalities also bounds the group without rounding a second time.
    if (!await tx.intercompanyMatch.findFirst({ where: { scopeId, matchMode, matchGroupReference, accountNature,
      periodCode, currency, id: { not: matchId } }, select: { id: true } }))
      throw rejected('A grouped match needs at least two reviewed source rows.');
  }
  if (!row.outsidePerimeterReview)
    await requireMatchExposure(tx, a, scopeId, row, row.sellerAmount.toFixed(6), row.buyerAmount.toFixed(6), row.id);
  await tx.matchApproval.create({ data: { matchId, actorId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.match.approved',
    detail: { firmId: a.firmId, scopeId, matchId, ...input } } });
  return { value: true };
});
