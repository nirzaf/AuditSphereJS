import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { AutomaticInvoices } from './automatic-invoices';

const url = '/api/ui/finance/automatic-invoices', id = '11111111-1111-4111-8111-111111111111', fay = '22222222-2222-4222-8222-222222222222';
const answer = (more = {}) => ({ version: 0, enabled: false, fromServer: false, canApprove: true, working: false, financeManager: null, latest: null, managers: [{ userId: fay, name: 'Fay Finance' }], ...more });

describe('automatic invoice drafts', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });
  async function open(first: object) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    const fixture = TestBed.createComponent(AutomaticInvoices), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const enter = async (selector: string, value: string) => { const field = host.querySelector<HTMLInputElement>(selector)!; field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true })); await settle(); };
    await settle(); http.expectOne(url).flush(first); await settle();
    return { http, host, settle, enter, text: () => host.textContent!.replace(/\s+/g, ' ') };
  }

  it('is switched on by a Partner in the name of a finance manager, and off again', async () => {
    const { http, host, settle, enter, text } = await open(answer());
    expect(text()).toContain('Off. Finance drafts each invoice.');
    expect(text()).not.toContain('switch it off');
    const submit = () => host.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const fill = async (choice: string) => { await enter('#automatic-invoices-choice', choice); await enter('#automatic-invoices-reason', ' Less typing '); expect(submit().disabled).toBe(true);
      host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); await settle(); submit().click(); await settle(); };
    await fill(fay);
    const on = http.expectOne({ method: 'POST', url });
    expect(on.request.body).toEqual({ version: 0, financeUserId: fay, reason: 'Less typing', approved: true });
    on.flush({ value: { version: 1 } }); await settle();
    const latest = { reason: 'Less typing', approvedBy: 'Pat Partner', approvedAt: '2026-12-24T06:00:00.000Z' };
    http.expectOne(url).flush(answer({ version: 1, enabled: true, working: false, financeManager: 'Fay Finance', latest })); await settle();
    expect(text()).toContain('On, in the name of Fay Finance. Pat Partner decided this');
    expect(text()).toContain('Nothing is drafted now');
    await fill('OFF');
    const off = http.expectOne({ method: 'POST', url });
    expect(off.request.body).toEqual({ version: 1, financeUserId: null, reason: 'Less typing', approved: true });
    off.flush({ code: 'revision.stale' }, { status: 409, statusText: 'Conflict' }); await settle(); http.expectOne(url).flush(answer()); await settle();
  });

  it('only shows the state to finance', async () => {
    const { host, text } = await open(answer({ canApprove: false, managers: [], enabled: true, working: true, fromServer: true, financeManager: 'Fay Finance' }));
    expect(host.querySelector('form')).toBeNull();
    expect(text()).toContain('This comes from the settings of the server.');
  });
});
