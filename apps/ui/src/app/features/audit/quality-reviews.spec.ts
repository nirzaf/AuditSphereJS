import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { QualityReviews } from './quality-reviews';

const engagementId = '11111111-1111-4111-8111-111111111111', clientId = '22222222-2222-4222-8222-222222222222';
const list = '/api/ui/quality-reviews?page=1', marker = `/api/ui/quality-reviews/clients/${clientId}/public-interest`;
const applicability = `/api/ui/engagements/${engagementId}/completion/eqr-applicability`;
const row = { engagementId, engagementName: 'Gulf Bank FY2026', clientId, clientName: 'Gulf Bank QPSC', periodEnd: '2026-12-31', state: 'PARTNER_APPROVAL',
  publicInterest: null as { version: number; publicInterest: boolean; category: string | null } | null, status: 'MARKER_NEEDED' };
const page = (item = row, total = 1) => ({ items: [item], page: 1, pageSize: 50, total });
const workspace = (publicInterest: unknown) => ({ current: null, history: [], canRecord: true, reviewersAvailable: true, reviewers: [], publicInterest,
  recordedCriteria: publicInterest ? ['PUBLIC_INTEREST_CLIENT'] : [] });

describe('quality reviews page', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  async function setup() {
    TestBed.configureTestingModule({ imports: [QualityReviews], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: engagementId, firmId: clientId, generation: '1', staff: true });
    const fixture = TestBed.createComponent(QualityReviews), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    fixture.detectChanges();
    const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.includes(name))!;
    return { http, host, settle, button };
  }

  it('assesses the client first, then opens the decision with the criterion the marker establishes', async () => {
    const { http, host, settle, button } = await setup();
    http.expectOne(list).flush(page());
    await settle();
    expect(host.querySelector('tbody')?.textContent).toContain('Assess the client first');
    button('Open').click();
    await settle();
    http.expectOne(applicability).flush(workspace(null));
    await settle();
    expect(host.textContent).toContain('Gulf Bank QPSC: not yet assessed as a public-interest entity.');
    const save = button('Record marker');
    expect(save.disabled).toBe(true);
    const choice = host.querySelector<HTMLSelectElement>('#public-interest-choice')!, rationale = host.querySelector<HTMLTextAreaElement>('#public-interest-rationale')!;
    choice.value = 'BANK'; choice.dispatchEvent(new Event('change', { bubbles: true }));
    rationale.value = 'Central bank licence register.'; rationale.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    save.click();
    const request = http.expectOne({ method: 'POST', url: marker });
    expect(request.request.body).toEqual({ requestKey: expect.any(String), expectedVersion: 0, publicInterest: true, category: 'BANK', rationale: 'Central bank licence register.' });
    request.flush({ id: engagementId, version: 1, publicInterest: true, category: 'BANK' });
    await settle();
    http.expectOne(list).flush(page({ ...row, publicInterest: { version: 1, publicInterest: true, category: 'BANK' }, status: 'DECISION_NEEDED' }));
    http.expectOne(applicability).flush(workspace({ publicInterest: true, category: 'BANK' }));
    await settle();
    expect(host.textContent).toContain('Marker version 1 recorded.');
    expect(host.textContent).toContain('Gulf Bank QPSC: public-interest entity (bank).');
    expect(host.querySelector<HTMLInputElement>('[data-criterion="PUBLIC_INTEREST_CLIENT"]')?.checked).toBe(true);
  });

  it('retries an uncertain marker request unchanged and reports a refusal without repeating it', async () => {
    const { http, host, settle, button } = await setup();
    http.expectOne(list).flush(page({ ...row, publicInterest: { version: 2, publicInterest: true, category: 'LISTED' }, status: 'REVIEW_REQUIRED' }));
    await settle();
    button('Open').click();
    await settle();
    http.expectOne(applicability).flush(workspace({ publicInterest: true, category: 'LISTED' }));
    await settle();
    const choice = host.querySelector<HTMLSelectElement>('#public-interest-choice')!, rationale = host.querySelector<HTMLTextAreaElement>('#public-interest-rationale')!;
    choice.value = 'NONE'; choice.dispatchEvent(new Event('change', { bubbles: true }));
    rationale.value = 'Delisted in 2025.'; rationale.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    button('Record marker').click();
    const first = http.expectOne({ method: 'POST', url: marker });
    expect(first.request.body).toMatchObject({ expectedVersion: 2, publicInterest: false, category: null });
    first.error(new ProgressEvent('error'));
    await settle();
    expect(button('Record marker')).toBeUndefined();
    button('Retry original marker request').click();
    const retry = http.expectOne({ method: 'POST', url: marker });
    expect(retry.request.body).toEqual(first.request.body);
    retry.flush({ code: 'PUBLIC_INTEREST_STALE', message: 'The public-interest marker changed; refresh before recording a new one' }, { status: 409, statusText: 'Conflict' });
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Check the current state before continuing');
    expect(button('Record marker')).toBeDefined();
    http.expectOne(list).flush(page());
    http.expectOne(applicability).flush(workspace(null));
    await settle();
  });

  it('pages through the open audits', async () => {
    const { http, host, settle, button } = await setup();
    http.expectOne(list).flush(page(row, 51));
    await settle();
    expect(host.textContent).toContain('Page 1 of 2 · 51 open audits');
    button('Next page').click();
    await settle();
    http.expectOne('/api/ui/quality-reviews?page=2').flush({ ...page(row, 51), page: 2 });
    await settle();
    expect(button('Next page').disabled).toBe(true);
  });
});
