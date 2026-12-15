import { expect, test } from 'bun:test';
import { cashDigests } from '../src/modules/reporting/cash-digest.js';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const link = (n: number, c: string, signedAmount: string) => ({ generalLedgerLineId: id(n), transactionId: id(10),
  sourceLineHash: c.repeat(64), signedAmount });
const context = { id: id(1), clientId: id(2), engagementId: id(3), calculationHash: 'a'.repeat(64), generation: 9007199254740993n,
  batchId: id(11), actorId: id(12), currency: 'QAR', createdAt: new Date('2025-01-01T04:05:06.120Z'), assessmentId: null, effectIds: [],
  cashFlow: [
    { id: id(5), section: 'INVESTING', description: 'Sale', amount: '0.000001', isNonCash: false, activityCode: 'B', calculationRole: 'INVESTING_CASH_MOVEMENT' },
    { id: id(4), section: 'OPERATING', description: 'A + B & café', amount: '10', isNonCash: false, activityCode: 'A', calculationRole: null },
  ],
  movements: [{ links: [link(9, 'b', '-0.000001')] }, { links: [link(8, 'c', '-6'), link(7, 'd', '-4')] }] };

// FinancialStatementService.CashFlowSourceReview.cs, cc146bdf, persisted numeric(19,6) inputs.
test('cash review matches .NET movement and GL ordering, precision and optional calculation roles', () => {
  const cashFlow = context.cashFlow.map(m => ({ ...m, calculationRole: null }));
  expect(cashDigests({ ...context, cashFlow }).linkDigest).toBe('40d64e6dff10c766a035ca31dab060958e93a560f14d5979c655b39cda1d0679');
  expect(cashDigests(context).linkDigest).toBe('49952cb9a64a187b5a586a16bdc17ab4ea52ae64d9859800478a5db9d7dd8127');
});

test('cash review matches .NET assessed zero and recorded effects including UTC fractional seconds', () => {
  const p = { ...context, assessmentId: id(13) };
  const evidence = { evidenceReference: 'FX+1', rationale: 'Evidence' };
  expect(cashDigests(p, { fxCashAssessment: { ...evidence, state: 'ASSESSED_ZERO' } })).toEqual({
    effectDigest: '9da1ce0cc6c4d642561f7d4db0b9e9c124b2d747d0546081d2080cb6afa91923',
    linkDigest: '4659ecda690445622fd29f61edd97c8675851103971899e200c4816249445aa6' });
  const fxCashEffects = [{ currencyPair: 'usd/qar', amount: '9999999999999.999999', evidenceReference: 'Z' },
    { currencyPair: 'EUR/QAR', amount: '-1.2', evidenceReference: 'A' }];
  expect(cashDigests({ ...p, effectIds: [id(14), id(15)] }, { fxCashAssessment: { ...evidence, state: 'EFFECTS_RECORDED' }, fxCashEffects })).toEqual({
    effectDigest: 'a116055d66a8ce89474a10a4c19dddd81a624e031572d5cf9b65c0dc10537e72',
    linkDigest: '93f893da851e0ffda68fc839cbc0ab6c99bea8e0418f88518b323b1ecd41563f' });
  expect(() => cashDigests(context, { fxCashEffects })).toThrow();
});
