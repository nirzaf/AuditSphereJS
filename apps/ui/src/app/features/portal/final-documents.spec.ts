import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { PortalFinalDocuments } from './final-documents';
import { NativePortalWorkspace } from './native-portal-workspace';

const id = '587635b8-c0e9-4339-9a3b-132e1052791c', sha256 = 'a'.repeat(64), manifestSha256 = 'b'.repeat(64);
const list = '/api/ui/portal/bundles';
const bundle = (acknowledgedAt: string | null = null) => ({ id, sha256, manifestSha256, releasedAt: '2027-03-01T09:00:00.000Z', acknowledgedAt,
  engagement: { id, clientName: 'Gulf Trading WLL', serviceRoute: 'STATUTORY_AUDIT', periodStart: '2026-01-01', periodEnd: '2026-12-31' } });

describe('final documents in the client portal', () => {
  function start(engagements?: []) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: false, nativePortalAccount: true, ...(engagements && { engagements }) });
    return TestBed.inject(HttpTestingController);
  }

  it('offers the download and records the receipt of exactly these documents', async () => {
    const http = start(), fixture = TestBed.createComponent(PortalFinalDocuments), page = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    http.expectOne(list).flush({ bundles: [bundle()] });
    await fixture.whenStable();
    expect(page.querySelector('h3')?.textContent).toBe('Gulf Trading WLL · Statutory Audit · 2026-01-01 to 2026-12-31');
    expect(page.querySelector('a')?.getAttribute('href')).toBe(`/api/deliverable-bundles/${id}/download`);
    expect(page.textContent).toContain('01 Mar 2027, 12:00 Doha time');
    page.querySelector('button')!.click();
    const sent = http.expectOne(`/api/ui/portal/bundles/${id}/acknowledge`);
    expect(sent.request.body).toEqual({ contentSha256: sha256, manifestSha256, received: true });
    sent.flush({ value: id });
    await fixture.whenStable();
    http.expectOne(list).flush({ bundles: [bundle('2027-03-02T06:00:00.000Z')] });
    await fixture.whenStable();
    expect(page.textContent).toContain('You confirmed the receipt on 02 Mar 2027, 09:00 Doha time.');
    expect(page.querySelector('button')).toBeNull();
  });

  it('shows nothing before the first release and says when the list is unavailable', async () => {
    const http = start(), fixture = TestBed.createComponent(PortalFinalDocuments), page = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    http.expectOne(list).flush({ bundles: [] });
    await fixture.whenStable();
    expect(page.textContent?.trim()).toBe('');
    TestBed.inject(SessionService).clear();
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '2', staff: false, nativePortalAccount: true });
    await fixture.whenStable();
    http.expectOne(list).flush(null, { status: 503, statusText: 'Unavailable' });
    await fixture.whenStable();
    expect(page.querySelector('[role=alert]')).not.toBeNull();
  });

  it('asks for nothing else once no engagement is open any more', async () => {
    const http = start([]), fixture = TestBed.createComponent(NativePortalWorkspace), page = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    http.expectOne(list).flush({ bundles: [bundle()] });
    await fixture.whenStable();
    http.verify();
    expect(page.textContent).toContain('Final documents');
    expect(page.textContent).not.toContain('Refresh portal workspace');
  });
});
