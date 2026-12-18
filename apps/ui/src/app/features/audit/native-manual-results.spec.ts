import { describe, expect, it } from 'vitest';
import { decodeNativeManualResults } from './native-manual-results';

const id = '11111111-1111-4111-8111-111111111111';
const h = 'a'.repeat(64);
const item = { definitionId: id, publicationId: id, applicabilityId: id, contentHash: h, code: 'MANUAL-SYNTHETIC',
  title: 'Supplement only', wording: 'Compare declared figures.', resultId: null, reviewId: null, submittedBy: null,
  workPerformed: null, conclusion: null, manualEvidence: null, evidenceDigest: null, state: 'APPLICABLE' };
const read = { nativeManualResultsOnly: true, engagementId: id, canSubmit: true, canReview: false, planningReady: true, unavailablePriorResults: 0 };
describe('Native manual supplemental result scope', () => {
  it('accepts a scoped count without exposing or enabling historical note actions', () => {
    const prior = { ...read, nativeAnchoredNotes: true, planningReady: false, canSubmit: false, items: [] };
    expect(decodeNativeManualResults(prior, 'test').unresolvedHiddenNotes).toBe(0);
    expect(decodeNativeManualResults({ ...prior, unresolvedHiddenNotes: 1 }, 'test')).toMatchObject({
      unresolvedHiddenNotes: 1, planningReady: false, canSubmit: false, canReview: false, items: [],
    });
    expect(() => decodeNativeManualResults({ ...prior, unresolvedHiddenNotes: -1 }, 'test')).toThrow();
    expect(() => decodeNativeManualResults({ ...prior, nativeAnchoredNotes: false, unresolvedHiddenNotes: 1 }, 'test')).toThrow();
  });
  it('refuses a workpaper-backed command flag on an unsubmitted definition', () => {
    expect(() => decodeNativeManualResults({ ...read, nativeSupplementalCommands: true,
      items: [{ ...item, nativeWorkpaperCommand: true }] }, 'test')).toThrow();
  });
  it('pins the first literal UTF-16 excerpt and never accepts mismatched note scope', () => {
    const reviewed = { ...item, state: 'SUBMITTED', resultId: id, submittedBy: id, evidenceDigest: h,
      workPerformed: '😀 Literal note anchor', conclusion: 'Recorded.', manualEvidence: [{ reference: 'RETAINED', observation: 'Evidence.' }] };
    const note = { id, field: 'WORK_PERFORMED', excerpt: 'Literal', start: 3, body: 'Inspect this statement.',
      actorUserId: id, canResolve: true, status: 'OPEN', createdAt: '2026-01-01T00:00:00Z', events: [] };
    const scope = { ...read, nativeAnchoredNotes: true };
    const notes = { canOpen: true, canRespond: false, canResolve: true, items: [note] };
    expect(decodeNativeManualResults({ ...scope, items: [{ ...reviewed, notes }] }, 'test').items[0].notes?.items[0].start).toBe(3);
    expect(() => decodeNativeManualResults({ ...scope, items: [{ ...reviewed, notes: { ...notes,
      items: [{ ...note, start: 2 }],
    } }] }, 'test')).toThrow();
    expect(() => decodeNativeManualResults({ ...scope, items: [reviewed] }, 'test')).toThrow();
  });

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
