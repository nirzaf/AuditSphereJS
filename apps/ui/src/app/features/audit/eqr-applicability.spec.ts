import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionService } from '../../core/session';
import { EqrApplicability } from './eqr-applicability';

const engagementId = '11111111-1111-4111-8111-111111111111';
const reviewerId = '22222222-2222-4222-8222-222222222222';
const receiptId = '33333333-3333-4333-8333-333333333333';
const actor = { userId: '44444444-4444-4444-8444-444444444444', firmId: '55555555-5555-4555-8555-555555555555', generation: '1', staff: true };
const url = (id = engagementId) => `/api/ui/engagements/${id}/completion/eqr-applicability`;
const rationale = 'The quality partner reviewed the engagement against the applicable quality policy.';
const editors = { current: null, canRecord: true, reviewersAvailable: true, reviewers: [{ userId: reviewerId, name: 'Independent Reviewer', basis: 'FIRM_PARTNER' }],
  publicInterest: { publicInterest: false, category: null } as { publicInterest: boolean; category: string | null } | null, recordedCriteria: [] as string[] };
const recorded = (version: number, required: boolean) => ({ id: receiptId, version, required, reviewerUserId: required ? reviewerId : null });
const retained = (version: number, required: boolean) => ({ ...recorded(version, required), criteria: [] as string[], reviewerBasis: required ? 'FIRM_PARTNER' : null, byQualityPartner: true, rationale, decidedAt: '2026-12-20T09:00:00.000Z' });

async function settle(fixture: ReturnType<typeof setup>['fixture']) {
  await fixture.whenStable();
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}
function setup() {
  TestBed.configureTestingModule({ imports: [EqrApplicability], providers: [provideHttpClient(), provideHttpClientTesting()] });
  const session = TestBed.inject(SessionService);
  session.current.set(actor);
  const fixture = TestBed.createComponent(EqrApplicability);
  fixture.componentRef.setInput('engagementId', engagementId);
  fixture.detectChanges();
  const http = TestBed.inject(HttpTestingController);
  const host = fixture.nativeElement as HTMLElement;
  const field = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const get = (id = engagementId) => http.expectOne({ method: 'GET', url: url(id) });
  const post = () => http.expectOne({ method: 'POST', url: url() });
  const btn = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!;
  const load = async (data: Omit<typeof editors, 'current'> & { current: ReturnType<typeof retained> | null; history?: ReturnType<typeof retained>[] } = editors) => { get().flush(data); await settle(fixture); };
  const select = async (id: string, value: string) => {
    const input = field<HTMLSelectElement>(`#${id}`);
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
  };
  const enter = async (choice: 'required' | 'notRequired', reviewer?: string) => {
    await select('eqr-applicability-choice', choice);
    if (reviewer) await select('eqr-applicability-reviewer', reviewer);
    const input = field<HTMLTextAreaElement>('#eqr-applicability-rationale');
    input.value = rationale;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
  };
  const assent = async () => {
    const input = field<HTMLInputElement>('.reviewed input');
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
  };
  const tick = async (criterion: string) => { field<HTMLInputElement>(`[data-criterion="${criterion}"]`).click(); await settle(fixture); };
  return { fixture, session, http, host, field, get, post, btn, load, enter, assent, tick };
}

