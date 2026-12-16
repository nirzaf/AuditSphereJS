import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Subscription, timeout } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';
import { decodeJournalList, decodeOperationalJournal } from './operational-journals';

interface NativePeriod { id: string; code: string; start: string; end: string; basis: string; currency: string; status: 'DRAFT'; revision: '1' }
export interface NativePeriodSetup { canCreate: boolean; profileId: string; acceptanceDecisionId: string | null; periods: NativePeriod[]; canDraft: boolean }
const nonzero = (v: unknown): v is string => typeof v === 'string' && guidPattern.test(v) && v !== '00000000-0000-0000-0000-000000000000';
const token = (s: unknown): s is string => typeof s === 'string' && !!s.trim() && !s.includes('\0');
const date = (s: unknown): s is string => typeof s === 'string' && !s.startsWith('0000') && /^\d{4}-\d\d-\d\d$/.test(s) &&
  !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s + 'T');
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid native journal response');
  return value as Record<string, unknown>;
};
export function decodeNativePeriodSetup(value: unknown, profileId: unknown, currency: unknown, active: boolean): NativePeriodSetup {
  const setup = record(value);
  const { canCreate, acceptanceDecisionId, periods, canDraft } = setup;
  if (!nonzero(profileId) || setup['profileId'] !== profileId || typeof canCreate !== 'boolean' || typeof canDraft !== 'boolean' ||
      (acceptanceDecisionId !== null && !nonzero(acceptanceDecisionId)) || !Array.isArray(periods) || periods.length > 1 ||
      (canCreate || canDraft) && (!active || acceptanceDecisionId === null) ||
      canCreate && periods.length !== 0 || canDraft && periods.length !== 1) throw new Error('Invalid native period scope');
  for (const raw of periods) {
    const p = record(raw);
    if (!nonzero(p['id']) || !date(p['start']) || !date(p['end']) || p['start'] > p['end'] || !token(p['code']) ||
        !token(p['basis']) || p['currency'] !== currency || p['status'] !== 'DRAFT' || p['revision'] !== '1') throw new Error('Unsupported native period');
  }
  return value as NativePeriodSetup;
}
function draftCapability(value: unknown): boolean {
  const v = record(value);
  if (v['nativeDraftOnly'] !== true || typeof v['canDraft'] !== 'boolean' ||
      v['bookkeepingActive'] === false && v['canDraft']) throw new Error('Invalid draft-only capability');
  return v['canDraft'];
}

