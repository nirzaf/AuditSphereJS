import { db } from './db.js';
import { readableUiScope, uiDate, uiEngagementStatus, uiServiceRoute } from './ui-scope.js';
import type { StaffSessionActor } from './staff-session.js';

/**
 * Bounded staff navigation search for the ported AuditSphere UI (source GlobalSearchQuery).
 *
 * Every hit is a record or page the actor can open now. Clients and engagements come from the
 * same readable scope as the client and engagement pages. Pages are navigation entries; only
 * pages whose workspaces this application serves are listed, so a hit never leads to a screen
 * that cannot load. Record kinds the source also searched (PBC requests, leads, invoices,
 * workpapers, financial packages, PBC documents, evidence references) join
 * as their workspaces are served (docs/parity C01).
 */
export type GlobalSearchHit = { kind: string; title: string; detail: string; href: string };
export type GlobalSearchResult = { term: string; hits: GlobalSearchHit[]; truncated: boolean };

export const SEARCH_MINIMUM_TERM_LENGTH = 2;
export const SEARCH_MAXIMUM_TERM_LENGTH = 100;
const PER_KIND = 6;
const CANDIDATES = 25;

/** Source page entries; `served` marks the workspaces this application serves today. */
const PAGES: readonly { title: string; href: string; keywords: string; served: boolean }[] = [
  { title: 'Portfolio', href: '/app', keywords: 'home overview dashboard clients', served: true },
  { title: 'Practice leads', href: '/app/practice/leads', keywords: 'crm opportunities proposals', served: false },
  { title: 'Commercial settings', href: '/app/practice/commercial-settings', keywords: 'letterhead approval matrix discount quotation', served: false },
  { title: 'Practice time & tasks', href: '/app/practice/time', keywords: 'timesheet tasks budget', served: false },
  { title: 'Firm finance', href: '/app/finance', keywords: 'ledger invoices receipts billing', served: false },
  { title: 'Client accounting workspace', href: '/app/accounting', keywords: 'periods books chart', served: false },
  { title: 'Accounting evidence queue', href: '/app/accounting/evidence', keywords: 'reconciliation evidence', served: false },
  { title: 'COA and mappings', href: '/app/accounting/mappings', keywords: 'chart of accounts taxonomy', served: false },
  { title: 'Adjustment journals', href: '/app/accounting/journals', keywords: 'adjustments aje', served: false },
  { title: 'Audit differences', href: '/app/accounting/differences', keywords: 'misstatements', served: false },
  { title: 'Audit file review', href: '/app/accounting/reviews', keywords: 'financial package reviews statements', served: false },
  { title: 'Period roll-forward', href: '/app/accounting/rollforward', keywords: 'opening balances', served: false },
  { title: 'Period restatements', href: '/app/accounting/restatements', keywords: 'ias 8', served: false },
  { title: 'Currency remeasurement', href: '/app/accounting/remeasurement', keywords: 'fx foreign exchange', served: false },
  { title: 'Group consolidation', href: '/app/consolidation', keywords: 'group eliminations fx translation', served: false },
  { title: 'Audit program library', href: '/app/audit/library', keywords: 'procedures program', served: false },
  { title: 'Operations', href: '/app/operations', keywords: 'durable operations worker', served: false },
  { title: 'Firm administration', href: '/app/administration', keywords: 'users roles access microsoft 365', served: false },
  { title: 'Project task progress', href: '/app/administration/project-progress', keywords: 'progress tasks', served: false },
];

/** Matches the source's .NET Trim, which the UI mirrors. */
export const searchTrim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

