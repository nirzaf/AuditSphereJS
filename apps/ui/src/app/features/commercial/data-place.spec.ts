import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { DataPlace } from './data-place';

const url = '/api/ui/commercial-settings/data-place', id = '11111111-1111-4111-8111-111111111111';

describe('where client data is kept', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  it('needs a reason and the approval of the Partner when data leaves Qatar, and lists the clients to tell', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    const fixture = TestBed.createComponent(DataPlace), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const enter = async (selector: string, value: string) => {
      const field = host.querySelector<HTMLInputElement>(selector)!;
      field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true })); await settle();
    };
    const approve = () => host.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const text = () => host.textContent!.replace(/\s+/g, ' ');
    await settle();
    http.expectOne(url).flush({ current: null, outdatedLetters: [] }); await settle();
    expect(text()).toContain('No engagement letter can be written until it is.');
    await enter('#data-place-where', 'IN'); await enter('#data-place-place', 'Doha, Qatar'); await enter('#data-place-provider', 'Own server room');
    expect(host.querySelector('#data-place-reason')).toBeNull();
    expect(approve().disabled).toBe(true);
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); await settle();
    expect(approve().disabled).toBe(false);
    await enter('#data-place-where', 'OUT'); await enter('#data-place-place', ' Frankfurt, Germany '); await enter('#data-place-provider', 'A cloud company');
    expect(approve().disabled).toBe(true);
    await enter('#data-place-reason', 'No provider in Qatar offers this database');
    approve().click(); await settle();
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ version: 0, outsideQatar: true, place: 'Frankfurt, Germany', provider: 'A cloud company', reason: 'No provider in Qatar offers this database', approved: true });
    request.flush({ value: { version: 1 } }); await settle();
    http.expectOne(url).flush({ current: { version: 1, outsideQatar: true, place: 'Frankfurt, Germany', provider: 'A cloud company', reason: 'No provider in Qatar offers this database', approvedBy: 'Pat Partner', approvedAt: '2027-01-05T06:00:00.000Z' },
      outdatedLetters: [{ proposalId: id, clientName: 'Gulf Trading WLL', periodStart: '2026-01-01', periodEnd: '2026-12-31' }] }); await settle();
    expect(text()).toContain('Outside Qatar: Frankfurt, Germany, with A cloud company. Approved by Pat Partner on 05 Jan 2027, 09:00 Doha time.');
    expect(host.querySelector('li a')!.getAttribute('href')).toBe(`/app/practice/proposals/${id}?section=documents`);
    expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  });
});
