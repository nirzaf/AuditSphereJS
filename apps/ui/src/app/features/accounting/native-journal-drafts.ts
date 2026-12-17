import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Subscription, timeout } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';
import { decodeJournalList, decodeJournalPreview, decodeJournalSnapshots, decodeOperationalJournal, decodeOperationalLedger, decodePostingReceipt } from './operational-journals';

interface NativePeriod { id: string; code: string; start: string; end: string; basis: string; currency: string; status: 'DRAFT'; revision: '1' }
export interface NativePeriodSetup { nativePosting?: true; canReadLedger?: boolean; canReview?: boolean; canCreate: boolean; profileId: string; acceptanceDecisionId: string | null; periods: NativePeriod[]; canDraft: boolean }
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
      canCreate && periods.length !== 0 || canDraft && periods.length !== 1 ||
      'canReview' in setup && (typeof setup['canReview'] !== 'boolean' ||
        setup['canReview'] && (!active || acceptanceDecisionId === null || periods.length !== 1)) ||
      ('nativePosting' in setup || 'canReadLedger' in setup) && (setup['nativePosting'] !== true ||
        typeof setup['canReview'] !== 'boolean' || typeof setup['canReadLedger'] !== 'boolean' ||
        setup['canReadLedger'] && (!active || periods.length !== 1))) throw new Error('Invalid native period scope');
  for (const raw of periods) {
    const p = record(raw);
    if (!nonzero(p['id']) || !date(p['start']) || !date(p['end']) || p['start'] > p['end'] || !token(p['code']) ||
        !token(p['basis']) || p['currency'] !== currency || p['status'] !== 'DRAFT' || p['revision'] !== '1') throw new Error('Unsupported native period');
  }
  return value as NativePeriodSetup;
}
type Intent = 'submit' | 'return';
interface ReviewRights { canReverse: boolean; canPost: boolean; canReadLedger: boolean; canDraft: boolean; canReview: boolean; canSubmit: boolean; canReturn: boolean; canEdit: boolean; canRework: boolean }
type JournalDetail = ReturnType<typeof decodeOperationalJournal>;
interface PendingReversal { original: JournalDetail; revision: string; number: string; postingDate: string; reason: string; evidence: string; actor: string; draftId?: string }
type EditAction = 'edit' | 'rework';
interface EditBasis { id: string; revision: string; journalNumber: string; action: EditAction }
interface PostBasis { id: string; revision: string; periodId: string; clientId: string; actor: string; generation: number;
  commandId: string; digest: string; lines: ReturnType<typeof decodeOperationalJournal>['lines']; postingDate: string; journalNumber: string }
interface PendingEdit extends EditBasis { description: string; postingDate: string; lines: Line[] }
function capabilities(value: unknown, lifecycle: boolean, detail = false, posting = false): ReviewRights {
  const v = record(value);
  if (v['nativeDraftOnly'] !== !lifecycle || typeof v['canDraft'] !== 'boolean' ||
      lifecycle && (v['nativeJournalReview'] !== true || typeof v['canReview'] !== 'boolean') ||
      !lifecycle && v['nativeJournalReview'] === true ||
      v['bookkeepingActive'] === false && (v['canDraft'] || v['canReview']) ||
      lifecycle && detail && (typeof v['canSubmit'] !== 'boolean' || typeof v['canReturn'] !== 'boolean' ||
        v['canSubmit'] && !v['canDraft'] || v['canReturn'] && !v['canReview']) ||
      ('canEdit' in v || 'canRework' in v) && (!lifecycle || !detail || typeof v['canEdit'] !== 'boolean' ||
        typeof v['canRework'] !== 'boolean' || (v['canEdit'] || v['canRework']) && !v['canDraft']) ||
      posting && (v['nativePosting'] !== true || (!detail && typeof v['canReadLedger'] !== 'boolean') ||
        (detail && typeof v['canPost'] !== 'boolean')) ||
      ('canReverse' in v && (!posting || !detail || typeof v['canReverse'] !== 'boolean' || v['canReverse'] && !v['canDraft'])) ||
      !posting && (v['nativePosting'] === true || v['canPost'] === true || v['canReadLedger'] === true)) throw new Error('Invalid native journal capability');
  return { canReverse: posting && detail && v['canReverse'] === true, canPost: posting && detail && v['canPost'] === true, canReadLedger: posting && !detail && v['canReadLedger'] === true, canDraft: v['canDraft'], canReview: lifecycle && v['canReview'] === true,
    canSubmit: lifecycle && detail && v['canSubmit'] === true, canReturn: lifecycle && detail && v['canReturn'] === true,
    canEdit: lifecycle && detail && v['canEdit'] === true, canRework: lifecycle && detail && v['canRework'] === true };
}
export function validNativeJournalStatus(status: string, revision: string, lifecycle: boolean, posting = false): boolean {
  if (!/^[1-9]\d{0,18}$/.test(revision) || BigInt(revision) > 9223372036854775807n) return false;
  if (!lifecycle) return status === 'DRAFT' && revision === '1';
  return ['DRAFT', 'SUBMITTED', 'RETURNED'].includes(status) || posting && status === 'POSTED';
}

