import { compatibleBooks } from '../src/modules/reporting/package-comparative.js';
import { renderPackageText } from '../src/modules/reporting/package-text.js';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { calculateStatement } from '../src/modules/reporting/package-calculation.js';
import { packageRequestHash, readPackageRequest } from '../src/modules/reporting/package-request.js';
import { UiError } from '../src/platform/ui-errors.js';

const request = {
  mappingVersionId: '11111111-1111-4111-8111-111111111111', adjustmentPlanId: '22222222-2222-4222-8222-222222222222',
  framework: 'IFRS', periodStart: '2025-01-01', periodEnd: '2025-12-31', templateVersion: 'template-v1',
};
const movement = { section: 'OPERATING', description: 'Receipts', amount: '10', movementDate: request.periodEnd,
  sourceReferences: ['bank', 'advice'], activityCode: 'receipt', classificationRationale: 'Operations', isNonCash: false };
const equity = { lineCode: 'capital', description: 'Capital', openingAmount: '10', profitOrLossAmount: '0',
  ociAmount: '0', capitalMovementAmount: '0', dividendsAmount: '0', closingAmount: '8', evidenceReference: 'register' };
const schedules = {
  cashBeginning: '0.000001', cashEnding: '10.000001', cashAccountCodes: ['001'],
  openingCashEvidenceReferences: ['prior'], closingCashEvidenceReferences: ['bank'],
  cashFlowLines: [movement], disclosures: [{ code: 'D1', response: 'Included', notApplicable: false }],
};
const full = {
  ...schedules, cashBeginning: '0', fxCashEffects: [{ currencyPair: 'USD/QAR', amount: '0.000001', evidenceReference: 'rates' }],
  fxCashAssessment: { state: 'EFFECTS_RECORDED', evidenceReference: 'rates', rationale: 'Revaluation' },
  cashFlowLines: [{ ...movement, description: 'QAR + "نقد" & <bank>', calculationRole: 'OPERATING_BALANCE_MOVEMENT' }],
  equityLines: [equity, { ...equity, lineCode: 'reserve', description: 'Reserve', openingAmount: '0', closingAmount: '2' }],
  equityTransfers: [{ transferReference: 'T1', sourceLineCode: 'capital', destinationLineCode: 'reserve', amount: '2', evidenceReference: 'minutes' }],
  noteLines: [{ noteCode: 'N1', faceDestinationCode: 'cash', amount: '5', evidenceReference: 'bank' }],
};
const source = {
  periodId: '33333333-3333-4333-8333-333333333333', bookId: null, version: 2, taxonomy: 'tax-v1', currency: 'QAR', basis: 'Accrual',
  resultHash: createHash('sha256').update('001|10.000001\n002|-10.000001').digest('hex'),
  balances: [{ accountCode: '001', amount: '10.000001' }, { accountCode: '002', amount: '-10.000001' }],
  lines: [
    { sourceAccountCode: '001', destinationCode: 'CASH', statementSection: 'ASSETS', amount: '5', fraction: '0.5', roundingResidual: '0', currency: 'QAR' },
    { sourceAccountCode: '001', destinationCode: 'FUND', statementSection: 'ASSETS', amount: '5.000001', fraction: '0.5', roundingResidual: '0.000001', currency: 'QAR' },
    { sourceAccountCode: '002', destinationCode: 'CAP', statementSection: 'EQUITY', amount: '-10.000001', fraction: '1', roundingResidual: '0', currency: 'QAR' },
  ],
};

const parse = (supplementaryInformation?: unknown) => readPackageRequest({ ...request, supplementaryInformation });
const calculate = (value?: unknown) => calculateStatement(parse(value), source);

