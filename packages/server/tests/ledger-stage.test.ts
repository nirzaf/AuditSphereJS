import { expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { GL_COLUMNS, parseLedgerCsv } from '../src/modules/fieldwork/ledger-csv.js';
import { reviewLedgerStream } from '../src/modules/fieldwork/ledger-stage.js';

const context = {
  period: { code: 'FY26', currency: 'QAR', status: 'ACTIVE', startDate: '2026-01-01', endDate: '2026-12-31' },
  book: null, dimensions: [],
  chart: { status: 'APPROVED', effectiveFrom: '2026-01-01', effectiveTo: null,
    accounts: ['001', '003'].map(code => ({ code, status: 'ACTIVE', isPosting: true })) },
};
const expected = { entity: 'HQ', chunks: 2, journals: 2, lines: 4 };

function chunk(number: number, journal: string, id: string, flags = true) {
  const row = 'FY26,HQ,QAR,' + journal + ',';
  const meta = ',D,2026-01-02,ERP,Staff,';
  const suffix = flags ? ',true,false' : '';
  const bytes = Buffer.from([GL_COLUMNS + (flags ? ',IsManual,IsYearEnd' : ''),
    row + id + 'a' + meta + '001,1.000001,0,QAR,1.000001,1.000001' + suffix,
    row + id + 'b' + meta + '003,0,1.000001,QAR,-1.000001,-1.000001' + suffix].join('\n'));
  return { number, bytes, chunkDigest: parseLedgerCsv('part.csv', bytes).chunkDigest };
}
const a = chunk(0, 'J1', 'A'), b = chunk(1, 'J2', 'B');
async function* stream(...parts: typeof a[]) { yield* parts; }

it('binds the ordered stream and counts identical retries once', async () => {
  const review = await reviewLedgerStream(expected, context, stream(a, a, b));
  expect(review.parts).toHaveLength(2);
  expect(review.explicitRiskMetadata).toBe(true);
  expect([review.debit, review.credit]).toEqual(['2.000002', '2.000002']);
  expect(review.normalizedDatasetDigest).toBe(createHash('sha256')
    .update(`gl-import.stream.v2\n0:${a.chunkDigest}\n1:${b.chunkDigest}`).digest('hex'));
  const legacy = await reviewLedgerStream(expected, context, stream(a, chunk(1, 'J2', 'B', false)));
  expect(legacy.explicitRiskMetadata).toBe(false);
});

it('rejects incomplete, inconsistent or duplicate sources without returning a partial ledger', async () => {
  const check = (...parts: typeof a[]) => reviewLedgerStream(expected, context, stream(...parts));
  await expect(check(a)).rejects.toThrow('Incomplete');
  const invalid = Buffer.from(b.bytes.toString().replace('1.000001', '1.0000001'));
  await expect(check(a, { ...b, bytes: invalid })).rejects.toThrow('GL chunk 1: CSV row 2, Debit');
  await expect(check(b, a)).rejects.toThrow('consecutively');
  await expect(check(a, { ...b, chunkDigest: a.chunkDigest })).rejects.toThrow('digest');
  await expect(check(a, { ...a, bytes: Buffer.concat([a.bytes, Buffer.from('\n')]) })).rejects.toThrow('bytes changed');
  await expect(check(a, chunk(1, 'j1', 'B'))).rejects.toThrow('Duplicate journal');
  await expect(check(a, chunk(1, 'J2', 'a'))).rejects.toThrow('Duplicate line');
  await expect(reviewLedgerStream({ ...expected, entity: 'Other' }, context, stream(a, b))).rejects.toThrow('entity');
  await expect(reviewLedgerStream({ ...expected, lines: 3 }, context, stream(a, b))).rejects.toThrow('exceeds');
  await expect(reviewLedgerStream({ ...expected, lines: 500001 }, context, stream(a, b))).rejects.toThrow('counts');
});

it('stops on cancellation between chunks and permits a clean retry', async () => {
  const controller = new AbortController();
  async function* cancelled() { yield a; controller.abort(); yield b; }
  await expect(reviewLedgerStream(expected, context, cancelled(), controller.signal)).rejects.toThrow();
  expect((await reviewLedgerStream(expected, context, stream(a, b))).lines).toBe(4);
});
