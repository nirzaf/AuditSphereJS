import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { clientPreparationScope, firmCommercialAuthority, uiDate } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { settingsAt } from '../../platform/firm-settings.js';
import { UiError } from '../../platform/ui-errors.js';
import { suggestAnnualFields } from './annual-engagement-preparation.js';

/**
 * Annual renewal portfolio for the ported UI (source PortfolioQuery.RenewalsAsync).
 *
 * For each client the actor may prepare engagements for, the latest annual engagement of each
 * service route whose period ends within the look-ahead window proposes the next period. Its
 * status says whether that period already exists, overlaps a recorded engagement, or is due.
 * Only engagements recorded with the source service fields (service route, service profile and
 * a one-year period) take part; older engagements cannot propose a successor.
 *
 * Historic fees are separate from engagement preparation. Only current firm commercial
 * authority may read the prior engagement's single retained fee agreement.
 */
export const RENEWAL_PAGE_SIZE = 25;
export const RENEWAL_STATUSES = ['OVERDUE', 'DUE_TODAY', 'UPCOMING', 'EXISTS', 'OVERLAP'] as const;
type RenewalStatus = (typeof RENEWAL_STATUSES)[number];
const DENIED = 'Annual renewals require current client-wide or firm-wide engagement preparation access.';
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;

export type RenewalRow = {
  clientId: string; clientName: string; sourceEngagementId: string; serviceRoute: string;
  sourcePeriodStart: string; sourcePeriodEnd: string; nextPeriodStart: string; nextPeriodEnd: string;
  status: RenewalStatus; priorFee: { amount: string; currency: string } | null;
};
export type RenewalPage = {
  search: string; status: 'all' | RenewalStatus; page: number; pageSize: number; total: number;
  asOfDate: string; throughDate: string; canReadPriorFees: boolean;
  counts: { overdue: number; dueToday: number; upcoming: number; exists: number; overlap: number };
  items: RenewalRow[];
};

const day = (value: string) => new Date(`${value}T00:00:00Z`);
const addDays = (value: Date, days: number) => new Date(value.getTime() + days * DAY);

function invalid(): never {
  throw new UiError(400, 'request.invalid', 'Invalid annual renewal filters.');
}

function parseQuery(query: { search?: unknown; status?: unknown; page?: unknown }) {
  const search = query.search ?? '', status = query.status ?? 'all', page = query.page ?? '0';
  if (typeof search !== 'string' || typeof status !== 'string' || typeof page !== 'string') invalid();
  if (search.length > 100 || CONTROL.test(search) || !/^\d{1,5}$/.test(page) || Number(page) > 10_000) invalid();
  if (status !== 'all' && !(RENEWAL_STATUSES as readonly string[]).includes(status)) invalid();
  return { search: search.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''), status: status as RenewalPage['status'], page: Number(page) };
}

