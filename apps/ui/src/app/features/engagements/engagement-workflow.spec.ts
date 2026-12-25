import { Component, input, output } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { EngagementReminders } from './engagement-reminders';
import { EngagementWorkflow } from './engagement-workflow';
import { WORKFLOW_PHASES } from './engagement-workflow-contracts';
import { WorkflowTaskCreate } from './workflow-task-create';
import { SessionService } from '../../core/session';

const engagementId = '11111111-1111-4111-8111-111111111111';

@Component({ selector: 'audit-engagement-reminders', template: '' })
class ReminderPanelStub {
  readonly engagementId = input.required<string>();
}

@Component({ selector: 'audit-workflow-task-create', template: '' })
class TaskCreateStub {
  readonly engagementId = input.required<string>();
  readonly phases = input.required<readonly unknown[]>();
  readonly created = output<void>();
}

function workflow() {
  const phases = WORKFLOW_PHASES.map((phase) => ({
    ...phase,
    status: phase.index === 1 ? 'BLOCKED' : 'NOT_STARTED',
    operationalDueDate: phase.index === 3 ? '2026-12-15' : null,
  }));
  return {
    engagementId,
    clientId: '22222222-2222-4222-8222-222222222222',
    serviceRoute: 'Audit',
    canonicalStage: 'FIELDWORK_ACTIVE',
    canonicalIndex: 6,
    canonicalLabel: 'Fieldwork active',
    currentPhase: phases[0],
    phases,
    responsibleRole: 'AuditManager',
    responsibleUsers: ['Synthetic Manager'],
    blockers: ['Synthetic review gate remains open.'],
    nextActions: [],
    archive: null,
    evaluatedAtUtc: '2026-10-18T08:00:00Z',
  };
}

const savedPlan = {
  id: '33333333-3333-4333-8333-333333333333',
  engagementId,
  periodEnd: '2026-12-31',
  fieldworkStartDate: '2027-01-07',
  draftReportDate: '2027-03-13',
  finalReportDate: '2027-04-15',
  statutoryFilingCutoff: '2027-04-30',
  archiveDeadlineDate: '2027-06-14',
  adjustmentReason: null,
  warningOverrideReason: null,
  warnings: [],
  revision: 1,
  scheduledByUserId: '44444444-4444-4444-8444-444444444444',
  scheduledAt: '2026-10-18T08:00:00Z',
  canConfigure: false,
};

