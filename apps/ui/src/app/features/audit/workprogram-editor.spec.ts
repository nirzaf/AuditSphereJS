import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionService } from '../../core/session';
import { FirmProcedure } from './firm-procedure';
import { CustomProcedure } from './custom-procedure';
import { WorkprogramEditor } from './workprogram-editor';

const id = '11111111-1111-4111-8111-111111111111';
const procedureId = '22222222-2222-4222-8222-222222222222';
const base = '/api/ui/engagements/' + id + '/workprogram';
const path = base + '/procedures/WF-01-01';

function openProgram() {
  TestBed.configureTestingModule({ imports: [WorkprogramEditor],
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(SessionService).current.set({ userId: id, firmId: procedureId, generation: '1', staff: true });
  const http = TestBed.inject(HttpTestingController);
  const f = TestBed.createComponent(WorkprogramEditor);
  f.componentRef.setInput('engagementId', id);
  const host = f.nativeElement as HTMLElement;
  f.detectChanges();
  http.expectNone(base);
  host.querySelector('button')!.click();
  f.detectChanges();
  return { f, http, host };
}

async function openPaper(tailor = false) {
  const { f, http, host } = openProgram();
  const row = { id: procedureId, procedureCode: 'WF-01-01', title: 'Inspect documents', status: 'RETURNED', duePhase: 'PLANNING_APPROVAL' };
  http.expectOne(base).flush({ canAdopt: false, adoption: { id, catalogCode: 'REV23-STD-AUDIT', catalogVersion: 1 }, procedures: [row] });
  f.detectChanges();
  await f.whenStable();
  const select = host.querySelector('select')!;
  select.value = row.procedureCode;
  select.dispatchEvent(new Event('change'));
  f.detectChanges();
  http.expectOne(path).flush({ ...row, procedureId, revision: 2, status: tailor ? 'OPEN' : 'RETURNED', canTailor: tailor, canSubmit: true, canReview: false, workPerformed: 'Checked the register',
    evidenceReferences: ['WP-1'], conclusion: 'Agreed', rationale: 'Check source' });
  f.detectChanges();
  await f.whenStable();
  const conclusion = host.querySelectorAll('textarea')[2]!;
  if (tailor) return { f, http, host, conclusion, select };
  conclusion.value = 'Confirmed register entry';
  conclusion.dispatchEvent(new Event('input'));
  f.detectChanges();
  return { f, http, host, conclusion, select };
}

describe('workprogram editor', () => {
  it('only reveals matching firm wording on demand and checks access again after closing', () => {
    TestBed.configureTestingModule({ imports: [FirmProcedure],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: procedureId, generation: '1', staff: true });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(FirmProcedure);
    const host = f.nativeElement as HTMLElement;
    const digest = 'b'.repeat(64);
    const url = '/api/ui/audit/library/' + id + '/sections/1?page=1';
    const wording = 'Synthetic independently authored item';
    const sectionTitle = 'Synthetic control section';
    const response = (contentDigest: string) => ({
      nativeIndependentCatalogueOnly: true, programVersionId: id, sectionNumber: 1, sectionTitle,
      policy: { id, reference: 'synthetic-authority', sourceHash: 'a'.repeat(64), contentDigest,
        effectiveFrom: '2026-12-16T00:00:00Z', validUntil: '2027-01-01T00:00:00Z', programCode: 'NATIVE-INDEPENDENT-SYN' },
      totalCount: 1, page: 1, pageSize: 100, items: [{ procedureId, sourceProcedureId: 'SYN-ITEM-001',
        sectionNumber: 1, sectionTitle, ordinal: 1, sourceWording: wording, applicabilityCondition: null, expectedEvidence: null }],
    });
    f.componentRef.setInput('pinned', { versionId: id, rowId: procedureId, section: 1, page: 1, digest });
    f.detectChanges();
    const toggle = () => { host.querySelector('button')!.click(); f.detectChanges(); };
    http.expectNone(url);
    toggle();
    http.expectOne(url).flush(response('c'.repeat(64)));
    f.detectChanges();
    expect(host.textContent).toContain('no longer matches');
    expect(host.textContent).not.toContain(wording);
    toggle();
    toggle();
    http.expectOne(url).flush(response(digest));
    f.detectChanges();
    expect(host.textContent).toContain(wording);
    toggle();
    expect(host.textContent).not.toContain(wording);
    toggle();
    http.expectOne(url).flush({}, { status: 403, statusText: 'Forbidden' });
    f.detectChanges();
    expect(host.textContent).toContain('requires current firm library access');
    expect(host.textContent).not.toContain(wording);
    http.verify();
  });

  afterEach(() => { vi.useRealTimers(); });

  const identity = { catalogCode: 'REV23-STD-AUDIT', catalogVersion: 1, catalogSha256: 'a'.repeat(64), procedureCount: 1 };
  const row = { code: 'WF-01-01', areaCode: 'WF-01', title: 'Inspect documents', ordinal: 1, duePhase: 'PLANNING_APPROVAL' };
  const available = { canAdopt: true, adoption: null, areas: [{ code: 'WF-01', title: 'Planning' }], procedures: [],
    preview: { ...identity, procedures: [row] } };

  it('refuses to adopt an incomplete or ungrouped catalogue', async () => {
    const { f, http, host } = openProgram();
    for (const preview of [{ ...available.preview, procedureCount: 2 }, { ...identity, procedures: [{ ...row, areaCode: 'WF-02' }] }]) {
      http.expectOne(base).flush({ ...available, preview });
      await f.whenStable();
      f.detectChanges();
      expect(host.textContent).toContain('preview is incomplete');
      expect(host.querySelector('input[type=checkbox]')).toBeNull();
      if (preview.procedureCount === 2) {
        host.querySelector('button')!.click();
        f.detectChanges();
      }
    }
    http.verify();
  });

  for (const failure of ['stale', 'mismatched receipt']) {
    it('requires fresh review after ' + failure, async () => {
      const { f, http, host } = openProgram();
      http.expectOne(base).flush(available);
      await f.whenStable();
      f.detectChanges();
      const button = host.querySelector('button')!;
      expect(button.disabled).toBe(true);
      host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
      f.detectChanges();
      button.click();
      button.click();
      const request = http.expectOne(base + '/adopt');
      expect(request.request.body).toEqual({ ...identity, reviewed: true });
      if (failure === 'stale') request.flush({}, { status: 409, statusText: 'Conflict' });
      else request.flush({ ...identity, adoptionId: id, catalogSha256: 'b'.repeat(64) });
      await f.whenStable();
      f.detectChanges();
      expect(button.disabled).toBe(true);
      Array.from(host.querySelectorAll('button')).find(b => b.textContent.includes('Reload catalogue'))!.click();
      f.detectChanges();
      http.expectOne(base).flush({ ...available, preview: { ...available.preview, catalogVersion: 2 } });
      await f.whenStable();
      f.detectChanges();
      expect(host.textContent).toContain('Version 2');
      expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
      expect(host.querySelector('button')!.disabled).toBe(true);
      http.verify();
    });
  }

  it('preserves an unconfirmed addition and prevents a second post with a mismatched receipt', async () => {
    TestBed.configureTestingModule({ imports: [CustomProcedure],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    TestBed.inject(SessionService).current.set({ userId: id, firmId: procedureId, generation: '1', staff: true });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(CustomProcedure);
    for (const [key, value] of Object.entries({ engagementId: id, adoptionId: procedureId, procedureCount: 165,
      areas: [{ code: 'WF-01', title: 'Planning' }] })) f.componentRef.setInput(key, value);
    const host = f.nativeElement as HTMLElement;
    f.detectChanges();
    await f.whenStable();
    const controls = host.querySelectorAll<HTMLInputElement>('input,textarea,select');
    const values = ['WF-01', 'test-01', 'PLANNING_APPROVAL', 'Compliance', 'Inspect licence', 'New regulated client'];
    controls.forEach((field, i) => {
      field.value = values[i]!;
      field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input'));
    });
    f.detectChanges();
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent.includes('Confirm addition'))!;
    button.click();
    button.click();
    const request = http.expectOne(base + '/procedures/ad-hoc');
    expect(request.request.body.addition).toEqual({ adoptionId: procedureId, procedureCount: 165, assertion: values[3], reason: values[5] });
    request.flush({ ...request.request.body, id, isAdHoc: true, procedureCode: 'ADHOC-OTHER' });
    await f.whenStable();
    f.detectChanges();
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(button.disabled).toBe(true);
    expect(controls[5]!.value).toBe(values[5]);
    http.verify();
  });

  it('retains a tailoring reason on conflict without saving it as work or repeating the change', async () => {
    const { f, http, host, select } = await openPaper(true);
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent.includes(name))!;
    button('Change applicability').click();
    f.detectChanges();
    await f.whenStable();
    expect(select.disabled).toBe(true);
    expect(button('Mark not applicable').disabled).toBe(true);
    const reason = host.querySelector('textarea')!;
    reason.value = '  Group strategy already covers this procedure  ';
    reason.dispatchEvent(new Event('input'));
    f.detectChanges();
    expect(f.componentInstance.confirmNavigation()).toBe(false);
    button('Mark not applicable').click();
    button('Mark not applicable').click();
    const request = http.expectOne(path + '/applicability');
    expect(request.request.body).toEqual({ expected: { procedureId, revision: 2, draftVersion: 0 },
      applicability: 'NOT_APPLICABLE', rationale: reason.value.trim() });
    request.flush({}, { status: 409, statusText: 'Conflict' });
    await f.whenStable();
    f.detectChanges();
    expect(host.textContent).toContain('Copy your reason');
    expect(host.querySelector('textarea')!.value).toContain('Group strategy');
    expect(button('Mark not applicable').disabled).toBe(true);
    http.verify();
  });

  it('debounces typing and keeps newer edits dirty while the previous draft saves', async () => {
    const { f, http, host, conclusion } = await openPaper();
    vi.useFakeTimers();
    const edit = (value: string) => {
      conclusion.value = value;
      conclusion.dispatchEvent(new Event('input'));
      f.detectChanges();
    };
    edit('First change');
    await vi.advanceTimersByTimeAsync(750);
    edit('Second change');
    await vi.advanceTimersByTimeAsync(999);
    http.expectNone(base + '/drafts');
    await vi.advanceTimersByTimeAsync(1);
    const first = http.expectOne(base + '/drafts');
    expect(first.request.body.drafts[0].content.conclusion).toBe('Second change');
    edit('Third change');
    first.flush({ saved: [{ procedureId, revision: 2, version: 1 }] });
    await vi.advanceTimersByTimeAsync(0);
    f.detectChanges();
    expect(host.textContent).toContain('Unsaved changes');
    expect(conclusion.value).toBe('Third change');
    await vi.advanceTimersByTimeAsync(1000);
    const second = http.expectOne(base + '/drafts');
    expect(second.request.body.drafts[0].expected.draftVersion).toBe(1);
    second.flush({ saved: [{ procedureId, revision: 2, version: 2 }] });
    await vi.advanceTimersByTimeAsync(0);
    f.detectChanges();
    expect(host.textContent).toContain('Private draft saved · Version 2');
    expect(host.textContent).not.toContain('Unsaved changes');
    http.verify();
  });

  it('guards navigation until the save is confirmed even if the user restores the original text', async () => {
    const { f, http, host, conclusion } = await openPaper();
    vi.useFakeTimers();
    const mayUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(mayUnload()).toBe(false);
    expect(f.componentInstance.confirmNavigation()).toBe(false);
    conclusion.value = 'Edited while online';
    conclusion.dispatchEvent(new Event('input'));
    f.detectChanges();
    expect(host.textContent).toContain('You stayed on the audit plan');
    await vi.advanceTimersByTimeAsync(1000);
    const pending = http.expectOne(base + '/drafts');
    conclusion.value = 'Agreed';
    conclusion.dispatchEvent(new Event('input'));
    f.detectChanges();
    expect(mayUnload()).toBe(false);
    pending.error(new ProgressEvent('error'));
    await vi.advanceTimersByTimeAsync(0);
    f.detectChanges();
    expect(host.textContent).toContain('Unsaved changes');
    expect(f.componentInstance.confirmNavigation()).toBe(false);
    Array.from(host.querySelectorAll('button')).find(b => b.textContent.includes('Retry draft save'))!.click();
    const retry = http.expectOne(base + '/drafts');
    expect(retry.request.body.drafts[0].content.conclusion).toBe('Agreed');
    retry.flush({ saved: [{ procedureId, revision: 2, version: 1 }] });
    await vi.advanceTimersByTimeAsync(0);
    f.detectChanges();
    expect(f.componentInstance.confirmNavigation()).toBe(true);
    expect(mayUnload()).toBe(true);
    http.verify();
  });

  it('keeps offline edits and requires a deliberate retry, then blocks on a concurrent draft', async () => {
    const { f, http, host, conclusion } = await openPaper();
    vi.useFakeTimers();
    conclusion.value = 'Retain my offline change';
    conclusion.dispatchEvent(new Event('input'));
    f.detectChanges();
    await vi.advanceTimersByTimeAsync(1000);
    http.expectOne(base + '/drafts').error(new ProgressEvent('error'));
    await vi.advanceTimersByTimeAsync(5000);
    f.detectChanges();
    http.expectNone(base + '/drafts');
    expect(host.textContent).toContain('Draft save could not be confirmed');
    Array.from(host.querySelectorAll('button')).find(b => b.textContent.includes('Retry draft save'))!.click();
    http.expectOne(base + '/drafts').flush({}, { status: 409, statusText: 'Conflict' });
    await vi.advanceTimersByTimeAsync(0);
    f.detectChanges();
    expect(host.textContent).toContain('Copy your edits');
    expect(host.textContent).toContain('Unsaved changes');
    expect(conclusion.value).toBe('Retain my offline change');
    expect(host.querySelector('button')!.disabled).toBe(true);
    http.verify();
  });

  for (const failure of ['conflict', 'offline', 'wrong receipt']) {
    it('retains the draft and blocks repeat writes after ' + failure, async () => {
      const { f, http, host, conclusion, select } = await openPaper();
      expect(select.disabled).toBe(true);
      const button = host.querySelector('button')!;
      button.click();
      button.click();
      const save = http.expectOne(path + '/submit');
      expect(save.request.body.expected).toEqual({ procedureId, revision: 2, draftVersion: 0 });
      expect(save.request.body.conclusion).toBe('Confirmed register entry');
      if (failure === 'conflict') save.flush({}, { status: 409, statusText: 'Conflict' });
      else if (failure === 'offline') save.error(new ProgressEvent('error'));
      else save.flush({ procedureCode: 'WF-01-02', revision: 3, status: 'SUBMITTED' });
      await f.whenStable();
      f.detectChanges();
      expect(host.textContent).toContain(failure === 'conflict' ? 'Copy your changes' : 'outcome is not confirmed');
      expect(host.textContent).toContain('Unsaved changes');
      expect(conclusion.value).toBe('Confirmed register entry');
      expect(button.disabled).toBe(true);
      http.verify();
    });
  }

  it('clears the prior paper on engagement changes', async () => {
    const { f, host, http } = await openPaper();
    f.componentRef.setInput('engagementId', procedureId);
    f.detectChanges();
    expect(host.querySelector('textarea')).toBeNull();
    expect(host.textContent).not.toContain('Check source');
    http.verify();
  });
});
