import { describe, expect, it } from 'vitest';
import { nativeLedgerCaptureSetup, verifyNativeCapture } from './native-ledger-capture';
const id = (n: number) => '10000000-0000-4000-8000-00000000000' + n;
describe('Native ledger capture authority and actor-owned seal proof', () => {
  const identity = 'a'.repeat(64), manifest = 'b'.repeat(64), rows = 'c'.repeat(64);
  const proof = { kind: 'TB' as const, actor: id(1), client: id(2), engagement: id(3), period: id(4),
    requestId: id(5), identity, manifest, rows, dataset: null };
  const tb = { datasetId: id(6), clientId: id(2), engagementId: id(3), periodId: id(4), asOfDate: '2026-01-02',
    legalEntityKey: 'SYNTHETIC', bookScope: 'PERIOD_LEDGER_NO_BOOK', sourceKind: 'Native', activityOnly: false, rowCount: 1,
    sourceIdentityHash: identity, manifestHash: manifest, generatedRowsHash: rows, validationStatus: 'Pending',
    isCurrent: true, currentnessBlocker: null, capturedByUserId: id(1), createdAt: '2026-01-02T00:00:00Z' };
  it('does not enable implicitly or with a missing engagement', () => {
    expect(nativeLedgerCaptureSetup({ canCapture: true, engagementId: id(3), periods: [{}] })).toEqual({ canCapture: true, engagementId: id(3), periods: [{}] });
    expect(() => nativeLedgerCaptureSetup({ canCapture: false, engagementId: id(3) })).toThrow();
    expect(() => nativeLedgerCaptureSetup({ canCapture: true, engagementId: '00000000-0000-0000-0000-000000000000', periods: [{}] })).toThrow();
  });
  it('requires the exact full capture, actor, period and preview hashes', () => {
    expect(verifyNativeCapture(tb, proof)).toEqual(tb);
    expect(() => verifyNativeCapture({ ...tb, activityOnly: true }, proof)).toThrow();
    expect(() => verifyNativeCapture({ ...tb, manifestHash: identity }, proof)).toThrow();
    expect(() => verifyNativeCapture({ ...tb, capturedByUserId: id(7) }, proof)).toThrow();
    expect(() => verifyNativeCapture({ ...tb, periodId: id(7) }, proof)).toThrow();
  });
});