const emptyLine = () => ({ accountCode: '', description: '', debit: '', credit: '' });
type Line = ReturnType<typeof emptyLine>;
function amount(value: string): bigint | null {
  if (!/^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}
export function signedPostedMovement(debit: string, credit: string): string {
  const d = amount(debit), c = amount(credit);
  if (d === null || c === null || (d === 0n) === (c === 0n)) throw new Error('Invalid signed manual movement');
  const n = d - c, absolute = n < 0n ? -n : n;
  return (n < 0n ? '-' : '+') + absolute / 1_000_000n + '.' + String(absolute % 1_000_000n).padStart(6, '0');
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
    @if (lifecycle()) {
      <p>Prepare a standard draft, submit it for independent review, or return it with a reason. Rework is available only to the original preparer when granted. No external records are imported. Posting is available only when separately authorized for this exact standard journal.</p>
    } @else {
      <p>Draft capture only. No submission, independent approval, external import or ledger posting occurs here.</p>
    }
    <p>Use permitted approved account codes; AR and AP control accounts are not available for these drafts.</p>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (pendingReversal()) {
      <p role="alert">Reversal draft unconfirmed. Check the original journal’s retained reversal link. This request is not replayed.</p>
      <button matButton type="button" [disabled]="busy()" (click)="inspectReversal()">Inspect original reversal link</button>
    }
    @if (pendingPost(); as pending) {
      <p role="alert">Posting outcome unconfirmed. Check the original receipt only; this posting command will not be retried.</p>
      <p>Posting command ID: <code>{{ pending.commandId }}</code></p>
      <button matButton type="button" [disabled]="busy()" (click)="recoverPost()">Recover posting receipt</button>
    }
    @if (receipt(); as posted) {
      <p>Confirmed native journal posting · submitted revision {{ posted.submittedRevision }} · posted revision {{ posted.postedRevision }}</p>
      @if (showLedgerAllowed()) {
        <button matButton type="button" [disabled]="busy()" (click)="readLedger()">Show native manual posted ledger</button>
      }
    }
    @if (ledger(); as currentLedger) {
      <section aria-label="Native manual ledger journal movements">
        <h4>Native manual posted ledger</h4>
        <p>Exact signed movements for the confirmed journal. This is not an external, opening-balance or full ledger report.</p>
        <table><caption>Confirmed manual journal movements</caption><thead><tr><th>Account</th><th>Date</th><th>Signed movement</th></tr></thead><tbody>
          @for (row of currentLedger; track row.lineNumber) { <tr><td>{{ row.accountCode }}</td><td>{{ row.postingDate }}</td><td>{{ row.signed }}</td></tr> }
        </tbody></table>
      </section>
    }
    @if (pendingEdit()) {
      <p role="alert">The draft change is unconfirmed. Inspect the exact retained journal. The edit is not automatically replayed.</p>
      <button matButton type="button" [disabled]="busy()" (click)="inspectEdit()">Inspect exact draft change</button>
    }
    @if (pendingReview()) {
      <p role="alert">The review command is unconfirmed. Reload this exact journal to inspect its retained status; the original command is not retried.</p>
      <button matButton type="button" [disabled]="busy()" (click)="inspectReview()">Reload exact journal</button>
    }
    @if (unknown()) { <p role="alert">Draft save unconfirmed. Inspect saved drafts before starting a separate draft.</p> }
    <label>Native journal period <select [ngModel]="periodId()" (ngModelChange)="selectPeriod($event)" [disabled]="busy() || !!editing() || !!pendingEdit()">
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
      <h4>{{ draft.status === 'DRAFT' ? 'Saved draft' : 'Saved journal' }} {{ draft.journalNumber }}</h4><p>{{ draft.description }} · {{ draft.currency }} · {{ draft.status }} · revision {{ draft.revision }}</p>
      <table><caption>Saved balanced draft lines</caption><thead><tr><th>Account</th><th>Description</th><th>Debit</th><th>Credit</th></tr></thead><tbody>
        @for (line of draft.lines; track line.lineNumber) { <tr><td>{{ line.accountCode }} · {{ line.accountName }}</td><td>{{ line.description }}</td><td>{{ line.debit }}</td><td>{{ line.credit }}</td></tr> }
      </tbody></table>
      @if (draft.reversalOf; as reversal) { <p>Immutable full reversal draft of {{ reversal.originalJournalId }} · original revision {{ reversal.originalRevision }}</p> }
      @if (draft.reversedBy; as linked) { <p>Linked reversal {{ linked.reversalJournalId }} · {{ linked.reversalStatus }}. The original remains posted.</p> }
      @if (canReverse()) {
        <section aria-label="Prepare full native reversal">
          <p>Verify the posted ledger before creating an opposite draft for {{ draft.journalNumber }} · {{ draft.postingDate }} · revision {{ draft.revision }}. The original remains unchanged.</p>
          <button matButton type="button" [disabled]="busy()" (click)="readLedger(true)">Check original posted movements</button>
          @if (reversalVerified() === draft.id) {
            <label>Reversal journal number <input [ngModel]="reversalNumber" (ngModelChange)="reversalNumber = $event; reversalReviewed.set(false)" maxlength="100" /></label>
            <label>Reversal posting date <input type="date" [ngModel]="reversalDate" (ngModelChange)="reversalDate = $event; reversalReviewed.set(false)" /></label>
            <label>Reversal reason <textarea [ngModel]="reversalReason" (ngModelChange)="reversalReason = $event; reversalReviewed.set(false)" maxlength="2000"></textarea></label>
            <label>Reversal evidence reference <input [ngModel]="reversalEvidence" (ngModelChange)="reversalEvidence = $event; reversalReviewed.set(false)" maxlength="500" /></label>
            <label><input type="checkbox" [ngModel]="reversalReviewed()" (ngModelChange)="reversalReviewed.set($event)" /> I reviewed this exact original journal and current ledger and want an immutable opposite draft only.</label>
            <button matButton type="button" [disabled]="busy() || !reversalReviewed() || !validReversal()" (click)="reverse()">Create full reversal draft</button>
          }
        </section>
      }
      @if (canEditDraft() || canReworkDraft()) {
        <button matButton type="button" [disabled]="busy()" (click)="beginEdit()">{{ draft.status === 'RETURNED' ? 'Rework returned native journal' : 'Edit native journal draft' }}</button>
      }
      @if (lifecycle() && (draft.status !== 'DRAFT' || draft.decisions.length > 0)) {
        <button matButton type="button" [disabled]="busy()" (click)="readSnapshots()">Show retained submission snapshots</button>
        @if (draft.status === 'RETURNED') {
          @for (item of draft.decisions; track item.revision) { <p>Return reason: {{ item.reason }}</p> }
        }
        @if (snapshots(); as versions) {
          @for (version of versions; track version.revision) {
            <section aria-label="Retained submission snapshot">
              <h5>Submitted revision {{ version.revision }}</h5>
              <p>{{ version.journalNumber }} · {{ version.description }} · {{ version.currency }} · {{ version.postingDate }}</p>
              <table><caption>Retained submitted lines</caption><thead><tr><th>Account</th><th>Debit</th><th>Credit</th></tr></thead><tbody>
                @for (line of version.lines; track line.lineNumber) { <tr><td>{{ line.accountCode }}</td><td>{{ line.debit }}</td><td>{{ line.credit }}</td></tr> }
              </tbody></table>
            </section>
          }
        }
      }
      @if (canSubmit()) {
        <button matButton type="button" [disabled]="busy()" (click)="loadPreview()">Preview standard journal</button>
        @if (preview(); as intent) {
          <section aria-label="Standard journal submission review">
            <p>Review exact server preview · {{ intent.currency }} · Debit {{ intent.totalDebit }} · Credit {{ intent.totalCredit }} · revision {{ intent.revision }}</p>
            <label><input type="checkbox" [ngModel]="reviewedIntent()" (ngModelChange)="reviewedIntent.set($event)" [disabled]="busy()" /> I reviewed this exact standard journal preview for submission.</label>
            <button matButton type="button" [disabled]="busy() || !reviewedIntent()" (click)="decide('submit')">Submit standard journal for review</button>
          </section>
        }
      }
      @if (canPost()) {
        <button matButton type="button" [disabled]="busy()" (click)="loadPreview(true)">Preview native journal for posting</button>
        @if (preview(); as exact) {
          <section aria-label="Independent native posting review">
            <p>Confirm these current server amounts · {{ exact.currency }} · debit {{ exact.totalDebit }} · credit {{ exact.totalCredit }} · revision {{ exact.revision }}</p>
            <label>Native posting reason <textarea [ngModel]="postReason" (ngModelChange)="postReason = $event; reviewedPost.set(false)" maxlength="2000" [disabled]="busy()"></textarea></label>
            <label><input type="checkbox" [ngModel]="reviewedPost()" (ngModelChange)="reviewedPost.set($event)" [disabled]="busy()" /> I independently reviewed this exact journal and approve posting these amounts to the native ledger.</label>
            <button matButton type="button" [disabled]="busy() || !reviewedPost() || !postReason.trim()" (click)="post()">Approve and post native journal</button>
          </section>
        }
      }
      @if (canReturn()) {
        <section aria-label="Independent return review">
          <label>Journal return reason <textarea [ngModel]="returnReason" (ngModelChange)="returnReason = $event; reviewedIntent.set(false)" maxlength="2000" [disabled]="busy()"></textarea></label>
          <label><input type="checkbox" [ngModel]="reviewedIntent()" (ngModelChange)="reviewedIntent.set($event)" [disabled]="busy()" /> I independently reviewed this exact submitted journal for return.</label>
          <button matButton type="button" [disabled]="busy() || !reviewedIntent() || !returnReason.trim()" (click)="decide('return')">Return standard journal</button>
        </section>
      }
    }
    @if (canWrite() || editing()) {
      <form #form="ngForm" (ngSubmit)="form.valid && save()"><fieldset [disabled]="busy() || unknown()">
        <legend>{{ editing()?.action === 'rework' ? 'Rework returned native draft' : editing() ? 'Edit native journal draft' : 'Create standard native journal draft' }}</legend>
        @if (editing(); as editingBasis) {
          <p>Journal {{ editingBasis.journalNumber }} · exact revision {{ editingBasis.revision }}. Journal number and period cannot change.</p>
        } @else {
          <label>Journal number <input name="number" [(ngModel)]="number" (ngModelChange)="reviewed.set(false)" required maxlength="100" /></label>
        }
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
        <button matButton type="submit" [disabled]="form.invalid || !reviewed() || !validDraft() || !!pendingEdit()">{{ editing()?.action === 'rework' ? 'Save reworked native draft' : editing() ? 'Save native draft changes' : 'Save standard journal draft' }}</button>
        @if (editing()) { <button matButton type="button" [disabled]="busy()" (click)="cancelEdit()">Cancel journal draft changes</button> }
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
  readonly lifecycle = computed(() => typeof this.setup().canReview === 'boolean');
  readonly pendingReversal = signal<PendingReversal | null>(null);
  readonly reversalVerified = signal<string | null>(null);
  readonly reversalReviewed = signal(false);
  reversalNumber = ''; reversalDate = ''; reversalReason = ''; reversalEvidence = '';
  readonly canReverse = computed(() => this.posting() && this.setup().canDraft && this.setup().canReadLedger === true &&
    this.listCanReadLedger() && this.rights()?.canReverse === true && this.detail()?.status === 'POSTED' &&
    !this.detail()?.reversalOf && !this.detail()?.reversedBy && !this.pendingReversal() && !this.pendingPost());
  readonly posting = computed(() => this.setup().nativePosting === true);
  readonly pendingPost = signal<PostBasis | null>(null);
  readonly receipt = signal<ReturnType<typeof decodePostingReceipt> | null>(null);
  readonly ledger = signal<{ lineNumber: number; accountCode: string; postingDate: string; signed: string }[] | null>(null);
  readonly listCanReadLedger = signal(false);
  private postingBasis: PostBasis | null = null;
  postReason = '';
  readonly reviewedPost = signal(false);
  readonly canPost = computed(() => this.posting() && !this.pendingPost() && !this.pendingReview() &&
    !this.editing() && !this.pendingEdit() && this.rights()?.canPost === true && this.detail()?.status === 'SUBMITTED' &&
    !!this.session.current() && this.detail()?.createdByUserId !== this.session.current()?.userId);
  readonly showLedgerAllowed = computed(() => this.posting() && this.setup().canReadLedger === true && this.listCanReadLedger() &&
    this.receipt()?.status === 'POSTED' && this.detail()?.id === this.receipt()?.journalId &&
    this.detail()?.revision === this.receipt()?.postedRevision && this.detail()?.status === 'POSTED');
  readonly listCanDraft = signal(false);
  readonly rights = signal<ReviewRights | null>(null);
  readonly preview = signal<ReturnType<typeof decodeJournalPreview> | null>(null);
  readonly snapshots = signal<ReturnType<typeof decodeJournalSnapshots> | null>(null);
  readonly reviewedIntent = signal(false);
  readonly editing = signal<EditBasis | null>(null);
  readonly pendingEdit = signal<PendingEdit | null>(null);
  readonly canEditDraft = computed(() => this.canChangeDraft('edit'));
  readonly canReworkDraft = computed(() => this.canChangeDraft('rework'));
  readonly pendingReview = signal<{id: string; revision: string; intent: Intent} | null>(null);
  returnReason = '';
  readonly canSubmit = computed(() => this.lifecycle() && !this.pendingReview() && !this.editing() && !this.pendingEdit() && this.setup().canDraft && this.rights()?.canSubmit === true &&
    ['DRAFT', 'RETURNED'].includes(this.detail()?.status ?? '') && this.detail()?.createdByUserId === this.session.current()?.userId);
  readonly canReturn = computed(() => this.lifecycle() && !this.pendingPost() && !this.pendingReview() && this.setup().canReview === true && this.rights()?.canReturn === true &&
    this.detail()?.status === 'SUBMITTED' && !!this.session.current() && this.detail()?.createdByUserId !== this.session.current()?.userId);
  readonly canWrite = computed(() => !this.pendingPost() && this.setup().canDraft && !!this.period() && this.listCanDraft() && this.list()?.bookkeepingActive === true);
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
      this.error.set(''); this.busy.set(false); this.unknown.set(false); this.listCanDraft.set(false); this.listCanReadLedger.set(false); this.pendingReversal.set(null); this.resetReversal(); this.pendingPost.set(null); this.receipt.set(null); this.ledger.set(null); this.postingBasis = null; this.pendingReview.set(null); this.pendingEdit.set(null); this.editing.set(null); this.resetReview(); this.clearDraft(); });
  });
  constructor() { inject(DestroyRef).onDestroy(() => this.operation?.unsubscribe()); }
  selectPeriod(value: string): void {
    if (this.busy() || (this.unknown() || this.pendingReview() || this.editing() || this.pendingEdit() || this.pendingPost() || this.pendingReversal()) && this.periodId() !== value) return;
    this.periodId.set(value); this.list.set(null); this.detail.set(null); this.error.set(''); this.ledger.set(null); this.resetReversal(); this.receipt.set(null); this.postingBasis = null; this.resetReview(); this.clearDraft();
  }
  add(): void { if (this.lines().length < 100) this.lines.update(v => [...v, emptyLine()]); this.reviewed.set(false); }
  remove(index: number): void { if (this.lines().length > 2) this.lines.update(v => v.filter((_, i) => i !== index)); this.reviewed.set(false); }
  validDraft(): boolean {
    const p = this.period();
    return !!p && token(this.number) && this.number.length <= 100 && token(this.description) && this.description.length <= 1000 &&
      date(this.postingDate) && this.postingDate >= p.start && this.postingDate <= p.end && validDraftLines(this.lines());
  }
  private resetReview(): void { this.rights.set(null); this.preview.set(null); this.snapshots.set(null); this.reviewedIntent.set(false); this.reviewedPost.set(false); this.postReason = ''; this.returnReason = ''; }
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
    this.busy.set(true); this.list.set(null); this.listCanDraft.set(false); this.listCanReadLedger.set(false); this.error.set('');
    const lifecycle = this.lifecycle();
    const params: Record<string, string> = { periodId: p.id, page: String(page), pageSize: '25' };
    if (!lifecycle) params['status'] = 'DRAFT';
    this.operation = this.http.get<unknown>(this.url(), { params })
      .pipe(timeout(15000)).subscribe({
        next: value => {
          if (!this.current(client, generation, decision, p.id)) return;
          this.busy.set(false);
          try {
            const rights = capabilities(value, lifecycle, false, this.posting());
            const list = decodeJournalList(value, client, p.id, lifecycle ? null : 'DRAFT', page);
            if (list.journals.some(j => !validNativeJournalStatus(j.status, j.revision, lifecycle, this.posting()) || j.currency !== p.currency || j.invoiceOrigin ||
                !date(j.postingDate) || j.postingDate < p.start || j.postingDate > p.end)) throw new Error('Invalid draft list');
            this.listCanDraft.set(rights.canDraft); this.listCanReadLedger.set(rights.canReadLedger); this.list.set(list);
          } catch { this.error.set('The saved draft list could not be verified for this period.'); }
        },
        error: failure => { if (!this.current(client, generation, decision, p.id)) return; this.busy.set(false); this.error.set('Saved drafts are unavailable.'); if (failure.status === 401) this.session.clear(); },
      });
  }
  open(id: string): void {
    if (this.editing() || this.pendingEdit() || !this.list()?.journals.some(j => j.id === id)) return;
    this.read(id);
  }
  private read(id: string): void {
    const p = this.period(), client = this.clientId(), generation = this.session.invalidation(), decision = this.setup().acceptanceDecisionId;
    if (!p || this.busy() || !nonzero(id) || !this.session.current()) return;
    this.busy.set(true); this.detail.set(null); this.error.set(''); this.resetReview(); this.resetReversal();
    this.operation = this.http.get<unknown>(this.url() + '/' + id).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false);
        try {
          const lifecycle = this.lifecycle();
          const right = capabilities(value, lifecycle, true, this.posting());
          const j = decodeOperationalJournal(value, client);
          const actor = this.session.current()?.userId;
          if (j.id !== id || j.periodId !== p.id || j.currency !== p.currency || !validNativeJournalStatus(j.status, j.revision, lifecycle, this.posting()) ||
              (j.status === 'RETURNED' && !j.decisions.some(d => BigInt(d.revision) + 1n === BigInt(j.revision))) || !lifecycle && j.decisions.length !== 0 ||
              new Set(j.decisions.map(d => d.revision)).size !== j.decisions.length ||
              j.decisions.some(d => (d.decision !== 'RETURN' && !(this.posting() && j.status === 'POSTED' && d.decision === 'APPROVE')) ||
                d.actorUserId === j.createdByUserId || BigInt(d.revision) >= BigInt(j.revision)) ||
              j.status === 'POSTED' && (j.decisions.filter(d => d.decision === 'APPROVE').length !== 1 ||
                !j.decisions.some(d => d.decision === 'APPROVE' && BigInt(d.revision) + 1n === BigInt(j.revision))) ||
              right.canPost && (j.status !== 'SUBMITTED' || !actor || j.createdByUserId === actor) ||
              right.canSubmit && (!['DRAFT', 'RETURNED'].includes(j.status) || j.createdByUserId !== actor) ||
              right.canReturn && (j.status !== 'SUBMITTED' || j.createdByUserId === actor) ||
              right.canEdit && (j.status !== 'DRAFT' || j.createdByUserId !== actor) ||
              right.canRework && (j.status !== 'RETURNED' || j.createdByUserId !== actor) ||
              right.canReverse && (j.status !== 'POSTED' || !!j.reversalOf || !!j.reversedBy) ||
              (j.reversalOf || j.reversedBy) && (!this.posting() || typeof record(value)['canReverse'] !== 'boolean') ||
              j.reversalOf && (right.canEdit || right.canRework || j.reversalOf.reversalStatus !== j.status ||
                j.reversalOf.originalJournalId === j.id || j.createdByUserId !== j.reversalOf.preparedByUserId) ||
              j.reversedBy && (j.status !== 'POSTED' || j.reversedBy.originalRevision !== j.revision) ||
              j.invoiceOrigin || !date(j.postingDate) ||
              j.postingDate < p.start || j.postingDate > p.end || !validDraftLines(j.lines)) throw new Error('Invalid native journal');
          if (!right.canDraft) this.listCanDraft.set(false);
          const pending = this.pendingReview();
          if (pending?.id === id && BigInt(j.revision) > BigInt(pending.revision) && (pending.intent === 'return' && j.status === 'RETURNED' ||
              pending.intent === 'submit' && (j.status === 'SUBMITTED' || j.status === 'RETURNED'))) this.pendingReview.set(null);
          const pendingEdit = this.pendingEdit();
          if (pendingEdit?.id === id && this.editConfirmed(pendingEdit, j)) this.pendingEdit.set(null);
          const receipt = this.receipt(), basis = this.postingBasis;
          if (receipt?.journalId === j.id && (!basis || j.status !== 'POSTED' || j.revision !== receipt.postedRevision ||
              j.postingDate !== basis.postingDate || j.journalNumber !== basis.journalNumber ||
              JSON.stringify(j.lines) !== JSON.stringify(basis.lines) ||
              !j.decisions.some(d => d.decision === 'APPROVE' && d.actorUserId === receipt.actorUserId && d.revision === receipt.submittedRevision)))
            throw new Error('Posted journal does not match confirmed manual receipt');
          this.rights.set(right); this.detail.set(j);
          const reversal = this.pendingReversal();
          if (reversal?.original.id === j.id && j.reversedBy && this.sameReversalLink(reversal, j.reversedBy)) {
            this.read(j.reversedBy.reversalJournalId);
          } else if (reversal && j.reversalOf && this.sameReversalLink(reversal, j.reversalOf) &&
              j.id === j.reversalOf.reversalJournalId && j.status === 'DRAFT' && j.revision === '1' &&
              j.postingDate === reversal.postingDate && j.journalNumber === reversal.number && this.mirrored(j, reversal.original)) {
            this.pendingReversal.set(null);
          }
        } catch { this.error.set('The retained journal could not be verified as a standard draft in this period.'); }
      },
      error: failure => { if (!this.current(client, generation, decision, p.id)) return; this.busy.set(false); this.error.set('Journal draft is unavailable.'); if (failure.status === 401) this.session.clear(); },
    });
  }
  inspectReview(): void {
    const pending = this.pendingReview();
    if (pending) this.read(pending.id);
  }
  loadPreview(posting = false): void {
    const j = this.detail();
    if (!j || this.busy() || (posting ? !this.canPost() : !this.canSubmit())) return;
    this.preview.set(null); this.reviewedIntent.set(false); this.reviewedPost.set(false);
    this.reviewRead(j.id, j.revision, 'preview', value => this.preview.set(decodeJournalPreview(value, j)));
  }
  readSnapshots(): void {
    const j = this.detail();
    if (!j || this.busy() || !this.lifecycle() || j.status === 'DRAFT' && j.decisions.length === 0) return;
    this.snapshots.set(null);
    this.reviewRead(j.id, j.revision, 'snapshots', value => {
      const versions = decodeJournalSnapshots(value, j);
      if (!versions.length || versions.some(version =>
          BigInt(version.revision) > BigInt(j.revision) || version.invoiceOrigin || version.sourceOrigins?.length ||
          version.journalNumber !== j.journalNumber || version.currency !== j.currency ||
          !date(version.postingDate) || !validDraftLines(version.lines)) ||
          j.decisions.some(d => !versions.some(v => v.revision === d.revision)) ||
          (j.status === 'SUBMITTED' && !versions.some(v => v.revision === j.revision) ||
            j.status === 'RETURNED' && !j.decisions.some(d => BigInt(d.revision) + 1n === BigInt(j.revision))))
        throw new Error('Unsupported submission evidence');
      this.snapshots.set(versions);
    });
  }
  private reviewRead(id: string, revision: string, name: 'preview' | 'snapshots', receive: (value: unknown) => void): void {
    const p = this.period(), client = this.clientId(), generation = this.session.invalidation(), decision = this.setup().acceptanceDecisionId;
    if (!p || !this.session.current()) return;
    this.busy.set(true); this.error.set('');
    this.operation = this.http.get<unknown>(this.url() + '/' + id + '/' + name).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, generation, decision, p.id) || this.detail()?.id !== id || this.detail()?.revision !== revision) return;
        this.busy.set(false);
        try { receive(value); } catch { this.error.set('The retained ' + name + ' could not be verified against this exact journal.'); }
      },
      error: failure => { if (!this.current(client, generation, decision, p.id)) return; this.busy.set(false);
        this.error.set('Journal ' + name + ' unavailable. Reload the saved journal to check its current status.'); if (failure.status === 401) this.session.clear(); },
    });
  }
  decide(intent: Intent): void {
    const j = this.detail(), p = this.period(), client = this.clientId(), generation = this.session.invalidation(),
      decision = this.setup().acceptanceDecisionId, preview = this.preview(), reason = this.returnReason.trim();
    if (!j || !p || this.busy() || this.pendingPost() || !this.reviewedIntent() || !this.session.current()) return;
    if (intent === 'submit' ? !this.canSubmit() || !preview || preview.journalId !== j.id || preview.revision !== j.revision :
        !this.canReturn() || !token(reason) || reason.length > 2000) return;
    const body = intent === 'submit' ? { revision: j.revision, previewDigest: preview!.digest, reviewed: true } :
      { revision: j.revision, reason, reviewed: true };
    this.busy.set(true); this.error.set(''); this.reviewedIntent.set(false);
    this.operation = this.http.post<unknown>(this.url() + '/' + j.id + '/' + intent, body).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false); this.resetReview(); this.list.set(null);
        const ack = value as Record<string, unknown> | null;
        if (!ack || Object.keys(ack).length !== 1 || ack[intent === 'submit' ? 'accepted' : 'returned'] !== true) {
          this.pendingReview.set({ id: j.id, revision: j.revision, intent }); return;
        }
        this.read(j.id);
      },
      error: failure => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false); this.resetReview(); this.list.set(null);
        if (failure.status === 400 || failure.status === 403 || failure.status === 409)
          this.error.set('The server refused this review. Refresh the journal list and recheck the exact retained revision.');
        else this.pendingReview.set({ id: j.id, revision: j.revision, intent });
        if (failure.status === 401) this.session.clear();
      },
    });
  }
  post(): void {
    const j = this.detail(), p = this.period(), preview = this.preview(), actor = this.session.current()?.userId;
    const reason = this.postReason.trim(), generation = this.session.invalidation(), clientId = this.clientId();
    if (!j || !p || !actor || !this.canPost() || this.busy() || !this.reviewedPost() || !token(reason) ||
        reason.length > 2000 || !preview || preview.journalId !== j.id || preview.revision !== j.revision) return;
    const pending: PostBasis = { id: j.id, revision: j.revision, clientId, periodId: p.id, actor, generation,
      commandId: crypto.randomUUID(), digest: preview.digest, lines: j.lines, postingDate: j.postingDate, journalNumber: j.journalNumber };
    this.pendingPost.set(pending); this.receipt.set(null); this.ledger.set(null); this.postingBasis = pending;
    this.commandPosting(pending, reason);
  }
  recoverPost(): void {
    const pending = this.pendingPost();
    if (pending && !this.busy()) this.commandPosting(pending);
  }
  private commandPosting(pending: PostBasis, reason?: string): void {
    const decision = this.setup().acceptanceDecisionId;
    if (!this.posting() || this.session.current()?.userId !== pending.actor ||
        !this.current(pending.clientId, pending.generation, decision, pending.periodId)) return;
    this.busy.set(true); this.error.set(''); this.reviewedPost.set(false); this.postReason = '';
    const request = reason === undefined
      ? this.http.get<unknown>('/api/ui/accounting/clients/' + pending.clientId + '/operational-posting-receipts/' + pending.commandId)
      : this.http.post<unknown>(this.url() + '/' + pending.id + '/post', { revision: pending.revision, previewDigest: pending.digest,
          reason, reviewed: true, commandId: pending.commandId });
    this.operation = request.pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(pending.clientId, pending.generation, decision, pending.periodId) ||
            this.session.current()?.userId !== pending.actor || this.pendingPost() !== pending) return;
        this.busy.set(false);
        try {
          const receipt = decodePostingReceipt(value, pending.clientId, pending.commandId, pending.actor);
          if (receipt.journalId !== pending.id || receipt.submittedRevision !== pending.revision || receipt.previewDigest !== pending.digest ||
              receipt.invoiceOrigin || Number.isNaN(Date.parse(receipt.recordedAt))) throw new Error('Receipt does not match native journal');
          this.receipt.set(receipt); this.pendingPost.set(null); this.read(receipt.journalId);
        } catch { this.error.set('The retained receipt could not be verified against the exact native posting command.'); }
      },
      error: failure => {
        if (!this.current(pending.clientId, pending.generation, decision, pending.periodId)) return;
        this.busy.set(false); this.error.set('Posting is unconfirmed. Only a matching committed receipt can confirm this command.');
        if (failure.status === 401) this.session.clear();
      },
    });
  }
  readLedger(forReversal = false): void {
    const receipt = this.receipt(), original = this.detail(), p = this.period(), decision = this.setup().acceptanceDecisionId;
    if (!p || !original || this.busy() || (forReversal ? !this.canReverse() : !receipt || !this.showLedgerAllowed())) return;
    const basis = { clientId: original.clientId, generation: this.session.invalidation(), lines: original.lines,
      postingDate: original.postingDate, journalNumber: original.journalNumber };
    if (forReversal) { this.reversalVerified.set(null); this.reversalReviewed.set(false); }
    this.busy.set(true); this.error.set(''); this.ledger.set(null);
    const url = '/api/ui/accounting/clients/' + basis.clientId + '/operational-ledger';
    this.operation = this.http.get<unknown>(url, { params: { periodId: p.id, page: '0', pageSize: '100', includeZeroAccounts: 'false' } })
      .pipe(timeout(15000)).subscribe({
        next: value => {
          if (!this.current(basis.clientId, basis.generation, decision, p.id) || this.detail() !== original || (forReversal ? !this.canReverse() : this.receipt() !== receipt || !this.showLedgerAllowed())) return;
          this.busy.set(false);
          try {
            const view = decodeOperationalLedger(value, basis.clientId, p.id);
            if (record(value)['nativeManualLedger'] !== true || !view.bookkeepingActive || view.page !== 0 || view.pageSize !== 100 ||
                view.currency !== p.currency || view.periodCode !== p.code || view.basis !== p.basis ||
                !['NATIVE_POSTED_PERIOD_ACTIVITY', 'NATIVE_POSTED_ACTIVITY_WITH_REVIEWED_OPENING'].includes(view.trialBalance.source) ||
                view.trialBalance.fromDate !== p.start || view.trialBalance.toDate !== p.end ||
                view.entries.some(e => e.reversesJournalId === e.journalId || e.reversedByJournalId === e.journalId ||
                  (e.reversesJournalId && e.reversedByJournalId) || (e.reversedByJournalId ? e.reversedByStatus !== 'POSTED' : !!e.reversedByStatus)))
              throw new Error('Unsupported native ledger');
            for (const row of view.entries) {
              const entry = record(row);
              const source = entry['sourceType'];
              const invoice = source === 'SALES_INVOICE' || source === 'PURCHASE_INVOICE';
              const credit = source === 'SALES_CREDIT_NOTE' || source === 'PURCHASE_CREDIT_NOTE';
              if (credit && (record(value)['nativeCreditPosting'] !== true || !nonzero(entry['creditNoteId']) ||
                  !nonzero(entry['creditSubmissionId']) || row.reversesJournalId || row.reversedByJournalId ||
                  row.reversedByStatus || row.journalId === original.id) ||
                  !credit && (entry['creditNoteId'] != null || entry['creditSubmissionId'] != null)) throw new Error('Unexpected credit ledger provenance');
              if (invoice && (record(value)['nativeInvoicePosting'] !== true || !nonzero(entry['invoiceId']) ||
                  !nonzero(entry['invoiceSubmissionId']) || row.reversesJournalId || row.reversedByJournalId) ||
                  !invoice && (entry['invoiceId'] != null || entry['invoiceSubmissionId'] != null) ||
                  invoice && row.journalId === original.id) throw new Error('Unexpected invoice ledger provenance');
            }
            const found = view.entries.filter(e => e.journalId === original.id);
            if (found.length !== basis.lines.length || new Set(found.map(e => e.lineNumber)).size !== found.length)
              throw new Error('Confirmed journal not complete in current ledger page');
            const expectedReverses = original.reversalOf?.originalJournalId ?? null;
            const expectedReversedBy = original.reversedBy?.reversalStatus === 'POSTED' ? original.reversedBy.reversalJournalId : null;
            this.ledger.set(found.map(row => {
              const corresponding = basis.lines.find(l => l.lineNumber === row.lineNumber);
              if (!corresponding || (row.reversesJournalId ?? null) !== expectedReverses ||
                  (row.reversedByJournalId ?? null) !== expectedReversedBy ||
                  row.accountCode !== corresponding.accountCode || row.postingDate !== basis.postingDate ||
                  row.journalNumber !== basis.journalNumber || amount(row.debit) !== amount(corresponding.debit) ||
                  amount(row.credit) !== amount(corresponding.credit)) throw new Error('Native posted line mismatch');
              return { lineNumber: row.lineNumber, accountCode: row.accountCode, postingDate: row.postingDate,
                signed: signedPostedMovement(row.debit, row.credit) };
            }));
            if (forReversal) this.reversalVerified.set(original.id);
          } catch { this.error.set('This ledger page did not prove all matching journal movements.'); }
        },
        error: failure => {
          if (!this.current(basis.clientId, basis.generation, decision, p.id)) return;
          this.busy.set(false); this.error.set('The native ledger could not be read.');
          if (failure.status === 401) this.session.clear();
        },
      });
  }
  private resetReversal(): void {
    this.reversalVerified.set(null); this.reversalReviewed.set(false);
    this.reversalNumber = this.reversalDate = this.reversalReason = this.reversalEvidence = '';
  }
  private sameReversalLink(context: PendingReversal, link: NonNullable<JournalDetail['reversalOf']>): boolean {
    return link.originalJournalId === context.original.id && link.originalRevision === context.revision &&
      (!context.draftId || link.reversalJournalId === context.draftId) && link.reversalJournalId !== context.original.id &&
      link.reason === context.reason && link.evidenceReference === context.evidence && link.preparedByUserId === context.actor;
  }
  private mirrored(draft: JournalDetail, original: JournalDetail): boolean {
    return draft.clientId === original.clientId && draft.periodId === original.periodId && draft.currency === original.currency &&
      draft.lines.length === original.lines.length && draft.lines.every(line => {
        const before = original.lines.find(row => row.lineNumber === line.lineNumber);
        return !!before && before.accountId === line.accountId && before.accountCode === line.accountCode &&
          amount(before.debit) === amount(line.credit) && amount(before.credit) === amount(line.debit);
      });
  }
  validReversal(): boolean {
    const p = this.period(), j = this.detail();
    return !!p && !!j && token(this.reversalNumber) && this.reversalNumber.trim() !== j.journalNumber && this.reversalNumber.length <= 100 &&
      date(this.reversalDate) && this.reversalDate >= p.start && this.reversalDate <= p.end && token(this.reversalReason) &&
      this.reversalReason.length <= 2000 && token(this.reversalEvidence) && this.reversalEvidence.length <= 500;
  }
  inspectReversal(): void {
    const pending = this.pendingReversal();
    if (pending && this.session.current()?.userId === pending.actor) this.read(pending.original.id);
  }
  reverse(): void {
    const j = this.detail(), p = this.period(), client = this.clientId(), actor = this.session.current()?.userId,
      generation = this.session.invalidation(), decision = this.setup().acceptanceDecisionId;
    if (!j || !p || !actor || !this.canReverse() || this.busy() || this.reversalVerified() !== j.id ||
        !this.reversalReviewed() || !this.validReversal()) return;
    const pending: PendingReversal = { original: j, revision: j.revision, number: this.reversalNumber.trim(), postingDate: this.reversalDate,
      reason: this.reversalReason.trim(), evidence: this.reversalEvidence.trim(), actor };
    this.pendingReversal.set(pending); this.busy.set(true); this.reversalReviewed.set(false); this.error.set('');
    this.operation = this.http.post<unknown>(this.url() + '/' + j.id + '/reversal', {
      revision: j.revision, periodId: p.id, postingDate: pending.postingDate, journalNumber: pending.number, reason: pending.reason,
      evidenceReference: pending.evidence, reviewed: true,
    }).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false);
        const saved = value as { id?: unknown } | null;
        if (nonzero(saved?.id) && saved.id !== j.id) {
          this.pendingReversal.set({ ...pending, draftId: saved.id }); this.read(j.id);
        }
      },
      error: failure => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false); this.error.set('Reversal draft is unconfirmed. Inspect the retained original link before continuing.');
        if (failure.status === 401) this.session.clear();
      },
    });
  }
  private canChangeDraft(action: EditAction): boolean {
    const j = this.detail(), rights = this.rights(), actor = this.session.current()?.userId;
    if (!j || !rights || !actor || this.editing() || this.pendingEdit() || this.pendingReview() || this.pendingPost() || this.unknown() ||
        !this.lifecycle() || !this.setup().canDraft || !!j.reversalOf || j.createdByUserId !== actor) return false;
    return action === 'edit' ? j.status === 'DRAFT' && rights.canEdit : j.status === 'RETURNED' && rights.canRework;
  }
  beginEdit(): void {
    const j = this.detail();
    if (!j || this.busy()) return;
    const action = j.status === 'RETURNED' ? 'rework' : 'edit';
    if (!this.canChangeDraft(action)) return;
    this.editing.set({ id: j.id, revision: j.revision, journalNumber: j.journalNumber, action });
    this.number = j.journalNumber; this.description = j.description; this.postingDate = j.postingDate;
    this.lines.set(j.lines.map(({ accountCode, description, debit, credit }) => ({ accountCode, description, debit, credit })));
    this.preview.set(null); this.reviewedIntent.set(false); this.reviewed.set(false);
  }
  cancelEdit(): void { if (!this.busy()) { this.editing.set(null); this.clearDraft(); } }
  inspectEdit(): void {
    const pending = this.pendingEdit();
    if (pending) this.read(pending.id);
  }
  private editConfirmed(edit: PendingEdit, j: ReturnType<typeof decodeOperationalJournal>): boolean {
    return j.status === 'DRAFT' && j.id === edit.id && BigInt(j.revision) === BigInt(edit.revision) + 1n &&
      j.journalNumber === edit.journalNumber && j.description === edit.description && j.postingDate === edit.postingDate &&
      j.lines.length === edit.lines.length && j.lines.every((line, i) => {
        const expected = edit.lines[i];
        return !!expected && line.accountCode === expected.accountCode && line.description === expected.description &&
          amount(line.debit) === amount(expected.debit) && amount(line.credit) === amount(expected.credit);
      });
  }
  private saveChange(basis: EditBasis): void {
    const j = this.detail(), p = this.period(), client = this.clientId(), decision = this.setup().acceptanceDecisionId,
      generation = this.session.invalidation(), actor = this.session.current()?.userId, rights = this.rights();
    if (!j || !p || !actor || j.createdByUserId !== actor || this.pendingEdit() || this.pendingReview() ||
        this.busy() || this.unknown() || !this.validDraft() || this.number !== basis.journalNumber || !this.reviewed() ||
        j.id !== basis.id || j.revision !== basis.revision || j.journalNumber !== basis.journalNumber ||
        !this.lifecycle() || !this.setup().canDraft ||
        (basis.action === 'edit' ? !rights?.canEdit || j.status !== 'DRAFT' : !rights?.canRework || j.status !== 'RETURNED')) return;
    const edit: PendingEdit = { ...basis, description: this.description.trim(), postingDate: this.postingDate,
      lines: this.lines().map(line => ({ ...line, accountCode: line.accountCode.trim(), description: line.description.trim() })) };
    this.busy.set(true); this.reviewed.set(false); this.error.set('');
    this.operation = this.http.post<unknown>(this.url() + '/' + j.id + '/' + basis.action, {
      revision: edit.revision, description: edit.description, postingDate: edit.postingDate, lines: edit.lines, reviewed: true,
    }).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false); this.editing.set(null); this.clearDraft(); this.resetReview(); this.list.set(null);
        this.pendingEdit.set(edit);
        const ack = value as Record<string, unknown> | null;
        if (ack && Object.keys(ack).length === 1 && ack['id'] === edit.id) this.read(edit.id);
      },
      error: failure => {
        if (!this.current(client, generation, decision, p.id)) return;
        this.busy.set(false); this.editing.set(null); this.resetReview(); this.list.set(null);
        if (failure.status === 400 || failure.status === 403 || failure.status === 409)
          this.error.set('The server refused this draft change. Reload the exact journal before rechecking.');
        else this.pendingEdit.set(edit);
        if (failure.status === 401) this.session.clear();
      },
    });
  }
  save(): void {
    const edit = this.editing();
    if (edit) { this.saveChange(edit); return; }
    if (this.pendingEdit()) return;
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
