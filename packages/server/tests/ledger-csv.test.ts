import { describe, expect, it } from 'bun:test';
import { GL_COLUMNS, LedgerRefusal, parseLedgerCsv, validateLedgerFile, type LedgerContext } from '../src/modules/fieldwork/ledger-csv.js';
import { parseLedgerUpload, parsePeriodUpload } from '../src/modules/fieldwork/period-parser.js';

const amount = '99999999999999.999999';
const header = GL_COLUMNS + ',ServiceDate,IsManual,Branch';
const prefix = 'FY24,Client,qar,J1,';
const meta = ',"A, ""ب"" & +",2024-02-29,ERP,Ann,';
const debit = prefix + 'L1' + meta + `cash,${amount},0.00,QAR,${amount},${amount},2024-01-01,true,qa`;
const credit = prefix + 'L2' + meta + `income,0,${amount},USD,-24.10,-${amount},2024-01-01,true,`;
const csv = [header, credit, debit].join('\r\n');
const parse = (text: string) => parseLedgerCsv('ledger.CSV', Buffer.from(text));
const context: LedgerContext = {
  period: { code: 'FY24', currency: 'QAR', status: 'DRAFT', startDate: '2024-01-01', endDate: '2024-12-31' },
  book: null,
  chart: { status: 'APPROVED', effectiveFrom: '2023-01-01', effectiveTo: null,
    accounts: ['CASH', 'INCOME'].map(code => ({ code, status: 'ACTIVE', isPosting: true })) },
  dimensions: [{ type: 'BRANCH', code: 'QA', status: 'ACTIVE' }],
};
const validate = (text: string, overrides: Partial<LedgerContext> = {}) => validateLedgerFile(parse(text), { ...context, ...overrides });

