import { NativeInvoiceReview, type NativeInvoiceReviewSetup } from './native-invoice-review';
import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { type Observable, Subscription, timeout } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';
import { decodeCounterparties } from './counterparties-contract';
import { decodeSalesDraft } from './sales-invoice-drafts';
import { decodePurchaseDraft, decodePurchaseDraftPage } from './purchase-invoice-workflow';

export interface NativeInvoiceSetup {
  period: { id: string; code: string; start: string; end: string; basis: string; currency: string; status: 'DRAFT'; revision: '1' };
  canCreate: boolean;
}
type Mode = 'sales' | 'purchase';
const line = () => ({ accountCode: '', description: '', quantity: '', unitPrice: '', discount: '0' });
const record = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid native invoice response');
  return v as Record<string, unknown>;
};
const guid = (v: unknown): v is string => typeof v === 'string' && guidPattern.test(v) && !/^0{8}-(?:0{4}-){3}0{12}$/.test(v);
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
  !v.startsWith('0000') && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v + 'T');
export const exactNativeInvoiceAmount = (v: string): boolean => /^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/.test(v);
const positiveInvoiceRevision = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
export function nativeInvoiceRevision(value: unknown, previous: unknown): boolean {
  return positiveInvoiceRevision(value) && (value === '1' ? previous === null || previous === undefined : guid(previous));
}
export function decodeInvoiceSetup(value: unknown, currency: unknown): NativeInvoiceSetup {
  const s = record(value), p = record(s['period']);
  if (typeof s['canCreate'] !== 'boolean' || !guid(p['id']) || !date(p['start']) || !date(p['end']) || p['start'] > p['end'] ||
      typeof p['code'] !== 'string' || !p['code'].trim() || typeof p['basis'] !== 'string' || !p['basis'].trim() ||
      p['currency'] !== currency || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) ||
      p['status'] !== 'DRAFT' || p['revision'] !== '1') throw new Error('Invalid native invoice setup');
  return value as NativeInvoiceSetup;
}
const exactPolicy = (currency: string) => ({ currency, decimalPlaces: 2, midpointRule: 'TO_EVEN', residualTreatment: 'REJECT',
  maximumResidualMinorUnits: 0, roundingAccountCode: '' });
interface PendingInvoice { expectedRevision: string; invoiceId: string | null; previousRevisionId: string | null; mode: Mode; commandId: string; actor: string; partyId: string; reference: string }
interface SavedInvoice { canSubmit: boolean; periodId: string; revision: string; revisionId: string; canRevise: boolean; sourceReference: string; evidence: string;
  documentDate: string; accountingDate: string; supplyDate: string; dueDate: string; receiptDate: string; stated: string; id: string; command: string; partyId: string; reference: string; gross: string; currency: string;
  lines: { accountCode: string; description: string; quantity: string; unitPrice: string; discount: string; net: string }[] }
