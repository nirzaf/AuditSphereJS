import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { decodeEngagement, standardsEditionText } from './engagement-contracts';
import { ServiceIndependence } from './service-independence';

const audit = '11111111-1111-4111-8111-111111111111', accounts = '22222222-2222-4222-8222-222222222222', internal = '33333333-3333-4333-8333-333333333333';
const url = `/api/ui/engagements/${audit}/service-independence`;
const period = { status: 'Draft', periodStart: '2027-01-01', periodEnd: '2027-12-31' };
const missing = { code: 'independence.approval-missing', message: 'The Engagement Partner of the audit must approve independence.' };
const service = { engagementId: accounts, name: 'Accounts 2027', serviceRoute: 'AccountsPreparation', ...period, approval: null as unknown, blockers: [missing] as unknown[] };
const internalAudit = { engagementId: internal, name: 'Internal audit 2027', serviceRoute: 'InternalAudit', ...period, approval: null,
  blockers: [{ code: 'independence.internal-audit', message: 'The firm cannot audit a client and provide its internal audit.' }] };
const workspace = (more: object = {}) => ({ engagementId: audit, publicInterest: { publicInterest: false, category: null }, services: [service, internalAudit], canDecide: true, ...more });
const approval = { version: 1, approved: true, rationale: 'Routine bookkeeping only.', decidedAt: '2026-12-23T10:00:00Z', current: true };

describe('other services to an audit client', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  async function setup(value: object) {
    TestBed.configureTestingModule({ imports: [ServiceIndependence], providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: internal, firmId: internal, generation: '1', staff: true });
    const fixture = TestBed.createComponent(ServiceIndependence), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    fixture.componentRef.setInput('engagementId', audit);
    fixture.detectChanges();
    http.expectOne(url).flush(value);
    await settle();
    const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.includes(name))!;
    const fill = async (selector: string, text: string) => {
      const field = host.querySelector<HTMLSelectElement | HTMLTextAreaElement>(selector)!;
      field.value = text; field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      await settle();
    };
    return { http, host, settle, button, fill };
  }

  it('shows every issue and records an approval only once the routine work is confirmed', async () => {
    const { http, host, settle, button, fill } = await setup(workspace());
    expect(host.textContent).toContain('This client: not a public-interest entity.');
    expect(host.textContent).toContain(missing.message);
    expect(host.textContent).toContain('The firm cannot audit a client and provide its internal audit.');
    // Only accounts preparation can be decided. Internal audit has no exception.
    expect([...host.querySelectorAll('#independence-service option')].map(item => item.textContent?.trim())).toEqual(['Choose explicitly', 'Accounts 2027, 2027-01-01 to 2027-12-31']);
    await fill('#independence-service', accounts);
    await fill('#independence-decision', 'approve');
    await fill('#independence-rationale', 'Self-review threat considered.');
    expect(button('Record decision').disabled).toBe(true);
    host.querySelector<HTMLInputElement>('#independence-routine')!.click();
    await settle();
    button('Record decision').click();
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ requestKey: expect.any(String), serviceEngagementId: accounts, approved: true, routineOnly: true, expectedVersion: 0, rationale: 'Self-review threat considered.' });
    request.flush({ id: internal, version: 1, approved: true, serviceEngagementId: accounts });
    await settle();
    http.expectOne(url).flush(workspace({ services: [{ ...service, approval, blockers: [] }] }));
    await settle();
    expect(host.textContent).toContain('Decision revision 1 recorded.');
    expect(host.textContent).toContain('Independence approved, revision 1');
    expect(host.textContent).toContain('No independence issue is recorded.');
  });

  it('withdraws an approval, retries an uncertain request unchanged and reports a refusal', async () => {
    const { http, host, settle, button, fill } = await setup(workspace({ services: [{ ...service, approval: { ...approval, current: false } }] }));
    expect(host.textContent).toContain('The public-interest marker changed after this decision');
    await fill('#independence-service', accounts);
    await fill('#independence-decision', 'refuse');
    await fill('#independence-rationale', 'The same people do both.');
    button('Record decision').click();
    const first = http.expectOne({ method: 'POST', url });
    expect(first.request.body).toMatchObject({ approved: false, routineOnly: false, expectedVersion: 1 });
    first.error(new ProgressEvent('error'));
    await settle();
    expect(host.querySelector('#independence-service')).toBeNull();
    button('Retry original decision request').click();
    const second = http.expectOne({ method: 'POST', url });
    expect(second.request.body).toEqual(first.request.body);
    second.flush({ code: 'SERVICE_INDEPENDENCE_STALE', message: 'The independence decision changed' }, { status: 409, statusText: 'Conflict' });
    await settle();
    http.expectOne(url).flush(workspace());
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(host.querySelector('#independence-service')).not.toBeNull();
  });

  it('offers no approval for a public-interest client and no decision to other staff or before the client is marked', async () => {
    const publicClient = await setup(workspace({ publicInterest: { publicInterest: true, category: 'BANK' } }));
    expect(publicClient.host.querySelector<HTMLOptionElement>('option[value="approve"]')?.disabled).toBe(true);
    TestBed.resetTestingModule();
    expect((await setup(workspace({ canDecide: false }))).host.querySelector('#independence-service')).toBeNull();
    TestBed.resetTestingModule();
    expect((await setup(workspace({ publicInterest: null }))).host.querySelector('#independence-service')).toBeNull();
  });
});

describe('standards edition', () => {
  it('decodes the recorded edition of the standards and refuses an unknown one', () => {
    const page = { id: audit, clientId: audit, clientName: 'Client', serviceRoute: 'AccountsPreparation', financialAuditWorkflowApplies: false, serviceProfileId: '', status: 'Draft',
      periodStart: '2027-01-01', periodEnd: '2027-12-31', createdAt: '2026-12-23T10:00:00Z', generation: '1', professionalWorkBlocked: true, canActivate: false, canViewClientProfile: true,
      canPrepareAccounting: false, holdMetrics: { total: 0, active: 0, released: 0 }, paging: { holdPage: 0, holdPageSize: 10 }, holds: [] };
    const decoded = decodeEngagement({ ...page, standardsEdition: 'ISRS_4410_REVISED', servicesToAuditClient: true });
    expect([standardsEditionText(decoded.standardsEdition), decoded.servicesToAuditClient]).toEqual(['ISRS 4410 (Revised)', true]);
    expect([standardsEditionText(decodeEngagement(page).standardsEdition), decodeEngagement(page).servicesToAuditClient]).toEqual(['Not recorded', false]);
    expect(() => decodeEngagement({ ...page, standardsEdition: 'IFRS_FOR_SMES' })).toThrow();
  });
});
