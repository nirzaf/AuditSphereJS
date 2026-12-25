import { DatePipe } from '@angular/common';
import { Component, computed, inject, linkedSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api, CommandState, routeGuid } from '../../core/api';
import { arr, bool, date, guid, instant, nullable, obj, oneOf, text } from '../../core/decode';
import { SHARED } from '../../core/ui';
import { AccountingPeriodEvidence, int64String } from './period-evidence';

export const decodePeriodRecord = obj({
  id: guid,
  clientId: guid,
  clientName: text,
  engagement: text,
  periodCode: text,
  startDate: date,
  endDate: date,
  basis: text,
  book: text,
  currency: text,
  status: text,
  revision: int64String,
  priorPeriodId: nullable(guid),
  packageId: nullable(guid),
  packageLabel: nullable(text),
  mappingId: nullable(guid),
  mappingLabel: nullable(text),
  pbc: nullable(obj({ engagementId: guid, owner: text, dueDate: text, state: text })),
  task: nullable(obj({ title: text, owner: text, dueDate: text, state: text })),
  lifecycle: obj({ canActivate: bool, canClose: bool, canReopen: bool,
    events: arr(obj({ id: guid, action: oneOf('ACTIVATE', 'CLOSE', 'REOPEN'), reason: text, occurredAt: instant, by: text }), 50) }),
});

