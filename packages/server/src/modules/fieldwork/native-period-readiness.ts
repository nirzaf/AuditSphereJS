import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { nativeReadinessAccess } from './native-bookkeeping.js';

const denied = () => new UiError(403, 'scope.denied');

async function authority(tx: Prisma.TransactionClient, actor: Actor, clientId: string, periodId: string) {
  await requireStaffSession(tx, actor);
  const access = await nativeReadinessAccess(tx, actor, clientId);
  if (!access || access.period.id !== periodId) throw denied();
  return access;
}

// REGISTERED journals, not all invoice drafts: an invoice acquires an actual
// typed journal on submission. A returned submission is immutable history; it
// may share the same logical journal with a later submission or approval.
export async function nativeReadiness(actor: Actor, clientId: string, periodId: string, query: unknown) {
  if (!z.strictObject({}).safeParse(query).success) throw new UiError(400, 'request.invalid');
  const { access, view } = await db.$transaction(async tx => {
    const access = await authority(tx, actor, clientId, periodId);
    const scope = { firmId: actor.firmId, clientId, periodId };
    const unposted = { ...scope, transitions: { none: { action: 'POST' } } };
    const manual = await tx.nativeOperationalJournalDraft.count({ where: { ...unposted, reversalOriginId: null } });
    const reversals = await tx.nativeOperationalJournalDraft.count({ where: { ...unposted, reversalOriginId: { not: null } } });
    const settlements = await tx.nativeManualSettlementDraft.count({ where: { ...scope, status:'DRAFT' } });
    const invoices = await tx.nativeOperationalInvoiceSubmission.count({ where: {
      firmId: actor.firmId, clientId, draft: { is: scope }, approved: null, returned: null,
    } });
    const creditNotes = await tx.nativeOperationalCreditSubmission.count({ where: {
      ...scope, approved: null, returned: null,
    } });
    const opening = await tx.nativeOperationalOpeningBalance.findFirst({ where: {
      ...scope, approval: null,
    }, select: { id: true } });

    const blockers: {code: string; detail: string}[] = [];
    if (manual + reversals + settlements + invoices + creditNotes > 0) blockers.push({
      code: 'native-journals.unposted',
      detail: 'Unposted journals: ' + manual + ' manual, ' + reversals + ' reversal and ' + settlements +
        ' settlement. Pending invoice and credit submissions are shown separately.',
    });
    if (invoices) blockers.push({ code: 'native-invoices.unposted', detail: 'Unposted invoice submissions: ' + invoices + '.' });
    if (creditNotes) blockers.push({ code: 'native-credit-notes.unposted', detail: 'Unposted credit note submissions: ' + creditNotes + '.' });
    if (opening) blockers.push({ code: 'native-opening.pending-approval', detail: 'The opening balance is awaiting independent approval.' });
    blockers.push({ code: 'period.additional-checks-unavailable',
      detail: 'Package approvals, reconciliation, risk and other close controls are not assessed. Closing and reopening are unavailable.' });
    return { access, view: {
      nativePeriodReadinessOnly: true, clientId, periodId, periodCode: access.period.periodCode, periodStatus: access.period.status,
      canClose: false, canDecideClose: false, canReopen: false, packageCount: null, blockers,
      unposted: { manual, reversals, settlements, invoices, creditNotes },
    } };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(access, await authority(db, actor, clientId, periodId))) throw denied();
  return view;
}
