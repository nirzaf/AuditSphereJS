import assert from 'node:assert/strict';
import { GL_COLUMNS, parseLedgerCsv } from '../../packages/server/src/modules/fieldwork/ledger-csv.js';
import { reviewLedgerStream } from '../../packages/server/src/modules/fieldwork/ledger-stage.js';

// Synthetic local review only. Never read a tenant file or connect to a database.
const context = {
  period: { code: 'FY26', currency: 'QAR', status: 'ACTIVE', startDate: '2026-01-01', endDate: '2026-12-31' },
  book: null, dimensions: [],
  chart: { status: 'APPROVED', effectiveFrom: '2026-01-01', effectiveTo: null,
    accounts: ['001', '003'].map(code => ({ code, status: 'ACTIVE', isPosting: true })) },
};
const expected = { entity: 'HQ', chunks: 50, journals: 25_000, lines: 250_000 };
async function* source() {
  for (let number = 0; number < expected.chunks; number++) {
    const rows = [GL_COLUMNS + ',IsManual,IsYearEnd'];
    for (let i = number * 5000; i < (number + 1) * 5000; i++) {
      const journal = Math.floor(i / 10);
      const posting = i % 2 ? '001,1.000001,0,QAR,1.000001,1.000001' : '003,0,1.000001,QAR,-1.000001,-1.000001';
      rows.push(`FY26,HQ,QAR,J${journal},L${i},D${journal},2026-12-31,ERP,Staff,${posting},true,false`);
    }
    const bytes = Buffer.from(rows.join('\n'));
    const part = { number, bytes, chunkDigest: parseLedgerCsv('part.csv', bytes).chunkDigest };
    yield part;
    if (number === 24) yield part;
  }
}

const started = performance.now();
const review = await reviewLedgerStream(expected, context, source());
const elapsedMs = Math.ceil(performance.now() - started);
// Independently serialized ordinal journal/line JSON and numbered stream manifest.
assert.equal(review.normalizedDatasetDigest, '185fbc1df87884736abc9a4384e90e09a0d20fe11d4ab614b8a49c621e774036');
assert.equal(review.parts.length, expected.chunks);
assert.equal(review.journals, expected.journals);
assert.equal(review.lines, expected.lines);
assert.equal(review.explicitRiskMetadata, true);
assert.equal(review.debit, '125000.125000');
assert.equal(review.credit, review.debit);
const { parts, ...result } = review;
console.log(JSON.stringify({ ...result, chunks: parts.length, elapsedMs, maxRSSKiB: process.resourceUsage().maxRSS }));
