import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { ClientLogins } from './client-logins';

const guid = (n: number) => `${n}`.repeat(8) + '-1111-4111-8111-111111111111';
const [gulf, other, noor, mona, year1, year2, login, place1, place2] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(guid) as [string, string, string, string, string, string, string, string, string];
const url = (client: string) => `/api/ui/administration/client-logins/${client}`;
const engagement = (id: string, year: number, stage: string) => ({ id, serviceRoute: 'FinancialStatementAudit', periodStart: `${year}-01-01`, periodEnd: `${year}-12-31`, stage });
const noorsLogin = (more: object = {}) => ({ id: login, email: 'noor@gulf.example', contactId: noor, contactName: 'Noor Haddad', state: 'ACTIVE', addressChanged: false, codes: 'READY',
  lastSignInAt: '2027-01-05T06:00:00.000Z', link: null, linkValidUntil: null,
  places: [{ id: place1, engagementId: year1, version: 3, state: 'OPEN' }, { id: place2, engagementId: year2, version: 1, state: 'NOT_STARTED' }], ...more });
const answer = (more: object = {}) => ({ clientId: gulf, clientName: 'Gulf Trading WLL', archived: false, sendsEmail: true,
  engagements: [engagement(year1, 2026, 'OPEN'), engagement(year2, 2027, 'NOT_STARTED')],
  contacts: [{ id: noor, name: 'Noor Haddad', email: 'noor@gulf.example' }, { id: mona, name: 'Mona Saleh', email: 'mona@gulf.example' }], logins: [], ...more });

