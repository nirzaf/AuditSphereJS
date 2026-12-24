import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { BalanceTriggerPanel, type BalanceTrigger } from './balance-trigger';

const agreement = '11111111-1111-4111-8111-111111111111', user = '33333333-3333-4333-8333-333333333333';
const url = `/api/ui/fee-agreements/${agreement}/balance-trigger`;
const recorded: BalanceTrigger = { version: 1, clause: 'Section 5: due on 1 March.', recordedBy: 'Fay Finance', recordedAt: '2026-12-24T10:00:00Z' };

describe('when the balance is invoiced', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify(); TestBed.resetTestingModule(); });

  async function setup(trigger: BalanceTrigger | null, canRecord = true) {
    TestBed.configureTestingModule({ imports: [BalanceTriggerPanel], providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: user, firmId: user, generation: '1', staff: true });
    const fixture = TestBed.createComponent(BalanceTriggerPanel), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    let changes = 0;
    fixture.componentInstance.changed.subscribe(() => changes++);
    fixture.componentRef.setInput('agreementId', agreement);
    fixture.componentRef.setInput('trigger', trigger);
    fixture.componentRef.setInput('canRecord', canRecord);
    fixture.detectChanges();
    await settle();
    return { http, host, settle, changes: () => changes };
  }

  it('records a clause that finance read, and says why when it is refused', async () => {
    const { http, host, settle, changes } = await setup(null);
    expect(host.textContent).toContain('release of the signed report drafts the balance invoice');
    const button = host.querySelector('button')!, clause = host.querySelector('textarea')!;
    clause.value = ' Section 5: due on 1 March. '; clause.dispatchEvent(new Event('input'));
    await settle();
    expect(button.disabled).toBe(true);
    host.querySelector('input')!.click();
    await settle();
    button.click();
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ version: 0, clause: 'Section 5: due on 1 March.', reviewed: true });
    request.flush({ code: 'gate.blocked', message: 'The balance is already invoiced.' }, { status: 400, statusText: 'Bad Request' });
    await settle();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('The balance is already invoiced.');
    expect(changes()).toBe(0);
    button.click();
    http.expectOne({ method: 'POST', url }).flush({ value: { version: 1 } });
    await settle();
    expect(changes()).toBe(1);
  });

  it('returns to the standard, and shows readers no form', async () => {
    const { http, host, settle } = await setup(recorded);
    expect(host.textContent).toContain('The signed letter sets its own day: Section 5: due on 1 March.');
    host.querySelector('input')!.click();
    await settle();
    host.querySelector('button')!.click();
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ version: 1, clause: null, reviewed: true });
    request.flush({ value: { version: 2 } });
    await settle();
    TestBed.resetTestingModule();
    expect((await setup(recorded, false)).host.querySelector('button')).toBeNull();
  });
});
