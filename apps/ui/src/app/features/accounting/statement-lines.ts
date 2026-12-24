import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, applyEach, disabled, form, maxLength, minLength, pattern, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, guid, instant, nat, nullable, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

const SECTIONS = ['INCOME', 'EXPENSE', 'ASSETS', 'LIABILITIES', 'EQUITY', 'OCI'] as const;
type Section = typeof SECTIONS[number];
export const SECTION_NAMES: Readonly<Record<Section, string>> = { ASSETS: 'Assets', LIABILITIES: 'Liabilities', EQUITY: 'Equity', INCOME: 'Income', EXPENSE: 'Expenses', OCI: 'Other comprehensive income' };
const line = obj({ code: str(120), label: str(200), section: oneOf(...SECTIONS) });
export const statementLines = obj({
  version: nat, canPrepare: bool, canApprove: bool, suggested: arr(line, 500),
  lists: arr(obj({ id: guid, name: str(120), version: nat, status: oneOf('DRAFT', 'APPROVED'), preparedBy: nullable(str(400)), preparedAt: instant,
    approvedBy: nullable(str(400)), approvedAt: nullable(instant), lines: arr(line, 2000) }), 50),
});
export type StatementLineList = ReturnType<typeof statementLines>['lists'][number];
type Line = StatementLineList['lines'][number];

/** The lines of one part of the statements, in their order. */
export const linesBySection = (lines: readonly Line[]) => (Object.keys(SECTION_NAMES) as Section[])
  .map(section => ({ section, name: SECTION_NAMES[section], lines: lines.filter(item => item.section === section) })).filter(group => group.lines.length);

