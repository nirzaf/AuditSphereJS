import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, date, guid, int, nullable, obj, str, text } from '../../core/decode';
import { SessionService } from '../../core/session';
import { WorkspaceAvailability } from '../../core/workspace-availability';
import { SHARED } from '../../core/ui';

const views = [
  ['MY_TASKS', 'My tasks'], ['TEAM', 'Team'], ['DUE_TODAY', 'Due today'], ['UPCOMING', 'Next 7 days'],
  ['OVERDUE', 'Overdue'], ['COMPLETED', 'Completed'], ['CANCELLED', 'Cancelled'], ['ON_HOLD', 'On hold'],
] as const;
type View = typeof views[number][0];
const shape = obj({ view: str(30), tasks: arr(obj({
    taskId: guid, engagementId: guid, title: str(300), taskStatus: str(40), dueDate: nullable(date),
    clientName: text, engagementServiceRoute: str(100), engagementPeriod: str(80), onHold: bool,
    assigneeUserId: nullable(guid), assigneeDisplayName: nullable(str(200)), unmetTaskDependencies: int, unmetEvidencePrerequisites: int,
  }), 50),
  hasMore: bool, summary: (value: unknown) => { if (value !== null) throw new Error('Unsupported work summary'); return null; },
  nextCursor: nullable(obj({ taskId: guid, dueDate: nullable(date), contextKey: str(128) })) });
export function decodeNativeQueue(value: unknown, path: string) {
  const page = shape(value, path);
  if (page.tasks.some(task => task.unmetTaskDependencies < 0 || task.unmetEvidencePrerequisites < 0 ||
      !['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(task.taskStatus) ||
      (page.view === 'ON_HOLD' && !task.onHold)) ||
      page.hasMore !== (page.nextCursor !== null) || new Set(page.tasks.map(row => row.taskId)).size !== page.tasks.length ||
      (page.nextCursor && (!/^[A-Fa-f0-9]{64}$/.test(page.nextCursor.contextKey) ||
      page.nextCursor.taskId !== page.tasks.at(-1)?.taskId || page.nextCursor.dueDate !== page.tasks.at(-1)?.dueDate)))
    throw new Error('Invalid operational task continuation.');
  return page;
}
type Cursor = NonNullable<ReturnType<typeof decodeNativeQueue>['nextCursor']>;
@Component({
  selector: 'audit-native-work-queue',
  imports: [RouterLink, MatButtonModule, ...SHARED],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: block; }
    nav { display: flex; flex-wrap: wrap; gap: .25rem; margin-block: 1rem; }
    [aria-pressed='true'] { background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container); }
    ul { list-style: none; padding: 0; }
    li { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr); gap: .75rem;
      border-block-end: 1px solid var(--as-line); padding-block: .8rem; align-items: start; overflow-wrap: anywhere; }
    small { display: block; margin-block-start: .25rem; }
    @media (max-width: 650px) { li { grid-template-columns: 1fr; gap: .25rem; } }
  `],
  template: `
    <section aria-label="Operational tasks">
      @if (!embedded()) {
        <audit-page-header title="Operational tasks" eyebrow="My work"
          description="Tasks for your current assignments. Dates use UTC. Client requests and procedure reviews are separate." />
      }
      @if (scope()) {
        <nav aria-label="Operational task views">
          @for (option of views; track option[0]) {
            <button matButton type="button" [attr.aria-pressed]="view() === option[0]" (click)="view.set(option[0])">{{ option[1] }}</button>
          }
        </nav>
        <audit-state [loading]="resource.loading()" [error]="resource.error()" label="operational tasks" />
        @if (currentPage(); as page) {
          <ul>@for (row of page.tasks; track row.taskId) {
            <li>
              <div><a [routerLink]="['/app/engagements', row.engagementId, 'workflow', 'tasks', row.taskId]">{{ row.title }}</a>
                <small>{{ row.clientName }} · {{ row.engagementServiceRoute | codeLabel }} · {{ row.engagementPeriod }}</small></div>
              <div>{{ row.assigneeDisplayName ?? (row.assigneeUserId ? 'Assigned' : 'Unassigned') }}
                <small>@if (row.dueDate) { Due <time [attr.datetime]="row.dueDate">{{ row.dueDate }}</time> } @else { No due date }</small></div>
              <div><audit-status [value]="row.taskStatus" />
                @if (row.onHold) { <small>On hold</small> }
                @if (row.unmetTaskDependencies) { <small>Pending dependencies: {{ row.unmetTaskDependencies }}</small> }
                @if (row.unmetEvidencePrerequisites) { <small>Unmet evidence requirements: {{ row.unmetEvidencePrerequisites }}</small> }
              </div>
            </li>
          } @empty { <li>{{ view() === 'MY_TASKS' ? 'You have no open tasks.' : 'No tasks here.' }}</li> }</ul>
          @if (page.nextCursor; as next) {
            <button matButton type="button" [disabled]="resource.loading()" (click)="cursor.set(next)">Next tasks</button>
          }
        }
        @if (cursor()) { <button matButton type="button" (click)="cursor.set(null)">Start from first page</button> }
      } @else { <p role="status">Operational tasks are unavailable in your current scope.</p> }
    </section>
  `,
})
export class NativeWorkQueue {
  /** Shown inside My work, which has its own heading. */
  readonly embedded = input(false);
  private readonly availability = inject(WorkspaceAvailability);
  private readonly session = inject(SessionService);
  protected readonly views = views;
  protected readonly scope = computed(() => this.availability.current()?.nativeTasks === 'available'
    ? this.session.staffScopeKey() : null);
  private readonly location = toSignal(inject(ActivatedRoute).queryParamMap);
  protected readonly view = linkedSignal<View>(() => {
    this.scope();
    const selected = this.location()?.get('view');
    return views.find(([key]) => key === selected)?.[0] ?? 'MY_TASKS';
  });
  private readonly context = computed(() => {
    const scope = this.scope(), epoch = this.availability.revision();
    return scope ? JSON.stringify([scope, epoch, this.view()]) : null;
  });
  protected readonly cursor = linkedSignal({ source: this.context, computation: (): Cursor | null => null });
  private readonly query = computed(() => {
    if (!this.context()) return null;
    const params = new URLSearchParams({ view: this.view(), pageSize: '50' });
    const after = this.cursor();
    if (after) {
      params.set('afterTaskId', after.taskId);
      params.set('afterContextKey', after.contextKey);
      if (after.dueDate !== null) params.set('afterDueDate', after.dueDate);
    }
    return '/api/ui/work/tasks?' + params;
  });
  protected readonly resource = inject(Api).resource(() => {
    this.context(); // Renew an identical URL after authority invalidation.
    return this.query();
  }, (value, path) => {
    const page = decodeNativeQueue(value, path);
    if (page.view !== this.view()) throw new Error('The returned operational view does not match the request.');
    return { key: this.context(), query: this.query(), page };
  }, 'Operational tasks are unavailable in your current scope.', undefined, () => this.availability.invalidate());
  protected readonly currentPage = computed(() => {
    const result = this.resource.data();
    return result && this.context() && result.key === this.context() && result.query === this.query() ? result.page : null;
  });
}