test('C10 matches .NET 11 package digests with a half-even residual and legacy or classified schedules', () => {
  const bare = calculate();
  assert.equal(bare.calculationHash, '322f2837024ffa07744d2339572d47610ec0bd9cc7179d30eea147adb67e606b');
  assert.equal(bare.supplementaryHash, null);
  assert.equal(bare.validations.find(v => v.code === 'CASH_FLOW_RECONCILED')?.passed, false);
  const legacy = calculate(schedules);
  assert.equal(legacy.supplementaryHash, '167180faaabd28c5a6820b6e687d25d68e6010c62cb12257ea28eb989350557f');
  assert.equal(legacy.calculationHash, '9ff8b0b6b0bed3553d4256f9bbd9ad52bcd15147847bd35e0095b17a6e6caf98');
  const current = calculate(full);
  assert.equal(current.supplementaryHash, 'e5bba0c8df329911223887cec90471dd66cd306431d20c87f7ec2d06cb09b4d4');
  assert.equal(current.calculationHash, '7a64484f95f19b1417d0eea63ffb480008ba69ea71c1d7ee658ac484bcb99eb7');
  assert.deepEqual(current.statementTotals, [{ section: 'ASSETS', amount: '10.000001' }, { section: 'EQUITY', amount: '-10.000001' }]);
  assert.equal(current.validations.find(v => v.code === 'EQUITY_PROFIT')?.passed, true);
});

test('C10 request identity covers provenance omitted from the compatible calculation digest', () => {
  const original = parse(full);
  for (const changed of [
    { ...full, fxCashAssessment: { ...full.fxCashAssessment, rationale: 'Revised assessment' } },
    { ...full, cashFlowLines: [{ ...full.cashFlowLines[0], sourceAllocations: [{ generalLedgerLineId: source.periodId, signedAmount: '-10' }] }] },
  ]) {
    assert.equal(calculate(changed).calculationHash, calculate(full).calculationHash);
    assert.notEqual(packageRequestHash(parse(changed)), packageRequestHash(original));
  }
});

test('C10 classified add-backs affect cash while noncash investing disclosures do not', () => {
  const addback = { ...movement, isNonCash: true, calculationRole: 'NONCASH_PROFIT_ADJUSTMENT' };
  const disclosure = { ...movement, isNonCash: true, section: 'INVESTING', calculationRole: 'NONCASH_INVESTING_FINANCING_DISCLOSURE' };
  calculate({ ...schedules, cashFlowLines: [addback, disclosure] });
  assert.throws(() => parse({ ...schedules, cashFlowLines: [disclosure] }), UiError);
  assert.throws(() => parse({ ...schedules, cashFlowLines: [movement, disclosure] }), UiError);
  assert.throws(() => parse({ ...schedules, cashFlowLines: [{ ...addback, isNonCash: false }] }), UiError);
});

test('C10 rejects invalid precision, stale dates, overdraw, ambiguous evidence and failed cross-casts', () => {
  for (const invalid of [
    { amount: 10 }, { amount: '10.0000001' }, { movementDate: '2024-12-31' }, { sourceReferences: ['a', ' a'] },
    ...['10', '-10.000001', '0'].map(signedAmount => ({ sourceAllocations: [{ generalLedgerLineId: source.periodId, signedAmount }] })),
  ]) assert.throws(() => parse({ ...schedules, cashFlowLines: [{ ...movement, ...invalid }] }), UiError);
  for (const invalid of [
    { cashAccountCodes: ['002'] }, { closingCashEvidenceReferences: [] }, { cashEnding: '10' },
    { noteLines: [{ ...full.noteLines[0], amount: '5.000001' }] }, { equityTransfers: [] },
    { disclosures: [{ code: 'NA', response: '', notApplicable: true }] },
    { fxCashAssessment: { ...full.fxCashAssessment, state: 'ASSESSED_ZERO' } },
  ]) assert.throws(() => calculate({ ...full, ...invalid }), UiError);
  assert.throws(() => calculateStatement(parse(), { ...source, resultHash: '0'.repeat(64) }), UiError);
  assert.throws(() => calculateStatement(parse(), { ...source, lines: source.lines.map(l => ({ ...l, amount: '0' })) }), UiError);
});

