import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, decode, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { publicInterest, publicInterestText } from '../audit/public-interest';

const service = obj({ engagementId: guid, name: str(400), serviceRoute: str(50), status: str(20), periodStart: str(10), periodEnd: str(10),
  approval: nullable(obj({ version: nat, approved: bool, rationale: str(4000), decidedAt: instant, current: bool })),
  blockers: arr(obj({ code: str(100), message: str(2000) }), 10) });
const workspace = obj({ engagementId: guid, publicInterest: nullable(publicInterest), services: arr(service, 200), canDecide: bool });
const receipt = obj({ id: guid, version: nat, approved: bool, serviceEngagementId: guid });
type Service = ReturnType<typeof service>;
type Intent = { requestKey: string; serviceEngagementId: string; expectedVersion: number; approved: boolean; routineOnly: boolean; rationale: string };

/** Other services the firm provides to this audit client, and the Engagement Partner's independence decision (R23-D03). */
@Component({
  selector: 'audit-service-independence',
  imports: [DatePipe, FormsModule, MatButtonModule, ...SHARED],
  styles: `
    /* A select is as wide as its longest option, so the columns must be allowed to shrink on a phone. */
    .fields, .fields > label { display: grid; grid-template-columns: minmax(0, 1fr); }
    .fields { gap: .75rem; }
    .fields > label { gap: .25rem; min-width: 0; }
    .fields > .confirmed { display: flex; align-items: flex-start; gap: .5rem; }
    select, textarea { max-width: 100%; }
    .fields > button { justify-self: start; max-width: 100%; }
    li + li { margin-block-start: .75rem; }
  `,
  template: `
    <section class="panel" aria-labelledby="service-independence-heading">
      <h2 id="service-independence-heading">Other services to this audit client</h2>
      <p>The firm provides no internal audit to a client it audits. It may prepare routine accounts only for a client that is not a public-interest entity, with a separate team, after the Engagement Partner of the audit approves independence.</p>
      @if (state.loading()) { <p role="status">Loading other services…</p> }
      @if (state.error()) { <p role="alert">{{ state.error() }}</p> }
      @if (message()) { <p role="status">{{ message() }}</p> }
      @if (problem()) { <p role="alert">{{ problem() }}</p> }
      @if (state.data(); as w) {
        <p>This client: {{ marker(w.publicInterest) }}</p>
        <ul>
          @for (row of w.services; track row.engagementId) {
            <li><strong>{{ row.serviceRoute | codeLabel }}: {{ row.name }}</strong>, {{ row.periodStart || 'no start date' }} to {{ row.periodEnd || 'no end date' }}, {{ row.status | codeLabel }}.
              @if (row.approval; as a) {
                <p>{{ a.approved ? 'Independence approved' : 'Independence not approved' }}, revision {{ a.version }},
                  <time [attr.datetime]="a.decidedAt">{{ a.decidedAt | date:'medium' }}</time>. {{ a.rationale }}
                  @if (!a.current) { <span>The public-interest marker changed after this decision, so it must be made again.</span> }</p>
              }
              @for (blocker of row.blockers; track blocker.code) { <p>{{ blocker.message }}</p> }
              @empty { <p>No independence issue is recorded.</p> }
            </li>
          }
        </ul>
        @if (pending(); as intent) {
          <p>The outcome of the last decision is uncertain. Retry only that request to confirm it.</p>
          <button matButton type="button" [disabled]="busy()" (click)="submit()">Retry original decision request</button>
        } @else if (w.canDecide && w.publicInterest && accounts(w.services).length) {
          <div class="fields">
            <label for="independence-service">Accounts preparation engagement
              <select id="independence-service" [ngModel]="chosen()" (ngModelChange)="chosen.set($event)" [disabled]="busy()">
                <option value="">Choose explicitly</option>
                @for (row of accounts(w.services); track row.engagementId) { <option [value]="row.engagementId">{{ row.name }}, {{ row.periodStart }} to {{ row.periodEnd }}</option> }
              </select></label>
            <label for="independence-decision">Do you approve independence for this work?
              <select id="independence-decision" [ngModel]="decision()" (ngModelChange)="decision.set($event)" [disabled]="busy()">
                <option value="">Choose explicitly</option>
                <option value="approve" [disabled]="w.publicInterest.publicInterest">Approve</option>
                <option value="refuse">Do not approve, or withdraw the approval</option>
              </select></label>
            @if (decision() === 'approve') {
              <label class="confirmed"><input id="independence-routine" type="checkbox" [ngModel]="routine()" (ngModelChange)="routine.set($event)" [disabled]="busy()" />
                <span>The work is routine bookkeeping only. The firm takes no management decision and a separate team does the work.</span></label>
            }
            <label for="independence-rationale">Threats considered and safeguards
              <textarea id="independence-rationale" [ngModel]="rationale()" (ngModelChange)="rationale.set($event)" [disabled]="busy()" rows="3" maxlength="4000"></textarea></label>
            <button matButton="outlined" type="button" [disabled]="!canSubmit()" (click)="submit()">Record decision</button>
          </div>
        }
      }
    </section>`,
})
export class ServiceIndependence {
  readonly engagementId = input.required<string>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly state = this.api.resource(() => `/api/ui/engagements/${this.engagementId()}/service-independence`, workspace,
    'The other services of this client are unavailable.');
  protected readonly marker = publicInterestText;
  readonly chosen = signal('');
  readonly decision = signal<'approve' | 'refuse' | ''>('');
  readonly routine = signal(false);
  readonly rationale = signal('');
  readonly busy = signal(false);
  readonly pending = signal<Intent | null>(null);
  readonly message = signal('');
  readonly problem = signal('');
  private readonly scope = computed(() => JSON.stringify([this.session.staffScopeKey(), this.engagementId()]));
  protected readonly canSubmit = computed(() => !this.busy() && this.chosen() !== '' && this.rationale().trim().length >= 10 &&
    (this.decision() === 'refuse' || this.decision() === 'approve' && this.routine()));