@Component({
  selector: 'audit-native-invoice-drafts', imports: [FormsModule, MatButtonModule, NativeInvoiceReview],
  template: `<section aria-label="Native manual invoice drafts">
    <h3>Native manual invoice drafts</h3>
    <p>{{ setup().period.code }} · {{ setup().period.currency }}. Preparation only. No tax, AR/AP balances, submission, issuing, sending or posting. The evidence reference is staff-entered text, not a verified upload.</p>
    <p>Currency precision: two decimal places, midpoint to even, residuals rejected.</p>
    <label>Invoice draft type <select [ngModel]="mode()" (ngModelChange)="changeMode($event)" [disabled]="busy() || !!pending()"><option value="sales">Sales</option><option value="purchase">Purchase</option></select></label>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (pending(); as request) {
      <p>Unconfirmed or pending request {{ request.commandId }}. Recovery is read only; this draft will not automatically be sent again.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Recover exact native invoice draft</button>
    }
    @if (setup().canCreate) {
      <button matButton type="button" [disabled]="busy() || !!pending()" (click)="loadParties()">Load eligible invoice parties</button>
      @if (parties(); as choices) {
        <form #form="ngForm" (ngSubmit)="form.valid && save()"><fieldset [disabled]="busy() || !!pending()">
          <label>Invoice party <select name="party" [(ngModel)]="partyId" (ngModelChange)="reviewed.set(false)" required>
            <option value="">Choose an eligible party</option>@for (item of choices.counterparties; track item.id) { <option [value]="item.id">{{ item.displayName }}</option> }
          </select></label>
          <label>Draft reference <input name="reference" [readOnly]="!!revisionBasis()" [(ngModel)]="reference" (ngModelChange)="reviewed.set(false)" maxlength="100" required /></label>
          <label>Invoice source reference <input name="source" [(ngModel)]="sourceReference" (ngModelChange)="reviewed.set(false)" maxlength="200" [required]="mode() === 'purchase'" /></label>
          @if (mode() === 'purchase') { <label>Invoice receipt date <input name="receipt" type="date" [(ngModel)]="receiptDate" (ngModelChange)="reviewed.set(false)" required /></label> }
          <label>Invoice document date <input name="document" type="date" [(ngModel)]="documentDate" (ngModelChange)="reviewed.set(false)" required /></label>
          <label>Invoice accounting date <input name="accounting" type="date" [(ngModel)]="accountingDate" (ngModelChange)="reviewed.set(false)" required /></label>
          <label>Invoice supply date <input name="supply" type="date" [(ngModel)]="supplyDate" (ngModelChange)="reviewed.set(false)" required /></label>
          <label>Invoice due date <input name="due" type="date" [(ngModel)]="dueDate" (ngModelChange)="reviewed.set(false)" required /></label>
          <label>Invoice evidence reference <input name="evidence" [required]="mode() === 'purchase'" [(ngModel)]="evidence" (ngModelChange)="reviewed.set(false)" maxlength="2000" /></label>
          @for (row of lines(); track row) {
            <fieldset><legend>Invoice line {{ $index + 1 }}</legend>
              <label>Approved invoice account code <input [name]="'account' + $index" [(ngModel)]="row.accountCode" (ngModelChange)="reviewed.set(false)" maxlength="100" required /></label>
              <label>Invoice line description <input [name]="'description' + $index" [(ngModel)]="row.description" (ngModelChange)="reviewed.set(false)" maxlength="1000" required /></label>
              <label>Invoice quantity <input [name]="'quantity' + $index" [(ngModel)]="row.quantity" (ngModelChange)="reviewed.set(false)" inputmode="decimal" required /></label>
              <label>Invoice unit price <input [name]="'price' + $index" [(ngModel)]="row.unitPrice" (ngModelChange)="reviewed.set(false)" inputmode="decimal" required /></label>
              <label>Invoice discount <input [name]="'discount' + $index" [(ngModel)]="row.discount" (ngModelChange)="reviewed.set(false)" inputmode="decimal" required /></label>
              <button matButton type="button" [disabled]="lines().length <= 1" (click)="remove($index)">Remove invoice line {{ $index + 1 }}</button>
            </fieldset>
          }
          <button matButton type="button" [disabled]="lines().length >= 99" (click)="add()">Add invoice line</button>
          @if (mode() === 'purchase') { <label>Stated purchase total (net equals gross) <input name="total" [(ngModel)]="stated" (ngModelChange)="reviewed.set(false)" required /></label> }
          <label><input name="review" type="checkbox" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" /> I reviewed the exact party, dates, account codes and draft amounts.</label>
          <button matButton type="submit" [disabled]="form.invalid || !reviewed() || !valid()">{{ revisionBasis() ? 'Save native invoice revision' : 'Save native invoice draft' }}</button>
        </fieldset></form>
      }
    }
    @if (mode() === 'purchase') {
      <button matButton type="button" [disabled]="busy() || !!pending()" (click)="purchases(0)">List my purchase drafts</button>
      @if (page(); as list) {
        @for (row of list.rows; track row.invoiceId) { <button matButton type="button" [disabled]="busy() || !!pending()" (click)="open(row.invoiceId)">{{ row.voucherReference }}</button> }
        <button matButton type="button" [disabled]="busy() || !!pending() || list.page === 0" (click)="purchases(list.page - 1)">Previous purchase drafts</button>
        <button matButton type="button" [disabled]="busy() || !!pending() || !list.hasMore" (click)="purchases(list.page + 1)">Next purchase drafts</button>
      }
    }
    <label>Saved invoice draft ID <input [(ngModel)]="openId" /></label>
    @if (mode() === 'sales') { <label>Saved sales revision (optional) <input [(ngModel)]="salesRevision" maxlength="19" /></label> }
    <button matButton type="button" [disabled]="busy() || !!pending()" (click)="open(openId, mode() === 'sales' ? salesRevision.trim() : '')">Open my exact invoice draft</button>
    @if (saved(); as d) {
      <h4>Retained {{ mode() }} draft {{ d.reference }}</h4><p>{{ d.id }} · DRAFT · revision {{ d.revision }} · {{ d.gross }} {{ d.currency }}</p>
      @if (reviewSetup(); as review) {
        @if (review.canSubmit && d.canSubmit && !revisionBasis() && !pending()) {
          <audit-native-invoice-review [clientId]="clientId()" [setup]="review" [makerDraft]="d" [initialMode]="mode()" />
        }
      }
      @if (d.canRevise && setup().canCreate && !revisionBasis()) {
        <button matButton type="button" [disabled]="busy() || !!pending()" (click)="beginRevision()">Revise exact retained draft</button>
      }
      @if (revisionBasis()) { <button matButton type="button" [disabled]="busy() || !!pending()" (click)="cancelRevision()">Cancel invoice revision</button> }
      <table><caption>Retained invoice preparation lines</caption><thead><tr><th>Account</th><th>Description</th><th>Quantity</th><th>Unit price</th><th>Discount</th><th>Net</th></tr></thead>
      <tbody>@for (row of d.lines; track row) { <tr><td>{{ row.accountCode }}</td><td>{{ row.description }}</td><td>{{ row.quantity }}</td><td>{{ row.unitPrice }}</td><td>{{ row.discount }}</td><td>{{ row.net }}</td></tr> }</tbody></table>
    }
  </section>`,
})
export class NativeInvoiceDrafts {
  readonly clientId = input.required<string>();
  readonly setup = input.required<NativeInvoiceSetup>();
  readonly reviewSetup = input<NativeInvoiceReviewSetup | null>(null);
  readonly mode = signal<Mode>('sales');
  readonly parties = signal<ReturnType<typeof decodeCounterparties> | null>(null);
  readonly pending = signal<PendingInvoice | null>(null);
  readonly revisionBasis = signal<SavedInvoice | null>(null);
  readonly saved = signal<SavedInvoice | null>(null);
  readonly page = signal<ReturnType<typeof decodePurchaseDraftPage> | null>(null);
  readonly lines = signal([line()]);
  readonly busy = signal(false);
  readonly reviewed = signal(false);
  readonly error = signal('');
  partyId = ''; reference = ''; sourceReference = ''; receiptDate = ''; documentDate = ''; accountingDate = ''; supplyDate = ''; dueDate = '';
  evidence = ''; stated = ''; openId = ''; salesRevision = '';
  private operation?: Subscription;
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);
  private readonly scope = effect(() => {
    this.clientId(); this.setup(); this.session.invalidation();
    untracked(() => { this.operation?.unsubscribe(); this.pending.set(null); this.mode.set('sales'); this.clear(); });
  });
  constructor() { inject(DestroyRef).onDestroy(() => this.operation?.unsubscribe()); }
  private clear(): void {
    this.saved.set(null); this.revisionBasis.set(null); this.page.set(null); this.parties.set(null); this.reviewed.set(false); this.error.set(''); this.busy.set(false);
    this.partyId = this.reference = this.sourceReference = this.receiptDate = this.documentDate = this.accountingDate = this.supplyDate =
      this.dueDate = this.evidence = this.stated = this.openId = this.salesRevision = ''; this.lines.set([line()]);
  }
  changeMode(mode: unknown): void { if (!this.busy() && !this.pending() && (mode === 'sales' || mode === 'purchase')) { this.mode.set(mode); this.clear(); } }
  add(): void { if (this.lines().length < 99) this.lines.update(rows => [...rows, line()]); this.reviewed.set(false); }
  remove(i: number): void { if (this.lines().length > 1) this.lines.update(rows => rows.filter((_, n) => n !== i)); this.reviewed.set(false); }
  private base(): string { return '/api/ui/accounting/clients/' + this.clientId(); }
  private route(): string { return this.base() + '/' + this.mode() + '-invoice-drafts'; }
  private run(request: Observable<unknown>, receive: (v: unknown) => void): void {
    if (this.busy() || !this.session.current()) return;
    const generation = this.session.invalidation(), scope = this.setup(), client = this.clientId(), mode = this.mode();
    this.busy.set(true); this.error.set('');
    const current = () => generation === this.session.invalidation() && scope === this.setup() && client === this.clientId() && mode === this.mode();
    this.operation = request.pipe(timeout(15000)).subscribe({
      next: data => {
        if (!current()) return;
        this.busy.set(false);
        try { receive(data); } catch { this.error.set('The response could not be bound to the exact native invoice or party.'); }
      },
      error: failure => {
        if (!current()) return;
        this.busy.set(false); this.error.set(this.pending() ? 'Invoice draft outcome unconfirmed. Recover without resending.' : 'Native invoice data is unavailable.');
        if (failure.status === 401) this.session.clear();
      },
    });
  }
  beginRevision(): void {
    const saved = this.saved();
    if (!saved?.canRevise || this.busy() || this.pending() || !this.setup().canCreate) return;
    this.revisionBasis.set(saved); this.reviewed.set(false);
    this.reference = saved.reference; this.sourceReference = saved.sourceReference; this.partyId = saved.partyId;
    this.documentDate = saved.documentDate; this.accountingDate = saved.accountingDate; this.supplyDate = saved.supplyDate;
    this.dueDate = saved.dueDate; this.receiptDate = saved.receiptDate; this.evidence = saved.evidence; this.stated = saved.stated;
    this.lines.set(saved.lines.map(({ accountCode, description, quantity, unitPrice, discount }) => ({ accountCode, description, quantity, unitPrice, discount })));
    if (!this.parties()?.counterparties.some(item => item.id === saved.partyId)) this.loadParties();
  }
  cancelRevision(): void {
    if (this.busy() || this.pending()) return;
    this.revisionBasis.set(null); this.partyId = this.reference = this.sourceReference = this.receiptDate = this.documentDate =
      this.accountingDate = this.supplyDate = this.dueDate = this.evidence = this.stated = ''; this.lines.set([line()]); this.reviewed.set(false);
  }
  loadParties(): void {
    if (this.busy() || !this.setup().canCreate || this.pending()) return;
    const role = this.mode() === 'sales' ? 'CUSTOMER' : 'SUPPLIER';
    this.parties.set(null); this.partyId = ''; this.reviewed.set(false);
    this.run(this.http.get<unknown>(this.base() + '/counterparties', { params: { role, page: '0', pageSize: '25' } }), value => {
      const p = decodeCounterparties(value, this.clientId(), role, 0, true);
      if (!p.bookkeepingActive || p.canManage !== true) throw new Error('Missing current authority');
      this.parties.set(p);
      const head = this.revisionBasis();
      if (head && p.counterparties.some(item => item.id === head.partyId)) this.partyId = head.partyId;
    });
  }
  valid(): boolean {
    const p = this.setup().period;
    return this.setup().canCreate && !!this.parties()?.counterparties.some(v => v.id === this.partyId) && !!this.reference.trim() &&
      [this.documentDate, this.accountingDate, this.supplyDate, this.dueDate].every(date) &&
      this.dueDate >= this.documentDate && this.accountingDate >= p.start && this.accountingDate <= p.end &&
      (this.mode() !== 'purchase' || !!this.sourceReference.trim() && !!this.evidence.trim() &&
        date(this.receiptDate) && this.receiptDate >= this.documentDate && /^\d{1,13}\.\d{2}$/.test(this.stated)) &&
      this.lines().every(l => !!l.accountCode.trim() && !!l.description.trim() &&
        [l.quantity,l.unitPrice,l.discount].every(exactNativeInvoiceAmount) && !/^0(?:\.0+)?$/.test(l.quantity));
  }
  save(): void {
    const actor = this.session.current()?.userId;
    if (!actor || this.busy() || this.pending() || !this.reviewed() || !this.valid()) return;
    const mode = this.mode(), commandId = crypto.randomUUID(), p = this.setup().period;
    const head = this.revisionBasis();
    if (head && (!head.canRevise || this.saved() !== head || head.reference !== this.reference.trim() ||
        (mode === 'purchase' && !Number.isSafeInteger(Number(head.revision))))) return;
    const pending = { mode, commandId, actor, partyId: this.partyId, reference: this.reference.trim(),
      expectedRevision: head?.revision ?? '0', invoiceId: head?.id ?? null, previousRevisionId: head?.revisionId ?? null };
    this.pending.set(pending); this.reviewed.set(false);
    const lines = this.lines().map(l => ({ ...l, accountCode: l.accountCode.trim(), description: l.description.trim() }));
    const base = { commandId, invoiceId: pending.invoiceId, periodId: p.id, documentDate: this.documentDate, accountingDate: this.accountingDate,
      supplyDate: this.supplyDate, dueDate: this.dueDate, currency: p.currency, policy: exactPolicy(p.currency), evidenceReference: this.evidence.trim(), reviewed: true };
    const body = mode === 'sales' ? { ...base, expectedRevision: pending.expectedRevision, customerId: this.partyId, draftReference: pending.reference, sourceReference: this.sourceReference.trim(), lines } :
      { ...base, expectedRevision: Number(pending.expectedRevision), supplierId: this.partyId, voucherReference: pending.reference, supplierInvoiceReference: this.sourceReference.trim(),
        receiptDate: this.receiptDate, lines: lines.map(l => ({ ...l, taxTreatment: 'NONE', taxes: [] })),
        statedNet: this.stated, statedTax: '0.00', statedGross: this.stated, sourceReceiptId: null };
    this.run(this.http.post<unknown>(this.route(), body), value => this.retain(value, undefined, pending));
  }
  private retain(value: unknown, invoiceId?: string, pending?: PendingInvoice, historical?: string): void {
    const v = record(value), client = this.clientId(), p = this.setup().period;
    if (v['nativeDraftOnly'] !== true || !guid(v['commandId']) || !nativeInvoiceRevision(v['revision'], v['previousRevisionId']) || v['periodId'] !== p.id ||
        v['createdByUserId'] !== this.session.current()?.userId) throw new Error('Unsupported or foreign invoice');
    const d = this.mode() === 'sales' ? decodeSalesDraft(value, client, invoiceId) : decodePurchaseDraft(value, client, invoiceId);
    if (historical && d.revision !== historical) throw new Error('Incorrect retained historical revision');
    const s = d.snapshot, policy = exactPolicy(p.currency);
    if (s.currency !== p.currency || Object.entries(policy).some(([k, expected]) =>
        (s.policy as unknown as Record<string, unknown>)[k] !== expected)) throw new Error('Invoice policy mismatch');
    let party: string, ref: string, sourceReference: string, receiptDate = '', stated = '';
    if ('customer' in s) { party = s.customer.id; ref = s.draftReference; sourceReference = s.sourceReference; }
    else {
      if (s.sourceReceiptId !== null || s.sourceReceiptHash !== null || !/^0(?:\.0+)?$/.test(s.tax) ||
          s.net !== s.gross || !/^0(?:\.0+)?$/.test(s.statedTax) || s.statedNet !== s.statedGross ||
          s.lines.some(l => !/^0(?:\.0+)?$/.test(l.tax))) throw new Error('Unsupported purchase draft');
      party = s.supplierId; ref = s.voucherReference; sourceReference = s.supplierInvoiceReference; receiptDate = s.receiptDate; stated = s.statedGross.replace(/^(\d+\.\d{2})0{1,4}$/, '$1');
    }
    if (pending && (pending.actor !== v['createdByUserId'] || pending.commandId !== v['commandId'] ||
        pending.mode !== this.mode() || pending.partyId !== party || pending.reference !== ref ||
        pending.invoiceId !== null && d.invoiceId !== pending.invoiceId || BigInt(d.revision) !== BigInt(pending.expectedRevision) + 1n ||
        (v['previousRevisionId'] ?? null) !== pending.previousRevisionId)) throw new Error('Draft request identity mismatch');
    this.saved.set({ canSubmit: !historical && v['canSubmit'] === true, periodId: d.periodId, id: d.invoiceId, revisionId: d.id, revision: d.revision, canRevise: !historical && v['canRevise'] === true,
      command: v['commandId'], partyId: party, reference: ref, gross: s.gross, currency: s.currency, lines: s.lines,
      sourceReference, receiptDate, stated, evidence: s.evidenceReference, documentDate: s.documentDate, accountingDate: s.accountingDate,
      supplyDate: s.supplyDate, dueDate: s.dueDate });
    this.revisionBasis.set(null);
    this.openId = d.invoiceId; this.pending.set(null);
  }
  open(id: string, revision = ''): void {
    if (!guid(id) || this.busy() || this.pending() || this.revisionBasis() ||
        revision && (this.mode() !== 'sales' || !positiveInvoiceRevision(revision))) return;
    this.saved.set(null);
    this.run(this.http.get<unknown>(this.route() + '/' + id, revision ? { params: { revision } } : {}), value => this.retain(value, id, undefined, revision));
  }
  recover(): void {
    const request = this.pending();
    if (!request || request.actor !== this.session.current()?.userId || request.mode !== this.mode() || this.busy()) return;
    if (request.mode === 'sales') this.run(this.http.get<unknown>(this.base() + '/sales-invoice-draft-requests/' + request.commandId),
      value => this.retain(value, undefined, request));
    else this.purchases(0, request);
  }
  purchases(page: number, pending?: PendingInvoice): void {
    if (this.mode() !== 'purchase' || this.busy() || this.pending() && !pending || !Number.isSafeInteger(page) || page < 0) return;
    const params = { page: String(page), pageSize: '25' };
    this.run(this.http.get<unknown>(this.route(), { params }), value => {
      const v = record(value), result = decodePurchaseDraftPage(value, this.clientId(), page);
      if (v['nativeDraftOnly'] !== true || result.rows.some(r => r.state !== 'DRAFT' || !positiveInvoiceRevision(r.revision) ||
          r.periodId !== this.setup().period.id || r.makerId !== this.session.current()?.userId || !guid(record(r)['commandId'])))
        throw new Error('Invalid native purchase list');
      this.page.set(result);
      if (pending) {
        const exact = result.rows.find(r => record(r)['commandId'] === pending.commandId && r.makerId === pending.actor &&
          r.supplierId === pending.partyId && r.voucherReference === pending.reference &&
          (pending.invoiceId === null || r.invoiceId === pending.invoiceId) && BigInt(r.revision) === BigInt(pending.expectedRevision) + 1n);
        if (exact) this.run(this.http.get<unknown>(this.route() + '/' + exact.invoiceId), body => this.retain(body, exact.invoiceId, pending));
        else this.error.set('No exact request appears on the current purchase page. Do not resend an unconfirmed command.');
      }
    });
  }
}
