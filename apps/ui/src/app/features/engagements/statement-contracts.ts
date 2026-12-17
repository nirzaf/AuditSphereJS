import { guidPattern } from '../../core/contracts';
import {
  arr,
  bool,
  date,
  dec,
  guid,
  instant,
  nat,
  nullable,
  obj,
  sha256,
  str,
  oneOf,
} from '../../core/decode';
const basis = obj({
  engagementId: guid,
  clientId: guid,
  mappingId: guid,
  mappingVersion: nat,
  datasetId: guid,
  datasetRevision: nat,
  datasetDigest: sha256,
  currency: str(10),
  periodStart: date,
  periodEnd: date,
  taxonomyVersion: str(100),
  chartVersionId: nullable(guid),
  generation: nat,
  reviewerId: nullable(guid),
  reviewedAt: nullable(instant),
  revision: sha256,
});
const lineShape = obj({
  destinationCode: str(100),
  statementSection: str(100),
  auditArea: str(500),
  amount: dec,
  accountCount: nat,
  procedureCount: nat,
  priorAmount: nullable(dec),
  variance: nullable(dec),
  percentageVariance: nullable(str(30)),
  riskBand: (v: unknown, p: string) => (typeof v === 'string' && v.length > 0 ? v : 'Green'),
  riskLabel: (v: unknown, p: string) => (typeof v === 'string' && v.length > 0 ? v : 'Low (Green)'),
  assignedPerformer: (v: unknown, p: string) => (typeof v === 'string' && v.length > 0 ? v : 'Staff / Associate'),
  requiredReviewer: (v: unknown, p: string) => (typeof v === 'string' && v.length > 0 ? v : 'Manager'),
  reviewStatus: (v: unknown, p: string) => (typeof v === 'string' && v.length > 0 ? v : 'PLANNED'),
  reviewStatusLabel: (v: unknown, p: string) => (typeof v === 'string' && v.length > 0 ? v : 'Planned'),
  riskExplanation: (v: unknown, p: string) => (typeof v === 'string' ? v : ''),
});
const sectionSummaryShape = obj({
  section: oneOf('profit', 'position'),
  title: str(200),
  totalLabel: str(200),
  currentTotal: dec,
  priorTotal: nullable(dec),
  varianceTotal: nullable(dec),
  percentageVarianceTotal: nullable(str(30)),
  lineCount: nat,
  lines: arr(lineShape, 1000),
});
const pageShape = obj({
  basis,
  section: oneOf('profit', 'position', 'split'),
  title: str(200),
  totalLabel: str(200),
  total: dec,
  balances: bool,
  lineCount: nat,
  filteredCount: nat,
  page: nat,
  pageSize: nat,
  lines: arr(lineShape, 2000),
  profitOrLoss: nullable(sectionSummaryShape),
  financialPosition: nullable(sectionSummaryShape),
  policyNote: nullable(str(2000)),
});
const detailShape = obj({
  basis,
  section: oneOf('profit', 'position'),
  destinationCode: str(100),
  statementSection: str(100),
  lineTotal: dec,
  accountCount: nat,
  page: nat,
  pageSize: nat,
  accounts: arr(obj({ accountCode: str(100), accountName: str(2000), amount: dec }), 25),
  procedureCount: nat,
  procedurePage: nat,
  procedures: arr(
    obj({
      procedureId: guid,
      sourceProcedureId: str(100),
      title: str(2000),
      status: str(100),
      section: nullable(str(500)),
    }),
    25,
  ),
});
export const decodeStatementEvidence = obj({
  procedureId: guid,
  currentResult: nullable(
    obj({ id: guid, revision: nat, workPerformed: str(), conclusion: nullable(str()) }),
  ),
  evidence: arr(
    obj({
      linkId: guid,
      uploadIntentId: guid,
      fileName: str(500),
      contentSha256: sha256,
      note: nullable(str()),
      linkedAt: instant,
    }),
    1000,
  ),
});
const marker = obj({ nativeMappedBalancesOnly: (v, p) => v === undefined ? false : bool(v, p) });
const mustBeNull = (v: unknown) => { if (v !== null) throw new Error('Unsupported values in read-only mapped balances'); return null; };
const nativeLine = obj({ destinationCode: str(100), statementSection: str(100), auditArea: str(500), amount: dec, accountCount: nat,
  procedureCount: mustBeNull, priorAmount: mustBeNull, variance: mustBeNull, percentageVariance: mustBeNull,
  riskBand: mustBeNull, riskLabel: mustBeNull, assignedPerformer: mustBeNull, requiredReviewer: mustBeNull,
  reviewStatus: mustBeNull, reviewStatusLabel: mustBeNull, riskExplanation: mustBeNull });
const nativeSection = obj({ section: oneOf('profit', 'position'), title: str(200), totalLabel: str(200), currentTotal: dec,
  priorTotal: mustBeNull, varianceTotal: mustBeNull, percentageVarianceTotal: mustBeNull, lineCount: nat, lines: arr(nativeLine, 1000) });
