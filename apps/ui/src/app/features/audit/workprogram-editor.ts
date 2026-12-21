import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api, UNKNOWN_OUTCOME } from '../../core/api';
import { arr, bool, decode, guid, nat, nullable, obj, oneOf, str, text } from '../../core/decode';

const status = oneOf('OPEN', 'SUBMITTED', 'RETURNED', 'REVIEWED', 'NOT_APPLICABLE');
const catalog = obj({
  canAdopt: bool, adoption: nullable(obj({ id: guid, catalogCode: text, catalogVersion: nat })),
  procedures: arr(obj({ id: guid, procedureCode: text, title: text, duePhase: text, status })),
});
const paper = obj({
  procedureId: guid, procedureCode: text, title: text, revision: nat, status, canSubmit: bool, canReview: bool,
  workPerformed: str(8000), evidenceReferences: arr(str(255), 50), conclusion: str(4000), rationale: str(4000),
});
const receipt = obj({ procedureCode: text, revision: nat, status });

@Component({
  selector: 'audit-workprogram-editor',
  imports: [FormsModule, MatButtonModule],
  styles: [`
    :host { display: block; min-width: 0; overflow-wrap: anywhere; }
    label { display: grid; gap: .35rem; margin-block: .75rem; }
    textarea, input, select { box-sizing: border-box; min-width: 0; width: 100%; max-width: 100%; }
    dd { white-space: pre-wrap; margin-inline-start: 0; margin-block-end: .75rem; }
    .actions { flex-wrap: wrap; }
  `],
  template: `
    @if (!open()) {
      <button type="button" matButton="outlined" (click)="open.set(true)">Open audit workprogram</button>
    } @else {
      <section class="panel" aria-labelledby="workprogram-heading">
        <h2 id="workprogram-heading">Audit workprogram</h2>
        @if (program.loading() || detail.loading()) { <p role="status">Loading workprogram…</p> }
        @if (program.error() || detail.error()) {
          <p role="alert">{{ program.error() || detail.error() }}</p>
          <button type="button" matButton (click)="refresh()">Retry</button>
        }
        @if (program.data(); as data) {
          @if (data.adoption; as adopted) {
            <p>{{ adopted.catalogCode }} · Version {{ adopted.catalogVersion }} · {{ data.procedures.length }} procedures</p>
            <label>Find a procedure
              <input type="search" placeholder="Code, title, phase or status" [disabled]="busy() || dirty()"
                [ngModel]="query()" (ngModelChange)="filter($event)" />
            </label>
            <label>Procedure
              <select [disabled]="busy() || dirty()" [ngModel]="code()" (ngModelChange)="choose($event)">
                <option value="">Choose a procedure ({{ matches().length }})</option>
                @for (item of matches(); track item.id) {
                  <option [value]="item.procedureCode">{{ item.procedureCode }} · {{ item.title }} · {{ label(item.status) }}</option>
                }
              </select>
            </label>
            @if (!matches().length) { <p role="status">No procedures match this search.</p> }
          } @else {
            <p>No audit workprogram has been adopted.</p>
            @if (data.canAdopt) {
              <button type="button" matButton="filled" [disabled]="busy() || blocked()" (click)="adopt()">Adopt standard audit workprogram</button>
            }
          }
        }
        @if (selected(); as item) {
          <h3>{{ item.procedureCode }} · {{ item.title }}</h3>
          <p>{{ label(item.status) }} · Revision {{ item.revision }}</p>
          @if (item.rationale) { <p><strong>Review notes</strong> {{ item.rationale }}</p> }
          @if (item.canSubmit) {
            <label>Work performed (at least 10 characters)
              <textarea rows="4" maxlength="8000" [disabled]="busy()" [ngModel]="work()" (ngModelChange)="work.set($event)"></textarea>
            </label>
            <label>Evidence references (one document or physical file index per line, up to 50)
              <textarea rows="3" [disabled]="busy()" [ngModel]="references()" (ngModelChange)="references.set($event)"></textarea>
            </label>
            <label>Conclusion (at least 5 characters)
              <textarea rows="3" maxlength="4000" [disabled]="busy()" [ngModel]="conclusion()" (ngModelChange)="conclusion.set($event)"></textarea>
            </label>
            <button type="button" matButton="filled" [disabled]="!valid() || busy() || blocked()" (click)="save('submit')">Submit procedure for review</button>
          } @else {
            <dl>
              <dt>Work performed</dt><dd>{{ item.workPerformed || 'None recorded' }}</dd>
              <dt>Evidence references</dt><dd>{{ item.evidenceReferences.join('\\n') || 'None recorded' }}</dd>
              <dt>Conclusion</dt><dd>{{ item.conclusion || 'None recorded' }}</dd>
            </dl>
            @if (item.canReview) {
              <label>Review comments (at least 5 characters)
                <textarea rows="3" maxlength="4000" [disabled]="busy()" [ngModel]="notes()" (ngModelChange)="notes.set($event)"></textarea>
              </label>
              <div class="actions">
                <button type="button" matButton="filled" [disabled]="!valid() || busy() || blocked()" (click)="save('ACCEPT')">Accept procedure</button>
                <button type="button" matButton="outlined" [disabled]="!valid() || busy() || blocked()" (click)="save('RETURN')">Return with comments</button>
              </div>
            }
          }
        }
        @if (dirty()) { <p role="status">Unsaved changes. Keep this page open until you confirm the saved revision.</p> }
        @if (message()) { <p role="status">{{ message() }}</p> }
        <div class="actions">
          @if (dirty() || blocked()) {
            <button type="button" matButton="outlined" [disabled]="busy()" (click)="refresh()">Discard local changes and reload</button>
          }
          <button type="button" matButton="outlined" [disabled]="busy() || dirty()" (click)="close()">Close and refresh plan</button>
        </div>
      </section>
    }
  `,
})
export class WorkprogramEditor {
  readonly engagementId = input.required<string>();
  readonly closed = output<void>();
  private readonly api = inject(Api);
  private readonly base = computed(() => '/api/ui/engagements/' + this.engagementId() + '/workprogram');
  protected readonly open = linkedSignal(() => { this.engagementId(); return false; });
  protected readonly code = linkedSignal(() => { this.open(); return ''; });
  protected readonly query = linkedSignal(() => { this.open(); return ''; });
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly blocked = signal(false);
  protected readonly program = this.api.resource(() => this.open() ? this.base() : null, catalog);
  private readonly path = computed(() => this.base() + '/procedures/' + encodeURIComponent(this.code()));
  protected readonly detail = this.api.resource(() => this.open() && this.code() ? this.path() : null, paper);
  protected readonly selected = computed(() => {
    const item = this.detail.data();
    return item && this.open() && item.procedureCode === this.code() ? item : null;
  });
  protected readonly work = linkedSignal(() => this.selected()?.workPerformed ?? '');
  protected readonly references = linkedSignal(() => this.selected()?.evidenceReferences.join('\n') ?? '');
  protected readonly conclusion = linkedSignal(() => this.selected()?.conclusion ?? '');
  protected readonly notes = linkedSignal(() => { this.selected(); return ''; });
  protected readonly dirty = computed(() => {
    const item = this.selected();
    return !!item && (this.work() !== item.workPerformed || this.references() !== item.evidenceReferences.join('\\n') ||
      this.conclusion() !== item.conclusion || !!this.notes());
  });
  private readonly evidence = computed(() => this.references().split('\n').map(line => line.trim()).filter(Boolean));
  protected readonly valid = computed(() => {
    const item = this.selected();
    if (item?.canReview) return this.notes().trim().length >= 5 && this.notes().length <= 4000;
    return item?.canSubmit && this.work().trim().length >= 10 && this.conclusion().trim().length >= 5 &&
      this.evidence().length > 0 && this.evidence().length <= 50 && this.evidence().every(line => line.length <= 255);
  });
  protected readonly matches = computed(() => {
    const q = this.query().trim().toLowerCase();
    return (this.program.data()?.procedures ?? []).filter(p =>
      [p.procedureCode, p.title, this.label(p.duePhase), this.label(p.status)].join(' ').toLowerCase().includes(q));
  });
  protected label(value: string) { return value[0] + value.slice(1).toLowerCase().replaceAll('_', ' '); }
  protected filter(value: string) { this.query.set(value); this.choose(''); }
  protected choose(value: string) { this.code.set(value); this.message.set(''); this.blocked.set(false); }
  protected refresh() { this.message.set(''); this.blocked.set(false); this.program.reload(); this.detail.reload(); }
  protected close() { this.open.set(false); this.choose(''); this.closed.emit(); }

