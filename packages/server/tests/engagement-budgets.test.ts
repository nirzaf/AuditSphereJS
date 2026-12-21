import { describe, expect, test } from 'bun:test';
import { Prisma } from '../src/generated/prisma/client.js';
import { canonicalApprovalFields, canonicalPreparationFields } from '../src/modules/practice/budget-workspaces.js';
import { costText, forecastCostMinor, parseVersion, validateBudget } from '../src/modules/practice/engagement-budgets.js';

const line = (overrides: Record<string, unknown> = {}) => ({ role: ' Audit Senior ', activity: 'Fieldwork', forecastMinutes: 90, phase: 'fieldwork', riskArea: '  ', ...overrides });
const fields = (lines: unknown[], overrides: Record<string, unknown> = {}) => ({ currency: ' qar ', expectedVersion: '0', lines, ...overrides });
const rate = (value: string) => new Prisma.Decimal(value);

describe('engagement budgets (source EngagementPlanningQuery and BudgetPreparationWorkspace)', () => {
  test('preparation fields are trimmed, upper-cased, bounded and unique', () => {
    expect(canonicalPreparationFields(fields([line(), line({ phase: null, riskArea: 'Revenue' })]))).toEqual({
      currency: 'QAR', expectedVersion: '0',
      lines: [
        { role: 'Audit Senior', activity: 'Fieldwork', forecastMinutes: 90, phase: 'FIELDWORK', riskArea: null },
        { role: 'Audit Senior', activity: 'Fieldwork', forecastMinutes: 90, phase: null, riskArea: 'Revenue' },
      ],
    });
    expect(canonicalPreparationFields(fields([line({ phase: 'unassigned' })]))?.lines[0].phase).toBeNull();
    for (const bad of [
      fields([line(), line({ role: 'audit senior', riskArea: null })]),
      fields([]),
      fields([line()], { currency: 'QR' }),
      fields([line()], { currency: 'Q1R' }),
      fields([line()], { expectedVersion: 0 }),
      fields([line()], { expectedVersion: '-1' }),
      fields([line({ forecastMinutes: 0 })]),
      fields([line({ forecastMinutes: 10_000_001 })]),
      fields([line({ forecastMinutes: 1.5 })]),
      fields([line({ role: '   ' })]),
      fields([line({ role: 'x'.repeat(51) })]),
      fields([line({ activity: 'Field\u0007work' })]),
      fields([line({ phase: 'Closing' })]),
      fields([line({ riskArea: 'r'.repeat(121) })]),
      fields(Array.from({ length: 201 }, (_, i) => line({ activity: `A${i}` }))),
      null, [], 'text',
    ]) expect(canonicalPreparationFields(bad)).toBeNull();
  });

  test('approval fields need the exact draft and a positive version', () => {
    const budgetId = 'B0B4F5D0-1111-4222-8333-444455556666';
    expect(canonicalApprovalFields({ budgetId, expectedVersion: '2' })).toEqual({ budgetId: budgetId.toLowerCase(), expectedVersion: '2' });
    expect(canonicalApprovalFields({ budgetId, expectedVersion: '0' })).toBeNull();
    expect(canonicalApprovalFields({ budgetId: '00000000-0000-0000-0000-000000000000', expectedVersion: '1' })).toBeNull();
    expect(canonicalApprovalFields({ budgetId: 'nope', expectedVersion: '1' })).toBeNull();
  });

  test('versions are digits within a signed 64-bit integer', () => {
    expect(parseVersion('0')).toBe(0n);
    expect(parseVersion('9223372036854775807')).toBe(9_223_372_036_854_775_807n);
    for (const bad of ['9223372036854775808', '+1', ' 1', '1.0', '', 1, null]) expect(parseVersion(bad)).toBeNull();
  });

  test('budget validation returns the source messages', () => {
    const request = (overrides: Record<string, unknown> = {}) => ({ role: 'Senior', activity: 'Fieldwork', forecastMinutes: 60, phase: null, riskArea: null, ...overrides });
    expect(validateBudget('QAR', [request()])).toBeNull();
    expect(validateBudget('QAR', [])).toBe('A budget needs 1 to 200 lines.');
    expect(validateBudget('QA', [request()])).toBe('Currency must be a three-letter code.');
    expect(validateBudget('QAR', [request({ activity: ' ' })])).toBe('Budget role and activity are required.');
    expect(validateBudget('QAR', [request({ forecastMinutes: 0 })])).toBe('Forecast minutes are outside the supported bound.');
    expect(validateBudget('QAR', [request({ phase: 'Closing' })])).toBe('The phase must be Planning, Fieldwork, Completion or Reporting.');
    expect(validateBudget('QAR', [request({ riskArea: 'r'.repeat(121) })])).toBe('The risk area is limited to 120 characters.');
    expect(validateBudget('QAR', [request({ role: 'r'.repeat(51) })])).toBe('Budget role and activity are limited to 50 characters.');
    expect(validateBudget('QAR', [request({ phase: 'planning', riskArea: ' Cash ' }), request({ role: 'senior', phase: 'PLANNING', riskArea: 'cash' })]))
      .toBe('A budget cannot repeat the same role, activity, phase and risk-area line.');
  });

  test('forecast cost is minutes times the hourly rate over sixty, rounded half to even at six places', () => {
    expect(costText(90, rate('150.000000'))).toBe('225.000000');
    // 1 minute at 0.000030 is 0.0000005: a tie that rounds to the even 0.
    expect(forecastCostMinor(1, rate('0.000030'))).toBe(0n);
    // 1 minute at 0.000090 is 0.0000015: a tie that rounds to the even 0.000002.
    expect(forecastCostMinor(1, rate('0.000090'))).toBe(2n);
    expect(forecastCostMinor(1, rate('0.000100'))).toBe(2n);
    expect(costText(10_000_000, rate('999999.999999'))).toBe('166666666666.500000');
  });
});

