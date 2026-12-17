import { describe, expect, it } from 'vitest';
import { decodeNativeSupplementalPage, sourceApplicabilityBody } from './native-supplemental-procedures';

const id = '11111111-1111-4111-8111-111111111111';
const publicationId = '22222222-2222-4222-8222-222222222222';
const base = { nativeSupplementalOnly: true, engagementId: id, canAuthor: true, canPublish: false };
const row = { id, code: 'MANUAL-TEST-159', title: 'Check supplemental notes', wording: 'Read notes.', rationale: 'Supplement only.',
  contentHash: 'a'.repeat(64), authorId: id, publicationId: null, applicabilityId: null, status: 'DRAFT' };

describe('Manual supplemental procedure scope', () => {
  it('uses only the reviewed source-native applicability action and exact published identity', () => {
    const intent = { kind: 'APPLICABLE' as const, requestId: id, definitionId: id, publicationId, rationale: 'Current supplemental use.' };
    expect(sourceApplicabilityBody(intent, 'a'.repeat(64))).toEqual({ decision: 'APPLICABLE', rationale: intent.rationale,
      expectedApplicabilityRevision: 0, expectedDefinitionRevision: 1, commandId: id, proposalDecisionId: null,
      publicationId, reviewBasis: 'a'.repeat(64), reviewed: true });
    expect(() => sourceApplicabilityBody({ ...intent, publicationId: null }, 'a'.repeat(64))).toThrow();
    expect(() => sourceApplicabilityBody({ ...intent, rationale: 'a'.repeat(1001) }, 'a'.repeat(64))).toThrow();
  });

  it('requires exact publication and applicability lineage, and rejects duplicate rows', () => {
    expect(decodeNativeSupplementalPage({ ...base, items: [row] }, 'test').items[0].status).toBe('DRAFT');
    expect(decodeNativeSupplementalPage({ ...base, items: [{ ...row, status: 'PUBLISHED', publicationId }] }, 'test')
      .items[0].publicationId).toBe(publicationId);
    expect(() => decodeNativeSupplementalPage({ ...base, items: [{ ...row, status: 'APPLICABLE', publicationId }] }, 'test')).toThrow();
    expect(() => decodeNativeSupplementalPage({ ...base, items: [row, row] }, 'test')).toThrow();
    expect(() => decodeNativeSupplementalPage({ ...base, nativeSupplementalOnly: false, items: [row] }, 'test')).toThrow();
  });
});
