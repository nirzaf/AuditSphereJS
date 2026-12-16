import { expect, test } from 'bun:test';
import { analyzeJournalRisk, decodeJournalRiskAnalysis, decodeJournalRiskFlag } from '../src/modules/fieldwork/journal-risk-analysis.js';

const guid = (n: number) => '10000000-0000-0000-0000-' + String(n).padStart(12, '0');
const body = { clientId: guid(1), importBatchId: guid(2), yearEnd: '2024-02-29', highValueThreshold: '10.000001' };
const period = { startDate: '2024-01-01', endDate: '2024-12-31' };
const row = { transactionId: guid(3), stableJournalId: 'Synthetic-001', postingDate: '2024-03-05',
  isManual: true, isYearEnd: false, sourceUser: ' ', sourceSystem: 'Fictional ERP', reversalReference: 'Synthetic reversal',
  debitTotal: '10.000001' };

test('exact rule order and one distinct candidate per condition for the trusted debit total', () => {
  const rows = analyzeJournalRisk(decodeJournalRiskAnalysis(body), [row], period);
  expect(rows.map(x => [x.ruleCode, x.score])).toEqual([
    ['MANUAL_ENTRY', '70'], ['YEAR_END_ENTRY', '60'], ['HIGH_VALUE_ENTRY', '80'],
    ['REVERSAL_ENTRY', '50'], ['MISSING_SOURCE_ORIGIN', '90'],
  ]);
  expect(rows.every(x => x.criteriaVersion === 'journal-risk.v1' && x.transactionId === row.transactionId &&
    !x.sourceOriginAvailable && x.absoluteAmount === '10.000001')).toBe(true);
  expect(rows[2]?.reason).toContain('debit amount 10.00');
  expect(rows[2]?.reason).toContain('not a fraud conclusion');
});
test('compares exact current debit and inclusive calendar distance, never invents origin or date', () => {
  const known = { ...row, isManual: false, sourceUser: 'Fictional reader', reversalReference: null };
  expect(analyzeJournalRisk(decodeJournalRiskAnalysis(body), [{ ...known, postingDate: '2024-03-06', debitTotal: '10.000000' }], period)).toEqual([]);
  expect(analyzeJournalRisk(decodeJournalRiskAnalysis({ ...body, yearEndWindowDays: 0 }),
    [{ ...known, isYearEnd: true, postingDate: '2024-05-05', debitTotal: '10.000000' }], period).map(x => x.ruleCode))
    .toEqual(['YEAR_END_ENTRY']);
  const earlier = { ...known, postingDate: '2024-01-31', transactionId: guid(4), debitTotal: '50.000000' };
  expect(analyzeJournalRisk(decodeJournalRiskAnalysis(body), [known, earlier], period).map(x => x.transactionId))
    .toEqual([guid(4), guid(3), guid(3)]);
});
test('rejects unknown flags, bad scope/date/decimal inputs, out-of-period year-end and oversized batches', () => {
  expect(() => analyzeJournalRisk(decodeJournalRiskAnalysis(body), [{ ...row, isManual: null }], period)).toThrow('cannot be treated as false');
  expect(() => analyzeJournalRisk(decodeJournalRiskAnalysis(body), [row, row], period)).toThrow('incomplete');
  expect(() => analyzeJournalRisk(decodeJournalRiskAnalysis(body), Array.from({ length: 5001 }, () => row), period)).toThrow('smaller sealed batch');
  expect(() => analyzeJournalRisk(decodeJournalRiskAnalysis({ ...body, yearEnd: '2023-12-31' }), [row], period)).toThrow('outside');
  for (const bad of [
    { yearEnd: '2023-02-29' }, { yearEndWindowDays: 91 }, { yearEndWindowDays: '5' },
    { highValueThreshold: '0' }, { highValueThreshold: '1.0000001' }, { highValueThreshold: '1e2' }, { highValueThreshold: 10 },
    { clientId: '00000000-0000-0000-0000-000000000000' }, { assumedDigest: 'a'.repeat(64) },
  ]) expect(() => decodeJournalRiskAnalysis({ ...body, ...bad })).toThrow();
  expect(decodeJournalRiskAnalysis({ ...body, highValueThreshold: '+10.00000100' }).highValueThreshold).toBe('10.000001');
  expect(decodeJournalRiskAnalysis({ ...body, highValueThreshold: '79228162514264337593543950335' }).highValueThreshold)
    .toBe('79228162514264337593543950335.000000');
});

test('human journal indicators retain exact scores and normalized text, not a server opinion', () => {
  const command = { clientId: guid(1), importBatchId: guid(2), transactionId: guid(3), ruleCode: ' manual note ',
    reason: ' Test support ', evidenceReference: ' TEST-1 ', score: '000.00000100', managementExplanation: null };
  expect(decodeJournalRiskFlag(command)).toEqual({ ...command, ruleCode: 'MANUAL NOTE', reason: 'Test support',
    evidenceReference: 'TEST-1', score: '0.000001', selectedForTesting: false, managementExplanation: '', corroborationReference: '' });
  expect(['0', '+100.0000000', '.4'].map(score => decodeJournalRiskFlag({ ...command, score }).score))
    .toEqual(['0.000000', '100.000000', '0.400000']);
  for (const change of [{ score: '100.000001' }, { score: 10 }, { score: '0.0000001' }, { score: '-1' },
    { score: '1e2' }, { ruleCode: 'ß'.repeat(51) }, { reason: '\u0000' }, { reason: '\ud800' }, { selectedForTesting: null },
    { ruleCode: ' ' }, { evidenceReference: 'x'.repeat(2001) }, { managementExplanation: false }, { requestedStatus: 'CLEARED' },
    { transactionId: '00000000-0000-0000-0000-000000000000' }, { actorId: guid(9) }])
    expect(() => decodeJournalRiskFlag({ ...command, ...change })).toThrow();
});
