import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, date, dec, guid, instant, nat, nullable, obj, oneOf, str, text } from '../../core/decode';
import { dohaTime, SHARED } from '../../core/ui';
import { AutomaticInvoices } from './automatic-invoices';

const choice = obj({ id: guid, label: text });
const setting = obj({
  version: nat, effectiveFrom: date, vatRatePercent: dec, vatAccount: nullable(text), receivableAccount: text, advanceAccount: text, incomeAccount: text, writeOffAccount: text,
  vatAccountId: nullable(guid), receivableAccountId: guid, advanceAccountId: guid, incomeAccountId: guid, writeOffAccountId: guid,
  reason: str(1000), recordedBy: text, recordedAt: instant, confirmedBy: nullable(text), confirmedAt: nullable(instant),
});
const kind = oneOf('INVOICE', 'RECEIPT', 'CREDIT', 'REFUND', 'INCOME');
export const decodeInvoiceAccounting = obj({
  today: date, currency: nullable(text), version: nat, currentVersion: nullable(nat), canRecord: bool, canConfirm: bool, canPrepare: bool,
  settings: arr(setting, 20), assets: arr(choice, 1000), liabilities: arr(choice, 1000), incomes: arr(choice, 1000), expenses: arr(choice, 1000),
  requests: arr(obj({ id: guid, kind: oneOf('CREDIT_NOTE', 'WRITE_OFF', 'REFUND'), clientName: text, invoiceId: nullable(guid), subject: text, reference: text, currency: text, amount: dec,
    reason: str(1000), status: oneOf('PENDING_REVIEW', 'APPROVED', 'REJECTED'), submittedBy: text, submittedAt: instant, reviewedBy: nullable(text), reviewedAt: nullable(instant),
    reviewReason: nullable(str(1000)), canReview: bool }), 50),
  moreRequests: bool,
  missing: arr(obj({ id: guid, kind, reference: text, clientName: text, currency: text, amount: dec, at: instant }), 50),
  moreMissing: bool,
});
type Workspace = ReturnType<typeof decodeInvoiceAccounting>;
type Missing = Workspace['missing'][number];
export const ADJUSTMENT_LABELS = { CREDIT_NOTE: 'Credit note', WRITE_OFF: 'Write-off', REFUND: 'Refund' } as const;
const ENTRY_LABELS = { INVOICE: 'Invoice', RECEIPT: 'Receipt', CREDIT: 'Credit note or write-off', REFUND: 'Refund', INCOME: 'Income on release' } as const;

