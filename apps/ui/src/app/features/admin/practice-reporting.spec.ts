import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionService } from '../../core/session';
import { PracticeReportingPolicy } from './practice-reporting';

const path = '/api/ui/administration/practice-reporting';
const at = '2026-12-20T08:30:00.000Z';
const id = '11111111-1111-4111-8111-111111111111';
const defaultView = { effective: { version: '0', mode: 'SHOW_PREVIEW', effectiveAt: null }, canPropose: true, proposals: [] };
const pending = { id, version: '1', mode: 'HIDE_PREVIEW', proposalReason: 'Use the current definition on its own',
  proposedAt: at, approvedAt: null, approvalReason: null, status: 'AWAITING_REVIEW', canApprove: true };

describe('Practice reporting preview settings', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [PracticeReportingPolicy], providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  function create(view: object) {
    const fixture = TestBed.createComponent(PracticeReportingPolicy);
    fixture.detectChanges(); TestBed.tick();
    http.expectOne(path).flush(view); TestBed.tick(); fixture.detectChanges();
    return { fixture, instance: fixture.componentInstance, root: fixture.nativeElement as HTMLElement };
  }

  function lookup(root: HTMLElement, value: string) {
    const input = root.querySelector<HTMLInputElement>('input[aria-describedby="lookup-reporting-help"]')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.form!.dispatchEvent(new Event('submit', { cancelable: true }));
    TestBed.tick();
  }

  const historical = { version: '1', mode: 'HIDE_PREVIEW', currentlyEffective: false, effectiveAt: at, decision: {
    proposalId: id, proposedAt: at, proposedByUserId: id, proposalReason: 'Use only the existing financial figures',
    approvedByUserId: '22222222-2222-4222-8222-222222222222', approvalReason: 'Independently reviewed exact policy',
  } };

  it('reads the report version separately from recent proposals or the effective setting', () => {
    const { fixture, root } = create({ ...defaultView, effective: { mode: 'SHOW_PREVIEW', version: '64', effectiveAt: at } });
    lookup(root, '1');
    const req = http.expectOne(path + '/revisions/1');
    expect(req.request.method).toBe('GET');
    req.flush(historical);
    fixture.detectChanges();
    const proof = root.querySelector('[data-preview-policy-revision]')!;
    expect(proof.textContent).toContain('Version 1 · Hide the to-date preview');
    expect(proof.textContent).toContain('Historical setting');
    expect(proof.textContent).toContain(historical.decision.approvalReason);
    expect(proof.textContent).toContain(historical.decision.approvedByUserId);
    expect(root.textContent).toContain('Show the to-date preview · Version 64');
    http.expectNone(request => request.method !== 'GET');
  });

  it('labels version zero as the built-in default and refuses confused version evidence', () => {
    const { fixture, root } = create(defaultView);
    lookup(root, '0');
    http.expectOne(path + '/revisions/0').flush({ version: '0', mode: 'SHOW_PREVIEW', currentlyEffective: true,
      effectiveAt: null, decision: null });
    fixture.detectChanges();
    expect(root.querySelector('[data-preview-policy-revision]')?.textContent).toContain('Built-in default. No approval was recorded');
    lookup(root, '2');
    http.expectOne(path + '/revisions/2').flush(historical);
    fixture.detectChanges();
    expect(root.querySelector('[data-preview-policy-revision]')).toBeNull();
    expect(root.textContent).toContain('Unsupported response');
  });

  it('rejects noncanonical or out-of-range values before a lookup', () => {
    const { root } = create(defaultView);
    for (const value of ['2.0', '01', '-1', '9223372036854775808']) lookup(root, value);
    http.expectNone(req => req.url.includes('/revisions/'));
  });

  it('submits a reviewed draft against the observed effective version without activating it', async () => {
    const { fixture, instance, root } = create(defaultView);
    expect(root.textContent).toContain('Default (no approved change)');
    const select = root.querySelector('select')!;
    select.value = 'HIDE_PREVIEW'; select.dispatchEvent(new Event('change'));
    const textarea = root.querySelector('textarea')!;
    textarea.value = 'Only use the existing figures'; textarea.dispatchEvent(new Event('input'));
    const checked = root.querySelector('input[type=checkbox]') as HTMLInputElement;
    checked.checked = true; checked.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const finish = instance.submitProposal(new Event('submit'));
    const post = http.expectOne(path + '/proposals');
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({ mode: 'HIDE_PREVIEW', expectedEffectiveVersion: '0', reviewed: true, reason: 'Only use the existing figures' });
    post.flush({ id });
    await finish;
    http.expectOne(path).flush({ ...defaultView, proposals: [{ ...pending, canApprove: false }] });
    fixture.detectChanges();
    expect(root.textContent).toContain('The effective setting is unchanged');
    expect(root.textContent).toContain('Default (no approved change)');
    expect([...root.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Review version 1')).toBe(false);
  });

  it('approves only a visible exact reviewed proposal and refreshes its effective history', async () => {
    const { fixture, instance, root } = create({ ...defaultView, canPropose: false, proposals: [pending] });
    const review = [...root.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Review version 1')!;
    review.click(); fixture.detectChanges();
    expect(root.textContent).toContain(pending.proposalReason);
    const textarea = root.querySelector('textarea')!;
    textarea.value = 'Reviewed exact preview effect'; textarea.dispatchEvent(new Event('input'));
    const reviewed = root.querySelector('input[type=checkbox]') as HTMLInputElement;
    reviewed.checked = true; reviewed.dispatchEvent(new Event('change'));
    const finish = instance.approve(new Event('submit'));
    const req = http.expectOne(path + '/proposals/' + id + '/approve');
    expect(req.request.body).toEqual({ expectedProposalVersion: '1', reviewed: true, reason: 'Reviewed exact preview effect' });
    req.flush({ version: '1' });
    await finish;
    http.expectOne(path).flush({ ...defaultView, canPropose: false, effective: { version: '1', mode: 'HIDE_PREVIEW', effectiveAt: at },
      proposals: [{ ...pending, status: 'APPROVED', canApprove: false, approvedAt: at, approvalReason: 'Reviewed exact preview effect' }] });
    fixture.detectChanges();
    expect(root.textContent).toContain('Hide the to-date preview · Version 1');
    expect(root.textContent).toContain('Reviewed exact preview effect');
  });
});
