import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { statementManifest } from '../src/modules/reporting/statement-manifest.js';

const id = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
function sample(stage: number): Parameters<typeof statementManifest>[0] {
  const movement = { section: 'OPERATING' as const, description: 'نقد', amount: '2', isNonCash: false,
    activityCode: 'SALE', calculationRole: stage >= 1 ? 'OPERATING_BALANCE_MOVEMENT' as const : null };
  return { id: id(1), clientId: id(2), engagementId: id(3), periodId: id(4), bookId: id(5), actorId: id(11),
    batchId: id(10), firmId: id(16), createdAt: new Date('2026-01-01T10:11:12.300Z'), currency: 'QAR',
    periodStart: '2025-01-01', periodEnd: '2025-12-31', supplementaryHash: 'a'.repeat(64),
    sources: { notes: [], disclosures: [], equity: [id(13)], transfers: stage >= 2 ? [id(14)] : [],
      allocations: [[id(7)]], noteHash: 'd'.repeat(64) },
    cash: { cashFlow: [{ ...movement, id: id(6) }], movements: [{ links: [{ generalLedgerLineId: id(8),
      transactionId: id(9), sourceLineHash: 'b'.repeat(64), signedAmount: '-2' }] }],
      evidence: { effectIds: [id(12)], assessmentId: stage >= 4 ? id(15) : null,
        effectDigest: stage >= 4 ? 'c'.repeat(64) : null } },
    schedules: { cashBeginning: '1', cashEnding: '3', cashAccountCodes: ['001'], openingCashEvidenceReferences: ['A'],
      closingCashEvidenceReferences: ['B'], disclosures: [], cashFlowLines: [{ ...movement, movementDate: '2025-02-01',
        classificationRationale: 'Cash+', sourceReferences: ['b', 'a'], sourceAllocations: [{ generalLedgerLineId: id(8), signedAmount: '-2' }] }],
      equityLines: [{ lineCode: 'cap', description: 'Capital', openingAmount: '5', profitOrLossAmount: '0',
        ociAmount: '0', capitalMovementAmount: '0', dividendsAmount: '0', closingAmount: '4', evidenceReference: 'E' }],
      equityTransfers: stage >= 2 ? [{ transferReference: 't', sourceLineCode: 'cap', destinationLineCode: 'res',
        amount: '1', evidenceReference: 'R' }] : [],
      fxCashEffects: [{ currencyPair: 'usd/qar', amount: '0.000001', evidenceReference: 'F' }],
      fxCashAssessment: stage >= 4 ? { state: 'EFFECTS_RECORDED', evidenceReference: 'X', rationale: 'FX' } : null },
    reviews: stage >= 3 ? Array.from({ length: 51 }, (_, i) => ({ id: id(151 - i), decision: 'RETURNED',
      actorId: id(17), reason: 'Check', utc: '2026-01-01T10:11:12.' + (300051 - i) })) : [] };
}

// Compiled FinancialStatementService.ComputePresentationSourceManifestHash, progressively adding each segment.
const expected = [
  '905fb39008d10a8f145abba07d6fef55641e3903d4016206483ec4a189b730da',
  '510aa42d49134d44f67fc44bece6554c35ff0ff5dbb81b58eb41b981cafadfc5',
  '17b4dadb1984d8d227b55c90bc078ff026a2b67910a6dc517b594c53a8bd270b',
  '4563780600774c026e7ce9baf899a4b609893f126e973bf264657842ddaf6037',
  'f610925ed8e8d6987b211d730f71a04893f031645b33dc45607903f248e87f13',
];
for (const [index, name] of ['base', 'role', 'transfer', 'review history', 'FX assessment'].entries())
  test('compiled statement source hash through ' + name, () => assert.equal(statementManifest(sample(index)), expected[index]));

test('the oldest decision and sub-millisecond differences remain material regardless of retrieval order', () => {
  const input = sample(4);
  input.reviews.reverse();
  assert.equal(statementManifest(input), expected[4]);
  input.reviews[0]!.utc = '2026-01-01T10:11:12.300000';
  assert.notEqual(statementManifest(input), expected[4]);
  input.reviews.shift();
  assert.notEqual(statementManifest(input), expected[4]);
});

test('missing or inconsistent source records fail closed', () => {
  const input = sample(4);
  assert.throws(() => statementManifest({ ...input, batchId: null }));
  input.reviews[0]!.utc = 'invalid';
  assert.throws(() => statementManifest(input));
  const other = sample(4);
  other.cash.movements[0]!.links = [];
  assert.throws(() => statementManifest(other));
});

test('combined package manifest matches compiled .NET 11 with reversed input order', () => {
  const current = sample(4);
  const prior: typeof current = { ...sample(0), id: id(200), engagementId: id(201), periodId: id(202), bookId: id(203),
    periodStart: '2024-01-01', periodEnd: '2024-12-31', supplementaryHash: null, batchId: null, schedules: null,
    sources: { notes: [], disclosures: [], allocations: [], equity: [], transfers: [], noteHash: 'd'.repeat(64) },
    cash: { cashFlow: [], movements: [], evidence: { effectIds: [], assessmentId: null, effectDigest: null } } };
  assert.throws(() => statementManifest(current, prior));
  current.schedules!.comparative = { packageId: prior.id, basis: 'Audited', evidenceReference: 'Signed' };
  assert.throws(() => statementManifest(current));
  const hash = statementManifest(current, prior);
  assert.equal(hash, '4d766196ca187777fabf9c6000443e2cd9ab7fea1722290280c4ea0cb9f7242f');
  assert.notEqual(statementManifest(current, { ...prior, bookId: null }), hash);
  assert.throws(() => statementManifest(current, { ...prior, clientId: id(777) }));
});
