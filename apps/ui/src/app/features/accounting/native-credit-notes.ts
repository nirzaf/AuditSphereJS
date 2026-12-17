import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { creditHistory, CreditLine, CreditPending, CreditPreview, creditReceipt, CreditSetup, decodeCreditPreview,
  nonblank, object, Origin, purchaseOrigins, saleOrigin, Side, units, uuid } from './native-credit-contracts';

@Component({
  selector: 'audit-native-credit-notes', imports: [FormsModule, MatButtonModule],
  template: `<section class="panel" aria-label="Native credit notes">
    <h4>Native credit notes</h4>
    <p>Linked corrections only for approved native untaxed invoices. These credits may be submitted or returned for correction. @if (setup().canApprove) { An independent approved credit may be posted to the native ledger only. No issue, refund, settlement or payment is made. }
      @else { No issuing, posting or payment is available in this scope. }</p>
    @if (message()) { <p role="status">{{ message() }}</p> }
    @if (pending()) {
      <div role="alert">The result is unconfirmed. No command is automatically resent.</div>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Look up exact credit receipt</button>
    }
    @if (retainedSubmission()) { <p>Retained credit submission <code>{{ retainedSubmission() }}</code></p> }
    @if (lastApproval()) {
      <button matButton type="button" [disabled]="busy() || !!pending()" (click)="readHistory()">Verify posted native credit in retained history</button>
    }
    <label>Credit note type
      <select [ngModel]="side()" (ngModelChange)="chooseSide($event)" [disabled]="busy() || !!pending()">
        @if (setup().canSubmitSales || setup().canReturnSales) { <option value="sales">Sales</option> }
        @if (setup().canSubmitPurchase || setup().canReturnPurchase) { <option value="purchase">Purchase</option> }
      </select>
    </label>
    @if (canSubmit()) {
      @if (side() === 'sales') {
        <label>Original sales invoice ID <input [ngModel]="salesInvoiceId" (ngModelChange)="salesInvoiceId = $event; clearOrigin()" [disabled]="busy() || !!pending()" /></label>
        <button matButton type="button" [disabled]="busy() || !!pending()" (click)="readOrigin()">Read exact original sales invoice</button>
      } @else {
        <button matButton type="button" [disabled]="busy() || !!pending()" (click)="readOrigin()">Read eligible native purchase invoices</button>
        @if (choices(); as origins) {
          <label>Original purchase invoice
            <select [ngModel]="origin()?.invoiceId ?? ''" (ngModelChange)="chooseOriginal($event)" [disabled]="busy() || !!pending()">
              <option value="">Select an exact posted original</option>
              @for (row of origins; track row.invoiceId) { <option [value]="row.invoiceId">{{ row.invoiceId }}</option> }
            </select>
          </label>
        }
      }
      @if (origin(); as original) {
        <section aria-label="Retained original credit basis">
          <p>Original invoice <code>{{ original.invoiceId }}</code> · original submission <code>{{ original.submissionId }}</code> · {{ original.currency }}</p>
          <label>Credit reference <input [ngModel]="reference" [disabled]="busy() || !!pending()" (ngModelChange)="reference = $event; discardPreview()" maxlength="200" /></label>
          <label>Proposed posting date <input type="date" [ngModel]="postingDate" [disabled]="busy() || !!pending()" (ngModelChange)="postingDate = $event; discardPreview()" /></label>
          <label>Correction reason <textarea [ngModel]="reason" [disabled]="busy() || !!pending()" (ngModelChange)="reason = $event; discardPreview()" maxlength="2000"></textarea></label>
          <label>Manual source basis <textarea [ngModel]="sourceBasis" [disabled]="busy() || !!pending()" (ngModelChange)="sourceBasis = $event; discardPreview()" maxlength="2000"></textarea></label>
          @for (line of original.lines; track line.originalLineNumber) {
            <p>Original line {{ line.originalLineNumber }} · {{ line.accountCode }} · {{ line.amount }} {{ original.currency }}</p>
            <label>Credit amount for line {{ line.originalLineNumber }}
              <input inputmode="decimal" [ngModel]="amounts[line.originalLineNumber] ?? ''" [disabled]="busy() || !!pending()"
                (ngModelChange)="amounts[line.originalLineNumber] = $event; discardPreview()" />
            </label>
          }
          <p>Enter positive amounts with exactly six decimal places. Blank lines are omitted. No amount is rounded or inferred.</p>
          <button matButton type="button" [disabled]="busy() || !!pending()" (click)="preview()">Preview linked credit</button>
          <button matButton type="button" [disabled]="busy() || !!pending()" (click)="readHistory()">Read retained credit history</button>
        </section>
      }
    } @else if (side() === 'purchase' && canReturn()) {
      <button matButton type="button" [disabled]="busy() || !!pending()" (click)="readHistory()">Read retained credit history</button>
    }
    @if (canReturn()) {
      <label>Exact credit submission ID <input [ngModel]="reviewSubmission" [disabled]="busy() || !!pending()" (ngModelChange)="reviewSubmission = $event; discardPreview()" /></label>
      <button matButton type="button" [disabled]="busy() || !!pending()" (click)="readReview()">Read independent return preview</button>
    }
    @if (currentPreview(); as view) {
      <section aria-label="Exact native credit preview">
        <p>Credit {{ view.reference }} against {{ view.invoiceId }} · {{ view.total }} {{ view.currency }}. Proposed lines only; nothing is posted.</p>
        <table><caption>Exact credit lines</caption><thead><tr><th scope="col">Original line</th><th scope="col">Account</th><th scope="col">Debit</th><th scope="col">Credit</th></tr></thead>
          <tbody>@for (row of view.rows; track row.originalLineNumber) {
            <tr><td>{{ row.originalLineNumber || 'Control' }}</td><td>{{ row.accountCode }}</td><td>{{ row.debit }}</td><td>{{ row.credit }}</td></tr>
          }</tbody></table>
        @if (view.submissionId) {
          @if (canApprove(view)) {
            <label>Independent credit decision <select [ngModel]="decision()" (ngModelChange)="chooseDecision($event)" [disabled]="busy() || !!pending()">
              <option value="RETURN">Return for correction</option><option value="APPROVE">Approve and post</option>
            </select></label>
          }
          <label>{{ decision() === 'APPROVE' ? 'Approval reason' : 'Return reason' }} <textarea [ngModel]="reviewReason" [disabled]="busy() || !!pending()" (ngModelChange)="reviewReason = $event; confirmed.set(false)" maxlength="2000"></textarea></label>
          @if (side() === 'purchase' && view.duplicateWarning) {
            <label>Duplicate review reason <textarea [ngModel]="duplicateReason" [disabled]="busy() || !!pending()" (ngModelChange)="duplicateReason = $event; confirmed.set(false)" maxlength="2000"></textarea></label>
          }
        }
        <label><input type="checkbox" [ngModel]="confirmed()" (ngModelChange)="confirmed.set($event)" [disabled]="busy() || !!pending()" /> I reviewed this exact native credit preview.</label>
        <button matButton="filled" type="button" (click)="commit()" [disabled]="!confirmed() || busy() || !!pending()">{{ view.submissionId ? decision() === 'APPROVE' ? 'Approve and post native credit' : 'Return native credit' : 'Submit native credit for review' }}</button>
      </section>
    }
    @if (history(); as rows) {
      <ul aria-label="Retained credit history">@for (row of rows; track row.submissionId) {
        <li>{{ row.creditNoteReference }} · {{ row.state }} · {{ row.amount }} {{ row.currency }} · {{ row.submissionId }} {{ row.decisionReason }}</li>
      } @empty { <li>No retained credits in this scope.</li> }</ul>
    }
  </section>`,
})
export class NativeCreditNotes {
  readonly clientId = input.required<string>();
  readonly setup = input.required<CreditSetup>();
  readonly side = signal<Side>('sales');
  readonly choices = signal<Origin[] | null>(null);
  readonly origin = signal<Origin | null>(null);
  readonly currentPreview = signal<CreditPreview | null>(null);
  readonly pending = signal<CreditPending | null>(null);
  readonly message = signal('');
  readonly retainedSubmission = signal('');
  readonly decision = signal<'RETURN' | 'APPROVE'>('RETURN');
  readonly lastApproval = signal<{ credit: string; invoice: string; submission: string } | null>(null);
  readonly confirmed = signal(false);
  readonly busy = signal(false);
  readonly history = signal<ReturnType<typeof creditHistory> | null>(null);
  salesInvoiceId = '';
  reference = '';
  postingDate = '';
  reason = '';
  sourceBasis = '';
  amounts: Record<number, string> = {};
  reviewSubmission = '';
  reviewReason = '';
  duplicateReason = '';
  private submitBody: Record<string, unknown> | null = null;
  private generation = 0;
  private readonly session = inject(SessionService);
  private readonly api = inject(Api);
  constructor() {
    inject(DestroyRef).onDestroy(() => { this.generation++; });
    effect(() => {
      const client = this.clientId(), actor = this.session.current()?.userId, setup = this.setup();
      this.session.invalidation();
      untracked(() => {
        this.generation++; this.message.set(''); this.busy.set(false);
        this.salesInvoiceId = ''; this.reviewSubmission = ''; this.choices.set(null);
        this.clearOrigin(); this.retainedSubmission.set(''); this.lastApproval.set(null);
        const held = actor && uuid(client) ? this.loadPending(actor, client) : null;
        this.pending.set(held);
        this.side.set(held?.side ?? (setup.canSubmitSales || setup.canReturnSales ? 'sales' : 'purchase'));
      });
    });
  }
  private ownership() {
    const actor = this.session.current()?.userId, client = this.clientId(), side = this.side(), generation = this.generation;
    const epoch = this.session.invalidation();
    return { actor, client, side, matches: () => actor === this.session.current()?.userId && client === this.clientId() &&
      side === this.side() && epoch === this.session.invalidation() && generation === this.generation };
  }
  private base() { return '/api/ui/accounting/clients/' + this.clientId(); }
  private listPath(side: Side, invoice: string) { return this.base() + (side === 'sales' ? '/sales-invoices/' + invoice + '/credit-notes' : '/purchase-credit-notes'); }
  canSubmit() { return this.side() === 'sales' ? this.setup().canSubmitSales : this.setup().canSubmitPurchase; }
  canReturn() { return this.side() === 'sales' ? this.setup().canReturnSales : this.setup().canReturnPurchase; }
  canApprove(preview: CreditPreview) { return this.setup().canApprove === true && this.canReturn() && preview.canApprove === true; }
  chooseDecision(value: string) {
    const preview = this.currentPreview();
    if (this.busy() || this.pending() || !preview?.submissionId ||
        (value !== 'RETURN' && (value !== 'APPROVE' || !this.canApprove(preview)))) return;
    this.decision.set(value); this.confirmed.set(false);
  }
  chooseSide(value: string) {
    if (this.busy() || this.pending() || value !== 'sales' && value !== 'purchase') return;
    this.side.set(value); this.choices.set(null); this.reviewSubmission = ''; this.retainedSubmission.set(''); this.lastApproval.set(null); this.clearOrigin();
  }
  discardPreview() { this.currentPreview.set(null); this.submitBody = null; this.confirmed.set(false); this.decision.set('RETURN'); }
  clearOrigin() {
    this.origin.set(null); this.history.set(null); this.reference = ''; this.postingDate = ''; this.reason = '';
    this.sourceBasis = ''; this.reviewReason = ''; this.duplicateReason = ''; this.amounts = {}; this.discardPreview();
  }
  chooseOriginal(id: string) {
    if (this.busy() || this.pending() || !this.canSubmit()) return;
    this.clearOrigin(); this.origin.set(this.choices()?.find(row => row.invoiceId === id) ?? null);
  }
  async readOrigin() {
    const context = this.ownership(), invoice = this.salesInvoiceId.trim();
    if (!context.actor || !this.canSubmit() || this.busy() || this.pending() || (context.side === 'sales' && !uuid(invoice))) return;
    this.clearOrigin(); this.choices.set(null); this.busy.set(true); this.message.set('');
    try {
      if (context.side === 'sales') {
        const origin = await this.api.get(this.base() + '/sales-invoices/' + invoice + '/lifecycle',
          value => saleOrigin(value, context.client, invoice, context.actor!));
        if (context.matches() && invoice === this.salesInvoiceId.trim()) this.origin.set(origin);
      } else {
        const choices = await this.api.get(this.base() + '/purchase-invoices', value => purchaseOrigins(value, context.client));
        if (context.matches()) this.choices.set(choices);
      }
    } catch { if (context.matches()) this.message.set('The posted original could not be verified for a native linked credit.'); }
    finally { if (context.matches()) this.busy.set(false); }
  }
  async preview() {
    const context = this.ownership(), origin = this.origin();
    if (!context.actor || !origin || !this.canSubmit() || this.busy() || this.pending()) return;
    this.discardPreview();
    const reference = this.reference.trim(), postingDate = this.postingDate, reason = this.reason.trim(), sourceBasis = this.sourceBasis.trim();
    if (!nonblank(reference, 200) || !/^\d{4}-\d{2}-\d{2}$/.test(postingDate) || !nonblank(reason) || !nonblank(sourceBasis))
      return this.message.set('Complete the required reference, date, reason and manual source basis.');
    const lines: CreditLine[] = [];
    try { for (const source of origin.lines) {
      const amount = (this.amounts[source.originalLineNumber] ?? '').trim();
      if (!amount) continue;
      if (units(amount) <= 0n || units(amount) > units(source.amount)) throw new Error('Outside original line');
      lines.push({ ...source, amount });
    } } catch { return this.message.set('Every selected amount must be positive, exact, and no larger than its original line.'); }
    if (!lines.length) return this.message.set('Enter an exact amount for at least one original line.');
    const credit = crypto.randomUUID();
    const common = { creditNoteId: credit, creditNoteReference: reference, postingDate, periodId: origin.periodId, reason, sourceReceiptId: null, sourceBasis };
    const body = context.side === 'sales' ? { ...common, lines: lines.map(({ originalLineNumber, amount }) => ({ originalLineNumber, amount })),
      previewDigest: '', reviewed: false } : { ...common, originalInvoiceId: origin.invoiceId, supplierId: origin.supplierId,
      payableRoleId: origin.payableRoleId, unlinkedExceptionRationale: '', lines };
    this.busy.set(true); this.message.set('');
    try {
      const result = await this.api.command(this.listPath(context.side, origin.invoiceId) + '/preview', body);
      if (!context.matches()) return;
      if (!result.ok) { this.message.set(result.message); return; }
      const preview = decodeCreditPreview(result.value, context.side, context.client, context.actor, null,
        { origin, credit, reference, postingDate, reason, sourceBasis, lines });
      this.submitBody = body; this.currentPreview.set(preview);
    } catch { if (context.matches()) this.message.set('The exact linked credit preview could not be verified.'); }
    finally { if (context.matches()) this.busy.set(false); }
  }
  async readReview() {
    const context = this.ownership(), submission = this.reviewSubmission.trim();
    if (!context.actor || !uuid(submission) || !this.canReturn() || this.busy() || this.pending()) return;
    this.discardPreview(); this.reviewReason = ''; this.duplicateReason = ''; this.busy.set(true); this.message.set('');
    try {
      const result = await this.api.get(this.base() + '/' + context.side + '-credit-note-submissions/' + submission + '/preview',
        value => decodeCreditPreview(value, context.side, context.client, context.actor!, submission));
      if (context.matches() && submission === this.reviewSubmission.trim()) this.currentPreview.set(result);
    } catch { if (context.matches()) this.message.set('The exact independent credit return preview is unavailable.'); }
    finally { if (context.matches()) this.busy.set(false); }
  }
  async readHistory() {
    const context = this.ownership(), approval = this.lastApproval(), invoice = approval?.invoice ?? this.origin()?.invoiceId ?? '';
    if (!context.actor || !(this.canReturn() || this.canSubmit()) || this.busy() || this.pending() ||
        (context.side === 'sales' && !uuid(invoice))) return;
    this.busy.set(true); this.history.set(null); this.message.set('');
    try {
      const rows = await this.api.get(this.listPath(context.side, invoice), value => creditHistory(value, context.side));
      if (context.matches()) {
        this.history.set(rows);
        if (approval) this.message.set(rows.some(row => row.creditNoteId === approval.credit && row.submissionId === approval.submission &&
          row.state === 'POSTED') ? 'Posted native credit verified in retained history. No settlement or payment was made.' :
          'The posted credit could not be independently verified in retained history.');
      }
    } catch { if (context.matches()) this.message.set('Retained native credit history is unavailable.'); }
    finally { if (context.matches()) this.busy.set(false); }
  }
  async commit() {
    const context = this.ownership(), preview = this.currentPreview(), prepared = this.submitBody;
    if (!context.actor || !preview || !this.confirmed() || this.busy() || this.pending()) return;
    const review = preview.submissionId !== null, decision = this.decision(), reason = this.reviewReason.trim(), duplicate = this.duplicateReason.trim();
    if (review ? !this.canReturn() || decision === 'APPROVE' && !this.canApprove(preview) || !nonblank(reason) || (context.side === 'purchase' && preview.duplicateWarning && !nonblank(duplicate)) :
        !this.canSubmit() || !prepared) return this.message.set('Complete the exact reviewed action before continuing.');
    const p: CreditPending = { actor: context.actor, client: context.client, side: context.side, kind: review ? 'REVIEW' : 'SUBMIT',
      command: crypto.randomUUID(), credit: preview.creditNoteId, invoice: preview.invoiceId, submission: preview.submissionId,
      ...(review ? { decision } : {}) };
    const body = review ? { commandId: p.command, submissionId: p.submission, decision, reason, previewDigest: preview.digest,
      reviewed: true, ...(p.side === 'purchase' ? { duplicateResolutionReason: duplicate } : {}) } :
      p.side === 'sales' ? { ...prepared, commandId: p.command, previewDigest: preview.digest, reviewed: true } :
        { commandId: p.command, credit: prepared, previewDigest: preview.digest, reviewed: true };
    if (!this.savePending(p)) return this.message.set('A recoverable command reference could not be saved. Nothing was submitted.');
    this.pending.set(p); this.busy.set(true); this.confirmed.set(false); this.message.set('');
    try {
      const result = await this.api.command(review ? this.base() + '/' + p.side + '-credit-note-reviews' : this.listPath(p.side, p.invoice), body);
      if (!context.matches()) return;
      if (result.ok) this.accept(p, creditReceipt(result.value, p));
      else if (result.unknown) this.message.set('Outcome unknown. Look up the exact credit receipt.');
      else { this.clearPending(p); this.discardPreview(); this.message.set(result.message); }
    } catch { if (context.matches()) this.message.set('The receipt could not be confirmed. Look up the exact credit receipt.'); }
    finally { if (context.matches()) this.busy.set(false); }
  }
  async recover() {
    const context = this.ownership(), p = this.pending();
    if (!p || p.actor !== context.actor || p.client !== context.client || p.side !== context.side || this.busy()) return;
    this.busy.set(true); this.message.set('');
    try {
      const submission = await this.api.get(this.base() + '/' + p.side + '-credit-note-requests/' + p.command + '?kind=' + p.kind,
        value => creditReceipt(value, p));
      if (context.matches()) this.accept(p, submission);
    } catch { if (context.matches()) this.message.set('No matching receipt could be verified. Do not resend the original command.'); }
    finally { if (context.matches()) this.busy.set(false); }
  }
  private accept(p: CreditPending, submission: string) {
    this.clearPending(p); this.discardPreview(); this.retainedSubmission.set(submission);
    if (p.kind === 'REVIEW' && p.decision === 'APPROVE') {
      this.lastApproval.set({ credit: p.credit, invoice: p.invoice, submission });
      this.message.set('Approval receipt retained. Verify the posted credit in retained history.');
      return;
    }
    this.message.set(p.kind === 'SUBMIT' ? 'Native credit submitted for independent review. Nothing was posted.' :
      'Native credit returned for correction. Nothing was posted.');
  }
  private key(actor: string, client: string) { return 'auditsphere.native-credit.reference.v1:' + actor + ':' + client; }
  private loadPending(actor: string, client: string): CreditPending | null {
    try {
      const raw = sessionStorage.getItem(this.key(actor, client));
      if (!raw) return null;
      const p = object(JSON.parse(raw));
      if (p['actor'] !== actor || p['client'] !== client || !uuid(p['command']) || !uuid(p['credit']) || !uuid(p['invoice']) ||
          (p['side'] !== 'sales' && p['side'] !== 'purchase') ||
          (p['kind'] === 'REVIEW' ? !uuid(p['submission']) || (p['decision'] !== undefined && p['decision'] !== 'RETURN' && p['decision'] !== 'APPROVE') :
            p['kind'] !== 'SUBMIT' || p['submission'] !== null || p['decision'] !== undefined)) return null;
      return p as unknown as CreditPending;
    } catch { return null; }
  }
  private savePending(p: CreditPending): boolean {
    try {
      const key = this.key(p.actor, p.client);
      if (sessionStorage.getItem(key) !== null) return false;
      sessionStorage.setItem(key, JSON.stringify(p));
      return this.loadPending(p.actor, p.client)?.command === p.command;
    } catch { return false; }
  }
  private clearPending(p: CreditPending) {
    try { sessionStorage.removeItem(this.key(p.actor, p.client)); } catch { /* server reference remains authoritative */ }
    this.pending.set(null);
  }
}
