
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import {
  bankReconciliationPreview, bankReconciliationReceipt, bankReconciliationState, bankReceiptLookup,
  closingReconciliationDetail, closingReconciliationPage,
} from './native-bank-controls-contracts';

type Source = ReturnType<typeof bankReconciliationState>['sources'][number];
type Preview = ReturnType<typeof bankReconciliationPreview>;
type Receipt = ReturnType<typeof bankReconciliationReceipt>;
type Request = {
  requestId: string; expectedGeneration: string; reviewBasis: string;
  create?: { procedureId: null; ledgerScheduleId: string; statementScheduleId: string; asOfDate: string; items: Source['reconciliationItems'] };
  review?: { reconciliationId: string; decision: 'APPROVED'; conclusion: string };
};
type Intent = { owner: string; actorId: string; epoch: string; clientId: string; action: 'CREATE' | 'REVIEW';
  body: Request; proof: Preview; suffix: string };

@Component({
  selector: 'audit-native-bank-reconciliation',
  imports: [FormsModule],
  template: `
    <section aria-label="Limited bank closing reconciliation">
      <h2>Compare approved closing controls</h2>
      <p>This comparison covers one current account and date only. A zero residual confirms that the two recorded
        closing controls agree, not that the opening balance or the statement was externally verified.</p>
      @if (state.error()) { <p role="alert">{{ state.error() }}</p> }
      @if (state.data(); as s) {
        @if (s.canCreate) {
          <fieldset [disabled]="blocked()"><legend>Prepare closing comparison</legend>
            <label>Independently approved ledger source
              <select [ngModel]="ledgerId()" (ngModelChange)="setLedger($event)">
                <option value="">Choose ledger</option>
                @for (x of ledgerChoices(); track x.id) {
                  <option [value]="x.id">{{ x.accountCode }} · {{ x.asOfDate }} · {{ x.signedControlTotal }} {{ x.currency }}</option>
                }
              </select>
            </label>
            <label>Independently approved supplied statement
              <select [ngModel]="statementId()" (ngModelChange)="statementId.set($event)">
                <option value="">Choose statement</option>
                @for (x of statementChoices(); track x.id) {
                  <option [value]="x.id">{{ x.accountCode }} · {{ x.asOfDate }} · {{ x.signedControlTotal }} {{ x.currency }}</option>
                }
              </select>
            </label>
            <button type="button" [disabled]="!statement()" (click)="prepare('CREATE')">Preview exact closing comparison</button>
          </fieldset>
        }
        @if (s.canInspectReconciliations) {
          <section aria-label="Current retained closing reconciliations">
            <h3>Current retained closing comparisons</h3>
            @if (list.error()) { <p role="alert">{{ list.error() }}</p> }
            @if (list.data(); as page) {
              @if (!page.rows.length) { <p>No eligible comparisons in this bounded, current scope. Other reconciliation types are unavailable here.</p> }
              <ul>
                @for (row of page.rows; track row.id) {
                  <li [attr.data-reconciliation-id]="row.id">
                    <button type="button" [disabled]="blocked()" (click)="chooseRecord(row.id)">{{ row.asOfDate }} · {{ row.status }}</button>
                  </li>
                }
              </ul>
              @if (page.offset > 0) { <button type="button" [disabled]="blocked()" (click)="offset.set(page.offset - 25)">Previous comparisons</button> }
              @if (page.total > page.offset + page.rows.length) {
                <button type="button" [disabled]="blocked()" (click)="offset.set(page.offset + 25)">Next comparisons</button>
              }
            }
          </section>
          @if (detail.error()) { <p role="alert">{{ detail.error() }}</p> }
          @if (detail.data(); as d) {
            <section aria-label="Exact retained closing comparison">
              <h3>Retained closing comparison</h3>
              <p>{{ d.reconciliation.asOfDate }} · {{ d.reconciliation.status }} · {{ d.reconciliation.currency }}</p>
              <p>Ledger {{ d.reconciliation.ledgerBalance }} · Supplied statement {{ d.reconciliation.statementBalance }}
                · Closing difference {{ d.reconciliation.residual }}</p>
              <ul>@for (item of d.items; track item.id) {
                <li>{{ item.itemType }} · {{ item.sourceReference }} · {{ item.signedAmount }}</li>
              }</ul>
              @if (d.offset > 0) { <button type="button" [disabled]="blocked()" (click)="itemOffset.set(d.offset - 100)">Previous retained rows</button> }
              @if (d.total > d.offset + d.items.length) {
                <button type="button" [disabled]="blocked()" (click)="itemOffset.set(d.offset + 100)">Next retained rows</button>
              }
              @if (d.reconciliation.conclusion) { <p>{{ d.reconciliation.conclusion }}</p> }
              @if (s.canReview && s.record?.id === d.reconciliation.id && d.reconciliation.status === 'RECONCILED') {
                <label>Independent closing-comparison review conclusion
                  <textarea maxlength="4000" [(ngModel)]="conclusion" [disabled]="blocked()"></textarea>
                </label>
                <button type="button" [disabled]="blocked() || !conclusion.trim()" (click)="prepare('REVIEW')">Preview independent closing review</button>
              }
              <button type="button" [disabled]="blocked()" (click)="chooseRecord(null)">Close comparison</button>
            </section>
          }
        }
      }
      @if (preview(); as p) {
        <section aria-label="Exact closing-comparison preview">
          <h3>{{ p.action === 'CREATE' ? 'Review exact closing comparison' : 'Review exact independent closing approval' }}</h3>
          @if (p.proof.calculated ?? p.proof.currentRecord; as calc) {
            <p>Ledger {{ calc.ledgerBalance }} · Supplied statement {{ calc.statementBalance }}
              · Closing difference {{ calc.residual }} {{ calc.currency }}</p>
          }
          @if (p.body.create; as create) {
            <p>{{ create.asOfDate }}</p>
            <ul>@for (item of create.items; track item.stableItemId) {
              <li>{{ item.itemType }} · {{ item.sourceReference }} · {{ item.signedAmount }}</li>
            }</ul>
          }
          @if (p.body.review; as review) { <p>{{ review.conclusion }}</p> }
          <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)">
            I reviewed the exact closing comparison and its limits.</label>
          <button type="button" [disabled]="busy() || !assent()" (click)="execute()">
            {{ p.action === 'CREATE' ? 'Record reviewed closing comparison' : 'Record independent closing approval' }}
          </button>
          <button type="button" [disabled]="busy()" (click)="cancel()">Cancel closing preview</button>
        </section>
      }
      @if (pending()) {
        <p role="alert">Do not submit again. Check the original actor receipt in this tab.</p>
        <button type="button" [disabled]="busy()" (click)="recover()">Check original closing-comparison receipt</button>
      }
      @if (notice()) { <p role="status">{{ notice() }}</p> }
    </section>
  `,
  styles: `section,fieldset{margin-block:1rem}label{display:block;margin:.5rem}button{margin:.35rem}li{margin:.8rem 0}`,
})
export class NativeBankReconciliation {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly id = routeGuid();
  private readonly base = computed(() => this.id() ? `/api/ui/engagements/${this.id()}/fieldwork/bank-reconciliations` : null);
  private readonly selection = signal<string | null>(null);
  protected readonly offset = signal(0);
  protected readonly itemOffset = signal(0);
  protected readonly state = this.api.resource(() => {
    const base = this.base(), selection = this.selection();
    return base ? base + '/command-state' + (selection ? '?reconciliationId=' + selection : '') : null;
  }, (raw, path) => {
    const s = bankReconciliationState(raw, path);
    if (s.engagementId !== this.id() || (s.record?.id ?? null) !== this.selection()) throw new Error('Wrong closing scope');
    return s;
  });
  private readonly inspection = signal<{ owner: string; allowed: boolean } | null>(null);
  protected readonly list = this.api.resource(() => this.state.data()?.canInspectReconciliations
    || this.inspection()?.owner === this.owner() && this.inspection()?.allowed
      ? `${this.base()}?offset=${this.offset()}&limit=25` : null, (raw, path) => {
    const list = closingReconciliationPage(raw, path);
    if (list.engagementId !== this.id() || list.offset !== this.offset() || list.limit !== 25) throw new Error('Wrong closing page');
    return list;
  });
  protected readonly detail = this.api.resource(() => this.selection() && this.inspection()?.owner === this.owner() && this.inspection()?.allowed
    ? `${this.base()}/${this.selection()}?offset=${this.itemOffset()}&limit=100` : null, (raw, path) => {
    const detail = closingReconciliationDetail(raw, path);
    if (detail.engagementId !== this.id() || detail.reconciliation.id !== this.selection() || detail.offset !== this.itemOffset() || detail.limit !== 100)
      throw new Error('Wrong closing comparison');
    return detail;
  });
  protected readonly ledgerId = signal('');
  protected readonly statementId = signal('');
  protected readonly ledgerChoices = computed(() => this.state.data()?.sources.filter(s => s.scheduleType === 'BANK_LEDGER') ?? []);
  private readonly ledger = computed(() => this.ledgerChoices().find(s => s.id === this.ledgerId()));
  protected readonly statementChoices = computed(() => {
    const l = this.ledger();
    if (!l) return [];
    return this.state.data()?.sources.filter(s => s.scheduleType === 'BANK_STATEMENT' && s.id !== l.id &&
      s.sourceHash !== l.sourceHash && s.periodId === l.periodId && s.accountCode === l.accountCode &&
      s.entityIdentifier === l.entityIdentifier && s.asOfDate === l.asOfDate && s.signedControlTotal === l.signedControlTotal) ?? [];
  });
  protected readonly statement = computed(() => this.statementChoices().find(s => s.id === this.statementId()));
  protected conclusion = '';
  protected readonly busy = signal(false);
  protected readonly assent = signal(false);
  protected readonly notice = signal('');
  private readonly proposed = signal<Intent | null>(null);
  private readonly unresolved = signal<Intent | null>(null);
  protected readonly preview = computed(() => this.proposed()?.owner === this.owner() ? this.proposed() : null);
  protected readonly pending = computed(() => this.unresolved()?.owner === this.owner() ? this.unresolved() : null);
  protected readonly blocked = computed(() => this.busy() || !!this.preview() || !!this.pending());
  private owner() {
    const actor = this.session.staffScopeKey(), id = this.id();
    return actor && id ? actor + '/' + id : null;
  }
  protected setLedger(id: string) { this.ledgerId.set(id); this.statementId.set(''); }
  protected chooseRecord(id: string | null) {
    const owner = this.owner(), s = this.state.data();
    if (!owner || !s?.canInspectReconciliations || this.blocked()) return;
    this.inspection.set({ owner, allowed: true });
    this.conclusion = '';
    this.itemOffset.set(0);
    this.selection.set(id);
  }
  protected cancel() { if (!this.busy()) { this.proposed.set(null); this.assent.set(false); } }
  protected async prepare(action: 'CREATE' | 'REVIEW') {
    const base = this.base(), owner = this.owner(), actor = this.session.current(), s = this.state.data();
    if (!base || !owner || !s || !actor?.staff || this.blocked()) return;
    const body: Request = { requestId: crypto.randomUUID(), expectedGeneration: s.expectedGeneration, reviewBasis: s.reviewBasis };
    let suffix: string;
    const ledger = this.ledger(), statement = this.statement();
    if (action === 'CREATE') {
      if (!s.canCreate || !ledger?.asOfDate || !statement) return;
      const items = [...ledger.reconciliationItems, ...statement.reconciliationItems];
      if (new Set(items.map(item => item.stableItemId)).size !== items.length) return;
      body.create = { procedureId: null, ledgerScheduleId: ledger.id, statementScheduleId: statement.id, asOfDate: ledger.asOfDate,
        items };
      suffix = '/create';
    } else {
      const conclusion = this.conclusion.trim(), record = s.record, view = this.detail.data();
      if (!s.canReview || !record || !view || record.id !== view.reconciliation.id || record.createdByUserId === actor.userId ||
          record.status !== 'RECONCILED' || !conclusion || conclusion.length > 4000) return;
      body.review = { reconciliationId: record.id, decision: 'APPROVED', conclusion };
      suffix = '/' + record.id + '/review';
    }
    this.busy.set(true); this.notice.set('');
    try {
      const result = await this.api.command(base + suffix + '/preview', body);
      if (owner !== this.owner()) return;
      if (!result.ok) { this.notice.set(result.message); return; }
      const proof = bankReconciliationPreview(result.value, 'closing preview');
      if (!proof.canProceed || proof.blockers.length || proof.action !== action || proof.requestId !== body.requestId ||
          proof.reviewBasis !== body.reviewBasis || proof.expectedGeneration !== body.expectedGeneration ||
          this.state.data()?.reviewBasis !== body.reviewBasis ||
          (action === 'CREATE'
            ? !proof.calculated || proof.calculated.ledgerBalance !== ledger?.signedControlTotal ||
              proof.calculated.statementBalance !== statement?.signedControlTotal || proof.calculated.status !== 'RECONCILED'
            : proof.currentRecord?.id !== body.review?.reconciliationId ||
              JSON.stringify(proof.currentRecord)!==JSON.stringify(s.record)))
        throw new Error('The exact closing proof did not match.');
      this.proposed.set({ owner, actorId: actor.userId, epoch: actor.generation, clientId: s.clientId, action, body, proof, suffix });
      this.assent.set(false);
    } catch { if (owner === this.owner()) this.notice.set('The exact closing preview could not be verified. Nothing was recorded.'); }
    finally { this.busy.set(false); }
  }
  private finish(p: Intent, receipt: Receipt) {
    const record = receipt.result;
    const create = p.body.create, review = p.body.review, original = p.proof.currentRecord;
    if (receipt.engagementId !== this.id() || receipt.clientId !== p.clientId ||
        receipt.actorId !== p.actorId || receipt.actorEpoch !== p.epoch || receipt.action !== p.action ||
        receipt.requestId !== p.body.requestId || receipt.requestHash !== p.proof.requestHash ||
        receipt.reviewBasis !== p.proof.reviewBasis || record.inputGeneration !== p.proof.expectedGeneration ||
        (create ? record.ledgerScheduleId !== create.ledgerScheduleId || record.statementScheduleId !== create.statementScheduleId ||
          record.asOfDate !== create.asOfDate || record.createdByUserId !== p.actorId ||
          record.items.length !== create.items.length || create.items.some(i => !record.items.some(j => Object.entries(i).every(([key, value]) => j[key as keyof typeof j] === value)))
          : !review || record.id !== review.reconciliationId || record.reviewedByUserId !== p.actorId ||
            record.conclusion !== review.conclusion || record.ledgerScheduleId !== original?.ledgerScheduleId ||
            record.statementScheduleId !== original?.statementScheduleId))
      throw new Error('The actor receipt did not match.');
    this.unresolved.set(null);
    this.notice.set(receipt.action === 'CREATE' ? 'Verified the original closing-comparison receipt.' : 'Verified the independent closing approval receipt.');
    this.state.reload(); this.list.reload(); this.detail.reload();
  }
  protected async execute() {
    const p = this.preview(), base = this.base();
    if (!p || !base || !this.assent() || this.busy() || this.pending() || this.state.data()?.reviewBasis !== p.proof.reviewBasis) return;
    this.busy.set(true); this.unresolved.set(p); this.proposed.set(null); this.assent.set(false);
    try {
      const result = await this.api.command(base + p.suffix, { ...p.body, expectedRequestHash: p.proof.requestHash, reviewed: true });
      if (p.owner !== this.owner()) return;
      if (!result.ok) {
        this.notice.set(result.unknown ? 'The response was lost. Check the original closing-comparison receipt.' : result.message);
        if (!result.unknown && result.code !== 'idempotency.conflict') this.unresolved.set(null);
        return;
      }
      this.finish(p, bankReconciliationReceipt(result.value, 'closing receipt'));
    } catch {
      if (p.owner === this.owner()) this.notice.set('The outcome is uncertain. Check the original closing-comparison receipt.');
    } finally { this.busy.set(false); }
  }
  protected async recover() {
    const p = this.pending(), base = this.base();
    if (!p || !base || this.busy()) return;
    this.busy.set(true);
    try {
      const found = await this.api.get(`${base}/receipts/${p.body.requestId}?requestHash=${p.proof.requestHash}&action=${p.action}`,
        bankReceiptLookup(bankReconciliationReceipt));
      if (p.owner !== this.owner()) return;
      if (!found) throw new Error('No retained actor receipt.');
      this.finish(p, found);
    } catch {
      if (p.owner === this.owner()) this.notice.set('The original receipt has not been verified. Do not submit again.');
    } finally { this.busy.set(false); }
  }
}
