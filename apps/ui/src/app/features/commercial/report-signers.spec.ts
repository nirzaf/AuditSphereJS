import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { ReportSigners } from './report-signers';

const url = '/api/ui/commercial-settings/report-signing', id = '11111111-1111-4111-8111-111111111111', at = '2027-01-05T06:00:00.000Z';
const person = { id, name: 'Pat Partner', registryNumber: 'TEST-1', subject: 'CN=Pat Partner', thumbprintSha256: 'a'.repeat(64), notAfter: at, recordedAt: at, confirmedBy: null, confirmedAt: null, own: false, mayConfirm: true, mayEnd: true };

describe('signing audit reports', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  it('confirms a Partner after the papers are compared, records a certificate and refuses a private key', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    const fixture = TestBed.createComponent(ReportSigners), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 3; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent!.trim() === name)!;
    const enter = async (selector: string, value: string) => { const field = host.querySelector<HTMLInputElement>(selector)!; field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); await settle(); };
    const choose = async (text: string) => {
      const field = host.querySelector<HTMLInputElement>('#signer-file')!;
      Object.defineProperty(field, 'files', { configurable: true, value: [new File([text], 'partner.crt')] });
      field.dispatchEvent(new Event('change')); await new Promise(resolve => setTimeout(resolve, 20)); await settle();
    };
    const load = async (value: object) => { http.expectOne(url).flush({ method: 'PAPER_ORIGINAL', mayAccept: false, mayRegister: true, authorities: [], signers: [person], ...value }); await settle(); };
    await settle(); await load({});
    expect(host.textContent).toContain('paper original of a report is the legal copy');
    expect(host.querySelector('#authority-file')).toBeNull();
    expect(button('Confirm Pat Partner').disabled).toBe(true);
    host.querySelector<HTMLInputElement>('li input')!.click(); await settle();
    button('Confirm Pat Partner').click(); await settle();
    const confirm = http.expectOne(`${url}/signers/${id}/confirm`);
    expect(confirm.request.body).toEqual({ compared: true });
    confirm.flush({ value: { id } }); await settle();
    await load({ method: 'CERTIFICATE', signers: [{ ...person, confirmedBy: 'Casey', confirmedAt: at, mayConfirm: false }] });
    expect(host.textContent).toContain('Confirmed by Casey');

    await enter('#signer-name', ' Pat Partner '); await enter('#signer-number', 'TEST-2');
    expect(button('Record').disabled).toBe(true);
    await choose('-----BEGIN PRIVATE KEY-----');
    expect(host.textContent).toContain('never share the key');
    expect(button('Record').disabled).toBe(true);
    await choose('-----BEGIN CERTIFICATE-----\nAA==');
    button('Record').click(); await settle();
    const record = http.expectOne(`${url}/signers`);
    expect(record.request.body).toEqual({ name: 'Pat Partner', registryNumber: 'TEST-2', certificate: '-----BEGIN CERTIFICATE-----\nAA==' });
    record.flush({ code: 'report-signing.refused', message: 'The certificate has expired.' }, { status: 400, statusText: 'Bad Request' }); await settle();
    await load({});
    expect(host.textContent).toContain('The certificate has expired.');
  });
});
