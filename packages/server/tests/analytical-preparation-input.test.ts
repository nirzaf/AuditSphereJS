import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { analyticalPreparationDate, analyticalPreparationRequestHash, decodeAnalyticalPreparation, projectAnalyticalPreparation }
  from '../src/modules/fieldwork/analytical-preparation-input.js';

const guid = (n: number) => '10000000-0000-0000-0000-' + String(n).padStart(12, '0');
const scope = { clientId: guid(1), engagementId: guid(2), currency: 'QAR' };
const fields = { periodId: guid(3), comparisonPeriodId: guid(4), area: ' test area ', measure: ' Synthetic measure ',
  currentAmount: '9999999999999.999999', priorAmount: '-9999999999999.999999', budgetAmount: '0002.10',
  denominatorBasis: 'Absolute prior', formulaVersion: 'v1', explanation: ' Synthetic evidence ', seasonalityExplanation: ' Example season ' };
const command = { requestId: guid(5), reviewBasis: 'a'.repeat(64), fields,
  reason: 'Review fictional data', evidenceReference: 'Synthetic schedule', reviewed: false };
const from = (overrides: Partial<typeof fields> = {}) =>
  projectAnalyticalPreparation(scope, decodeAnalyticalPreparation({ ...command, fields: { ...fields, ...overrides } }, 'preview').fields);

test('applies exact comparison and emits ordered retained inspection snapshot with decimal tokens', () => {
  const result = from();
  expect(result).toMatchObject({ currentAmount: fields.currentAmount, priorAmount: fields.priorAmount,
    budgetAmount: '2.100000', ratio: '2.000000', area: 'TEST AREA', status: 'DRAFT', reviewedByUserId: null,
    reviewedAt: null, reviewConclusion: '', movementFlags: 'NEGATIVE_BALANCE,SEASONAL_MOVEMENT' });
  expect(result.inputSnapshotJson).toBe('{"ClientId":"' + guid(1) + '","EngagementId":"' + guid(2) +
    '","PeriodId":"' + guid(3) + '","ComparisonPeriodId":"' + guid(4) +
    '","Area":"TEST AREA","Measure":"Synthetic measure","CurrentAmount":9999999999999.999999,"PriorAmount":-9999999999999.999999,' +
    '"BudgetAmount":2.10,"Currency":"QAR","DenominatorBasis":"Absolute prior","FormulaVersion":"v1",' +
    '"MovementFlags":["NEGATIVE_BALANCE","SEASONAL_MOVEMENT"],"SeasonalityExplanation":"Example season","Explanation":"Synthetic evidence"}');
  expect(result.inputHash).toBe(createHash('sha256').update(result.inputSnapshotJson).digest('hex'));
});
test('no denominator is retained explicitly; six-place ties round to even, overflow refuses rather than rounding input', () => {
  expect(from({ priorAmount: '0', budgetAmount: '', seasonalityExplanation: '', currentAmount: '0' }))
    .toMatchObject({ ratio: null, status: 'INSUFFICIENT_DATA', budgetAmount: null, movementFlags: 'NONE' });
  expect(from({ currentAmount: '2.000001', priorAmount: '2' }).ratio).toBe('0.000000');
  expect(from({ currentAmount: '2.000003', priorAmount: '2' }).ratio).toBe('0.000002');
  expect(from({ currentAmount: '1.999997', priorAmount: '2' }).ratio).toBe('-0.000002');
  expect(() => from({ priorAmount: '0.000001' })).toThrow('monetary precision');
  expect(() => from({ currentAmount: '10000000000000' })).toThrow();
  expect(() => from({ currentAmount: '0.1234567' })).toThrow();
  expect(() => from({ currentAmount: '1e3' })).toThrow();
});
test('a review without a comment or without a reference to its evidence is refused', () => {
  for (const missing of [{ evidenceReference: ' ' }, { reason: '' }, { fields: { ...fields, explanation: '  ' } }])
    expect(() => projectAnalyticalPreparation(scope, decodeAnalyticalPreparation({ ...command, ...missing }, 'preview').fields)).toThrow();
});
test('binds exact raw source fields and epoch but not assent; conflicting UI duplicate fields refuse', () => {
  const duplicated = { ...fields, reason: ' Review fictional data ', evidenceReference: command.evidenceReference };
  const a = decodeAnalyticalPreparation({ ...command, fields: duplicated }, 'preview');
  const b = decodeAnalyticalPreparation({ ...command, reviewed: true }, 'execute');
  const actor = { firmId: guid(6), userId: guid(7), sessionEpoch: 9007199254740993n };
  const h = analyticalPreparationRequestHash(actor, scope.engagementId, a);
  expect(h).toBe(analyticalPreparationRequestHash(actor, scope.engagementId, b));
  expect(h).not.toBe(analyticalPreparationRequestHash({ ...actor, sessionEpoch: actor.sessionEpoch + 1n }, scope.engagementId, a));
  expect(h).not.toBe(analyticalPreparationRequestHash(actor, scope.engagementId,
    decodeAnalyticalPreparation({ ...command, fields: { ...fields, budgetAmount: '2.10' } }, 'preview')));
  expect(() => decodeAnalyticalPreparation({ ...command, fields: { ...duplicated, reason: 'Changed' } }, 'preview')).toThrow();
  expect(() => decodeAnalyticalPreparation(command, 'execute')).toThrow();
  expect(() => decodeAnalyticalPreparation({ ...command, reason: ' ' }, 'preview')).toThrow();
  expect(() => decodeAnalyticalPreparation({ ...command, fields: { ...fields, currentAmount: 2 } }, 'preview')).toThrow();
  expect(analyticalPreparationDate('2024-02-29')).toBe('2024-02-29');
  expect(() => analyticalPreparationDate('2023-02-29')).toThrow();
});
