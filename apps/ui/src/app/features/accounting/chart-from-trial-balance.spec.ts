import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionService } from '../../core/session';
import { ChartFromTrialBalance } from './chart-from-trial-balance';

const id = '11111111-1111-4111-8111-111111111111', chart = `/api/ui/accounting/clients/${id}/charts/${id}`;

describe('Chart from the trial balance', () => {
  it('asks for nothing before it is opened, and adds the checked accounts in one step', async () => {
    TestBed.configureTestingModule({ imports: [ChartFromTrialBalance], providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    const fixture = TestBed.createComponent(ChartFromTrialBalance), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('clientId', id); fixture.componentRef.setInput('chartId', id); fixture.componentRef.setInput('version', '1');
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); }, button = () => host.querySelector('button')!;
    let saved = 0;
    fixture.componentInstance.saved.subscribe(() => saved++);
    await settle(); http.expectNone(`${chart}/suggested-accounts`);
    button().click(); await settle();
    http.expectOne(`${chart}/suggested-accounts`).flush({ trialBalances: 1, accounts: [
      { accountCode: '1000', accountName: 'Cash at bank', accountType: 'ASSET', sure: true }, { accountCode: '1900', accountName: 'Bank overdraft', accountType: 'ASSET', sure: false }] });
    await settle();
    expect(host.querySelectorAll('tbody tr')[1]!.textContent).toContain('Check');
    const review = () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    review().click(); await settle();
    // A changed type asks for the review again.
    const type = host.querySelector<HTMLSelectElement>('[aria-label="Type of 1900"]')!;
    type.value = 'LIABILITY'; type.dispatchEvent(new Event('change')); await settle();
    expect(button().disabled).toBe(true);
    review().click(); await settle(); button().click();
    const sent = http.expectOne(`${chart}/accounts`);
    expect(sent.request.body).toMatchObject({ version: '1', reviewed: true, accounts: [
      { accountCode: '1000', accountType: 'ASSET', normalBalance: 'DEBIT', isPosting: true }, { accountCode: '1900', accountType: 'LIABILITY', normalBalance: 'CREDIT' }] });
    sent.flush(null, { status: 204, statusText: 'No Content' }); await settle();
    http.expectOne(`${chart}/suggested-accounts`).flush({ trialBalances: 1, accounts: [] }); await settle();
    expect(saved).toBe(1);
    expect(host.textContent).toContain('The draft chart has every account of the accepted trial balances.');
    http.verify();
  });
});
