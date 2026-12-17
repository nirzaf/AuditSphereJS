import { describe, expect, it } from 'vitest';
import { creditHistory, creditReceipt, decodeCreditPreview, nativeCreditSetup, sourceAmount, units } from './native-credit-contracts';

describe('Native linked credit preview and receipt', () => {
  const id = (n: number) => '10000000-0000-4000-8000-00000000000' + n;
  const digest = 'a'.repeat(64), client = id(1), actor = id(2), maker = id(3), creditNoteId = id(4), invoiceId = id(5), periodId = id(6),
    submissionId = id(7), command = id(8), originalSubmissionId = id(9);
  const line = { lineNumber: 1, originalLineNumber: 1, accountCode: '410', accountId: id(2), debit: '1.250001',
    credit: '0.000000', creditAmount: '1.250001' };
  const manifest = { version: 'client-sales-credit-v1', creditNoteId, invoiceId, periodId, currency: 'QAR', creditNoteReference: 'Synthetic',
    originalSubmissionId, originalOpenItemId: id(3), originalTaxTreatment: 'NONE', originalManifestHash: digest, postingDate: '2026-01-02',
    reason: 'Correction', sourceBasis: 'Synthetic declared basis', sourceReceiptId: null, sourceReceiptHash: null, totalCredit: '1.250001',
    lines: [line, { ...line, lineNumber: 2, originalLineNumber: 0, accountCode: '111', accountId: id(6), debit: '0.000000', credit: '1.250001' }] };
  const dto = { nativeCreditReturnOnly: true, clientId: client, creditNoteId, invoiceId, periodId, digest, makerId: maker,
    submissionId, journalId: id(8), journalRevision: '2', canReturn: true, canPost: false, postingBlock: 'No credit posting', manifest };
  it('keeps exact fixed-six strings and omits unconfirmed capabilities', () => {
    expect(units('9999999999999.999999')).toBe(9999999999999999999n);
    expect(() => units(1.250001)).toThrow();
    expect(() => units('1.25')).toThrow();
    expect(sourceAmount('1.25')).toBe('1.250000');
    expect(() => nativeCreditSetup({ canSubmitSales: true })).toThrow();
  });
  it('declines self review, altered origin, unsupported posting, and unbalanced lines', () => {
    expect(decodeCreditPreview(dto, 'sales', client, actor, submissionId).total).toBe('1.250001');
    expect(() => decodeCreditPreview(dto, 'sales', client, maker, submissionId)).toThrow();
    expect(() => decodeCreditPreview({ ...dto, canPost: true }, 'sales', client, actor, submissionId)).toThrow();
    expect(() => decodeCreditPreview({ ...dto, invoiceId: id(1) }, 'sales', client, actor, submissionId)).toThrow();
    expect(() => decodeCreditPreview({ ...dto, manifest: { ...manifest, lines: [{ ...line, debit: '2.250001' }, manifest.lines[1]] } },
      'sales', client, actor, submissionId)).toThrow();
  });
  it('requires independent approval capability and accepts exact posted credit origin only', () => {
    const approve = { ...dto, nativeCreditReturnOnly: false, nativeCreditPosting: true, canPost: true, postingBlock: null };
    expect(decodeCreditPreview(approve, 'sales', client, actor, submissionId).canApprove).toBe(true);
    expect(() => decodeCreditPreview({ ...approve, nativeCreditReturnOnly: true }, 'sales', client, actor, submissionId)).toThrow();
    expect(() => decodeCreditPreview({ ...approve, canPost: false }, 'sales', client, actor, submissionId)).toThrow();
    const row = { ...approve, state: 'POSTED', creditNoteReference: 'Approved retained credit', amount: '1.250001', currency: 'QAR',
      decision: 'APPROVE', decisionReason: 'Independent approval', unappliedCustomerCredit: true };
    expect(creditHistory([row], 'sales')[0].state).toBe('POSTED');
    expect(() => creditHistory([{ ...row, unappliedCustomerCredit: false }], 'sales')).toThrow();
    expect(() => creditHistory([{ ...row, journalId: null }], 'sales')).toThrow();
  });
  it('binds actor, command and original/submission to return-only recovery and excludes financial history', () => {
    const pending = { actor, client, side: 'sales' as const, kind: 'REVIEW' as const, command, credit: creditNoteId, invoice: invoiceId, submission: submissionId };
    const receipt = { actorUserId: actor, commandId: command, creditNoteId, invoiceId, submissionId, kind: 'REVIEW',
      outcome: 'RETURNED', decisionId: id(6), intentHash: digest };
    expect(creditReceipt(receipt, pending)).toBe(submissionId);
    expect(() => creditReceipt({ ...receipt, actorUserId: maker }, pending)).toThrow();
    expect(() => creditReceipt({ ...receipt, outcome: 'POSTED' }, pending)).toThrow();
    expect(() => creditHistory([{ nativeCreditReturnOnly: true, state: 'POSTED' }], 'sales')).toThrow();
  });
});
