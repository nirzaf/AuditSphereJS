import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { decode, obj } from '../../core/decode';
import { taskFacts, WorkflowTaskActions } from './workflow-task-actions';

const engagementId = '11111111-1111-4111-8111-111111111111', id = '22222222-2222-4222-8222-222222222222', colleague = '33333333-3333-4333-8333-333333333333';
const root = `/api/ui/engagements/${engagementId}/workflow/tasks`;
const bare = { id, revision: 4, title: 'Agree the plan', status: 'IN_PROGRESS', dueDate: null };

describe('task actions', () => {
  afterEach(() => TestBed.resetTestingModule());
  function open(rights: Record<string, unknown>) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: engagementId, firmId: engagementId, generation: '1', staff: true });
    const fixture = TestBed.createComponent(WorkflowTaskActions), host = fixture.nativeElement as HTMLElement;
    const results: { message: string; failed: boolean }[] = [];
    fixture.componentInstance.changed.subscribe(result => results.push(result));
    fixture.componentRef.setInput('engagementId', engagementId);
    fixture.componentRef.setInput('task', decode(obj(taskFacts), { ...bare, ...rights }));
    const render = () => { fixture.detectChanges(); TestBed.tick(); };
    render();
    const click = (name: string) => { [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === name)!.click(); render(); };
    const type = (selector: string, value: string, event = 'input') => { const field = host.querySelector<HTMLInputElement>(selector)!; field.value = value; field.dispatchEvent(new Event(event)); render(); };
    const buttons = () => [...host.querySelectorAll('button')].map(button => button.textContent!.trim());
    return { host, click, type, buttons, render, results, http: TestBed.inject(HttpTestingController), settle: async () => { await new Promise(done => setTimeout(done)); await fixture.whenStable(); render(); } };
  }

  it('offers only what the server allows and says why the task waits', () => {
    const { host, buttons } = open({ unmetTaskDependencies: 2, unmetEvidencePrerequisites: 1, onHold: true });
    expect(buttons()).toEqual(['Show history']);
    for (const line of ['On hold.', '2 earlier tasks are not finished.', 'Evidence is missing.']) expect(host.textContent).toContain(line);
  });

  it('completes the task once, for the revision on the page', async () => {
    const { click, results, http, settle } = open({ canComplete: true });
    click('Complete task'); click('Complete task');
    const sent = http.expectOne(`${root}/${id}/complete`);
    expect(sent.request.body).toEqual({ expectedRevision: 4 });
    sent.flush({ value: true }); await settle();
    expect(results).toEqual([{ message: 'The task is completed.', failed: false }]);
  });

  it('gives the task to somebody else and changes or removes the due date', async () => {
    const { host, click, type, http, settle } = open({ canAssign: true, canChangeDueDate: true, assigneeUserId: id, assigneeDisplayName: 'Sam', dueDate: '2027-02-01' });
    click('Give to somebody else');
    http.expectOne(`${root}/assignees`).flush([{ userId: id, displayName: 'Sam' }, { userId: colleague, displayName: 'Casey' }]); await settle();
    expect([...host.querySelectorAll('option')].map(option => option.textContent)).toEqual(['Choose a person', 'Casey']);
    type('select', colleague, 'change'); click('Assign the task');
    http.expectOne(request => request.url === `${root}/${id}/reassign` && request.body.assigneeUserId === colleague).flush({ value: true }); await settle();
    click('Change due date'); type('input[type=date]', ''); click('Save due date');
    http.expectOne(request => request.url === `${root}/${id}/due-date` && request.body.dueDate === null && request.body.expectedRevision === 4).flush({ value: true });
  });

  it('asks a second person for a reason when a cancelled task does not apply', async () => {
    const { host, click, type, results, http, settle } = open({ status: 'CANCELLED', appliesWhen: 'The client is listed.', canConfirmNotApplicable: true, canReopen: true });
    expect(host.textContent).toContain('still counts until a second manager confirms');
    click('Confirm that it does not apply'); click('Confirm');
    http.expectNone(request => request.method === 'POST');
    type('textarea', ' No listing. '); click('Confirm');
    const sent = http.expectOne(`${root}/${id}/not-applicable`);
    expect(sent.request.body).toEqual({ reason: 'No listing.', expectedRevision: 4 });
    // A refusal that can be corrected keeps the form. A lost answer makes the page read the task again.
    sent.flush({ code: 'gate.blocked', message: 'Not now.' }, { status: 400, statusText: 'Refused' }); await settle();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Not now.');
    expect(host.querySelector('textarea')!.value).toBe(' No listing. ');
    expect(results).toEqual([]);
    click('Confirm');
    http.expectOne(`${root}/${id}/not-applicable`).flush({}, { status: 503, statusText: 'Lost' }); await settle();
    expect(results).toEqual([{ message: 'The answer was lost. The page now shows what is recorded.', failed: true }]);
  });

  it('shows who did what and why', async () => {
    const { host, click, http, settle } = open({});
    click('Show history');
    http.expectOne(`${root}/${id}/activity`).flush({ events: [{ id, kind: 'TASK_NOT_APPLICABLE', actorDisplayName: 'Pax Partner', assigneeDisplayName: null, newDueDate: null,
      occurredAt: '2027-01-05T08:00:00Z', reason: 'Checked: no listing.' }] }); await settle();
    expect(host.textContent).toMatch(/Confirmed: does not apply\s+by Pax Partner/);
    expect(host.textContent).toContain('Checked: no listing.');
  });
});