describe('external client GL CSV v1', () => {
  it('preserves the pre-streaming digest for 5,000 reverse-ordered postings with escaped identifiers', () => {
    const rows = [GL_COLUMNS + ',PartyIdentifier,IntercompanyCounterparty'];
    const parties = 'ب'.repeat(200) + ',' + 'ت'.repeat(200);
    for (let i = 4999; i >= 0; i--) {
      const posting = i % 2 ? '001,1.000001,0,QAR,1.000001,1.000001' : '003,0,1.000001,QAR,-1.000001,-1.000001';
      rows.push(`FY26,HQ,QAR,J${Math.floor(i / 10)},L${i},D,2026-02-11,ERP,Staff,${posting},${parties}`);
    }
    const file = parse(rows.join('\n'));
    expect(file.transactions).toHaveLength(500);
    expect(file.chunkDigest).toBe('9ef299277c32390807c0fabce9fed98b7514e025f2befa5f0bf0f1be94784aa9');
    expect(file.normalizedDatasetDigest).toBe('09c2e892b506a9ac015d45c74cec9a9a8f94b46dbe65eeb0c56a496e2f849086');
  });

  it('matches the independent System.Text.Json decimal, date and Unicode fixture at the 14.6 limit', () => {
    const file = parse(csv);
    expect(validateLedgerFile(file, context)).toBe(2);
    expect(file.transactions[0]!.lines[0]!.stableLineId).toBe('L2');
    expect(file.transactions[0]!.lines[0]!.originalAmount).toBe('-24.10');
    expect(file.transactions[0]!.documentNumber).toBe('A, "ب" & +');
    // docs/evidence/C09/ledger-digest-reference.ps1
    expect(file.chunkDigest).toBe('dff32a5eafd6b84fae7e176f7b5d44884b9d48b74e60a83dad21f36aea330c3d');
    expect(file.normalizedDatasetDigest).toBe('090668dfb34bc516f43601aaf92e66a94bb5797e534ac76f18f15299d7c5be3b');
    const reordered = parse('\uFEFF' + [header, '', debit, credit].join('\n'));
    expect(reordered.fileSha256).not.toBe(file.fileSha256);
    expect(reordered.normalizedDatasetDigest).toBe(file.normalizedDatasetDigest);
    expect(parse(csv.replace('-24.10', '-24.1')).normalizedDatasetDigest).not.toBe(file.normalizedDatasetDigest);
  });
  it('refuses unsupported files, decoding errors, invalid CSV structure and ambiguous records', () => {
    expect(() => parseLedgerCsv('ledger.xlsx', Buffer.from(csv))).toThrow('CSV file');
    expect(() => parseLedgerCsv('ledger.csv', Uint8Array.of(0xff))).toThrow('UTF-8');
    expect(() => parseLedgerCsv('ledger.csv', new Uint8Array(10_000_001))).toThrow('10,000,000');
    for (const bad of ['', header, csv.replace('Entity', 'entity'), csv.replace('Entity', 'Branch'),
      csv.replace('Branch', 'Mystery'), csv + ',', csv + '"', csv.replace('""ب""', '"ب"'),
      csv.replace('Ann', 'A'.repeat(1001)), csv.replace('Ann', 'A\u0000B'), csv.replace('Ann', '"A\nB"'),
      csv.replace('2024-02-29', '2023-02-29'), csv.replace('2024-01-01', '0000-01-01'),
      csv.replace('true', 'TRUE'), csv.replace('FY24', '2023'), csv.replace('Client', 'client'), csv.replace('qar', 'USD'),
      csv.replace('J1', 'j1'), csv.replace('Ann', 'Hans'), csv.replace('L2', '')])
      expect(() => parse(bad)).toThrow(LedgerRefusal);
  });
  it('rejects truncation, financial inference, inconsistent currency signs and cross-journal netting', () => {
    for (const bad of ['+1', '1e2', '1.0000001', '123456789012345', '"1,200"', 'NaN'])
      expect(() => parse(csv.replace('-24.10', bad))).toThrow('exact decimal');
    for (const bad of [csv.replace('USD', 'U1D'), csv.replace('-24.10', '24.10'), csv.replace('USD', 'QAR'),
      csv.replace('0.00', '1.00'), csv.replace(',0,', ',-1,'), csv.replace('-' + amount, '-1')])
      expect(() => validate(bad)).toThrow('signed functional');
    expect(() => validate(csv.replace('J1', 'J2'))).toThrow('not balanced');
    expect(() => validate(csv.replace('L2', 'l1'))).toThrow('unique');
    expect(() => validate(csv.replaceAll('2024-02-29', '2025-01-01'))).toThrow('inside');
    expect(validate(csv.replaceAll('2024-02-29', '2024-12-31'))).toBe(2);
  });
  it('requires the right open scope, published overlapping chart, active posting accounts and dimensions', () => {
    for (const period of [{ ...context.period, status: 'CLOSED' }, { ...context.period, currency: 'USD' }, { ...context.period, code: 'FY23' }])
      expect(() => validate(csv, { period })).toThrow(LedgerRefusal);
    expect(() => validate(csv, { book: { code: 'B', status: 'ACTIVE' } })).toThrow('book');
    const chart = context.chart!;
    for (const invalid of [null, { ...chart, effectiveFrom: '2025-01-01' }, { ...chart, effectiveTo: '2023-12-31' },
      { ...chart, status: 'DRAFT' }, { ...chart, accounts: [] }, { ...chart, accounts: chart.accounts.map(a => ({ ...a, isPosting: false })) },
      { ...chart, accounts: chart.accounts.map(a => ({ ...a, status: 'INACTIVE' })) }])
      expect(() => validate(csv, { chart: invalid })).toThrow(LedgerRefusal);
    expect(() => validate(csv, { dimensions: [{ type: 'PROJECT', code: 'QA', status: 'ACTIVE' }] })).toThrow('BRANCH');
    expect(() => validate(csv, { dimensions: [{ type: 'BRANCH', code: 'QA', status: 'INACTIVE' }] })).toThrow('BRANCH');
  });
  it('bounds journals and lines before hashing', () => {
    expect(() => parse(header + '\n' + (debit + '\n').repeat(5001))).toThrow('5,000');
    const many = Array.from({ length: 1001 }, (_, i) => debit.replace('J1', 'J' + i));
    expect(() => parse([header, ...many].join('\n'))).toThrow('1,000 journals');
  });
  it('shares the two worker slots with TB uploads and releases them on abort and refusal', async () => {
    const cancel = new AbortController();
    const first = parseLedgerUpload('a.csv', Buffer.from(csv), cancel.signal);
    const second = parseLedgerUpload('b.csv', Buffer.from(csv));
    const third = parsePeriodUpload('c.csv', Buffer.from(csv));
    cancel.abort();
    await expect(third).rejects.toThrow('unavailable');
    await expect(first).rejects.toThrow('unavailable');
    await expect(second).resolves.toEqual(parse(csv));
    await expect(parseLedgerUpload('a.csv', Buffer.from('invalid'))).rejects.toThrow(LedgerRefusal);
    await expect(parseLedgerUpload('a.csv', Buffer.from(csv))).resolves.toEqual(parse(csv));
  });
});

it('separates explicit physical journal metadata from legacy false defaults without changing economic identity', async () => {
  const all = [header + ',IsYearEnd', credit + ',false', debit + ',false'].join('\r\n');
  const legacy = parse(csv), strict = parse(all);
  expect(strict.explicitRiskMetadata).toBe(true);
  expect(legacy.explicitRiskMetadata).toBe(false);
  expect(strict.normalizedDatasetDigest).toBe(legacy.normalizedDatasetDigest);
  expect(strict.fileSha256).not.toBe(legacy.fileSha256);
  expect((await parseLedgerUpload('explicit.csv', Buffer.from(all))).explicitRiskMetadata).toBe(true);
  expect(parse(all.replace(',false', ',   ')).explicitRiskMetadata).toBe(false);
  expect(parse(all.replaceAll(',true,', ',false,').replace(',false,', ',,')).explicitRiskMetadata).toBe(false);
  expect(parse(all.replaceAll(',false', ',true')).explicitRiskMetadata).toBe(true);
  expect(() => parse(all.replace(',false', ',true'))).toThrow('metadata differs');
  expect(() => parse(all.replace(',false', ',0'))).toThrow('use true or false');
});
