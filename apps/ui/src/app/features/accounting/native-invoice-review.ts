import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { type Observable, Subscription, timeout } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';

type Mode = 'sales' | 'purchase';
interface Role { id: string; role: 'AR' | 'AP'; accountCode: string; accountName: string; effectiveFrom: string; effectiveTo: string | null }
export interface NativeInvoiceReviewSetup { canApprove?: boolean; canSubmit: boolean; canReturn: boolean; controlRoles: Role[] }
interface MakerDraft { id: string; revisionId: string; revision: string; periodId: string; currency: string; gross: string; canSubmit: boolean }
interface Preview { canApprove: boolean; duplicateWarning: boolean; invoiceId: string; periodId: string; draftId: string; submissionId: string | null; digest: string; makerId: string; rows: { accountCode: string; debit: string; credit: string }[] }
interface Target { mode: Mode; commandId: string; invoiceId: string; submissionId: string | null; actor: string; kind: 'SUBMIT' | 'REVIEW'; decision?: 'APPROVE' | 'RETURN' }
const obj = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid native review response');
  return value as Record<string, unknown>;
};
const guid = (value: unknown): value is string => typeof value === 'string' && guidPattern.test(value) && !/^0{8}-(?:0{4}-){3}0{12}$/.test(value);
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const amount = (value: unknown): bigint => {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/.test(value)) throw new Error('Invalid native amount');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
};
export function decodeNativeInvoiceReviewSetup(value: unknown): NativeInvoiceReviewSetup {
  const v = obj(value);
  if ('canApprove' in v && typeof v['canApprove'] !== 'boolean' || v['canApprove'] === true && v['canReturn'] !== true || typeof v['canSubmit'] !== 'boolean' || typeof v['canReturn'] !== 'boolean' || !Array.isArray(v['controlRoles']) || v['controlRoles'].length > 100)
    throw new Error('Invalid native invoice review authority');
  const seen = new Set<string>();
  for (const raw of v['controlRoles']) {
    const role = obj(raw), id = role['id'];
    if (!guid(id) || seen.has(id) || !['AR', 'AP'].includes(String(role['role'])) ||
        !['accountCode', 'accountName'].every(k => typeof role[k] === 'string' && !!String(role[k]).trim()) ||
        !date(role['effectiveFrom']) || role['effectiveTo'] !== null && (!date(role['effectiveTo']) || role['effectiveTo'] < role['effectiveFrom']))
      throw new Error('Invalid retained control role');
    seen.add(id);
  }
  return value as NativeInvoiceReviewSetup;
}
export function parseNativeReturnPreview(value: unknown, client: string, actor: string, mode: Mode, draft: MakerDraft | null,
    requested: string | null, roleId?: string, approvedSeat = false): Preview {
  const p = obj(value), m = obj(p['manifest']);
  const invoiceId = p['invoiceId'], periodId = p['periodId'], draftId = m['draftId'], digest = p['digest'], makerId = p['makerId'];
  const approval = !draft && approvedSeat && p['nativeInvoicePosting'] === true && p['nativeReturnOnly'] === false;
  if (!approval && p['nativeReturnOnly'] !== true || p['clientId'] !== client || !guid(invoiceId) || !guid(periodId) || !guid(draftId) ||
      !guid(makerId) || !hash(digest) || !hash(m['draftHash']) || m['sourceReceiptId'] !== null || m['sourceReceiptHash'] !== null ||
      m['invoiceId'] !== undefined && m['invoiceId'] !== invoiceId || m['periodId'] !== undefined && m['periodId'] !== periodId)
    throw new Error('Invalid reviewed invoice identity');
  if (draft) {
    if (makerId !== actor || invoiceId !== draft.id || periodId !== draft.periodId || draftId !== draft.revisionId ||
        p['currency'] !== draft.currency || amount(p['gross']) !== amount(draft.gross) ||
        p[mode === 'sales' ? 'draftRevision' : 'revision'] !== draft.revision ||
        m[mode === 'sales' ? 'receivableRoleId' : 'payableRoleId'] !== roleId) throw new Error('Invalid maker preview');
  } else if (makerId === actor || !guid(requested) || p['submissionId'] !== requested || p['canReturn'] !== true || (approval ? typeof p['canPost'] !== 'boolean' || p['canPost'] && p['postingBlock'] !== null : p['canPost'] !== false)) {
    throw new Error('Invalid independent return preview');
  }
  const lines = m['lines'];
  if (!Array.isArray(lines) || lines.length < 2 || lines.length > 101) throw new Error('Missing exact proposal lines');
  let debit = 0n, credit = 0n;
  const rows = lines.map((row, index) => {
    const l = obj(row), code = l['accountCode'];
    const d = amount(l['debit']), c = amount(l['credit']);
    if (typeof code !== 'string' || !code.trim() || l['lineNumber'] !== index + 1 || !guid(l['accountId']) ||
        (d === 0n) === (c === 0n)) throw new Error('Invalid invoice review line');
    debit += d; credit += c;
    return { accountCode: code, debit: String(l['debit']), credit: String(l['credit']) };
  });
  if (debit !== credit || debit === 0n || draft && debit !== amount(draft.gross)) throw new Error('Unbalanced invoice review lines');
  return { invoiceId, periodId, draftId, digest, makerId, submissionId: requested, rows,
    canApprove: approval && p['canPost'] === true && p['postingBlock'] === null, duplicateWarning: p['duplicateWarning'] === true };
}
@Component({
  selector: 'audit-native-invoice-review', imports: [FormsModule, MatButtonModule],
  template: `<section [attr.aria-label]="makerDraft() ? 'Native invoice submission' : 'Independent native invoice return'">
    <h4>{{ makerDraft() ? 'Submit retained native draft' : 'Return retained native submission' }}</h4>
    <p>Preparation and independent review. Where explicitly authorized, approval posts and creates a native open item. No present action issues, sends, or settles an invoice.</p>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (outcome(); as receipt) { <p>{{ receipt.kind === 'SUBMIT' ? 'Native invoice submitted' : receipt.posted ? 'Native invoice posting confirmed; not issued' : 'Native invoice returned' }} · Submission ID {{ receipt.submission }}</p> }
    @if (pending()) {
      <p>Command outcome unconfirmed. Lookup only; do not resend.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Recover exact invoice command</button>
    }
    @if (makerDraft()) {
      <label>Approved invoice control role <select [ngModel]="roleId" (ngModelChange)="roleId = $event; resetPreview()" [disabled]="busy() || !!pending()">
        <option value="">Select approved role</option>
        @for (role of setup().controlRoles; track role.id) { @if (role.role === (initialMode() === 'sales' ? 'AR' : 'AP')) {
          <option [value]="role.id">{{ role.role }} · {{ role.accountCode }} · {{ role.accountName }}</option>
        } }
      </select></label>
      @if (initialMode() === 'sales') {
        <label>Manual sales source basis <input [ngModel]="sourceBasis" (ngModelChange)="sourceBasis = $event; resetPreview()" maxlength="2000" [disabled]="busy() || !!pending()" /></label>
        <label>Sales no-tax explanation (optional) <input [ngModel]="noTax" (ngModelChange)="noTax = $event; resetPreview()" maxlength="2000" [disabled]="busy() || !!pending()" /></label>
      }
      <button matButton type="button" [disabled]="busy() || !!pending() || !!outcome()" (click)="previewSubmit()">Preview native invoice submission</button>
    } @else {
      <label>Submitted invoice type <select [ngModel]="kind" (ngModelChange)="kind = $event; resetPreview()" [disabled]="busy() || !!pending()"><option value="sales">Sales</option><option value="purchase">Purchase</option></select></label>
      <label>Retained native submission ID <input [ngModel]="submissionId" (ngModelChange)="submissionId = $event; resetPreview()" [disabled]="busy() || !!pending()" /></label>
      <button matButton type="button" [disabled]="busy() || !!pending()" (click)="previewReturn()">Open retained native submission</button>
    }
    @if (preview(); as p) {
      <p>Invoice {{ p.invoiceId }} · draft {{ p.draftId }} · manifest {{ p.digest }}</p>
      <table><caption>Exact proposed invoice review lines (not posted)</caption><thead><tr><th>Account</th><th>Debit</th><th>Credit</th></tr></thead>
        <tbody>@for (row of p.rows; track $index) { <tr><td>{{ row.accountCode }}</td><td>{{ row.debit }}</td><td>{{ row.credit }}</td></tr> }</tbody></table>
      @if (!makerDraft()) {
        <label>Native invoice return reason <textarea [ngModel]="reason" (ngModelChange)="reason = $event; reviewed.set(false)" maxlength="2000" [disabled]="busy() || !!pending()"></textarea></label>
      }
      @if (p.canApprove) {
        <label>Native invoice decision <select [ngModel]="decision" (ngModelChange)="decision = $event; reviewed.set(false)">
          <option value="RETURN">Return without posting</option><option value="APPROVE">Approve and post exact invoice</option>
        </select></label>
        @if (decision === 'APPROVE' && p.duplicateWarning) {
          <label>Duplicate resolution reason <textarea [ngModel]="duplicateReason" (ngModelChange)="duplicateReason = $event; reviewed.set(false)" maxlength="2000"></textarea></label>
        }
        @if (decision === 'APPROVE') { <p>Confirm this exact invoice will post to the native ledger and establish an open item; it will not be issued or paid.</p> }
      }
      <label><input type="checkbox" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" [disabled]="busy() || !!pending()" /> I reviewed the exact retained invoice and proposed lines.</label>
      <button matButton type="button" [disabled]="busy() || !!pending() || !reviewed() || (!makerDraft() && !reason.trim())" (click)="execute()">{{ makerDraft() ? 'Submit native invoice for independent review' : decision === 'APPROVE' ? 'Approve and post exact invoice' : 'Return native invoice to preparer' }}</button>
    }
  </section>`,
})
export class NativeInvoiceReview {
  readonly clientId = input.required<string>();
  readonly setup = input.required<NativeInvoiceReviewSetup>();
  readonly makerDraft = input<MakerDraft | null>(null);
  readonly initialMode = input<Mode>('sales');
  readonly preview = signal<Preview | null>(null);
  readonly pending = signal<Target | null>(null);
  readonly outcome = signal<{ kind: Target['kind']; submission: string; posted: boolean } | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly reviewed = signal(false);
  kind: Mode = 'sales'; decision: 'APPROVE' | 'RETURN' = 'RETURN'; duplicateReason = ''; roleId = ''; sourceBasis = ''; noTax = ''; submissionId = ''; reason = '';
  private body: Record<string, unknown> | null = null;
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);
  private operation?: Subscription;
  private readonly scope = effect(() => {
    this.clientId(); this.setup(); this.makerDraft(); this.initialMode(); this.session.invalidation();
    untracked(() => { this.operation?.unsubscribe(); this.pending.set(null); this.busy.set(false); this.roleId = this.sourceBasis = this.noTax = this.submissionId = '';
      this.kind = 'sales'; this.resetPreview(); });
  });
  constructor() { inject(DestroyRef).onDestroy(() => this.operation?.unsubscribe()); }
  resetPreview(): void { this.preview.set(null); this.body = null; this.reviewed.set(false); this.outcome.set(null); this.reason = ''; this.duplicateReason = ''; this.decision = 'RETURN'; this.error.set(''); }
  private url(): string { return '/api/ui/accounting/clients/' + this.clientId(); }
  private mode(): Mode { return this.makerDraft() ? this.initialMode() : this.kind; }
  private run(request: Observable<unknown>, receive: (value: unknown, actor: string) => void): void {
    const c = this.clientId(), marker = this.setup(), maker = this.makerDraft(), mode = this.mode(), epoch = this.session.invalidation(), actor = this.session.current()?.userId;
    if (!actor || this.busy()) return;
    this.busy.set(true); this.error.set('');
    const current = () => c === this.clientId() && marker === this.setup() && maker === this.makerDraft() &&
      mode === this.mode() && epoch === this.session.invalidation() && actor === this.session.current()?.userId;
    this.operation = request.pipe(timeout(15000)).subscribe({
      next: v => { if (!current()) return; this.busy.set(false); try { receive(v, actor); } catch { this.error.set('The exact retained invoice response could not be verified.'); } },
      error: failure => { if (!current()) return; this.busy.set(false); this.error.set(this.pending() ? 'The invoice command is unconfirmed; recover without resending.' : 'The exact native review is unavailable.'); if (failure.status === 401) this.session.clear(); },
    });
  }
  previewSubmit(): void {
    const d = this.makerDraft(), mode = this.mode();
    if (!d?.canSubmit || !this.setup().canSubmit || this.pending() || this.busy() || this.outcome() ||
        !this.setup().controlRoles.some(r => r.id === this.roleId && r.role === (mode === 'sales' ? 'AR' : 'AP')) ||
        mode === 'sales' && (!this.sourceBasis.trim() || this.sourceBasis.length > 2000 || this.noTax.length > 2000)) return;
    this.resetPreview();
    const body = { commandId: crypto.randomUUID(), expectedDraftRevision: d.revision, previewDigest: '',
      ...(mode === 'sales' ? { receivableRoleId: this.roleId, noTaxReason: this.noTax.trim(), sourceReceiptId: null, sourceBasis: this.sourceBasis.trim(), reviewed: false } : { payableRoleId: this.roleId, reviewed: false }) };
    this.run(this.http.post<unknown>(this.url() + '/' + mode + '-invoices/' + d.id + '/preview', body), (value, actor) => {
      const p = parseNativeReturnPreview(value, this.clientId(), actor, mode, d, null, this.roleId);
      const m = obj(obj(value)['manifest']);
      if (mode === 'sales' && (m['sourceBasis'] !== this.sourceBasis.trim() || m['noTaxReason'] !== this.noTax.trim())) throw new Error('Wrong source review');
      this.preview.set(p); this.body = { ...body, previewDigest: p.digest, reviewed: true };
    });
  }
  previewReturn(): void {
    const id = this.submissionId.trim(), mode = this.mode();
    if (this.makerDraft() || !this.setup().canReturn || !guid(id) || !['sales','purchase'].includes(mode) || this.pending() || this.busy()) return;
    this.resetPreview();
    this.run(this.http.get<unknown>(this.url() + '/' + mode + '-invoice-submissions/' + id + '/preview'),
      (value, actor) => this.preview.set(parseNativeReturnPreview(value, this.clientId(), actor, mode, null, id, undefined, this.setup().canApprove === true)));
  }
  execute(): void {
    const p = this.preview(), d = this.makerDraft(), mode = this.mode(), actor = this.session.current()?.userId;
    if (!actor || !p || this.pending() || this.busy() || !this.reviewed()) return;
    const maker = !!d, reason = this.reason.trim(), command = maker ? this.body?.['commandId'] : crypto.randomUUID();
    if (!guid(command) || (maker ? !this.setup().canSubmit || !d.canSubmit || p.makerId !== actor || !this.body :
        !this.setup().canReturn || p.makerId === actor || !guid(p.submissionId) || !reason || reason.length > 2000)) return;
    const decision = maker ? undefined : this.decision;
    if (decision === 'APPROVE' && (!this.setup().canApprove || !p.canApprove ||
        mode === 'purchase' && p.duplicateWarning && (!this.duplicateReason.trim() || this.duplicateReason.length > 2000))) return;
    if (decision !== undefined && decision !== 'APPROVE' && decision !== 'RETURN') return;
    const target: Target = { decision, mode, actor, commandId: command, invoiceId: p.invoiceId, submissionId: p.submissionId, kind: maker ? 'SUBMIT' : 'REVIEW' };
    const payload = maker ? this.body : { commandId: command, submissionId: p.submissionId, decision, reason, previewDigest: p.digest,
      ...(mode === 'purchase' ? { duplicateResolutionReason: decision === 'APPROVE' ? this.duplicateReason.trim() : '' } : {}), reviewed: true };
    const path = maker ? '/' + mode + '-invoices/' + p.invoiceId + '/submit' : '/' + mode + '-invoice-reviews';
    this.pending.set(target); this.reviewed.set(false);
    this.run(this.http.post<unknown>(this.url() + path, payload), value => this.accept(value, target));
  }
  recover(): void {
    const target = this.pending();
    if (!target || target.actor !== this.session.current()?.userId || target.mode !== this.mode()) return;
    this.run(this.http.get<unknown>(this.url() + '/' + target.mode + '-invoice-requests/' + target.commandId, { params: { kind: target.kind } }),
      value => {
        if (target.mode === 'purchase') {
          const envelope = obj(value), receipt = obj(envelope['receipt']);
          if (target.decision === 'APPROVE') {
            const posted = obj(envelope['postingReceipt']);
            if (posted['commandId'] !== target.commandId || posted['clientId'] !== this.clientId() || posted['actorUserId'] !== target.actor ||
                !guid(posted['journalId']) || posted['journalId'] !== envelope['journalId'] ||
                posted['intentHash'] !== receipt['intentHash'] || posted['status'] !== 'POSTED') throw new Error('Purchase posting receipt mismatch');
          }
          this.accept(receipt, target);
        } else this.accept(value, target);
      });
  }
  private accept(value: unknown, target: Target): void {
    const r = obj(value), submission = r['submissionId'];
    if (r['commandId'] !== target.commandId || r['invoiceId'] !== target.invoiceId || r['actorUserId'] !== target.actor ||
        r['kind'] !== target.kind || !hash(r['intentHash']) || !guid(submission) ||
        (target.kind === 'SUBMIT' ? r['outcome'] !== 'SUBMITTED' || r['decisionId'] !== null :
          r['outcome'] !== (target.decision === 'APPROVE' ? 'POSTED' : 'RETURNED') || submission !== target.submissionId || !guid(r['decisionId']))) throw new Error('Wrong exact review receipt');
    this.pending.set(null); this.resetPreview(); this.outcome.set({ kind: target.kind, submission, posted: target.decision === 'APPROVE' });
  }
}
