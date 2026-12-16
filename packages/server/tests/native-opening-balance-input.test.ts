import { describe, expect, test } from 'bun:test';
import { calculateOpeningBalance, decodeOpeningBalanceCommand, decodeOpeningBalanceFields, openingBalanceCommandHash }
  from '../src/modules/fieldwork/native-opening-balance-input.js';

const requestId = '10000000-0000-0000-0000-000000000001';
const verificationId = '10000000-0000-0000-0000-000000000002';
const fields = { procedureId: null, priorPeriodId: null, priorReference: '  Prior report  ', asOfDate: '2024-02-29',
  currency: ' qar ', openingSignedTotal: '+1.2300000', agreedSignedTotal: '1.23',
  accountingPoliciesConsistent: false, rationale: ' Reconciled manually ', evidenceReferences: ['', ' Ref: audited schedule ', ' '] };
const prepare = { requestId, expectedRevision: '0', reviewBasis: 'a'.repeat(64), fields, expectedVerificationId: null, comment: null };

describe('source opening-balance input and signed comparison', () => {
  test('normalizes the exact UI payload and retains genuine manual references only', () => {
    expect(decodeOpeningBalanceCommand(prepare, 'PREPARE').fields).toEqual({ ...fields, priorReference: 'Prior report',
      currency: 'QAR', openingSignedTotal: '1.23', rationale: 'Reconciled manually', evidenceReferences: ['Ref: audited schedule'] });
    expect(() => decodeOpeningBalanceFields({ ...fields, evidenceReferences: [' ', null] })).toThrow('bounded evidence');
    expect(() => decodeOpeningBalanceFields({ ...fields, evidenceReferences: ['é'.repeat(4000)] })).toThrow('bounded evidence');
    expect(() => decodeOpeningBalanceFields({ ...fields, procedureId: verificationId })).toThrow('not supported');
    expect(() => decodeOpeningBalanceFields({ ...fields, priorPeriodId: verificationId })).toThrow('not supported');
    expect(() => decodeOpeningBalanceFields({ ...fields, asOfDate: '2023-02-29' })).toThrow();
    expect(() => decodeOpeningBalanceFields({ ...fields, openingSignedTotal: 1.23 })).toThrow();
  });
  test('exact micro precision, sign, overflow, and source-derived conclusion', () => {
    expect(calculateOpeningBalance('9999999999999.999999', '9999999999999.999998', true))
      .toEqual({ differenceAmount: '0.000001', conclusion: 'DIFFERENCES_UNRESOLVED', comparisonResolved: false });
    expect(calculateOpeningBalance('-.000001', '0', true).differenceAmount).toBe('-0.000001');
    expect(calculateOpeningBalance('-0.0000000', '0', true).conclusion).toBe('AGREED');
    expect(calculateOpeningBalance('5', '5.00', false).conclusion).toBe('DIFFERENCES_RESOLVED');
    expect(() => calculateOpeningBalance('0.0000001', '0', true)).toThrow();
    expect(() => calculateOpeningBalance('9999999999999.999999', '-0.000001', true)).toThrow();
    expect(() => calculateOpeningBalance('10000000000000', '0', true)).toThrow();
    expect(() => calculateOpeningBalance('1e3', '1000', true)).toThrow();
  });
  test('review pins a positive canonical record revision and accepts no replacement fields', () => {
    const review = { ...prepare, expectedRevision: '9007199254740993', expectedVerificationId: verificationId, fields: null, comment: ' Confirmed ' };
    expect(decodeOpeningBalanceCommand(review, 'REVIEW')).toMatchObject({ expectedRevision: '9007199254740993', comment: 'Confirmed' });
    expect(() => decodeOpeningBalanceCommand({ ...review, fields }, 'REVIEW')).toThrow();
    expect(() => decodeOpeningBalanceCommand({ ...review, expectedRevision: '01' }, 'REVIEW')).toThrow();
    expect(() => decodeOpeningBalanceCommand({ ...review, expectedRevision: '9223372036854775807' }, 'REVIEW')).toThrow();
  });
  test('same normalized intent retains hash across assent, but source exact scope and epoch change it', () => {
    const actor = { firmId: requestId, userId: verificationId, sessionEpoch: 9007199254740993n };
    const command = decodeOpeningBalanceCommand(prepare, 'PREPARE');
    const h = openingBalanceCommandHash(actor, verificationId, 'PREPARE', command);
    expect(h).toMatch(/^[a-f0-9]{64}$/);
    expect(openingBalanceCommandHash(actor, verificationId, 'PREPARE',
      decodeOpeningBalanceCommand({ ...prepare, expectedRequestHash: h, reviewed: true }, 'PREPARE'))).toBe(h);
    expect(openingBalanceCommandHash({ ...actor, sessionEpoch: actor.sessionEpoch + 1n }, verificationId, 'PREPARE', command)).not.toBe(h);
    expect(openingBalanceCommandHash(actor, requestId, 'PREPARE', command)).not.toBe(h);
  });
});