@Component({
  selector: 'audit-invoice-accounting',
  imports: [FormsModule, RouterLink, MatButtonModule, AutomaticInvoices, ...SHARED],
  template: `
    <a routerLink="/app/finance">← Back to firm finance</a>
    <audit-page-header title="Invoice accounting" eyebrow="Firm books"
      description="The VAT setting, credits and refunds that need a Partner, and the ledger entries of invoices. A fee is a liability until the report is released." />
    <audit-state [loading]="workspace.loading()" [error]="workspace.error()" label="invoice accounting" />
    @if (message()) { <p [attr.role]="failed() ? 'alert' : 'status'">{{ message() }}</p> }
    @if (workspace.data(); as w) {
      <section class="panel" aria-labelledby="requests-heading">
        <h2 id="requests-heading">Credits, write-offs and refunds</h2>
        <p>Finance asks for them from the invoice. A Partner who did not ask decides. Nothing changes before that.</p>
        <div class="table-scroll" role="region" tabindex="0" aria-label="Scrollable credit, write-off and refund requests"><table>
          <caption class="sr-only">Credit, write-off and refund requests</caption>
          <thead><tr><th scope="col">Request</th><th scope="col">Client</th><th scope="col" class="number">Amount</th><th scope="col">Reason</th><th scope="col">Decision</th></tr></thead>
          <tbody>@for (r of w.requests; track r.id) { <tr>
            <th scope="row">{{ adjustment[r.kind] }} {{ r.reference }}
              <small>@if (r.invoiceId) { <a [routerLink]="['/app/practice/invoices', r.invoiceId]">Invoice {{ r.subject }}</a> } @else { Receipt {{ r.subject }} }</small></th>
            <td>{{ r.clientName }}</td><td class="number">{{ r.amount | money }} {{ r.currency }}</td>
            <td>{{ r.reason }}<small>{{ r.submittedBy }} · {{ doha(r.submittedAt) }}</small></td>
            <td><audit-status [value]="r.status" />
              @if (r.reviewedAt) { <small>{{ r.reviewReason }} — {{ r.reviewedBy }} · {{ doha(r.reviewedAt) }}</small> }
              @else if (r.canReview) {
                <label>Reason for the decision <textarea [name]="'decision-' + r.id" maxlength="1000" [ngModel]="reasonOf(r.id)" (ngModelChange)="setReason(r.id, $event)" [disabled]="busy()"></textarea></label>
                <div class="actions">
                  <button matButton="filled" type="button" (click)="decide(r.id, true)" [disabled]="busy() || !reasonOf(r.id).trim()">Approve</button>
                  <button matButton="outlined" type="button" (click)="decide(r.id, false)" [disabled]="busy() || !reasonOf(r.id).trim()">Reject</button>
                </div>
              } @else { <small>A Partner who did not make this request decides.</small> }</td>
          </tr> } @empty { <tr><td colspan="5">No credit, write-off or refund was requested.</td></tr> }</tbody>
        </table></div>
        @if (w.moreRequests) { <p>Showing the first 50 requests. Open ones come first.</p> }
      </section>

      <section class="panel" aria-labelledby="entries-heading">
        <h2 id="entries-heading">Waiting for a ledger entry</h2>
        <p>Prepare each one as a draft journal. A different finance reviewer approves it in the <a routerLink="/app/finance">firm ledger</a> before it is posted.</p>
        @if (w.missing.length && w.currentVersion === null) { <p role="alert">Record the setting below and let a Partner confirm it first.</p> }
        <div class="table-scroll" role="region" tabindex="0" aria-label="Scrollable list of records without a ledger entry"><table>
          <caption class="sr-only">Billing records without a ledger entry</caption>
          <thead><tr><th scope="col">Record</th><th scope="col">Client</th><th scope="col">Date</th><th scope="col" class="number">Amount</th>@if (w.canPrepare) { <th scope="col">Entry</th> }</tr></thead>
          <tbody>@for (m of w.missing; track m.kind + m.id) { <tr>
            <th scope="row">{{ entryLabel[m.kind] }}<small>{{ m.reference }}</small></th><td>{{ m.clientName }}</td><td>{{ doha(m.at) }}</td>
            <td class="number">{{ m.amount | money }} {{ m.currency }}</td>
            @if (w.canPrepare) { <td>
              @if (open() === m.kind + m.id) {
                @if (needsCash(m)) {
                  <label>Bank or cash account <select name="cash" [(ngModel)]="cashAccountId" [disabled]="busy()"><option value="">Select an account</option>
                    @for (a of w.assets; track a.id) { <option [value]="a.id">{{ a.label }}</option> }</select></label>
                }
                @if (m.kind === 'INCOME') {
                  <label>Clause of the signed letter that supports income on release <textarea name="basis" maxlength="1000" [(ngModel)]="letterBasis" [disabled]="busy()"></textarea></label>
                  <p>If the client must pay for work done when the contract ends early, income follows the work instead. Do not book it here.</p>
                }
                <label class="check"><input type="checkbox" name="entryReviewed" [(ngModel)]="entryReviewed" [disabled]="busy()" /> I checked this record{{ m.kind === 'INCOME' ? ' and the signed letter' : '' }}.</label>
                <div class="actions"><button matButton="filled" type="button" (click)="prepare(m)" [disabled]="busy() || !entryReady(m)">Prepare draft journal</button>
                  <button matButton="outlined" type="button" (click)="open.set('')" [disabled]="busy()">Cancel</button></div>
              } @else { <button matButton="outlined" type="button" (click)="start(m)" [disabled]="busy() || w.currentVersion === null" [attr.aria-label]="'Prepare entry for ' + entryLabel[m.kind] + ' ' + m.reference">Prepare entry</button> }
            </td> }
          </tr> } @empty { <tr><td [attr.colspan]="w.canPrepare ? 5 : 4">Every billing record has its ledger entry.</td></tr> }</tbody>
        </table></div>
        @if (w.moreMissing) { <p>Showing the 50 oldest records.</p> }
      </section>

      <audit-automatic-invoices />
      <section class="panel" aria-labelledby="setting-heading">
        <h2 id="setting-heading">VAT and accounts</h2>
        <p>Invoices carry no VAT until a confirmed setting says so. A new setting applies to invoices drafted from its start date.</p>
        @for (s of w.settings; track s.version) {
          <details [open]="$first"><summary>Version {{ s.version }} · from {{ s.effectiveFrom }} · VAT {{ s.vatRatePercent }}% ·
            {{ s.confirmedBy ? (s.version === w.currentVersion ? 'in force' : 'confirmed') : 'not confirmed' }}</summary>
            <dl>
              <dt>Clients owe us</dt><dd>{{ s.receivableAccount }}</dd><dt>Fees billed in advance</dt><dd>{{ s.advanceAccount }}</dd>
              <dt>Fee income</dt><dd>{{ s.incomeAccount }}</dd><dt>Write-offs</dt><dd>{{ s.writeOffAccount }}</dd>
              <dt>VAT</dt><dd>{{ s.vatAccount ?? 'None' }}</dd><dt>Reason</dt><dd>{{ s.reason }}</dd>
              <dt>Recorded</dt><dd>{{ s.recordedBy }} · {{ doha(s.recordedAt) }}</dd>
              <dt>Confirmed</dt><dd>@if (s.confirmedAt) { {{ s.confirmedBy }} · {{ doha(s.confirmedAt) }} } @else { Not yet. The setting has no effect. }</dd>
            </dl>
          </details>
        } @empty { <p>No setting is recorded.</p> }
        @if (w.canConfirm) {
          <form (ngSubmit)="confirm(w.version)">
            <label class="check"><input type="checkbox" name="confirmReviewed" [(ngModel)]="confirmReviewed" [disabled]="busy()" /> I checked version {{ w.version }} and confirm it as a Partner.</label>
            <button matButton="filled" type="submit" [disabled]="busy() || !confirmReviewed">Confirm setting</button>
          </form>
        }
        @if (w.canRecord) {
          <details><summary (click)="fill(w)">Record a new setting</summary>
          <form (ngSubmit)="record(w.version)">
            <label for="setting-from">Starts on</label><input id="setting-from" type="date" name="from" [(ngModel)]="from" (ngModelChange)="settingReviewed = false" [disabled]="busy()" />
            <label for="setting-vat">VAT rate in percent</label><input id="setting-vat" name="vat" inputmode="decimal" maxlength="6" autocomplete="off" [(ngModel)]="vat" (ngModelChange)="settingReviewed = false" [disabled]="busy()" />
            @if (hasVat()) {
              <label for="setting-vat-account">VAT account (liability)</label>
              <select id="setting-vat-account" name="vatAccount" [(ngModel)]="vatAccountId" (ngModelChange)="settingReviewed = false" [disabled]="busy()"><option value="">Select an account</option>
                @for (a of w.liabilities; track a.id) { <option [value]="a.id">{{ a.label }}</option> }</select>
            }
            <label for="setting-receivable">What clients owe us (asset)</label>
            <select id="setting-receivable" name="receivable" [(ngModel)]="receivableAccountId" (ngModelChange)="settingReviewed = false" [disabled]="busy()"><option value="">Select an account</option>
              @for (a of w.assets; track a.id) { <option [value]="a.id">{{ a.label }}</option> }</select>
            <label for="setting-advance">Fees billed in advance (liability)</label>
            <select id="setting-advance" name="advance" [(ngModel)]="advanceAccountId" (ngModelChange)="settingReviewed = false" [disabled]="busy()"><option value="">Select an account</option>
              @for (a of w.liabilities; track a.id) { <option [value]="a.id">{{ a.label }}</option> }</select>
            <label for="setting-income">Fee income (revenue)</label>
            <select id="setting-income" name="income" [(ngModel)]="incomeAccountId" (ngModelChange)="settingReviewed = false" [disabled]="busy()"><option value="">Select an account</option>
              @for (a of w.incomes; track a.id) { <option [value]="a.id">{{ a.label }}</option> }</select>
            <label for="setting-write-off">Write-offs (expense)</label>
            <select id="setting-write-off" name="writeOff" [(ngModel)]="writeOffAccountId" (ngModelChange)="settingReviewed = false" [disabled]="busy()"><option value="">Select an account</option>
              @for (a of w.expenses; track a.id) { <option [value]="a.id">{{ a.label }}</option> }</select>
            <label for="setting-reason">Reason</label><textarea id="setting-reason" name="reason" maxlength="1000" [(ngModel)]="reason" (ngModelChange)="settingReviewed = false" [disabled]="busy()"></textarea>
            <label class="check"><input type="checkbox" name="settingReviewed" [(ngModel)]="settingReviewed" [disabled]="busy()" /> I checked the date, the rate and the accounts.</label>
            <button matButton="outlined" type="submit" [disabled]="busy() || !settingReady()">Send to a Partner</button>
          </form>
          </details>
        }
      </section>
    }
  `,
  styles: `
    form { display:grid; gap:.5rem; max-width:44rem; margin-top:1rem; }
    textarea { min-height:4rem; width:100%; }
    input, select, textarea { min-height:2.75rem; padding:.45rem .65rem; max-width:100%; }
    .check { display:flex; gap:.5rem; align-items:flex-start; }
    .check input { min-height:auto; margin-top:.25rem; }
    summary { min-height:2.75rem; padding-block:.6rem; cursor:pointer; }
    dl { display:grid; grid-template-columns:minmax(6rem,14rem) minmax(0,2fr); gap:.35rem 1rem; }
    dt { font-weight:600; } dd { margin:0; }
    td small, th small { display:block; margin-top:.25rem; font-weight:400; color:var(--text-muted,#566575); }
    td, th { vertical-align:top; } td label { display:grid; gap:.25rem; margin-top:.5rem; min-width:14rem; } td .check { display:flex; } td .actions { margin-top:.5rem; }
  `,
})
export class InvoiceAccounting {
  private readonly api = inject(Api);
  readonly workspace = this.api.resource(() => '/api/ui/finance/invoice-accounting', decodeInvoiceAccounting,
    'Invoice accounting is limited to firm-wide finance staff and Partners.');
  readonly busy = signal(false);
  readonly message = signal('');
  readonly failed = signal(false);
  /** The record whose entry form is open. */
  readonly open = signal('');
  private readonly reasons = signal<Record<string, string>>({});
  readonly adjustment = ADJUSTMENT_LABELS;
  readonly entryLabel = ENTRY_LABELS;
  readonly doha = dohaTime;

