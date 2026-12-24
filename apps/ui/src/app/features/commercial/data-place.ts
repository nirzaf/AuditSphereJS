import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { arr, bool, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

export const dataPlace = obj({
  current: nullable(obj({ version: nat, outsideQatar: bool, place: str(300), provider: str(200), reason: nullable(str(1000)), approvedBy: str(400), approvedAt: instant })),
  outdatedLetters: arr(obj({ proposalId: guid, clientName: str(2000), periodStart: str(10), periodEnd: str(10) }), 200),
});
const PLACE = '/api/ui/commercial-settings/data-place';

/** The Partner approves where client data is kept (R23-D08, docs/parity D-P74). */
@Component({
  selector: 'audit-data-place',
  imports: [FormField, MatButtonModule, RouterLink, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .5rem; margin-block-start: 1rem; }
    form button { justify-self: start; }
    input:not([type=checkbox]), select, textarea { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    p, li { overflow-wrap: anywhere; }
  `,
  template: `
    <h2 id="data-place-title">Where client data is kept</h2>
    <p>Client data stays in Qatar where possible. If it leaves, the Partner approves this here and every new engagement letter tells the client.</p>
    <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="data location" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (state.data(); as d) {
      @if (d.current; as c) {
        <p>{{ c.outsideQatar ? 'Outside Qatar' : 'In Qatar' }}: {{ c.place }}, with {{ c.provider }}. Approved by {{ c.approvedBy }} on {{ c.approvedAt | dohaTime }}.</p>
        @if (c.reason) { <p>Reason: {{ c.reason }}</p> }
      } @else { <p>Not recorded yet. No engagement letter can be written until it is.</p> }
      @if (d.outdatedLetters.length) {
        <h3>Clients to tell</h3>
        <p>The engagement letters of these clients say something else. Amend each accepted letter.</p>
        <ul>
          @for (letter of d.outdatedLetters; track letter.proposalId) {
            <li><a [routerLink]="'/app/practice/proposals/' + letter.proposalId" [queryParams]="{ section: 'documents' }">{{ letter.clientName }}, {{ letter.periodStart }} to {{ letter.periodEnd }}</a></li>
          }
        </ul>
      }
      <form aria-labelledby="data-place-title" (submit)="$event.preventDefault(); approve()">
        <label for="data-place-where">Is client data kept in Qatar?</label>
        <select id="data-place-where" [formField]="fields.where">
          <option value="">Choose</option><option value="IN">Yes, all of it</option><option value="OUT">No, some or all of it is kept outside Qatar</option>
        </select>
        <label for="data-place-place">City and country of each place</label>
        <input id="data-place-place" autocomplete="off" [formField]="fields.place" />
        <label for="data-place-provider">Who keeps it there</label>
        <input id="data-place-provider" autocomplete="off" [formField]="fields.provider" />
        @if (model().where === 'OUT') {
          <label for="data-place-reason">Why it cannot stay in Qatar</label>
          <textarea id="data-place-reason" rows="3" [formField]="fields.reason"></textarea>
        }
        <label class="check"><input type="checkbox" [formField]="fields.approved" /> As Partner I approve this.</label>
        <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid()">Approve</button>
      </form>
    }
  `,
})
export class DataPlace {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly state = this.api.resource(() => PLACE, dataPlace, 'Only a firm-wide Partner approves where client data is kept.');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly model = linkedSignal(() => {
    const c = this.state.data()?.current;
    return { where: c ? c.outsideQatar ? 'OUT' : 'IN' : '', place: c?.place ?? '', provider: c?.provider ?? '', reason: c?.reason ?? '', approved: false };
  });
  protected readonly fields = form(this.model, p => {
    required(p.where); required(p.place); minLength(p.place, 2); maxLength(p.place, 300); required(p.provider); minLength(p.provider, 2); maxLength(p.provider, 200);
    required(p.reason, { when: ({ valueOf }) => valueOf(p.where) === 'OUT' }); minLength(p.reason, 2); maxLength(p.reason, 1000); required(p.approved);
    disabled(p, () => this.busy());
  });
  private readonly scope = computed(() => this.session.staffScopeKey());

  constructor() { effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); }); }); }

  protected async approve(): Promise<void> {
    if (this.busy() || this.fields().invalid()) return;
    const scope = this.scope(), { where, place, provider, reason } = this.model();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command<unknown>(PLACE, { version: this.state.data()?.current?.version ?? 0, outsideQatar: where === 'OUT', place: place.trim(), provider: provider.trim(),
      reason: where === 'OUT' ? reason.trim() : null, approved: true });
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!result.ok);
    this.message.set(result.ok ? where === 'OUT' ? 'Approved. New engagement letters tell the client.' : 'Approved.' : result.message);
    // Also after an unknown outcome the reloaded record shows what was saved.
    this.state.reload();
  }
}
