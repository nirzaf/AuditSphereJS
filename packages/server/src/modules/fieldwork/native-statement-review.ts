import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';
import { packageLines, type Allocation, type Destination, type MappingAccount } from './mapping-plan.js';

const marker = { nativeMappedBalancesOnly: true } as const;
const unavailable = () => new UiError(409, 'gate.blocked', 'The retained mapping does not prove a supported current statement basis.');
const invalid = () => new UiError(400, 'mapping.invalid', 'Choose an exact statement line, bounded filter and valid page.');
const pageSize = 25;
const maxSummaryLines = 1000;
const profitSections: readonly string[] = ['INCOME', 'REVENUE', 'P&L', 'PROFIT_LOSS', 'P_AND_L', 'EXPENSE', 'EXPENSES'];
const assetSections: readonly string[] = ['ASSETS', 'ASSET'];
const positionSections: readonly string[] = [...assetSections, 'LIABILITIES', 'LIABILITY', 'EQUITY'];
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const exactPair = (a: string, b: string) => JSON.stringify([a, b]);

export type NativeStatementBasis = {
  engagementId: string; clientId: string; mappingId: string; mappingVersion: number;
  datasetId: string; datasetRevision: number; datasetDigest: string; currency: string;
  periodStart: string; periodEnd: string; taxonomyVersion: string; chartVersionId: string | null;
  generation: number; reviewerId: string | null; reviewedAt: string | null; revision: string;
};
export type NativeStatementContext = Pick<NativeStatementBasis, 'engagementId' | 'clientId' | 'mappingId' | 'mappingVersion'
  | 'datasetId' | 'datasetRevision' | 'datasetDigest' | 'periodStart' | 'periodEnd' | 'currency'> & {
  periodId: string | null; bookId: string | null; basis: string | null; legalEntityKey: string;
  eligible: boolean; blocker: string | null;
};

export function nativeStatementContexts(contexts: readonly NativeStatementContext[]) {
  if (contexts.length > 16 || new Set(contexts.map(row => row.mappingId)).size !== contexts.length ||
      contexts.some(row => row.eligible !== (row.blocker === null))) throw unavailable();
  return contexts.map(row => ({
    engagementId: row.engagementId, clientId: row.clientId, mappingId: row.mappingId, mappingVersion: row.mappingVersion,
    datasetId: row.datasetId, datasetRevision: row.datasetRevision, datasetDigest: row.datasetDigest,
    periodStart: row.periodStart, periodEnd: row.periodEnd, currency: row.currency, periodId: row.periodId,
    bookId: row.bookId, basis: row.basis, legalEntityKey: row.legalEntityKey, eligible: row.eligible, blocker: row.blocker,
    ...marker,
  }));
}

type Section = 'profit' | 'position';
type WorkspaceSection = Section | 'split';
type NativeInputs = {
  basis: NativeStatementBasis; accounts: readonly MappingAccount[]; allocations: readonly Allocation[];
  destinations: readonly Destination[];
};
type AccountAmount = { accountCode: string; accountName: string; amount: Decimal6 };
type Group = { destinationCode: string; statementSection: string; auditArea: string; amount: Decimal6; accounts: AccountAmount[] };

function sectionFor(section: string): Section {
  if (profitSections.includes(section)) return 'profit';
  if (positionSections.includes(section)) return 'position';
  throw unavailable();
}
function finitePage(page: number) {
  if (!Number.isInteger(page) || page < 1 || page > 1000) throw invalid();
}
function checkedPage(page: number, total: number) {
  if (page > Math.max(1, Math.ceil(total / pageSize))) throw invalid();
}
function renderedLine(group: Group) {
  return {
    destinationCode: group.destinationCode, statementSection: group.statementSection, auditArea: group.auditArea,
    amount: group.amount.toFixed(), accountCount: group.accounts.length, procedureCount: null,
    priorAmount: null, variance: null, percentageVariance: null, riskBand: null, riskLabel: null,
    assignedPerformer: null, requiredReviewer: null, reviewStatus: null, reviewStatusLabel: null, riskExplanation: null,
  };
}