  cashAccountId = ''; letterBasis = ''; entryReviewed = false;
  confirmReviewed = false;
  from = ''; vat = '0'; reason = ''; settingReviewed = false;
  vatAccountId = ''; receivableAccountId = ''; advanceAccountId = ''; incomeAccountId = ''; writeOffAccountId = '';

  reasonOf(id: string): string { return this.reasons()[id] ?? ''; }
  setReason(id: string, value: string): void { this.reasons.update(all => ({ ...all, [id]: value })); }
  needsCash(m: Missing): boolean { return m.kind === 'RECEIPT' || m.kind === 'REFUND'; }
  hasVat(): boolean { return /[1-9]/.test(this.vat); }
  entryReady(m: Missing): boolean {
    return this.entryReviewed && (!this.needsCash(m) || !!this.cashAccountId) && (m.kind !== 'INCOME' || this.letterBasis.trim().length >= 10);
  }
  settingReady(): boolean {
    return this.settingReviewed && !!this.from && /^\d{1,3}(\.\d{1,2})?$/.test(this.vat.trim()) && this.reason.trim().length >= 5 && (!this.hasVat() || !!this.vatAccountId) &&
      !!this.receivableAccountId && !!this.advanceAccountId && !!this.incomeAccountId && !!this.writeOffAccountId;
  }

