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
const row = { id: taskId, revision: 1, title: 'Exact synthetic task', phase: 'AUDIT_PLANNING', status: 'OPEN', dueDate: null };

describe('exact read-only workflow task route', () => {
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
    http.expectNone(root + '/' + taskId + '/dependencies');
    host.querySelector<HTMLButtonElement>('button')!.click();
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
    host.querySelector<HTMLButtonElement>('button')!.click();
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
    http.expectOne({ method: 'GET', url }).flush({ engagementId, taskId, taskRevision: row.revision, canManage: true, rules });
    fixture.detectChanges();
    const panel = host.querySelector('[aria-label="Evidence prerequisites"]')!;
    expect(panel.textContent).toContain(withRule ? 'Not satisfied' : 'No domain-evidence prerequisites are recorded');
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
    expect(host.textContent).not.toContain('No domain-evidence prerequisites are recorded');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    http.verify();
  });
});