describe('client logins', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  async function setup() {
    TestBed.configureTestingModule({ imports: [ClientLogins], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: gulf, firmId: gulf, generation: '1', staff: true });
    const fixture = TestBed.createComponent(ClientLogins), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('clients', [{ id: gulf, name: 'Gulf Trading WLL' }, { id: other, name: 'Other WLL' }]);
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    await settle();
    const enter = async (selector: string, value: string) => {
      const field = host.querySelector<HTMLSelectElement | HTMLTextAreaElement>(selector)!;
      field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    };
    const button = (name: string) => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name)!;
    const click = async (name: string) => { button(name).click(); await settle(); };
    const read = async (value: object, client = gulf) => { http.expectOne(url(client)).flush(value); await settle(); };
    const text = () => host.textContent!.replace(/\s+/g, ' ');
    return { http, host, settle, enter, button, click, read, text };
  }

  it('opens a login for one contact and one engagement, and says that the link goes out by e-mail', async () => {
    const { http, host, settle, enter, button, click, read, text } = await setup();
    expect(host.querySelector('form')).toBeNull();
    await enter('#login-client', gulf);
    await read(answer());
    expect(text()).toContain('No contact of Gulf Trading WLL has a login yet.');
    expect([...host.querySelectorAll('#login-engagement option')].map(o => o.textContent)).toEqual(['Choose an engagement',
      'Financial Statement Audit · 2026-01-01 to 2026-12-31', 'Financial Statement Audit · 2027-01-01 to 2027-12-31 (not activated yet)']);
    expect(button('Open login').disabled).toBe(true);
    await enter('#login-contact', noor); await enter('#login-engagement', year1);
    await click('Open login');
    const request = http.expectOne({ method: 'POST', url: url(gulf) + '/places' });
    expect(request.request.body).toEqual({ contactId: noor, engagementId: year1 });
    request.flush({ value: { loginId: login, link: 'EMAILED' } }); await settle();
    await read(answer({ logins: [noorsLogin({ state: 'NO_PASSWORD', lastSignInAt: null, link: { state: 'QUEUED', code: null, at: '2027-01-05T06:00:00.000Z' } })] }));
    expect(text()).toContain('Their sign-in link goes out by e-mail.');
    expect(text()).toContain('noor@gulf.example · Sign-in not set up yet · Last sign-in never');
    expect(text()).toContain('A sign-in link waits to go out by e-mail (requested 05 Jan 2027, 09:00 Doha time).');
    expect(host.querySelector<HTMLSelectElement>('#login-contact')!.value).toBe('');
  });

  it('shows a link to hand over once, and never beside another client', async () => {
    const { http, host, settle, enter, click, read, text } = await setup();
    await enter('#login-client', gulf);
    await read(answer({ sendsEmail: false, logins: [noorsLogin()] }));
    await click('Show a new sign-in link for noor@gulf.example');
    const request = http.expectOne({ method: 'POST', url: url(gulf) + '/links' });
    expect(request.request.body).toEqual({ loginId: login, newPhone: false });
    request.flush({ value: { link: 'https://firm.example/portal#invitation=abc', validUntil: '2027-01-06T06:00:00.000Z' } }); await settle();
    await read(answer({ sendsEmail: false, logins: [noorsLogin({ link: { state: 'HANDED_OVER', code: null, at: '2027-01-05T06:00:00.000Z' }, linkValidUntil: '2027-01-06T06:00:00.000Z' })] }));
    expect(host.querySelector('code')!.textContent).toBe('https://firm.example/portal#invitation=abc');
    expect(text()).toContain('It is shown once, works once');
    await enter('#login-client', other);
    await read(answer({ clientId: other, clientName: 'Other WLL', contacts: [], engagements: [] }), other);
    expect(host.querySelector('code')).toBeNull();
    expect(text()).toContain('This client has no active contact.');
  });

  it('ends the codes of a lost phone after a second look, and tells about wrong codes', async () => {
    const { http, host, settle, enter, button, click, read, text } = await setup();
    await enter('#login-client', gulf);
    await read(answer({ logins: [noorsLogin({ codes: 'PAUSED' })] }));
    expect(text()).toContain('Several wrong codes in a row. Someone may know the password.');
    await click('End the login noor@gulf.example');
    await click('New phone for noor@gulf.example');
    expect(host.querySelector('#ending-reason')).toBeNull();
    expect(text()).toContain('First make sure that the request comes from them');
    http.expectNone({ method: 'POST' });
    await click('E-mail a link for a new phone');
    const request = http.expectOne({ method: 'POST', url: url(gulf) + '/links' });
    expect(request.request.body).toEqual({ loginId: login, newPhone: true });
    request.flush({ value: { link: null, validUntil: null } }); await settle();
    await read(answer({ logins: [noorsLogin({ state: 'NO_PASSWORD' })] }));
    expect(text()).toContain('A new sign-in link goes out by e-mail. Earlier links stop working.');
    expect(button('E-mail a link for a new phone')).toBeUndefined();
    expect(text()).not.toContain('wrong codes');
  });

  it('ends one engagement or the whole login with a reason, and explains a refusal', async () => {
    const { http, host, settle, enter, button, click, read, text } = await setup();
    await enter('#login-client', gulf);
    await read(answer({ logins: [noorsLogin()] }));
    await click('End Financial Statement Audit · 2026-01-01 to 2026-12-31 for noor@gulf.example');
    expect(button('End this engagement').disabled).toBe(true);
    await enter('#ending-reason', 'Noor moved to another department');
    await click('End this engagement');
    const first = http.expectOne({ method: 'POST', url: url(gulf) + '/end' });
    expect(first.request.body).toEqual({ loginId: login, place: { id: place1, version: 3 }, reason: 'Noor moved to another department' });
    first.flush({ code: 'revision.stale', message: 'This login changed. Review it again.' }, { status: 409, statusText: 'Conflict' }); await settle();
    await read(answer({ logins: [noorsLogin()] }));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('This record changed since you loaded it.');
    expect(host.querySelector('#ending-reason')).toBeNull();

    await click('End the login noor@gulf.example');
    expect(host.querySelector<HTMLTextAreaElement>('#ending-reason')!.value).toBe('');
    await enter('#ending-reason', 'Noor left the company');
    [...host.querySelectorAll('button')].find(b => b.type === 'submit' && b.textContent!.trim() === 'End login')!.click(); await settle();
    const second = http.expectOne({ method: 'POST', url: url(gulf) + '/end' });
    expect(second.request.body).toEqual({ loginId: login, place: null, reason: 'Noor left the company' });
    second.flush({ value: { loginId: login } }); await settle();
    await read(answer({ logins: [noorsLogin({ state: 'ENDED', places: [{ id: place1, engagementId: year1, version: 4, state: 'ENDED' }] })] }));
    expect(text()).toContain('The login has ended.');
    expect(button('End the login noor@gulf.example')).toBeUndefined();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('offers no link for a contact with another address, a stopped contact or without an open engagement', async () => {
    const { enter, button, read, text } = await setup();
    await enter('#login-client', gulf);
    await read(answer({ logins: [noorsLogin({ addressChanged: true }),
      noorsLogin({ id: place1, email: 'mona@gulf.example', state: 'CONTACT_INACTIVE' }),
      noorsLogin({ id: place2, email: 'ali@gulf.example', places: [{ id: place2, engagementId: year2, version: 1, state: 'NOT_STARTED' }] }),
      noorsLogin({ id: year1, email: 'omar@gulf.example', places: [{ id: year2, engagementId: year1, version: 1, state: 'RELEASED' }] })] }));
    expect(text()).toContain('The contact has another e-mail address now.');
    expect(button('E-mail a new sign-in link to noor@gulf.example')).toBeUndefined();
    expect(button('E-mail a new sign-in link to mona@gulf.example')).toBeUndefined();
    expect(button('E-mail a new sign-in link to ali@gulf.example').disabled).toBe(true);
    // After the release a contact may still need to sign in for the final documents.
    expect(text()).toContain('Only the final documents, until the engagement file closes');
    expect(button('E-mail a new sign-in link to omar@gulf.example').disabled).toBe(false);
    expect(button('End the login mona@gulf.example').disabled).toBe(false);
  });
});
