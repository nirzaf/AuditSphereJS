import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { activeGrants } from '../../platform/authorization.js';
import { offboardingArchivePage } from '../reporting/public.js';
import { db } from '../../platform/db.js';
import { jsonText } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { clientPreparationScope, readableUiScope, uiEngagementStatus } from '../../platform/ui-scope.js';
import { unresolvedClientRequests } from '../fieldwork/public.js';
import { issuedNativeRequestReader, financeAuthority, offboardingFinance, offboardingTaskPage } from '../practice/public.js';
import { canViewDetails } from './engagement-lifecycle-ui.js';
import { clientArchiveHistory } from './client-archive-ui.js';
import { feeSettlementSnapshot } from './fee-settlements-ui.js';

type Tx = Prisma.TransactionClient;
type State = 'UNKNOWN' | 'ACTION_REQUIRED' | 'NO_FINDINGS';
type Observation = { count: number | null; detail: string | null };
type Item = Observation & { key: string; label: string; state: State };
type FeeFact = { kind: 'MILESTONE' | 'RECONCILIATION'; agreementId: string; milestoneId: string; currency: string;
  state: string; amount: string; invoiceNumber: string | null; invoiceStatus: string | null };
const Sum = Prisma.Decimal.clone({ precision: 30 });
const aggregate = (entries: { state: State }[]): State => entries.some(e => e.state === 'ACTION_REQUIRED') ? 'ACTION_REQUIRED'
  : entries.some(e => e.state === 'UNKNOWN') ? 'UNKNOWN' : 'NO_FINDINGS';
const unavailable = (detail: string): Observation => ({ count: null, detail });
const counted = (count: number, detail: string | null = null): Observation => ({ count, detail });
function item(key: string, label: string, observation: Observation): Item {
  const { count, detail } = observation;
  if (detail && detail.length > 2000) return item(key, label, unavailable('The result exceeds the supported assessment limit.'));
  return { key, label, state: count === null ? 'UNKNOWN' : count > 0 ? 'ACTION_REQUIRED' : 'NO_FINDINGS', count, detail };
}
function section(key: string, title: string, ownerRoute: string | null, ...items: Item[]) {
  return { key, title, state: aggregate(items), ownerRoute, items };
}

function preview(entries: string[], label: string) {
  const all = entries.join('; ');
  if (all.length <= 2000) return all;
  for (let n = entries.length; n >= 0; n--) {
    const result = [...entries.slice(0, n), `Preview limited to 2,000 characters: showing ${n} of ${entries.length} ${label}. Open the fee-agreement workspace for full source evidence.`].join('; ');
    if (result.length <= 2000) return result;
  }
  throw new Error('Invalid preview limit');
}

function feeSummary(facts: FeeFact[]) {
  return [...new Set(facts.map(f => f.currency))].sort().map(currency => {
    const group = facts.filter(f => f.currency === currency);
    const planned = group.filter(f => f.state === 'PLANNED');
    const invoiced = group.filter(f => f.state === 'INVOICED');
    const paid = group.filter(f => f.state === 'PAID').length;
    const sum = (rows: FeeFact[]) => rows.reduce((total, row) => total.plus(row.amount), new Sum(0)).toFixed();
    const parts: string[] = [];
    if (planned.length) parts.push(`PLANNED ${planned.length} (${sum(planned)}; not posted debt)`);
    if (invoiced.length) parts.push(`INVOICED ${invoiced.length} (${sum(invoiced)} owner-calculated outstanding; do not add to invoice ageing)`);
    if (paid) parts.push(`PAID ${paid}`);
    return `${currency}: ${parts.join(', ')}`;
  });
}

