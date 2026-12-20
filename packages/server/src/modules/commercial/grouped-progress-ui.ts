import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { canViewDetails, progressRead, progressSnapshot, renderProgress } from './engagement-lifecycle-ui.js';
import { progressPageIndex, requireProgressSupport, visibleProgressRows } from './progress-page-scope.js';

export type GroupedProgressQuery = { search?: unknown; clientState?: unknown; service?: unknown; periodFrom?: unknown; periodTo?: unknown;
  page?: unknown; pageSize?: unknown };
const bad = () => new UiError(400, 'request.invalid', 'Choose a valid client progress filter and page.');
const pageSize = 10;
const day = (d: Date) => d.toISOString().slice(0, 10);
function date(value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) throw bad();
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || day(parsed) !== value) throw bad();
  return value;
}

function parse(query: GroupedProgressQuery) {
  const { search = '', clientState = 'current', service = null } = query;
  const periodFrom = date(query.periodFrom), periodTo = date(query.periodTo);
  if (typeof search !== 'string' || search.length > 100 || /\p{Cc}/u.test(search) ||
      typeof clientState !== 'string' || !['current', 'archived', 'all'].includes(clientState) ||
      (service !== null && (typeof service !== 'string' || service.length < 2 || service.length > 50 ||
        service.trim() !== service || /\p{Cc}/u.test(service))) || (periodFrom && periodTo && periodFrom > periodTo) ||
      (query.pageSize !== undefined && (typeof query.pageSize !== 'string' || !/^0*10$/.test(query.pageSize)))) throw bad();
  return { filter: { search: search.trim(), clientState, service, periodFrom, periodTo }, page: progressPageIndex(query.page) };
}

type Tx = Prisma.TransactionClient;
type Page = ReturnType<typeof parse>;
type Data = Awaited<ReturnType<typeof visibleProgressRows>>[number];

function overlapsPeriod(row: Data, { periodFrom, periodTo }: Page['filter']) {
  if (!periodFrom && !periodTo) return true;
  // A one-sided filter still needs both retained dates to establish the period.
  // Unfiltered results continue through the existing unsupported-evidence check.
  if (!row.periodStart || !row.periodEnd || row.periodStart > row.periodEnd) return false;
  return (!periodFrom || day(row.periodEnd) >= periodFrom) && (!periodTo || day(row.periodStart) <= periodTo);
}

/** The service selector is scoped independently of filtering. Never build client names or counts from unassigned rows. */
async function groupBasis(tx: Tx, actor: StaffSessionActor, { filter }: Page, selected?: string) {
  const records = await visibleProgressRows(tx, actor, undefined, 'grouped');
  const clients = new Map<string, { clientId: string; clientName: string; isArchived: boolean; rows: Data[] }>();
  for (const row of records) {
    const c = row.client;
    if (!clients.has(row.clientId)) clients.set(row.clientId, { clientId: row.clientId, clientName: c.legalName ?? c.name,
      isArchived: c.status === 'ARCHIVED', rows: [] });
  }
  if (selected && !clients.has(selected)) throw new UiError(403, 'scope.denied', 'Client progress unavailable.');
  const serviceOptions = [...new Set(records.flatMap(row => row.serviceRoute ? [row.serviceRoute] : []))].sort().slice(0, 100);
  if (filter.service && !serviceOptions.includes(filter.service)) throw bad();
  for (const row of records) {
    if ((filter.service && row.serviceRoute !== filter.service) || !overlapsPeriod(row, filter)) continue;
    clients.get(row.clientId)!.rows.push(row);
  }
  const term = filter.search.toLowerCase();
  const narrow = !!(filter.service || filter.periodFrom || filter.periodTo);
  const matching = [...clients.values()].filter(c =>
    (!selected || selected === c.clientId) && (filter.clientState === 'all' || c.isArchived === (filter.clientState === 'archived')) &&
    (c.clientId === term || c.clientName.toLowerCase().includes(term)) && (!narrow || c.rows.length > 0));
  for (const client of matching) requireProgressSupport(client.rows);
  matching.sort((a, b) => a.clientName < b.clientName ? -1 : a.clientName > b.clientName ? 1 : a.clientId.localeCompare(b.clientId));
  return { records, serviceOptions, matching, narrow };
}

/** Group summaries and their drill-down share identical scope, filtering, and visibility before paging. */
export async function groupedProgress(actor: StaffSessionActor, query: GroupedProgressQuery, selected?: string) {
  const request = parse(query);
  const { filter, page } = request;
  const from = page * pageSize;
  const { basis, views, evaluatedAtUtc } = await db.$transaction(async tx => {
    const evaluatedAtUtc = new Date().toISOString();
    const basis = await groupBasis(tx, actor, request, selected);
    const selectedClients = selected ? basis.matching : basis.matching.slice(from, from + pageSize);
    const views = [];
    for (const client of selectedClients) {
      const preview = selected ? client.rows.slice(from, from + pageSize) : client.rows.slice(0, 3);
      const snapshots = [];
      for (const row of preview) snapshots.push(await progressSnapshot(tx, actor, row.id));
      views.push({ client, snapshots });
    }
    return { basis, views, evaluatedAtUtc };
  }, progressRead);
  const details = await db.$transaction(async tx => {
    // Include off-page records in the recheck because they affect names, ordering, counts and service options.
    const current = await groupBasis(tx, actor, request, selected);
    if (JSON.stringify(current.records) !== JSON.stringify(basis.records))
      throw new UiError(409, 'scope.changed', 'Progress scope changed. Refresh to try again.');
    return canViewDetails(tx, actor, new Date());
  }, progressRead);
  const items = views.map(({ client, snapshots }) => {
    const { clientId, clientName, isArchived, rows } = client;
    const engagementPreview = snapshots.map(value => renderProgress(value, !!value.result?.details && details, false));
    // Every projected client has at least one matching ENGAGEMENT_READ membership. This is
    // the same authorization used to open its client workspace, not a commercial role grant.
    return { clientId, clientName, isArchived, canOpenClient: true, visibleEngagementCount: rows.length,
      engagementPreview, hasMoreEngagements: rows.length > engagementPreview.length };
  });
  const totalVisibleEngagements = basis.matching.reduce((sum, c) => sum + c.rows.length, 0);
  const header = { filter, page, pageSize, totalVisibleEngagements, evaluatedAtUtc };
  if (selected) return { ...header, clientId: selected, items: items[0]?.engagementPreview ?? [] };
  return { ...header, totalClients: basis.matching.length,
    zeroVisibleEngagementClients: basis.narrow ? null : basis.matching.filter(c => !c.rows.length).length,
    serviceOptions: basis.serviceOptions, items };
}
