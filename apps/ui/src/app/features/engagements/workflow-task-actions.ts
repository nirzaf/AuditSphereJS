import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, date, guid, instant, int, nullable, obj, str, type Decoded } from '../../core/decode';
import { SHARED } from '../../core/ui';

const flag = (value: unknown, path: string) => value === undefined ? false : bool(value, path);
const maybe = <T>(read: (value: unknown, path: string) => T) => (value: unknown, path: string): T | null => value === undefined ? null : nullable(read)(value, path);
/** What the server says about one task, with what this person may do to it now. A right that is missing counts as refused. */
export const taskFacts = {
  id: guid, revision: int, title: str(300), status: str(40), dueDate: nullable(date),
  assigneeUserId: maybe(guid), assigneeDisplayName: maybe(str(200)), plannedEffortMinutes: maybe(int), appliesWhen: maybe(str(500)),
  unmetTaskDependencies: (value: unknown, path: string) => value === undefined ? 0 : int(value, path),
  unmetEvidencePrerequisites: (value: unknown, path: string) => value === undefined ? 0 : int(value, path),
  onHold: flag, notApplicable: flag, canComplete: flag, canChangeDueDate: flag, canAssign: flag, canCancel: flag, canReopen: flag,
  canSuspend: flag, canResume: flag, canConfirmNotApplicable: flag,
};
export type TaskFacts = Decoded<typeof taskFacts>;
const people = arr(obj({ userId: guid, displayName: str(200) }), 200);
const history = obj({ events: arr(obj({ id: guid, kind: str(40), actorDisplayName: str(200), assigneeDisplayName: nullable(str(200)),
  newDueDate: nullable(date), occurredAt: instant, reason: nullable(str(2000)) }), 100) });

type Action = 'due-date' | 'assign' | 'suspend' | 'resume' | 'cancel' | 'not-applicable' | 'reopen';
const COPY: Record<Action, { button: string; save: string; done: string; help: string }> = {
  'due-date': { button: 'Change due date', save: 'Save due date', done: 'The due date is changed.', help: 'Leave the date empty if the task has no due date.' },
  assign: { button: 'Assign', save: 'Assign the task', done: 'The task has a new owner.', help: 'Only people on the team who may do this work are listed.' },
  suspend: { button: 'Put on hold', save: 'Put on hold', done: 'The task is on hold.', help: 'Nobody can complete the task until it is resumed.' },
  resume: { button: 'Resume', save: 'Resume the task', done: 'The task goes on.', help: 'The task can be worked on and completed again.' },
  cancel: { button: 'Cancel task', save: 'Cancel the task', done: 'The task is cancelled.', help: 'A cancelled required task still holds up the tasks after it.' },
  'not-applicable': { button: 'Confirm that it does not apply', save: 'Confirm', done: 'The task no longer counts.',
    help: 'A colleague cancelled this task. With your confirmation it no longer counts, and the tasks after it can go on.' },
  reopen: { button: 'Reopen task', save: 'Reopen the task', done: 'The task is open again.', help: 'What was recorded before stays in the history.' },
};
const EVENTS: Record<string, string> = { TASK_CREATED: 'Created', TASK_ASSIGNED: 'Assigned', TASK_REASSIGNED: 'Assigned', TASK_COMPLETED: 'Completed',
  TASK_DUE_DATE_CHANGED: 'Due date changed', TASK_CANCELLED: 'Cancelled', TASK_REOPENED: 'Reopened', TASK_SUSPENDED: 'Put on hold', TASK_RESUMED: 'Resumed',
  TASK_NOT_APPLICABLE: 'Confirmed: does not apply', TASK_EVIDENCE_RULE_CHANGED: 'Prerequisite changed', TASK_DEPENDENCIES_CHANGED: 'Order changed',
  TASK_PBC_DRAFT_LINKED: 'Document request linked' };