@Component({
  selector: 'audit-accounting-period',
  imports: [DatePipe, FormsModule, RouterLink, MatButtonModule, AccountingPeriodEvidence, ...SHARED],
  template: `
    <a routerLink="/app/accounting">← Back to accounting workspace</a>
    <audit-page-header
      title="Accounting period"
      eyebrow="Accounting record"
      description="The period, its records and its status. Activate it after the trial balance is accepted. A Partner closes it, and a closed period can be rolled forward or restated."
    />
    <button matButton="outlined" (click)="period.reload()">Refresh period</button>
    <audit-state [loading]="period.loading()" [error]="period.error()" label="scoped period" />
    @if (period.data(); as p) {
      <section class="panel" aria-labelledby="period-heading">
        <h2 id="period-heading">{{ p.clientName }} · {{ p.periodCode }}</h2>
        <dl class="facts">
          <dt>Legal entity</dt>
          <dd>{{ p.clientName }}</dd>
          <dt>Engagement</dt>
          <dd>{{ p.engagement }}</dd>
          <dt>Period</dt>
          <dd>{{ p.startDate }} — {{ p.endDate }}</dd>
          <dt>Basis</dt>
          <dd>{{ p.basis }}</dd>
          <dt>Book</dt>
          <dd>{{ p.book }}</dd>
          <dt>Currency</dt>
          <dd>
            <code>{{ p.currency }}</code>
          </dd>
          <dt>Status</dt>
          <dd><audit-status [value]="p.status" /></dd>
          <dt>Revision</dt>
          <dd>{{ p.revision }}</dd>
          <dt>Prior period</dt>
          <dd>{{ p.priorPeriodId ?? 'Not recorded' }}</dd>
          <dt>Latest package</dt>
          <dd>{{ p.packageLabel ?? 'Not recorded' }}</dd>
          <dt>Latest mapping</dt>
          <dd>{{ p.mappingLabel ?? 'Not recorded' }}</dd>
        </dl>
      </section>
      <section class="panel" aria-labelledby="lifecycle-heading">
        <h2 id="lifecycle-heading">Status of the period</h2>
        @if (command.message()) { <p [attr.role]="command.failed() ? 'alert' : 'status'">{{ command.message() }}</p> }
        @if (step(); as s) {
          <p>{{ s.explanation }}</p>
          <p><label for="period-reason">Reason (at least 10 characters)</label><br />
            <textarea id="period-reason" rows="2" maxlength="2000" style="width: 100%; box-sizing: border-box" [ngModel]="reason()"
              (ngModelChange)="reason.set($event)" [disabled]="command.busy() || command.uncertain()"></textarea></p>
          @if (command.uncertain()) {
            <button matButton="outlined" type="button" [disabled]="command.busy()" (click)="retry(s)">Retry the same request</button>
          } @else {
            <button matButton="filled" type="button" [disabled]="command.busy() || reason().trim().length < 10" (click)="run(s)">{{ s.label }}</button>
          }
        } @else {
          <p>{{ p.status === 'DRAFT' ? 'The people who manage the periods of this client can activate it.' : 'A Partner of the engagement can ' + (p.status === 'CLOSED' ? 'reopen it.' : 'close it.') }}</p>
        }
        @if (p.lifecycle.events.length) {
          <ul aria-label="Status history">
            @for (event of p.lifecycle.events; track event.id) {
              <li>{{ past[event.action] }} by {{ event.by }}, <time [attr.datetime]="event.occurredAt">{{ event.occurredAt | date: 'medium' }}</time>: {{ event.reason }}</li>
            }
          </ul>
        }
      </section>
      <section class="panel" aria-labelledby="workflow-heading">
        <h2 id="workflow-heading">Workflow handoffs</h2>
        @if (p.task; as t) {
          <p>
            <strong>Work task:</strong> {{ t.title }} · <strong>Owner:</strong> {{ t.owner }} ·
            <strong>Due:</strong> {{ t.dueDate }} · <strong>State:</strong> {{ t.state }}
          </p>
        }
        @if (p.pbc; as b) {
          <p>
            <strong>PBC owner:</strong> {{ b.owner }} · <strong>Due:</strong> {{ b.dueDate }} ·
            <strong>State:</strong> {{ b.state }}
          </p>
        } @else if (!p.task) {
          <p>
            No open PBC request is linked to this period. No task owner or due date is invented.
          </p>
        }
        <p class="actions">
          @if (p.packageId) {
            <a matButton="outlined" [routerLink]="['/app/accounting/packages', p.packageId]"
              >Open package</a
            >
          }
          @if (p.mappingId) {
            <a matButton="outlined" [routerLink]="['/app/accounting/mappings', p.mappingId]"
              >Open mapping</a
            >
          }
          @if (p.pbc) {
            <a matButton="outlined" [routerLink]="['/app/engagements', p.pbc.engagementId, 'pbc']"
              >Open PBC request</a
            >
          }
          <a matButton="outlined" routerLink="/app/accounting/evidence">Open evidence</a>
          <a matButton="outlined" routerLink="/app/accounting/rollforward">Roll forward</a>
          <a matButton="outlined" routerLink="/app/accounting/restatements">Restatements</a>
        </p>
      </section>
      <audit-accounting-period-evidence [periodId]="p.id" [clientId]="p.clientId" />
    }
  `,
})
export class AccountingPeriodRecord {
  private readonly api = inject(Api);
  readonly id = routeGuid();
  readonly period = this.api.resource(
    () => (this.id() ? `/api/ui/accounting/periods/${this.id()}` : null),
    (raw, path) => {
      const record = decodePeriodRecord(raw, path);
      if (record.id !== this.id()) throw new Error('Unexpected period identity');
      return record;
    },
    'This period is not visible under the current accounting grant.',
  );
  readonly command = new CommandState(this.api);
  readonly past = { ACTIVATE: 'Activated', CLOSE: 'Closed', REOPEN: 'Reopened' };
  readonly reason = linkedSignal({ source: this.id, computation: () => '' });
  readonly step = computed(() => {
    const p = this.period.data();
    if (!p || this.period.loading()) return null;
    const url = `/api/ui/accounting/clients/${p.clientId}/periods/${p.id}/`, { canActivate, canClose, canReopen } = p.lifecycle;
    if (canActivate) return { url: url + 'activate', revision: p.revision, label: 'Activate period', done: 'The period is active.', explanation: 'The period can be activated once its trial balance is accepted. Activate it before the detailed work: lists of the client taken before must be taken again.' };
    if (canClose) return { url: url + 'close', revision: p.revision, label: 'Close period', done: 'The period is closed.',
      explanation: 'After the close, nobody can map accounts, post adjustments or prepare new schedules for this period. Holds must be released first.' };
    if (canReopen) return { url: url + 'reopen', revision: p.revision, label: 'Reopen period', done: 'The period is active again.', explanation: 'A period can be reopened until the next period is active.' };
    return null;
  });
  private request: { url: string; body: object } | null = null;
  async run(step: NonNullable<ReturnType<typeof this.step>>): Promise<void> {
    if (this.reason().trim().length < 10) return;
    this.request = { url: step.url, body: { expectedRevision: step.revision, reason: this.reason().trim(), requestKey: crypto.randomUUID() } };
    await this.send(step.done);
  }
  /** The outcome is unknown: the same request key makes a second execution impossible. */
  async retry(step: NonNullable<ReturnType<typeof this.step>>): Promise<void> {
    this.command.uncertain.set(false);
    await this.send(step.done);
  }
  private async send(done: string): Promise<void> {
    const request = this.request;
    if (!request) return;
    await this.command.run(request.url, request.body, done, () => { this.reason.set(''); this.period.reload(); });
  }
}