  protected async adopt() {
    if (!this.program.data()?.canAdopt || this.busy() || this.blocked()) return;
    const base = this.base();
    this.busy.set(true);
    const result = await this.api.command(base + '/adopt');
    this.busy.set(false);
    if (base !== this.base()) return;
    if (result.ok) this.refresh();
    else { this.message.set(result.message); this.blocked.set(result.unknown || result.status === 409); }
  }

  protected async save(action: 'submit' | 'ACCEPT' | 'RETURN') {
    const item = this.selected();
    if (!item || this.busy() || this.blocked() || !this.valid() || !(action === 'submit' ? item.canSubmit : item.canReview)) return;
    const expected = { procedureId: item.procedureId, revision: item.revision };
    const body = action === 'submit' ? { expected, workPerformed: this.work().trim(), evidenceReferences: this.evidence(),
      conclusion: this.conclusion().trim() } : { expected, decision: action, rationale: this.notes().trim() };
    this.busy.set(true);
    this.message.set('');
    const result = await this.api.command(this.path() + (action === 'submit' ? '/submit' : '/review'), body);
    this.busy.set(false);
    if (item !== this.selected()) return;
    if (!result.ok) {
      this.blocked.set(result.unknown || result.status === 409);
      this.message.set(result.status === 409 ? 'The procedure changed or is locked. Copy your changes before reloading.' : result.message);
      return;
    }
    try {
      const saved = decode(receipt, result.value);
      if (saved.procedureCode === item.procedureCode && saved.revision === item.revision + 1 &&
          saved.status === (action === 'submit' ? 'SUBMITTED' : action === 'ACCEPT' ? 'REVIEWED' : 'RETURNED')) {
        this.refresh();
        this.message.set('Saved revision ' + saved.revision + '.');
        return;
      }
    } catch { /* An invalid receipt leaves the outcome unknown. */ }
    this.blocked.set(true);
    this.message.set(UNKNOWN_OUTCOME);
  }
}
