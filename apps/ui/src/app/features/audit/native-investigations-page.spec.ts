import { describe, expect, it } from 'vitest';
import { decodeInvestigations } from './fieldwork-investigations';

const id = '11111111-1111-4111-8111-111111111111';
const wire = { engagementId: id, nativeInvestigationSubset: true, nativeEvidenceLinksAvailable: true,
  canOpenGeneralLedger: true, evaluatedGroups: ['MOVEMENTS'], groups: [{ category: 'MOVEMENTS', isPartial: false,
    items: [{ sourceId: id, sourceKind: 'ANALYTICAL', subject: 'Scoped movement', observation: 'Retained observations only.', nextStep: 'Check retained source.' }] }] };
describe('Native investigation subset projection', () => {
  it('uses exactly evaluated groups without implying an unevaluated category is empty', () => {
    expect(decodeInvestigations(wire, 'data', id).groups[0].category).toBe('MOVEMENTS');
    expect(() => decodeInvestigations({ ...wire, evaluatedGroups: ['TRANSACTIONS', 'MOVEMENTS'] }, 'data', id)).toThrow();
    expect(() => decodeInvestigations({ ...wire, nativeInvestigationSubset: undefined }, 'data', id)).toThrow();
    expect(() => decodeInvestigations({ ...wire, groups: [{ category: 'REVIEWS', isPartial: false, items: [] }] }, 'data', id)).toThrow();
  });
});