async function fees(tx: Tx, actor: StaffSessionActor, clientId: string, facts: FeeFact[]) {
  const key = 'FEE_MILESTONES';
  const label = 'Unresolved fee-agreement milestones';
  const allowed = await financeAuthority(actor, 'BILLING', clientId, tx);
  const route = allowed ? '/app/finance/fee-agreements' : null;
  const unknown = (reason: string) => section(key, 'Fee agreement', route, item(key, label, unavailable(reason)));
  if (!allowed) return unknown('Your access does not include firm finance for this client.');
  const agreements = await tx.engagementFeeAgreement.findMany({
    where: { firmId: actor.firmId, practiceClientId: clientId }, orderBy: { id: 'asc' }, take: 101, select: { id: true },
  });
  if (agreements.length > 100) return unknown('The fee-agreement population exceeds the supported assessment limit.');
  const observations: FeeFact[] = [], reconciliations: FeeFact[] = [], findings: string[] = [];
  const mismatch = 'A fee agreement or its milestone source links require finance reconciliation.';
  for (const { id: agreementId } of agreements) {
    let workspace;
    try {
      workspace = await feeSettlementSnapshot(tx, actor, agreementId, { firmWide: false, clientIds: [clientId] });
    } catch (error) {
      if (!(error instanceof UiError) || error.getStatus() !== 400) throw error;
      return unknown(mismatch);
    }
    if (workspace.clientId !== clientId || !/^[a-z]{3}$/i.test(workspace.currency)) return unknown(mismatch);
    const currency = workspace.currency.toUpperCase();
    for (const m of workspace.milestones.sort((a, b) => a.id.localeCompare(b.id))) {
      if (!['PLANNED', 'INVOICED', 'PAID'].includes(m.state)) return unknown('A fee milestone has an unsupported settlement state.');
      const amount = new Sum(m.state === 'PLANNED' ? m.amount : m.outstanding);
      if (amount.lt(0) || amount.dp() > 6 || (m.state === 'PAID' && !amount.isZero()))
        return unknown('Fee milestone amounts could not be reconciled safely.');
      const identity = { agreementId, milestoneId: m.id, currency, state: m.state };
      observations.push({ kind: 'MILESTONE', ...identity, amount: amount.toFixed(), invoiceNumber: null, invoiceStatus: null });
      if (m.kind !== 'ADVANCE' || !workspace.advancePreparation.reconciliationRequired) continue;
      if (!m.invoiceNumber?.trim() || !m.invoiceStatus?.trim() || m.invoiceNumber.length > 256)
        return unknown('A retained advance invoice has incomplete source identity for reconciliation.');
      findings.push(`Agreement ${agreementId}, advance milestone ${m.id}, retained invoice ${m.invoiceNumber} (${m.invoiceStatus}): milestone linkage requires reconciliation.`);
      reconciliations.push({ kind: 'RECONCILIATION', ...identity, amount: m.amount, invoiceNumber: m.invoiceNumber, invoiceStatus: m.invoiceStatus });
    }
  }
  facts.push(...observations, ...reconciliations);
  const pending = observations.filter(f => f.state !== 'PAID').length;
  const items: Item[] = [];
  if (pending || !findings.length) items.push(item(key, label, counted(pending, pending ? preview(feeSummary(observations), 'currency summaries') : null)));
  if (findings.length) items.push(item('FEE_RECONCILIATION', 'Advance invoice awaiting milestone reconciliation',
    counted(findings.length, preview(findings, 'reconciliation findings'))));
  return section(key, 'Fee agreement', route, ...items);
}

const coverageNotes = [
  "Findings cover only the listed items. NO_FINDINGS is not evidence that offboarding is complete.",
  "Receipt balances are recorded receipts less allocation history and approved reversals; pending reversals do not reduce applied cash, and currencies remain separate.",
  "Approved time is assessed only within the supported 366-day and 10,000-entry limits. Standard charge-out values are not recognized WIP, revenue, collectible debt or billing authorization.",
  "Planned fee milestones are not posted receivables. Milestone observations are separate from invoice ageing and must not be added to its balances.",
  "Microsoft 365 / SharePoint / Entra access is not assessed here.",
  "This assessment changes nothing; archive remains a separate profile marker.",
];

const deny = () => new UiError(403, 'scope.denied', 'Access denied.');
export async function requirePreparation(client: Tx, actor: StaffSessionActor, clientId: string) {
  if (!(await clientPreparationScope(actor, new Date(), client))?.clientIds.has(clientId)) throw deny();
}

async function readableWork(tx: Tx, actor: StaffSessionActor, clientId: string,
  capability: 'ENGAGEMENT_READ' | 'FIELDWORK_WRITE' = 'ENGAGEMENT_READ') {
  const scope = await readableUiScope(actor, capability, new Date(), clientId, tx);
  if (!scope) return null;
  const count = await tx.engagement.count({ where: { firmId: actor.firmId, clientId } });
  // A partial assignment cannot establish the total and must not disclose the other engagements.
  return count === scope.engagements.length ? scope.engagements : null;
}

// A complete set of engagement assignments still cannot authorize client-only tasks.
async function clientTaskAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const at = new Date();
  for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE'] as const) {
    const grants = await activeGrants(tx, actor.userId, capability, at);
    if (!grants.some(g => g.firmId === actor.firmId && g.engagementId === null &&
        (g.clientId === null || g.clientId === clientId))) return false;
  }
  return !!await readableWork(tx, actor, clientId, 'FIELDWORK_WRITE');
}