describe('budget actuals (source CalculateBudgetActuals over retained time, D-P23)', () => {
  const entry = (minutes: number, phase: string | null, currency = 'QAR', rate = '300') => ({ minutes, phase, currency, hourlyRateSnapshot: new Prisma.Decimal(rate) });
  test('rows group by phase, round once per row and stay incomplete outside the budget currency', async () => {
    const { budgetActuals } = await import('../src/modules/practice/engagement-planning.js');
    const actual = budgetActuals('qar', [entry(1, 'FIELDWORK', 'QAR', '0.000030'), entry(1, 'FIELDWORK', 'QAR', '0.000030'), entry(30, null)]);
    expect(actual.minutes).toBe(32);
    // Two half-units are summed before rounding: 0.000001, not two rounded zeros.
    expect(actual.rows.get('FIELDWORK\n—')?.cost).toBe(1n);
    expect(actual.rows.get('UNASSIGNED\n—')?.cost).toBe(150_000_000n);
    expect(actual.cost).toBe(150_000_001n);
    const mixed = budgetActuals('QAR', [entry(60, 'PLANNING', 'USD'), entry(60, 'REPORTING')]);
    expect(mixed.rows.get('PLANNING\n—')?.cost).toBeNull();
    expect(mixed.rows.get('REPORTING\n—')?.cost).toBe(300_000_000n);
    expect(mixed.cost).toBeNull();
    expect(budgetActuals('QAR', []).cost).toBe(0n);
  });

  test('approved no-charge effort keeps its phase and risk without masking unknown billable cost', async () => {
    const { budgetActuals } = await import('../src/modules/practice/engagement-planning.js');
    const noCharge = [
      { phase: 'FIELDWORK', riskArea: ' Revenue ', minutes: 45 },
      { phase: 'FIELDWORK', riskArea: '  ', minutes: 15 },
    ];
    const approved = budgetActuals('QAR', [], noCharge);
    expect(approved.minutes).toBe(60);
    expect(approved.rows.get('FIELDWORK\nRevenue')).toMatchObject({ minutes: 45, cost: 0n });
    expect(approved.rows.get('FIELDWORK\n—')).toMatchObject({ minutes: 15, cost: 0n });
    expect(approved.cost).toBe(0n);
    const incomplete = budgetActuals('QAR', [{ ...entry(30, 'FIELDWORK'), hourlyRateSnapshot: null }], noCharge);
    expect(incomplete.minutes).toBe(90);
    expect(incomplete.rows.get('FIELDWORK\n—')).toMatchObject({ minutes: 45, cost: null });
    expect(incomplete.cost).toBeNull();
  });
});
