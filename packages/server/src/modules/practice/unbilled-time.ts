import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { financeAuthority, normalizeMoney, refusal } from './billing.js';
import { calculatePracticeChargeOutValue } from './rates.js';

/**
 * GET /finance/unbilled-time (source FirmUnbilledTimeQuery): a current, read-only observation of approved billable time
 * and its immutable billing-source reservations for a firm-wide finance manager or reviewer. Standard charge-out value is
 * not recognized WIP, revenue, collectible debt or billing authorization.
 *
 * Time here has no approval step or billable classification and is never edited (D-P23): every retained entry counts as
 * approved billable time at revision 1, an entry replaced by a correction drops out as the source's superseded revision
 * does, and its replacement carries the source's SupersedesId review rule.
 */
const MAX_ENTRIES = 10_000;
const PAGE_SIZES = [10, 25, 50, 100];
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const MS_PER_DAY = 86_400_000;
const INVALID_QUERY = 'Choose a valid work-date range of at most 366 days and a supported page.';
const SOURCE_INTEGRITY = 'The time billing-source history cannot be classified safely. Review the linked finance records.';
const BASIS_NOTICE = 'Current approved-time and billing-link observations for the selected work dates. Values are standard charge-out value, not recognized WIP, revenue, collectible debt or billing authorization. Fixed-fee time and corrections require their own finance review.';

export const UNBILLED_BUCKETS = { unallocated: 'UNALLOCATED', reserved: 'RESERVED', invoiced: 'INVOICED', reviewRequired: 'REVIEW_REQUIRED' } as const;
export const UNBILLED_FEE_BASES = { fixedFee: 'FIXED_FEE_REFERENCE', timeSource: 'TIME_SOURCE_REFERENCE', undetermined: 'UNDETERMINED' } as const;

export type UnbilledTimeQuery = { from?: unknown; to?: unknown; clientId?: unknown; engagementId?: unknown; page?: unknown; pageSize?: unknown };

const day = (value: Date) => value.toISOString().slice(0, 10);
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const invalid = () => refusal('wip.query-invalid', INVALID_QUERY);
const integrity = () => refusal('wip.source-integrity', SOURCE_INTEGRITY);
const unavailable = () => refusal('scope.denied', 'Access denied.');

/** A single query value: the first of a repeated key, as the source's binder reads it. */
const single = (value: unknown) => Array.isArray(value) ? value[0] : value;

function dateOf(value: unknown): string | null {
  const text = single(value);
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith('0000')) return null;
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || day(parsed) !== text ? null : text;
}

function guidOf(value: unknown): string | null | undefined {
  const text = single(value);
  if (text === undefined || text === '') return null;
  if (typeof text !== 'string' || !GUID.test(text) || text === EMPTY_GUID) return undefined;
  return text.toLowerCase();
}

function intOf(value: unknown, fallback: number): number | undefined {
  const text = single(value);
  if (text === undefined || text === '') return fallback;
  if (typeof text !== 'string' || !/^[+-]?\d{1,10}$/.test(text.trim())) return undefined;
  return Number(text.trim());
}

/** Source IsValid: a range of at most 366 days, a page of 0 to 10,000 and a supported page size. */
export function unbilledTimeRequest(query: UnbilledTimeQuery) {
  const from = dateOf(query.from), to = dateOf(query.to);
  const clientId = guidOf(query.clientId), engagementId = guidOf(query.engagementId);
  const page = intOf(query.page, 0), pageSize = intOf(query.pageSize, 50);
  if (from === null || to === null || clientId === undefined || engagementId === undefined || page === undefined || pageSize === undefined) throw invalid();
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY + 1;
  if (from > to || days > 366 || page < 0 || page > 10_000 || !PAGE_SIZES.includes(pageSize)) throw invalid();
  return { from, to, clientId, engagementId, page, pageSize };
}

type Row = {
  timeEntryId: string; revision: number; clientId: string | null; clientName: string | null; engagementId: string | null; engagementLabel: string | null;
  workDate: string; durationMinutes: number; currency: string | null; standardValue: Prisma.Decimal | null; bucket: string; feeBasis: string;
  invoiceId: string | null; invoiceNumber: string | null; reason: string | null;
};

type Subtotal = Pick<Row, 'currency' | 'bucket' | 'feeBasis'> & {
  entryCount: number; minutes: number; standardValue: Decimal6 | null; unavailableValueCount: number;
};

