import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, applyEach, disabled, form, hidden, maxLength, min, minLength, pattern, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, routeGuid } from '../../core/api';
import { arr, bool, date, dec, guid, instant, nat, nullable, obj, oneOf, sha256, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

const METHODS = { MONETARY_UNIT: 'Monetary unit sample', SYSTEMATIC: 'Systematic sample', STRATIFIED: 'Sample in groups' } as const;
type Method = keyof typeof METHODS;
const STATUS = { TESTING: 'Being tested', TO_REVIEW: 'Waits for review', ACCEPTED: 'Accepted', RETURNED: 'Returned', WITHDRAWN: 'Withdrawn' } as const;
const side = oneOf('DEBIT', 'CREDIT');
const plan = obj({ method: oneOf('MONETARY_UNIT', 'SYSTEMATIC', 'STRATIFIED') });
const selectionShape = { populationCount: nat, eligibleCount: nat, eligibleTotal: dec, oppositeCount: nat, oppositeTotal: dec, zeroCount: nat, start: nullable(str(40)), selectedCount: nat, selectedTotal: dec,
  strata: arr(obj({ name: str(100), count: nat, total: dec, selected: nat }), 10) };
const entryShape = { journal: str(200), document: str(200), party: str(200), postingDate: date, amount: dec, stratum: nullable(str(100)), reason: str(300) };
const sampleShape = { id: guid, basis: sha256, untested: nat, status: oneOf('TESTING', 'TO_REVIEW', 'ACCEPTED', 'RETURNED', 'WITHDRAWN'), replaced: bool, procedureCode: str(40), procedureTitle: str(500),
  accountCode: str(100), side, plan, objective: str(1000), rationale: str(2000), tolerable: dec, createdAt: instant, selection: obj(selectionShape),
  evaluation: obj({ tested: nat, deviations: nat, known: dec, projected: nullable(dec), strata: arr(obj({ name: str(100), tested: nat, deviations: nat, ratePercent: dec }), 10) }) };
export const sampleList = obj({ engagementId: guid, currency: str(3), hasLedger: bool, obstacle: nullable(str(1000)), canPrepare: bool, tolerableError: nullable(dec),
  accounts: arr(obj({ code: str(100), name: nullable(str(500)), debits: nat, credits: nat, debitTotal: dec, creditTotal: dec }), 2000),
  procedures: arr(obj({ id: guid, code: str(40), title: str(500) }), 2000), samples: arr(obj(sampleShape), 200) });
export const samplePreview = obj({ digest: sha256, ...selectionShape, items: arr(obj(entryShape), 100) });
export const sampleDetail = obj({ ...sampleShape, currency: str(3), createdBy: nullable(str(400)), canTest: bool, canDecide: bool,
  items: arr(obj({ id: guid, ordinal: nat, ...entryShape, revision: nat, result: nullable(obj({ deviation: bool, auditedAmount: nullable(dec), workPerformed: str(4000), evidenceReference: str(1000),
    testedBy: nullable(str(400)), testedAt: instant })) }), 2000),
  decisions: arr(obj({ decision: oneOf('ACCEPTED', 'RETURNED', 'WITHDRAWN'), comment: str(2000), decidedBy: nullable(str(400)), decidedAt: instant }), 500) });
type Detail = ReturnType<typeof sampleDetail>;
type Item = Detail['items'][number];

const AMOUNT = /^\s*\d{1,14}(\.\d{1,6})?\s*$/;
const emptyPlan = () => ({ procedureId: '', accountCode: '', side: 'DEBIT' as 'DEBIT' | 'CREDIT', method: 'MONETARY_UNIT' as Method, interval: '', size: 25,
  groups: [{ name: 'Small', from: '0', below: '', size: 25, all: false }, { name: 'Large', from: '', below: '', size: 1, all: true }], tolerable: '', objective: '', rationale: '' });
type PlanModel = ReturnType<typeof emptyPlan>;
/** What the server draws from. The last group has no upper end. */
export function planBody(m: PlanModel) {
  const plan = m.method === 'MONETARY_UNIT' ? { method: m.method, interval: m.interval.trim() } : m.method === 'SYSTEMATIC' ? { method: m.method, size: m.size }
    : { method: m.method, strata: m.groups.map(group => ({ name: group.name.trim(), from: group.from.trim(), below: group.below.trim() || null, size: group.all ? null : group.size })) };
  return { procedureId: m.procedureId, accountCode: m.accountCode, side: m.side, plan, tolerable: m.tolerable.trim(), objective: m.objective.trim(), rationale: m.rationale.trim() };
}
const noResult = () => ({ exception: false, audited: '', work: '', evidence: '' });
const PAGE = 50;

/** Samples of ledger entries (docs/parity D-P103): the draw, the test of every entry, and the review by somebody else. */
@Component({
  selector: 'audit-samples',
  imports: [FormField, MatButtonModule, RouterLink, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 44rem); gap: .75rem; }
    form > button { justify-self: start; }
    label:not(.check) { display: grid; gap: .25rem; min-width: 0; }
    input:not([type=checkbox]), select, textarea { box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    .group { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); gap: .5rem; align-items: end; padding-block: .5rem; border-block-start: 1px solid var(--mat-sys-outline-variant); }
    .row { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
    .scroll { overflow-x: auto; }
    td, p, dd { overflow-wrap: anywhere; }
    .number { text-align: end; white-space: nowrap; }
    dl { display: grid; grid-template-columns: minmax(8rem, auto) 1fr; gap: .25rem 1rem; } dt { font-weight: 600; } dd { margin: 0; }
  `,
  template: `
    <nav aria-label="Breadcrumb"><a [routerLink]="['/app/engagements', id(), 'audit-fieldwork']">Audit fieldwork</a> / <span>Samples</span></nav>
    <audit-page-header title="Samples of ledger entries" description="Choose an account and a method. The application draws the entries, you record what each one showed, and somebody else reviews the sample." />
    <audit-state [loading]="list.loading() || detail.loading() || busy()" [error]="list.error() || detail.error()" label="samples" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (list.data(); as d) {
      @if (d.obstacle) { <p role="status">{{ d.obstacle }}</p> }
      @if (!d.hasLedger) { <p role="status">A sample needs the general ledger of this year. Import it and let somebody else accept it.</p> }
      <section class="panel" aria-labelledby="sample-list"><h2 id="sample-list">Samples of this audit</h2>
        @if (d.samples.length) {
          <div class="scroll" role="region" aria-label="Samples of this audit" tabindex="0"><table><thead><tr><th scope="col">Procedure</th><th scope="col">Account</th><th scope="col">Method</th><th scope="col" class="number">Entries</th>
            <th scope="col" class="number">Not tested</th><th scope="col" class="number">Exceptions</th><th scope="col">Status</th><th scope="col">Sample</th></tr></thead><tbody>
            @for (s of d.samples; track s.id) {
              <tr><td>{{ s.procedureCode }} {{ s.procedureTitle }}</td><td>{{ s.accountCode }} {{ sides[s.side] }}</td><td>{{ methods[s.plan.method] }}</td><td class="number">{{ s.selection.selectedCount }}</td>
                <td class="number">{{ s.untested }}</td><td class="number">{{ s.evaluation.deviations }}</td><td>{{ statuses[s.status] }}@if (s.replaced) { (earlier ledger)}</td>
                <td><button matButton type="button" [disabled]="busy()" (click)="open(s.id)" [attr.aria-label]="'Open sample of ' + s.procedureCode + ', account ' + s.accountCode">Open</button></td></tr>
            }</tbody></table></div>
        } @else { <p>No sample was drawn yet.</p> }
        @if (d.canPrepare && d.hasLedger && !drawing()) { <button matButton="outlined" type="button" [disabled]="busy()" (click)="start()">Draw a sample</button> }
      </section>
      @if (drawing()) {
        <section class="panel" aria-labelledby="sample-plan"><h2 id="sample-plan">Draw a sample</h2>
          @if (!d.procedures.length) { <p>No procedure is open. Adopt the workprogram, or let the reviewer return a submitted procedure.</p> }
          <form aria-labelledby="sample-plan" (submit)="$event.preventDefault(); preview()">
            <label>Procedure <select [formField]="fields.procedureId"><option value="">Choose a procedure</option>@for (p of d.procedures; track p.id) { <option [value]="p.id">{{ p.code }} {{ p.title }}</option> }</select></label>
            <label>Ledger account <select [formField]="fields.accountCode"><option value="">Choose an account</option>@for (a of d.accounts; track a.code) { <option [value]="a.code">{{ a.code }} {{ a.name }}</option> }</select></label>
            <label>Entries to test <select [formField]="fields.side"><option value="DEBIT">Debit entries</option><option value="CREDIT">Credit entries</option></select></label>
            @if (chosen(); as c) { <p>{{ c.count }} entries, {{ c.total | money }} {{ d.currency }}. The other side is counted, but not part of this sample.</p> }
            <label>Method <select [formField]="fields.method">@for (m of methodKeys; track m) { <option [value]="m">{{ methods[m] }}</option> }</select></label>
            @switch (model().method) {
              @case ('MONETARY_UNIT') { <p>Large entries are more likely to be tested. Every entry of at least one interval is always tested.</p>
                <label>Interval in {{ d.currency }} <input inputmode="decimal" autocomplete="off" [formField]="fields.interval" /></label> }
              @case ('SYSTEMATIC') { <p>Every entry has the same chance. The entries are spread evenly over the year.</p>
                <label>Number of entries <input type="number" [formField]="fields.size" /></label> }
              @case ('STRATIFIED') { <p>Groups by amount, for a yes-or-no question such as an approval. Together the groups cover every amount.</p>
                @for (group of fields.groups; track $index) {
                  <div class="group" role="group" [attr.aria-label]="'Group ' + ($index + 1)">
                    <label>Name <input autocomplete="off" [formField]="group.name" /></label>
                    <label>From <input inputmode="decimal" autocomplete="off" [formField]="group.from" /></label>
                    <label>Below <input inputmode="decimal" autocomplete="off" [formField]="group.below" placeholder="no limit" /></label>
                    <label class="check"><input type="checkbox" [formField]="group.all" /> Test all</label>
                    @if (!model().groups[$index]!.all) { <label>Entries to test <input type="number" [formField]="group.size" /></label> }
                    <button matButton type="button" [disabled]="busy() || model().groups.length === 1" (click)="removeGroup($index)" [attr.aria-label]="'Remove group ' + ($index + 1)">Remove</button>
                  </div> }
                <div><button matButton type="button" [disabled]="busy() || model().groups.length > 9" (click)="addGroup()">Add a group</button></div> }
            }
            <label>Tolerable misstatement in {{ d.currency }} <input inputmode="decimal" autocomplete="off" [formField]="fields.tolerable" /></label>
            <label>What the sample shall show <textarea rows="2" [formField]="fields.objective"></textarea></label>
            <label>Why this method and size <textarea rows="2" [formField]="fields.rationale"></textarea></label>
            <div class="row"><button matButton="outlined" type="submit" [disabled]="busy() || fields().invalid()">Show the sample</button>
              <button matButton type="button" [disabled]="busy()" (click)="drawing.set(false)">Cancel</button></div>
          </form>
          @if (shown(); as p) {
            <h3>These entries would be tested</h3>
            <p>{{ p.selectedCount }} of {{ p.eligibleCount }} entries, {{ p.selectedTotal | money }} of {{ p.eligibleTotal | money }} {{ d.currency }}.
              Left out: {{ p.oppositeCount }} on the other side ({{ p.oppositeTotal | money }}) and {{ p.zeroCount }} without an amount.</p>
            @for (g of p.strata; track g.name) { <p>{{ g.name }}: {{ g.selected }} of {{ g.count }} entries.</p> }
            <div class="scroll" role="region" aria-label="Entries that would be tested" tabindex="0"><table><thead><tr><th scope="col">Date</th><th scope="col">Journal</th><th scope="col">Document</th><th scope="col" class="number">Amount</th><th scope="col">Why</th></tr></thead>
              <tbody>@for (e of p.items; track $index) { <tr><td>{{ e.postingDate }}</td><td>{{ e.journal }}</td><td>{{ e.document }}</td><td class="number">{{ e.amount | money }}</td><td>{{ e.reason }}</td></tr> }</tbody></table></div>
            @if (p.selectedCount > p.items.length) { <p>The first {{ p.items.length }} are shown.</p> }
            <p>The same ledger and plan always give the same entries. Nobody can choose them.</p>
            <label class="check"><input type="checkbox" [checked]="confirmed()" [disabled]="busy()" (change)="confirmed.set($any($event.target).checked)" /> The plan fits the procedure.</label>
            <button matButton="filled" type="button" [disabled]="busy() || !confirmed()" (click)="create(p.digest)">Keep this sample</button>
          }
        </section>
      }
    }
    @if (detail.data(); as s) {
      <section class="panel" aria-labelledby="sample-detail"><h2 id="sample-detail">{{ methods[s.plan.method] }} for {{ s.procedureCode }}, account {{ s.accountCode }}</h2>
        @if (s.replaced) { <p role="status">The ledger was replaced after this sample. It stays on record. The procedure needs a new one.</p> }
        <dl><dt>Status</dt><dd>{{ statuses[s.status] }}</dd><dt>Purpose</dt><dd>{{ s.objective }}</dd><dt>Reason</dt><dd>{{ s.rationale }}</dd>
          <dt>Drawn</dt><dd>{{ s.createdBy ?? 'Somebody who left' }}, {{ s.createdAt | dohaTime }}</dd>
          <dt>Population</dt><dd>{{ s.selection.eligibleCount }} {{ s.side === 'DEBIT' ? 'debit' : 'credit' }} entries, {{ s.selection.eligibleTotal | money }} {{ s.currency }}</dd>
          <dt>Tested</dt><dd>{{ s.evaluation.tested }} of {{ s.selection.selectedCount }}, {{ s.evaluation.deviations }} exceptions</dd>
          <dt>Known misstatement</dt><dd>{{ s.evaluation.known | money }} {{ s.currency }}</dd>
          @if (s.evaluation.projected !== null) { <dt>Projected misstatement</dt><dd>{{ s.evaluation.projected | money }} {{ s.currency }}, tolerable {{ s.tolerable | money }} {{ s.currency }}.
            This is an estimate for the whole population, without a level of confidence. The reviewer judges it.</dd> }
          @for (g of s.evaluation.strata; track g.name) { <dt>{{ g.name }}</dt><dd>{{ g.deviations }} exceptions in {{ g.tested }} tested entries ({{ g.ratePercent }}%)</dd> }</dl>
        @if (s.evaluation.deviations) { <p>Propose an adjustment, or record what stays wrong in the <a [routerLink]="['/app/engagements', id(), 'audit-fieldwork', 'uncorrected-differences']">register of uncorrected differences</a>.</p> }
        @for (r of s.decisions; track $index) { <p>{{ r.decision === 'ACCEPTED' ? 'Accepted' : r.decision === 'RETURNED' ? 'Returned' : 'Withdrawn' }} by {{ r.decidedBy ?? 'somebody who left' }}, {{ r.decidedAt | dohaTime }}: {{ r.comment }}</p> }
        <div class="scroll" role="region" aria-label="Entries of this sample" tabindex="0"><table><thead><tr>@if (s.canTest) { <th scope="col">Choose</th> }<th scope="col">No.</th><th scope="col">Date</th><th scope="col">Journal</th><th scope="col">Document</th><th scope="col">Party</th>
          <th scope="col" class="number">Amount</th><th scope="col">Why</th><th scope="col">Result</th></tr></thead><tbody>
          @for (e of shownItems(); track e.id) {
            <tr>@if (s.canTest) { <td><input type="checkbox" [checked]="picked().has(e.id)" [disabled]="busy()" (change)="pick(e.id, $any($event.target).checked)" [attr.aria-label]="'Choose entry ' + e.ordinal" /></td> }
              <td>{{ e.ordinal }}</td><td>{{ e.postingDate }}</td><td>{{ e.journal }}</td><td>{{ e.document }}</td><td>{{ e.party }}</td><td class="number">{{ e.amount | money }}</td><td>{{ e.reason }}</td>
              <td>@if (e.result; as r) { {{ r.deviation ? 'Exception' : 'In order' }}@if (r.auditedAmount !== null) {, should be {{ r.auditedAmount | money }}}. {{ r.workPerformed }} ({{ r.evidenceReference }}) {{ r.testedBy }} } @else { Not tested }</td></tr>
          }</tbody></table></div>
        @if (s.items.length > page) { <div class="row"><button matButton type="button" [disabled]="from() === 0" (click)="from.set(from() - page)">Previous entries</button><span>{{ from() + 1 }} to {{ last() }} of {{ s.items.length }}</span>
          <button matButton type="button" [disabled]="last() === s.items.length" (click)="from.set(from() + page)">Next entries</button></div> }
        @if (s.canTest) {
          <h3 id="sample-result">Record the result of {{ picked().size || 'the chosen' }} entries</h3>
          <form aria-labelledby="sample-result" (submit)="$event.preventDefault(); record(s)">
            <label class="check"><input type="checkbox" [formField]="result.exception" /> Exception: the entry is wrong or something is missing.</label>
            @if (resultModel().exception && picked().size < 2) { <label>Correct amount, if the amount is wrong <input inputmode="decimal" autocomplete="off" [formField]="result.audited" /></label> }
            <label>Work performed <textarea rows="2" [formField]="result.work"></textarea></label>
            <label>Evidence <input autocomplete="off" [formField]="result.evidence" placeholder="For example WP-REV-4, or File X-1, Box 3" /></label>
            <button matButton="filled" type="submit" [disabled]="busy() || !picked().size || result().invalid() || (resultModel().exception && picked().size > 1)">Save the result</button>
            @if (resultModel().exception && picked().size > 1) { <p>Record exceptions one by one.</p> }
          </form>
        }
        @if (s.canDecide) {
          <h3 id="sample-review">Review</h3>
          <form aria-labelledby="sample-review" (submit)="$event.preventDefault()">
            <label>Your conclusion or reason <textarea rows="2" [formField]="review.comment"></textarea></label>
            <div class="row"><button matButton="filled" type="button" [disabled]="busy() || review().invalid() || !!s.untested" (click)="decide(s, 'ACCEPTED')">Accept the sample</button>
              <button matButton="outlined" type="button" [disabled]="busy() || review().invalid() || !!s.untested" (click)="decide(s, 'RETURNED')">Return it</button>
              @if (!s.evaluation.deviations) { <button matButton type="button" [disabled]="busy() || review().invalid()" (click)="decide(s, 'WITHDRAWN')">Withdraw the sample</button> }</div>
          </form>
        }
      </section>
    }
  `,
})
export class AuditSamples {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly id = routeGuid();
  private readonly scope = computed(() => `${this.session.staffScopeKey()} ${this.id()}`);
  protected readonly methods = METHODS;
  protected readonly methodKeys = Object.keys(METHODS) as Method[];
  protected readonly statuses = STATUS;
  protected readonly sides = { DEBIT: 'debit', CREDIT: 'credit' } as const;
  protected readonly page = PAGE;
  private readonly root = computed(() => this.id() && `/api/ui/engagements/${this.id()}/samples`);
  protected readonly list = this.api.resource(() => this.root(), sampleList, 'The samples are for the audit team of this engagement.');
  protected readonly selected = linkedSignal<string, string | null>({ source: () => this.scope(), computation: () => null });
  protected readonly detail = this.api.resource(() => this.selected() && `${this.root()}/${this.selected()}`, sampleDetail);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly drawing = signal(false);
  protected readonly model = signal(emptyPlan());
  protected readonly fields = form(this.model, p => {
    required(p.procedureId); required(p.accountCode);
    hidden(p.interval, ({ valueOf }) => valueOf(p.method) !== 'MONETARY_UNIT'); required(p.interval); pattern(p.interval, AMOUNT);
    hidden(p.size, ({ valueOf }) => valueOf(p.method) !== 'SYSTEMATIC'); min(p.size, 1);
    hidden(p.groups, ({ valueOf }) => valueOf(p.method) !== 'STRATIFIED');
    applyEach(p.groups, g => { required(g.name); maxLength(g.name, 100); required(g.from); pattern(g.from, AMOUNT); pattern(g.below, AMOUNT); hidden(g.size, ({ valueOf }) => valueOf(g.all)); min(g.size, 1); });
    required(p.tolerable); pattern(p.tolerable, AMOUNT);
    required(p.objective); minLength(p.objective, 5); maxLength(p.objective, 1000); required(p.rationale); minLength(p.rationale, 5); maxLength(p.rationale, 2000);
    disabled(p, () => this.busy());
  });
  /** A preview belongs to one plan. Every change of the plan needs a new one. */
  protected readonly shown = linkedSignal<PlanModel, ReturnType<typeof samplePreview> | null>({ source: this.model, computation: () => null });
  protected readonly confirmed = linkedSignal({ source: this.shown, computation: () => false });
  protected readonly chosen = computed(() => {
    const account = this.list.data()?.accounts.find(row => row.code === this.model().accountCode);
    return account && (this.model().side === 'DEBIT' ? { count: account.debits, total: account.debitTotal } : { count: account.credits, total: account.creditTotal });
  });
  protected readonly from = linkedSignal({ source: this.selected, computation: () => 0 });
  protected readonly last = computed(() => Math.min(this.from() + PAGE, this.detail.data()?.items.length ?? 0));
  protected readonly shownItems = computed<Item[]>(() => this.detail.data()?.items.slice(this.from(), this.last()) ?? []);
  protected readonly picked = linkedSignal<Detail | null | undefined, ReadonlySet<string>>({ source: this.detail.data, computation: () => new Set<string>() });
  protected readonly resultModel = linkedSignal({ source: this.detail.data, computation: noResult });
  protected readonly result = form(this.resultModel, p => {
    pattern(p.audited, /^\s*-?\d{1,14}(\.\d{1,6})?\s*$/); required(p.work); minLength(p.work, 5); maxLength(p.work, 4000); required(p.evidence); maxLength(p.evidence, 1000); disabled(p, () => this.busy());
  });
  protected readonly reviewModel = linkedSignal({ source: this.detail.data, computation: () => ({ comment: '' }) });
  protected readonly review = form(this.reviewModel, p => { required(p.comment); minLength(p.comment, 5); maxLength(p.comment, 2000); disabled(p, () => this.busy()); });

  constructor() {
    effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); this.drawing.set(false); }); });
  }

  protected start(): void {
    this.model.set({ ...emptyPlan(), tolerable: this.list.data()?.tolerableError ?? '' });
    this.selected.set(null); this.message.set(''); this.drawing.set(true);
  }
  protected open(id: string): void { this.drawing.set(false); this.message.set(''); this.selected.set(id); }
  protected addGroup(): void { this.model.update(m => ({ ...m, groups: [...m.groups, { name: '', from: '', below: '', size: 25, all: false }] })); }
  protected removeGroup(index: number): void { this.model.update(m => ({ ...m, groups: m.groups.filter((_, i) => i !== index) })); }
  protected pick(id: string, on: boolean): void { this.picked.update(rows => { const next = new Set(rows); if (on) next.add(id); else next.delete(id); return next; }); }

  protected async preview(): Promise<void> {
    if (this.busy() || this.fields().invalid()) return;
    const model = this.model(), outcome = await this.send('/preview', planBody(model));
    if (!outcome?.ok || model !== this.model()) return;
    try { this.shown.set(samplePreview(outcome.value, 'sample preview')); } catch { this.failed.set(true); this.message.set('The preview could not be read. Try again.'); }
  }
  protected async create(digest: string): Promise<void> {
    if (this.busy() || !this.confirmed()) return;
    const outcome = await this.send('', { ...planBody(this.model()), digest, reviewed: true });
    if (outcome?.ok) { this.drawing.set(false); this.message.set('The sample is kept. Test every entry of it.'); this.selected.set(guid(outcome.value, 'sample')); }
    if (outcome?.ok || outcome?.unknown) this.list.reload();
  }
  protected async record(sample: Detail): Promise<void> {
    const rows = sample.items.filter(item => this.picked().has(item.id)), m = this.resultModel();
    if (this.busy() || !rows.length || this.result().invalid() || (m.exception && rows.length > 1)) return;
    await this.change(sample, '/results', { reviewed: true, results: rows.map(item => ({ itemId: item.id, revision: item.revision, deviation: m.exception,
      auditedAmount: m.exception && m.audited.trim() ? m.audited.trim() : null, workPerformed: m.work.trim(), evidenceReference: m.evidence.trim() })) }, 'The result is saved.');
  }
  protected async decide(sample: Detail, decision: 'ACCEPTED' | 'RETURNED' | 'WITHDRAWN'): Promise<void> {
    if (this.busy() || this.review().invalid()) return;
    await this.change(sample, '/decision', { decision, basis: sample.basis, comment: this.reviewModel().comment.trim(), reviewed: true }, 'The review is recorded.');
  }
  private async change(sample: Detail, path: string, body: unknown, done: string): Promise<void> {
    const outcome = await this.send(`/${sample.id}${path}`, body);
    if (!outcome) return;
    if (outcome.ok) this.message.set(done);
    if (outcome.ok || outcome.unknown || outcome.code === 'revision.stale') { this.detail.reload(); this.list.reload(); }
  }
  private async send(path: string, body: unknown) {
    const scope = this.scope();
    this.busy.set(true); this.message.set('');
    const outcome = await this.api.command<unknown>(this.root() + path, body);
    if (this.scope() !== scope) return null;
    this.busy.set(false); this.failed.set(!outcome.ok);
    if (!outcome.ok) this.message.set(outcome.message);
    return outcome;
  }
}