/** The firm's list of statement lines (docs/parity D-P95). An approved list never changes; a change is a new version. */
@Component({
  selector: 'audit-statement-lines',
  imports: [FormField, MatButtonModule, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 1fr); gap: .75rem; }
    form > button, .row { justify-self: start; }
    .line { display: grid; grid-template-columns: minmax(8rem, 1fr) minmax(12rem, 2fr) minmax(9rem, 1fr) auto; gap: .5rem; align-items: end; }
    .line label { display: grid; gap: .25rem; min-width: 0; }
    input:not([type=checkbox]), select { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    .row { display: flex; flex-wrap: wrap; gap: .5rem; }
    .groups { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: 0 1.5rem; }
    p, li { overflow-wrap: anywhere; }
    @media (max-width: 700px) { .line { grid-template-columns: minmax(0, 1fr); padding-block: .75rem; border-block-start: 1px solid var(--mat-sys-outline-variant); } }
  `,
  template: `
    <audit-page-header title="Statement lines" eyebrow="Accounting"
      description="The lines of the financial statements. The accounts of every client are mapped to them. One person prepares the list and another approves it." />
    <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="statement lines" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (state.data(); as d) {
      @if (draft(); as list) {
        <section class="panel" aria-labelledby="lines-draft"><h2 id="lines-draft">{{ list.name }} waits for approval</h2>
          <p>Prepared by {{ list.preparedBy ?? 'somebody who left' }}, {{ list.preparedAt | dohaTime }}.</p>
          <div class="groups">@for (group of groups(list.lines); track group.section) {
            <div><h3>{{ group.name }}</h3><ul>@for (item of group.lines; track item.code) { <li>{{ item.label }} <small>{{ item.code }}</small></li> }</ul></div> }</div>
          @if (d.canApprove) {
            <label class="check"><input type="checkbox" [checked]="read()" [disabled]="busy()" (change)="read.set($any($event.target).checked)" /> I read the list. The firm uses it for new mappings.</label>
            <button matButton="filled" type="button" (click)="approve(list)" [disabled]="busy() || !read()">Approve the list</button>
          } @else { <p>Another manager or Partner approves it.</p> }
        </section>
      }
      <section class="panel" aria-labelledby="lines-current"><h2 id="lines-current">Current list</h2>
        @if (current(); as list) {
          <p>{{ list.name }}, approved by {{ list.approvedBy ?? 'somebody who left' }}@if (list.approvedAt) {, {{ list.approvedAt | dohaTime }}}. Mappings and statements keep the list they were made with.</p>
          <div class="groups">@for (group of groups(list.lines); track group.section) {
            <div><h3>{{ group.name }}</h3><ul>@for (item of group.lines; track item.code) { <li>{{ item.label }} <small>{{ item.code }}</small></li> }</ul></div> }</div>
        } @else { <p>No list is approved yet. Until then no trial balance can be mapped.</p> }
      </section>
      @if (d.canPrepare && !draft()) {
        <section class="panel" aria-labelledby="lines-edit"><h2 id="lines-edit">{{ current() ? 'Prepare a new version' : 'Prepare the first list' }}</h2>
          @if (!editing()) { <button matButton="outlined" type="button" (click)="editing.set(true)">{{ current() ? 'Change the list' : 'Start with the suggested list' }}</button> }
          @else {
            <p>The code is what the mapping stores. Capital letters, digits and _ are allowed. Remove what your clients do not need.</p>
            <form aria-labelledby="lines-edit" (submit)="$event.preventDefault(); prepare()">
              @for (item of fields.lines; track $index) {
                <div class="line" role="group" [attr.aria-label]="'Line ' + ($index + 1)">
                  <label>Code <input autocomplete="off" [formField]="item.code" /></label>
                  <label>Name <input autocomplete="off" [formField]="item.label" /></label>
                  <label>Part <select [formField]="item.section">@for (section of sections; track section) { <option [value]="section">{{ names[section] }}</option> }</select></label>
                  <button matButton type="button" (click)="remove($index)" [disabled]="busy() || model().lines.length === 1" [attr.aria-label]="'Remove line ' + ($index + 1)">Remove</button>
                </div>
              }
              <div class="row"><button matButton="outlined" type="button" (click)="add()" [disabled]="busy()">Add a line</button>
                <button matButton type="button" (click)="editing.set(false)" [disabled]="busy()">Cancel</button></div>
              @if (doubled().length) { <p role="alert">Used twice: {{ doubled().join(', ') }}.</p> }
              <label class="check"><input type="checkbox" [formField]="fields.reviewed" /> I checked codes, names and parts.</label>
              <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid() || !!doubled().length">Send for approval</button>
            </form>
          }
        </section>
      }
    }
  `,
})
export class StatementLines {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly sections = Object.keys(SECTION_NAMES) as Section[];
  protected readonly names = SECTION_NAMES;
  protected readonly groups = linesBySection;
  protected readonly state = this.api.resource(() => '/api/ui/accounting/statement-lines', statementLines, 'The statement lines are for the audit teams.');
  protected readonly draft = computed(() => this.state.data()?.lists.find(list => list.status === 'DRAFT') ?? null);
  protected readonly current = computed(() => this.state.data()?.lists.find(list => list.status === 'APPROVED') ?? null);
  protected readonly editing = linkedSignal({ source: this.state.data, computation: () => false });
  protected readonly read = linkedSignal({ source: this.state.data, computation: () => false });
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly model = linkedSignal(() => ({ lines: (this.current()?.lines ?? this.state.data()?.suggested ?? []).map(item => ({ ...item })), reviewed: false }));
  protected readonly fields = form(this.model, p => {
    applyEach(p.lines, item => {
      required(item.code); maxLength(item.code, 60); pattern(item.code, /^\s*[A-Za-z][A-Za-z0-9_]*\s*$/);
      required(item.label); minLength(item.label, 2); maxLength(item.label, 200);
    });
    required(p.reviewed); disabled(p, () => this.busy());
  });
  protected readonly doubled = computed(() => {
    const codes = this.model().lines.map(item => item.code.trim().toUpperCase()).filter(Boolean);
    return [...new Set(codes.filter((code, i) => codes.indexOf(code) !== i))];
  });

  constructor() {
    effect(() => { this.session.staffScopeKey(); untracked(() => { this.busy.set(false); this.message.set(''); }); });
  }

  protected add(): void { this.model.update(m => ({ reviewed: false, lines: [...m.lines, { code: '', label: '', section: 'ASSETS' as const }] })); }
  protected remove(index: number): void { this.model.update(m => ({ reviewed: false, lines: m.lines.filter((_, i) => i !== index) })); }
  protected async prepare(): Promise<void> {
    const d = this.state.data();
    if (!d || this.busy() || this.fields().invalid() || this.doubled().length) return;
    const { lines, reviewed } = this.model();
    await this.send('/api/ui/accounting/statement-lines', { expectedVersion: d.version, reviewed,
      lines: lines.map(({ code, label, section }) => ({ code: code.trim().toUpperCase(), label: label.trim(), section })) }, 'Sent for approval. Another manager or Partner approves the list.');
  }
  protected async approve(list: StatementLineList): Promise<void> {
    if (this.busy() || !this.read()) return;
    await this.send('/api/ui/accounting/statement-lines/approval', { version: list.version, reviewed: true }, 'Approved. New mappings use this list.');
  }
  private async send(url: string, body: unknown, done: string): Promise<void> {
    const scope = this.session.staffScopeKey();
    this.busy.set(true); this.message.set('');
    const outcome = await this.api.command<unknown>(url, body);
    if (this.session.staffScopeKey() !== scope) return;
    this.busy.set(false); this.failed.set(!outcome.ok); this.message.set(outcome.ok ? done : outcome.message);
    if (outcome.ok || outcome.unknown) this.state.reload();
  }
}
