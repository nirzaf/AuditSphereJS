import { test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { renderStatementXlsx } from '../src/modules/reporting/statement-xlsx.js';
import { unzip } from '../src/platform/docx.js';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const identity = { packageId: id(1), layoutId: id(2), layoutHash: 'b'.repeat(64), packageCalculationHash: 'a'.repeat(64),
  sourceHash: 'd'.repeat(64), periodId: id(4), bookId: null, basis: 'Accrual', periodStart: '2025-01-01',
  taxonomyVersion: 'IFRS', templateVersion: 'v1', calculationEngineVersion: 'auditsphere.fs-engine.v1' };
const snapshot = Buffer.from(JSON.stringify({
  status: 'UNAPPROVED_DRAFT', canPin: false, displayDecimals: 0,
  header: { entity: 'Synthetic', framework: 'IFRS', currency: 'QAR',
    currentPeriodEnd: '2025-12-31', priorPeriodEnd: null, reference: 'FSP-00000000-2025-12-31' },
  manifest: { packageId: id(1), calculationHash: identity.packageCalculationHash, layoutVersionId: id(2), layoutHash: identity.layoutHash,
    comparativePackageId: null, comparativeCalculationHash: null, noteSourceManifestHash: identity.sourceHash,
    builderVersion: 'auditspherejs.statement-draft.v1', displayPolicy: 'Whole units' },
  statements: [{ code: 'PROFIT_OR_LOSS', title: 'Profit or loss', rows: [
    { kind: 'HEADING', label: 'Fees', depth: 0, noteReference: null, current: null, prior: null },
    { kind: 'TOTAL', label: 'Net', depth: 1, noteReference: '1', current: '-3.500000', prior: null },
  ] }],
  notes: [{ number: 1, code: 'FEE', current: { state: 'PREPARER_SUPPLIED_UNREVIEWED', text: '=1+1 & <x>', rationale: null },
    comparative: { state: 'PREPARER_MARKED_NOT_APPLICABLE_UNREVIEWED', text: null, rationale: 'First period' },
    amounts: [{ faceDestinationCode: 'NET', label: 'Net', statementSection: 'Fees', currency: 'QAR', current: '2.500000',
      comparative: null, currentEvidenceReference: 'Ref', comparativeEvidenceReference: null },
    { faceDestinationCode: 'GROSS', label: 'Gross', statementSection: 'Fees', currency: 'QAR', current: '9007199254740993.000001',
      comparative: null, currentEvidenceReference: null, comparativeEvidenceReference: null }] }],
  checks: [{ code: 'BALANCE', passed: false, detail: 'Open' }], warnings: [],
}));
const input = { ...identity, snapshotHash: createHash('sha256').update(snapshot).digest('hex') };

test('statement XLSX retains exact decimals as text, neutralizes formulas and preserves failed checks', async () => {
  expect(() => renderStatementXlsx(snapshot, { ...input, sourceHash: '0'.repeat(64) })).toThrow();
  const { bytes } = renderStatementXlsx(snapshot, input);
  expect(renderStatementXlsx(snapshot, input).bytes).toEqual(bytes);
  const xml = unzip(bytes)?.get('xl/worksheets/sheet2.xml')?.toString();
  expect(xml).toContain('<v>9007199254740993</v>');
  expect(xml).not.toContain('<f>');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  expect(book.worksheets.map(s => s.name)).toEqual(['Profit or loss', 'Notes', 'Basis']);
  const [face, notes, basis] = book.worksheets;
  expect(face?.getCell('C1').value).toBe('Year ended 31 December 2025');
  expect(face?.getCell('C2').value).toBeNull();
  expect(face?.getCell('A3').value).toBe('    Net');
  expect(face?.getCell('C3').value).toBe(-4);
  expect(face?.getCell('C3').font.bold).toBe(true);
  expect(face?.getCell('D3').value).toBe('Not available');
  expect(notes?.getCell('F2').value).toBe('=1+1 & <x>');
  expect(notes?.getCell('F3').value).toBe('Preparer rationale: First period');
  expect(notes?.getCell('J4').value).toBe(2);
  expect(notes?.getCell('K4').value).toBe('2.5');
  expect(notes?.getCell('K5').value).toBe('9007199254740993.000001');
  expect(basis?.getCell('A1').value).toContain('UNAPPROVED_DRAFT');
  expect(basis?.getCell('A14').value).toBe('Check BALANCE: FAIL — Open');
});
