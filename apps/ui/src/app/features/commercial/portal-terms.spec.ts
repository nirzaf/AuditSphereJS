import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { PortalTerms } from './portal-terms';

const url = '/api/ui/commercial-settings/portal-terms', id = '11111111-1111-4111-8111-111111111111';
const recommended = 'Suggested terms. '.repeat(10).trim(), own = 'Our own terms. '.repeat(10).trim();

describe('terms of the client portal', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  it('suggests a text, needs a reason and the approval of the Partner, and shows the history', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    const fixture = TestBed.createComponent(PortalTerms), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const area = () => host.querySelector<HTMLTextAreaElement>('#portal-terms-text')!;
    const enter = async (selector: string, value: string) => {
      const field = host.querySelector<HTMLTextAreaElement>(selector)!;
      field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); await settle();
    };
    const approve = () => host.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const text = () => host.textContent!.replace(/\s+/g, ' ');
    await settle();
    http.expectOne(url).flush({ version: 0, text: null, fromServer: false, recommended, history: [] }); await settle();
    expect(text()).toContain('No terms are approved yet, so no client contact can use the portal.');
    expect(area().value).toBe(recommended);
    await enter('#portal-terms-text', own); await enter('#portal-terms-reason', 'Read by our lawyer');
    expect(approve().disabled).toBe(true);
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); await settle();
    approve().click(); await settle();
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ version: 0, text: own, reason: 'Read by our lawyer', approved: true });
    request.flush({ value: { version: 1 } }); await settle();
    http.expectOne(url).flush({ version: 1, text: own, fromServer: false, recommended,
      history: [{ version: 1, reason: 'Read by our lawyer', approvedBy: 'Pat Partner', approvedAt: '2027-01-05T06:00:00.000Z' }] }); await settle();
    expect(text()).toContain('Version 1, approved by Pat Partner on 05 Jan 2027, 09:00 Doha time: Read by our lawyer');
    // The approved text again is no new version, and the suggestion is one click away.
    expect(area().value).toBe(own);
    host.querySelector<HTMLButtonElement>('button[type=button]')!.click(); await settle();
    expect(area().value).toBe(recommended);
  });
});
