import { describe, expect, it } from 'vitest';
import { confirmationAreaLabel, confirmationDetail, confirmationPage, criticalByDefault, nativeConfirmationAmount } from './confirmation-contracts';

describe('Native pre-dispatch confirmations', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const ownerId = '10000000-0000-4000-8000-000000000002';
  const token = 'a'.repeat(64);
  const row = { id, ownerId, areaCode: 'LEGAL', sourceRecordId: 'Synthetic', respondent: 'Synthetic Respondent',
    bookedAmount: '-10.000001', currency: 'QAR', confirmationDate: '2026-01-01', status: 'DRAFT', dispatchedAt: null,
    monitoring: 'NOT_DISPATCHED', critical: false, criticalityRationale: null };
  const detail = { nativeManualPreDispatchOnly: true, assessment: null, case: row, reviewToken: token, contactValidationSource: 'Declared',
    dispatchReference: null, preparedByMe: false, responses: null, alternatives: null, closure: null, bookedSource: null,
    canApprove: true, canSetCriticality: false };
  it('rejects inferred evidence, observed dispatch, and self approval', () => {
    expect(confirmationDetail(detail, 'detail')).toEqual(detail);
    for (const changed of [{ preparedByMe: true }, { responses: [] }, { dispatchReference: 'fake' }, { nativeManualPreDispatchOnly: false },
      { case: { ...row, status: 'APPROVED' } }, { case: { ...row, bookedAmount: '10.01' } }])
      expect(() => confirmationDetail({ ...detail, ...changed }, 'detail')).toThrow();
  });
  it('never offers a criticality change for a critical request approved for sending', () => {
    const approved = { ...detail, canApprove: false, case: { ...row, critical: true, status: 'APPROVED' } };
    expect(confirmationDetail(approved, 'detail')).toEqual(approved);
    expect(() => confirmationDetail({ ...approved, canSetCriticality: true }, 'detail')).toThrow();
    for (const change of [{ critical: false }, { status: 'DRAFT' }])
      expect(confirmationDetail({ ...approved, canSetCriticality: true, case: { ...approved.case, ...change } }, 'detail')).toMatchObject({ canSetCriticality: true });
  });
  it('rejects a review without a pending observation or approved request', () => {
    const assessment = { history: [], hasOlder: false, revision: 1, recordedAt: '2026-12-22T10:00:00.000Z', preparerId: ownerId, reviewerId: null, canPrepare: false, canReview: true, outcome: 'PENDING_REVIEW',
      source: { origin: 'DIRECT', channel: 'Mail', reference: 'Evidence', dispatchReference: 'Sent',
        assessment: 'Original checked', caseRevision: '2' }, confirmedAmount: '1.000000', differenceAmount: null, conclusion: null };
    const approved = { ...detail, canApprove: false, case: { ...row, status: 'APPROVED' }, assessment };
    expect(confirmationDetail(approved, 'detail')).toEqual(approved);
    const receipt = { documentVersionId: id, sha256: token };
    const withOriginal = (original: unknown) => ({ ...approved, assessment: { ...assessment,
      source: { ...assessment.source, original } } });
    expect(confirmationDetail(withOriginal(receipt), 'detail')).toEqual(withOriginal(receipt));
    for (const invalid of [null, { documentVersionId: id }, { ...receipt, sha256: 'bad' }, { ...receipt, documentVersionId: 'bad' }])
      expect(() => confirmationDetail(withOriginal(invalid), 'detail')).toThrow();
    const reminder = { sentOn: '2026-01-05', channel: 'Courier', reference: 'Receipt' };
    const withReminder = (value: unknown) => ({ ...approved, assessment: { ...assessment,
      source: { ...assessment.source, reminder: value } } });
    expect(confirmationDetail(withReminder(reminder), 'detail')).toEqual(withReminder(reminder));
    for (const invalid of [null, { sentOn: '2026-01-05' }, { ...reminder, reference: 'x'.repeat(501) }])
      expect(() => confirmationDetail(withReminder(invalid), 'detail')).toThrow();
    expect(() => confirmationDetail({ ...detail, assessment }, 'detail')).toThrow();
    for (const change of [{ history: [assessment] }, { hasOlder: true }, { reviewerId: ownerId }, { source: null }, { revision: 0 }, { outcome: 'RETURNED_RELIABLE' }])
      expect(() => confirmationDetail({ ...approved, assessment: { ...assessment, ...change } }, 'detail')).toThrow();
  });
  it('limits alternative review to non-critical nonresponses with evidence', () => {
    const source = { origin: 'NO_RESPONSE', channel: 'Mail', reference: 'No reply', dispatchReference: 'Sent',
      assessment: 'Checked inbox', caseRevision: '2', alternative: { procedure: 'Checked settlement', reference: 'Receipt' } };
    const assessment = { history: [], hasOlder: false, revision: 1, recordedAt: '2026-12-22T10:00:00.000Z',
      preparerId: ownerId, reviewerId: null, canPrepare: false, canReview: true, outcome: 'NO_RESPONSE',
      source, confirmedAmount: null, differenceAmount: null, conclusion: null };
    const approved = { ...detail, canApprove: false, case: { ...row, status: 'APPROVED' }, assessment };
    expect(confirmationDetail(approved, 'detail')).toEqual(approved);
    expect(() => confirmationDetail({ ...approved, case: { ...approved.case, critical: true } }, 'detail')).toThrow();
    for (const change of [{ alternative: undefined }, { origin: 'DIRECT' }, { alternative: { procedure: 'Checked settlement' } }])
      expect(() => confirmationDetail({ ...approved, assessment: { ...assessment, source: { ...source, ...change } } }, 'detail')).toThrow();
  });
  it('requires one exact currency and supported areas', () => {
    const page = { nativeManualPreDispatchOnly: true, engagementId: ownerId, page: 0, hasMore: false, outstandingCritical: 0,
      createReviewToken: token, currency: 'QAR', canPrepare: true, canReview: false, canSetCriticality: false, items: [{ ...row, outstanding: true }],
      areaCodes: ['LEGAL', 'PAYABLES', 'RECEIVABLES'] };
    expect(confirmationPage(page, 'page')).toEqual(page);
    for (const item of [row, { ...row, outstanding: false }, { ...row, critical: true, outstanding: true }])
      expect(() => confirmationPage({ ...page, items: [item] }, 'page')).toThrow();
    const reviewed = { ...row, critical: true, status: 'APPROVED', outstanding: false };
    expect(confirmationPage({ ...page, items: [reviewed] }, 'page').items).toEqual([reviewed]);
    expect(() => confirmationPage({ ...page, currency: 'USD' }, 'page')).toThrow();
    // R23-D05: bank and custodian confirmations are part of the register.
    const areas = ['CASH_BANK', 'INVENTORY', 'INVESTMENTS', 'LEGAL', 'PAYABLES', 'RECEIVABLES'];
    expect(confirmationPage({ ...page, areaCodes: areas }, 'page').areaCodes).toEqual(areas);
    expect(() => confirmationPage({ ...page, areaCodes: ['PAYROLL'] }, 'page')).toThrow();
    expect(areas.filter(criticalByDefault)).toEqual(['CASH_BANK', 'INVESTMENTS', 'LEGAL']);
    expect([confirmationAreaLabel('CASH_BANK'), confirmationAreaLabel('constructor')]).toEqual(['Banks and facilities', 'constructor']);
    expect(nativeConfirmationAmount('-9999999999999.999999')).toBe('-9999999999999.999999');
    expect(nativeConfirmationAmount('10000000000000.000000')).toBeNull();
  });
});
