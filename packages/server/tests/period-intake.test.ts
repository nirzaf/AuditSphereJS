import { reviewIntake } from '../src/modules/fieldwork/period-review.js';
import { describe, expect, it } from 'bun:test';
import { parseIntakeCsv, splitIntake } from '../src/modules/fieldwork/period-intake.js';

const header = 'PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode';
const cash = '2026,A,001,"Cash, bank",1.25,QAR,';
const income = '2026,A,002,Income,-1.25,qar,';
const read = (...rows: string[]) => parseIntakeCsv(Buffer.from([header, ...rows].join('\r\n')));

describe('multi-period trial balance intake', () => {
  it('preserves exact split CSV and matches the .NET BinaryWriter v3 reference digest', () => {
    const first = read(cash, income);
    const other = read(income, cash);
    const period = first.periods[0].parsed!;
    expect(period.canonicalCsv).toBe('Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode\nA,001,"Cash, bank",1.25,QAR,\nA,002,Income,-1.25,qar,\n');
    expect(period.normalizedDatasetDigest).toBe('42d38c55eebb22c35f5d308f80030e33a0c7f2c45dc6d261ffcf68e8ec51e7de');
    expect(other.periods[0].parsed!.normalizedDatasetDigest).toBe(period.normalizedDatasetDigest);
    expect(other.fileSha256).not.toBe(first.fileSha256);
    expect(other.periods[0].parsed!.rawFileSha256Hex).not.toBe(period.rawFileSha256Hex);
    expect(period.netTotal).toBe('0.000000');
  });
  it('[OPS-02] preserves omitted trailing fields, unnamed gaps and quoted cells in split evidence', () => {
    const columns = header.replace('Entity,', 'Entity,,') + ',Notes,Other';
    const sparse = cash.replace('A,', 'A,,').slice(0, -1);
    const parse = (line: string) => parseIntakeCsv(Buffer.from(columns + '\n' + line)).periods[0].parsed;
    const result = parse(sparse);
    expect(result?.canonicalCsv).toBe('Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode,Notes,Other\nA,001,"Cash, bank",1.25,QAR,,,\n');
    expect(result).toEqual(parse(sparse + ',,,'));
  });
  it('[OPS-02] bounds sparse period evidence by UTF-8 bytes and preserves the other period', () => {
    const extra = Array.from({ length: 9880 }, (_, i) => 'Extra' + i);
    const columns = [...header.split(','), ...extra];
    const rows = Array.from({ length: 1000 }, (_, i) => ['FY1', 'A', String(i), '銀行', '0', 'QAR']);
    const size = Buffer.byteLength(columns.slice(1).join(',') + '\n')
      + rows.reduce((n, row) => n + Buffer.byteLength(row.slice(1).join(',') + '\n') + columns.length - row.length, 0);
    columns[columns.length - 1] += 'x'.repeat(10_000_000 - size);
    rows.push(['FY2', 'A', '1', 'Cash', '0', 'QAR']);
    expect(Buffer.byteLength(splitIntake(columns, rows)[0].parsed!.canonicalCsv)).toBe(10_000_000);
    rows[0][3] += 'x';
    const [large, small] = splitIntake(columns, rows);
    expect(large.error).toContain('10 MB');
    expect(small.parsed?.netTotal).toBe('0.000000');
    rows.at(-2)![4] = '1.0000001';
    expect(splitIntake(columns, rows)[0].error).toContain('Row 1000: amount exceeds 6 decimal places');
  });
  it('keeps periods independent, including exact totals beyond binary float precision', () => {
    const result = read(' fy25 ,A,001,Asset,9999999999999.999999,QAR,', cash,
      'FY25,A,002,Liability,-9999999999999.999998,QAR,', income, '2024,A,003,Invalid,1.0000000,QAR,');
    expect(result.periods.map(item => item.periodCode)).toEqual(['2024', '2026', 'FY25']);
    expect(result.periods[0].error).toContain('exceeds 6 decimal places');
    expect(result.periods[1].parsed?.netTotal).toBe('0.000000');
    expect(result.periods[2].parsed?.netTotal).toBe('0.000001');
  });
  it('retains both unsigned sides and rejects negative entries', () => {
    const columns = header.replace('NetClosingBalance', 'Debit,Credit').split(',');
    const results = splitIntake(columns, [
      ['FY1', 'A', '001', 'Asset', '1,234.56', '0.01', 'QAR', 'cash'],
      ['FY2', 'A', '001', 'Asset', '-1', '0', 'QAR', 'cash'],
    ]);
    expect(results[0].parsed?.rows[0]).toMatchObject({ amount: '1234.550000', sourceDebit: '1234.560000', sourceCredit: '0.010000' });
    expect(results[1].error).toContain('nonnegative');
  });
  it('fails closed on ambiguous headers, unlabelled data, bad quoting, and period overflow', () => {
    expect(() => read(' ,A,001,Cash,1,QAR,')).toThrow('period code');
    expect(() => read(cash + ',unlabelled')).toThrow('without a column');
    expect(() => read('"missing')).toThrow('malformed');
    expect(() => splitIntake(['PeriodCode', 'periodcode'], [])).toThrow('unique');
    expect(() => read(...Array.from({ length: 25 }, (_, i) => cash.replace('2026', 'FY' + i)))).toThrow('24 periods');
  });
  it('refuses duplicate accounts, mixed currency, formulas, invalid amounts and storage overflow', () => {
    for (const [line, message] of [
      [cash, 'duplicate'], [income.replace('qar', 'USD'), 'Mixed currencies'], [income.replace('Income', '=A1'), 'formula'],
      [income.replace('-1.25', '1e6'), 'invariant'], [income.replace('-1.25', '10000000000000'), 'storage range'],
    ]) expect(read(cash, line).periods[0].error).toContain(message);
  });
});

