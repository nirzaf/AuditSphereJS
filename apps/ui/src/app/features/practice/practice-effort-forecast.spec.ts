import { describe, expect, it } from 'vitest';
import { decodeForecast } from './practice-forecast';

describe('Native practice effort forecast', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const item = { engagementId: id, label: 'Synthetic engagement', currency: null, remainingMinutes: 90,
    approvedMinutesToDate: 60, costToComplete: null, projectedStaffCost: null, projectedContribution: null,
    budgetOverrunMinutes: null, limitations: [], resources: [{ role: 'PREPARER', knownRemainingMinutes: 90,
      unstaffedMinutes: 0, tasksWithoutEstimate: 0 }] };
  const page = { asOfDateUtc: '2026-07-15', pageSize: 25, hasMore: false, nextEngagementId: null, nativeEffortOnly: true,
    items: [item] };
  it('preserves real zero, a withheld aggregate, and exact cursor scope', () => {
    const actual = { ...page, items: [{ ...item, approvedMinutesToDate: 0, remainingMinutes: null }] };
    expect(decodeForecast(actual, null, true)).toEqual(actual);
    expect(() => decodeForecast(actual, id, true)).toThrow();
    expect(() => decodeForecast({ ...page, nativeEffortOnly: undefined }, null, true)).toThrow();
  });
  it('rejects financial fields, stock explanations, and inconsistent resource groups in the native lane', () => {
    for (const changed of [{ currency: 'QAR' }, { costToComplete: '0.000000' }, { budgetOverrunMinutes: 0 },
      { limitations: ['COST_INCOMPLETE'] }, { resources: [{ role: 'PREPARER', knownRemainingMinutes: 1, unstaffedMinutes: 2, tasksWithoutEstimate: 0 }] }])
      expect(() => decodeForecast({ ...page, items: [{ ...item, ...changed }] }, null, true)).toThrow();
    expect(decodeForecast({ ...page, nativeEffortOnly: undefined }, null).nativeEffortOnly).toBe(false);
  });
});