/** Source StandardValue: minutes at the captured hourly rate, or null when the rate or currency cannot be trusted. */
function standardValue(entry: { minutes: number; currency: string; hourlyRateSnapshot: Prisma.Decimal | null }): Prisma.Decimal | null {
  const rate = entry.hourlyRateSnapshot;
  if (rate === null || !/^[A-Z]{3}$/.test(entry.currency) || rate.isNegative() || !normalizeMoney(rate).equals(rate)) return null;
  // Reuse the write-side integer calculation; Decimal multiplication can round before dividing by 60.
  return rate.isZero() ? rate : new Prisma.Decimal(calculatePracticeChargeOutValue(rate.toFixed(6), entry.minutes));
}

// Shared classification runs in the caller's transaction, including a locked closeout snapshot.
async function classifiedRows(tx: Prisma.TransactionClient, firmId: string, request: ReturnType<typeof unbilledTimeRequest>) {
    if (request.clientId && !await tx.client.findFirst({ where: { firmId, id: request.clientId }, select: { id: true } })) throw unavailable();
    if (request.engagementId) {
      const engagement = await tx.engagement.findFirst({ where: { firmId, id: request.engagementId }, select: { clientId: true } });
      if (!engagement || (request.clientId && engagement.clientId !== request.clientId)) throw unavailable();
    }

    const entries = await tx.practiceTimeEntry.findMany({
      where: {
        firmId, workDate: { gte: new Date(`${request.from}T00:00:00Z`), lte: new Date(`${request.to}T00:00:00Z`) },
        ...(request.clientId ? { clientId: request.clientId } : {}), ...(request.engagementId ? { engagementId: request.engagementId } : {}),
        // An entry replaced by a correction is the source's superseded revision, no longer approved time.
        correctionOriginal: { is: null },
      },
      orderBy: [{ workDate: 'asc' }, { clientId: 'asc' }, { engagementId: 'asc' }, { id: 'asc' }], take: MAX_ENTRIES + 1,
      select: { id: true, clientId: true, engagementId: true, workDate: true, minutes: true, currency: true, hourlyRateSnapshot: true,
        correctionReplacement: { select: { id: true } } },
    });
    if (entries.length > MAX_ENTRIES)
      throw refusal('wip.report-limit', 'More than 10,000 approved time entries match. Narrow the work-date or client filter.');

    const entryIds = entries.map(entry => entry.id);
    const clientIds = [...new Set(entries.map(entry => entry.clientId))];
    const clients = new Map((clientIds.length === 0 ? [] : await tx.client.findMany({ where: { firmId, id: { in: clientIds } }, select: { id: true, legalName: true, name: true } }))
      .map(client => [client.id, client.legalName ?? client.name]));
    const engagementIds = [...new Set(entries.map(entry => entry.engagementId))];
    const engagements = new Map((engagementIds.length === 0 ? [] : await tx.engagement.findMany({
      where: { firmId, id: { in: engagementIds } }, select: { id: true, clientId: true, serviceRoute: true, periodStart: true, periodEnd: true },
    })).map(engagement => [engagement.id, {
      clientId: engagement.clientId,
      // Source SQL concatenation: any missing part leaves the label missing.
      label: engagement.serviceRoute !== null && engagement.periodStart && engagement.periodEnd
        ? `${engagement.serviceRoute} · ${day(engagement.periodStart)}–${day(engagement.periodEnd)}` : null,
    }]));

    const allocations = entryIds.length === 0 ? [] : await tx.billingSourceAllocation.findMany({
      where: { firmId, sourceKind: 'TIME', sourceId: { in: entryIds } }, orderBy: [{ sourceId: 'asc' }, { sourceRevision: 'asc' }, { id: 'asc' }], take: MAX_ENTRIES + 1,
    });
    if (allocations.length > MAX_ENTRIES) throw integrity();
    const lineIds = [...new Set(allocations.map(row => row.invoiceLineId))];
    const lines = lineIds.length === 0 ? [] : await tx.billingInvoiceLine.findMany({ where: { firmId, id: { in: lineIds } } });
    if (lines.length !== lineIds.length) throw integrity();
    const linesById = new Map(lines.map(line => [line.id, line]));
    const invoiceIds = [...new Set(lines.map(line => line.invoiceId))];
    const invoices = invoiceIds.length === 0 ? [] : await tx.billingInvoice.findMany({ where: { firmId, id: { in: invoiceIds } } });
    if (invoices.length !== invoiceIds.length) throw integrity();
    const invoicesById = new Map(invoices.map(invoice => [invoice.id, invoice]));
    const accountIds = [...new Set(invoices.map(invoice => invoice.billingAccountId))];
    const accounts = accountIds.length === 0 ? [] : await tx.billingAccount.findMany({ where: { firmId, id: { in: accountIds } } });
    if (accounts.length !== accountIds.length) throw integrity();
    const accountsById = new Map(accounts.map(account => [account.id, account]));

    const entriesById = new Map(entries.map(entry => [entry.id, entry]));
    type Link = { allocation: typeof allocations[number]; line: typeof lines[number]; invoice: typeof invoices[number]; account: typeof accounts[number] };
    const linksByEntry = new Map<string, Link[]>();
    for (const allocation of allocations) {
      const line = linesById.get(allocation.invoiceLineId);
      const invoice = line && invoicesById.get(line.invoiceId);
      const account = invoice && accountsById.get(invoice.billingAccountId);
      const entry = entriesById.get(allocation.sourceId);
      if (!line || !invoice || !account || !entry || line.sourceKind !== 'TIME' || line.sourceId !== allocation.sourceId || account.clientId !== entry.clientId)
        throw integrity();
      linksByEntry.set(entry.id, [...(linksByEntry.get(entry.id) ?? []), { allocation, line, invoice, account }]);
    }

    const agreements = engagementIds.length === 0 ? [] : await tx.engagementFeeAgreement.findMany({
      where: { firmId, engagementId: { in: engagementIds } }, select: { engagementId: true, practiceClientId: true },
    });

    return entries.map((entry): Row => {
      const clientName = clients.get(entry.clientId);
      const validClient = clientName !== undefined;
      const engagement = engagements.get(entry.engagementId);
      const validEngagement = validClient && engagement !== undefined && engagement.clientId === entry.clientId;
      const value = standardValue(entry);
      const engagementAgreements = agreements.filter(agreement => agreement.engagementId === entry.engagementId);
      const feeBasis = !validEngagement ? UNBILLED_FEE_BASES.undetermined
        : engagementAgreements.length === 0 ? UNBILLED_FEE_BASES.timeSource
          : engagementAgreements.length === 1 && engagementAgreements[0].practiceClientId === entry.clientId ? UNBILLED_FEE_BASES.fixedFee : UNBILLED_FEE_BASES.undetermined;
      const links = linksByEntry.get(entry.id) ?? [];
      const linkedInvoices = [...new Map(links.map(link => [link.invoice.id, link.invoice])).values()];
      const verifiedInvoice = validClient && linkedInvoices.length === 1 ? linkedInvoices[0] : null;
      const quantity = new Prisma.Decimal(entry.minutes).div(60);
      const matches = (link: Link) => value !== null && link.allocation.sourceRevision === 1n && link.line.sourceRevision === 1n &&
        link.allocation.quantity.equals(quantity) && link.line.quantity.equals(quantity) && link.allocation.amount.equals(value) &&
        link.line.lineTotal.equals(value) && link.invoice.currency === entry.currency && link.account.currency === entry.currency;

      let bucket: string = UNBILLED_BUCKETS.reviewRequired;
      let reason: string | null = null;
      if (!validClient) reason = 'Client attribution is unavailable.';
      else if (value === null) reason = 'Captured rate or currency is unavailable.';
      else if (links.length === 0 && entry.correctionReplacement) reason = 'Corrected time requires review of its prior billing links.';
      else if (links.length === 0) bucket = UNBILLED_BUCKETS.unallocated;
      else if (links.length !== 1 || !matches(links[0])) reason = 'Billing-source attribution requires finance review.';
      else {
        const status = links[0].invoice.status;
        if (['DRAFT', 'REVIEW_REQUIRED', 'APPROVED'].includes(status)) bucket = UNBILLED_BUCKETS.reserved;
        else if (status === 'POSTED' || status === 'SENT') bucket = UNBILLED_BUCKETS.invoiced;
        else if (status === 'CANCELLED') reason = 'A cancelled invoice still retains this source reservation.';
        else reason = 'Billing-source attribution requires finance review.';
      }
      return {
        timeEntryId: entry.id, revision: 1, clientId: validClient ? entry.clientId : null, clientName: clientName ?? null,
        engagementId: validEngagement ? entry.engagementId : null, engagementLabel: validEngagement ? engagement!.label : null,
        workDate: day(entry.workDate), durationMinutes: entry.minutes, currency: entry.currency, standardValue: value, bucket, feeBasis,
        invoiceId: verifiedInvoice?.id ?? null, invoiceNumber: verifiedInvoice?.invoiceNumber ?? null, reason,
      };
    });
}

