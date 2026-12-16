import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { type Observable, Subscription, timeout } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';
import { decodeInvoiceLifecycle } from './sales-invoice-workflow';

const guid = (v: unknown): v is string => typeof v === 'string' && guidPattern.test(v);
const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid native history');
  return v as Record<string, unknown>;
};
function validateEffects(v: Record<string, unknown>): boolean {
  const posted = v['state'] === 'POSTED';
  if (posted ? v['nativeInvoicePosting'] !== true || v['nativeReturnOnly'] !== false || v['posted'] !== true :
      !(v['nativeReturnOnly'] === true && v['posted'] !== true || v['nativeInvoicePosting'] === true && v['nativeReturnOnly'] === false && v['posted'] === false))
    throw new Error('Unsupported native invoice lifecycle');
  if (v['hasOpenItem'] !== posted || v['openItemCreated'] !== posted ||
      v['deliveryState'] !== 'NOT_REQUESTED' || v['issueStatus'] !== 'NOT_REQUESTED' || v['issued'] === true)
    throw new Error('Unsupported native invoice effects');
  return posted;
}
export function nativeSalesHistory(value: unknown, client: string, invoice: string, actor: string) {
  const raw = obj(value);
  const posted = validateEffects(raw);
  const s = decodeInvoiceLifecycle(value, client, invoice);
  if (s.makerId !== actor || !['DRAFT','SUBMITTED','RETURNED','POSTED'].includes(s.state) || s.posted !== posted ||
      (!posted && (s.openAmount !== null || s.dueDate !== null)) || s.manifest &&
        (s.manifest.sourceReceiptId !== null || s.manifest.sourceReceiptHash !== null || !hash(s.manifestHash)))
    throw new Error('Unsupported native sales history');
  return s;
}
export function nativePurchaseHistory(value: unknown, client: string) {
  if (!Array.isArray(value) || value.length > 100) throw new Error('Unsupported purchase history');
  const identity = new Set<string>();
  return value.map(raw => {
    const v = obj(raw);
    const posted = validateEffects(v);
    const { invoiceId, submissionId, voucherReference, supplierInvoiceReference, state, gross, currency, decision, decisionReason, makerId } = v;
    if (v['clientId'] !== undefined && v['clientId'] !== client || !guid(invoiceId) || !guid(submissionId) || !guid(makerId) ||
        !guid(v['supplierId']) || identity.has(submissionId) || !guid(v['journalId']) || typeof voucherReference !== 'string' || !voucherReference.trim() ||
        typeof supplierInvoiceReference !== 'string' || !supplierInvoiceReference.trim() ||
        typeof gross !== 'string' || !/^(?:0|[1-9]\d{0,12})\.\d{6}$/.test(gross) || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) ||
        (state === 'SUBMITTED' ? decision !== null || decisionReason !== null && decisionReason !== '' :
          state !== (posted ? 'POSTED' : 'RETURNED') || decision !== (posted ? 'APPROVE' : 'RETURN') ||
          typeof decisionReason !== 'string' || !decisionReason.trim())) throw new Error('Invalid retained purchase submission');
    identity.add(submissionId);
    return { invoiceId, submissionId, voucherReference, supplierInvoiceReference, state, gross, currency, decisionReason: String(decisionReason ?? '') };
  });
}
@Component({
  selector: 'audit-native-invoice-history', imports: [FormsModule, MatButtonModule],
  template: `<section aria-label="Native invoice history">
    <h4>Native invoice history</h4>
    <p>Read-only manual submissions and retained decisions. Where retained, shows native posting and open-item evidence only. Posted does not mean issued or settled. External invoices are excluded.</p>
    <label>My exact sales invoice ID <input [ngModel]="salesId" (ngModelChange)="salesId = $event; sales.set(null)" [disabled]="busy()" /></label>
    <button matButton type="button" [disabled]="busy()" (click)="readSales()">Read exact sales lifecycle</button>
    <button matButton type="button" [disabled]="busy()" (click)="readPurchase()">Read retained purchase submissions</button>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (sales(); as s) {
      <section aria-label="Exact retained sales lifecycle">
        <p>Sales state {{ s.state }} · current draft revision {{ s.draftRevision }}</p>
        @if (s.submissionId) { <p>Retained sales submission {{ s.submissionId }}</p> }
        @if (s.posted) { <p>Unissued native AR open item: {{ s.openAmount }} {{ s.currency }} · due {{ s.dueDate }}</p> }
        @if (s.decisionReason) { <p>Retained {{ s.posted ? 'approval' : 'return' }} reason: {{ s.decisionReason }}</p> }
        @if (s.sourceLines.length) {
          <table><caption>Retained sales source lines (latest submitted revision when present)</caption><thead><tr><th>Account</th><th>Description</th><th>Amount</th></tr></thead>
            <tbody>@for (row of s.sourceLines; track row.lineNumber) { <tr><td>{{ row.accountCode }}</td><td>{{ row.description }}</td><td>{{ row.amount }}</td></tr> }</tbody></table>
        }
      </section>
    }
    @if (purchases(); as list) {
      <p>Up to 100 scoped retained manual purchase submissions. An invoice can have multiple submissions.</p>
      <table><caption>Retained native purchase submissions</caption><thead><tr><th>Voucher</th><th>Submission ID</th><th>State</th><th>Gross</th><th>Decision reason</th></tr></thead>
        <tbody>@for (row of list; track row.submissionId) { <tr><td>{{ row.voucherReference }}</td><td>{{ row.submissionId }}</td><td>{{ row.state }} @if (row.state === 'POSTED') { · Native AP open item; not issued or paid }</td><td>{{ row.gross }} {{ row.currency }}</td><td>{{ row.decisionReason }}</td></tr> }</tbody></table>
      @if (!list.length) { <p>No supported retained purchase submissions in this scope.</p> }
    }
  </section>`,
})
export class NativeInvoiceHistory {
  readonly clientId = input.required<string>();
  readonly sales = signal<ReturnType<typeof nativeSalesHistory> | null>(null);
  readonly purchases = signal<ReturnType<typeof nativePurchaseHistory> | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  salesId = '';
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);
  private operation?: Subscription;
  private readonly context = effect(() => { this.clientId(); this.session.invalidation();
    untracked(() => { this.operation?.unsubscribe(); this.sales.set(null); this.purchases.set(null); this.salesId = ''; this.busy.set(false); this.error.set(''); });
  });
  constructor() { inject(DestroyRef).onDestroy(() => this.operation?.unsubscribe()); }
  private url(): string { return '/api/ui/accounting/clients/' + this.clientId(); }
  private retrieve(request: Observable<unknown>, consume: (value: unknown, actor: string) => void): void {
    const client = this.clientId(), epoch = this.session.invalidation(), actor = this.session.current()?.userId;
    if (!actor || this.busy()) return;
    this.busy.set(true); this.error.set('');
    const current = () => client === this.clientId() && actor === this.session.current()?.userId && epoch === this.session.invalidation();
    this.operation = request.pipe(timeout(15000)).subscribe({
      next: value => { if (!current()) return; this.busy.set(false); try { consume(value, actor); } catch { this.error.set('This retained invoice history could not be verified.'); } },
      error: failure => {
        if (!current()) return;
        this.busy.set(false); this.error.set('Native invoice history is unavailable in this scope.');
        if (failure.status === 401) this.session.clear();
      },
    });
  }
  readSales(): void {
    const id = this.salesId.trim();
    if (!guid(id) || this.busy()) return;
    this.sales.set(null);
    this.retrieve(this.http.get<unknown>(this.url() + '/sales-invoices/' + id + '/lifecycle'),
      (value, actor) => { if (this.salesId.trim() === id) this.sales.set(nativeSalesHistory(value, this.clientId(), id, actor)); });
  }
  readPurchase(): void {
    if (this.busy()) return;
    this.purchases.set(null);
    this.retrieve(this.http.get<unknown>(this.url() + '/purchase-invoices'), value => this.purchases.set(nativePurchaseHistory(value, this.clientId())));
  }
}
