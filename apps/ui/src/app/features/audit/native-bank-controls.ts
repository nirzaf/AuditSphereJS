import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, routeGuid } from '../../core/api';
import { NativeBankReconciliation } from './native-bank-reconciliation';
import { SessionService } from '../../core/session';
import {
  bankReceiptLookup, bankSchedulePreview, bankScheduleReceipt, bankScheduleWorkspace, readBankStatement,
} from './native-bank-controls-contracts';

type Action = 'PREPARE_LEDGER' | 'PREPARE_STATEMENT' | 'APPROVE';
type Proof = ReturnType<typeof bankSchedulePreview>;
type Schedule = Proof['schedule'];
type Pending = { owner: string; actorId: string; actorEpoch: string; proof: Proof; receiptPath: string };

@Component({
  selector: 'audit-native-bank-controls',
  imports: [FormsModule, NativeBankReconciliation],
  template: `
    <main class="workspace">
      <h1>Bank closing controls</h1>
      <p>Only closing controls are assessed. The opening balance and the origin of the statement are not independently verified.
        This workspace does not support bank confirmations, timing adjustments, journal corrections, or audit clearance.</p>
      @if (ws.loading()) { <p role="status">Loading current source scope…</p> }
      @if (ws.error()) { <p role="alert">{{ ws.error() }}</p> }
      @if (ws.data(); as data) {
        <section aria-label="Bank source schedules">
          <h2>Bank source schedules</h2>
          @if (data.canPrepare) {
            <fieldset [disabled]="locked() || reconciliationOpen() === id()">
              <legend>Prepare a closing-control source</legend>
              <label>Eligible period
                <select [ngModel]="periodId()" (ngModelChange)="periodId.set($event); accountCode.set('')">
                  <option value="">Choose a period</option>
                  @for (p of data.eligiblePeriods; track p.periodId) { <option [value]="p.periodId">{{ p.asOfDate }}</option> }
                </select>
              </label>
              <label>Control account
                <select [ngModel]="accountCode()" (ngModelChange)="accountCode.set($event)">
                  <option value="">Choose an account</option>
                  @for (a of period()?.accounts ?? []; track a.accountCode) {
                    <option [value]="a.accountCode">{{ a.accountCode }} · {{ a.accountName }}</option>
                  }
                </select>
              </label>
              <button type="button" [disabled]="!selectedAccount()" (click)="prepare('PREPARE_LEDGER')">Preview ledger closing control</button>
              <p>The ledger uses independently accepted current GL movements and the separately accepted same-date trial balance.</p>
              <label>Statement account reference <input maxlength="100" [(ngModel)]="statementReference"></label>
              <label>Local bank statement CSV <input type="file" accept=".csv,text/csv" (change)="chooseCsv($event)"></label>
              <p>Use plain ASCII CSV, maximum 256 KiB, with the required identity and signed closing-control rows.</p>
              <details><summary>CSV fields</summary>
                <p>Identity: AS-BANK-STATEMENT-1, period ID, account code, statement account reference, as-of date, QAR.</p>
                <p>Columns: valueDate, sourceReference, description, signedAmount. Include opening, movement and closing rows. Do not include quotes, commas inside values, or bank credentials.</p>
                @if (period(); as p) { <p>Selected period ID: <code>{{ p.periodId }}</code></p> }
              </details>
              <button type="button" [disabled]="!selectedAccount() || !csv || !statementReference.trim()" (click)="prepare('PREPARE_STATEMENT')">
                Preview supplied statement closing control
              </button>
            </fieldset>
          }
          @if (!data.schedules.length) { <p>No eligible retained source schedules are visible in this scope. Other source types were not assessed.</p> }
          <ul>
            @for (s of data.schedules; track s.scheduleId) {
              <li [attr.data-schedule-id]="s.scheduleId">
                <strong>{{ s.kind === 'BANK_LEDGER' ? 'Ledger' : 'Supplied statement' }}</strong> · {{ s.accountCode }} · {{ s.asOfDate }} · {{ s.status }}
                · Closing control {{ s.signedControlTotal }} {{ s.currency }}
                @if (data.canApprove && s.canApprove) {
                  <label>Independent approval conclusion <input maxlength="4000" [value]="approvalNotes()[s.scheduleId ?? ''] ?? ''"
                    (input)="setApprovalNote(s, $event)" [disabled]="locked() || reconciliationOpen() === id()"></label>
                  <button type="button" [disabled]="locked() || reconciliationOpen() === id() || !approvalNotes()[s.scheduleId ?? '']?.trim()"
                    (click)="prepare('APPROVE', s)">Preview independent schedule approval</button>
                }
              </li>
            }
          </ul>
        </section>
        @if (review(); as q) {
          <section aria-label="Exact bank schedule preview">
            <h2>Review the exact source schedule</h2>
            <p>{{ q.proof.schedule.kind }} · {{ q.proof.schedule.accountCode }} · {{ q.proof.schedule.asOfDate }}
              · Closing control {{ q.proof.schedule.signedControlTotal }} {{ q.proof.schedule.currency }}</p>
            <p>Retained source snapshot SHA-256: <code>{{ q.proof.schedule.sourceDigest }}</code></p>
            @if (q.proof.schedule.statementDigest; as digest) {
              <p>Supplied statement bytes SHA-256: <code>{{ digest }}</code>.</p>
              <p>Declared opening (not verified): {{ q.proof.schedule.declaredOpening }} · Declared closing: {{ q.proof.schedule.declaredClosing }}</p>
            }
            @if (q.proof.fields['conclusion']; as conclusion) { <p>{{ conclusion }}</p> }
            <table><caption>Retained source rows in this preview</caption>
            <thead><tr><th>Posting or value date</th><th>Source reference</th><th>Description</th><th>Signed amount</th></tr></thead>
            <tbody>
              @for (row of q.proof.schedule.rows; track row.stableItemId) {
                <tr><td>{{ row.sourceDate }} ({{ row.sourceDateKind === 'LEDGER_POSTING_DATE' ? 'posted' : 'value date' }})</td><td>{{ row.sourceReference }}</td><td>{{ row.description }}</td><td>{{ row.signedAmount }}</td></tr>
              }
            </tbody></table>
            <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)">
              I reviewed this exact schedule and its limited closing-control evidence.</label>
            <button type="button" (click)="commit()" [disabled]="busy() || !assent()">
              {{ q.proof.action === 'APPROVE' ? 'Approve this source schedule' : 'Record this source schedule' }}
            </button>
            <button type="button" (click)="cancel()" [disabled]="busy()">Cancel preview</button>
          </section>
        }
        @if (pending()) {
          <p role="alert">Do not submit again. The original retained receipt is the only recovery route in this tab.</p>
          <button type="button" [disabled]="busy()" (click)="recover()">Check original schedule receipt</button>
        }
      }
      @if (ws.data(); as workspace) {
        @if (reconciliationOpen() === workspace.engagementId) {
          <audit-native-bank-reconciliation />
        } @else {
          <button type="button" [disabled]="locked() || reconciliationOpen() === id()" (click)="reconciliationOpen.set(workspace.engagementId)">Open closing comparisons</button>
        }
      }
      @if (notice()) { <p role="status">{{ notice() }}</p> }
    </main>
  `,
  styles: `.workspace{max-width:78rem;margin:auto;padding:1.25rem}section,fieldset{margin-block:1rem}
  label{display:block;margin:.5rem}button{margin:.35rem}li{margin:.8rem 0}code{overflow-wrap:anywhere}table{display:block;overflow:auto}
  th,td{text-align:start;padding:.4rem}`,
})
export class NativeBankControls {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly id = routeGuid();
  protected readonly base = computed(() => this.id() ? `/api/ui/engagements/${this.id()}/native-bank-schedules` : null);
  protected readonly ws = this.api.resource(this.base, (raw, path) => {
    const result = bankScheduleWorkspace(raw, path);
    if (result.engagementId !== this.id()) throw new Error('Wrong engagement');
    return result;
  });
  protected readonly reconciliationOpen = signal<string | null>(null);
  protected readonly periodId = signal('');
  protected readonly accountCode = signal('');
  protected readonly period = computed(() => this.ws.data()?.eligiblePeriods.find(p => p.periodId === this.periodId()));
  protected readonly selectedAccount = computed(() => this.period()?.accounts.find(a => a.accountCode === this.accountCode()));
  protected readonly approvalNotes = signal<Record<string, string>>({});
  protected csv: File | null = null;
  protected statementReference = '';
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly assent = signal(false);
  private readonly shown = signal<{ owner: string; proof: Proof; body: { requestId: string; action: Action; fields: Record<string, string> } } | null>(null);
  private readonly unresolved = signal<Pending | null>(null);
  protected readonly review = computed(() => this.shown()?.owner === this.owner() ? this.shown() : null);
  protected readonly pending = computed(() => this.unresolved()?.owner === this.owner() ? this.unresolved() : null);
  protected readonly locked = computed(() => this.busy() || !!this.review() || !!this.pending());

