import { describe, expect, it } from 'vitest';
import { decodeNativeManualResults } from './native-manual-results';

const id = '11111111-1111-4111-8111-111111111111';
const h = 'a'.repeat(64);
const item = { definitionId: id, publicationId: id, applicabilityId: id, contentHash: h, code: 'MANUAL-SYNTHETIC',
  title: 'Supplement only', wording: 'Compare declared figures.', resultId: null, reviewId: null, submittedBy: null,
  workPerformed: null, conclusion: null, manualEvidence: null, evidenceDigest: null, state: 'APPLICABLE' };
const read = { nativeManualResultsOnly: true, engagementId: id, canSubmit: true, canReview: false, planningReady: true, unavailablePriorResults: 0 };
describe('Native manual supplemental result scope', () => {
  it('preserves explicit unassessed values and rejects invented or duplicate evidence and unsupported lineage', () => {
    expect(decodeNativeManualResults({ ...read, items: [item] }, 'test').items[0].manualEvidence).toBeNull();
    expect(() => decodeNativeManualResults({ ...read, items: [{ ...item, manualEvidence: [] }] }, 'test')).toThrow();
    const submitted = { ...item, state: 'SUBMITTED', resultId: id, submittedBy: id, evidenceDigest: h,
      workPerformed: 'Observed.', conclusion: 'Not independently received.', manualEvidence: [{ reference: 'synthetic', observation: 'Recorded' }] };
    expect(decodeNativeManualResults({ ...read, items: [submitted] }, 'test').items[0].state).toBe('SUBMITTED');
    expect(() => decodeNativeManualResults({ ...read, items: [{ ...submitted, state: 'REVIEWED' }] }, 'test')).toThrow();
    expect(() => decodeNativeManualResults({ ...read, items: [{ ...submitted, manualEvidence: [
      ...submitted.manualEvidence, { reference: 'SYNTHETIC', observation: 'Duplicate' },
    ] }] }, 'test')).toThrow();
  });
});