export async function offboardingTime(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string) {
  if (!await financeAuthority(actor, 'BILLING', null, tx)) throw unavailable();
  const firmId = actor.firmId;
  const scope = await tx.practiceTimeEntry.aggregate({
    where: { firmId, clientId, correctionOriginal: { is: null } },
    _count: true, _min: { workDate: true }, _max: { workDate: true },
  });
  if (!scope._count) return { count: 0, detail: null, facts: [] };
  const first = scope._min.workDate, last = scope._max.workDate;
  if (!first || !last || scope._count > MAX_ENTRIES || last.getTime() - first.getTime() >= 366 * MS_PER_DAY)
    return { count: null, detail: 'Approved time exceeds the 366-day or 10,000-entry assessment limit.', facts: null };

  const rows = await classifiedRows(tx, firmId, unbilledTimeRequest({ clientId, from: day(first), to: day(last) }));
  if (rows.length !== scope._count || rows.some(row => row.clientId !== clientId || !row.engagementId)) throw integrity();
  const counts = new Map<string, number>();
  const facts = rows.map(({ timeEntryId, bucket, feeBasis, invoiceId }) => {
    if (!Object.values<string>(UNBILLED_BUCKETS).includes(bucket)) throw integrity();
    const key = bucket === UNBILLED_BUCKETS.invoiced ? bucket : `${bucket}/${feeBasis}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { timeEntryId, bucket, feeBasis, invoiceId };
  });
  const invoiced = counts.get(UNBILLED_BUCKETS.invoiced) ?? 0;
  counts.delete(UNBILLED_BUCKETS.invoiced);
  const parts = [...counts.keys()].sort(ordinal).map(key => `${key} ${counts.get(key)}`);
  if (invoiced) parts.push(`INVOICED ${invoiced} (excluded from unbilled handover count)`);
  return { count: rows.length - invoiced, detail: parts.join('; '), facts };
}

export async function unbilledTime(actor: StaffSessionActor, query: UnbilledTimeQuery = {}) {
  const request = unbilledTimeRequest(query);
  if (!await financeAuthority(actor, 'BILLING', null)) throw unavailable();
  const firmId = actor.firmId;

  const rows = await db.$transaction(tx => classifiedRows(tx, firmId, request),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

  if (!await financeAuthority(actor, 'BILLING', null)) throw unavailable();

  // A report subtotal covers the entire selected cohort. Add each already-rounded value in micro-units:
  // Prisma's default significant-digit limit can drop the tail of a large accumulated subtotal.
  const groups = new Map<string, Subtotal>();
  for (const row of rows) {
    const key = `${row.currency ?? ''}\u0000${row.bucket}\u0000${row.feeBasis}`;
    let group = groups.get(key);
    if (!group) {
      group = { currency: row.currency, bucket: row.bucket, feeBasis: row.feeBasis,
        entryCount: 0, minutes: 0, standardValue: Decimal6.zero(), unavailableValueCount: 0 };
      groups.set(key, group);
    }
    group.entryCount++;
    group.minutes += row.durationMinutes;
    if (row.standardValue === null) {
      group.unavailableValueCount++;
      group.standardValue = null;
    } else if (group.standardValue !== null) {
      group.standardValue = group.standardValue.add(Decimal6.from(row.standardValue.toFixed(6)));
    }
  }
  const subtotals = [...groups.values()]
    .sort((a, b) => Number(a.currency === null) - Number(b.currency === null) || ordinal(a.currency ?? '', b.currency ?? '')
      || ordinal(a.bucket, b.bucket) || ordinal(a.feeBasis, b.feeBasis))
    .map(group => ({
      currency: group.currency, bucket: group.bucket, feeBasis: group.feeBasis, entryCount: String(group.entryCount),
      minutes: String(group.minutes), standardValue: group.standardValue?.toFixed(6) ?? null,
      unavailableValueCount: String(group.unavailableValueCount),
    }));
  const skip = request.page * request.pageSize;
  const pageRows = rows.slice(skip, skip + request.pageSize);
  return {
    from: request.from, to: request.to, observedAtUtc: new Date().toISOString(), totalEntries: String(rows.length), page: request.page,
    pageSize: request.pageSize, hasMore: skip + pageRows.length < rows.length,
    rows: pageRows.map(row => ({ ...row, standardValue: row.standardValue?.toFixed(6) ?? null })), subtotals, basisNotice: BASIS_NOTICE,
  };
}
