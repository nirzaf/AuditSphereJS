import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { nativeOpenItemAccess } from './native-bookkeeping.js';
import { readNativeInvoiceOpenItemBalances } from './native-open-item-balances.js';
import { readNativeInvoiceControlReconciliation } from './native-invoice-control-reconciliation.js';

const invalid = () => new UiError(400, 'request.invalid');
const denied = () => new UiError(403, 'scope.denied');
const request = z.strictObject({
  asOf: z.iso.date().refine(v => !v.startsWith('0000')),
  periodId: z.uuid().transform(v => v.toLowerCase()).optional(),
});

async function authorized(tx: Prisma.TransactionClient, actor: Actor, clientId: string) {
  await requireStaffSession(tx, actor);
  const context = await nativeOpenItemAccess(tx, actor, clientId);
  if (!context) throw denied();
  const { seat, mandateId, period } = context;
  return { seat, mandateId, scope: {
    firmId: actor.firmId, clientId, periodId: period.id, periodCode: period.periodCode,
    startDate: period.startDate, endDate: period.endDate, currency: period.currency,
  } };
}

// This native mode admits exactly one isolated, first bookkeeping period.
// Never resolve a missing period against general reporting periods or imported ledgers.
export async function readNativeOpenItems(actor: Actor, clientId: string, query: unknown, kind: 'balances' | 'controls') {
  const parsed = request.safeParse(query);
  if (!parsed.success || (kind === 'controls' && !parsed.data.periodId)) throw invalid();
  const { asOf, periodId } = parsed.data;
  const view = await db.$transaction(async tx => {
    const access = await authorized(tx, actor, clientId);
    if (periodId && periodId !== access.scope.periodId) throw denied();
    const data = kind === 'controls'
      ? await readNativeInvoiceControlReconciliation(tx, access.scope, asOf)
      : await readNativeInvoiceOpenItemBalances(tx, access.scope, asOf);
    return { access, data };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(view.access, await authorized(db, actor, clientId))) throw denied();
  return view.data;
}
