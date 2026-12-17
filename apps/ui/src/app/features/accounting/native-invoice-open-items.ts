import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { forkJoin, Subscription, timeout } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';

export interface NativeOpenItemSetup { periodId: string; start: string; end: string; currency: string; periodCode: string; canRead: true }
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid native open item');
  return v as Record<string, unknown>;
};
const guid = (v: unknown): v is string => typeof v === 'string' && guidPattern.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !v.startsWith('0000') &&
  !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v + 'T');
const effective = 'CURRENT_APPROVED_NATIVE_LINKED_ALLOCATIONS_ON_VISIBLE_PRINCIPALS';
const nat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
function micros(v: unknown): bigint {
  if (typeof v !== 'string' || !/^-?(?:0|[1-9]\d{0,28})(?:\.\d{1,6})?$/.test(v)) throw new Error('Invalid exact amount');
  const [whole, fraction = ''] = v.replace(/^-/, '').split('.');
  return (v.startsWith('-') ? -1n : 1n) * (BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0')));
}
export function decodeNativeOpenItemSetup(value: unknown, currency: unknown): NativeOpenItemSetup {
  const s = obj(value);
  if (s['canRead'] !== true || !guid(s['periodId']) || !date(s['start']) || !date(s['end']) || s['start'] > s['end'] ||
      !text(s['periodCode']) || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || s['currency'] !== currency)
    throw new Error('Invalid native open item scope');
  return value as NativeOpenItemSetup;
}
export function decodeNativeOpenBalances(value: unknown, s: NativeOpenItemSetup, cutoff: string) {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('Unsupported native open principal roster');
  const seen = new Set<string>();
  const combined = value.some(item => obj(item)['nativeInvoiceAndCreditOnly'] === true);
  const allocated = value.some(item => obj(item)['nativeLinkedAllocationOnly'] === true);
  const rows = value.map(item => {
    const row = obj(item);
    const { kind, openItemId, sourceDocumentId, counterpartyId, counterpartyName, currency, originalAmount, appliedAmount, openAmount, dueDate, asOfDate, status } = row;
    const credit = kind === 'SALES_CREDIT' || kind === 'PURCHASE_CREDIT';
    if (combined ? row['nativeInvoiceOnly'] !== false || row['nativeInvoiceAndCreditOnly'] !== true :
        row['nativeInvoiceOnly'] !== true || row['nativeInvoiceAndCreditOnly'] === true) throw new Error('Mixed native open item basis');
    if ((allocated ? row['nativeLinkedAllocationOnly'] !== true || row['allocationBasis'] !== effective : row['allocationBasis'] !== undefined) ||
        (credit && allocated && !guid(row['originalOpenItemId']))) throw new Error('Unsupported allocation balance basis');
    if ((!credit && kind !== 'SALES_INVOICE' && kind !== 'PURCHASE_INVOICE') || (credit && !combined) ||
        !guid(openItemId) || seen.has(openItemId) || !guid(sourceDocumentId) || !guid(counterpartyId) || !text(counterpartyName) ||
        currency !== s.currency || asOfDate !== cutoff ||
        (credit ? dueDate !== null : !date(dueDate)) ||
        status !== (micros(openAmount) === 0n && allocated ? 'CREDITED' : date(dueDate) && dueDate < cutoff ? 'OVERDUE' :
          allocated && micros(appliedAmount) > 0n ? 'PARTIAL' : 'OUTSTANDING') ||
        typeof originalAmount !== 'string' || typeof openAmount !== 'string' ||
        (combined && [originalAmount, appliedAmount, openAmount].some(amount => typeof amount !== 'string' || !/^\d+\.\d{6}$/.test(amount))) ||
        micros(originalAmount) <= 0n || micros(appliedAmount) < 0n || micros(openAmount) < 0n ||
        (!allocated && micros(appliedAmount) !== 0n) || micros(openAmount) + micros(appliedAmount) !== micros(originalAmount))
      throw new Error('Unexpected nonprincipal or settled open item');
    seen.add(openItemId);
    return { kind, openItemId, sourceDocumentId, counterpartyName, originalAmount, openAmount, appliedAmount: String(appliedAmount), dueDate, status, credit, allocated };
  });
  if (combined && !rows.some(row => row.credit)) throw new Error('Combined basis requires retained credits');
  return rows;
}
export function decodeNativeOpenReconciliation(value: unknown, clientId: string, s: NativeOpenItemSetup, cutoff: string) {
  const o = obj(value);
  const combined = o['nativeInvoiceAndCreditOnly'] === true;
  const allocated = o['nativeLinkedAllocationOnly'] === true;
  if ((combined ? o['nativeInvoiceOnly'] !== false : o['nativeInvoiceOnly'] !== true) || o['clientId'] !== clientId || o['periodId'] !== s.periodId || o['currency'] !== s.currency || o['periodCode'] !== s.periodCode ||
      o['asOfDate'] !== cutoff || o['ledgerBasis'] !== 'POSTED_NATIVE_CLIENT_JOURNALS_TO_AS_OF_DATE' ||
      o['allocationBasis'] !== (allocated && combined ? effective : 'NO_SETTLEMENTS_SUPPORTED') || allocated && !combined ||
      !['NO_APPROVED_OPENING','AGGREGATE_OPENING_DETAIL_NOT_INCLUDED'].includes(String(o['openingDetailStatus'])) ||
      !nat(o['unlinkedOpenItemCount']) || !Array.isArray(o['accounts']) || o['accounts'].length > 1000 ||
      typeof o['reconciled'] !== 'boolean') throw new Error('Unsupported native control reconciliation');
  const seen = new Set<string>();
  const accounts = o['accounts'].map(value => {
    const { role, accountId, accountCode, accountName, ledgerBalance, openItemBalance, difference, openItemCount, status } = obj(value);
    if ((role !== 'AR' && role !== 'AP') || !guid(accountId) || seen.has(role + accountId) || !text(accountCode) || !text(accountName) ||
        typeof ledgerBalance !== 'string' || typeof openItemBalance !== 'string' || typeof difference !== 'string' || !nat(openItemCount) ||
        (!combined && micros(openItemBalance) < 0n) || micros(ledgerBalance) - micros(openItemBalance) !== micros(difference) ||
        status !== (micros(difference) === 0n ? 'RECONCILED' : 'UNRECONCILED')) throw new Error('Invalid native control balance');
    seen.add(role + accountId);
    return { role, accountId, accountCode, accountName, ledgerBalance, openItemBalance, difference, openItemCount, status };
  });
  if (o['reconciled'] !== (o['unlinkedOpenItemCount'] === 0 && accounts.every(a => a.status === 'RECONCILED'))) throw new Error('Invalid reconciliation conclusion');
  return { accounts, combined, allocated, reconciled: o['reconciled'], opening: o['openingDetailStatus'], unlinked: o['unlinkedOpenItemCount'] };
}
@Component({
  selector: 'audit-native-invoice-open-items', imports: [FormsModule, MatButtonModule],
  template: `<section aria-label="Native invoice open balances">
    <h4>Native invoice open principals and control reconciliation</h4>
    <p>{{ setup().periodCode }} · {{ setup().currency }}. Posted invoices and linked credits, including current approved applications to their original invoices. No cash settlement or payment is made here. Aggregate non-control opening balances are not individual AR/AP items.</p>
    <label>Native balances as of <input type="date" [min]="setup().start" [max]="setup().end" [ngModel]="asOf" (ngModelChange)="asOf = $event; clear()" [disabled]="busy()" /></label>
    <button matButton type="button" [disabled]="busy() || !validDate()" (click)="load()">Read native invoice balances and reconciliation</button>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (reconciliation()?.allocated) { <p>Current approved linked allocations on both visible principals are included. The date selects visible principals, not a historical decision-date snapshot.</p> }
    @if (balances(); as rows) {
      <table><caption>Retained native invoice open principals</caption><thead><tr><th>Kind</th><th>Counterparty</th><th>Open principal</th><th>Due</th></tr></thead><tbody>
        @for (row of rows; track row.openItemId) {
          @if (!row.credit) { <tr><td>{{ row.kind }}</td><td>{{ row.counterpartyName }}</td><td>{{ row.openAmount }} @if (row.allocated) { · applied {{ row.appliedAmount }} }</td><td>{{ row.dueDate }}</td></tr> }
        }
      </tbody></table>
      @if (reconciliation()?.combined) {
        <table><caption>Retained unapplied native credits</caption><thead><tr><th>Kind</th><th>Counterparty</th><th>Credit note ID</th><th>Open credit</th></tr></thead><tbody>
          @for (row of rows; track row.openItemId) {
            @if (row.credit) { <tr><td>{{ row.kind }}</td><td>{{ row.counterpartyName }}</td><td>{{ row.sourceDocumentId }}</td><td>{{ row.openAmount }} @if (row.allocated) { · applied {{ row.appliedAmount }} }</td></tr> }
          }
        </tbody></table>
      }
    }
    @if (reconciliation(); as r) {
      @if (r.combined) { <p>Reconciliation nets the open credits against the open invoices. Original principals remain unchanged.</p> }
      <p>{{ r.reconciled ? 'Reconciled on this no-settlement basis' : 'Not reconciled on this no-settlement basis' }}</p>
      @if (r.opening === 'AGGREGATE_OPENING_DETAIL_NOT_INCLUDED') { <p>Aggregate opening amounts do not supply item-level AR/AP opening detail.</p> }
      <table><caption>Native AR/AP control reconciliation</caption><thead><tr><th>Role</th><th>Account</th><th>Ledger control</th><th>{{ r.combined ? 'Net retained amount' : 'Retained principals' }}</th><th>Difference</th><th>{{ r.combined ? 'Invoices and credits' : 'Items' }}</th></tr></thead><tbody>
        @for (row of r.accounts; track row.role + ':' + row.accountId) { <tr><td>{{ row.role }}</td><td>{{ row.accountCode }} · {{ row.accountName }}</td><td>{{ row.ledgerBalance }}</td><td>{{ row.openItemBalance }}</td><td>{{ row.difference }}</td><td>{{ row.openItemCount }}</td></tr> }
      </tbody></table>
    }
  </section>`,
})
export class NativeInvoiceOpenItems {
  readonly clientId = input.required<string>();
  readonly setup = input.required<NativeOpenItemSetup>();
  readonly busy = signal(false);
  readonly error = signal('');
  readonly balances = signal<ReturnType<typeof decodeNativeOpenBalances> | null>(null);
  readonly reconciliation = signal<ReturnType<typeof decodeNativeOpenReconciliation> | null>(null);
  asOf = '';
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);
  private operation?: Subscription;
  private readonly context = effect(() => {
    this.clientId(); this.setup(); this.session.invalidation();
    untracked(() => { this.operation?.unsubscribe(); this.busy.set(false); this.asOf = ''; this.clear(); });
  });
  constructor() { inject(DestroyRef).onDestroy(() => this.operation?.unsubscribe()); }
  clear(): void { this.balances.set(null); this.reconciliation.set(null); this.error.set(''); }
  validDate(): boolean { return date(this.asOf) && this.asOf >= this.setup().start && this.asOf <= this.setup().end; }
  load(): void {
    const cutoff = this.asOf, setup = this.setup(), client = this.clientId(), epoch = this.session.invalidation();
    if (this.busy() || !this.validDate() || !setup.canRead || !this.session.current()) return;
    const current = () => cutoff === this.asOf && setup === this.setup() && client === this.clientId() && epoch === this.session.invalidation();
    this.clear(); this.busy.set(true);
    const base = '/api/ui/accounting/clients/' + client, params = { asOf: cutoff, periodId: setup.periodId };
    this.operation = forkJoin([
      this.http.get<unknown>(base + '/open-item-balances', { params }).pipe(timeout(15000)),
      this.http.get<unknown>(base + '/open-item-control-reconciliation', { params }).pipe(timeout(15000)),
    ]).subscribe({
      next: ([balances, recon]) => {
        if (!current()) return;
        this.busy.set(false);
        try {
          const rows = decodeNativeOpenBalances(balances, setup, cutoff);
          const report = decodeNativeOpenReconciliation(recon, client, setup, cutoff);
          if (report.combined !== rows.some(row => row.credit) || report.allocated !== rows.some(row => row.allocated)) throw new Error('Date-scoped balances and reconciliation disagree');
          if (report.combined) for (const role of ['AR', 'AP']) {
            const related = rows.filter(row => row.kind.startsWith(role === 'AR' ? 'SALES_' : 'PURCHASE_'));
            const accounts = report.accounts.filter(account => account.role === role);
            const net = related.reduce((total, row) => total + micros(row.openAmount) * (row.credit ? -1n : 1n), 0n);
            if (accounts.reduce((total, account) => total + micros(account.openItemBalance), 0n) !== net ||
                accounts.reduce((count, account) => count + account.openItemCount, 0) !== related.length)
              throw new Error('Native credit and principal totals are inconsistent');
          }
          this.balances.set(rows); this.reconciliation.set(report);
        } catch { this.error.set('The scoped balances and reconciliation could not be verified.'); }
      },
      error: failure => {
        if (!current()) return;
        this.busy.set(false); this.error.set('Native balances are unavailable for this exact period and date.');
        if (failure.status === 401) this.session.clear();
      },
    });
  }
}
