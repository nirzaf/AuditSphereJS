import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { guidPattern } from '../../core/contracts';
import { arr, bool, date, guid, int, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { decodeTaskDependencies } from '../practice/workflow-task-dependencies';

const exactTask = obj({ engagementId: guid, truncated: bool,
  tasks: arr(obj({ id: guid, revision: int, title: str(300), phase: str(40), status: str(40), dueDate: nullable(date) }), 1) });

@Component({
  imports: [MatButtonModule, ...SHARED],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="Exact workflow task">
      <h2>Workflow task</h2>
      @if (!identity()) { <p role="alert">Invalid engagement or task reference.</p> }
      @else if (revoked()) { <p role="alert">This task is no longer available in your current scope.</p> }
      @else {
        <audit-state [loading]="task.loading()" [error]="task.error()" label="workflow task" />
        @if (currentTask(); as row) {
          <h3>{{ row.title }}</h3>
          <p>{{ row.phase }} · <audit-status [value]="row.status" /> · Due {{ row.dueDate ?? 'not set' }}</p>
          <button matButton type="button" (click)="showOrdering.set(true)" [disabled]="showOrdering()">Review task ordering</button>
          @if (showOrdering()) {
            <section aria-label="Task ordering">
              <h4>Task ordering</h4>
              <p>Dependencies control operational completion only. They do not satisfy professional approvals.</p>
              <audit-state [loading]="dependencies.loading()" [error]="dependencies.error()" label="task ordering" />
              @if (currentOrdering(); as items) {
                <ul>@for (item of items; track item.predecessorTaskId) {
                  <li><strong>{{ item.title }}</strong> · {{ item.required ? 'Required first' : 'Withdrawn' }}
                    <p>{{ item.version === 0 ? 'Pinned template edge' : 'Amendment version ' + item.version }} · {{ item.reason }}</p>
                  </li>
                } @empty { <li>No task prerequisites are recorded.</li> }</ul>
              }
            </section>
          }
        }
      }
    </section>
  `,
})
export class ExactWorkflowTask {
  private readonly params = toSignal(inject(ActivatedRoute).paramMap);
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly identity = computed(() => {
    const engagementId = this.params()?.get('engagementId')?.toLowerCase();
    const taskId = this.params()?.get('taskId')?.toLowerCase();
    const valid = (id: string) => guidPattern.test(id) && id !== '00000000-0000-0000-0000-000000000000';
    return engagementId && taskId && valid(engagementId) && valid(taskId) ? { engagementId, taskId } : null;
  });
  private readonly requestContext = computed(() => {
    const ids = this.identity(), staff = this.session.staffScopeKey();
    return ids && staff ? { ...ids, key: JSON.stringify([staff, ids.engagementId, ids.taskId]) } : null;
  });
  protected readonly revoked = linkedSignal({ source: this.requestContext, computation: () => false });
  protected readonly showOrdering = linkedSignal({ source: this.requestContext, computation: () => false });
  protected readonly task = this.api.resource(() => {
    const ctx = this.requestContext();
    return ctx ? `/api/ui/engagements/${ctx.engagementId}/workflow/tasks?taskId=${ctx.taskId}` : null;
  }, (value, path) => {
    const view = exactTask(value, path), ctx = this.requestContext();
    if (!ctx || view.engagementId !== ctx.engagementId || view.truncated || view.tasks.length !== 1 || view.tasks[0].id !== ctx.taskId ||
        view.tasks[0].revision < 1 || !view.tasks[0].title.trim())
      throw new Error('The selected task could not be verified.');
    return { key: ctx.key, row: view.tasks[0] };
  }, 'The selected task is unavailable in your current authorized scope.');
  protected readonly currentTask = computed(() => {
    const response = this.task.data();
    return !this.revoked() && response?.key === this.requestContext()?.key ? response?.row ?? null : null;
  });
  protected readonly dependencies = this.api.resource(() => {
    const ctx = this.requestContext();
    return ctx && this.currentTask() && this.showOrdering()
      ? `/api/ui/engagements/${ctx.engagementId}/workflow/tasks/${ctx.taskId}/dependencies` : null;
  }, (value, path) => {
    const view = decodeTaskDependencies(value, path), ctx = this.requestContext();
    if (!ctx || view.engagementId !== ctx.engagementId || view.taskId !== ctx.taskId || view.taskRevision !== this.currentTask()?.revision)
      throw new Error('The selected task ordering could not be verified.');
    return { key: ctx.key, items: view.references.map(ref => ({
      ...ref, title: view.tasks.find(row => row.taskId === ref.predecessorTaskId)!.title,
    })) };
  }, 'The selected task ordering is unavailable in your current authorized scope.', undefined, () => this.revoked.set(true));
  protected readonly currentOrdering = computed(() => {
    const response = this.dependencies.data();
    return this.currentTask() && response?.key === this.requestContext()?.key ? response?.items ?? null : null;
  });
}
