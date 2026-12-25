import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { guidPattern } from '../../core/contracts';
import { arr, bool, guid, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { taskFacts, WorkflowTaskActions } from './workflow-task-actions';
import { decodeTaskDependencies } from '../practice/workflow-task-dependencies';
import { decodeEvidenceReceipt, decodeTaskEvidence } from '../practice/workflow-task-evidence';

const exactTask = obj({ engagementId: guid, truncated: bool,
  tasks: arr(obj({ ...taskFacts, phase: str(40),
    pendingPbc: (value: unknown, path: string) => value === undefined ? false : bool(value, path) }), 1) });

@Component({
  imports: [MatButtonModule, RouterLink, WorkflowTaskActions, ...SHARED],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="Exact workflow task">
      <h2>Workflow task</h2>
      @if (identity(); as ids) {
        <p><a matButton routerLink="/app/work">My work</a><a matButton [routerLink]="['/app/engagements', ids.engagementId]">Engagement</a></p>
      }
      @if (!identity()) { <p role="alert">Invalid engagement or task reference.</p> }
      @else if (revoked()) { <p role="alert">This task is no longer available in your current scope.</p> }
      @else {
        <audit-state [loading]="task.loading()" [error]="task.error()" label="workflow task" />
        @if (outcome(); as last) { <audit-command-message [message]="last.message" [failed]="last.failed" /> }
        @if (currentTask(); as row) {
          <h3>{{ row.title }}</h3>
          @if (row.pendingPbc) { <p>Client documents are still required. A draft does not satisfy this task.</p> }
          <p>{{ row.phase | codeLabel }} · <audit-status [value]="row.status" /> · Due {{ row.dueDate ?? 'not set' }}</p>
          <audit-workflow-task-actions [engagementId]="identity()!.engagementId" [task]="row" (changed)="outcome.set($event); task.reload()" />
          <button matButton type="button" (click)="showOrdering.set(true)" [disabled]="showOrdering()">Review task ordering</button>
          <button matButton type="button" (click)="showEvidence.set(true)" [disabled]="showEvidence()">Review prerequisites</button>
          @if (showEvidence()) {
            <section aria-label="Evidence prerequisites">
              <h4>Evidence prerequisites</h4>
              <p>These checks apply to this operational task. They do not grant professional clearance or advance the engagement.</p>
              <audit-state [loading]="evidence.loading()" [error]="evidence.error()" label="evidence prerequisites" />
              @if (changeMessage()) { <p role="status">{{ changeMessage() }}</p> }
              @if (currentEvidence() && pendingChange()) {
                <button matButton type="button" [disabled]="savingMateriality()" (click)="recoverMateriality()">Read saved prerequisite change</button>
              } @else if (canManageMateriality()) {
                @if (reviewedChange(); as change) {
                  <p>Review {{ change.required ? 'requiring' : 'withdrawing' }} current materiality approval · Task revision {{ change.revision }} · {{ change.reason }}</p>
                  <label><input type="checkbox" [checked]="changeConfirmed()" (change)="changeConfirmed.set($any($event.target).checked)" />
                    I reviewed this exact prerequisite change.</label>
                  <button matButton type="button" [disabled]="!changeConfirmed() || savingMateriality()" (click)="saveMateriality()">Save reviewed prerequisite</button>
                  <button matButton type="button" (click)="resetMateriality()">Cancel prerequisite review</button>
                } @else {
                  <label>Materiality change reason <textarea maxlength="1000" [value]="changeReason()" (input)="changeReason.set($any($event.target).value)"></textarea></label>
                  <button matButton type="button" [disabled]="!changeReason().trim() || savingMateriality()" (click)="reviewMateriality()">
                    {{ materialityRequired() ? 'Review materiality withdrawal' : 'Review requiring current materiality' }}
                  </button>
                }
              }

              @if (currentEvidence(); as rules) {
                <ul>@for (rule of rules; track rule.id) {
                  <li><strong>{{ evidenceLabel(rule.kind) }}</strong> ·
                    {{ rule.state === 'WITHDRAWN' ? 'Withdrawn' : rule.satisfied ? 'Currently satisfied' : 'Not satisfied' }}
                    <p>Source state: <audit-status [value]="rule.sourceState" /> · {{ rule.message }}</p>
                  </li>
                } @empty { <li>No separate evidence rules are recorded for this task.</li> }</ul>
              }
            </section>
          }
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
  protected readonly outcome = linkedSignal({ source: this.requestContext, computation: (): { message: string; failed: boolean } | null => null });
  protected readonly showOrdering = linkedSignal({ source: this.requestContext, computation: () => false });
  protected readonly showEvidence = linkedSignal({ source: this.requestContext, computation: () => false });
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
  protected readonly evidence = this.api.resource(() => {
    const ctx = this.requestContext();
    return ctx && this.currentTask() && this.showEvidence()
      ? `/api/ui/engagements/${ctx.engagementId}/workflow/tasks/${ctx.taskId}/evidence` : null;
  }, (value, path) => {
    const view = decodeTaskEvidence(value, path), ctx = this.requestContext();
    if (!ctx || view.engagementId !== ctx.engagementId || view.taskId !== ctx.taskId || view.taskRevision !== this.currentTask()?.revision)
      throw new Error('The selected task prerequisites could not be verified.');
    return { key: ctx.key, revision: view.taskRevision, canManage: view.canManage, rules: view.rules };
  }, 'The selected task prerequisites are unavailable in your current authorized scope.', undefined, () => this.revoked.set(true));
  protected readonly currentEvidence = computed(() => {
    const task = this.currentTask(), response = this.evidence.data();
    return task && response?.key === this.requestContext()?.key && response?.revision === task.revision ? response.rules : null;
  });
  protected evidenceLabel(kind: string): string {
    switch (kind) {
      case 'CURRENT_MATERIALITY_APPROVED': return 'Current materiality approval';
      case 'PBC_ACCEPTED_OR_CLOSED': return 'Accepted or closed PBC request';
      default: return 'Current procedure review';
    }
  }

  private readonly managementScope = computed(() => {
    const actor = this.session.current(), ids = this.identity();
    return actor?.staff && ids ? `auditsphere.exact-materiality:${actor.firmId}:${actor.userId}:${ids.engagementId}:${ids.taskId}` : null;
  });
  protected readonly canManageMateriality = computed(() => this.currentEvidence() !== null && this.evidence.data()?.canManage === true);
  protected readonly materialityRequired = computed(() => !!this.currentEvidence()?.some(rule =>
    rule.kind === 'CURRENT_MATERIALITY_APPROVED' && rule.sourceId === null && rule.state === 'REQUIRED'));
  protected readonly changeReason = linkedSignal({ source: this.requestContext, computation: () => '' });
  protected readonly changeConfirmed = linkedSignal({ source: this.requestContext, computation: () => false });
  protected readonly savingMateriality = linkedSignal({ source: this.requestContext, computation: () => false });
  protected readonly changeMessage = linkedSignal({ source: this.requestContext, computation: () => '' });
  private readonly change = linkedSignal({ source: this.requestContext, computation:
    (): { required: boolean; reason: string; revision: number } | null => null });
  protected readonly reviewedChange = computed(() => {
    const change = this.change();
    return this.canManageMateriality() && change?.revision === this.currentTask()?.revision ? change : null;
  });
  protected readonly pendingChange = linkedSignal({
    source: this.requestContext,
    computation: (): { key: string; revision: number } | 'corrupt' | null => {
      const scope = this.managementScope();
      if (!scope) return null;
      try {
        const raw = sessionStorage.getItem(scope);
        if (!raw) return null;
        const value = JSON.parse(raw);
        return typeof value.key === 'string' && guidPattern.test(value.key) && Number.isSafeInteger(value.revision) && value.revision > 0
          ? value : 'corrupt';
      } catch { return 'corrupt'; }
    },
  });

  protected resetMateriality(): void { this.change.set(null); this.changeConfirmed.set(false); }

  protected reviewMateriality(): void {
    const revision = this.currentTask()?.revision, reason = this.changeReason().trim();
    if (!this.canManageMateriality() || this.savingMateriality() || this.pendingChange() || !revision || !reason || reason.length > 1000) return;
    this.change.set({ revision, reason, required: !this.materialityRequired() }); this.changeConfirmed.set(false);
  }

  protected async saveMateriality(): Promise<void> {
    const ctx = this.requestContext(), scope = this.managementScope(), change = this.reviewedChange();
    if (!ctx || !scope || !change || !this.changeConfirmed() || this.savingMateriality() || this.pendingChange()) return;
    const pending = { key: crypto.randomUUID(), revision: change.revision };
    try { sessionStorage.setItem(scope, JSON.stringify(pending)); }
    catch { this.changeMessage.set('The recovery key could not be saved. No change was sent.'); return; }
    this.pendingChange.set(pending); this.savingMateriality.set(true); this.resetMateriality();
    const url = `/api/ui/engagements/${ctx.engagementId}/workflow/tasks/${ctx.taskId}/evidence`;
    try {
      const result = await this.api.command<unknown>(url, { kind: 'CURRENT_MATERIALITY_APPROVED', sourceId: null,
        required: change.required, reason: change.reason, expectedRevision: change.revision, idempotencyKey: pending.key });
      if (ctx.key !== this.requestContext()?.key) return;
      if (result.ok) this.acceptMateriality(result.value, scope, ctx, pending);
      else {
        if (!result.unknown && result.status !== 401 && result.status !== 403) {
          sessionStorage.removeItem(scope); this.pendingChange.set(null); this.task.reload();
        }
        if (result.status === 401 || result.status === 403) this.revoked.set(true);
        this.changeMessage.set(result.unknown ? 'Outcome unconfirmed. Read the saved prerequisite change; do not resend.' : result.message);
      }
    } catch {
      if (ctx.key === this.requestContext()?.key) this.changeMessage.set('Outcome unconfirmed. Read the saved prerequisite change; do not resend.');
    } finally { if (ctx.key === this.requestContext()?.key) this.savingMateriality.set(false); }
  }

  protected async recoverMateriality(): Promise<void> {
    const ctx = this.requestContext(), scope = this.managementScope(), pending = this.pendingChange();
    // A task may close between commit and recovery. Only the exact manager receipt
    // endpoint may confirm that earlier request, never the current can-edit flag.
    if (!ctx || !scope || !pending || this.savingMateriality() || !this.currentEvidence()) return;
    if (pending === 'corrupt') { this.changeMessage.set('The saved recovery key could not be verified. No change was sent.'); return; }
    this.savingMateriality.set(true);
    try {
      const value = await this.api.get(`/api/ui/engagements/${ctx.engagementId}/workflow/tasks/${ctx.taskId}/evidence/receipts/${pending.key}`, decodeEvidenceReceipt);
      if (ctx.key === this.requestContext()?.key) this.acceptMateriality(value, scope, ctx, pending);
    } catch {
      if (ctx.key === this.requestContext()?.key) { this.changeMessage.set('No matching saved receipt was confirmed; no change was resent.'); this.task.reload(); }
    } finally { if (ctx.key === this.requestContext()?.key) this.savingMateriality.set(false); }
  }

  private acceptMateriality(value: unknown, scope: string, ctx: { engagementId: string; taskId: string },
    pending: { key: string; revision: number }): void {
    const receipt = decodeEvidenceReceipt(value, 'receipt');
    if (receipt.engagementId !== ctx.engagementId || receipt.taskId !== ctx.taskId ||
        receipt.idempotencyKey !== pending.key || receipt.taskRevision !== pending.revision + 1 ||
        receipt.ruleRevisionId === '00000000-0000-0000-0000-000000000000') throw new Error('Unmatched prerequisite receipt.');
    sessionStorage.removeItem(scope); this.pendingChange.set(null); this.changeReason.set('');
    this.changeMessage.set('Prerequisite change confirmed.');
    this.task.reload();
  }

}
