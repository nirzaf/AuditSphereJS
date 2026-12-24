import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

export const automaticInvoices = obj({ version: nat, enabled: bool, fromServer: bool, canApprove: bool, working: bool, financeManager: nullable(str(400)),
  latest: nullable(obj({ reason: str(1000), approvedBy: str(400), approvedAt: instant })), managers: arr(obj({ userId: guid, name: str(400) }), 200) });
const URL = '/api/ui/finance/automatic-invoices', OFF = 'OFF';

/** A Partner switches automatic drafts of advance and balance invoices on or off (docs/parity D-P83). */
@Component({
  selector: 'audit-automatic-invoices',
  imports: [FormField, MatButtonModule, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .5rem; margin-block-start: 1rem; }
    form button { justify-self: start; }
    select, textarea { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    p { overflow-wrap: anywhere; }
  `,
  template: `
    <section class="panel" aria-labelledby="automatic-invoices-title">
      <h2 id="automatic-invoices-title">Automatic fee invoice drafts</h2>
      <p>AuditSphere can draft the advance invoice once the client accepted the letter, and the balance invoice once the report is released. Finance still reviews, posts and sends every invoice.</p>
      <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="automatic invoice drafts" />
      <audit-command-message [message]="message()" [failed]="failed()" />
      @if (state.data(); as d) {
        <p>{{ d.enabled ? 'On, in the name of ' + d.financeManager + '.' : 'Off. Finance drafts each invoice.' }}
          @if (d.latest; as l) { {{ l.approvedBy }} decided this on {{ l.approvedAt | dohaTime }}: {{ l.reason }} } @else if (d.fromServer) { This comes from the settings of the server. }</p>
        @if (d.enabled && !d.working) { <p role="alert">Nothing is drafted now, because the finance manager or the Partner who approved this no longer has the right. Approve it again.</p> }
        @if (d.canApprove) {
          <form aria-labelledby="automatic-invoices-title" (submit)="$event.preventDefault(); approve()">
            <label for="automatic-invoices-choice">Draft invoices in the name of</label>
            <select id="automatic-invoices-choice" [formField]="fields.choice">
              <option value="">Choose</option>
              @for (person of d.managers; track person.userId) { <option [value]="person.userId">{{ person.name }}</option> }
              @if (d.enabled) { <option value="OFF">Nobody: switch it off</option> }
            </select>
            @if (!d.managers.length) { <p>Another person needs the firm-wide right to manage finance first.</p> }
            <label for="automatic-invoices-reason">Reason</label>
            <textarea id="automatic-invoices-reason" rows="2" [formField]="fields.reason"></textarea>
            <label class="check"><input type="checkbox" [formField]="fields.approved" /> As Partner I approve this.</label>
            <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid()">Approve</button>
          </form>
        }
      }
    </section>
  `,
})
export class AutomaticInvoices {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly state = this.api.resource(() => URL, automaticInvoices, 'Only firm-wide Partners and finance staff read this.');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly model = linkedSignal(() => { this.state.data(); return { choice: '', reason: '', approved: false }; });
  protected readonly fields = form(this.model, p => { required(p.choice); required(p.reason); minLength(p.reason, 5); maxLength(p.reason, 1000); required(p.approved); disabled(p, () => this.busy()); });
  private readonly scope = computed(() => this.session.staffScopeKey());

  constructor() { effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); }); }); }

  protected async approve(): Promise<void> {
    if (this.busy() || this.fields().invalid()) return;
    const scope = this.scope(), { choice, reason } = this.model();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command<unknown>(URL, { version: this.state.data()?.version ?? 0, financeUserId: choice === OFF ? null : choice, reason: reason.trim(), approved: true });
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!result.ok);
    this.message.set(result.ok ? choice === OFF ? 'Switched off.' : 'Switched on. The first drafts follow within a minute.' : result.message);
    if (result.ok || result.unknown || result.status === 409) this.state.reload();
  }
}