const emptyLine = () => ({ accountCode: '', description: '', debit: '', credit: '' });
type Line = ReturnType<typeof emptyLine>;
function amount(value: string): bigint | null {
  if (!/^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}
export function validDraftLines(lines: Line[]): boolean {
  if (lines.length < 2 || lines.length > 100) return false;
  let difference = 0n;
  for (const l of lines) {
    const debit = amount(l.debit), credit = amount(l.credit);
    if (!token(l.accountCode) || l.accountCode.length > 100 || l.description.length > 1000 ||
        debit === null || credit === null || (debit === 0n) === (credit === 0n)) return false;
    difference += debit - credit;
  }
  return difference === 0n;
}
@Component({
  selector: 'audit-native-journal-drafts', imports: [FormsModule, MatButtonModule],
  template: `<section aria-label="Native standard journal drafts">
    <h3>Native standard journal drafts</h3>
    <p>Draft capture only. No submission, independent approval, external import or ledger posting occurs here. Use permitted approved account codes; AR and AP control accounts are not available for these drafts.</p>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (unknown()) { <p role="alert">Draft save unconfirmed. Inspect saved drafts before starting a separate draft.</p> }
    <label>Native journal period <select [ngModel]="periodId()" (ngModelChange)="selectPeriod($event)" [disabled]="busy()">
      <option value="">Choose draft period</option> @for (p of setup().periods; track p.id) { <option [value]="p.id">{{ p.code }} · {{ p.currency }}</option> }
    </select></label>
    <button matButton type="button" [disabled]="!period() || busy()" (click)="load()">Refresh native journal drafts</button>
    @if (list(); as saved) {
      <table><caption>Saved standard journal drafts</caption><thead><tr><th>Journal</th><th>Accounting date</th><th>Status</th></tr></thead><tbody>
        @for (row of saved.journals; track row.id) { <tr><td><button matButton type="button" [disabled]="busy()" (click)="open(row.id)">{{ row.journalNumber }}</button></td><td>{{ row.postingDate }}</td><td>{{ row.status }} · revision {{ row.revision }}</td></tr> }
      </tbody></table>
      <button matButton type="button" [disabled]="busy() || saved.page === 0" (click)="load(saved.page - 1)">Previous draft page</button>
      <button matButton type="button" [disabled]="busy() || (saved.page + 1) * saved.pageSize >= saved.totalJournals" (click)="load(saved.page + 1)">Next draft page</button>
      @if (unknown()) { <button matButton type="button" [disabled]="busy()" (click)="startSeparate()">I inspected saved drafts; start a separate draft</button> }
    }
    @if (detail(); as draft) {
      <h4>Saved draft {{ draft.journalNumber }}</h4><p>{{ draft.description }} · {{ draft.currency }} · {{ draft.status }} · revision {{ draft.revision }}</p>
      <table><caption>Saved balanced draft lines</caption><thead><tr><th>Account</th><th>Description</th><th>Debit</th><th>Credit</th></tr></thead><tbody>
        @for (line of draft.lines; track line.lineNumber) { <tr><td>{{ line.accountCode }} · {{ line.accountName }}</td><td>{{ line.description }}</td><td>{{ line.debit }}</td><td>{{ line.credit }}</td></tr> }
      </tbody></table>
    }
    @if (canWrite()) {
      <form #form="ngForm" (ngSubmit)="form.valid && save()"><fieldset [disabled]="busy() || unknown()">
        <legend>Create standard native journal draft</legend>
        <label>Journal number <input name="number" [(ngModel)]="number" (ngModelChange)="reviewed.set(false)" required maxlength="100" /></label>
        <label>Journal description <input name="description" [(ngModel)]="description" (ngModelChange)="reviewed.set(false)" required maxlength="1000" /></label>
        <label>Journal accounting date <input name="date" type="date" [(ngModel)]="postingDate" (ngModelChange)="reviewed.set(false)" required /></label>
        <table><caption>Enter balanced journal lines</caption><thead><tr><th>Account code</th><th>Description</th><th>Debit</th><th>Credit</th><th>Action</th></tr></thead><tbody>
          @for (line of lines(); track $index) { <tr>
            <td><input aria-label="Journal account code" [(ngModel)]="line.accountCode" [name]="'account' + $index" (ngModelChange)="reviewed.set(false)" required maxlength="100" /></td>
            <td><input aria-label="Line description" [(ngModel)]="line.description" [name]="'desc' + $index" (ngModelChange)="reviewed.set(false)" maxlength="1000" /></td>
            <td><input aria-label="Debit" [(ngModel)]="line.debit" [name]="'debit' + $index" (ngModelChange)="reviewed.set(false)" inputmode="decimal" required /></td>
            <td><input aria-label="Credit" [(ngModel)]="line.credit" [name]="'credit' + $index" (ngModelChange)="reviewed.set(false)" inputmode="decimal" required /></td>
            <td><button matButton type="button" [disabled]="lines().length <= 2" (click)="remove($index)">Remove line {{ $index + 1 }}</button></td>
          </tr> }
        </tbody></table>
        <button matButton type="button" [disabled]="lines().length >= 100" (click)="add()">Add journal line</button>
        <label><input name="reviewed" type="checkbox" [(ngModel)]="draftReviewed" /> I reviewed this client, date, accounts and exact balanced amounts for a draft only.</label>
        <button matButton type="submit" [disabled]="form.invalid || !reviewed() || !validDraft()">Save standard journal draft</button>
      </fieldset></form>
    }
  </section>`,
})
export class NativeJournalDrafts {
  readonly clientId = input.required<string>();
  readonly setup = input.required<NativePeriodSetup>();
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);
  private operation?: Subscription;
  readonly periodId = signal('');
  readonly period = computed(() => this.setup().periods.find(p => p.id === this.periodId()));
  readonly list = signal<ReturnType<typeof decodeJournalList> | null>(null);
  readonly listCanDraft = signal(false);
  readonly canWrite = computed(() => this.setup().canDraft && !!this.period() && this.listCanDraft() && this.list()?.bookkeepingActive === true);
  readonly detail = signal<ReturnType<typeof decodeOperationalJournal> | null>(null);
  readonly reviewed = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly unknown = signal(false);
  readonly lines = signal([emptyLine(), emptyLine()]);
  number = ''; description = ''; postingDate = '';
  get draftReviewed(): boolean { return this.reviewed(); }
  set draftReviewed(value: boolean) { this.reviewed.set(value); }
  private readonly scope = effect(() => {
    this.session.invalidation(); this.clientId(); this.setup();
    untracked(() => { this.operation?.unsubscribe(); this.periodId.set(''); this.list.set(null); this.detail.set(null);
      this.error.set(''); this.busy.set(false); this.unknown.set(false); this.listCanDraft.set(false); this.clearDraft(); });
  });
  constructor() { inject(DestroyRef).onDestroy(() => this.operation?.unsubscribe()); }
  selectPeriod(value: string): void {
    if (this.busy() || this.unknown() && this.periodId() !== value) return;
    this.periodId.set(value); this.list.set(null); this.detail.set(null); this.error.set(''); this.clearDraft();
  }
  add(): void { if (this.lines().length < 100) this.lines.update(v => [...v, emptyLine()]); this.reviewed.set(false); }
  remove(index: number): void { if (this.lines().length > 2) this.lines.update(v => v.filter((_, i) => i !== index)); this.reviewed.set(false); }
  validDraft(): boolean {
    const p = this.period();
    return !!p && token(this.number) && this.number.length <= 100 && token(this.description) && this.description.length <= 1000 &&
      date(this.postingDate) && this.postingDate >= p.start && this.postingDate <= p.end && validDraftLines(this.lines());
  }
  private clearDraft(): void { this.number = this.description = this.postingDate = ''; this.lines.set([emptyLine(), emptyLine()]); this.reviewed.set(false); }
  startSeparate(): void {
    if (this.list() && !this.busy() && this.unknown()) { this.clearDraft(); this.unknown.set(false); this.error.set(''); }
  }
  private url(): string { return '/api/ui/accounting/clients/' + this.clientId() + '/operational-journals'; }
  private current(client: string, generation: number, decision: string | null, period: string): boolean {
    return client === this.clientId() && generation === this.session.invalidation() && this.period()?.id === period && this.setup().acceptanceDecisionId === decision;
  }
  load(page = 0): void {
    const p = this.period(), client = this.clientId(), generation = this.session.invalidation(), decision = this.setup().acceptanceDecisionId;
    if (!p || this.busy() || !this.session.current()) return;
    this.busy.set(true); this.list.set(null); this.listCanDraft.set(false); this.error.set('');
    this.operation = this.http.get<unknown>(this.url(), { params: { periodId: p.id, status: 'DRAFT', page: String(page), pageSize: '25' } })
      .pipe(timeout(15000)).subscribe({
        next: value => {
          if (!this.current(client, generation, decision, p.id)) return;
          this.busy.set(false);
          try {
            const canDraft = draftCapability(value);
            const list = decodeJournalList(value, client, p.id, 'DRAFT', page);
            if (list.journals.some(j => j.revision !== '1' || j.currency !== p.currency || j.invoiceOrigin ||
                !date(j.postingDate) || j.postingDate < p.start || j.postingDate > p.end)) throw new Error('Invalid draft list');
            this.listCanDraft.set(canDraft); this.list.set(list);
          } catch { this.error.set('The saved draft list could not be verified for this period.'); }
        },
        error: failure => { if (!this.current(client, generation, decision, p.id)) return; this.busy.set(false); this.error.set('Saved drafts are unavailable.'); if (failure.status === 401) this.session.clear(); },
      });
  }
  open(id: string): void {
    if (!this.list()?.journals.some(j => j.id === id)) return;
    this.read(id);
  }
  private read(id: string): void {
    const p = this.period(), client = this.clientId(), generation = this.session.invalidation(), decision = this.setup().acceptanceDecisionId;
    if (!p || this.busy() || !nonzero(id) || !this.session.current()) return;
    this.busy.set(true); this.detail.set(null); this.error.set('');
    this.operation = this.http.get<unknown>(this.url() + '/' + id).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false);
        try {
          const canDraft = draftCapability(value);
          const j = decodeOperationalJournal(value, client);
          if (j.id !== id || j.periodId !== p.id || j.currency !== p.currency || j.status !== 'DRAFT' || j.revision !== '1' ||
              j.decisions.length || j.invoiceOrigin || j.reversalOf || j.reversedBy || !date(j.postingDate) ||
              j.postingDate < p.start || j.postingDate > p.end || !validDraftLines(j.lines)) throw new Error('Invalid native draft');
          if (!canDraft) this.listCanDraft.set(false);
          this.detail.set(j);
        } catch { this.error.set('The retained journal could not be verified as a standard draft in this period.'); }
      },
      error: failure => { if (!this.current(client, generation, decision, p.id)) return; this.busy.set(false); this.error.set('Journal draft is unavailable.'); if (failure.status === 401) this.session.clear(); },
    });
  }
  save(): void {
    const p = this.period(), client = this.clientId(), generation = this.session.invalidation(), setup = this.setup(), decision = setup.acceptanceDecisionId;
    if (!p || !this.canWrite() || !nonzero(decision) || !this.reviewed() || this.busy() ||
        this.unknown() || !this.validDraft() || !this.session.current()) return;
    this.busy.set(true); this.detail.set(null); this.error.set(''); this.reviewed.set(false);
    this.operation = this.http.post<unknown>(this.url(), {
      periodId: p.id, journalNumber: this.number.trim(), description: this.description.trim(), postingDate: this.postingDate,
      reviewed: true, acceptanceDecisionId: decision,
      lines: this.lines().map(line => ({ ...line, accountCode: line.accountCode.trim(), description: line.description.trim() })),
    }).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false);
        const saved = value as { id?: unknown } | null;
        if (!nonzero(saved?.id)) { this.unknown.set(true); this.list.set(null); return; }
        this.clearDraft(); this.list.set(null); this.read(saved.id);
      },
      error: failure => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false); this.list.set(null); this.unknown.set(failure.status !== 400 && failure.status !== 403);
        this.error.set('Draft save refused or unconfirmed. Check current authority and saved drafts.');
        if (failure.status === 401) this.session.clear();
      },
    });
  }
}
