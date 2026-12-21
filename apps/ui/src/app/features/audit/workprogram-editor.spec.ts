import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { WorkprogramEditor } from './workprogram-editor';

const id = '11111111-1111-4111-8111-111111111111';
const procedureId = '22222222-2222-4222-8222-222222222222';
const base = '/api/ui/engagements/' + id + '/workprogram';
const path = base + '/procedures/WF-01-01';

async function openPaper() {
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
  const row = { id: procedureId, procedureCode: 'WF-01-01', title: 'Inspect documents', status: 'RETURNED', duePhase: 'PLANNING_APPROVAL' };
  http.expectOne(base).flush({ canAdopt: false, adoption: { id, catalogCode: 'REV23-STD-AUDIT', catalogVersion: 1 }, procedures: [row] });
  f.detectChanges();
  await f.whenStable();
  const select = host.querySelector('select')!;
  select.value = row.procedureCode;
  select.dispatchEvent(new Event('change'));
  f.detectChanges();
  http.expectOne(path).flush({ ...row, procedureId, revision: 2, canSubmit: true, canReview: false, workPerformed: 'Checked the register',
    evidenceReferences: ['WP-1'], conclusion: 'Agreed', rationale: 'Check source' });
  f.detectChanges();
  await f.whenStable();
  const conclusion = host.querySelectorAll('textarea')[2]!;
  conclusion.value = 'Confirmed register entry';
  conclusion.dispatchEvent(new Event('input'));
  f.detectChanges();
  return { f, http, host, conclusion, select };
}

describe('workprogram editor', () => {
  for (const failure of ['conflict', 'offline', 'wrong receipt']) {
    it('retains the draft and blocks repeat writes after ' + failure, async () => {
      const { f, http, host, conclusion, select } = await openPaper();
      expect(select.disabled).toBe(true);
      const button = host.querySelector('button')!;
      button.click();
      button.click();
      const save = http.expectOne(path + '/submit');
      expect(save.request.body.expected).toEqual({ procedureId, revision: 2 });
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
