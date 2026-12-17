import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { AllocationSetup, AllocationPreview, AllocationRef, allocationFingerprint, allocationPreview, Decision, Disposition, day, guid, hash, Intent, invoiceKind,
  linkedHistory, matchAllocationReceipt, nativePrincipals, nativeSource, object, OpenPrincipal, outcome, text, units } from './native-open-item-allocation-contracts';

type HistoryRow = ReturnType<typeof linkedHistory>['rows'][number];

@Component({
  selector: 'audit-native-open-item-allocations', imports: [FormsModule, MatButtonModule],
  template: `<section class="panel" aria-label="Native linked credit allocations">
    <h4>Native linked credit allocations</h4>
    <p>Allocate a posted credit only to its original linked invoice or reverse a retained allocation on that same pair. There is no cash payment or journal posting. The selected date controls which principals are visible; allocations show current approved effects, not decision-date history.</p>
    @if (message()) { <p role="status">{{ message() }}</p> }
    @if (retained()) { <p>Retained allocation submission <code>{{ retained() }}</code></p> }
    @if (pending()) {
      <p role="alert">This allocation result is uncertain. The original command is not sent again.</p>
      <button matButton type="button" (click)="recover()" [disabled]="busy()">Look up exact allocation receipt</button>
    }
    @if (setup().canPrepare) {
      <label>Allocation principals as of <input type="date" [ngModel]="cutoff" (ngModelChange)="setCutoff($event)" [min]="setup().start" [max]="setup().end" [disabled]="busy() || !!pending()" /></label>
      <button matButton type="button" (click)="loadPrincipals()" [disabled]="busy() || !!pending()">Read linked allocation principals</button>
      @if (principals(); as entries) {
        <label>Source credit <select [ngModel]="sourceId()" (ngModelChange)="chooseSource($event)" [disabled]="busy() || !!pending()">
          <option value="">Select a retained credit</option>
          @for (credit of entries; track credit.id) { @if (credit.originalOpenItemId) { <option [value]="credit.id">{{ credit.id }} · {{ credit.kind }} · {{ credit.open }}</option> } }
        </select></label>
        @if (source(); as selected) {
          @if (target(); as linked) {
            <p>Credit {{ selected.id }} · available {{ selected.open }} · applied {{ selected.applied }}</p>
            <p>Linked invoice {{ linked.id }} · available {{ linked.open }} · applied {{ linked.applied }}</p>
            <label>Allocation action <select [ngModel]="disposition()" (ngModelChange)="chooseDisposition($event)" [disabled]="busy() || !!pending()">
              <option value="ALLOCATE">Allocate credit</option><option value="UNALLOCATE">Reverse approved allocation</option>
            </select></label>
            @if (disposition() === 'UNALLOCATE') {
              <label>Exact approved allocation line <select [ngModel]="reversal()" (ngModelChange)="setReversal($event)" [disabled]="busy() || !!pending()">
                <option value="">Select retained allocation</option>
                @for (row of reversals(); track row.allocationLineId) { <option [value]="row.allocationLineId">{{ row.reference }} · {{ row.reversibleAmount }} available to reverse</option> }
              </select></label>
            }
            <label>Allocation amount <input inputmode="decimal" [ngModel]="amount" (ngModelChange)="amount = $event; discardPreview()" [disabled]="busy() || !!pending()" /></label>
            <label>Allocation reference <input [ngModel]="reference" (ngModelChange)="reference = $event; discardPreview()" [disabled]="busy() || !!pending()" maxlength="200" /></label>
            <label>Allocation reason <textarea [ngModel]="reason" (ngModelChange)="reason = $event; discardPreview()" [disabled]="busy() || !!pending()" maxlength="2000"></textarea></label>
            <button matButton type="button" (click)="preview()" [disabled]="busy() || !!pending()">Preview linked allocation</button>
          }
        }
      }
    }
    <button matButton type="button" (click)="readHistory(0)" [disabled]="busy() || !!pending()">Read approved allocation history</button>
    @if (history(); as h) {
      <section aria-label="Native approved allocation history">
        <ul>@for (row of h.rows; track row.allocationLineId) {
          <li>{{ row.reference }} · source {{ row.sourceItemId }} · original invoice {{ row.targetOpenItemId }} · reversible {{ row.reversibleAmount }} {{ row.currency }}</li>
        } @empty { <li>No retained allocation lines on this page.</li> }</ul>
        <button matButton type="button" (click)="readHistory(historyPage() - 1)" [disabled]="historyPage() === 0 || busy() || !!pending()">Previous allocation history page</button>
        <button matButton type="button" (click)="readHistory(historyPage() + 1)" [disabled]="(historyPage() + 1) * 25 >= h.total || busy() || !!pending()">Next allocation history page</button>
      </section>
    }
    @if (setup().canReview) {
      <button matButton type="button" (click)="readPending()" [disabled]="busy() || !!pending()">Read pending allocations</button>
      @if (submissions(); as entries) {
        <label>Pending allocation selection <select [ngModel]="selectedReview()" (ngModelChange)="chooseReview($event)" [disabled]="busy() || !!pending()">
          <option value="">Select a retained submission</option>
          @for (entry of entries; track entry.id) { <option [value]="entry.id">{{ entry.id }} · {{ entry.disposition }}</option> }
        </select></label>
        <button matButton type="button" (click)="readReview()" [disabled]="busy() || !!pending() || !selectedReview()">Read fresh independent allocation preview</button>
      }
    }
    @if (view(); as p) {
      <section aria-label="Exact linked allocation preview">
        <p>{{ p.disposition }} · {{ p.amount }} {{ setup().currency }} · credit {{ p.sourceItemId }} · linked invoice {{ p.line.targetOpenItemId }}</p>
        @if (p.line.reversesAllocationLineId) { <p>Reverses retained line {{ p.line.reversesAllocationLineId }}</p> }
        @if (reviewing()) {
          @if (p.postingBlock) { <p>{{ p.postingBlock }}</p> }
          <label>Allocation review decision <select [ngModel]="decision()" (ngModelChange)="chooseDecision($event)" [disabled]="busy() || !!pending()">
            @if(p.canReturn) { <option value="RETURN">Return for correction</option> }
            @if(p.canApprove) { <option value="APPROVE">Approve linked allocation</option> }
          </select></label>
          <label>Allocation decision reason <textarea [ngModel]="reviewReason" (ngModelChange)="reviewReason = $event; assent.set(false)" [disabled]="busy() || !!pending()" maxlength="2000"></textarea></label>
        }
        <label><input type="checkbox" [ngModel]="assent()" (ngModelChange)="assent.set($event)" [disabled]="busy() || !!pending()" /> I reviewed this exact linked allocation.</label>
        <button matButton="filled" type="button" (click)="commit()" [disabled]="!assent() || busy() || !!pending()">{{ reviewing() ?
          decision() === 'APPROVE' ? 'Approve linked allocation' : 'Return linked allocation' : 'Submit linked allocation' }}</button>
      </section>
    }
  </section>`,
})
export class NativeOpenItemAllocations {
  readonly clientId = input.required<string>();
  readonly setup = input.required<AllocationSetup>();
  readonly principals = signal<OpenPrincipal[] | null>(null);
  readonly sourceId = signal('');
  readonly disposition = signal<Disposition>('ALLOCATE');
  readonly reversal = signal('');
  readonly decision = signal<Decision>('RETURN');
  readonly reviewing = signal(false);
  readonly selectedReview = signal('');
  readonly busy = signal(false);
  readonly message = signal('');
  readonly assent = signal(false);
  readonly view = signal<AllocationPreview | null>(null);
  readonly pending = signal<AllocationRef | null>(null);
  readonly retained = signal('');
  readonly history = signal<ReturnType<typeof linkedHistory> | null>(null);
  readonly historyPage = signal(0);
  readonly submissions = signal<{ id: string; disposition: Disposition }[] | null>(null);
  cutoff = '';
  amount = '';
  reference = '';
  reason = '';
  reviewReason = '';
  private exactIntent: Intent | null = null;
  private generation = 0;
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  constructor() {
    inject(DestroyRef).onDestroy(() => { this.generation++; });
    effect(() => {
      const client = this.clientId(), period = this.setup().periodId, actor = this.session.current()?.userId;
      this.session.invalidation();
      untracked(() => {
        this.generation++; this.busy.set(false); this.message.set(''); this.cutoff = ''; this.principals.set(null);
        this.history.set(null); this.submissions.set(null); this.selectedReview.set(''); this.chooseSource('');
        this.retained.set(''); this.pending.set(actor ? this.restore(actor, client, period) : null);
      });
    });
  }
  private context() {
    const actor = this.session.current()?.userId, client = this.clientId(), scope = this.setup(), epoch = this.session.invalidation(), g = this.generation;
    return { actor, client, scope, matches: () => g === this.generation && this.clientId() === client &&
      this.setup() === scope && this.session.invalidation() === epoch && this.session.current()?.userId === actor };
  }
  private base() { return '/api/ui/accounting/clients/' + this.clientId(); }
  source() { return this.principals()?.find(row => row.id === this.sourceId() && nativeSource(row.kind)); }
  target() { const source = this.source(); return source && this.principals()?.find(row => row.id === source.originalOpenItemId && invoiceKind(row.kind)); }
  reversals(): HistoryRow[] {
    const source = this.source(), target = this.target();
    return this.history()?.rows.filter(row => row.sourceItemId === source?.id && row.targetOpenItemId === target?.id &&
      row.counterpartyId === source?.party && row.currency === source?.currency && units(row.reversibleAmount) > 0n) ?? [];
  }
  discardPreview() { this.exactIntent = null; this.view.set(null); this.reviewing.set(false); this.assent.set(false); }
  chooseSource(id: string) { this.sourceId.set(id); this.disposition.set('ALLOCATE'); this.reversal.set(''); this.amount = ''; this.reference = ''; this.reason = ''; this.discardPreview(); }
  setCutoff(value: string) { this.cutoff = value; this.principals.set(null); this.chooseSource(''); }
  chooseDisposition(value: string) { if (value === 'ALLOCATE' || value === 'UNALLOCATE') { this.disposition.set(value); this.reversal.set(''); this.discardPreview(); } }
  setReversal(value: string) { this.reversal.set(value); this.discardPreview(); }
  chooseReview(id: string) { this.selectedReview.set(id); this.discardPreview(); }
  chooseDecision(value: string) {
    if (value === 'APPROVE' || value === 'RETURN') { this.decision.set(value); this.assent.set(false); }
  }
  loadPrincipals() {
    const c = this.context(), cutoff = this.cutoff;
    if (!c.scope.canPrepare || !day(cutoff) || cutoff < c.scope.start || cutoff > c.scope.end) return this.message.set('Select a date in the supported bookkeeping period.');
    this.principals.set(null); this.chooseSource('');
    return this.run(async () => {
      const rows = await this.api.get(this.base() + '/open-item-balances?asOf=' + cutoff + '&periodId=' + c.scope.periodId,
        value => nativePrincipals(value, c.scope, cutoff));
      if (c.matches() && this.cutoff === cutoff) this.principals.set(rows);
    });
  }
  readHistory(page: number) {
    const c = this.context();
    if (page < 0 || page > 100000) return;
    this.reversal.set(''); this.discardPreview(); this.history.set(null);
    return this.run(async () => {
      const rows = await this.api.get(this.base() + '/open-item-allocations/history?page=' + page + '&pageSize=25', value => linkedHistory(value, c.client, page));
      if (c.matches()) { this.history.set(rows); this.historyPage.set(page); }
    });
  }
  readPending() {
    if (!this.setup().canReview) return;
    const c = this.context();
    this.submissions.set(null); this.chooseReview('');
    return this.run(async () => {
      const rows = await this.api.get(this.base() + '/open-item-allocation-submissions', raw => {
        if (!Array.isArray(raw) || raw.length > 100) throw new Error('Invalid pending allocations');
        const unique = new Set<string>();
        return raw.map(value => {
          const row = object(value), id = row['submissionId'], disposition = row['disposition'];
          if (row['nativeLinkedAllocationOnly'] !== true || !guid(id) || unique.has(id) ||
              (disposition !== 'ALLOCATE' && disposition !== 'UNALLOCATE') || !nativeSource(row['sourceKind']))
            throw new Error('Unsupported pending allocation');
          unique.add(id);
          return { id, disposition } as const;
        });
      });
      if (c.matches()) this.submissions.set(rows);
    });
  }
  readReview() {
    const c = this.context(), id = this.selectedReview();
    if (!c.actor || !c.scope.canReview || !guid(id) || !this.submissions()?.some(row => row.id === id)) return;
    this.discardPreview(); this.reviewReason = '';
    return this.run(async () => {
      const view = await this.api.get(this.base() + '/open-item-allocation-submissions/' + id + '/preview',
        value => allocationPreview(value, c.client, c.scope, c.actor!, id));
      if (c.matches() && this.selectedReview() === id) {
        this.view.set(view); this.reviewing.set(true); this.decision.set(view.canReturn ? 'RETURN' : 'APPROVE');
      }
    });
  }
  preview() {
    const c = this.context(), source = this.source(), target = this.target(), direction = this.disposition();
    if (!c.actor || !c.scope.canPrepare || !source || !target || !nativeSource(source.kind) || !invoiceKind(target.kind)) return;
    const approved = direction === 'UNALLOCATE' ? this.reversals().find(row => row.allocationLineId === this.reversal()) : null;
    const amount = this.amount.trim(), reference = this.reference.trim(), reason = this.reason.trim();
    try {
      if (!text(reference, 200) || !text(reason) || units(amount) <= 0n ||
          (direction === 'UNALLOCATE' ? !approved || units(amount) > units(approved.reversibleAmount) :
            units(amount) > units(source.open) || units(amount) > units(target.open))) throw new Error('Invalid amount or basis');
    } catch { return this.message.set('Use an exact positive six-place amount within the visible source, invoice or reviewed reversal limit.'); }
    const intent: Intent = { commandId: crypto.randomUUID(), sourceKind: source.kind, sourceItemId: source.id, disposition: direction, reference, reason,
      lines: [{ lineNumber: 1, targetKind: target.kind, targetOpenItemId: target.id, amount, reversesAllocationLineId: approved?.allocationLineId ?? null }] };
    this.discardPreview();
    return this.run(async () => {
      const result = await this.api.command(this.base() + '/open-item-allocations/preview', { ...intent, previewDigest: '', reviewed: false });
      if (!c.matches()) return;
      if (!result.ok) { this.message.set(result.message); return; }
      const preview = allocationPreview(result.value, c.client, c.scope, c.actor!, null, intent);
      if (preview.counterpartyId !== source.party) throw new Error('Preview counterparty mismatch');
      this.exactIntent = intent; this.view.set(preview);
    });
  }
  async commit() {
    const c = this.context(), p = this.view(), intent = this.exactIntent;
    if (!c.actor || !p || !this.assent() || this.pending() || this.busy()) return;
    const review = this.reviewing(), reason = this.reviewReason.trim(), decision = this.decision();
    if (review ? !c.scope.canReview || this.selectedReview() !== p.submissionId || !text(reason) ||
        (decision === 'APPROVE' ? !p.canApprove : !p.canReturn) : !c.scope.canPrepare || !intent) return;
    this.busy.set(true);
    let fingerprint: string;
    try { fingerprint = await allocationFingerprint(review ? [reason] : [intent!.reference, intent!.reason, intent!.lines[0]]); }
    catch { if (c.matches()) { this.busy.set(false); this.message.set('The browser could not secure the command reference. Nothing was sent.'); } return; }
    if (!c.matches()) return;
    this.busy.set(false);
    const ref: AllocationRef = { actor: c.actor, client: c.client, period: c.scope.periodId, kind: review ? 'REVIEW' : 'SUBMIT',
      command: review ? crypto.randomUUID() : intent!.commandId, digest: p.digest, submission: review ? p.submissionId : '',
      disposition: p.disposition, source: p.sourceItemId, target: p.line.targetOpenItemId, decision: review ? decision : null, fingerprint };
    if (!this.keep(ref)) return this.message.set('A recoverable reference could not be retained. No command was sent.');
    this.pending.set(ref); this.assent.set(false);
    await this.run(async () => {
      const result = await this.api.command(this.base() + (review ? '/open-item-allocation-reviews' : '/open-item-allocations/submit'),
        review ? { commandId: ref.command, submissionId: p.submissionId, decision, reason, previewDigest: p.digest, reviewed: true } :
          { ...intent, previewDigest: p.digest, reviewed: true });
      if (!c.matches()) return;
      if (result.ok) { const saved = await matchAllocationReceipt(result.value, ref, false); if (c.matches()) this.accept(ref, saved); }
      else if (result.unknown) this.message.set('Outcome unknown. Look up the exact actor-owned receipt.');
      else { this.release(ref); this.discardPreview(); this.message.set(result.message); }
    }, true);
  }
  async recover() {
    const c = this.context(), ref = this.pending();
    if (!ref || c.actor !== ref.actor || c.client !== ref.client || c.scope.periodId !== ref.period) return;
    await this.run(async () => {
      const raw = await this.api.get(this.base() + '/open-item-allocation-requests/' + ref.command + '?kind=' + ref.kind,
        value => value);
      const saved = await matchAllocationReceipt(raw, ref, true);
      if (c.matches()) this.accept(ref, saved);
    }, true);
  }
  private async run(work: () => Promise<void>, withPending = false) {
    const c = this.context();
    if (!c.actor || this.busy() || (!withPending && this.pending())) return;
    this.busy.set(true); this.message.set('');
    try { await work(); }
    catch { if (c.matches()) this.message.set(withPending ? 'No exact actor-owned receipt was verified. Do not resend.' : 'The requested native allocation basis could not be verified.'); }
    finally { if (c.matches()) this.busy.set(false); }
  }
  private accept(ref: AllocationRef, submission: string) {
    this.release(ref); this.discardPreview(); this.principals.set(null); this.history.set(null); this.submissions.set(null);
    this.retained.set(submission);
    this.message.set('Linked allocation ' + outcome(ref).toLowerCase() + '. No ledger or payment entry was created.');
  }
  private key(actor: string, client: string, period: string) { return 'auditsphere.native-allocation.v1:' + actor + ':' + client + ':' + period; }
  private restore(actor: string, client: string, period: string): AllocationRef | null {
    try {
      const saved = sessionStorage.getItem(this.key(actor, client, period));
      if (!saved) return null;
      const r = object(JSON.parse(saved));
      if (r['actor'] !== actor || r['client'] !== client || r['period'] !== period || !guid(r['command']) || !hash(r['digest']) || !hash(r['fingerprint']) ||
          !guid(r['source']) || !guid(r['target']) || r['source'] === r['target'] ||
          (r['disposition'] !== 'ALLOCATE' && r['disposition'] !== 'UNALLOCATE') ||
          (r['kind'] === 'SUBMIT' ? r['decision'] !== null || r['submission'] !== '' :
            r['kind'] !== 'REVIEW' || !guid(r['submission']) || (r['decision'] !== 'APPROVE' && r['decision'] !== 'RETURN'))) return null;
      return r as unknown as AllocationRef;
    } catch { return null; }
  }
  private keep(ref: AllocationRef): boolean {
    try {
      const key = this.key(ref.actor, ref.client, ref.period);
      if (sessionStorage.getItem(key) !== null) return false;
      sessionStorage.setItem(key, JSON.stringify(ref));
      return this.restore(ref.actor, ref.client, ref.period)?.command === ref.command;
    } catch { return false; }
  }
  private release(ref: AllocationRef) {
    try { sessionStorage.removeItem(this.key(ref.actor, ref.client, ref.period)); } catch { /* unchanged retained server state */ }
    this.pending.set(null);
  }
}
