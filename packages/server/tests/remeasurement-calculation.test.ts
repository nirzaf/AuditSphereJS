import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { calculateRemeasurement, remeasurementLineDigest } from '../src/modules/fieldwork/remeasurement-calculation.js';
import { UiError } from '../src/platform/ui-errors.js';

const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const asOfDate = '2026-12-31', historicalRateDate = '2025-01-01';
const closing = { reference: ' A & ريال ', snapshotId: id(1), sourceLineId: id(3), isMonetary: true,
  currency: 'usd', foreignAmount: '-1.000003', priorCarrying: '2' };
const historical = { ...closing, reference: 'B', snapshotId: id(2), sourceLineId: id(4), isMonetary: false,
  foreignAmount: '1.000001', historicalRateDate };
const input = { asOfDate, functionalCurrency: 'QAR', policyId: id(8), rateSetId: id(7), items: [historical, closing] };
const rate = { id: id(5), configurationId: id(7), fromCurrency: 'USD', toCurrency: 'QAR',
  rateDate: asOfDate, rateType: 'CLOSING', rate: '0.5' };
const sources = {
  snapshots: new Map([1, 2].map(n => [id(n), 'A'.repeat(64)])),
  lines: new Map([3, 4].map(n => [id(n), { currency: 'USD', digest: 'b'.repeat(64) }])),
  rates: [rate, { ...rate, id: id(6), rateType: 'HISTORICAL', rateDate: historicalRateDate }],
};

test('C14 matches .NET HashInputs with ordinal references, opposite midpoint ties and no historical FX', () => {
  const result = calculateRemeasurement(input, sources);
  assert.equal(result.inputHash, '4bd9e6d8cce9a7ae8e03b2606c55581575fad3357ecd2565838bc3da35986227');
  assert.deepEqual(result.items.map(i => i.RemeasuredAmount), ['-0.500002', '0.500000']);
  assert.equal(result.totalForeignExchangeAdjustment, '-2.500002');
  assert.equal(result.items[1]!.ForeignExchangeAdjustment, '0.000000');
  assert.equal(calculateRemeasurement({ ...input, items: [closing, historical] }, sources).inputHash, result.inputHash);
  assert.notEqual(calculateRemeasurement({ ...input, policyId: id(9) }, sources).inputHash, result.inputHash);
});

test('C14 rejects missing or ambiguous lineage, wrong rates, excess scale and duplicate identities', () => {
  for (const items of [[], [closing, { ...historical, reference: closing.reference.trim() }],
    [closing, { ...historical, sourceLineId: closing.sourceLineId }], [{ ...historical, historicalRateDate: '2027-01-01' }],
    [{ ...closing, foreignAmount: '1.0000001' }], [{ ...closing, priorCarrying: '10000000000000' }],
    [{ ...closing, currency: 'EUR' }], [{ ...closing, snapshotId: id(9) }]]) {
    assert.throws(() => calculateRemeasurement({ ...input, items }, sources), UiError);
  }
  for (const rates of [[rate, rate], [{ ...rate, configurationId: id(9) }], [{ ...rate, rateType: 'AVERAGE' }],
    [{ ...rate, rate: '0' }], [{ ...rate, toCurrency: 'EUR' }], [{ ...rate, rateDate: historicalRateDate }]]) {
    assert.throws(() => calculateRemeasurement({ ...input, items: [closing] }, { ...sources, rates }), UiError);
  }
});

test('C14 preserves the last micro-unit and refuses overflow on product, difference and total', () => {
  const max = { ...closing, foreignAmount: '9999999999999.999999', priorCarrying: '0' };
  const exact = { ...sources, rates: [{ ...rate, rate: '1' }] };
  assert.equal(calculateRemeasurement({ ...input, items: [max] }, exact).totalForeignExchangeAdjustment, max.foreignAmount);
  assert.throws(() => calculateRemeasurement({ ...input, items: [max] },
    { ...sources, rates: [{ ...rate, rate: '1.000001' }] }), UiError);
  assert.throws(() => calculateRemeasurement({ ...input, items: [{ ...max, priorCarrying: '-0.000001' }] }, exact), UiError);
  assert.throws(() => calculateRemeasurement({ ...input, items: [max,
    { ...max, reference: 'B', sourceLineId: id(4), foreignAmount: '0.000001' }] }, exact), UiError);
});

test('C14 binds sealed batch, transaction and fixed-scale GL amounts to the .NET source digest', () => {
  const line = { id: id(3), batchId: id(9), journalId: id(10), stableLineId: ' L-1 ', accountCode: ' 001 ',
    debit: '0', credit: '3.64', originalCurrency: 'usd', originalAmount: '-1.000003', functionalAmount: '-3.64',
    journal: { stableJournalId: 'J&1', postingDate: new Date(asOfDate), batch: { normalizedDatasetDigest: 'C'.repeat(64) } } };
  const hash = remeasurementLineDigest(line);
  assert.equal(hash, 'c88d96aad70a26650f49d4f822c58d5e47a71961e55b063d5275e81993140b15');
  assert.notEqual(remeasurementLineDigest({ ...line, originalAmount: '-1.000002' }), hash);
  assert.notEqual(remeasurementLineDigest({ ...line, journalId: id(11) }), hash);
  assert.notEqual(remeasurementLineDigest({ ...line, journal: { ...line.journal,
    batch: { normalizedDatasetDigest: 'd'.repeat(64) } } }), hash);
});