// Keep the original digest input for previously reviewable sets. For larger sets
// hash each ordered fact once, independent of page boundaries, in the same snapshot.
async function reviewFindings<T extends { id: string; engagementId: string | null }>(
  engagements: ReadonlySet<string>, readers: Array<(after: string | undefined, take: number) => Promise<T[] | null>>,
  outstanding: (row: T) => boolean = () => true,
) {
  const pageSize = 500;
  const inlineLimit = 10000;
  const inline: T[] = [];
  let hash: ReturnType<typeof createHash> | undefined;
  let count = 0;
  for (const readPage of readers) {
    let after: string | undefined;
    for (;;) {
      const rows = await readPage(after, pageSize);
      if (!rows) return null;
      for (const row of rows) {
        if (row.engagementId !== null && !engagements.has(row.engagementId)) return null;
        if (outstanding(row)) count++;
        if (!hash && inline.length === inlineLimit) {
          hash = createHash('sha256');
          for (const fact of inline) hash.update(JSON.stringify(fact)).update('\n');
          inline.length = 0;
        }
        if (hash) hash.update(JSON.stringify(row)).update('\n');
        else inline.push(row);
      }
      if (rows.length < pageSize) break;
      after = rows[rows.length - 1]!.id;
    }
  }
  return { count, facts: hash ? { count, sha256: hash.digest('hex') } : inline };
}

// Preserve retained-then-native ordering. A shared ID is ambiguous even
// when the two records would land on different pages.
export async function reviewClientRequests(tx: Tx, actor: StaffSessionActor, clientId: string, ids: ReadonlySet<string>) {
  const native = await issuedNativeRequestReader(tx, actor, clientId);
  if (!native) return null;
  return reviewFindings(ids, [
    (after, take) => unresolvedClientRequests(tx, actor.firmId, clientId, after, take),
    async (after, take) => {
      const page = await native(after, take);
      if (!page?.length) return page;
      const duplicates = await unresolvedClientRequests(tx, actor.firmId, clientId, undefined, 1, page.map(row => row.id));
      return duplicates.length ? null : page;
    },
  ]);
}

