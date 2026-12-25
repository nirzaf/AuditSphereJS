import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { ExactWorkflowTask } from './exact-workflow-task';
import { SessionService } from '../../core/session';

const engagementId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const otherTask = '33333333-3333-4333-8333-333333333333';
const root = `/api/ui/engagements/${engagementId}/workflow/tasks`;
const row = { id: taskId, pendingPbc: true, revision: 1, title: 'Exact synthetic task', phase: 'AUDIT_PLANNING', status: 'OPEN', dueDate: null };

describe('exact workflow task route', () => {
  afterEach(() => TestBed.resetTestingModule());
  function open() {
    const paramMap = new BehaviorSubject(convertToParamMap({ engagementId, taskId }));
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: ActivatedRoute, useValue: { paramMap } }] });
    const session = TestBed.inject(SessionService);
    session.current.set({ userId: engagementId, firmId: engagementId, generation: '1', staff: true });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ExactWorkflowTask);
    fixture.detectChanges(); TestBed.tick();
    return { fixture, session, http, paramMap, host: fixture.nativeElement as HTMLElement };
  }

  it('reads only the exact task, then loads its retained ordering on demand', () => {
    const { fixture, http, host } = open();
    http.expectOne(root + '?taskId=' + taskId).flush({ engagementId, tasks: [row], truncated: false });
    fixture.detectChanges();
    expect(host.textContent).toContain(row.title);
    expect(host.textContent).toContain('A draft does not satisfy this task.');
    http.expectNone(root + '/' + taskId + '/dependencies');
    [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Review task ordering'))!.click();
    fixture.detectChanges(); TestBed.tick();
    http.expectOne(root + '/' + taskId + '/dependencies').flush({ engagementId, taskId, taskRevision: 1, canManage: true,
      tasks: [{ taskId, bindingId: taskId, title: row.title, status: 'OPEN', revision: 1 },
        { taskId: otherTask, bindingId: otherTask, title: 'Prior task', status: 'OPEN', revision: 1 }],
      references: [{ predecessorTaskId: otherTask, required: true, version: 0, reason: 'Pinned template ordering.' }] });
    fixture.detectChanges();
    expect(host.textContent).toContain('Prior task');
    expect(host.textContent).toContain('Pinned template edge');
    expect(host.textContent).not.toContain('Review dependency withdrawal');
    http.expectNone('/api/ui/work/tasks');
    http.expectNone(r => r.method !== 'GET');
    http.verify();
  });

  it('removes the current task after authorization loss and never broadens an invalid route', () => {
    const { fixture, http, host, paramMap } = open();
    http.expectOne(root + '?taskId=' + taskId).flush({ engagementId, tasks: [row], truncated: false });
    fixture.detectChanges();
    [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Review task ordering'))!.click();
    fixture.detectChanges(); TestBed.tick();
    http.expectOne(root + '/' + taskId + '/dependencies').flush({}, { status: 403, statusText: 'Forbidden' });
    fixture.detectChanges(); TestBed.tick();
    expect(host.textContent).not.toContain(row.title);
    expect(host.textContent).toContain('no longer available');
    for (const badId of ['', 'invalid', '00000000-0000-0000-0000-000000000000']) {
      paramMap.next(convertToParamMap({ engagementId, taskId: badId }));
      TestBed.tick(); fixture.detectChanges();
      expect(host.textContent).toContain('Invalid engagement or task reference');
      http.expectNone(() => true);
    }
    http.verify();
  });

  it('cancels obsolete reads and never renders another task or the previous task', () => {
    const { fixture, session, http, paramMap, host } = open();
    const initial = http.expectOne(root + '?taskId=' + taskId);
    paramMap.next(convertToParamMap({ engagementId, taskId: otherTask }));
    TestBed.tick();
    expect(initial.cancelled).toBe(true);
    http.expectOne(root + '?taskId=' + otherTask).flush({ engagementId, tasks: [row], truncated: false });
    fixture.detectChanges();
    expect(host.textContent).not.toContain(row.title);
    paramMap.next(convertToParamMap({ engagementId, taskId }));
    TestBed.tick();
    const pending = http.expectOne(root + '?taskId=' + taskId);
    session.current.set(null);
    TestBed.tick(); fixture.detectChanges();
    expect(pending.cancelled).toBe(true);
    expect(host.textContent).not.toContain(row.title);
    http.expectNone(root);
    http.verify();
  });
  it.each([false, true])('reads exact prerequisites on demand and keeps them read-only (rule: %s)', withRule => {
    const { fixture, http, host, session } = open();
    http.expectOne(root + '?taskId=' + taskId).flush({ engagementId, tasks: [row], truncated: false });
    fixture.detectChanges();
    const url = root + '/' + taskId + '/evidence';
    http.expectNone(url);
    [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Review prerequisites'))!.click();
    fixture.detectChanges(); TestBed.tick();
    const rules = withRule ? [{
      id: otherTask, kind: 'CURRENT_MATERIALITY_APPROVED', sourceId: null, state: 'REQUIRED', version: 1,
      satisfied: false, sourceState: 'MISSING', message: 'Current approved materiality is unavailable.',
      sourceRevision: null, inputGeneration: null, reason: 'Pinned contextual prerequisite', occurredAt: '2026-12-16T00:00:00Z',
    }] : [];
    http.expectOne({ method: 'GET', url }).flush({ engagementId, taskId, taskRevision: row.revision, canManage: false, rules });
    fixture.detectChanges();
    const panel = host.querySelector('[aria-label="Evidence prerequisites"]')!;
    expect(panel.textContent).toContain(withRule ? 'Not satisfied' : 'No separate evidence rules are recorded');
    expect(panel.textContent).toContain('do not grant professional clearance');
    expect(panel.querySelector('button, form')).toBeNull();
    expect(panel.textContent).not.toContain('Currently satisfied');
    session.current.set(null); TestBed.tick(); fixture.detectChanges();
    expect(host.querySelector('[aria-label="Evidence prerequisites"]')).toBeNull();
    http.expectNone(r => r.method !== 'GET');
    http.verify();
  });

  it('does not display evidence from an obsolete task revision', () => {
    const { fixture, http, host } = open();
    http.expectOne(root + '?taskId=' + taskId).flush({ engagementId, tasks: [row], truncated: false });
    fixture.detectChanges();
    [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Review prerequisites'))!.click();
    fixture.detectChanges(); TestBed.tick();
    http.expectOne(root + '/' + taskId + '/evidence')
      .flush({ engagementId, taskId, taskRevision: row.revision + 1, canManage: false, rules: [] });
    fixture.detectChanges();
    expect(host.textContent).not.toContain('No separate evidence rules are recorded');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    http.verify();
  });
  it('can check an exact pending receipt after task closure but never reopen the editor or trust a mismatched receipt', async () => {
    const scope = `auditsphere.exact-materiality:${engagementId}:${engagementId}:${engagementId}:${taskId}`;
    const saved = JSON.stringify({ key: otherTask, revision: 1 });
    sessionStorage.setItem(scope, saved);
    try {
      const { fixture, http, host } = open();
      const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name)!;
      const closed = { ...row, status: 'COMPLETED', revision: 3 };
      const read = () => {
        http.expectOne(root + '?taskId=' + taskId).flush({ engagementId, tasks: [closed], truncated: false });
        fixture.detectChanges();
      };
      read();
      button('Review prerequisites').click(); fixture.detectChanges(); TestBed.tick();
      const url = root + '/' + taskId + '/evidence';
      const view = { engagementId, taskId, taskRevision: 3, canManage: false, rules: [] };
      http.expectOne(url).flush(view);
      fixture.detectChanges();
      expect(host.querySelector('textarea')).toBeNull();
      button('Read saved prerequisite change').click();
      http.expectOne({ method: 'GET', url: url + '/receipts/' + otherTask }).flush({ engagementId, taskId: otherTask,
        idempotencyKey: otherTask, ruleRevisionId: engagementId, taskRevision: 2 });
      await Promise.resolve(); await Promise.resolve();
      read(); TestBed.tick();
      http.expectOne(url).flush(view);
      fixture.detectChanges();
      expect(host.textContent).toContain('No matching saved receipt was confirmed');
      expect(host.textContent).not.toContain('Prerequisite change confirmed.');
      expect(sessionStorage.getItem(scope)).toBe(saved);
      expect(host.querySelector('textarea')).toBeNull();
      http.expectNone(r => r.method !== 'GET'); http.verify();
    } finally { sessionStorage.removeItem(scope); }
  });

  it('reviews exact contextual materiality then recovers an unknown write without resending', async () => {
    sessionStorage.clear();
    const { fixture, http, host } = open();
    const buttons = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === label)!;
    http.expectOne(root + '?taskId=' + taskId).flush({ engagementId, tasks: [row], truncated: false });
    fixture.detectChanges();
    buttons('Review prerequisites').click();
    fixture.detectChanges(); TestBed.tick();
    const url = root + '/' + taskId + '/evidence';
    http.expectOne(url).flush({ engagementId, taskId, taskRevision: 1, canManage: true, rules: [] });
    fixture.detectChanges();
    const reason = host.querySelector('textarea')!;
    reason.value = '  Review contextual evidence  ';
    reason.dispatchEvent(new Event('input'));
    fixture.detectChanges(); buttons('Review requiring current materiality').click();
    fixture.detectChanges();
    expect(buttons('Save reviewed prerequisite').disabled).toBe(true);
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    fixture.detectChanges(); buttons('Save reviewed prerequisite').click();
    const command = http.expectOne({ method: 'POST', url }), key = command.request.body.idempotencyKey;
    expect(command.request.body).toEqual({ kind: 'CURRENT_MATERIALITY_APPROVED', sourceId: null, required: true,
      reason: 'Review contextual evidence', expectedRevision: 1, idempotencyKey: key });
    expect(Object.values(sessionStorage).join('')).not.toContain('Review contextual evidence');
    command.flush({}, { status: 503, statusText: 'Unconfirmed' });
    await Promise.resolve(); await Promise.resolve(); fixture.detectChanges();
    buttons('Read saved prerequisite change').click();
    http.expectOne({ method: 'GET', url: url + '/receipts/' + key }).flush({ engagementId, taskId, idempotencyKey: key,
      ruleRevisionId: otherTask, taskRevision: 2 });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(root + '?taskId=' + taskId).flush({ engagementId, tasks: [{ ...row, revision: 2 }], truncated: false });
    TestBed.tick();
    http.expectOne(url).flush({ engagementId, taskId, taskRevision: 2, canManage: true, rules: [] });
    fixture.detectChanges();
    expect(host.textContent).toContain('Prerequisite change confirmed');
    expect(sessionStorage.length).toBe(0);
    http.expectNone(r => r.method === 'POST');
    http.verify();
  });
});
