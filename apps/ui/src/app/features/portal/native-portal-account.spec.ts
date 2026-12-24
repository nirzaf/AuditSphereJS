import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { NativePortalAccount, portalTermsState } from './native-portal-account';
import { portalActivityPage } from './activity';

describe('Native exact portal account', () => {
  it('validates exact presentation or explicit unavailability and refuses contradictory consent', () => {
    const enabled = { available: true, completed: false, termsVersion: 'synthetic-test-171', termsDigest: 'a'.repeat(64), termsText: 'Synthetic only.' };
    expect(portalTermsState(enabled, 'terms').termsVersion).toBe('synthetic-test-171');
    expect(() => portalTermsState({ ...enabled, completed: true }, 'terms')).toThrow();
    expect(() => portalTermsState({ ...enabled, available: false }, 'terms')).toThrow();
    expect(portalTermsState({ available: false, completed: false, termsVersion: null, termsDigest: null, termsText: null }, 'terms').available).toBe(false);
  });
  it('accepts the terms for the engagement that is shown', async () => {
    TestBed.configureTestingModule({ imports: [NativePortalAccount], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const [current, other] = ['a1', 'a2'].map(end => ({ id: '00000000-0000-4000-8000-0000000000' + end, clientName: 'Synthetic', serviceRoute: null, periodStart: null, periodEnd: null }));
    TestBed.inject(SessionService).current.set({ userId: current.id, firmId: other.id, generation: '1', staff: false, nativePortalAccount: true,
      engagementId: current.id, engagements: [current, other] });
    const fixture = TestBed.createComponent(NativePortalAccount), root = fixture.nativeElement as HTMLElement, http = TestBed.inject(HttpTestingController);
    await fixture.whenStable();
    // SHA-256 of the text: the page checks it before it offers the terms.
    const termsDigest = '4f7301c8599d75d99b9886fc6558e3cdcdf140e4f0e0b09d70bb8a15b36293dc';
    http.expectOne('/api/ui/portal/first-sign-in').flush({ available: true, completed: false, termsVersion: '2026-1', termsDigest, termsText: 'Synthetic only.' });
    await expect.poll(() => root.textContent).toContain('You accept these terms separately for each of your engagements.');
    root.querySelector('input')!.click();
    await fixture.whenStable();
    [...root.querySelectorAll('button')].find(button => button.textContent.trim() === 'Accept exact portal terms')!.click();
    expect(http.expectOne({ method: 'POST', url: '/api/ui/portal/first-sign-in' }).request.body)
      .toEqual({ acknowledged: true, termsDigest, engagementId: current.id });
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