export async function assessOffboarding(tx: Tx, actor: StaffSessionActor, clientId: string) {
  await requirePreparation(tx, actor, clientId);
  const { firmId } = actor;
  const client = await tx.client.findFirst({ where: { id: clientId, firmId }, select: { status: true } });
  if (!client) throw deny();
  const { revision } = await clientArchiveHistory(tx, firmId, clientId);
  const at = new Date();
  const engagements = await readableWork(tx, actor, clientId);
  const open = engagements?.map(e => uiEngagementStatus(e.state)).filter(status => status !== 'Closed');
  const detail = [...new Set(open)].sort().map(status => `${status} ${open!.filter(s => s === status).length}`).join(' · ');
  const noWork = unavailable('Your access does not include engagement work for this client.');
  const ids = new Set(engagements?.map(e => e.id));
  const tasks = engagements && await clientTaskAccess(tx, actor, clientId)
    ? await reviewFindings(ids, [(after, take) => offboardingTaskPage(tx, firmId, clientId, after, take)]) : null;
  const requests = engagements ? await reviewClientRequests(tx, actor, clientId, ids) : null;
  const work = section('WORK', 'Open work', null,
    item('OPEN_ENGAGEMENTS', 'Engagements not closed', open ? counted(open.length, detail || null) : noWork),
    item('OPEN_TASKS', 'Open or in-progress tasks', tasks ? counted(tasks.count) : open ? unavailable('Complete task coverage is unavailable.') : noWork),
    item('OPEN_PBC_REQUESTS', 'Unresolved client document requests', requests ? counted(requests.count, 'Issued requests only. Private drafts and unpublished proposals are excluded.') : open ? unavailable('Document request history is unavailable.') : noWork));

  const balances = await offboardingFinance(tx, actor, clientId, at.toISOString().slice(0, 10));
  const noFinance = unavailable('Your access does not include firm finance for this client.');
  const finance = section('FINANCE', 'Money', balances ? '/app/finance/receivables-aging' : null,
    item('OUTSTANDING_INVOICES', 'Posted invoices with an outstanding balance', balances?.invoices ?? noFinance),
    item('UNPOSTED_INVOICES', 'Invoices not yet posted', balances?.unposted ?? noFinance),
    item('UNAPPLIED_RECEIPTS', 'Recorded receipts with unapplied value', balances?.receipts ?? noFinance),
    item('APPROVED_UNBILLED_TIME', 'Approved billable time not yet invoiced',
      balances?.time ?? noFinance));
  const feeReadinessFacts: FeeFact[] = [];
  const milestones = await fees(tx, actor, clientId, feeReadinessFacts);
  const access = section('ACCESS', 'Access', null,
    item('ACTIVE_GRANTS', 'Active grants scoped to this client', unavailable('Your access does not include user administration.')),
    item('EXTERNAL_ACCESS', 'External (Microsoft 365) access', unavailable('Microsoft 365, SharePoint and Entra access is not verified by this assessment.')));
  const canReviewRetention = engagements && await canViewDetails(tx, actor, at);
  const legal = canReviewRetention ? await reviewFindings(ids, [(after, take) => tx.engagementHold.findMany({
    where: { firmId, clientId, kind: 'LEGAL', releasedAt: null, ...(after && { id: { gt: after } }) },
    select: { id: true, engagementId: true }, orderBy: { id: 'asc' }, take,
  })]) : null;
  const archives = canReviewRetention ? await reviewFindings(ids,
    [(after, take) => offboardingArchivePage(tx, firmId, clientId, after, take)], row => !row.verified) : null;
  const retention = section('RETENTION', 'Retention', null,
    item('UNVERIFIED_ARCHIVES', 'Engagement archives not yet verified',
      archives ? counted(archives.count,
        'Local independent manifest review only. External storage and retention require separate verification.') : unavailable('Archive verification evidence is unavailable.')),
    item('UNRELEASED_LEGAL_HOLDS', 'Legal holds not released', legal ? counted(legal.count) : unavailable('Legal hold history is unavailable.')));
  const sections = [work, finance, milestones, access, retention];
  const payload = { clientId, isArchived: client.status === 'ARCHIVED', archiveRevision: revision.toString(),
    overallState: aggregate(sections), sections, coverageNotes };
  // The display groups several lifecycle phases together. Bind the reviewed set without exposing
  // engagement identities or raw phases, and keep the digest stable across membership query order.
  const engagementFacts = engagements?.map(({ id, state }) => ({ id, state }))
    .sort((a, b) => a.id.localeCompare(b.id)) ?? null;
  const encoded = JSON.stringify({ ...payload, engagementFacts, feeReadinessFacts,
    tasks: tasks?.facts ?? null, requests: requests?.facts ?? null, legal: legal?.facts ?? null, archives: archives?.facts ?? null,
    postedReceivableFacts: balances?.postedReceivableFacts, unpostedInvoiceFacts: balances?.unpostedInvoiceFacts,
    unappliedReceiptFacts: balances?.receipts.facts?.length ? balances.receipts.facts : undefined,
    timeFacts: balances?.time.facts }).replace(/"(?:[^"\\]|\\.)*"/g, literal => jsonText(JSON.parse(literal) as string));
  const readinessDigest = createHash('sha256').update(encoded).digest('hex');
  return { ...payload, assessedAt: at.toISOString(), readinessDigest };
}

export type OffboardingReadiness = Awaited<ReturnType<typeof assessOffboarding>>;
export async function requireCurrentScope(actor: StaffSessionActor, clientId: string, view: OffboardingReadiness) {
  await requirePreparation(db, actor, clientId);
  const hasRoute = (key: string) => view.sections.some(s => s.key === key && s.ownerRoute !== null);
  if (hasRoute('FINANCE') && !await financeAuthority(actor, 'BILLING', null)) throw deny();
  if (hasRoute('FEE_MILESTONES') && !await financeAuthority(actor, 'BILLING', clientId)) throw deny();
  if (view.sections.some(s => s.items.some(i => ['UNRELEASED_LEGAL_HOLDS', 'UNVERIFIED_ARCHIVES'].includes(i.key) && i.count !== null)) &&
      !await canViewDetails(db, actor, new Date())) throw deny();
  if (view.sections.some(s => s.items.some(i => i.key === 'OPEN_TASKS' && i.count !== null)) &&
      !await clientTaskAccess(db, actor, clientId)) throw deny();
  if (view.sections.some(s => s.items.some(i => i.key === 'OPEN_PBC_REQUESTS' && i.count !== null)) &&
      !await issuedNativeRequestReader(db, actor, clientId)) throw deny();
  if (view.sections.some(s => s.items.some(i => i.key === 'OPEN_ENGAGEMENTS' && i.count !== null)) &&
      !await readableWork(db, actor, clientId)) throw deny();
}

export async function clientOffboardingReadiness(actor: StaffSessionActor, clientId: string) {
  const view = await db.$transaction(tx => assessOffboarding(tx, actor, clientId),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 25000 });
  await requireCurrentScope(actor, clientId, view);
  return view;
}
