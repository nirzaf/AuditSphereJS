import { createHash } from 'node:crypto';
import { expect, it } from 'bun:test';
import { AuditScheduleCsvError, discoverAuditScheduleHeaders, parseAuditScheduleCsv } from '../src/modules/fieldwork/audit-schedule-csv.js';

const columns = { accountCode: 'Acct', description: 'Label', signedAmount: 'Amount', currency: 'CCY', postingDate: 'Posting' };
const header = 'Posting,Amount," Acct ",Label,CCY,Comment';
const first = '2028-02-29,"+0001.2300"," A1 ","Widgets, ""large""",QAR,""';
const second = ',-1.230000,A2," Spare ",QAR,"  kept  "';
const encode = (text: string) => new TextEncoder().encode(text);
const parse = (text: string) => parseAuditScheduleCsv('listing.CSV', encode(text), { columns, currency: 'QAR' });

it('keeps the original file hash, header/cell order and decimal text apart from exact normalized amounts', () => {
  const original = '\uFEFF' + [header, first, second].join('\r\n') + '\r\n';
  const p = parse(original);
  const hash = createHash('sha256').update(encode(original)).digest('hex');
  expect(p.sourceSha256).toBe(hash);
  expect(p.originalHeaders).toEqual(['Posting', 'Amount', ' Acct ', 'Label', 'CCY', 'Comment']);
  expect(p.rows.map(r => [r.sourceLineNumber, r.stableRowId, r.originalCells])).toEqual([
    [2, 'technical:sha256:' + hash + ':record:2', ['2028-02-29', '+0001.2300', ' A1 ', 'Widgets, "large"', 'QAR', '']],
    [3, 'technical:sha256:' + hash + ':record:3', ['', '-1.230000', 'A2', ' Spare ', 'QAR', '  kept  ']],
  ]);
  expect(p.rows.map(r => [r.accountCode, r.description, r.signedAmount.toString(), r.postingDate])).toEqual([
    ['A1', 'Widgets, "large"', '1.230000', '2028-02-29'], ['A2', 'Spare', '-1.230000', null],
  ]);
  expect(p.signedTotal.toString()).toBe('0.000000');
  const lf = parse([header, first, second].join('\n'));
  expect(lf.rows.map(r => r.originalCells)).toEqual(p.rows.map(r => r.originalCells));
  expect(lf.sourceSha256).not.toBe(hash);
});

it('rejects ambiguous rows and guessed mappings rather than changing original evidence', () => {
  for (const invalid of [
    [header, '', first].join('\n'),
    [header, first, ''].join('\n') + '\n',
    [header, first.replace('large', 'large\nbox')].join('\n'),
    [header.replace('Comment', 'Acct'), first].join('\n'),
    [header, first.replace('1.2300', '1.2300001')].join('\n'),
    [header, first.replace('2028-02-29', '2027-02-29')].join('\n'),
    [header, first.replace('QAR', 'USD')].join('\n'),
    [header, first.slice(0, -3)].join('\n'),
    [header, first.replace('1.2300', '10000000000000.2300')].join('\n'),
    [header, ...Array(2).fill(first.replace('+0001.2300', '6000000000000.00'))].join('\n'),
    [header, first.slice(0, -1) + 'b'.repeat(20_001) + '"'].join('\n'),
  ]) expect(() => parse(invalid)).toThrow(AuditScheduleCsvError);
  expect(() => parseAuditScheduleCsv('x.csv', encode([header, first].join('\n')), {
    currency: 'QAR', columns: { ...columns, accountCode: 'acct' },
  })).toThrow(AuditScheduleCsvError);
});

it('previews exact-case header choices only after checking every physical row, without guessing the map', () => {
  const discover = (text: string) => discoverAuditScheduleHeaders('Preview.CsV', encode(text));
  expect(discover([header, first, second].join('\r'))).toEqual(['Posting', 'Amount', 'Acct', 'Label', 'CCY', 'Comment']);
  // A valid lexical listing can still be unusable for accounting. Discovery is not approval.
  const badAmount = [header, first.replace('+0001.2300', 'not numeric')].join('\n');
  expect(discover(badAmount)).toHaveLength(6);
  expect(() => parse(badAmount)).toThrow(AuditScheduleCsvError);
  expect(() => discover([header, first, 'incomplete,final,row'].join('\n'))).toThrow(AuditScheduleCsvError);
  expect(() => discover(header)).toThrow(AuditScheduleCsvError);
  expect(() => discover(Array.from({ length: 257 }, (_, i) => 'C' + i).join(',') + '\n' + first)).toThrow(AuditScheduleCsvError);
  expect(() => discoverAuditScheduleHeaders('bad.csv', Uint8Array.of(0xff))).toThrow(AuditScheduleCsvError);
});

it('keeps an explicit source identity distinct from its normalized amount and rejects duplicate identities', () => {
  const options = { currency: 'QAR', columns: { ...columns, stableRowId: 'Ticket' } };
  const load = (rows: string[]) => parseAuditScheduleCsv('tickets.csv', encode([header + ',Ticket', ...rows].join('\n')), options);
  const a = first.replace('+0001.2300', '9999999999999.999999') + ', ABC-007 ';
  const b = second.replace('-1.230000', '-9999999999999.999999') + ',ABC-008';
  const result = load([a, b]);
  expect(result.rows.map(x => x.stableRowId)).toEqual(['ABC-007', 'ABC-008']);
  expect(result.rows[0]?.originalCells.at(-1)).toBe(' ABC-007 ');
  expect(result.signedTotal.toString()).toBe('0.000000');
  expect(() => load([a, b.replace('ABC-008', 'ABC-007')])).toThrow(AuditScheduleCsvError);
});
