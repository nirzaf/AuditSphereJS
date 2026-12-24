import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { AccessReview, AccessReviewNotice } from './access-review';

const guid = (n: number) => `${n}`.repeat(8) + '-1111-4111-8111-111111111111';
const [firm, me, sam, mona, gulf, year, closed] = [1, 2, 3, 4, 5, 6, 7].map(guid) as [string, string, string, string, string, string, string];
const url = '/api/ui/administration/access-review', sha = (n: number) => `${n}`.repeat(64);
const right = (scope: string, id: string | null, name: string | null, more: object = {}) => ({ scope, id, name, closed: false, team: null, capabilities: [], from: null, until: null, ...more });
const confirmed = { by: 'Ada Admin', at: '2027-02-01T06:00:00.000Z' };
const administrator = { kind: 'STAFF', id: me, name: 'Ada Admin', email: 'ada@firm.example', role: 'ADMIN', active: true, own: true, shown: [right('FIRM', null, null, { capabilities: ['ADMIN_MANAGE'] })], rights: sha(1), confirmed: null };
const senior = { kind: 'STAFF', id: sam, name: 'Sam Senior', email: 'sam@firm.example', role: 'PREPARER', active: false, own: false, rights: sha(2), confirmed: null, shown: [
  right('CLIENT', gulf, 'Gulf Trading WLL', { capabilities: ['COMMERCIAL_READ'], until: '2027-06-30T21:00:00.000Z' }),
  right('ENGAGEMENT', year, 'Audit 2026', { team: 'PREPARER', capabilities: ['ENGAGEMENT_READ', 'FIELDWORK_WRITE'] }),
  right('ENGAGEMENT', year, 'Tax 2026', { team: 'PREPARER', capabilities: Array.from({ length: 9 }, (_, n) => 'RIGHT_' + n) }),
  right('ENGAGEMENT', closed, 'Audit 2025', { team: 'PREPARER', closed: true })] };
const contact = { kind: 'CLIENT', id: mona, name: 'Mona Saleh', email: 'mona@gulf.example', role: null, active: true, own: false, shown: [right('ENGAGEMENT', year, 'Audit 2026')], rights: sha(3), confirmed: null };
const answer = (more: object = {}) => ({ quarter: '2027-Q1', dueOn: '2027-03-31', missed: [], people: [administrator, senior, contact], completed: [], ...more });
const done = { quarter: '2027-Q1', staff: 2, clientLogins: 1, microsoftCheck: 'Pat checked both sites', by: 'Ada Admin', at: '2027-02-02T06:00:00.000Z' };

describe('quarterly access review', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  async function setup(component: typeof AccessReview | typeof AccessReviewNotice = AccessReview) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: me, firmId: firm, generation: '1', staff: true });
    const fixture = TestBed.createComponent<AccessReview | AccessReviewNotice>(component), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    await settle();
    const button = (name: string) => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name)!;
    const click = async (name: string) => { button(name).click(); await settle(); };
    const read = async (value: object) => { http.expectOne(url).flush(value); await settle(); };
    const text = () => host.textContent!.replace(/\s+/g, ' ');
    return { http, host, settle, button, click, read, text };
  }

  it('shows the rights of every person in words and confirms exactly what was shown', async () => {
    const { http, host, settle, button, click, read, text } = await setup();
    await read(answer({ missed: ['2026-Q4'] }));
    expect(text()).toContain('0 of 3 people confirmed. Due on 31 Mar 2027.');
    expect(text()).toContain('Not completed: quarter 4 of 2026.');
    expect([...host.querySelectorAll(`[aria-labelledby="person-${sam}"] li`)].map(li => li.textContent!.trim())).toEqual([
      'Client Gulf Trading WLL: Commercial read, until 01 Jul 2027, 00:00 Doha time',
      'Engagement Audit 2026, in the team as Preparer: Engagement read, Fieldwork write',
      'Engagement Tax 2026, in the team as Preparer: 9 rightsRight 0, Right 1, Right 2, Right 3, Right 4, Right 5, Right 6, Right 7, Right 8',
      'Engagement Audit 2025 (closed, read only), in the team as Preparer: member of the team without any right']);
    expect(text()).toContain('Disabled account. These rights return if it is enabled again.');
    expect(host.querySelector(`[aria-labelledby="person-${mona}"] li`)!.textContent!.trim()).toBe('Engagement Audit 2026');
    // Nobody confirms their own rights.
    expect(button('Confirm the rights of Ada Admin')).toBeUndefined();
    expect(text()).toContain('Another administrator must confirm your rights.');
    await click('Confirm the rights of Sam Senior');
    const request = http.expectOne({ method: 'POST', url: url + '/confirm' });
    expect(request.request.body).toEqual({ kind: 'STAFF', id: sam, rights: sha(2) });
    request.flush({ value: true }); await settle();
    await read(answer({ people: [administrator, { ...senior, confirmed }, contact] }));
    expect(text()).toContain('The rights of Sam Senior are confirmed.');
    expect(text()).toContain('Confirmed by Ada Admin on 01 Feb 2027, 09:00 Doha time.');
    expect(host.querySelector('#microsoft-check')).toBeNull();
  });

  it('completes the review once everybody is confirmed and the Microsoft 365 check is written down', async () => {
    const { http, host, settle, button, click, read, text } = await setup();
    const people = [administrator, senior, contact].map(person => ({ ...person, confirmed }));
    await read(answer({ people }));
    expect(button('Complete the review').disabled).toBe(true);
    const field = host.querySelector<HTMLTextAreaElement>('#microsoft-check')!;
    field.value = ' Pat checked both sites '; field.dispatchEvent(new Event('input', { bubbles: true })); await settle();
    await click('Complete the review');
    const request = http.expectOne({ method: 'POST', url: url + '/complete' });
    expect(request.request.body).toEqual({ microsoftCheck: 'Pat checked both sites' });
    request.flush({ value: true }); await settle();
    await read(answer({ people, completed: [done] }));
    expect(text()).toContain('Completed by Ada Admin on 02 Feb 2027, 09:00 Doha time: 2 staff and 1 client contacts.');
    expect(host.querySelector('#microsoft-check')).toBeNull();
    expect(text()).toContain('Quarter 1 of 2027: 02 Feb 2027, 09:00 Doha time, Ada Admin.');
  });

  it('says on the Administration page how far the review is and what was missed', async () => {
    const { host, read, text } = await setup(AccessReviewNotice);
    await read(answer({ missed: ['2026-Q4'], people: [administrator, { ...senior, confirmed }, contact] }));
    expect(text()).toContain('1 of 3 people confirmed for quarter 1 of 2027. Due on 31 Mar 2027.');
    expect(text()).toContain('Not completed: quarter 4 of 2026.');
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/app/administration/access-review');
  });
});