  start(m: Missing): void {
    this.letterBasis = ''; this.entryReviewed = false;
    this.open.set(m.kind + m.id);
  }
  /** Start from the newest setting, so that only what changes is typed. */
  fill(w: Workspace): void {
    const last = w.settings[0];
    if (this.from || !last) { this.from ||= w.today; return; }
    this.from = w.today; this.vat = last.vatRatePercent; this.vatAccountId = last.vatAccountId ?? '';
    this.receivableAccountId = last.receivableAccountId; this.advanceAccountId = last.advanceAccountId;
    this.incomeAccountId = last.incomeAccountId; this.writeOffAccountId = last.writeOffAccountId;
  }

  decide(id: string, approve: boolean): Promise<void> {
    return this.run(`/api/ui/finance/billing-adjustments/${id}/review`, { approve, reason: this.reasonOf(id).trim(), reviewed: true },
      approve ? 'Request approved.' : 'Request rejected.', () => this.setReason(id, ''));
  }
  prepare(m: Missing): Promise<void> {
    return this.run('/api/ui/finance/invoice-accounting/entries', { kind: m.kind, sourceId: m.id, cashAccountId: this.needsCash(m) ? this.cashAccountId : null,
      letterBasis: m.kind === 'INCOME' ? this.letterBasis.trim() : null, reviewed: true },
      'Draft journal prepared. Submit it for review in the firm ledger.', () => this.open.set(''));
  }
  confirm(version: number): Promise<void> {
    return this.run('/api/ui/finance/invoice-accounting/setting/confirm', { version, reviewed: true }, 'Setting confirmed.', () => { this.confirmReviewed = false; });
  }
  record(version: number): Promise<void> {
    if (!this.settingReady()) return Promise.resolve();
    return this.run('/api/ui/finance/invoice-accounting/setting', { version, effectiveFrom: this.from, vatRatePercent: this.vat.trim(), vatAccountId: this.hasVat() ? this.vatAccountId : null,
      receivableAccountId: this.receivableAccountId, advanceAccountId: this.advanceAccountId, incomeAccountId: this.incomeAccountId, writeOffAccountId: this.writeOffAccountId,
      reason: this.reason.trim(), reviewed: true }, 'Setting recorded. A Partner must confirm it before it counts.', () => { this.reason = this.from = ''; });
  }

  private async run(url: string, body: Record<string, unknown>, done: string, reset: () => void): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true); this.message.set(''); this.failed.set(false);
    const outcome = await this.api.command(url, body);
    this.busy.set(false);
    this.entryReviewed = this.settingReviewed = false;
    if (outcome.ok) { reset(); this.message.set(done); }
    else { this.failed.set(true); this.message.set(outcome.message); }
    this.workspace.reload();
  }
}
