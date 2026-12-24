import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';

describe('protected shell', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('keeps setup polling separate and resumes workspace checks on focus outside setup', () => {
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const path = vi.spyOn(TestBed.inject(Location), 'path').mockReturnValue('/setup/microsoft365?from=installation');
    const http = TestBed.inject(HttpTestingController);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const fixture = TestBed.createComponent(App);
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(10_000);
      http.expectNone('/api/ui/session');
      path.mockReturnValue('/app');
      window.dispatchEvent(new Event('focus'));
      http.expectOne('/api/ui/session').flush({}, { status: 401, statusText: 'Unauthorized' });
      fixture.destroy();
      http.verify();
    } finally {
      vi.useRealTimers();
      path.mockRestore();
    }
  });

  it('offers a client with several engagements the way to another one', async () => {
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(App);
    const [current, other] = ['a1', 'a2'].map(end => ({ id: '00000000-0000-0000-0000-0000000000' + end, clientName: 'Gulf Trading WLL',
      serviceRoute: 'FinancialStatementAudit', periodStart: '2026-01-01', periodEnd: '2026-12-31' }));
    TestBed.inject(HttpTestingController).expectOne('/api/ui/session').flush({ userId: current.id, firmId: other.id, generation: '1', staff: false,
      nativePortalAccount: true, engagementId: current.id, engagements: [current, other] });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('audit-portal-engagement-switch select')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('audit-workspace-context')).toBeNull();
    fixture.destroy();
  });

  it('shows no workspace when the session is unavailable', async () => {
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(App);
    TestBed.inject(HttpTestingController)
      .expectOne('/api/ui/session')
      .flush({}, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Access unavailable');
    expect(fixture.nativeElement.querySelector('router-outlet')).toBeNull();
    fixture.destroy();
  });
});
