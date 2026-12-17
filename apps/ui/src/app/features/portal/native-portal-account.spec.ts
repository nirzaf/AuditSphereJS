import { describe, expect, it } from 'vitest';
import { portalTermsState } from './native-portal-account';
import { portalActivityPage } from './activity';

describe('Native exact portal account', () => {
  it('validates exact presentation or explicit unavailability and refuses contradictory consent', () => {
    const enabled = { available: true, completed: false, termsVersion: 'synthetic-test-171', termsDigest: 'a'.repeat(64), termsText: 'Synthetic only.' };
    expect(portalTermsState(enabled, 'terms').termsVersion).toBe('synthetic-test-171');
    expect(() => portalTermsState({ ...enabled, completed: true }, 'terms')).toThrow();
    expect(() => portalTermsState({ ...enabled, available: false }, 'terms')).toThrow();
    expect(portalTermsState({ available: false, completed: false, termsVersion: null, termsDigest: null, termsText: null }, 'terms').available).toBe(false);
  });
  it('rejects unsupported events in restricted portals', () => {
    const id = '11111111-1111-4111-8111-111111111111', at = '2026-01-01T00:00:00Z';
    const item = { key: 'PAYMENT_RECEIPT:' + id, at, kind: 'PAYMENT_RECEIPT', label: 'Payment receipt date recorded', title: 'Payment receipt',
      actorLabel: null, targetKind: 'payment-receipt', targetId: id, context: { clientLegalName: 'Synthetic', serviceRoute: null, periodStart: null, periodEnd: null } };
    const page = { nativeFinanceActivityOnly: true, snapshotAtUtc: at, pageSize: 25, items: [item], hasMore: false, nextCursor: null };
    expect(portalActivityPage(page, 'activity').items).toHaveLength(1);
    expect(() => portalActivityPage({ ...page, items: [{ ...item, label: 'Payment cleared' }] }, 'activity')).toThrow();
  });
});
