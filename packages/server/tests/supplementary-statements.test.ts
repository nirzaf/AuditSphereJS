import { cashStatement } from '../src/modules/reporting/statement-cash.js';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import balances from './fixtures/primary-statements.json' with { type: 'json' };
import cases from './fixtures/supplementary-statements.json' with { type: 'json' };
import { equityStatement } from '../src/modules/reporting/statement-equity.js';

for (const [name, example] of Object.entries(cases)) {
  test('equity rows and controls reproduce the .NET ' + name + ' schedule', () => {
    const actual = equityStatement({ ...example.current, balances: balances.current },
      example.prior ? { ...example.prior, balances: balances.prior } : undefined);
    assert.deepEqual(actual.statement, example.statements[0]);
    assert.deepEqual(actual.checks, example.checks.filter(c => c.code.startsWith('EQUITY')));
    assert.deepEqual(actual.warnings, example.warnings.filter(c => c.code.startsWith('EQUITY')));
  });
}

test('[AC-27] equity controls preserve deficit signs and distinguish missing data from zero', () => {
  const line = { ...cases.paired.current.equityLines[0]!, openingAmount: '-5.000001', profitOrLossAmount: '2', closingAmount: '-3.000001' };
  const period = { equityLines: [line], balances: [
    { statementSection: 'EQUITY', amount: '5.000001' }, { statementSection: 'INCOME', amount: '-2' },
    { statementSection: 'OCI', amount: '0' }] };
  const result = equityStatement(period, { balances: [] });
  assert.deepEqual(result.checks.filter(c => c.passed).map(c => c.code),
    ['EQUITY_ROLLFORWARD', 'EQUITY_PROFIT_CROSS_CAST', 'EQUITY_OCI_CROSS_CAST', 'EQUITY_SFP_CROSS_CAST']);
  assert.equal(result.statement.rows.at(-1)?.current, '-3.000001');
  assert.ok(result.statement.rows.every(row => row.prior === null));
  assert.equal(result.checks.at(-1)?.code, 'EQUITY_COMPARATIVE');
  // D-P91: the schedule says zero for OCI, so a client without an OCI account is complete. An amount without an account is not.
  const noOci = equityStatement({ ...period, balances: period.balances.slice(0, 2) });
  assert.deepEqual(noOci.checks, equityStatement(period).checks);
  assert.deepEqual(noOci.checks.filter(c => /^EQUITY_(ROLL|PROFIT|OCI|SFP)/.test(c.code)).map(c => c.passed), [true, true, true, true]);
  const unmapped = equityStatement({ equityLines: [{ ...line, ociAmount: '1', closingAmount: '-2.000001' }], balances: period.balances.slice(0, 2) });
  assert.deepEqual(unmapped.checks.filter(c => c.passed).map(c => c.code), ['EQUITY_ROLLFORWARD', 'EQUITY_PROFIT_CROSS_CAST']);
  const missing = equityStatement({ ...period, balances: period.balances.slice(0, 1) });
  assert.deepEqual(missing.checks.filter(c => c.passed).map(c => c.code), ['EQUITY_ROLLFORWARD']);
  const reversed = equityStatement({ ...period, equityLines: [{ ...line, closingAmount: '3.000001' }] });
  assert.deepEqual(reversed.checks.filter(c => c.passed).map(c => c.code), ['EQUITY_PROFIT_CROSS_CAST', 'EQUITY_OCI_CROSS_CAST']);
  assert.throws(() => equityStatement({ ...period, equityLines: Array(36).fill(line) }), /SUPPLEMENTARY_BOUNDS/);
});

for (const [name, example] of Object.entries(cases)) {
  test('cash rows and controls reproduce the .NET ' + name + ' schedule', () => {
    const actual = cashStatement(example.current, example.prior ?? undefined);
    assert.deepEqual(actual.statement, example.statements[1]);
    assert.deepEqual(actual.checks, example.checks.filter(c => c.code.includes('CASH_FLOW')));
    assert.deepEqual(actual.warnings, example.warnings.filter(c => c.code.startsWith('CASH_FLOW')));
  });
}

test('[AC-27] cash excludes noncash disclosures, includes indirect profit adjustments and requires approved FX', () => {
  const line = (section: string, calculationRole: string, amount: string, isNonCash = false) => ({
    section, calculationRole, amount, isNonCash, activityCode: calculationRole, description: calculationRole, sourceResolved: true });
  const source = { ...cases.paired.current, cashBeginning: '0', cashEnding: '110.000001', cashFlowLines: [
    line('OPERATING', 'STARTING_PROFIT_SUBTOTAL', '100'),
    line('OPERATING', 'NONCASH_PROFIT_ADJUSTMENT', '10', true),
    line('INVESTING', 'INVESTING_CASH_MOVEMENT', '-5'),
    line('FINANCING', 'FINANCING_CASH_MOVEMENT', '5'),
    line('FINANCING', 'NONCASH_INVESTING_FINANCING_DISCLOSURE', '90', true),
  ], fxCashEffects: [{ currencyPair: 'USD/QAR', amount: '0.000001' }], fxCashAssessment: { state: 'EFFECTS_RECORDED' } };
  const result = cashStatement(source);
  assert.ok(result.checks.every(c => c.passed));
  assert.equal(result.statement.rows.at(-2)?.current, '110.000001');
  for (const input of [{ ...source, cashFlowSourceApproved: false }, { ...source, fxCashAssessment: null },
    { ...source, fxCashAssessment: { state: 'ASSESSED_ZERO' } }, { ...source, cashFlowLines: source.cashFlowLines.slice(0, 3) }]) {
    const draft = cashStatement(input);
    assert.equal(draft.statement.rows.at(-2)?.current, null);
    assert.equal(draft.checks.find(c => c.code === 'CASH_FLOW_BRIDGE')?.passed, false);
  }
  assert.throws(() => cashStatement({ ...source, cashFlowLines: Array(101).fill(source.cashFlowLines[0]) }), /SUPPLEMENTARY_BOUNDS/);
  assert.throws(() => cashStatement({ ...source, cashFlowLines: [...source.cashFlowLines, source.cashFlowLines[0]!] }), /DUPLICATE/);
});
