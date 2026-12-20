import { expect, test } from 'bun:test';
import { priorLetterForComparison } from '../src/modules/governance/plan-mandate.js';

const prior = Object.freeze({ acceptanceId: 'accepted', documentId: 'letter', letterSha256: 'a'.repeat(64) });
const approvedAt = new Date('2026-12-20T10:00:00Z');
const signedPdf = { signedPdfId: 'pdf', verificationId: 'verification', sha256: 'b'.repeat(64), verifiedAt: '2026-12-20T09:00:00Z' };
const current = { ...prior, signedPdf };

test('an existing immutable verification alone does not change previously approved terms', () => {
  expect(priorLetterForComparison(prior, current, approvedAt)).toEqual(current);
  expect(prior).not.toHaveProperty('signedPdf');
  expect(priorLetterForComparison(prior, prior, approvedAt)).toBe(prior);
});

test('a different mandate or an explicit historical PDF selection still differs', () => {
  for (const changed of [
    { ...prior, acceptanceId: 'other' }, { ...prior, letterSha256: 'c'.repeat(64) },
    { ...prior, documentId: 'replacement' }, { ...prior, signedPdf: null },
    { ...prior, signedPdf: { ...signedPdf, signedPdfId: 'other' } },
    { ...prior, signedPdf: { ...signedPdf, sha256: 'd'.repeat(64) } },
  ]) expect(priorLetterForComparison(changed, current, approvedAt)).not.toEqual(current);
});

test('late or undated verification cannot be attributed to an earlier approval', () => {
  for (const verifiedAt of ['2026-12-20T10:00:01Z', 'invalid', null]) {
    expect(priorLetterForComparison(prior, { ...prior, signedPdf: { ...signedPdf, verifiedAt } }, approvedAt)).toBe(prior);
  }
});
