import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { ReportSigning } from './report-signing';

const id = '11111111-1111-4111-8111-111111111111', url = `/api/ui/deliverables/${id}/`;

describe('signing a report in live use', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify(); TestBed.resetTestingModule(); });
  const open = async (method: 'CERTIFICATE' | 'PAPER_ORIGINAL') => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(ReportSigning), host = fixture.nativeElement as HTMLElement, done: string[] = [];
    for (const [key, value] of Object.entries({ deliverableId: id, title: 'Audit report', version: 2, method })) fixture.componentRef.setInput(key, value);
    fixture.componentInstance.recorded.subscribe(message => done.push(message));
    const settle = async () => { for (let i = 0; i < 3; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const enter = async (selector: string, value: string) => { const field = host.querySelector<HTMLInputElement>(selector)!; field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); await settle(); };
    await settle(); await enter('#report-signing-date', '2026-12-20');
    return { host, done, settle, enter, http: TestBed.inject(HttpTestingController), submit: () => host.querySelector<HTMLButtonElement>('button[type=submit]')! };
  };

  it('uploads the file that the Partner signed with their certificate and shows why it is refused', async () => {
    const { host, done, settle, http, submit } = await open('CERTIFICATE');
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/auth/confirm-identity?returnUrl=%2Fui%2F');
    expect(submit().disabled).toBe(true);
    const field = host.querySelector<HTMLInputElement>('#report-signing-file')!;
    Object.defineProperty(field, 'files', { value: [new File(['%PDF-'], 'signed.pdf')] });
    field.dispatchEvent(new Event('change')); await settle();
    for (const refused of [true, false]) {
      submit().click(); await settle();
      const request = http.expectOne(url + 'signed-copy?reportDate=2026-12-20');
      expect((request.request.body as FormData).get('file')).toBeInstanceOf(File);
      if (refused) request.flush({ code: 'identity.confirmation-required', message: 'Confirm that it is you.' }, { status: 400, statusText: 'Bad Request' }); else request.flush({ value: { id } });
      await settle();
      if (refused) expect(host.textContent).toContain('Confirm that it is you.');
    }
    expect(done).toEqual(['Signed report recorded.']);
  });

  it('records where the signed and stamped paper original is kept', async () => {
    const { host, done, settle, enter, http, submit } = await open('PAPER_ORIGINAL');
    await enter('#report-signing-place', ' Safe 2 ');
    expect(submit().disabled).toBe(true);
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); await settle();
    submit().click(); await settle();
    const request = http.expectOne(url + 'sign');
    expect(request.request.body).toEqual({ reportDate: '2026-12-20', paperOriginal: { signedAndStamped: true, reference: 'Safe 2' } });
    request.flush({ value: { id } }); await settle();
    expect(done).toEqual(['Paper original recorded.']);
  });
});
