import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { WorkspaceAvailability } from '../../core/workspace-availability';
import { NativeWorkQueue } from './native-work-queue';

const engagementId = '11111111-1111-4111-8111-111111111111', taskId = '22222222-2222-4222-8222-222222222222';
const row = { engagementId, taskId, title: 'Synthetic operational task', taskStatus: 'OPEN', dueDate: null,
  clientName: 'Example Ltd', engagementPeriod: '2026-01-01 – 2026-12-31', engagementServiceRoute: 'FinancialStatementAudit',
  assigneeUserId: taskId, assigneeDisplayName: 'Assigned staff', unmetTaskDependencies: 2, unmetEvidencePrerequisites: 1, onHold: false };
const key = 'A'.repeat(64);
const root = '/api/ui/work/tasks?view=';
describe('bounded native operational task list', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('keeps native views independent, scopes exact links and clears details on unsupported or expired access', () => {
    const marker = signal<'available' | 'not_enabled'>('not_enabled');
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: WorkspaceAvailability, useValue: { current: () => ({ nativeTasks: marker(), tasks: 'not_enabled' }), revision: signal(0) } }] });
    const session = TestBed.inject(SessionService);
    session.current.set({ userId: taskId, firmId: engagementId, generation: '1', staff: true });
    const fixture = TestBed.createComponent(NativeWorkQueue);
    const host = fixture.nativeElement as HTMLElement;
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges(); TestBed.tick();
    http.expectNone(r => r.url.startsWith(root));
    marker.set('available'); TestBed.tick();
    http.expectOne(root + 'MY_TASKS&pageSize=50').flush({ view: 'MY_TASKS', tasks: [row], hasMore: true,
      nextCursor: { taskId, dueDate: null, contextKey: key }, summary: null });
    fixture.detectChanges();
    expect(host.textContent).toContain('Example Ltd');
    expect(host.textContent).toContain('Pending dependencies: 2');
    expect(host.textContent).toContain('Unmet evidence requirements: 1');
    expect(host.querySelector('li a')?.getAttribute('href')).toBe(`/app/engagements/${engagementId}/workflow/tasks/${taskId}`);
    expect(host.textContent).not.toContain('Waiting for client');
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Next tasks')!.click();
    TestBed.tick();
    const next = http.expectOne(root + 'MY_TASKS&pageSize=50&afterTaskId=' + taskId + '&afterContextKey=' + key);
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Team')!.click();
    TestBed.tick();
    expect(next.cancelled).toBe(true);
    const blocked = http.expectOne(root + 'TEAM&pageSize=50');
    blocked.flush({ code: 'workflow.queue-evidence-unsupported', message: 'The task population cannot be evaluated.' },
      { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    expect(host.textContent).toContain('The task population cannot be evaluated.');
    expect(host.textContent).not.toContain(row.title);
    marker.set('not_enabled'); TestBed.tick(); fixture.detectChanges();
    expect(host.querySelector('a')).toBeNull();
    http.expectNone(r => r.method !== 'GET');
    http.verify();
  });
});
