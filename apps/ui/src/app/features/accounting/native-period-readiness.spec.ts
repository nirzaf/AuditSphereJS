import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { NativePeriodReadiness, decodeNativePeriodReadiness } from './native-period-readiness';

const clientId = '11111111-1111-4111-8111-111111111111';
const periodId = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const base = `/api/ui/accounting/clients/${clientId}/periods`;
const report = { nativePeriodReadinessOnly: true, clientId, periodId, periodCode: '2026-first', periodStatus: 'DRAFT',
  canClose: false, canDecideClose: false, canReopen: false, packageCount: null,
  blockers: [{ code: 'native-journals.unposted', detail: 'Unposted journals remain.' },
    { code: 'period.additional-checks-unavailable', detail: 'Other native close checks are unavailable.' }] };

describe('Native period readiness', () => {
  it('refuses unsupported positive capabilities, false package totals, and missing assessment limitations', () => {
    for (const value of [{ ...report, canClose: true }, { ...report, packageCount: 0 }, { ...report, blockers: [report.blockers[0]] }])
      expect(() => decodeNativePeriodReadiness(value, 'test')).toThrow();
  });

  it('shows authentic blockers without decision controls and clears them on a change of period', () => {
    TestBed.configureTestingModule({ imports: [NativePeriodReadiness],
      providers: [provideHttpClient(), provideHttpClientTesting()] });
    try {
      TestBed.inject(SessionService).current.set({ userId: clientId, firmId: clientId, generation: '1', staff: true });
      const http = TestBed.inject(HttpTestingController), f = TestBed.createComponent(NativePeriodReadiness);
      f.componentRef.setInput('clientId', clientId);
      f.componentRef.setInput('setup', { periodId, canRead: true });
      f.detectChanges(); TestBed.tick();
      http.expectOne(`${base}/${periodId}/readiness`).flush(report);
      f.detectChanges();
      expect(f.nativeElement.textContent).toContain('Unposted journals remain.');
      expect(f.nativeElement.textContent).toContain('No close readiness determination is made.');
      expect(f.nativeElement.querySelectorAll('button')).toHaveLength(1);
      f.componentRef.setInput('setup', { periodId: other, canRead: true });
      f.detectChanges(); TestBed.tick();
      http.expectOne(`${base}/${other}/readiness`).flush(report);
      f.detectChanges();
      expect(f.nativeElement.textContent).not.toContain('Unposted journals remain.');
      http.verify();
    } finally { TestBed.resetTestingModule(); }
  });
});
