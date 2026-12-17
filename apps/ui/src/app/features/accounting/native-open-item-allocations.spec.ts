import { describe, expect, it } from 'vitest';
import { allocationFingerprint, allocationPreview, matchAllocationReceipt, nativePrincipals } from './native-open-item-allocation-contracts';

const id = (n: number) => '10000000-0000-4000-8000-00000000000' + n;
describe('Native linked allocations', () => {
  const clientId = id(1), periodId = id(2), actor = id(3), party = id(4), credit = id(5), invoice = id(6), submissionId = id(7), commandId = id(8);
  const cutoff = '2026-01-02';
  const setup = { canPrepare: true, canReview: true, periodId, start: '2026-01-01', end: '2026-12-31', currency: 'QAR' };
  const row = { counterpartyId: party, counterpartyName: 'Synthetic', currency: 'QAR', asOfDate: cutoff,
    appliedAmount: '0.600001', status: 'PARTIAL', nativeInvoiceOnly: false, nativeInvoiceAndCreditOnly: true, nativeLinkedAllocationOnly: true,
    allocationBasis: 'CURRENT_APPROVED_NATIVE_LINKED_ALLOCATIONS_ON_VISIBLE_PRINCIPALS' };
  const source = { ...row, kind: 'PURCHASE_CREDIT', openItemId: credit, sourceDocumentId: id(9), originalOpenItemId: invoice,
    originalAmount: '1.250001', openAmount: '0.650000', dueDate: null };
  const target = { ...row, kind: 'PURCHASE_INVOICE', openItemId: invoice, sourceDocumentId: id(8),
    originalAmount: '12.500000', openAmount: '11.899999', dueDate: '2026-12-31' };
  const line = { lineNumber: 1 as const, targetKind: 'PURCHASE_INVOICE' as const, targetOpenItemId: invoice, amount: '0.600001', reversesAllocationLineId: null };
  const digest = 'a'.repeat(64);
  const preview = { nativeLinkedAllocationOnly: true, clientId, periodId, submissionId, digest,
    disposition: 'ALLOCATE', sourceKind: 'PURCHASE_CREDIT', sourceItemId: credit, counterpartyId: party, currency: 'QAR',
    sourceOriginalAmount: '1.250001', sourceAvailableAmount: '1.250001', lines: [line], targetAvailableAmounts: ['12.500000'],
    canApprove: true, canReturn: true, postingBlock: null, makerId: id(9) };
  it('requires an exact visible linked same-party invoice and preserves amounts', () => {
    expect(nativePrincipals([source, target], setup, cutoff).map(row => row.open)).toEqual(['0.650000', '11.899999']);
    expect(() => nativePrincipals([source, { ...target, counterpartyId: id(9) }], setup, cutoff)).toThrow();
    expect(() => nativePrincipals([source, { ...target, kind: 'SALES_INVOICE' }], setup, cutoff)).toThrow();
    expect(() => nativePrincipals([source], setup, cutoff)).toThrow();
  });
  it('resolves a fresh independent review only and rejects unsupported settlements', () => {
    expect(allocationPreview(preview, clientId, setup, actor, submissionId).line).toEqual(line);
    expect(() => allocationPreview({ ...preview, makerId: actor }, clientId, setup, actor, submissionId)).toThrow();
    expect(() => allocationPreview({ ...preview, sourceKind: 'SUPPLIER_PAYMENT' }, clientId, setup, actor, submissionId)).toThrow();
    expect(() => allocationPreview({ ...preview, lines: [line, line] }, clientId, setup, actor, submissionId)).toThrow();
  });
  it('matches a retained exact command rather than replaying a missing result', async () => {
    const reason = 'Synthetic independent return';
    const ref = { actor, client: clientId, period: periodId, kind: 'REVIEW' as const, command: commandId, digest, submission: submissionId,
      source: credit, target: invoice, disposition: 'ALLOCATE' as const, decision: 'RETURN' as const, fingerprint: await allocationFingerprint([reason]) };
    const receipt = { clientId, actorUserId: actor, kind: 'REVIEW', disposition: 'ALLOCATE', sourceItemId: credit, sourceKind: 'PURCHASE_CREDIT',
      decision: 'RETURN', decisionReason: reason, lines: [line], intentHash: digest, previewDigest: digest,
      commandId, submissionId, outcome: 'RETURNED', decisionId: id(9) };
    await expect(matchAllocationReceipt({ found: true, receipt }, ref, true)).resolves.toBe(submissionId);
    await expect(matchAllocationReceipt({ found: true, receipt: { ...receipt, actorUserId: id(9) } }, ref, true)).rejects.toThrow();
    await expect(matchAllocationReceipt({ found: true, receipt: { ...receipt, decisionReason: 'Changed reason' } }, ref, true)).rejects.toThrow();
    await expect(matchAllocationReceipt({ found: false, receipt: null }, ref, true)).rejects.toThrow();
  });
});