export async function annualRenewals(actor: StaffSessionActor, query: { search?: unknown; status?: unknown; page?: unknown }, now = new Date()): Promise<RenewalPage> {
  const location = parseQuery(query);
  const snapshot = await db.$transaction(tx => readRenewals(tx, actor, location, now),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

  // Recheck authority for every client consulted, including clients counted off this page.
  // A withdrawn fee role must not allow a previously authorized snapshot to leave the API.
  await db.$transaction(async tx => {
    const at = new Date();
    const scope = await clientPreparationScope(actor, at, tx);
    if (!scope || snapshot.clients.some(id => !scope.clientIds.has(id)) ||
        snapshot.view.canReadPriorFees && !await firmCommercialAuthority(actor, at, tx))
      throw new UiError(403, 'scope.denied', DENIED);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return snapshot.view;
}

async function readRenewals(tx: Prisma.TransactionClient, actor: StaffSessionActor,
  { search, status, page }: ReturnType<typeof parseQuery>, now: Date): Promise<{ clients: string[]; view: RenewalPage }> {
  const scope = await clientPreparationScope(actor, now, tx);
  if (!scope) throw new UiError(403, 'scope.denied', DENIED);
  const canReadPriorFees = await firmCommercialAuthority(actor, now, tx);
  const today = day(now.toISOString().slice(0, 10));
  const through = addDays(today, Number((await settingsAt(tx, actor.firmId, 'PLANNING', now)).renewalDays));
  const asOfDate = uiDate(today), throughDate = uiDate(through);

  const term = search.toLowerCase();
  const clients = (await tx.client.findMany({
    where: { firmId: actor.firmId, id: { in: [...scope.clientIds] }, status: { not: 'ARCHIVED' } },
    select: { id: true, name: true, legalName: true },
  })).map(c => ({ id: c.id, name: c.legalName?.trim() || c.name }))
    .filter(c => !term || c.name.toLowerCase().includes(term) || (GUID.test(term) && c.id.toLowerCase() === term));
  const names = new Map(clients.map(c => [c.id, c.name]));
  const engagements = await tx.engagement.findMany({
    where: { firmId: actor.firmId, clientId: { in: [...names.keys()] } },
    select: { id: true, clientId: true, serviceRoute: true, serviceProfileId: true, periodStart: true, periodEnd: true },
  });

  // Source RenewalsAsync compares periods only inside the exact client/service-route group.
  // Establish that index while selecting the latest annual source so unrelated histories are never rescanned per renewal.
  const periods = new Map<string, { start: string; end: string }[]>();
  const latest = new Map<string, (typeof engagements)[number]>();
  for (const e of engagements) {
    const route = e.serviceRoute;
    if (!route || !e.periodStart || !e.periodEnd) continue;
    const key = `${e.clientId}:${route}`;
    // A short or unprofiled period can still overlap the suggested period; it just cannot propose a renewal itself.
    if (e.periodStart <= e.periodEnd) {
      const period = { start: uiDate(e.periodStart), end: uiDate(e.periodEnd) };
      const group = periods.get(key);
      if (group) group.push(period);
      else periods.set(key, [period]);
    }
    if (route !== route.trim() || route.length < 2 || route.length > 50) continue;
    const profile = e.serviceProfileId?.trim() ?? '';
    if (profile.length < 1 || profile.length > 100 || e.periodEnd >= through) continue;
    const span = Math.round((e.periodEnd.getTime() - e.periodStart.getTime()) / DAY);
    if (span !== 364 && span !== 365) continue;
    const current = latest.get(key);
    const newer = !current || e.periodEnd > current.periodEnd! ||
      (e.periodEnd.getTime() === current.periodEnd!.getTime() && (e.periodStart > current.periodStart! ||
        (e.periodStart.getTime() === current.periodStart!.getTime() && e.id < current.id)));
    if (newer) latest.set(key, e);
  }

  const candidates = [...latest].map(([key, source]) => {
    const fields = suggestAnnualFields(source);
    if (!fields) throw new UiError(409, 'gate.blocked', 'Annual source periods require reconciliation.');
    const { periodStart: nextStart, periodEnd: nextEnd, serviceRoute: route } = fields;
    let rowStatus: RenewalStatus = nextStart < asOfDate ? 'OVERDUE' : nextStart === asOfDate ? 'DUE_TODAY' : 'UPCOMING';
    for (const period of periods.get(key) ?? []) {
      if (period.start === nextStart && period.end === nextEnd) {
        rowStatus = 'EXISTS';
        break;
      }
      if (period.start <= nextEnd && period.end >= nextStart) rowStatus = 'OVERLAP';
    }
    return {
      clientId: source.clientId, clientName: names.get(source.clientId)!, sourceEngagementId: source.id, serviceRoute: route,
      sourcePeriodStart: uiDate(source.periodStart), sourcePeriodEnd: uiDate(source.periodEnd), nextPeriodStart: nextStart, nextPeriodEnd: nextEnd,
      status: rowStatus,
    };
  });
  const count = (value: RenewalStatus) => candidates.filter(c => c.status === value).length;
  const counts = { overdue: count('OVERDUE'), dueToday: count('DUE_TODAY'), upcoming: count('UPCOMING'), exists: count('EXISTS'), overlap: count('OVERLAP') };
  const filtered = status === 'all' ? candidates : candidates.filter(c => c.status === status);
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const rows = filtered.sort((a, b) => compare(a.nextPeriodStart, b.nextPeriodStart) || compare(a.clientName, b.clientName) || compare(a.sourceEngagementId, b.sourceEngagementId))
    .slice(page * RENEWAL_PAGE_SIZE, (page + 1) * RENEWAL_PAGE_SIZE);

  const agreements = canReadPriorFees && rows.length ? await tx.engagementFeeAgreement.groupBy({
    by: ['practiceClientId', 'engagementId'],
    where: { firmId: actor.firmId, OR: rows.map(row => ({ practiceClientId: row.clientId, engagementId: row.sourceEngagementId })) },
    _count: { _all: true },
    _max: { agreedFee: true, currency: true },
  }) : [];
  const priorFees = new Map<string, NonNullable<RenewalRow['priorFee']>>();
  for (const agreement of agreements) {
    // The normal schema permits one link; incomplete or ambiguous historical inputs still read as unavailable.
    const { agreedFee, currency } = agreement._max;
    if (agreement._count._all === 1 && agreement.engagementId && agreedFee && currency)
      priorFees.set(`${agreement.practiceClientId}:${agreement.engagementId}`, { amount: agreedFee.toFixed(6), currency });
  }
  const items: RenewalRow[] = rows.map(row => ({
    ...row, priorFee: priorFees.get(`${row.clientId}:${row.sourceEngagementId}`) ?? null,
  }));

  return { clients: [...names.keys()], view: {
    search, status, page, pageSize: RENEWAL_PAGE_SIZE, total: filtered.length, asOfDate, throughDate, canReadPriorFees,
    counts, items,
  } };
}
