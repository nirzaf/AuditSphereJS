import { describe, expect, it } from 'vitest';
import { supplementalReviewInbox, supplementalReviewDetail } from './native-supplemental-review-inbox';
const id = '11111111-1111-4111-8111-111111111111';
const at = '2026-12-15T12:00:00.123456Z';
const hash = 'a'.repeat(64);
describe('Native supplemental procedure inbox and submitted details', () => {
  it('keeps exact microseconds without inventing older queue completeness', () => {
    const row = { resultId: id, procedureId: id, engagementId: id, clientName: 'Synthetic', serviceRoute: 'FinancialStatementAudit',
      engagementPeriod: '2026', sourceProcedureId: 'MANUAL-TEST', procedureTitle: 'Supplement', revision: 1,
      preparedByDisplayName: 'Synthetic preparer', submittedAt: at };
    const wire = { nativeSupplementalOnly: true, reviews: [row], hasMore: false, nextCursor: null };
    expect(supplementalReviewInbox(wire, 'inbox').reviews[0].submittedAt).toBe(at);
    expect(() => supplementalReviewInbox({ ...wire, reviews: [{ ...row, submittedAt: '2026-12-15T12:00:00.123Z' }] }, 'inbox')).toThrow();
    expect(() => supplementalReviewInbox({ ...wire, hasMore: true }, 'inbox')).toThrow();
  });
  it('only accepts distinct typed retained references and scope-safe custody', () => {
    const manual = { kind: 'MANUAL_REFERENCE', manualReference: 'SYNTHETIC', observation: 'Recorded only', recordedByUserId: id, recordedAt: at };
    const currentResult = { id, revision: 1, workPerformed: '😀 reviewed', conclusion: 'Manual observation', workpaperId: id,
      evidenceDigest: hash, nativeEvidenceDigest: hash, evidenceReferencesJson: '["SYNTHETIC"]',
      submittedEvidenceJson: JSON.stringify({ version: 1, selections: [manual], legacyReferences: [] }) };
    const dto = { nativeSupplementalOnly: true, procedureId: id, currentResult, storedEvidenceAvailable: false, notes: [],
      evidence: [], physicalEvidence: [], physicalAssociationsOnly: true, physicalAssociationsAvailable: false };
    expect(supplementalReviewDetail(dto, 'detail').manualAttestations).toEqual([manual]);
    expect(() => supplementalReviewDetail({ ...dto, storedEvidenceAvailable: true }, 'detail')).toThrow();
    expect(() => supplementalReviewDetail({ ...dto, currentResult: { ...currentResult, evidenceReferencesJson: '["different"]' } }, 'detail')).toThrow();
  });
});
