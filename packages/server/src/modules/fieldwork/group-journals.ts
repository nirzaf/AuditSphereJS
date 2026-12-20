import { fitsMatchAmounts } from './intercompany-exposure.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { parse, scoped, type Context } from './consolidation-workspace.js';

const denied = () => new UiError(403, 'scope.denied');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const stale = () => new UiError(409, 'generation.stale', 'Reload the current approved perimeter.');
const text = (n: number) => z.string().trim().min(1).max(n);
const money = z.union([z.string(), z.number().int().safe().transform(String)]).pipe(
  z.string().regex(/^\d{1,13}(\.\d{1,6})?$/).transform(v => Decimal6.from(v).toString()));
const line = z.strictObject({ taxonomyCode: text(100), description: text(2000), debit: money, credit: money,
  intercompanyMatchId: z.uuid().toLowerCase().nullish().transform(v => v ?? null) });
const journal = z.strictObject({ journalNumber: text(100), journalType: text(100).toUpperCase(), currency: text(3).toUpperCase(),
  evidenceReference: text(2000), lines: z.array(line).min(2).max(500) });
const retained = z.array(line.extend({ id: z.uuid() })).min(2).max(500);
type Tx = Prisma.TransactionClient;

function requireApproved(ctx: Context) {
  if (ctx.scope.groupRevision !== ctx.basis.currentGroupRevision) throw stale();
  if (!ctx.scope.approval || ctx.scope.approval.actorId === ctx.scope.createdByUserId)
    throw blocked('An approved consolidation perimeter is required before a group-only journal.');
}

async function reconcile(tx: Tx, ctx: Context, currency: string, lines: z.infer<typeof line>[]) {
  if (ctx.scope.exchangeRateSetVersionId && lines.some(l => l.taxonomyCode.toUpperCase() === 'CTA_RESERVE'))
    throw blocked('Only a reviewed translation can supply the cumulative translation reserve.');
  if (currency !== ctx.scope.reportingCurrency || lines.some(l => (l.debit === '0.000000') === (l.credit === '0.000000')))
    throw blocked('Use the scope currency and exactly one positive side per line.');
  const total = Decimal6.sum(lines.map(l => Decimal6.from(l.debit)));
  if (total.compare(Decimal6.sum(lines.map(l => Decimal6.from(l.credit)))) !== 0)
    throw blocked('The consolidation journal must balance.');
  const ids = [...new Set(lines.flatMap(l => l.intercompanyMatchId ? [l.intercompanyMatchId] : []))];
  if (ids.length) {
    const matches = await tx.intercompanyMatch.findMany({ where: { id: { in: ids }, scopeId: ctx.scope.id, currency,
      firmId: ctx.scope.firmId, outsidePerimeterReview: false, approval: { isNot: null } },
      select: { id: true, matchedAmount: true } });
    if (matches.length !== ids.length) throw blocked('Every linked intercompany match must be approved in the same perimeter.');
    const limits = new Map(matches.map(m => [m.id, Decimal6.from(m.matchedAmount.toFixed(6))]));
    if (!fitsMatchAmounts(lines, limits)) throw blocked('Linked journal lines exceed the approved intercompany match amount.');
  }
  return { total: total.toString(), ids };
}

export const createGroupJournal = (a: Actor, scopeId: string, body: unknown) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  requireApproved(ctx);
  const { lines, ...fields } = parse(journal, body);
  const { total } = await reconcile(tx, ctx, fields.currency, lines);
  if (await tx.groupJournal.findFirst({ where: { scopeId, journalNumber: fields.journalNumber }, select: { id: true } }))
    throw new UiError(409, 'idempotency.conflict', 'Journal number already exists in this perimeter.');
  const row = await tx.groupJournal.create({ data: { ...fields, scopeId, total, createdByUserId: a.userId,
    lines: lines.map(l => ({ ...l, id: randomUUID() })) }, select: { id: true } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.journal.submitted',
    detail: { firmId: a.firmId, scopeId, journalId: row.id, total } } });
  return { value: row.id };
});

export const decideJournal = (a: Actor, journalId: string, action: 'APPROVE' | 'RESUBMIT' | 'RETURN', body?: unknown) =>
  scoped(a, async tx => {
    const j = await tx.groupJournal.findFirst({ where: { id: journalId, scope: { firmId: a.firmId } }, select: { scopeId: true } });
    if (!j) throw denied();
    return j.scopeId;
  }, true, async (tx, ctx) => {
    if (action === 'RESUBMIT' ? !ctx.access.prepare : !ctx.access.manage) throw denied();
    requireApproved(ctx);
    const reason = action === 'RETURN' ? parse(z.strictObject({ reason: text(2000) }), body).reason : null;
    const j = await tx.groupJournal.findFirst({ where: { id: journalId, scopeId: ctx.scope.id },
      include: { reviews: { orderBy: { sequence: 'desc' }, take: 1 } } });
    if (!j) throw denied();
    const prior = j.reviews[0];
    if (prior?.action === 'APPROVE' || (action === 'RESUBMIT') !== (prior?.action === 'RETURN'))
      throw blocked('Reload the current journal review state.');
    if (action !== 'RESUBMIT' && (j.createdByUserId === a.userId || prior?.actorId === a.userId)) {
      if (action === 'RETURN') throw denied();
      throw blocked('Only a separate reviewer can approve a submitted consolidation journal.');
    }
    if (action === 'APPROVE') {
      const { ids, total } = await reconcile(tx, ctx, j.currency, parse(retained, j.lines));
      if (total !== j.total.toFixed(6)) throw stale();
      if (ids.length && await tx.matchReservation.findFirst({ where: { matchId: { in: ids } } }))
        throw new UiError(409, 'idempotency.conflict', 'Another approved journal already consumes a linked match.');
    }
    // The database trigger reserves all distinct matches as part of this same insert.
    const sequence = (prior?.sequence ?? 0) + 1;
    await tx.groupReview.create({ data: { journalId, action, reason, actorId: a.userId, sequence } });
    await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.journal.' + action.toLowerCase(),
      detail: { firmId: a.firmId, scopeId: ctx.scope.id, journalId, sequence } } });
    return { value: true };
  });