  constructor() {
    effect(() => {
      this.scope();
      untracked(() => { this.clear(); this.pending.set(null); this.busy.set(false); this.message.set(''); this.problem.set(''); });
    });
  }

  protected accounts(services: Service[]) { return services.filter(row => row.serviceRoute === 'AccountsPreparation'); }

  protected async submit(): Promise<void> {
    const prior = this.pending(), scope = this.scope();
    if (this.busy() || !prior && !this.canSubmit()) return;
    const approved = this.decision() === 'approve';
    const intent: Intent = prior ?? { requestKey: crypto.randomUUID(), serviceEngagementId: this.chosen(), approved, routineOnly: approved && this.routine(),
      expectedVersion: this.state.data()?.services.find(row => row.engagementId === this.chosen())?.approval?.version ?? 0, rationale: this.rationale().trim() };
    this.pending.set(intent); this.busy.set(true); this.message.set(''); this.problem.set('');
    try {
      const response = await this.api.command(`/api/ui/engagements/${this.engagementId()}/service-independence`, intent);
      if (this.scope() !== scope) return;
      if (!response.ok) {
        this.problem.set(response.message);
        if (!response.unknown) { this.pending.set(null); this.state.reload(); }
        return;
      }
      const confirmed = decode(receipt, response.value);
      if (confirmed.version !== intent.expectedVersion + 1 || confirmed.approved !== intent.approved || confirmed.serviceEngagementId !== intent.serviceEngagementId)
        throw new Error('Unexpected decision receipt');
      this.pending.set(null); this.clear();
      this.message.set(`Decision revision ${confirmed.version} recorded.`);
      this.state.reload();
    } catch {
      if (this.scope() === scope) this.problem.set('The result could not be confirmed. Retry only the original request.');
    } finally {
      if (this.scope() === scope) this.busy.set(false);
    }
  }

  private clear() { this.chosen.set(''); this.decision.set(''); this.routine.set(false); this.rationale.set(''); }
}