test('C10 matches the .NET 11 Linux text artifact including equity transfers, residuals and UTF-8 evidence', () => {
  const id = (i: number) => '00000000-0000-4000-8000-00000000000' + i;
  const input = { ...calculate(full), request: parse(full), id: id(1), firmId: id(2), clientId: id(3), engagementId: id(4),
    snapshotId: id(5), movementIds: [id(6)], taxonomy: source.taxonomy, currency: source.currency, lines: [...source.lines].reverse(),
    validations: [{ code: 'Z', passed: false, detail: 'Check' }, { code: 'A', passed: true, detail: 'Balanced' }] };
  const artifact = renderPackageText(input);
  assert.equal(artifact.byteCount, 2115);
  assert.equal(artifact.artifactSha256Hex, '5f7c4ffdb8f1bd5887cc59a632af6a7b35a733eb180e5ef3b800aaa789d4a346');
  assert.deepEqual(renderPackageText({ ...input, lines: source.lines, validations: [...input.validations].reverse() }), artifact);
  assert.throws(() => renderPackageText({ ...input, movementIds: [] }), UiError);
  assert.throws(() => renderPackageText({ ...input, supplementaryHash: null }), UiError);
  assert.throws(() => renderPackageText({ ...input, currency: 'USD', request: parse(), supplementaryHash: null, movementIds: [] }), UiError);
  const bare = renderPackageText({ ...input, calculationHash: calculate().calculationHash, supplementaryHash: null, request: parse(), movementIds: [] });
  assert.equal(bare.artifactSha256Hex, 'c913e3ec09b5c252ae95c37eea552898dc09f17ae591c73a8a3a522cc0e66f11');
  assert.doesNotMatch(bare.renderedText, /Equity Hash:|CASH FLOW RECONCILIATION|--- DISCLOSURES ---/);
  assert.match(bare.renderedText, /Status: REVIEW_REQUIRED/);
});

test('Comparative validation requires the exact populated source and binds cross-engagement hashes', () => {
  const id = '44444444-4444-4444-8444-444444444444';
  const input = parse({ ...full, comparative: { packageId: id, basis: 'AS_REPORTED', evidenceReference: 'Approved' } });
  assert.throws(() => calculateStatement(input, source), UiError);
  assert.throws(() => calculateStatement(input, source, { id: source.periodId, populated: true }), UiError);
  const empty = calculateStatement(input, source, { id, populated: false });
  assert.equal(empty.validations.find(v => v.code === 'COMPARATIVE_CONSISTENCY')?.passed, false);
  const local = calculateStatement(input, source, { id, populated: true });
  const cross = (digit: string) => calculateStatement(input, source, { id, populated: true,
    binding: { revision: 1, calculationHash: digit.repeat(64) } });
  assert.notEqual(cross('a').supplementaryHash, local.supplementaryHash);
  assert.notEqual(cross('b').calculationHash, cross('a').calculationHash);
});

test('Sibling engagement comparatives need linked periods, matching books and the same taxonomy', () => {
  const mapping = (year: number) => ({ taxonomy: { name: 'IFRS' }, decision: { dataset: {
    period: { id: String(year), priorPeriodId: String(year - 1), startDate: new Date(year + '-01-01'),
      endDate: new Date(year + '-12-31'), currency: 'QAR', basis: 'Accrual' },
    book: { periodId: String(year), code: 'Primary', currency: 'QAR', basis: 'ACCRUAL' },
  } } });
  const current = mapping(2026);
  const matches = (prior: ReturnType<typeof mapping>) => compatibleBooks(current, prior, '2025-01-01', '2025-12-31', 'QAR');
  const prior = mapping(2025);
  prior.decision.dataset.book.code = 'PRIMARY';
  assert.ok(matches(prior));
  for (const field of ['code', 'basis', 'currency', 'periodId'] as const) {
    const other = mapping(2025);
    other.decision.dataset.book[field] = 'different';
    assert.equal(matches(other), false);
  }
  prior.taxonomy.name = 'Other';
  assert.equal(matches(prior), false);
  current.decision.dataset.period.priorPeriodId = '2024';
  assert.equal(matches(mapping(2025)), false);
});