/** Everything a person can do with one task. Each step names the revision they saw, so a repeated or late click changes nothing twice. */
@Component({
  selector: 'audit-workflow-task-actions',
  imports: [MatButtonModule, ...SHARED],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `:host { display: block; }
    dl { display: grid; grid-template-columns: minmax(8rem, max-content) minmax(0, 1fr); gap: .35rem 1rem; } dt { font-weight: 600; } dd { margin: 0; overflow-wrap: anywhere; }
    .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-block: .75rem; }
    form { border: 1px solid var(--as-line); border-radius: .5rem; padding: 1rem; margin-block: .75rem; }
    label { display: grid; gap: .35rem; margin-block: .5rem; max-width: 42rem; } textarea, select, input { width: 100%; box-sizing: border-box; }
    ol { list-style: none; padding: 0; } li { border-block-end: 1px solid var(--as-line); padding-block: .5rem; overflow-wrap: anywhere; }`,
  template: `
    @let t = task();
    <dl>
      <dt>Owner</dt><dd>{{ t.assigneeDisplayName ?? 'Nobody yet' }}</dd>
      @if (t.plannedEffortMinutes) { <dt>Planned time</dt><dd>{{ t.plannedEffortMinutes }} minutes</dd> }
      @if (t.appliesWhen) { <dt>Applies when</dt><dd>{{ t.appliesWhen }}</dd> }
    </dl>
    @for (line of waiting(); track line) { <p role="status">{{ line }}</p> }
    <div class="actions">
      @if (t.canComplete) { <button matButton="filled" type="button" [disabled]="busy()" (click)="complete()">Complete task</button> }
      @for (action of offered(); track action) {
        <button matButton="outlined" type="button" [disabled]="busy()" [attr.aria-expanded]="open() === action" (click)="choose(action)">{{ label(action) }}</button>
      }
      <button matButton type="button" [attr.aria-expanded]="showHistory()" (click)="showHistory.set(!showHistory())">{{ showHistory() ? 'Hide history' : 'Show history' }}</button>
    </div>
    @if (open(); as action) {
      <form (submit)="$event.preventDefault(); save(action)">
        <p>{{ copy[action].help }}</p>
        @if (action === 'due-date') {
          <label>Due date <input type="date" [value]="day()" (input)="day.set($any($event.target).value)" /></label>
        } @else if (action === 'assign') {
          <audit-state [loading]="assignees.loading()" [error]="assignees.error()" label="the team" />
          @if (assignees.data(); as list) {
            <label>New owner <select (change)="person.set($any($event.target).value)">
              <option value="">Choose a person</option>
              @for (option of list; track option.userId) {
                @if (option.userId !== t.assigneeUserId) { <option [value]="option.userId" [selected]="option.userId === person()">{{ option.displayName }}</option> }
              }
            </select></label>
          }
        } @else {
          <label>Reason <textarea rows="3" maxlength="2000" [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea></label>
        }
        <div class="actions">
          <button matButton="filled" type="submit" [disabled]="busy() || !ready()">{{ copy[action].save }}</button>
          <button matButton type="button" [disabled]="busy()" (click)="open.set(null)">Back</button>
        </div>
      </form>
    }
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (showHistory()) {
      <section aria-label="Task history">
        <audit-state [loading]="events.loading()" [error]="events.error()" label="the history of this task" />
        @if (events.data(); as page) {
          <ol>@for (event of page.events; track event.id) {
            <li><strong>{{ eventLabel(event.kind) }}</strong>@if (event.assigneeDisplayName) { to {{ event.assigneeDisplayName }} }
              @if (event.kind === 'TASK_DUE_DATE_CHANGED') { to {{ event.newDueDate ?? 'no date' }} }
              by {{ event.actorDisplayName }}, {{ event.occurredAt | dohaTime }}@if (event.reason) { <br />{{ event.reason }} }</li>
          } @empty { <li>Nothing in the last 90 days.</li> }</ol>
        }
      </section>
    }
  `,
})
export class WorkflowTaskActions {
  readonly engagementId = input.required<string>();
  readonly task = input.required<TaskFacts>();
  /** The record may have moved on. The page reads it again and shows this message, because this panel starts anew. */
  readonly changed = output<{ message: string; failed: boolean }>();
  protected readonly copy = COPY;
  private readonly api = inject(Api);
  /** Another task or a new revision starts with an empty form. The message about the last step stays for the same task. */
  private readonly version = computed(() => `${this.task().id}:${this.task().revision}`);
  protected readonly open = linkedSignal({ source: this.version, computation: (): Action | null => null });
  protected readonly reason = linkedSignal({ source: this.version, computation: () => '' });
  protected readonly person = linkedSignal({ source: this.version, computation: () => '' });
  protected readonly day = linkedSignal(() => this.task().dueDate ?? '');
  private readonly taskId = computed(() => this.task().id);
  protected readonly busy = linkedSignal({ source: this.taskId, computation: () => false });
  protected readonly message = linkedSignal({ source: this.taskId, computation: () => '' });
  protected readonly failed = linkedSignal({ source: this.taskId, computation: () => false });
  protected readonly showHistory = linkedSignal({ source: this.taskId, computation: () => false });
  private readonly base = computed(() => `/api/ui/engagements/${this.engagementId()}/workflow/tasks`);
  protected readonly assignees = this.api.resource(() => this.open() === 'assign' ? `${this.base()}/assignees` : null, people, 'The team could not be read.');
  protected readonly events = this.api.resource(() => {
    this.version();
    return this.showHistory() ? `${this.base()}/${this.taskId()}/activity` : null;
  }, history, 'The history could not be read.');