describe('quality partner applicability panel', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true });
    TestBed.resetTestingModule();
  });

  it('records an explicit required decision with the eligible reviewer and reviewed current revision', async () => {
    const page = setup();
    const completed = vi.fn();
    page.fixture.componentInstance.decisionRecorded.subscribe(completed);
    await page.load({ ...editors, current: retained(3, false) });
    expect(page.host.textContent).toContain('revision 3: Review not required');
    expect(page.field<HTMLSelectElement>('#eqr-applicability-choice').value).toBe('');
    const save = page.btn('Record applicability decision');
    expect(save.disabled).toBe(true);
    await page.enter('required', reviewerId);
    expect(page.field<HTMLSelectElement>('#eqr-applicability-reviewer').selectedOptions[0]?.textContent).toBe('Independent Reviewer');
    expect(save.disabled).toBe(true);
    await page.assent();
    expect(save.disabled).toBe(false);
    save.click();
    save.click();
    const request = page.post();
    expect(request.request.body).toEqual({ required: true, criteria: [], rationale, reviewerUserId: reviewerId, reviewerBasis: 'FIRM_PARTNER', expectedVersion: 3, requestKey: expect.any(String) });
    request.flush(recorded(4, true));
    await settle(page.fixture);
    await page.load({ ...editors, current: retained(4, true) });
    expect(page.host.textContent).toContain('revision 4: Review required');
    expect(page.host.textContent).toContain('Applicability decision revision 4 recorded.');
    expect(completed).toHaveBeenCalledOnce();
  });

  it('sends no reviewer only for an expressly reviewed not-required decision and never defaults', async () => {
    const page = setup();
    await page.load({ ...editors, reviewers: [] });
    await page.enter('required');
    await page.assent();
    expect(page.host.textContent).toContain('No eligible independent reviewer');
    expect(page.btn('Record applicability decision').disabled).toBe(true);
    await page.enter('notRequired');
    expect(page.btn('Record applicability decision').disabled).toBe(true);
    await page.assent();
    page.btn('Record applicability decision').click();
    const request = page.post();
    expect(request.request.body).toMatchObject({ required: false, criteria: [], reviewerUserId: null, reviewerBasis: null, expectedVersion: 0, rationale });
    request.flush(recorded(1, false));
    await settle(page.fixture);
    await page.load({ ...editors, current: retained(1, false) });
    expect(page.host.textContent).toContain('revision 1: Review not required');
  });

  it('makes the review mandatory while any firm criterion applies, including those the file already records', async () => {
    const page = setup();
    await page.load({ ...editors, recordedCriteria: ['MODIFIED_OPINION'], reviewers: [{ userId: reviewerId, name: 'Outside Auditor', basis: 'EXTERNAL_REGISTERED_AUDITOR' }] });
    const recordedBox = page.field<HTMLInputElement>('[data-criterion="MODIFIED_OPINION"]');
    expect([recordedBox.checked, recordedBox.disabled]).toEqual([true, true]);
    expect(page.host.textContent).toContain('so the review is mandatory');
    expect(page.field<HTMLOptionElement>('option[value="notRequired"]').disabled).toBe(true);
    await page.tick('FEE_CONCENTRATION');
    await page.enter('required', reviewerId);
    expect(page.field<HTMLSelectElement>('#eqr-applicability-reviewer').selectedOptions[0]?.textContent).toBe('Outside Auditor (external registered auditor)');
    await page.assent();
    page.btn('Record applicability decision').click();
    const request = page.post();
    expect(request.request.body).toMatchObject({ required: true, criteria: ['MODIFIED_OPINION', 'FEE_CONCENTRATION'], reviewerBasis: 'EXTERNAL_REGISTERED_AUDITOR' });
    request.flush(recorded(1, true));
    await settle(page.fixture);
    await page.load({ ...editors, current: { ...retained(1, true), criteria: ['MODIFIED_OPINION', 'FEE_CONCENTRATION'], reviewerBasis: 'EXTERNAL_REGISTERED_AUDITOR' } });
    expect(page.host.textContent).toContain('Firm criteria that apply: Modified opinion; Client above the firm’s limit for one client’s share of total fees.');
    expect(page.host.textContent).toContain('Independent Reviewer (external registered auditor)');
  });

  it('withdraws a not-required choice and the assent when a criterion is ticked', async () => {
    const page = setup();
    await page.load();
    await page.enter('notRequired');
    await page.assent();
    expect(page.btn('Record applicability decision').disabled).toBe(false);
    await page.tick('HIGH_RISK_FIRST_YEAR');
    expect(page.field<HTMLSelectElement>('#eqr-applicability-choice').value).toBe('');
    expect(page.field<HTMLInputElement>('.reviewed input').checked).toBe(false);
    expect(page.btn('Record applicability decision').disabled).toBe(true);
  });

  it('asks for the client marker first and flags a decision the Engagement Partner recorded', async () => {
    const page = setup();
    await page.load({ ...editors, publicInterest: null, current: { ...retained(1, false), byQualityPartner: false } });
    expect(page.host.textContent).toContain('Record first whether this client is a public-interest entity.');
    expect(page.host.textContent).toContain('The quality partner must decide again before signing.');
    expect(page.btn('Record applicability decision')).toBeUndefined();
  });

  it('does not present a command without authority or complete candidate data', async () => {
    const page = setup();
    await page.load({ ...editors, canRecord: false, reviewersAvailable: false, reviewers: [] });
    expect(page.host.textContent).toContain('cannot be recorded by this account');
    expect(page.btn('Record applicability decision')).toBeUndefined();
    page.btn('Refresh current applicability').click();
    await page.load({ ...editors, reviewersAvailable: false, reviewers: [] });
    await page.enter('required');
    await page.assent();
    expect(page.host.textContent).toContain('complete eligible reviewer choices could not be loaded');
    expect(page.btn('Record applicability decision').disabled).toBe(true);
    page.http.expectNone({ method: 'POST', url: url() });
  });

  it('refreshes after an unconfirmed outcome and retries only the same request and reviewed revision', async () => {
    const page = setup();
    await page.load();
    await page.enter('notRequired');
    await page.assent();
    page.btn('Record applicability decision').click();
    const first = page.post();
    first.error(new ProgressEvent('error'));
    await settle(page.fixture);
    expect(page.btn('Retry original applicability request')).toBeUndefined();
    await page.load({ ...editors, current: retained(1, false) });
    page.btn('Retry original applicability request').click();
    const retry = page.post();
    expect(retry.request.body).toEqual(first.request.body);
    retry.flush(recorded(1, false));
    await settle(page.fixture);
    await page.load({ ...editors, current: retained(1, false) });
    expect(page.btn('Retry original applicability request')).toBeUndefined();
  });

  it('shows a dated prior rationale in read-only mode without offering a decision even when the API also grants edit authority', async () => {
    const page = setup();
    page.fixture.componentRef.setInput('readOnly', true);
    page.fixture.detectChanges();
    const current = retained(2, false);
    const prior = { ...retained(1, true), id: reviewerId, rationale: 'Earlier rationale belongs to revision one only.' };
    await page.load({ ...editors, current, history: [current, prior] });
    expect(page.host.textContent).toContain('Current decision, revision 2: Review not required');
    const summary = page.field<HTMLElement>('summary');
    expect(summary.textContent).toContain('Earlier applicability decisions (1)');
    summary.click();
    expect(page.field<HTMLDetailsElement>('details').open).toBe(true);
    expect(page.field('details').textContent).toContain('Revision 1: Review required');
    expect(page.field('details').textContent).toContain(prior.rationale);
    expect(page.field('details').textContent).toContain('Independent Reviewer');
    expect(page.btn('Record applicability decision')).toBeUndefined();
    page.http.expectNone({ method: 'POST', url: url() });
  });

  it('keeps the current decision visible if the retained sequence is incomplete without claiming no previous decisions', async () => {
    const page = setup();
    const current = retained(3, false);
    await page.load({ ...editors, current, history: [current, { ...retained(1, true), id: reviewerId }] });
    expect(page.host.textContent).toContain('Current decision, revision 3: Review not required');
    expect(page.host.textContent).toContain('Earlier applicability decisions could not be confirmed');
    expect(page.host.querySelector('details')).toBeNull();
    expect(page.host.textContent).not.toContain('No earlier applicability decisions are recorded');
  });

  it('discards in-flight state when engagement or session changes and starts with a fresh decision', async () => {
    const page = setup();
    const next = '66666666-6666-4666-8666-666666666666';
    await page.load();
    await page.enter('notRequired');
    await page.assent();
    page.btn('Record applicability decision').click();
    const first = page.post();
    page.fixture.componentRef.setInput('engagementId', next);
    page.fixture.detectChanges();
    page.get(next).flush(editors);
    first.flush(recorded(1, false));
    await settle(page.fixture);
    expect(page.host.textContent).not.toContain('revision 1 recorded');
    expect(page.btn('Retry original applicability request')).toBeUndefined();
    expect(page.btn('Record applicability decision').disabled).toBe(true);
    expect(page.field<HTMLTextAreaElement>('#eqr-applicability-rationale').value).toBe('');
    await page.enter('required', reviewerId);
    await page.assent();
    page.session.current.set({ ...actor, userId: reviewerId });
    page.fixture.detectChanges();
    page.get(next).flush(editors);
    await settle(page.fixture);
    expect(page.field<HTMLSelectElement>('#eqr-applicability-choice').value).toBe('');
    expect(page.btn('Record applicability decision').disabled).toBe(true);
    page.http.expectNone({ method: 'POST', url: url(next) });
  });
});