  private owner() {
    const actor = this.session.staffScopeKey(), id = this.id();
    return actor && id ? actor + '/' + id : null;
  }
  protected chooseCsv(event: Event) { this.csv = (event.target as HTMLInputElement).files?.item(0) ?? null; }
  protected setApprovalNote(schedule: Schedule, event: Event) {
    if (schedule.scheduleId)
      this.approvalNotes.update(notes => ({ ...notes, [schedule.scheduleId!]: (event.target as HTMLInputElement).value }));
  }
  protected cancel() {
    if (this.busy()) return;
    this.shown.set(null); this.assent.set(false);
  }
  protected async prepare(action: Action, schedule?: Schedule) {
    const owner = this.owner(), base = this.base(), w = this.ws.data();
    if (!owner || !base || !w || this.locked()) return;
    this.busy.set(true); this.notice.set('');
    let fields: Record<string, string>;
    try {
      if (action === 'APPROVE') {
        const id = schedule?.scheduleId;
        const current = w.schedules.find(item => item.scheduleId === id);
        if (!id || !current?.canApprove || !w.canApprove) return;
        const conclusion = this.approvalNotes()[id]?.trim();
        if (!conclusion || conclusion.length > 4000) return;
        fields = { scheduleId: id, conclusion };
      } else {
        const period = this.period(), account = this.selectedAccount();
        if (!w.canPrepare || !period || !account) return;
        fields = { periodId: period.periodId, accountCode: account.accountCode, asOfDate: period.asOfDate };
        if (action === 'PREPARE_STATEMENT') {
          const file = this.csv, statementAccountReference = this.statementReference.trim();
          if (!file || !statementAccountReference || statementAccountReference.length > 100) return;
          fields = { ...fields, statementAccountReference, ...await readBankStatement(file) };
        }
      }
      if (owner !== this.owner()) return;
      const body = { action, requestId: crypto.randomUUID(), fields };
      const outcome = await this.api.command(base + '/preview', body);
      if (owner !== this.owner()) return;
      if (!outcome.ok) { this.notice.set(outcome.message); return; }
      const proof = bankSchedulePreview(outcome.value, 'bank schedule preview');
      const echo = Object.entries(fields).filter(([key]) => key !== 'statementCsvBase64');
      if (proof.engagementId !== w.engagementId || proof.requestId !== body.requestId || proof.action !== action ||
          echo.some(([key, value]) => proof.fields[key] !== value) ||
          (action === 'APPROVE'
            ? proof.schedule.scheduleId !== schedule?.scheduleId || proof.schedule.sourceDigest !== schedule?.sourceDigest
            : proof.schedule.periodId !== fields['periodId'] || proof.schedule.accountCode !== fields['accountCode'] ||
              proof.schedule.asOfDate !== fields['asOfDate'] ||
              (action === 'PREPARE_STATEMENT' && proof.schedule.statementDigest !== fields['statementDigest']) ||
              proof.schedule.kind !== (action === 'PREPARE_LEDGER' ? 'BANK_LEDGER' : 'BANK_STATEMENT')))
        throw new Error('The preview did not match the exact selected source.');
      this.assent.set(false);
      this.shown.set({ owner, proof, body });
    } catch {
      if (owner === this.owner()) this.notice.set('The exact source preview could not be verified. Nothing was recorded.');
    } finally { this.busy.set(false); }
  }
  protected async commit() {
    const entry = this.review(), base = this.base(), actor = this.session.current();
    if (!entry || !base || !actor?.staff || !this.assent() || this.busy() || this.pending()) return;
    const proof = entry.proof;
    const receiptPath = `${base}/receipts/${proof.requestId}?requestHash=${encodeURIComponent(proof.requestHash)}`;
    const pending = { owner: entry.owner, actorId: actor.userId, actorEpoch: actor.generation, proof, receiptPath };
    this.busy.set(true); this.shown.set(null); this.assent.set(false); this.unresolved.set(pending);
    this.csv = null; this.statementReference = '';
    try {
      const outcome = await this.api.command(base, { ...entry.body, reviewBasis: proof.reviewBasis,
        expectedRequestHash: proof.requestHash, reviewed: true });
      if (entry.owner !== this.owner()) return;
      if (!outcome.ok) {
        this.notice.set(outcome.unknown ? 'The response was lost. Check the original schedule receipt.' : outcome.message);
        if (!outcome.unknown && outcome.code !== 'idempotency.conflict') this.unresolved.set(null);
        return;
      }
      await this.fetchReceipt(pending);
    } catch {
      if (entry.owner === this.owner()) this.notice.set('The outcome is uncertain. Check the original schedule receipt.');
    } finally { this.busy.set(false); }
  }
  protected async recover() {
    const state = this.pending();
    if (!state || this.busy()) return;
    this.busy.set(true);
    try { await this.fetchReceipt(state); }
    catch { if (state.owner === this.owner()) this.notice.set('The original receipt is not verified. Do not submit again.'); }
    finally { this.busy.set(false); }
  }
  private async fetchReceipt(state: Pending) {
    const receipt = await this.api.get(state.receiptPath, bankReceiptLookup(bankScheduleReceipt));
    if (state.owner !== this.owner()) return;
    const p = state.proof;
    if (!receipt || receipt.actorUserId !== state.actorId || receipt.actorEpoch !== state.actorEpoch ||
        receipt.engagementId !== p.engagementId || receipt.action !== p.action || receipt.requestId !== p.requestId ||
        receipt.reviewBasis !== p.reviewBasis || receipt.requestHash !== p.requestHash || receipt.sourceDigest !== p.schedule.sourceDigest ||
        (p.schedule.scheduleId !== null && receipt.scheduleId !== p.schedule.scheduleId))
      throw new Error('Exact actor receipt required.');
    this.unresolved.set(null);
    this.notice.set(receipt.status === 'APPROVED' ? 'Independent schedule approval verified.' : 'Source schedule receipt verified.');
    this.ws.reload();
  }
}