/** Accept only one caller-verified current reporting basis, never package, adjustment or comparative evidence. */
export function projectNativeStatement({ basis, accounts, allocations, destinations }: NativeInputs) {
  if (accounts.length === 0 || accounts.length > 20_000 || allocations.length > 5000 || destinations.length > 5000)
    throw unavailable();
  const names = new Map<string, string>();
  const balances = new Map<string, Decimal6>();
  let control = Decimal6.zero();
  for (const row of accounts) {
    if (!row.accountCode.trim() || row.accountCode.length > 100 || row.accountName.length > 2000 ||
        row.currency !== basis.currency || names.has(row.accountCode) ||
        !/^-?\d{1,22}(?:\.\d{1,6})?$/.test(row.amount)) throw unavailable();
    const amount = Decimal6.fromInput(row.amount);
    names.set(row.accountCode, row.accountName);
    balances.set(row.accountCode, amount);
    control = control.add(amount);
  }
  if (!control.isZero()) throw unavailable();
  const areas = new Map<string, string>();
  for (const row of allocations) {
    const section = row.statementSection.trim().toUpperCase();
    sectionFor(section);
    if (!row.destinationCode.trim() || row.destinationCode.length > 100 || section.length > 100 ||
        !/^\d{1,2}(?:\.\d{1,6})?$/.test(row.fraction) || (row.auditArea?.length ?? 0) > 500) throw unavailable();
    if (row.auditArea?.trim()) areas.set(exactPair(row.sourceAccountCode, row.destinationCode), row.auditArea);
  }
  let expanded: ReturnType<typeof packageLines>;
  try {
    expanded = packageLines({
      firmId: '', userId: '', baseMappingId: basis.mappingId, revision: basis.revision, blocker: null,
      accounts, allocations, destinations,
    });
  } catch {
    throw unavailable();
  }
  const groups = new Map<string, Group>();
  const sourceTotals = new Map<string, Decimal6>();
  const withArea = new Set<string>();
  for (const row of expanded) {
    const section = row.statementSection.trim().toUpperCase();
    const key = exactPair(row.destinationCode, section);
    const area = areas.get(exactPair(row.sourceAccountCode, row.destinationCode));
    const accountName = names.get(row.sourceAccountCode);
    if (accountName === undefined) throw unavailable();
    const raw = Decimal6.fromInput(row.amount);
    const display = assetSections.includes(section) ? raw : raw.negate();
    const group = groups.get(key) ?? {
      destinationCode: row.destinationCode, statementSection: section, auditArea: row.destinationCode,
      amount: Decimal6.zero(), accounts: [],
    };
    if (area !== undefined && !withArea.has(key)) {
      withArea.add(key);
      group.auditArea = area;
    }
    group.amount = group.amount.add(display);
    group.accounts.push({ accountCode: row.sourceAccountCode, accountName, amount: display });
    groups.set(key, group);
    sourceTotals.set(row.sourceAccountCode, (sourceTotals.get(row.sourceAccountCode) ?? Decimal6.zero()).add(raw));
  }
  for (const [code, balance] of balances) {
    if (!(sourceTotals.get(code) ?? Decimal6.zero()).equals(balance)) throw unavailable();
  }
  const sections: Record<Section, Group[]> = { profit: [], position: [] };
  for (const group of groups.values()) {
    group.accounts.sort((a, b) => ordinal(a.accountCode, b.accountCode));
    if (!Decimal6.sum(group.accounts.map(account => account.amount)).equals(group.amount)) throw unavailable();
    sections[sectionFor(group.statementSection)].push(group);
  }
  function build(section: Section, order: readonly string[], title: string, totalLabel: string) {
    const groups = sections[section];
    if (groups.length > maxSummaryLines) throw unavailable();
    groups.sort((a,b) => order.indexOf(a.statementSection) - order.indexOf(b.statementSection)
      || ordinal(a.destinationCode,b.destinationCode));
    const currentTotal = Decimal6.sum(groups.map(group =>
      section === 'profit' || assetSections.includes(group.statementSection) ? group.amount : group.amount.negate()));
    return { groups, title, totalLabel, currentTotal };
  }
  const profit = build('profit', profitSections, 'Statement of profit or loss', 'Profit for the period');
  const position = build('position', positionSections, 'Statement of financial position',
    'Assets less liabilities and equity (equals profit before closing)');
  return { basis, profit, position, balances: profit.currentTotal.equals(position.currentTotal) };
}

type Projected = ReturnType<typeof projectNativeStatement>;

export function nativeStatementWorkspace(projected: Projected,
  { section, page, filter }: { section: WorkspaceSection; page: number; filter?: string | null }) {
  finitePage(page);
  if ((filter?.length ?? 0) > 80 || (section !== 'profit' && section !== 'position' && section !== 'split')) throw invalid();
  const term = filter?.trim().toUpperCase() ?? '';
  function summary(section: Section) {
    const view = projected[section];
    const lines = view.groups.filter(line => !term || [line.destinationCode, line.statementSection, line.auditArea]
      .some(value => value.toUpperCase().includes(term))).map(renderedLine);
    return { section, title: view.title, totalLabel: view.totalLabel, currentTotal: view.currentTotal.toFixed(),
      priorTotal: null, varianceTotal: null, percentageVarianceTotal: null, lineCount: lines.length, lines };
  }
  const profitOrLoss = summary('profit');
  const financialPosition = summary('position');
  const split = section === 'split';
  const view = section === 'position' ? projected.position : projected.profit;
  const lines = split ? [...profitOrLoss.lines, ...financialPosition.lines]
    : section === 'position' ? financialPosition.lines : profitOrLoss.lines;
  if (!split) checkedPage(page, lines.length);
  return { ...marker, basis: projected.basis, section,
    title: split ? 'Financial statements (current mapped balances)' : view.title,
    totalLabel: split ? 'Profit for the period (P&L) / Net financial position (B/S)' : view.totalLabel,
    total: view.currentTotal.toFixed(), balances: projected.balances,
    lineCount: split ? projected.position.groups.length + projected.profit.groups.length : view.groups.length,
    filteredCount: lines.length, page, pageSize, lines: lines.slice((page - 1) * pageSize, page * pageSize),
    profitOrLoss, financialPosition, policyNote: 'Current approved mapping over the retained unadjusted trial balance only. Comparatives, risk and procedure evidence are unavailable in this view.',
  };
}

export function nativeStatementContributions(projected: Projected,
  { section, destinationCode, statementSection, page }:
  { section: Section; destinationCode: string; statementSection: string; page: number }) {
  finitePage(page);
  if ((section !== 'profit' && section !== 'position') || !destinationCode || destinationCode.length > 100 ||
      !statementSection || statementSection.length > 100) throw invalid();
  const group = projected[section].groups.find(g => g.destinationCode === destinationCode && g.statementSection === statementSection);
  if (!group) throw new UiError(403, 'scope.denied', 'The line is unavailable in this statement basis.');
  checkedPage(page, group.accounts.length);
  return { ...marker, basis: projected.basis, section, destinationCode, statementSection,
    lineTotal: group.amount.toFixed(), accountCount: group.accounts.length, page, pageSize,
    accounts: group.accounts.slice((page - 1) * pageSize, page * pageSize)
      .map(account => ({ accountCode: account.accountCode, accountName: account.accountName, amount: account.amount.toFixed() })),
    procedureCount: null, procedurePage: null, procedures: null,
  };
}
