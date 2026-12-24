import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { decode } from '../../core/decode';
import { InvoiceAccounting, decodeInvoiceAccounting } from './invoice-accounting';

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const at = '2026-12-24T09:00:00.000Z', url = '/api/ui/finance/invoice-accounting';
const setting = {
  version: 1, effectiveFrom: '2026-01-01', vatRatePercent: '0', vatAccount: null, receivableAccount: '1100 · Clients', advanceAccount: '2100 · Advances', incomeAccount: '4000 · Fees',
  writeOffAccount: '5900 · Written off', vatAccountId: null, receivableAccountId: id(1), advanceAccountId: id(2), incomeAccountId: id(3), writeOffAccountId: id(4),
  reason: 'First setting', recordedBy: 'Fay Finance', recordedAt: at, confirmedBy: 'Pat Partner', confirmedAt: at,
};
const request = { id: id(10), kind: 'WRITE_OFF', clientName: 'Gulf Trading WLL', invoiceId: id(11), subject: 'BAL-1', reference: 'WO-1', currency: 'QAR', amount: '450.000000', reason: 'Not paid',
  status: 'PENDING_REVIEW', submittedBy: 'Fay Finance', submittedAt: at, reviewedBy: null, reviewedAt: null, reviewReason: null, canReview: true };
const missing = { id: id(20), kind: 'INCOME', reference: 'Audit 2026', clientName: 'Gulf Trading WLL', currency: 'QAR', amount: '20000.000000', at };
const workspace = {
  today: '2026-12-24', currency: 'QAR', version: 1, currentVersion: 1, canRecord: true, canConfirm: false, canPrepare: true, settings: [setting],
  assets: [{ id: id(1), label: '1100 · Clients' }, { id: id(5), label: '1000 · Bank' }], liabilities: [{ id: id(2), label: '2100 · Advances' }, { id: id(6), label: '2200 · VAT' }],
  incomes: [{ id: id(3), label: '4000 · Fees' }], expenses: [{ id: id(4), label: '5900 · Written off' }],
  requests: [request], moreRequests: false, missing: [missing, { ...missing, id: id(21), kind: 'RECEIPT', reference: 'TT-1' }], moreMissing: false,
};

describe('Invoice accounting', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [InvoiceAccounting], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id(1), firmId: id(1), generation: '0', staff: true });
  });
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });
  const open = (value: object) => {
    const fixture = TestBed.createComponent(InvoiceAccounting), http = TestBed.inject(HttpTestingController);
    fixture.detectChanges(); TestBed.tick(); http.expectOne(url).flush(value); fixture.detectChanges();
    return { fixture, http, page: fixture.componentInstance, text: () => (fixture.nativeElement as HTMLElement).textContent ?? '' };
  };

  it('keeps exact amounts and refuses unknown kinds', () => {
    expect(decode(decodeInvoiceAccounting, workspace).requests[0].amount).toBe('450.000000');
    expect(() => decode(decodeInvoiceAccounting, { ...workspace, requests: [{ ...request, amount: 450 }] })).toThrow();
    expect(() => decode(decodeInvoiceAccounting, { ...workspace, missing: [{ ...missing, kind: 'PAYROLL' }] })).toThrow();
  });

  it('offers a decision only to a Partner who did not ask', async () => {
    const other = open({ ...workspace, canPrepare: false, canRecord: false, requests: [{ ...request, canReview: false }] });
    expect(other.text()).toContain('A Partner who did not make this request decides.');
    expect(other.text()).not.toContain('Prepare entry');
    expect(other.text()).not.toContain('Record a new setting');
    other.fixture.destroy();

    const { page, http, fixture } = open(workspace);
    page.setReason(request.id, ' Client is gone ');
    const sent = page.decide(request.id, true);
    const call = http.expectOne(`/api/ui/finance/billing-adjustments/${request.id}/review`);
    expect(call.request.body).toEqual({ approve: true, reason: 'Client is gone', reviewed: true });
    call.flush({ value: true }); await sent;
    TestBed.tick(); http.expectOne(url).flush(workspace);
    expect([page.message(), page.reasonOf(request.id)]).toEqual(['Request approved.', '']);
    fixture.destroy();
  });

  it('books income only with the clause of the letter, and a receipt only with its bank account', async () => {
    const { page, http, fixture } = open(workspace), [income, receipt] = decode(decodeInvoiceAccounting, workspace).missing;
    page.start(income!); page.entryReviewed = true;
    expect(page.entryReady(income!)).toBe(false);
    page.letterBasis = 'Clause 9: nothing is due for unfinished work';
    expect(page.entryReady(income!)).toBe(true);
    const sent = page.prepare(income!);
    const call = http.expectOne(url + '/entries');
    expect(call.request.body).toEqual({ kind: 'INCOME', sourceId: missing.id, cashAccountId: null, letterBasis: 'Clause 9: nothing is due for unfinished work', reviewed: true });
    call.flush({ code: 'gate.blocked', message: 'The fee stays an advance until the report is released.' }, { status: 400, statusText: 'Bad Request' }); await sent;
    TestBed.tick(); http.expectOne(url).flush(workspace);
    expect([page.failed(), page.message(), page.entryReviewed]).toEqual([true, 'The fee stays an advance until the report is released.', false]);
    page.start(receipt!); page.entryReviewed = true;
    expect(page.entryReady(receipt!)).toBe(false);
    page.cashAccountId = id(5);
    expect(page.entryReady(receipt!)).toBe(true);
    fixture.destroy();
  });

  it('starts a new setting from the last one and asks for a VAT account only with a rate', async () => {
    const { page, http, fixture } = open(workspace);
    page.fill(decode(decodeInvoiceAccounting, workspace));
    expect([page.from, page.receivableAccountId, page.hasVat()]).toEqual(['2026-12-24', id(1), false]);
    page.vat = '5'; page.reason = 'The law starts'; page.settingReviewed = true;
    expect(page.settingReady()).toBe(false);
    page.vatAccountId = id(6);
    const sent = page.record(1);
    const call = http.expectOne(url + '/setting');
    expect(call.request.body).toEqual({ version: 1, effectiveFrom: '2026-12-24', vatRatePercent: '5', vatAccountId: id(6), receivableAccountId: id(1), advanceAccountId: id(2),
      incomeAccountId: id(3), writeOffAccountId: id(4), reason: 'The law starts', reviewed: true });
    call.flush({ value: { version: 2 } }); await sent;
    TestBed.tick(); http.expectOne(url).flush(workspace);
    expect(page.message()).toContain('A Partner must confirm it');
    fixture.destroy();
  });
});
