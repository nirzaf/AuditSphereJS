import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { SessionService, type PortalEngagement } from './session';
import { PortalEngagementSwitch } from './portal-engagement-switch';

@Component({ template: '' })
class Page {}

const [audit, review, group] = [
  { id: '00000000-0000-0000-0000-0000000000a1', clientName: 'Gulf Trading WLL', serviceRoute: 'FinancialStatementAudit', periodStart: '2027-01-01', periodEnd: '2027-12-31' },
  { id: '00000000-0000-0000-0000-0000000000a2', clientName: 'Gulf Trading WLL', serviceRoute: 'FinancialStatementAudit', periodStart: '2026-01-01', periodEnd: '2026-12-31' },
  { id: '00000000-0000-0000-0000-0000000000a3', clientName: 'Gulf Holding WLL', serviceRoute: null, periodStart: null, periodEnd: null },
] satisfies PortalEngagement[];
const signedIn = (engagementId: string, engagements: PortalEngagement[]) => ({ userId: '00000000-0000-0000-0000-000000000001',
  firmId: '00000000-0000-0000-0000-000000000010', generation: '1', staff: false, nativePortalAccount: true, engagementId, engagements });

describe('PortalEngagementSwitch', () => {
  const leave = signal(true);
  async function render(engagements: PortalEngagement[], url = '/portal/account') {
    leave.set(true);
    TestBed.configureTestingModule({ imports: [PortalEngagementSwitch], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([
      { path: 'portal', component: Page }, { path: 'portal/account', component: Page, canDeactivate: [() => leave()] },
    ])] });
    const session = TestBed.inject(SessionService), router = TestBed.inject(Router), http = TestBed.inject(HttpTestingController);
    await router.navigateByUrl(url);
    session.current.set(signedIn(audit.id, engagements));
    const fixture = TestBed.createComponent(PortalEngagementSwitch), root = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    const text = () => root.textContent.replace(/\s+/g, ' ').trim();
    return { fixture, root, session, router, http, text, button: () => root.querySelector('button')! };
  }
  /** Lets the pending promises run up to the next request. */
  const settle = () => new Promise(done => setTimeout(done));
  afterEach(() => { TestBed.inject(HttpTestingController).verify(); TestBed.resetTestingModule(); });

  it('stays away while there is nothing to choose', async () => {
    expect((await render([audit])).text()).toBe('');
  });

  it('names the engagement the portal shows and opens another one from the start page', async () => {
    const { fixture, root, session, router, http, text, button } = await render([audit, review, group]);
    expect(text()).toContain('Current engagementGulf Trading WLLFinancial Statement Audit · 2027-01-01 to 2027-12-31');
    const select = root.querySelector('select')!;
    expect([...select.options].map(option => option.text)).toEqual(['Financial Statement Audit · 2026-01-01 to 2026-12-31', 'Gulf Holding WLL · Engagement']);
    select.value = group.id;
    select.dispatchEvent(new Event('input'));
    button().click();
    await settle();
    expect(router.url).toBe('/portal');
    const choice = http.expectOne('/api/ui/portal/session/engagement');
    expect(choice.request.body).toEqual({ engagementId: group.id });
    choice.flush({ value: true });
    await settle();
    http.expectOne('/api/ui/session').flush(signedIn(group.id, [audit, review, group]));
    await settle();
    await fixture.whenStable();
    expect(session.current()?.engagementId).toBe(group.id);
    expect(text()).toContain('Current engagementGulf Holding WLLEngagement');
    expect(root.querySelector('[role=alert]')).toBeNull();
  });

  it('says so when the engagement did not open', async () => {
    const { fixture, http, text, button } = await render([audit, review], '/portal');
    button().click();
    await settle();
    http.expectOne('/api/ui/portal/session/engagement').flush({ code: 'access.denied' }, { status: 403, statusText: 'Forbidden' });
    await settle();
    http.expectOne('/api/ui/session').flush(signedIn(audit.id, [audit, review]));
    await settle();
    await fixture.whenStable();
    expect(text()).toContain('The engagement could not be opened. Try again.');
    expect(button().disabled).toBe(false);
  });

  it('keeps the engagement when the client stays on a page with unsaved work', async () => {
    const { router, button } = await render([audit, review]);
    leave.set(false);
    button().click();
    await settle();
    expect(router.url).toBe('/portal/account');
  });
});