const nativePage = obj({ basis, section: oneOf('profit', 'position', 'split'), title: str(200), totalLabel: str(200), total: dec,
  balances: bool, lineCount: nat, filteredCount: nat, page: nat, pageSize: nat, lines: arr(nativeLine, 2000),
  profitOrLoss: nullable(nativeSection), financialPosition: nullable(nativeSection), policyNote: nullable(str(2000)) });
const nativeDetail = obj({ basis, section: oneOf('profit', 'position'), destinationCode: str(100), statementSection: str(100),
  lineTotal: dec, accountCount: nat, page: nat, pageSize: nat, accounts: arr(obj({ accountCode: str(100), accountName: str(2000), amount: dec }), 25),
  procedureCount: mustBeNull, procedurePage: mustBeNull, procedures: mustBeNull });
export const decodeStatementPage = (value: unknown, path: string) => {
  const { nativeMappedBalancesOnly } = marker(value, path);
  const capabilities=obj({nativeStatementDrilldownAvailable:(v:unknown)=>v===true,nativeStatementExportAvailable:(v:unknown)=>v===true})(value,path);
  const p = nativeMappedBalancesOnly ? { ...nativePage(value, path), ...capabilities, nativeMappedBalancesOnly: true as const }
    : { ...pageShape(value, path), nativeStatementDrilldownAvailable:false,nativeStatementExportAvailable:false,nativeMappedBalancesOnly: false as const };
  if (
    p.pageSize !== 25 ||
    p.page < 1 ||
    p.filteredCount > p.lineCount ||
    p.lines.length > p.filteredCount
  )
    throw new Error('Unsupported statement page');
  return p;
};
export const decodeStatementContributions = (value: unknown, path: string) => {
  const { nativeMappedBalancesOnly } = marker(value, path);
  const d = nativeMappedBalancesOnly ? { ...nativeDetail(value, path), nativeMappedBalancesOnly: true as const }
    : { ...detailShape(value, path), nativeMappedBalancesOnly: false as const };
  if (
    d.pageSize !== 25 ||
    d.page < 1 ||
    d.accounts.length > d.accountCount ||
    (!d.nativeMappedBalancesOnly && (d.procedurePage < 1 || d.procedures.length > d.procedureCount))
  )
    throw new Error('Unsupported statement detail');
  return d;
};
export type StatementPage = ReturnType<typeof decodeStatementPage>;
export type StatementDetail = ReturnType<typeof decodeStatementContributions>;

export const decodeStatementContexts = arr(obj({
  nativeMappedBalancesOnly: (v, p) => v === undefined ? false : bool(v, p),
  engagementId: guid,
  clientId: guid,
  mappingId: guid,
  mappingVersion: nat,
  datasetId: guid,
  datasetRevision: nat,
  periodId: nullable(guid),
  bookId: nullable(guid),
  periodStart: date,
  periodEnd: date,
  basis: nullable(str(100)),
  currency: str(10),
  legalEntityKey: str(200),
  datasetDigest: str(64),
  eligible: bool,
  blocker: nullable(str(500)),
}), 16);

export interface StatementLocation {
  section: 'profit' | 'position' | 'split';
  filter: string;
  page: number;
  line: string;
  lineSection: string;
  accounts: number;
  procedures: number;
  procedure: string;
  basis: string;
  mappingId: string;
}
/** Only bounded navigation metadata lives in the URL. No financial rows or cached totals are restored. */
export function statementLocation(get: (key: string) => string | null): StatementLocation | null {
  const section = get('section') ?? 'split',
    filter = get('filter') ?? '',
    line = get('line') ?? '',
    lineSection = get('lineSection') ?? '';
  const integer = (key: string) => {
    const v = get(key) ?? '1';
    return /^[1-9]\d{0,3}$/.test(v) && Number(v) <= 1000 ? Number(v) : 0;
  };
  const page = integer('page'),
    accounts = integer('accounts'),
    procedures = integer('procedures'),
    procedure = get('procedure') ?? '',
    revision = get('basis') ?? '',
    mappingId = get('mappingId') ?? '';
  if (
    !['profit', 'position', 'split'].includes(section) ||
    filter.length > 80 ||
    line.length > 100 ||
    lineSection.length > 100 ||
    !page ||
    !accounts ||
    !procedures ||
    !!line !== !!lineSection ||
    (procedure && !guidPattern.test(procedure)) ||
    (mappingId && !guidPattern.test(mappingId)) ||
    (revision && !/^[0-9a-f]{64}$/.test(revision))
  )
    return null;
  return {
    section: section as 'profit' | 'position' | 'split',
    filter,
    page,
    line,
    lineSection,
    accounts,
    procedures,
    procedure,
    basis: revision,
    mappingId,
  };
}
export function sameStatementBasis(
  page: StatementPage,
  detail: StatementDetail,
  line: string,
  section: string,
): boolean {
  return (
    detail.nativeMappedBalancesOnly === page.nativeMappedBalancesOnly &&
    JSON.stringify(detail.basis) === JSON.stringify(page.basis) &&
    (page.section === 'split' || detail.section === page.section) &&
    detail.destinationCode === line &&
    detail.statementSection === section
  );
}