  protected readonly offered = computed(() => {
    const t = this.task();
    return ([['not-applicable', t.canConfirmNotApplicable], ['assign', t.canAssign], ['due-date', t.canChangeDueDate], ['suspend', t.canSuspend],
      ['resume', t.canResume], ['cancel', t.canCancel], ['reopen', t.canReopen]] as const).filter(([, allowed]) => allowed).map(([action]) => action);
  });
  /** Why the task cannot be completed now, in words. */
  protected readonly waiting = computed(() => {
    const t = this.task(), active = t.status === 'OPEN' || t.status === 'IN_PROGRESS';
    if (t.notApplicable) return ['This task does not apply. A second person confirmed it.'];
    if (t.status === 'CANCELLED' && t.appliesWhen) return ['Cancelled. The task still counts until a second manager confirms that it does not apply.'];
    if (!active) return [];
    return [
      ...(t.onHold ? ['On hold.'] : []),
      ...(t.unmetTaskDependencies ? [t.unmetTaskDependencies === 1 ? 'One earlier task is not finished.' : `${t.unmetTaskDependencies} earlier tasks are not finished.`] : []),
      ...(t.unmetEvidencePrerequisites ? ['Evidence is missing. Open the prerequisites below.'] : []),
    ];
  });
  protected readonly ready = computed(() => {
    const action = this.open();
    if (action === 'due-date') return this.day() !== (this.task().dueDate ?? '');
    return action === 'assign' ? this.person() !== '' : this.reason().trim() !== '';
  });

  protected label(action: Action): string { return action === 'assign' && this.task().assigneeUserId ? 'Give to somebody else' : COPY[action].button; }
  protected eventLabel(kind: string): string { return EVENTS[kind] ?? 'Changed'; }
  protected choose(action: Action): void {
    this.message.set('');
    this.open.set(this.open() === action ? null : action);
  }

  protected complete(): Promise<void> { return this.send('complete', {}, 'The task is completed.'); }

  protected save(action: Action): Promise<void> {
    if (!this.ready()) return Promise.resolve();
    const path = action === 'assign' && this.task().assigneeUserId ? 'reassign' : action;
    return this.send(path, action === 'due-date' ? { dueDate: this.day() || null } : action === 'assign' ? { assigneeUserId: this.person() }
      : { reason: this.reason().trim() }, COPY[action].done);
  }

  private async send(path: string, body: Record<string, unknown>, done: string): Promise<void> {
    if (this.busy()) return;
    const { id, revision } = this.task();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command(`${this.base()}/${id}/${path}`, { ...body, expectedRevision: revision });
    if (this.taskId() !== id) return;
    this.busy.set(false);
    const message = result.ok ? done : result.unknown ? 'The answer was lost. The page now shows what is recorded.' : result.message;
    // Only a refusal that names something to correct keeps the form and what was typed.
    if (!result.ok && !result.unknown && result.status === 400) { this.failed.set(true); this.message.set(message); }
    else this.changed.emit({ message, failed: !result.ok });
  }
}
