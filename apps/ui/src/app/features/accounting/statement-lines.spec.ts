import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionService } from '../../core/session';
import { StatementLines, linesBySection } from './statement-lines';

const id = '11111111-1111-4111-8111-111111111111', url = '/api/ui/accounting/statement-lines';
const suggested = [{ code: 'CASH', label: 'Cash and cash equivalents', section: 'ASSETS' }, { code: 'REVENUE', label: 'Revenue', section: 'INCOME' }] as const;
const list = (status: 'DRAFT' | 'APPROVED') => ({ id, name: 'Statement lines 1', version: 1, status, preparedBy: 'Mia Manager', preparedAt: '2026-12-24T10:00:00Z',
  approvedBy: status === 'APPROVED' ? 'Pat Partner' : null, approvedAt: status === 'APPROVED' ? '2026-12-24T11:00:00Z' : null, lines: suggested });
const answer = (change: object = {}) => ({ version: 0, canPrepare: true, canApprove: false, suggested, lists: [], ...change });

describe('Statement lines', () => {
  function open(first: object) {
    TestBed.configureTestingModule({ imports: [StatementLines], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    const fixture = TestBed.createComponent(StatementLines), http = TestBed.inject(HttpTestingController);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    fixture.detectChanges(); http.expectOne(url).flush(first); fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(item => item.textContent!.trim() === name)!;
    const type = (selector: string, value: string) => { const input = host.querySelector<HTMLInputElement>(selector)!; input.value = value; input.dispatchEvent(new Event('input')); };
    return { http, host, button, type, settle };
  }

  it('starts with the suggested list, refuses a code that is used twice and sends the reviewed list', async () => {
    const { http, host, button, type, settle } = open(answer());
    expect(host.textContent).toContain('Until then no trial balance can be mapped.');
    button('Start with the suggested list').click(); await settle();
    expect(host.querySelectorAll('.line').length).toBe(2);
    button('Add a line').click(); await settle();
    type('.line:nth-of-type(3) input', 'cash'); type('.line:nth-of-type(3) label:nth-of-type(2) input', 'Petty cash');
    host.querySelector<HTMLInputElement>('form input[type=checkbox]')!.click(); await settle();
    expect(host.querySelector('[role=alert]')!.textContent).toContain('Used twice: CASH.');
    expect(button('Send for approval').disabled).toBe(true);
    type('.line:nth-of-type(3) input', 'petty_cash'); await settle();
    button('Send for approval').click();
    const sent = http.expectOne({ method: 'POST', url });
    expect(sent.request.body).toEqual({ expectedVersion: 0, reviewed: true, lines: [...suggested, { code: 'PETTY_CASH', label: 'Petty cash', section: 'ASSETS' }] });
    sent.flush({ value: id }); await settle();
    http.expectOne(url).flush(answer({ version: 1, lists: [list('DRAFT')] })); await settle();
    expect(host.textContent).toContain('Another manager or Partner approves it.');
    http.verify();
  });

  it('lets somebody else approve the prepared list', async () => {
    const { http, host, button, settle } = open(answer({ version: 1, canApprove: true, lists: [list('DRAFT')] }));
    expect(host.textContent).toContain('Statement lines 1 waits for approval');
    expect(button('Approve the list').disabled).toBe(true);
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); await settle();
    button('Approve the list').click();
    const sent = http.expectOne(`${url}/approval`);
    expect(sent.request.body).toEqual({ version: 1, reviewed: true });
    sent.flush({ value: id }); await settle();
    http.expectOne(url).flush(answer({ version: 1, lists: [list('APPROVED')] })); await settle();
    expect(host.textContent).toContain('Statement lines 1, approved by Pat Partner');
    http.verify();
  });

  it('groups the lines by the parts of the statements', () => {
    expect(linesBySection(suggested).map(group => [group.name, group.lines.length])).toEqual([['Assets', 1], ['Income', 1]]);
  });
});
