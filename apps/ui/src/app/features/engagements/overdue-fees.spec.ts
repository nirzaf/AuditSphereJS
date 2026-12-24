import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { OverdueFees } from './overdue-fees';

const audit = '11111111-1111-4111-8111-111111111111', invoice = '22222222-2222-4222-8222-222222222222', user = '33333333-3333-4333-8333-333333333333';
const url = `/api/ui/engagements/${audit}/overdue-fees`;
const fee = { invoiceId: invoice, invoiceNumber: 'AGR-1-BAL', dueDate: null, currency: 'QAR', outstanding: '10000.000000' };
const workspace = (more: object = {}) => ({ engagementId: audit, fees: [fee], resolved: false, canDecide: true, assessment: null, ...more });

describe('unpaid fees for earlier work', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  async function setup(value: object) {
    TestBed.configureTestingModule({ imports: [OverdueFees], providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: user, firmId: user, generation: '1', staff: true });
    const fixture = TestBed.createComponent(OverdueFees), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    fixture.componentRef.setInput('engagementId', audit);
    fixture.detectChanges();
    http.expectOne(url).flush(value);
    await settle();
    const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.includes(name));
    const answer = async (id: string) => {
      const reason = host.querySelector<HTMLTextAreaElement>('#overdue-fees-reason')!;
      reason.value = 'The amount is small and a plan is agreed.'; reason.dispatchEvent(new Event('input'));
      host.querySelector<HTMLInputElement>(id)!.click();
      await settle();
    };
    return { http, host, settle, button, answer };
  }

  it('records the assessment of exactly the invoices on the screen', async () => {
    const { http, host, settle, button, answer } = await setup(workspace());
    expect(host.textContent).toContain('Invoice AGR-1-BAL: 10000.000000 QAR unpaid, no approved due date');
    expect(host.textContent).toContain('The report cannot be authorized yet.');
    expect(button('Record assessment')!.disabled).toBe(true);
    await answer('#overdue-fees-accepted');
    button('Record assessment')!.click();
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ requestKey: expect.any(String), expectedVersion: 0, accepted: true, rationale: 'The amount is small and a plan is agreed.', invoiceIds: [invoice] });
    request.flush({ version: 1, accepted: true });
    await settle();
    http.expectOne(url).flush(workspace({ resolved: true, assessment: { version: 1, accepted: true, rationale: 'The amount is small.', decidedAt: '2026-12-24T10:00:00Z' } }));
    await settle();
    expect(host.textContent).toContain('The Engagement Partner accepted these fees');
    expect(host.textContent).not.toContain('cannot be authorized');
  });

  it('repeats the same request after an uncertain outcome, and shows no form to others', async () => {
    const { http, host, settle, button, answer } = await setup(workspace());
    await answer('#overdue-fees-refused');
    button('Record assessment')!.click();
    const first = http.expectOne({ method: 'POST', url });
    first.error(new ProgressEvent('error'));
    await settle();
    expect(host.querySelector('textarea')).toBeNull();
    button('Retry original assessment')!.click();
    const second = http.expectOne({ method: 'POST', url });
    expect(second.request.body).toEqual(first.request.body);
    second.flush({ version: 1, accepted: false });
    await settle();
    http.expectOne(url).flush(workspace({ canDecide: false }));
    await settle();
    expect([host.querySelector('textarea'), button('Record assessment')]).toEqual([null, undefined]);
  });
});