describe('multi-period engagement review', () => {
  const scope = { firmId: 'firm', userId: 'actor', generation: '2', engagementId: 'audit', clientId: 'client' };
  const period = { firmId: 'firm', clientId: 'client', id: 'fy26', periodCode: '2026',
    startDate: '2026-01-01', endDate: '2026-12-31', currency: 'QAR', basis: 'ACCRUAL', status: 'OPEN' };
  const file = read(cash, income);
  const existing = { ...scope, periodId: period.id, rawFileSha256Hex: file.periods[0].parsed!.rawFileSha256Hex,
    datasetId: 'import-42', importState: 'IMPORTED', validationStatus: 'PENDING', operationId: 'op', operationState: 'Queued' };
  it('matches the independent System.Text.Json review with escaped text and a 64-bit epoch', () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const principal = { firmId: id(1), userId: id(2), generation: '9007199254740993', engagementId: id(3), clientId: id(4) };
    const metadata = { ...period, firmId: principal.firmId, clientId: principal.clientId, id: id(5), basis: 'ACCRUAL & دفاتر' };
    const review = reviewIntake(principal, file, [metadata], []);
    expect(file.fileSha256).toBe('282802a60fa8830431b70534bcf9a57d36323378f4ea790b0941bc6a28df06f1');
    expect(review.periods[0].periodRevision).toBe('49f57847460d44b4a0a2f548eb06cb0c3167021e36f4212481a65c340d703e33');
    expect(review.revision).toBe('58a36d9524be0e64849b8a9a2fe077f72f646760bafea017e3b45140f0ad7150');
    for (const generation of ['-1', '0.1', '1e2', '9223372036854775808'])
      expect(() => reviewIntake({ ...principal, generation }, file, [metadata], [])).toThrow('Invalid session generation');
  });
  it('binds assent to scope, bytes and period metadata while reconciling validation progress', () => {
    const initial = reviewIntake(scope, file, [period], []);
    expect(initial.canImport).toBe(true);
    const after = reviewIntake(scope, file, [period], [existing]);
    expect(after.revision).toBe(initial.revision);
    expect(after.periods[0].operationId).toBe('op');
    expect(reviewIntake(scope, file, [period], [{ ...existing, operationState: 'Completed' }]).revision).toBe(initial.revision);
    for (const changed of [{ ...scope, generation: '3' }, { ...scope, userId: 'someone' }, { ...scope, engagementId: 'other' }])
      expect(reviewIntake(changed, file, [period], []).revision).not.toBe(initial.revision);
    expect(reviewIntake(scope, read(income, cash), [period], []).revision).not.toBe(initial.revision);
    expect(reviewIntake(scope, file, [{ ...period, currency: 'USD' }], []).revision).not.toBe(initial.revision);
    expect(reviewIntake(scope, file, [period], [{ ...existing, firmId: 'other' }]).periods[0].datasetId).toBeNull();
    expect(reviewIntake(scope, file, [period], [{ ...existing, rawFileSha256Hex: 'other' }]).periods[0].datasetId).toBeNull();
  });
  it('[AC-13] requires every period to be in scope, open, single entity, currency matched and exactly balanced', () => {
    for (const invalid of [{ clientId: 'other' }, { firmId: 'other' }, { currency: 'USD' }, { status: 'CLOSED' }])
      expect(reviewIntake(scope, file, [{ ...period, ...invalid }], []).canImport).toBe(false);
    const review = reviewIntake(scope, read(cash, income, cash.replace('2026', '2025')), [period], []);
    expect(review.canImport).toBe(false);
    expect(review.periods[1].error).toBeNull();
    expect(reviewIntake(scope, read(cash, income.replace(',A,', ',B,')), [period], []).canImport).toBe(false);
    expect(reviewIntake(scope, read(cash, income.replace('1.25', '1.250001')), [period], []).periods[0].error).toContain('-0.000001');
    expect(() => reviewIntake(scope, file, [period, period], [])).toThrow('unique');
    expect(() => reviewIntake(scope, file, [period], [existing, existing])).toThrow('Duplicate');
  });
});

it('[OPS-02] preserves v3 UTF-8 length prefixes across 127 and 128 bytes', () => {
  const file = read('2026,A,001,' + 'é'.repeat(63) + 'x,1,QAR,', '2026,A,002,' + 'é'.repeat(64) + ',-1,QAR,');
  expect(file.periods[0].parsed?.normalizedDatasetDigest).toBe('0644420d6d7f76e33eb28eccb2a3176dd9763a4d030a2e5df09c311488ce39f3');
});

it('[OPS-02] keeps caller-owned workbook rows intact and isolates overflowing CSV periods', () => {
  const columns = ['Entity', '', 'PeriodCode', 'AccountCode', 'AccountName', 'NetClosingBalance', 'Currency', 'MappingCode'];
  const row = ['HQ', '', '2025', '1', 'Cash', '0', 'QAR'];
  const original = row.slice();
  const expected = splitIntake(columns, [row]);
  expect(row).toEqual(original);
  const csv = columns.join(',') + '\n' + 'HQ,,2026,1,Cash,0,QAR\n'.repeat(20_002) + row.join(',');
  const result = parseIntakeCsv(Buffer.from(csv)).periods;
  expect(result[0]).toEqual(expected[0]);
  expect(result[1].error).toContain('20,000-row');
  expect(() => parseIntakeCsv(Buffer.from(csv + '\nHQ,X,2026,1,Cash,0,QAR'))).toThrow('without a column name');
});
