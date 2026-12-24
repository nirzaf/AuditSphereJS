import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, decode, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';

const fee = obj({ invoiceId: guid, invoiceNumber: str(120), dueDate: nullable(str(10)), currency: str(3), outstanding: str(40) });
const workspace = obj({ engagementId: guid, fees: arr(fee, 200), resolved: bool, canDecide: bool,
  assessment: nullable(obj({ version: nat, accepted: bool, rationale: str(4000), decidedAt: instant })) });
const receipt = obj({ version: nat, accepted: bool });
type Intent = { requestKey: string; expectedVersion: number; accepted: boolean; rationale: string; invoiceIds: string[] };

/** Fees the client still owes for earlier work, and the Engagement Partner's assessment of that threat (R23-D01). */
@Component({
  selector: 'audit-overdue-fees',
  imports: [DatePipe, FormsModule, MatButtonModule],
  styles: `
    .fields { display: grid; gap: .75rem; grid-template-columns: minmax(0, 1fr); }
    .fields > label { display: grid; gap: .25rem; min-width: 0; }
    .fields > .choice { display: flex; align-items: flex-start; gap: .5rem; }
    textarea { max-width: 100%; }
    .fields > button { justify-self: start; max-width: 100%; }
    li { overflow-wrap: anywhere; }
  `,
  template: `
    <section class="panel" aria-labelledby="overdue-fees-heading">
      <h2 id="overdue-fees-heading">Unpaid fees for earlier work</h2>
      <p>Overdue fees of an earlier year are a threat to independence. They are settled, or the Engagement Partner assesses them, before the report of this audit is authorized.</p>
      @if (state.loading()) { <p role="status">Loading unpaid fees…</p> }
      @if (state.error()) { <p role="alert">{{ state.error() }}</p> }
      @if (message()) { <p role="status">{{ message() }}</p> }
      @if (problem()) { <p role="alert">{{ problem() }}</p> }
      @if (state.data(); as w) {
        <ul>
          @for (row of w.fees; track row.invoiceId) {
            <li>Invoice {{ row.invoiceNumber }}: {{ row.outstanding }} {{ row.currency }} unpaid, {{ row.dueDate ? 'due ' + row.dueDate : 'no approved due date' }}</li>
          } @empty { <li>The client owes no overdue fees for earlier work.</li> }
        </ul>
        @if (w.assessment; as a) {
          <p>{{ a.accepted ? 'The Engagement Partner accepted these fees' : 'The Engagement Partner did not accept these fees' }}, revision {{ a.version }},
            <time [attr.datetime]="a.decidedAt">{{ a.decidedAt | date:'medium' }}</time>. {{ a.rationale }}</p>
        }
        @if (!w.resolved) { <p>The report cannot be authorized yet.</p> }
        @if (pending()) {
          <p>The outcome of the last assessment is uncertain. Retry only that request to confirm it.</p>
          <button matButton type="button" [disabled]="busy()" (click)="submit()">Retry original assessment</button>
        } @else if (w.canDecide) {
          <div class="fields">
            <label for="overdue-fees-reason">Reason
              <textarea id="overdue-fees-reason" [ngModel]="rationale()" (ngModelChange)="rationale.set($event)" [disabled]="busy()" rows="3" maxlength="4000"></textarea></label>
            <label class="choice"><input id="overdue-fees-accepted" name="overdue-fees" type="radio" [value]="true" [ngModel]="accepted()" (ngModelChange)="accepted.set($event)" [disabled]="busy()" />
              <span>The threat to independence is at an acceptable level</span></label>
            <label class="choice"><input id="overdue-fees-refused" name="overdue-fees" type="radio" [value]="false" [ngModel]="accepted()" (ngModelChange)="accepted.set($event)" [disabled]="busy()" />
              <span>The fees must be settled before the report</span></label>
            <button matButton="outlined" type="button" [disabled]="!canSubmit()" (click)="submit()">Record assessment</button>
          </div>
        }
      }
    </section>`,
})
export class OverdueFees {
  readonly engagementId = input.required<string>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly state = this.api.resource(() => `/api/ui/engagements/${this.engagementId()}/overdue-fees`, workspace, 'The unpaid fees of this client are unavailable.');
  protected readonly rationale = signal('');
  protected readonly accepted = signal<boolean | null>(null);
  protected readonly busy = signal(false);
  protected readonly pending = signal<Intent | null>(null);
  protected readonly message = signal('');
  protected readonly problem = signal('');
  private readonly scope = computed(() => JSON.stringify([this.session.staffScopeKey(), this.engagementId()]));
  protected readonly canSubmit = computed(() => !this.busy() && this.accepted() !== null && this.rationale().trim().length >= 10);

  constructor() {
    effect(() => {
      this.scope();
      untracked(() => { this.clear(); this.pending.set(null); this.busy.set(false); this.message.set(''); this.problem.set(''); });
    });
  }

  protected async submit(): Promise<void> {
    const prior = this.pending(), scope = this.scope(), shown = this.state.data(), accepted = this.accepted();
    if (this.busy() || !prior && (!this.canSubmit() || !shown || accepted === null)) return;
    const intent: Intent = prior ?? { requestKey: crypto.randomUUID(), expectedVersion: shown!.assessment?.version ?? 0, accepted: accepted!, rationale: this.rationale().trim(),
      invoiceIds: shown!.fees.map(row => row.invoiceId) };
    this.pending.set(intent); this.busy.set(true); this.message.set(''); this.problem.set('');
    try {
      const response = await this.api.command(`/api/ui/engagements/${this.engagementId()}/overdue-fees`, intent);
      if (this.scope() !== scope) return;
      if (!response.ok) {
        this.problem.set(response.message);
        if (!response.unknown) { this.pending.set(null); this.state.reload(); }
        return;
      }
      const confirmed = decode(receipt, response.value);
      if (confirmed.version !== intent.expectedVersion + 1 || confirmed.accepted !== intent.accepted) throw new Error('Unexpected assessment receipt');
      this.pending.set(null); this.clear();
      this.message.set(`Assessment revision ${confirmed.version} recorded.`);
      this.state.reload();
    } catch {
      if (this.scope() === scope) this.problem.set('The result could not be confirmed. Retry only the original request.');
    } finally {
      if (this.scope() === scope) this.busy.set(false);
    }
  }

  private clear() { this.accepted.set(null); this.rationale.set(''); }
}
