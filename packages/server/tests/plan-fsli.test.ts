import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { planFsli } from '../src/modules/governance/plan-fsli.js';

const thresholds = { currency: 'QAR', tolerableError: '50.000000', planningMateriality: '100.000000' };
const line = { sourceAccountCode: '001', destinationCode: 'CASH', statementSection: 'ASSETS', auditArea: 'Banks', amount: '1.000000' };
const indicator = { area: 'other', accountCode: null, significantRisk: false, highInherentRisk: false, criticalEstimate: false, fraudRisk: false };

test('line risk uses the signed net and classifies absolute TE and PM equality before display rounding', () => {
  const rows = planFsli([
    { ...line, amount: '-100.000000' }, { ...line, sourceAccountCode: '002', amount: '50.000001' },
    { ...line, auditArea: 'Petty cash', amount: '-50.000000' }, { ...line, statementSection: 'LIABILITIES', amount: '-100.000000' },
  ], thresholds, []);
  assert.deepEqual(rows.map(row => [row.balance, row.absoluteBalance, row.band, row.reviewerRole]), [
    ['-49.999999', '49.999999', 'GREEN', 'Standard review'],
    ['-50.000000', '50.000000', 'AMBER', 'Audit Manager'],
    ['-100.000000', '100.000000', 'RED', 'Engagement Partner'],
  ]);
  assert.deepEqual(planFsli([line], { ...thresholds, tolerableError: '0.000000' }, []), []);
});

test('line risk combines area, destination and account indicators without affecting unrelated rows', () => {
  const rows = planFsli([line, { ...line, sourceAccountCode: '002', destinationCode: 'CAP', auditArea: null }], thresholds, [
    { ...indicator, area: 'banks', criticalEstimate: true }, { ...indicator, area: 'Cash', fraudRisk: true },
    { ...indicator, accountCode: '001', highInherentRisk: true }, { ...indicator, area: 'CASH', significantRisk: true },
  ]);
  assert.deepEqual(rows.map(row => row.band), ['RED', 'GREEN']);
  assert.equal(rows[0]!.explanation, 'Red due to significant risk, fraud risk, critical estimate, high inherent risk.');
  assert.equal(planFsli([line], thresholds, [{ ...indicator, area: 'banks', highInherentRisk: true }])[0]!.band, 'RED');
});