const period = (start: string, end: string) => !start && !end ? 'Period not set' : `${start} to ${end}`;
type LibrarySearch = (actor: StaffSessionActor, term: string) => Promise<readonly {
  documentId: string; code: string; title: string; category: string; version: number; snippet: string;
}[]>;
const trimSnippet = (text: string) => text.length <= 90 ? text : text.slice(0, 89) + '…';
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export async function globalSearch(actor: StaffSessionActor, term: string | undefined, librarySearch: LibrarySearch): Promise<GlobalSearchResult> {
  let text = searchTrim(term ?? '');
  if (text.length < SEARCH_MINIMUM_TERM_LENGTH) return { term: text, hits: [], truncated: false };
  if (text.length > SEARCH_MAXIMUM_TERM_LENGTH) text = text.slice(0, SEARCH_MAXIMUM_TERM_LENGTH);
  if (!actor.staff) return { term: text, hits: [], truncated: false };
  const scope = await readableUiScope(actor);
  const lowered = text.toLowerCase();
  const pending: GlobalSearchHit[] = [];

  // Match and label clients by their retained directory values, never by an
  // unrelated display name. Exact readable engagement IDs still define the scope.
  // The registration value is only used in a parameterized comparison.
  const readableEngagements = scope?.engagements ?? [];
  const clientIds = [...new Set(readableEngagements.map(row => row.clientId))];
  const clients = clientIds.length ? await db.$queryRaw<{
    id: string; legalName: string; commercialName: string | null; status: string; clientMatch: boolean; legalMatch: boolean;
  }[]>`
    SELECT id, COALESCE("legalName", name) AS "legalName", "commercialName", status,
      (strpos(lower(COALESCE("legalName", name)), lower(${text}::text)) > 0
        OR COALESCE(strpos(lower("commercialName"), lower(${text}::text)) > 0, false)
        OR COALESCE(strpos(lower("registrationNumber"), lower(${text}::text)) > 0, false)) AS "clientMatch",
      strpos(lower(COALESCE("legalName", name)), lower(${text}::text)) > 0 AS "legalMatch"
    FROM public."Client"
    WHERE "firmId" = ${actor.firmId}::uuid AND id = ANY(${clientIds}::uuid[])
    ORDER BY COALESCE("legalName", name), id` : [];
  const directory = new Map(clients.map((client, rank) => [client.id, { ...client, rank }]));
  const candidateEngagements = readableEngagements.flatMap(e => {
    const identity = directory.get(e.clientId);
    if (!identity || (!identity.legalMatch && !uiServiceRoute(e).toLowerCase().includes(lowered))) return [];
    return [{ ...e, legalName: identity.legalName, rank: identity.rank }];
  }).sort((a, b) => (a.legalName === b.legalName ? 0 : a.rank - b.rank) ||
    compare(uiDate(b.periodEnd), uiDate(a.periodEnd)) || compare(a.id, b.id));
  const clientMatches = clients.filter(row => row.clientMatch);
  if (clientMatches.length || candidateEngagements.length) {
    const current = await readableUiScope(actor);
    const currentClients = new Set(current?.engagements.map(e => e.clientId));
    const currentEngagements = new Set(current?.engagements.map(e => e.id));
    for (const c of clientMatches.filter(row => currentClients.has(row.id)).slice(0, CANDIDATES)) {
      const tradingName = c.commercialName?.trim() ? `Trading as ${c.commercialName} · ` : '';
      pending.push({ kind: 'Client', title: c.legalName,
        detail: `${c.status === 'ARCHIVED' ? 'Archived client' : 'Client'} · ${tradingName}${c.status}`, href: `/app/clients/${c.id}` });
    }
    for (const e of candidateEngagements.filter(row => currentEngagements.has(row.id)).slice(0, CANDIDATES)) {
      pending.push({ kind: 'Engagement', title: `${e.legalName} — ${uiServiceRoute(e).trim() || 'Engagement'}`,
        detail: `${period(uiDate(e.periodStart), uiDate(e.periodEnd))} · ${uiEngagementStatus(e.state)}`, href: `/app/engagements/${e.id}` });
    }
  }

  // The library has its own audience check. It does not require an engagement seat.
  const matches = (await librarySearch(actor, text)).slice(0, PER_KIND + 1);
  if (matches.length) {
    const stillCurrent = new Set((await librarySearch(actor, text)).map(hit => `${hit.documentId}:${hit.version}`));
    for (const hit of matches) {
      if (!stillCurrent.has(`${hit.documentId}:${hit.version}`)) continue;
      pending.push({ kind: 'Technical library', title: `${hit.code} — ${hit.title}`,
        detail: `${hit.category} · v${hit.version} · ${trimSnippet(hit.snippet)}`, href: `/app/library/${hit.documentId}` });
    }
  }

  // Preserve the existing scope gate for the ordinary page hints.
  for (const page of (scope ? PAGES : []).filter(p => p.served &&
    (p.title.toLowerCase().includes(lowered) || p.keywords.toLowerCase().includes(lowered))).slice(0, PER_KIND + 1))
    pending.push({ kind: 'Page', title: page.title, detail: 'Page', href: page.href });

  const counts = new Map<string, number>();
  const hits: GlobalSearchHit[] = [];
  let truncated = false;
  for (const hit of pending) {
    const count = counts.get(hit.kind) ?? 0;
    if (count === PER_KIND) { truncated = true; continue; }
    counts.set(hit.kind, count + 1);
    hits.push(hit);
  }
  return { term: text, hits, truncated };
}
