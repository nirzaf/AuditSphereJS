import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { EngagementPartner } from './engagement-partner';

const id = '11111111-1111-4111-8111-111111111111', client = '22222222-2222-4222-8222-222222222222', pat = '33333333-3333-4333-8333-333333333333', sam = '44444444-4444-4444-8444-444444444444';
const url = `/api/ui/engagements/${id}/partner`, command = `/api/ui/engagements/${id}/staffing`;
const candidates = [
  { userId: pat, name: 'Pat Partner', problem: null }, { userId: sam, name: 'Sam Partner', problem: null },
  { userId: client, name: 'Noor New', problem: 'CERTIFICATION' }, { userId: id, name: 'Ali Accounts', problem: 'SEPARATE_TEAM' },
];
const choice = (more: object = {}) => ({ engagementId: id, clientId: client, clientName: 'Gulf Trading WLL', serviceRoute: 'FinancialStatementAudit', periodStart: '2026-01-01',
  periodEnd: '2026-12-31', canOpenClient: true, partner: null, candidates, ...more });

describe('the first Engagement Partner of an engagement', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  async function setup() {
    TestBed.configureTestingModule({ imports: [EngagementPartner], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id })) } }] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    const fixture = TestBed.createComponent(EngagementPartner), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    document.body.append(host);
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    fixture.detectChanges();
    const read = async (value: object) => { http.expectOne(url).flush(value); await settle(); };
    const pick = async (userId: string) => {
      const select = host.querySelector<HTMLSelectElement>('#engagement-partner')!;
      select.value = userId; select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    };
    const review = () => host.querySelector<HTMLInputElement>('#partner-reviewed')!;
    const button = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    return { http, host, settle, read, pick, review, button };
  }

  it('names the reason for everyone who cannot be chosen and records one reviewed choice', async () => {
    const { http, host, settle, read, pick, review, button } = await setup();
    await read(choice());
    expect([...host.querySelectorAll('option')].map(option => [option.textContent, option.disabled])).toEqual([
      ['Choose a partner', false], ['Pat Partner', false], ['Sam Partner', false], ['Noor New (no verified certification)', true], ['Ali Accounts (works on a service that needs a separate team)', true]]);
    expect(host.textContent).toContain('Financial Statement Audit');
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/app/clients/' + client);
    await pick(sam); review().click(); await settle();
    expect(button().disabled).toBe(false);
    // The review was about the other person.
    await pick(pat);
    expect(review().checked).toBe(false); expect(button().disabled).toBe(true);
    review().click(); await settle();
    button().click(); await settle();
    const request = http.expectOne({ method: 'POST', url: command });
    expect(request.request.body).toEqual({ userId: pat, level: 'ENGAGEMENT_PARTNER', reviewedClientSiteAccess: true });
    expect(button().disabled).toBe(true);
    request.flush({ id: client }); await settle();
    await read(choice({ partner: 'Pat Partner', candidates: [] }));
    expect(host.querySelector('form')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Pat Partner is the Engagement Partner');
  });

  it('explains a refusal and shows the recorded partner after an unknown outcome', async () => {
    const { http, host, settle, read, pick, review, button } = await setup();
    await read(choice());
    const send = async () => { await pick(pat); review().click(); await settle(); button().click(); await settle(); return http.expectOne({ method: 'POST', url: command }); };
    (await send()).flush({ code: 'staffing.independence' }, { status: 400, statusText: 'Bad Request' }); await settle();
    await read(choice());
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('needs a separate team');
    expect(review().checked).toBe(false);
    (await send()).flush(null, { status: 503, statusText: 'Unavailable' }); await settle();
    await read(choice({ partner: 'Pat Partner', candidates: [] }));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('Pat Partner is the Engagement Partner');
  });

  it('says what is missing when nobody can be chosen', async () => {
    const { http, host, settle, read } = await setup();
    await read(choice({ candidates: [], canOpenClient: false }));
    expect(host.textContent).toContain('An administrator adds staff and their rights.');
    expect(host.querySelector('form')).toBeNull(); expect(host.querySelector('a')).toBeNull();
    TestBed.inject(SessionService).current.set({ userId: pat, firmId: id, generation: '1', staff: true }); await settle();
    http.expectOne(url).flush({ code: 'scope.denied', message: 'This engagement already has an approver, who manages its team.' }, { status: 403, statusText: 'Forbidden' }); await settle();
    expect(host.textContent).toContain('There is nothing to choose here');
    expect(host.textContent).not.toContain('Gulf Trading WLL');
  });
});
