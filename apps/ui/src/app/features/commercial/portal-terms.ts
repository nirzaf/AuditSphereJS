import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

export const portalTerms = obj({ version: nat, text: nullable(str(32768)), fromServer: bool, recommended: str(32768),
  history: arr(obj({ version: nat, reason: str(1000), approvedBy: str(400), approvedAt: instant }), 100) });
const TERMS = '/api/ui/commercial-settings/portal-terms';

/** A Partner approves the terms that client contacts accept before they use the portal (docs/parity D-P85). */
@Component({
  selector: 'audit-portal-terms',
  imports: [FormField, MatButtonModule, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 52rem); gap: .5rem; margin-block-start: 1rem; }
    form button { justify-self: start; }
    textarea { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    p, li { overflow-wrap: anywhere; }
  `,
  template: `
    <h2 id="portal-terms-title">Terms of the client portal</h2>
    <p>Every client contact accepts these terms before they see requests, journals or statements. Whoever accepted a text keeps it for that engagement. A new text counts for new contacts and new engagements.</p>
    <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="portal terms" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (state.data(); as d) {
      @if (d.history[0]; as latest) {
        <p>Version {{ latest.version }}, approved by {{ latest.approvedBy }} on {{ latest.approvedAt | dohaTime }}: {{ latest.reason }}</p>
      } @else if (d.fromServer) { <p>The text comes from the settings of the server. Approve it here to change it.</p> }
      @else { <p role="alert">No terms are approved yet, so no client contact can use the portal. The text below is a suggestion. Let your lawyer read it before you approve it.</p> }
      <form aria-labelledby="portal-terms-title" (submit)="$event.preventDefault(); approve()">
        <label for="portal-terms-text">Terms</label>
        <textarea id="portal-terms-text" rows="18" [formField]="fields.text"></textarea>
        <button matButton="outlined" type="button" [disabled]="busy() || model().text === d.recommended" (click)="suggest(d.recommended)">Use the suggested text</button>
        <label for="portal-terms-reason">Reason</label>
        <textarea id="portal-terms-reason" rows="2" [formField]="fields.reason"></textarea>
        <label class="check"><input type="checkbox" [formField]="fields.approved" /> As Partner I approve these terms.</label>
        <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid() || model().text.trim() === d.text && d.version > 0">Approve</button>
      </form>
      @if (d.history.length > 1) {
        <details>
          <summary>Earlier versions</summary>
          <ul>@for (row of d.history.slice(1); track row.version) { <li>Version {{ row.version }}, {{ row.approvedBy }}, {{ row.approvedAt | dohaTime }}: {{ row.reason }}</li> }</ul>
        </details>
      }
    }
  `,
})
export class PortalTerms {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly state = this.api.resource(() => TERMS, portalTerms, 'Only a firm-wide Partner approves the portal terms.');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly model = linkedSignal(() => { const d = this.state.data(); return { text: d?.text ?? d?.recommended ?? '', reason: '', approved: false }; });
  protected readonly fields = form(this.model, p => {
    required(p.text); minLength(p.text, 100); maxLength(p.text, 32768); required(p.reason); minLength(p.reason, 5); maxLength(p.reason, 1000); required(p.approved);
    disabled(p, () => this.busy());
  });
  private readonly scope = computed(() => this.session.staffScopeKey());

  constructor() { effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); }); }); }

  protected suggest(text: string): void { this.model.update(value => ({ ...value, text })); }

  protected async approve(): Promise<void> {
    if (this.busy() || this.fields().invalid()) return;
    const scope = this.scope(), { text, reason } = this.model();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command<unknown>(TERMS, { version: this.state.data()?.version ?? 0, text, reason: reason.trim(), approved: true });
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!result.ok);
    this.message.set(result.ok ? 'Approved. Contacts are asked at their next visit.' : result.message);
    if (result.ok || result.unknown || result.status === 409) this.state.reload();
  }
}
