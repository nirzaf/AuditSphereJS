import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { glCutAck, glCutLookup, glCutProof, glCutState, glUnits, type GlCutAction } from './native-gl-cutoff-contracts';

type World = ReturnType<typeof glCutState>;
type Schedule = World['schedules'][number];
type Selection = World['selections'][number];
type Txn = Selection['items'][number];
type ActionFields = Record<string, string | string[] | number | null>;
type Proof = ReturnType<typeof glCutProof>;
type Prepared = { owner: string; actorId: string; actorEpoch: string; action: GlCutAction; fields: ActionFields; proof: Proof;
  sourceDigest: string; scheduleId: string | null; selectionId: string | null; selectionItemId: string | null; };
type Active = { prepared: Prepared; verifiedCutOffId?: string };
type Editor = { selection: Selection; item: Txn; work: string };

@Component({
  selector: 'audit-native-gl-cutoff',
  imports: [FormsModule],
  template: `
    <main class="workspace">
      <h1>GL transaction date cut-off</h1>
      <p>This compares the booking date with the document date reported in the imported general ledger.
        The document itself, shipment and receipt dates are not verified. This does not reconcile a balance, clear an exception, or support an audit opinion.</p>
      @if (workspace.error()) { <p role="alert">{{ workspace.error() }}</p> }
      @if (workspace.data(); as ws) {
        @if (ws.canPrepare) {
          <fieldset [disabled]="locked()">
            <legend>Prepare a single-account GL schedule</legend>
            <label>Current accepted GL source
              <select [ngModel]="sourceChoice()" (ngModelChange)="sourceChoice.set($event)">
                <option value="">Choose account and as-of date</option>
                @for (s of ws.eligibleSources; track s.periodId + '/' + s.accountCode) {
                  <option [value]="s.periodId + '/' + s.accountCode">{{ s.accountCode }} · {{ s.accountName }} · {{ s.asOfDate }}</option>
                }
              </select>
            </label>
            <button type="button" [disabled]="!sourceChoice()" (click)="prepareSchedule()">Preview GL schedule</button>
          </fieldset>
        }
        <section aria-label="Current authorized GL schedules">
          <h2>GL source schedules</h2>
          @if (!ws.schedules.length) { <p>No current eligible source schedules are visible. Other fieldwork is not assessed here.</p> }
          @for (s of ws.schedules; track s.scheduleId) {
            <section [attr.data-schedule-id]="s.scheduleId">
              <h3>{{ s.accountCode }} · {{ s.asOfDate }} · {{ s.status }}</h3>
              <p>{{ s.populationCount }} imported GL rows · {{ s.currency }}</p>
              @if (s.canApprove && ws.canReview) {
                <label>Independent GL schedule approval conclusion
                  <textarea maxlength="4000" [disabled]="locked()" [ngModel]="note(s.scheduleId)" (ngModelChange)="setNote(s.scheduleId, $event)"></textarea>
                </label>
                <button type="button" [disabled]="locked() || !note(s.scheduleId).trim()" (click)="approveSchedule(s)">Preview GL schedule approval</button>
              }
            </section>
          }
        </section>
        @if (ws.canPrepare && proceduresReady()) {
          <fieldset [disabled]="locked()">
            <legend>Prepare deterministic key-item transaction selection</legend>
            <label>Independently approved GL schedule
              <select [ngModel]="scheduleChoice()" (ngModelChange)="scheduleChoice.set($event)">
                <option value="">Choose approved schedule</option>
                @for (s of approvedSchedules(); track s.scheduleId) {
                  <option [value]="s.scheduleId">{{ s.accountCode }} · {{ s.asOfDate }} · {{ s.populationCount }} rows</option>
                }
              </select>
            </label>
            <label>Current applicable procedure
              <select [ngModel]="procedureChoice()" (ngModelChange)="procedureChoice.set($event)">
                <option value="">Choose a procedure</option>
                @for (p of ws.procedures; track p.procedureId) { <option [value]="p.procedureId">{{ p.code }} · {{ p.title }}</option> }
              </select>
            </label>
            <label>Absolute amount threshold <input [(ngModel)]="threshold" inputmode="decimal" maxlength="21"></label>
            <label>Tolerable misstatement <input [(ngModel)]="tolerable" inputmode="decimal" maxlength="21"></label>
            <label>Transaction selection rationale <textarea [(ngModel)]="rationale" maxlength="4000"></textarea></label>
            <p>Enter exact positive amounts with six decimals. The preview contains every row whose absolute signed value meets the threshold. Tolerable misstatement is set for this sample and cannot exceed performance materiality.</p>
            <button type="button" [disabled]="!scheduleChoice() || !procedureChoice()" (click)="sample()">Preview key-item GL selection</button>
          </fieldset>
        }
        <section aria-label="Current selected GL transactions">
          <h2>Retained transaction selections</h2>
          @if (!ws.selections.length) { <p>No eligible selections in this scope.</p> }
          @for (s of ws.selections; track s.selectionId) {
            <section [attr.data-selection-id]="s.selectionId">
              <h3>Selection {{ s.status }} · {{ s.selectedCount }} transactions</h3>
              @if (s.tolerableMisstatement; as tm) { <p>Tolerable misstatement {{ tm }}</p> }
              @if (s.canReview && ws.canReview) {
                <label>Independent transaction selection review conclusion
                  <textarea maxlength="4000" [disabled]="locked()" [ngModel]="note(s.selectionId)" (ngModelChange)="setNote(s.selectionId, $event)"></textarea>
                </label>
                <button type="button" [disabled]="locked() || !note(s.selectionId).trim()" (click)="reviewSelection(s)">Preview transaction selection review</button>
              }
              <ul>
                @for (i of s.items; track i.selectionItemId) {
                  <li [attr.data-selection-item-id]="i.selectionItemId">
                    <strong>{{ i.stableRowId }}</strong> · Signed GL amount {{ i.signedAmount }} QAR
                    <p>Booked {{ i.postingDate }} · Reported document date {{ i.documentDate }}</p>
                    @if (i.cutOff; as retained) {
                      <p>{{ retained.isCutOffException ? 'Date discrepancy recorded' : 'No date discrepancy in these two imported dates' }} · Revision {{ retained.revision }}</p>
                      <p>Cut-off record <code>{{ retained.cutOffTestId }}</code></p>
                    }
                    @if (s.status === 'REVIEWED' && i.canRecordCutOff && !i.cutOff && i.documentDate > i.periodEndDate) {
                      <button type="button" [disabled]="locked()" (click)="openEditor(s, i)">Open date-only cut-off</button>
                    }
                  </li>
                }
              </ul>
            </section>
          }
        </section>
        @if (editor(); as edit) {
          <fieldset [disabled]="locked()">
            <legend>Document reported dates for this approved selection item</legend>
            <p>Period end {{ edit.item.periodEndDate }} · Booked {{ edit.item.transactionDate }} · Reported document date {{ edit.item.documentDate }}</p>
            <p>Evidence reference: <code>{{ edit.item.evidenceReference }}</code>. No shipment or delivery evidence is assessed.</p>
            <label>Cut-off work performed
              <textarea maxlength="4000" [ngModel]="edit.work" (ngModelChange)="writeWork($event)"></textarea>
            </label>
            <button type="button" [disabled]="!edit.work.trim()" (click)="prepareCutOff(edit)">Preview date-only cut-off</button>
          </fieldset>
        }
        @if (preview(); as chosen) {
          <section aria-label="Exact GL cut-off workflow preview">
            <h2>Review the exact data and action</h2>
            <p>{{ actionLabel(chosen.action) }} · Source SHA-256 <code>{{ chosen.sourceDigest }}</code></p>
            @if (chosen.proof.cutOff; as c) {
              <p>Period end {{ c.periodEndDate }} · Booked {{ c.transactionDate }} · Reported document date {{ c.documentDate }}</p>
              <p>{{ c.isCutOffException ? 'These imported dates cross the reporting period end.' : 'These imported dates do not cross the reporting period end.' }}</p>
              <p>Stored evidence reference <code>{{ c.evidenceReferences[0] }}</code></p>
            }
            @let viewRows = chosen.proof.selection?.items ?? chosen.proof.schedule?.rows ?? [];
            @if (viewRows.length) {
              <table><caption>Exact imported GL rows in this preview</caption>
                <thead><tr><th>Stable row</th><th>Booked</th><th>Reported document date</th><th>Signed amount (QAR)</th></tr></thead>
                <tbody>@for (row of viewRows; track row.sourceRowId) {
                  <tr><td>{{ row.stableRowId }}</td><td>{{ row.postingDate }}</td><td>{{ row.documentDate }}</td><td>{{ row.signedAmount }}</td></tr>
                }</tbody></table>
            }
            @if (chosen.fields['conclusion'] ?? chosen.fields['workPerformed'] ?? chosen.fields['rationale']; as text) { <p>{{ text }}</p> }
            @if (chosen.fields['tolerableMisstatement']; as tm) { <p>Tolerable misstatement {{ tm }}</p> }
            <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)">
              I reviewed this exact GL source, action and its limitations.</label>
            <button type="button" [disabled]="busy() || !assent()" (click)="execute()">{{ actionLabel(chosen.action) }}</button>
            <button type="button" [disabled]="busy()" (click)="cancel()">Cancel reviewed preview</button>
          </section>
        }
        @if (pending()) {
          <p role="alert">Do not send the decision again. Check the exact original actor receipt.</p>
          <button type="button" [disabled]="busy()" (click)="recover()">Check original GL workflow receipt</button>
        }
      }
      @if (notice()) { <p role="status">{{ notice() }}</p> }
    </main>
  `,
  styles: `.workspace{max-width:76rem;margin:auto;padding:1.25rem}section,fieldset{margin-block:1rem}label{display:block;margin:.6rem}
  code{overflow-wrap:anywhere}button{margin:.3rem}th,td{text-align:start;padding:.35rem}table{display:block;overflow:auto}`,
})
export class NativeGlCutoff {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly id = routeGuid();
  private readonly base = computed(() => this.id() ? `/api/ui/engagements/${this.id()}/native-gl-cutoff` : null);
  protected readonly workspace = this.api.resource(this.base, (raw, p) => {
    const x = glCutState(raw,p);
    if (x.engagementId !== this.id()) throw new Error('Wrong authorized engagement.');
    return x;
  });
  protected readonly sourceChoice = signal('');
  protected readonly scheduleChoice = signal('');
  protected readonly procedureChoice = signal('');
  protected readonly notes = signal<Record<string,string>>({});
  protected readonly approvedSchedules = computed(() => this.workspace.data()?.schedules.filter(s => s.status === 'APPROVED') ?? []);
  protected readonly proceduresReady = computed(() => !!this.approvedSchedules().length && !!this.workspace.data()?.procedures.length);
  protected threshold = '';
  protected rationale = '';
  protected tolerable = '';
  protected readonly editor = signal<Editor | null>(null);
  protected readonly busy = signal(false);
  protected readonly assent = signal(false);
  protected readonly notice = signal('');
  private readonly confirmation = signal<Prepared | null>(null);
  private readonly unresolved = signal<Active | null>(null);
  protected readonly preview = computed(() => this.confirmation()?.owner === this.owner() ? this.confirmation() : null);
  protected readonly pending = computed(() => this.unresolved()?.prepared.owner === this.owner() ? this.unresolved() : null);
  protected readonly locked = computed(() => this.busy() || !!this.preview() || !!this.pending());
  private owner() { const a = this.session.staffScopeKey(), g = this.id(); return a && g ? a + '/' + g : null; }
  protected note(id: string | null) { return id ? this.notes()[id] ?? '' : ''; }
  protected setNote(id: string | null, note: string) { if (id) this.notes.update(old => ({...old,[id]:note})); }
  protected actionLabel(a: GlCutAction) {
    return { PREPARE_SCHEDULE:'Record GL source schedule', APPROVE_SCHEDULE:'Approve this GL schedule', SAMPLE:'Record reviewed key-item GL selection',
      REVIEW_SELECTION:'Approve this transaction selection', RECORD_CUTOFF:'Record exact date-only cut-off' }[a];
  }
  protected prepareSchedule() {
    const ws = this.workspace.data(), chosen = ws?.eligibleSources.find(s => s.periodId + '/' + s.accountCode === this.sourceChoice());
    if (!ws?.canPrepare || !chosen) return;
    return this.prepare('PREPARE_SCHEDULE', { periodId:chosen.periodId, accountCode:chosen.accountCode, asOfDate:chosen.asOfDate });
  }
  protected approveSchedule(s: Schedule) {
    const conclusion = this.note(s.scheduleId).trim();
    if (!s.scheduleId || !s.canApprove || !conclusion || conclusion.length > 4000) return;
    return this.prepare('APPROVE_SCHEDULE', {scheduleId:s.scheduleId,conclusion}, s);
  }
  protected sample() {
    const s = this.approvedSchedules().find(s => s.scheduleId === this.scheduleChoice());
    const p = this.workspace.data()?.procedures.find(p => p.procedureId === this.procedureChoice());
    const threshold = this.threshold.trim(), tolerableMisstatement = this.tolerable.trim(), rationale = this.rationale.trim();
    const exact = (value: string) => /^(?:0|[1-9]\d{0,12})\.\d{6}$/.test(value) && value !== '0.000000';
    if (!s?.scheduleId || !p || !exact(threshold) || !exact(tolerableMisstatement) ||
        !rationale || rationale.length > 4000) {
      this.notice.set('Select an exact current scope, positive six-decimal threshold and tolerable misstatement, and a rationale.');
      return;
    }
    return this.prepare('SAMPLE', {scheduleId:s.scheduleId,procedureId:p.procedureId,keyItemThreshold:threshold,tolerableMisstatement,rationale}, s);
  }
  protected reviewSelection(s: Selection) {
    const approved = this.approvedSchedules().find(candidate => candidate.scheduleId === s.scheduleId);
    const conclusion = this.note(s.selectionId).trim();
    if (!s.selectionId || s.status !== 'SUBMITTED' || !s.canReview || !approved || !conclusion || conclusion.length > 4000) return;
    return this.prepare('REVIEW_SELECTION', {selectionId:s.selectionId,decision:'REVIEWED',conclusion}, approved, s);
  }
  protected openEditor(selection: Selection, item: Txn) {
    if (this.locked() || selection.status !== 'REVIEWED' || !item.canRecordCutOff || item.cutOff || item.documentDate <= item.periodEndDate) return;
    this.editor.set({selection,item,work:''});
  }
  protected writeWork(work: string) { this.editor.update(d => d ? {...d,work} : null); }
  protected prepareCutOff(edit: Editor) {
    const approved = this.approvedSchedules().find(s => s.scheduleId === edit.selection.scheduleId);
    const selection = this.workspace.data()?.selections.find(s => s.selectionId === edit.selection.selectionId);
    const item = selection?.items.find(i => i.selectionItemId === edit.item.selectionItemId);
    const workPerformed = edit.work.trim();
    if (!approved || selection?.status !== 'REVIEWED' || !item?.selectionItemId || !item.canRecordCutOff || item.cutOff || item.documentDate <= item.periodEndDate ||
        !workPerformed || workPerformed.length > 4000) return;
    return this.prepare('RECORD_CUTOFF', { selectionItemId:item.selectionItemId, periodEndDate:item.periodEndDate,
      transactionDate:item.transactionDate, documentDate:item.documentDate, shipReceiveDate:null, workPerformed,
      evidenceReferences:item.evidenceReferences, expectedRevision:0 }, approved, selection, item);
  }
  protected cancel() { if (!this.busy()) { this.confirmation.set(null); this.assent.set(false); } }
  private async prepare(action: GlCutAction, fields: ActionFields, known?: Schedule, selected?: Selection, item?: Txn) {
    const owner = this.owner(), actor = this.session.current(), base = this.base();
    if (!owner || !actor?.staff || !base || this.locked()) return;
    const requestId = crypto.randomUUID();
    this.busy.set(true); this.notice.set('');
    try {
      const out = await this.api.command(base + '/preview', { action, requestId, fields });
      if (owner !== this.owner()) return;
      if (!out.ok) { this.notice.set(out.message); return; }
      const p = glCutProof(out.value, 'GL cut-off preview');
      if (p.action !== action || p.requestId !== requestId || p.engagementId !== this.id() ||
          Object.keys(p.fields).length !== Object.keys(fields).length ||
          Object.entries(fields).some(([key,value]) => JSON.stringify(value) !== JSON.stringify(p.fields[key])))
        throw new Error('Ambiguous preview fields.');
      const s = p.schedule ?? known, n = p.selection, c = p.cutOff;
      if (!s || (known && (s.scheduleId !== known.scheduleId || s.sourceDigest !== known.sourceDigest)) ||
          (action === 'PREPARE_SCHEDULE' && (s.scheduleId !== null || s.periodId !== fields['periodId'] ||
            s.accountCode !== fields['accountCode'] || s.asOfDate !== fields['asOfDate'] || s.status !== 'DRAFT')) ||
          (action === 'SAMPLE' && (!n || n.selectionId !== null || n.scheduleId !== s.scheduleId ||
            n.procedureId !== fields['procedureId'] || n.status !== 'SUBMITTED' || n.sourceDigest !== s.sourceDigest ||
            n.items.some(i => i.selectionItemId !== null ||
              !s.rows.some(r => Object.entries(r).every(([key,value]) => value === i[key as keyof typeof r]))) ||
            n.items.map(i => i.sourceRowId).sort().join(',') !==
              s.rows.filter(r => glUnits(r.signedAmount) >= glUnits(String(fields['keyItemThreshold']))).map(r => r.sourceRowId).sort().join(','))) ||
          (action === 'REVIEW_SELECTION' && (!selected || !n || n.status !== 'SUBMITTED' || n.selectionId !== selected.selectionId ||
            n.sourceDigest !== s.sourceDigest || n.items.length !== selected.items.length ||
            n.items.some((i,j) => Object.entries(selected.items[j]).some(([key,value]) =>
              ['sourceRowId','journalId','stableRowId','postingDate','documentDate','signedAmount','evidenceReference'].includes(key) && value !== i[key as keyof typeof i])) || n.items.map(i => i.selectionItemId).join(',') !== selected.items.map(i => i.selectionItemId).join(','))) ||
          (action === 'RECORD_CUTOFF' && (!c?.isCutOffException || !item || c.selectionItemId !== item.selectionItemId || c.periodEndDate !== item.periodEndDate ||
            c.transactionDate !== item.transactionDate || c.documentDate !== item.documentDate ||
            c.evidenceReferences[0] !== item.evidenceReference)))
        throw new Error('Wrong retained GL source.');
      this.confirmation.set({ owner, actorId:actor.userId, actorEpoch:actor.generation, action, fields, proof:p, sourceDigest:s.sourceDigest,
        scheduleId:s.scheduleId, selectionId:selected?.selectionId ?? null, selectionItemId:item?.selectionItemId ?? null });
      this.assent.set(false);
    } catch { if (owner === this.owner()) this.notice.set('The exact current GL preview did not verify. No record was created.'); }
    finally { this.busy.set(false); }
  }
  protected async execute() {
    const p = this.preview(), base = this.base();
    if (!p || !base || !this.assent() || this.busy() || this.pending()) return;
    const active: Active = { prepared:p };
    this.busy.set(true); this.unresolved.set(active); this.confirmation.set(null); this.assent.set(false);
    try {
      const proof = {requestId:p.proof.requestId,reviewBasis:p.proof.reviewBasis,expectedRequestHash:p.proof.requestHash,reviewed:true};
      const ownFields = Object.fromEntries(Object.entries(p.fields).filter(([key]) => key !== 'selectionItemId'));
      const outcome = p.action === 'RECORD_CUTOFF'
        ? await this.api.command(`/api/ui/selection-items/${p.selectionItemId}/cut-off-test`, {...ownFields,...proof})
        : await this.api.command(base + '/actions', {...proof,action:p.action,fields:p.fields});
      if (p.owner !== this.owner()) return;
      if (!outcome.ok) {
        this.notice.set(outcome.unknown ? 'The response was lost. Check the exact original actor receipt.' : outcome.message);
        if (!outcome.unknown && outcome.code !== 'idempotency.conflict') this.unresolved.set(null);
        return;
      }
      if (p.action === 'RECORD_CUTOFF') {
        const ack = glCutAck(outcome.value, 'GL cut-off acknowledgement'), expected = p.proof.cutOff;
        if (!expected || ack.selectionItemId !== p.selectionItemId || ack.periodEndIndicator !== expected.periodEndIndicator ||
            ack.isCutOffException !== expected.isCutOffException) throw new Error('Incorrect source acknowledgement.');
        active.verifiedCutOffId = ack.cutOffTestId;
      }
      await this.getReceipt(active);
    } catch { if (p.owner === this.owner()) this.notice.set('The outcome is uncertain. Check the exact original actor receipt.'); }
    finally { this.busy.set(false); }
  }
  protected async recover() {
    const p = this.pending();
    if (!p || this.busy()) return;
    this.busy.set(true);
    try { await this.getReceipt(p); }
    catch { if (p.prepared.owner === this.owner()) this.notice.set('The exact original receipt was not verified. Do not submit again.'); }
    finally { this.busy.set(false); }
  }
  private async getReceipt(active: Active) {
    const p = active.prepared, base = this.base();
    if (!base) return;
    const found = await this.api.get(`${base}/receipts/${p.proof.requestId}?requestHash=${p.proof.requestHash}`,glCutLookup), r = found.receipt;
    if (p.owner !== this.owner()) return;
    const status = {PREPARE_SCHEDULE:'DRAFT',APPROVE_SCHEDULE:'APPROVED',SAMPLE:'SUBMITTED',REVIEW_SELECTION:'REVIEWED',RECORD_CUTOFF:'RECORDED'}[p.action];
    if (!found.found || !r || r.engagementId !== this.id() || r.actorUserId !== p.actorId || r.actorEpoch !== p.actorEpoch ||
        r.action !== p.action || r.requestId !== p.proof.requestId || r.requestHash !== p.proof.requestHash || r.reviewBasis !== p.proof.reviewBasis ||
        r.sourceDigest !== p.sourceDigest || r.status !== status || !r.scheduleId || (p.scheduleId !== null && r.scheduleId !== p.scheduleId) ||
        (p.selectionId !== null && r.selectionId !== p.selectionId) || (p.action === 'SAMPLE' && !r.selectionId) ||
        (p.action === 'RECORD_CUTOFF' && (!r.cutOffTestId || r.selectionItemId !== p.selectionItemId ||
          (active.verifiedCutOffId && r.cutOffTestId !== active.verifiedCutOffId))))
      throw new Error('Mismatched exact durable actor receipt.');
    this.unresolved.set(null); this.editor.set(null);
    this.notice.set(p.action === 'RECORD_CUTOFF' ? 'Verified the original date-only cut-off receipt.' : 'Verified the original GL workflow receipt.');
    this.workspace.reload();
  }
}