describe('Engagement workflow saved milestone display', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EngagementWorkflow],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.overrideComponent(EngagementWorkflow, {
      remove: { imports: [EngagementReminders, WorkflowTaskCreate] },
      add: { imports: [ReminderPanelStub, TaskCreateStub] },
    });
    TestBed.inject(SessionService).current.set({
      userId: engagementId,
      firmId: engagementId,
      generation: '1',
      staff: true,
    });
  });

  afterEach(() => {
    TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true });
    TestBed.resetTestingModule();
  });

  function open(milestoneResponse: unknown, requestError?: { status: number; statusText: string }, workflowResponse: unknown = workflow()) {
    const fixture = TestBed.createComponent(EngagementWorkflow);
    fixture.componentRef.setInput('engagementId', engagementId);
    fixture.detectChanges();
    TestBed.tick();

    const http = TestBed.inject(HttpTestingController);
    http.expectOne(`/api/ui/engagements/${engagementId}/workflow`).flush(workflowResponse as object);
    http.expectOne(`/api/ui/engagements/${engagementId}/workflow/tasks`).flush({
      engagementId, tasks: [], truncated: false,
    });
    const milestoneRequest = http.expectOne(`/api/ui/engagements/${engagementId}/milestones`);
    if (requestError) {
      milestoneRequest.flush({ message: 'Access denied.' }, {
        status: requestError.status,
        statusText: requestError.statusText,
      });
    } else {
      milestoneRequest.flush(milestoneResponse as object | null);
    }
    http.expectOne(`/api/ui/engagements/${engagementId}/workflow/tasks/assignees`).flush([]);
    TestBed.tick();
    fixture.detectChanges();
    return fixture;
  }

  it('maps saved dates to their workflow phases and keeps task deadlines distinct', () => {
    const fixture = open(savedPlan);
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('Phase 3 · Audit Fieldwork · Fieldwork starts');
    expect(text).toContain('Phase 6 · Report and Delivery · Draft report');
    expect(text).toContain('Phase 6 · Report and Delivery · Final signed report');
    expect(text).toContain('Phase 6 · Report and Delivery · Statutory filing cutoff');
    expect(text).toContain('Phase 7 · Archive and Close · Archive deadline');
    expect(text).toContain('2027-01-07');
    expect(text).toContain('2027-03-13');
    expect(text).toContain('2027-04-15');
    expect(text).toContain('2027-04-30');
    expect(text).toContain('2027-06-14');
    expect(text).toContain('Next task due: 2026-12-15');
    expect(text).toContain('not independently validated against jurisdictional law');
    expect(text).toContain('Blocked');

    TestBed.inject(SessionService).clear();
    TestBed.tick();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('2027-01-07');
  });

  it('shows an explicit empty schedule only when the authorized endpoint returns null', () => {
    const fixture = open(null);
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('No saved milestone schedule is recorded.');
    expect(text).toContain('Next task due: 2026-12-15');
    expect(text).not.toContain('2027-04-30');
  });

  it('renders guidance beside its matching blocker and preserves fallbacks for unmapped or invalid details', () => {
    const cause = 'Unconditional Partner risk acceptance decision required';
    const fixture = open(null, undefined, {
      ...workflow(),
      blockers: ['Legacy gate', cause, 'Restricted gate'],
      blockerDetails: [
        { blockerIndex: 1, code: 'PARTNER_RISK_ACCEPTANCE_REQUIRED', cause,
          responsibleRole: 'Partner', guidance: 'Waiting for a current Partner decision.' },
        { blockerIndex: 2, code: 'OTHER', cause: 'Different gate',
          responsibleRole: 'Private role', guidance: 'Wrong guidance' },
      ],
    });
    const rows = Array.from(fixture.nativeElement.querySelectorAll('.blockers-section li')) as HTMLElement[];
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('Legacy gate');
    expect(rows[0].textContent).toContain('Responsible role: Unknown.');
    expect(rows[0].textContent).toContain('Detailed guidance is not available');
    expect(rows[1].textContent).toContain(cause);
    expect(rows[1].textContent).toContain('Responsible role: Partner');
    expect(rows[1].textContent).toContain('Waiting for a current Partner decision.');
    expect(rows[2].textContent).toContain('Restricted gate');
    expect(rows[2].textContent).toContain('Detailed guidance is not available');
    expect(rows[2].textContent).not.toContain('Wrong guidance');
    expect(rows[2].textContent).not.toContain('Private role');
  });

  it('renders a legacy blocker with fallback when details are null', () => {
    const fixture = open(null, undefined, { ...workflow(), blockerDetails: null });
    const row = fixture.nativeElement.querySelector('.blockers-section li') as HTMLElement;
    expect(row.textContent).toContain('Synthetic review gate remains open.');
    expect(row.textContent).toContain('Responsible role: Unknown.');
    expect(row.textContent).toContain('Detailed guidance is not available');
  });

  it('does not misreport a role-denied schedule read as an absent schedule', () => {
    const fixture = open(null, { status: 403, statusText: 'Forbidden' });
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('The saved milestone schedule is unavailable to your role');
    expect(text).not.toContain('No saved milestone schedule is recorded.');
  });

  it('renders only exact native planning evidence and refuses a mixed or incorrect response', () => {
    const fixture = TestBed.createComponent(EngagementWorkflow);
    fixture.componentRef.setInput('engagementId', engagementId);
    fixture.detectChanges();
    TestBed.tick();
    const http = TestBed.inject(HttpTestingController);
    const path = `/api/ui/engagements/${engagementId}/workflow`;
    const native = {
      auditContext: { clientName: 'Test client', legalName: null, periodStart: '2026-01-01', periodEnd: '2026-12-31', schedule: null, staffing: [] },
      evidenceGate: { command: 'START_FIELDWORK', unmet: [] },
      postRelease: null,
      nativeActivePlanningOnly: true, engagementId, clientId: savedPlan.id, serviceRoute: 'FinancialStatementAudit',
      canonicalStage: 'PORTAL_ACTIVE_PLANNING', canonicalIndex: null, currentPhase: 'AUDIT_PLANNING',
      canonicalLabel: 'Active audit planning', phases: null, responsibleRole: null, responsibleUsers: null,
      nextActions: null, blockers: null, archive: null, evaluatedAtUtc: savedPlan.scheduledAt,
      tasks: [{ id: savedPlan.scheduledByUserId, title: 'Review planning notes', staffedOwner: 'Test associate', status: 'OPEN', dueDate: '2026-12-20' }],
    };
    http.expectOne(path).flush(native);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Review planning notes');
    expect(fixture.nativeElement.textContent).toContain('No missing evidence is visible with your access');
    expect(fixture.nativeElement.textContent).toContain('Review planning notes · Open');
    expect(fixture.nativeElement.textContent).toContain('Legal entity: Unavailable');
    expect(fixture.nativeElement.textContent).toContain('No matching milestone plan');
    expect(fixture.nativeElement.textContent).toContain('Unavailable for this period');
    expect(fixture.nativeElement.textContent).toContain('0 of 1 complete');
    expect(fixture.nativeElement.querySelectorAll('.phase-step')).toHaveLength(7);
    expect(fixture.nativeElement.querySelector('[aria-current="step"]').textContent).toContain('Audit Planning');
    expect(fixture.nativeElement.querySelector('.phase-card li a').getAttribute('href')).toBe(`/app/engagements/${engagementId}/workflow/tasks/${savedPlan.scheduledByUserId}`);
    expect(fixture.nativeElement.textContent).toContain('Test associate');
    expect(fixture.nativeElement.querySelector('audit-workflow-task-create')).toBeNull();
    http.expectNone(path + '/tasks');
    http.expectNone(`/api/ui/engagements/${engagementId}/milestones`);

    fixture.componentInstance.load();
    const fieldwork = { ...native, auditContext: { ...native.auditContext, sourceMode: 'NATIVE_BOOKKEEPING' },
      evidenceGate: { command: 'SUBMIT_FOR_REVIEW', unmet: ['Submit outstanding procedures'] },
      nativeActivePlanningOnly: false, canonicalStage: 'FIELDWORK_EXECUTION',
      currentPhase: 'AUDIT_FIELDWORK', canonicalLabel: 'Audit fieldwork',
      tasks: [{ ...native.tasks[0], status: 'COMPLETED' }, { ...native.tasks[0], id: engagementId, status: 'CANCELLED' }] };
    http.expectOne(path).flush(fieldwork);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-current="step"]').textContent).toContain('Audit Fieldwork');
    expect(fixture.nativeElement.textContent).toContain('Books kept here');
    expect(fixture.nativeElement.textContent).toContain('1 of 1 complete');
    expect(fixture.nativeElement.textContent).toContain('Submit outstanding procedures');
    expect(fixture.nativeElement.textContent).not.toContain('No missing evidence is visible with your access');
    expect(fixture.nativeElement.querySelectorAll('.phase-step.completed')).toHaveLength(0);
    fixture.componentInstance.load();
    http.expectOne(path).flush({ ...fieldwork, evidenceGate: null });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Gate readiness unavailable');
    expect(fixture.nativeElement.textContent).not.toContain('Submit outstanding procedures');
    fixture.componentInstance.load();
    http.expectOne(path).flush({ ...fieldwork, evidenceGate: native.evidenceGate });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unsupported workflow response format');
    fixture.componentInstance.load();
    http.expectOne(path).flush({ ...fieldwork, currentPhase: 'PARTNER_SIGNOFF' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unsupported workflow response format');
    fixture.componentInstance.load();
    http.expectOne(path).flush({ ...native, phases: [] });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unsupported workflow response format');
    expect(fixture.nativeElement.textContent).not.toContain('Review planning notes');

    fixture.componentInstance.load();
    http.expectOne(path).flush({ ...native, engagementId: savedPlan.id });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Review planning notes');
  });

  it('renders staffing and authoritative post-release stages and rejects mismatched postRelease payloads', () => {
    const fixture = TestBed.createComponent(EngagementWorkflow);
    fixture.componentRef.setInput('engagementId', engagementId);
    fixture.detectChanges();
    TestBed.tick();
    const http = TestBed.inject(HttpTestingController);
    const path = `/api/ui/engagements/${engagementId}/workflow`;
    const base = {
      nativeActivePlanningOnly: false,
      engagementId,
      clientId: savedPlan.id,
      serviceRoute: 'FinancialStatementAudit',
      auditContext: {
        sourceMode: 'EXTERNAL_SOURCE',
        clientName: 'Test client',
        legalName: 'Test client WLL',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        schedule: null,
        staffing: [{ role: 'Engagement Partner', name: 'Partner User' }],
      },
      canonicalIndex: null,
      phases: null,
      responsibleRole: null,
      responsibleUsers: null,
      nextActions: null,
      blockers: null,
      archive: null,
      evaluatedAtUtc: savedPlan.scheduledAt,
      tasks: [],
    };
    const digestA = 'a'.repeat(64);
    const digestB = 'b'.repeat(64);
    const digestC = 'c'.repeat(64);

    http.expectOne(path).flush({
      ...base,
      canonicalStage: 'DELIVERABLE_RELEASE',
      currentPhase: 'REPORT_DELIVERY',
      canonicalLabel: 'Report & delivery',
      evidenceGate: { command: 'RELEASE_FINAL_PACKAGE', unmet: ['Pin final balance fee note'] },
      postRelease: {
        signedReportSha256: digestA,
        releaseId: null,
        bundleManifestSha256: null,
        portalUploadsFrozenAt: null,
        archiveDeadline: null,
        localArchiveStatus: null,
        localManifestSha256: null,
        secondarySharePointStatus: 'NOT_CONFIGURED',
        amendmentCount: 0,
        latestAmendmentStatus: null,
        readOnly: false,
      },
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Staffed team (1)');
    expect(fixture.nativeElement.textContent).toContain('Engagement Partner: Partner User');
    expect(fixture.nativeElement.querySelector('[aria-current="step"]').textContent).toContain('Report and Delivery');
    expect(fixture.nativeElement.textContent).toContain(digestA);
    expect(fixture.nativeElement.textContent).toContain('Pin final balance fee note');

    fixture.componentInstance.load();
    http.expectOne(path).flush({
      ...base,
      canonicalStage: 'COMPLIANCE_COUNTDOWN',
      currentPhase: 'ARCHIVE_CLOSE',
      canonicalLabel: 'Compliance countdown',
      evidenceGate: { command: 'LOCK_ARCHIVE', unmet: [] },
      postRelease: {
        signedReportSha256: digestA,
        releaseId: savedPlan.id,
        bundleManifestSha256: digestB,
        portalUploadsFrozenAt: savedPlan.scheduledAt,
        archiveDeadline: {
          overdue: true,
          daysOverdue: 3,
          deadlineId: savedPlan.id,
          deadlineState: 'FAILED',
          deadlineFailedAt: savedPlan.scheduledAt,
          deadlineCompletedAt: null,
          rearmable: true,
          holdDeferred: false,
          escalation: 'The 60-day compliance archive deadline is overdue and its automatic freeze FAILED.',
        },
        localArchiveStatus: 'REVIEWED',
        localManifestSha256: digestC,
        secondarySharePointStatus: 'BLOCKED_EXTERNAL',
        amendmentCount: 0,
        latestAmendmentStatus: null,
        readOnly: false,
      },
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-current="step"]').textContent).toContain('Archive and Close');
    expect(fixture.nativeElement.textContent).toContain('automatic freeze FAILED');
    expect(fixture.nativeElement.textContent).toContain('BLOCKED_EXTERNAL');

    fixture.componentInstance.load();
    http.expectOne(path).flush({
      ...base,
      canonicalStage: 'ARCHIVED_READ_ONLY',
      currentPhase: 'ARCHIVE_CLOSE',
      canonicalLabel: 'Archived (read-only)',
      evidenceGate: null,
      postRelease: {
        signedReportSha256: digestA,
        releaseId: savedPlan.id,
        bundleManifestSha256: digestB,
        portalUploadsFrozenAt: savedPlan.scheduledAt,
        archiveDeadline: {
          overdue: false,
          daysOverdue: 0,
          deadlineId: savedPlan.id,
          deadlineState: 'COMPLETED',
          deadlineFailedAt: null,
          deadlineCompletedAt: savedPlan.scheduledAt,
          rearmable: false,
          holdDeferred: false,
          escalation: null,
        },
        localArchiveStatus: 'FROZEN',
        localManifestSha256: digestC,
        secondarySharePointStatus: 'NOT_CONFIGURED',
        amendmentCount: 2,
        latestAmendmentStatus: 'CLOSED',
        readOnly: true,
      },
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('read-only');
    expect(fixture.nativeElement.textContent).toContain('Linked amendments: 2 (latest: CLOSED)');
    expect(fixture.nativeElement.textContent).not.toContain('Gate readiness unavailable');

    fixture.componentInstance.load();
    http.expectOne(path).flush({
      ...base,
      canonicalStage: 'DELIVERABLE_RELEASE',
      currentPhase: 'REPORT_DELIVERY',
      canonicalLabel: 'Report & delivery',
      evidenceGate: { command: 'RELEASE_FINAL_PACKAGE', unmet: [] },
      postRelease: null,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unsupported workflow response format');

    fixture.componentInstance.load();
    http.expectOne(path).flush({
      ...base,
      canonicalStage: 'FIELDWORK_EXECUTION',
      currentPhase: 'AUDIT_FIELDWORK',
      canonicalLabel: 'Audit fieldwork',
      evidenceGate: { command: 'SUBMIT_FOR_REVIEW', unmet: [] },
      postRelease: {
        signedReportSha256: digestA,
        releaseId: null,
        bundleManifestSha256: null,
        portalUploadsFrozenAt: null,
        archiveDeadline: null,
        localArchiveStatus: null,
        localManifestSha256: null,
        secondarySharePointStatus: 'NOT_CONFIGURED',
        amendmentCount: 0,
        latestAmendmentStatus: null,
        readOnly: false,
      },
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unsupported workflow response format');
  });

  it('announces workflow loading through a persistent status region and clears it after the response', () => {
    const fixture = TestBed.createComponent(EngagementWorkflow);
    fixture.componentRef.setInput('engagementId', engagementId);
    fixture.detectChanges();
    TestBed.tick();

    const http = TestBed.inject(HttpTestingController);
    const workflowRequest = http.expectOne(`/api/ui/engagements/${engagementId}/workflow`);
    const status = fixture.nativeElement.querySelector('[role="status"].workflow-loading-status') as HTMLElement;
    expect(status).toBeTruthy();
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.getAttribute('aria-atomic')).toBe('true');
    expect(status.textContent).toContain('Evaluating engagement progression...');

    workflowRequest.flush(workflow());
    fixture.detectChanges();
    expect(status.textContent?.trim()).toBe('');

    http.expectOne(`/api/ui/engagements/${engagementId}/workflow/tasks`).flush({
      engagementId, tasks: [], truncated: false,
    });
    http.expectOne(`/api/ui/engagements/${engagementId}/milestones`).flush(null);
    http.expectOne(`/api/ui/engagements/${engagementId}/workflow/tasks/assignees`).flush([]);
    TestBed.tick();
    fixture.detectChanges();
    fixture.destroy();
  });

  it('shows the tasks of the team to somebody who does not decide the stage', () => {
    const { fixture, http, path } = nativeStage('FIELDWORK_EXECUTION', 'AUDIT_FIELDWORK', 'Audit fieldwork');
    const host = fixture.nativeElement as HTMLElement, refuse = () => { http.expectOne(path).flush({ code: 'scope.denied' }, { status: 403, statusText: 'Forbidden' }); };
    refuse();
    http.expectOne(path + '/tasks').flush({ engagementId, truncated: false, tasks: [{ id: savedPlan.id, title: 'Count the stock', phase: 'AUDIT_FIELDWORK', ordinal: 1,
      status: 'IN_PROGRESS', assigneeUserId: null, assigneeDisplayName: null, revision: 1, dueDate: null, fsliCode: null }] });
    fixture.detectChanges();
    expect(host.querySelector('li a')!.getAttribute('href')).toBe(`/app/engagements/${engagementId}/workflow/tasks/${savedPlan.id}`);
    expect(host.querySelector('[role=alert]')).toBeNull();
    fixture.componentInstance.load();
    refuse();
    http.expectOne(path + '/tasks').flush({}, { status: 403, statusText: 'Forbidden' });
    fixture.detectChanges();
    expect(host.querySelector('[role=alert]')!.textContent).toContain('not available to your role');
    http.verify();
  });

  it('records a reviewed decision once and shows the refusal of the server in words', () => {
    const { fixture, http, path } = nativeStage('PARTNER_APPROVAL', 'PARTNER_SIGNOFF', 'Partner sign-off');
    const gate = { command: 'AUTHORIZE_FINAL_REPORT', unmet: [] as string[] };
    http.expectOne(path).flush(stage({ evidenceGate: gate }));
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const button = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent!.trim() === 'Authorize the final report');
    // Without the right to decide there is a sentence, not a button.
    expect(button()).toBeUndefined();
    expect(host.textContent).toContain('An authorized decision is still required.');

    fixture.componentInstance.load();
    http.expectOne(path).flush(stage({ evidenceGate: { ...gate, decision: { expectedVersion: 5 } } }));
    fixture.detectChanges();
    expect(button()!.disabled).toBe(true);
    const review = host.querySelector<HTMLInputElement>('.phase-card input[type=checkbox]')!;
    review.click(); fixture.detectChanges();
    button()!.click(); fixture.detectChanges();
    const first = http.expectOne(path + '/decision');
    expect(first.request.body).toMatchObject({ command: 'AUTHORIZE_FINAL_REPORT', expectedVersion: 5, reviewed: true });
    fixture.componentInstance.decide(fixture.componentInstance.nativeWorkflow()!);
    http.expectNone(path + '/decision');
    first.flush({ code: 'gate.blocked', message: 'A new difference is open.' }, { status: 400, statusText: 'Bad Request' });
    http.expectOne(path).flush(stage({ evidenceGate: { ...gate, decision: { expectedVersion: 5 } } }));
    fixture.detectChanges();
    expect(host.querySelector('[role=alert]')!.textContent).toContain('A new difference is open.');

    host.querySelector<HTMLInputElement>('.phase-card input[type=checkbox]')!.click(); fixture.detectChanges();
    button()!.click();
    const second = http.expectOne(path + '/decision');
    expect(second.request.body.idempotencyKey).toBe(first.request.body.idempotencyKey);
    second.flush({ state: 'DELIVERABLE_RELEASE', version: 6 });
    http.expectOne(path).flush(stage({ evidenceGate: { ...gate, unmet: ['Something else'] } }));
    fixture.detectChanges();
    expect(host.textContent).toContain('The decision is recorded.');
    http.verify();
  });

  it('never offers a decision while evidence is open', () => {
    const { fixture, http, path } = nativeStage('PARTNER_APPROVAL', 'PARTNER_SIGNOFF', 'Partner sign-off');
    http.expectOne(path).flush(stage({ evidenceGate: { command: 'AUTHORIZE_FINAL_REPORT', unmet: ['Open'], decision: { expectedVersion: 5 } } }));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Unsupported workflow response format.');
  });

  let stage: (change: object) => object;
  function nativeStage(canonicalStage: string, currentPhase: string, canonicalLabel: string) {
    const path = `/api/ui/engagements/${engagementId}/workflow`;
    stage = change => ({ nativeActivePlanningOnly: false, auditContext: null, postRelease: null, engagementId,
      clientId: '22222222-2222-4222-8222-222222222222', serviceRoute: 'FinancialStatementAudit', canonicalStage, currentPhase, canonicalLabel,
      canonicalIndex: null, phases: null, responsibleRole: null, responsibleUsers: null, nextActions: null, blockers: null, archive: null,
      evaluatedAtUtc: savedPlan.scheduledAt, tasks: [], ...change });
    const fixture = TestBed.createComponent(EngagementWorkflow);
    fixture.componentRef.setInput('engagementId', engagementId);
    fixture.detectChanges();
    return { fixture, http: TestBed.inject(HttpTestingController), path };
  }
});
