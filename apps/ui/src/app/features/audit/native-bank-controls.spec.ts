
import { describe, expect, it } from 'vitest';
import { bankReconciliationState, bankSchedulePreview, bankScheduleWorkspace, readBankStatement } from './native-bank-controls-contracts';

const id = '850e8400-e29b-41d4-a716-446655440001';
const periodId = '850e8400-e29b-41d4-a716-446655440002';
const digest = 'a'.repeat(64);
const scope = { nativeBankReconciliationOnly: true, openingVerified: false, statementExternallyVerified: false,
  bankConfirmationEligible: false, currency: 'QAR' };
const retained = { scheduleId: id, kind: 'BANK_STATEMENT', periodId, accountCode: '001',
  asOfDate: '2026-12-31', currency: 'QAR', sourceDigest: digest, signedControlTotal: '100000.000000',
  rows: [{ sourceRowId: 'real-row-1', stableItemId: 'statement-line-1', sourceReference: 'synthetic-reference',
    documentDate: '2026-12-31', sourceDate: '2026-12-31', sourceDateKind: 'STATEMENT_VALUE_DATE',
    description: 'Synthetic money movement', signedAmount: '100000.000000' }],
  status: 'DRAFT', canApprove: true, declaredOpening: '0.000000', declaredClosing: '100000.000000', statementDigest: digest };
const state = { ...scope, engagementId: id, canApprove: true, canPrepare: false, eligiblePeriods: [], schedules: [retained] };

describe('native bank closing-control contracts', () => {
  it('distinguishes posting dates from the statement value date and rejects conflicting aliases', () => {
    for (const change of [{sourceDateKind: 'LEDGER_POSTING_DATE'}, {sourceDate: '2026-12-30'}, {sourceDate: undefined}]) {
      const conflicting = { ...retained, rows: [{ ...retained.rows[0], ...change }] };
      expect(() => bankScheduleWorkspace({ ...state, schedules: [conflicting] }, 'scope')).toThrow();
    }
  });
  it('admits only explicitly limited genuine account controls and fixed-six signed amounts', () => {
    expect(bankScheduleWorkspace(state, 'scope').schedules[0].signedControlTotal).toBe('100000.000000');
    for (const changes of [{ openingVerified: true }, { statementExternallyVerified: true }, { bankConfirmationEligible: true },
      { nativeBankReconciliationOnly: false }, { currency: 'USD' }])
      expect(() => bankScheduleWorkspace({ ...state, ...changes }, 'scope')).toThrow();
    expect(() => bankScheduleWorkspace({ ...state, schedules: [{ ...retained, signedControlTotal: 100000 }] }, 'scope')).toThrow();
    expect(() => bankScheduleWorkspace({ ...state, schedules: [retained, retained] }, 'scope')).toThrow();
    expect(() => bankScheduleWorkspace({ ...state, schedules: [{ ...retained, declaredOpening: '0.000001' }] }, 'scope')).toThrow();
  });

  it('refuses raw statement bytes echoed by preview and does not allow a fabricated provider identity', () => {
    const p = { ...scope, action: 'PREPARE_STATEMENT', engagementId: id, requestId: id, reviewBasis: digest,
      requestHash: digest, canProceed: true, fields: { statementDigest: digest }, schedule: { ...retained, scheduleId: null } };
    expect(bankSchedulePreview(p, 'preview').fields['statementDigest']).toBe(digest);
    expect(() => bankSchedulePreview({ ...p, fields: { ...p.fields, statementCsvBase64: 'AA==' } }, 'preview')).toThrow();
    expect(() => bankSchedulePreview({ ...p, statementExternallyVerified: true }, 'preview')).toThrow();
  });

  it('hashes exact selected bytes and rejects non-ASCII input without transport', async () => {
    const a = await readBankStatement(new File(['abc'], 'synthetic.csv'));
    expect(a.statementCsvBase64).toBe('YWJj');
    expect(a.statementDigest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    await expect(readBankStatement(new File(['\uFEFFabc'], 'synthetic.csv'))).rejects.toThrow();
    await expect(readBankStatement(new File(['abc'], 'synthetic.txt'))).rejects.toThrow();
  });
});

describe('limited reconciliation role and source projection', () => {
  it('requires the exact marker and refuses unknown inspection authority', () => {
    const base = { ...scope, engagementId: id, clientId: periodId, expectedGeneration: '12', reviewBasis: digest,
      canCreate: true, canReview: false, canInspectReconciliations: false, record: null, sources: [], blockers: [] };
    expect(bankReconciliationState(base, 'state').canInspectReconciliations).toBe(false);
    expect(() => bankReconciliationState({ ...base, canInspectReconciliations: null }, 'state')).toThrow();
    expect(() => bankReconciliationState({ ...base, bankConfirmationEligible: true }, 'state')).toThrow();
  });
});
