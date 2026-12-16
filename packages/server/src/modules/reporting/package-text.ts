import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { supplementaryDigest, type ComparativeSource, type PresentationLine } from './package-calculation.js';
import { invalidPackage, type PackageRequest } from './package-request.js';
import { packageValidationStatus } from './package-validation.js';
import { ordinal } from './statement-json.js';

type PackageTextInput = {
  id: string; firmId: string; clientId: string; engagementId: string; snapshotId: string;
  prior?: ComparativeSource; request: PackageRequest; taxonomy: string; currency: string; calculationHash: string; supplementaryHash: string | null;
  lines: readonly PresentationLine[]; movementIds: readonly string[];
  validations: readonly { code: string; passed: boolean; detail: string }[];
};
const fixed = (value: string) => Decimal6.fromInput(value).toFixed();
const upper = (value: string) => value.toUpperCase();
const byCode = (a: string, b: string) => ordinal(upper(a), upper(b));
const list = (values: string[]) => [...values].sort().join(',');

// FinancialStatementService.RenderPackageArtifact on Linux. Preserve the final LF and UTF-8 without BOM.
export function renderPackageText(p: PackageTextInput) {
  const { request: r, currency, movementIds, supplementaryHash } = p;
  const s = r.supplementaryInformation;
  if (s?.comparative?.packageId !== p.prior?.id || movementIds.length !== (s?.cashFlowLines.length ?? 0) ||
      new Set(movementIds).size !== movementIds.length || (s ? supplementaryDigest(s, currency, p.prior?.binding) : null) !== supplementaryHash)
    throw invalidPackage('The retained schedules do not match this package.');
  const equity = [...s?.equityLines ?? []].sort((a, b) => byCode(a.lineCode, b.lineCode));
  const transfers = [...s?.equityTransfers ?? []].sort((a, b) => byCode(a.transferReference, b.transferReference));
  const rows = ['=== AUDITSPHEREOPS FINANCIAL STATEMENT PACKAGE ===', 'Package ID: ' + p.id,
    'Firm ID: ' + p.firmId, 'Client ID: ' + p.clientId, 'Engagement ID: ' + p.engagementId,
    'Adjusted Snapshot ID: ' + p.snapshotId, 'Mapping Version ID: ' + r.mappingVersionId,
    'Adjustment Plan ID: ' + r.adjustmentPlanId, 'Framework: ' + r.framework,
    'Reporting Period: ' + r.periodStart + ' to ' + r.periodEnd, 'Currency: ' + currency,
    'Taxonomy Version: ' + p.taxonomy, 'Template Version: ' + r.templateVersion,
    'Engine Version: auditsphere.fs-engine.v1', 'Calculation Hash: ' + p.calculationHash];
  if (supplementaryHash) rows.push('Supplementary Hash: ' + supplementaryHash);
  if (equity.length) {
    const parts = [transfers.length ? 'financial-equity-rollforward.v2' : 'financial-equity-rollforward.v1', currency];
    for (const e of equity) parts.push([upper(e.lineCode), e.description, fixed(e.openingAmount), fixed(e.profitOrLossAmount),
      fixed(e.ociAmount), fixed(e.capitalMovementAmount), fixed(e.dividendsAmount), fixed(e.closingAmount), e.evidenceReference].join('|'));
    for (const t of transfers) parts.push(['TRANSFER', upper(t.transferReference), upper(t.sourceLineCode),
      upper(t.destinationLineCode), fixed(t.amount), t.evidenceReference].join('|'));
    rows.push('Equity Hash: ' + createHash('sha256').update(parts.join('\n')).digest('hex'));
  }
  if (s?.comparative) rows.push('Comparative Package: ' + [s.comparative.packageId, s.comparative.basis,
    s.comparative.evidenceReference].join(' | '));
  rows.push('Status: ' + packageValidationStatus(supplementaryHash, p.validations), '', '--- STATEMENT LINES ---');
  const totals = new Map<string, Decimal6>();
  for (const l of [...p.lines].sort((a, b) => ordinal(a.statementSection, b.statementSection) ||
    ordinal(a.destinationCode, b.destinationCode) || ordinal(a.sourceAccountCode, b.sourceAccountCode))) {
    if (l.currency !== currency) throw invalidPackage('The package contains inconsistent currencies.');
    totals.set(l.statementSection, (totals.get(l.statementSection) ?? Decimal6.zero()).add(Decimal6.fromInput(l.amount)));
    rows.push([l.statementSection, l.destinationCode, l.sourceAccountCode, fixed(l.amount) + ' ' + currency,
      fixed(l.fraction), 'residual=' + fixed(l.roundingResidual)].join(' | '));
  }
  rows.push('', '--- STATEMENT TOTALS ---');
  for (const [section, total] of totals) rows.push(section + ': ' + total.toFixed() + ' ' + currency);
  if (s) {
    rows.push('', '--- CASH FLOW RECONCILIATION ---', 'Beginning Cash: ' + fixed(s.cashBeginning) + ' ' + currency,
      'Ending Cash: ' + fixed(s.cashEnding) + ' ' + currency, 'Cash accounts: ' + list(s.cashAccountCodes),
      'Opening cash evidence: ' + list(s.openingCashEvidenceReferences), 'Closing cash evidence: ' + list(s.closingCashEvidenceReferences));
    const movements = s.cashFlowLines.map((m, i) => ({ ...m, id: movementIds[i]! }));
    for (const m of movements.sort((a, b) => byCode(a.section, b.section) || ordinal(a.description, b.description)))
      rows.push([m.id, m.movementDate, m.section, m.calculationRole ?? 'LEGACY', upper(m.activityCode), m.description,
        fixed(m.amount) + ' ' + currency, m.isNonCash ? 'NONCASH' : 'CASH', 'evidence=' + list(m.sourceReferences),
        'rationale=' + m.classificationRationale].join(' | '));
    rows.push('', '--- DISCLOSURES ---');
    for (const d of [...s.disclosures].sort((a, b) => byCode(a.code, b.code)))
      rows.push(upper(d.code) + ': ' + (d.notApplicable ? '[NOT APPLICABLE: ' + d.rationale + ']' : d.response));
    if (equity.length) rows.push('', '--- STATEMENT OF CHANGES IN EQUITY ---');
    for (const e of equity) rows.push([upper(e.lineCode), e.description, 'opening=' + fixed(e.openingAmount),
      'profit/loss=' + fixed(e.profitOrLossAmount), 'oci=' + fixed(e.ociAmount), 'capital=' + fixed(e.capitalMovementAmount),
      'dividends=' + fixed(e.dividendsAmount), 'closing=' + fixed(e.closingAmount), currency, 'evidence=' + e.evidenceReference].join(' | '));
    for (const t of transfers) rows.push(['Transfer ' + upper(t.transferReference),
      upper(t.sourceLineCode) + ' -> ' + upper(t.destinationLineCode), fixed(t.amount) + ' ' + currency, 'evidence=' + t.evidenceReference].join(' | '));
    if (s.noteLines?.length) rows.push('', '--- STRUCTURED NOTE CROSS-CASTS ---');
    for (const n of [...s.noteLines ?? []].sort((a, b) => byCode(a.noteCode, b.noteCode) || byCode(a.faceDestinationCode, b.faceDestinationCode)))
      rows.push([upper(n.noteCode), n.faceDestinationCode, fixed(n.amount) + ' ' + currency, 'evidence=' + n.evidenceReference].join(' | '));
  }
  rows.push('', '--- VALIDATIONS ---');
  for (const v of [...p.validations].sort((a, b) => ordinal(a.code, b.code)))
    rows.push([v.code, v.passed ? 'PASS' : 'REVIEW', v.detail].join(' | '));
  const renderedText = rows.join('\n') + '\n';
  const bytes = Buffer.from(renderedText, 'utf8');
  return { renderedText, byteCount: bytes.length, artifactSha256Hex: createHash('sha256').update(bytes).digest('hex') };
}
