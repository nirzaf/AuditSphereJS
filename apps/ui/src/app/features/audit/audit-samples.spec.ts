import { describe, expect, it } from 'vitest';
import { planBody, sampleList, samplePreview } from './audit-samples';

const id = '70fc555e-42a4-4dd9-b0ad-43b9b94bba0b';
const model = { procedureId: id, accountCode: '1000', side: 'CREDIT' as const, method: 'STRATIFIED' as const, interval: ' 100 ', size: 5, tolerable: ' 20 ', objective: ' Payments ', rationale: ' Risk ',
  groups: [{ name: ' Small ', from: '0', below: ' 50 ', size: 3, all: false }, { name: 'Large', from: '50', below: '', size: 1, all: true }] };
const selection = { populationCount: 3, eligibleCount: 2, eligibleTotal: '20', oppositeCount: 1, oppositeTotal: '-5', zeroCount: 0, start: null, selectedCount: 1, selectedTotal: '15', strata: [] };

describe('samples of ledger entries', () => {
  it('sends only the fields of the chosen method', () => {
    expect(planBody(model).plan).toEqual({ method: 'STRATIFIED', strata: [{ name: 'Small', from: '0', below: '50', size: 3 }, { name: 'Large', from: '50', below: null, size: null }] });
    expect(planBody({ ...model, method: 'MONETARY_UNIT' })).toEqual({ procedureId: id, accountCode: '1000', side: 'CREDIT', plan: { method: 'MONETARY_UNIT', interval: '100' }, tolerable: '20', objective: 'Payments', rationale: 'Risk' });
    expect(planBody({ ...model, method: 'SYSTEMATIC' }).plan).toEqual({ method: 'SYSTEMATIC', size: 5 });
  });

  it('accepts exact amounts only', () => {
    const preview = { digest: 'a'.repeat(64), ...selection, items: [{ journal: 'J1', document: 'D1', party: '', postingDate: '2026-01-31', amount: '15', stratum: null, reason: 'Item 1 of 2' }] };
    expect(samplePreview(preview, 'preview').items[0]!.amount).toBe('15');
    expect(() => samplePreview({ ...preview, eligibleTotal: 20 }, 'preview')).toThrow();
    expect(() => sampleList({ engagementId: id, currency: 'QAR', hasLedger: true, obstacle: null, canPrepare: true, tolerableError: null, accounts: [], procedures: [], samples: [{}] }, 'list')).toThrow();
  });
});
