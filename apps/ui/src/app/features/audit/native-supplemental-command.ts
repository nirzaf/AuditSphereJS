import { Component, DestroyRef, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { decode, obj, sha256 } from '../../core/decode';
import { decodeProcedureCommandLookup, decodeProcedureCommandPreview, decodeProcedureCommandReceipt,
  decodeProcedureCommandState } from './fieldwork-contracts';

const capability = (raw: unknown, path: string) => {
  if ((raw as Record<string, unknown>)?.['nativeSupplementalOnly'] !== true) throw new Error(`${path}: native workpaper capability expected`);
};
const hash = (value: string) => sha256(value, 'hash');
export const supplementalProcedureState = (raw: unknown, path: string) => {
  capability(raw, path);
  const state = decodeProcedureCommandState(raw, path);
  hash(state.stateHash);
  const b = state.basis;
  if (![b.definitionRevision, b.inputGeneration, b.currentResultRevision, b.latestResultRevision].every(Number.isSafeInteger) ||
      b.definitionRevision < 1 || b.inputGeneration < 1 || b.latestResultRevision > b.currentResultRevision ||
      (!!b.latestResultId !== (b.latestResultRevision > 0)) || b.canReview && !b.latestResultId ||
      b.applicabilityStatus.toUpperCase() !== 'APPLICABLE') throw new Error('Unsupported exact supplemental basis');
  return state;
};
const nativePreview = (raw: unknown, path: string) => {
  capability(raw, path);
  const preview = decodeProcedureCommandPreview(raw, path);
  hash(preview.requestHash);
  return preview;
};
const receiptCodec = obj({ receipt: decodeProcedureCommandReceipt });
type State = ReturnType<typeof supplementalProcedureState>;
type Preview = ReturnType<typeof nativePreview>;
type Receipt = ReturnType<typeof decodeProcedureCommandReceipt>;
type Action = 'SUBMIT_RESULT' | 'REVIEW_RESULT';
type TypedRef = { kind: 'MANUAL_REFERENCE'; linkId: null; physicalLinkId: null; manualReference: string; observation: string };
type Request = {
  requestId: string; action: Action; expectedDefinitionRevision: number; expectedInputGeneration: number; expectedResultRevision: number;
  resultId: string | null; workPerformed: string | null; conclusion: string | null; structuredResultJson: string | null;
  evidenceReferences: string[] | null; evidenceSelections: TypedRef[] | null; decision: 'REVIEWED' | null; comment: string | null;
  reviewed: false; expectedRequestHash: null;
};
type Reviewed = { state: State; preview: Preview; request: Request };
export type SupplementalCommandTarget = { definitionId: string; code: string; resultId: string | null; workpaperId: string | null; action: Action };

@Component({
  selector: 'audit-native-supplemental-command',
  imports: [FormsModule, MatButtonModule, RouterLink],
  template: `
    <section aria-label="Workpaper-backed supplemental command">
      <h3>{{ target().code }} · workpaper-backed result</h3>
      <p>This is a manual supplemental procedure. A linked workpaper does not verify evidence or establish controlled programme coverage.</p>
      @if (basis(); as s) {
        <p>Current exact definition revision {{ s.basis.definitionRevision }} · input generation {{ s.basis.inputGeneration }}.</p>
        @if (s.basis.blockers.length) { <ul>@for (blocker of s.basis.blockers; track $index) { <li>{{ blocker }}</li> }</ul> }
        <fieldset [disabled]="busy() || !!pending()">
          @if (target().action === 'SUBMIT_RESULT' && s.basis.canSubmit) {
            <label>Workpaper work performed <textarea [(ngModel)]="work" maxlength="20000" (ngModelChange)="invalidate()"></textarea></label>
            <label>Workpaper result conclusion <textarea [(ngModel)]="conclusion" maxlength="4000" (ngModelChange)="invalidate()"></textarea></label>
            <label>Structured observation <textarea [(ngModel)]="structured" maxlength="4000" (ngModelChange)="invalidate()"></textarea></label>
            <label>Workpaper manual reference <input [(ngModel)]="reference" maxlength="500" (ngModelChange)="invalidate()" /></label>
            <label>Workpaper manual observation <textarea [(ngModel)]="observation" maxlength="4000" (ngModelChange)="invalidate()"></textarea></label>
          }
          @if (target().action === 'REVIEW_RESULT' && s.basis.canReview) {
            <p>Review applies to the exact retained submitted result shown above.</p>
            <label>Independent workpaper review comment <textarea [(ngModel)]="comment" maxlength="2000" (ngModelChange)="invalidate()"></textarea></label>
          }
          @if (target().action === 'SUBMIT_RESULT' ? s.basis.canSubmit : s.basis.canReview) {
            <button matButton type="button" (click)="preview()">Preview workpaper command</button>
          }
          @if (review(); as reviewed) {
            <section aria-label="Exact workpaper command preview">
              <p>{{ reviewed.request.action }} · {{ reviewed.preview.requestHash }}</p>
              @if (reviewed.request.workPerformed) { <p>{{ reviewed.request.workPerformed }}</p><p>{{ reviewed.request.conclusion }}</p>
                <p>{{ reviewed.request.structuredResultJson }}</p>
                @for (e of reviewed.request.evidenceSelections; track e.manualReference) { <p>{{ e.manualReference }} · {{ e.observation }}</p> }
              }
              @if (reviewed.request.comment) { <p>{{ reviewed.request.comment }}</p> }
              @if (reviewed.preview.blockers.length) { <ul>@for (b of reviewed.preview.blockers; track $index) { <li>{{ b }}</li> }</ul> }
              @if (reviewed.preview.canProceed && !reviewed.preview.blockers.length) {
                <label><input type="checkbox" [ngModel]="assent()" (ngModelChange)="assent.set($event)" /> I reviewed this exact workpaper command.</label>
                <button matButton type="button" [disabled]="!assent()" (click)="execute()">Confirm workpaper command</button>
              }
            </section>
          }
        </fieldset>
      }
      @if (pending(); as p) {
        <p>Original request {{ p.request.requestId }}. No command will be resent.</p>
        <button matButton type="button" [disabled]="busy()" (click)="recover()">Look up workpaper command receipt</button>
      } @else {
        @if (!receipt()) { <button matButton type="button" (click)="load()" [disabled]="busy()">Refresh exact workpaper basis</button> }
        <button matButton type="button" (click)="closed.emit()" [disabled]="busy()">Close workpaper command</button>
      }
      @if (message()) { <p role="status">{{ message() }}</p> }
      @if (receipt()?.workpaperId; as paperId) {
        <a [routerLink]="['/app/audit/workpapers', paperId]">Open retained workpaper</a>
      }
    </section>`,
})
export class NativeSupplementalCommand {
  readonly engagementId = input.required<string>();
  readonly target = input.required<SupplementalCommandTarget>();
  readonly updated = output<void>();
  readonly closed = output<void>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  readonly basis = signal<State | null>(null);
  readonly review = signal<Reviewed | null>(null);
  readonly pending = signal<Reviewed | null>(null);
  readonly receipt = signal<Receipt | null>(null);
  readonly assent = signal(false);
  readonly busy = signal(false);
  readonly message = signal('');
  work = ''; conclusion = ''; structured = ''; reference = ''; observation = ''; comment = '';
  private scopeRevision = 0;
  private editRevision = 0;
  constructor() {
    effect(() => {
      this.target(); this.engagementId(); this.session.current(); this.session.invalidation();
      untracked(() => {
        this.scopeRevision++; this.basis.set(null); this.pending.set(null); this.receipt.set(null);
        this.invalidate(); this.busy.set(false); this.message.set('');
        this.work = this.conclusion = this.structured = this.reference = this.observation = this.comment = '';
        void this.load();
      });
    });
    inject(DestroyRef).onDestroy(() => { this.scopeRevision++; });
  }
  private base() { return '/api/ui/procedures/' + this.target().definitionId + '/commands'; }
  invalidate(): void { this.editRevision++; this.review.set(null); this.assent.set(false); }
  private ticket() {
    const epoch = this.session.invalidation(), actor = this.session.current(), target = this.target(), engagement = this.engagementId(), scope = this.scopeRevision;
    return () => scope === this.scopeRevision && epoch === this.session.invalidation() && actor === this.session.current() &&
      target === this.target() && engagement === this.engagementId();
  }
  private compatible(s: State): boolean {
    const t = this.target(), b = s.basis;
    return b.procedureId === t.definitionId && b.sourceProcedureId === t.code &&
      (t.action === 'SUBMIT_RESULT' ? b.latestResultId === null && b.currentResultRevision === 0 :
        !!t.resultId && b.latestResultId === t.resultId && (b.latestResultStatus ?? '').toUpperCase() === 'SUBMITTED');
  }
  async load(): Promise<void> {
    if (!this.session.current()?.staff || this.busy() || this.pending() || this.receipt()) return;
    this.invalidate(); this.basis.set(null); this.busy.set(true); this.message.set('');
    const current = this.ticket();
    try {
      const state = await this.api.get(this.base() + '/state', supplementalProcedureState);
      if (!current()) return;
      if (!this.compatible(state)) throw new Error('Changed result scope');
      this.basis.set(state);
    } catch { if (current()) this.message.set('Current exact supplemental workpaper basis unavailable.'); }
    finally { if (current()) this.busy.set(false); }
  }
  async preview(): Promise<void> {
    const state = this.basis(), action = this.target().action;
    if (!state || !this.compatible(state) || this.busy() || this.pending() || this.receipt() ||
      (action === 'SUBMIT_RESULT' ? !state.basis.canSubmit : !state.basis.canReview)) return;
    const b = state.basis, submit = action === 'SUBMIT_RESULT', work = this.work.trim(), conclusion = this.conclusion.trim();
    const structured = this.structured.trim(), reference = this.reference.trim(), observation = this.observation.trim(), comment = this.comment.trim();
    const validText = (v: string, max: number) => !!v && v.length <= max;
    if (submit && (!validText(work, 20000) || !validText(conclusion, 4000) || !validText(structured, 4000) ||
        !validText(reference, 500) || !validText(observation, 4000)) || !submit && comment.length > 2000) {
      this.message.set('Complete the exact manual workpaper fields.'); return;
    }
    const request: Request = { requestId: crypto.randomUUID(), action, expectedDefinitionRevision: b.definitionRevision,
      expectedInputGeneration: b.inputGeneration, expectedResultRevision: submit ? b.currentResultRevision : b.latestResultRevision,
      resultId: submit ? null : b.latestResultId, workPerformed: submit ? work : null, conclusion: submit ? conclusion : null,
      structuredResultJson: submit ? JSON.stringify({ observation: structured }) : null,
      evidenceReferences: submit ? [reference] : null, evidenceSelections: submit ? [{
        kind: 'MANUAL_REFERENCE', linkId: null, physicalLinkId: null, manualReference: reference, observation,
      }] : null, decision: submit ? null : 'REVIEWED', comment: submit ? null : comment || null,
      reviewed: false, expectedRequestHash: null };
    this.invalidate();
    const current = this.ticket(), revision = this.editRevision;
    this.busy.set(true); this.message.set('');
    try {
      const response = await this.api.command(this.base() + '/preview', request);
      if (!current() || revision !== this.editRevision) return;
      if (!response.ok) throw new Error('Preview unavailable');
      const proof = decode(nativePreview, response.value);
      if (proof.requestId !== request.requestId || proof.action !== action ||
          JSON.stringify(proof.basis) !== JSON.stringify(state.basis)) throw new Error('Preview basis changed');
      this.review.set({ state, preview: proof, request });
    } catch { if (current()) this.message.set('Could not verify the exact workpaper command preview.'); }
    finally { if (current()) this.busy.set(false); }
  }
  async execute(): Promise<void> {
    const r = this.review();
    if (!r || this.busy() || this.pending() || !this.assent() || r.state !== this.basis() ||
        !this.compatible(r.state) || !r.preview.canProceed || !!r.preview.blockers.length) return;
    const current = this.ticket();
    this.pending.set(r); this.invalidate(); this.busy.set(true);
    try {
      const response = await this.api.command(this.base() + '/actions', { ...r.request, reviewed: true, expectedRequestHash: r.preview.requestHash });
      if (!current()) return;
      if (!response.ok && !response.unknown && !['idempotency.conflict', 'outcome.unknown'].includes(response.code)) {
        this.pending.set(null); this.basis.set(null); this.message.set('Action refused. Refresh the exact workpaper basis before reviewing again.'); return;
      }
      if (!response.ok) throw new Error('Outcome unconfirmed');
      this.complete(decode(receiptCodec, { receipt: response.value }).receipt, r);
    } catch { if (current()) this.message.set('Outcome unconfirmed. Look up the original receipt; no command will be resent.'); }
    finally { if (current()) this.busy.set(false); }
  }
  async recover(): Promise<void> {
    const r = this.pending();
    if (!r || this.busy() || !this.session.current()?.staff) return;
    const current = this.ticket(); this.busy.set(true);
    try {
      const result = await this.api.get(this.base() + '/receipts/' + r.request.requestId + '?requestHash=' + r.preview.requestHash, decodeProcedureCommandLookup);
      if (!current()) return;
      if (!result.found || !result.receipt) throw new Error('Receipt unavailable');
      this.complete(result.receipt, r);
    } catch { if (current()) this.message.set('Original receipt is not verified. No command was resent.'); }
    finally { if (current()) this.busy.set(false); }
  }
  private complete(receipt: Receipt, reviewed: Reviewed) {
    const t = this.target(), request = reviewed.request, actor = this.session.current();
    if (!actor || receipt.procedureId !== t.definitionId || receipt.sourceProcedureId !== t.code ||
        receipt.actorUserId !== actor.userId || !Number.isSafeInteger(receipt.actorEpoch) || String(receipt.actorEpoch) !== actor.generation ||
        receipt.requestId !== request.requestId || receipt.requestHash !== reviewed.preview.requestHash || receipt.action !== t.action ||
        receipt.definitionRevision !== request.expectedDefinitionRevision || receipt.inputGeneration !== request.expectedInputGeneration ||
        receipt.expectedResultRevision !== request.expectedResultRevision || !receipt.workpaperId || !receipt.resultId ||
        !receipt.evidenceDigest || !hash(receipt.evidenceDigest) ||
        (t.action === 'SUBMIT_RESULT' ? receipt.reviewId !== null || receipt.decision !== null ||
         receipt.resultRevision !== request.expectedResultRevision + 1 || receipt.resultStatus?.toUpperCase() !== 'SUBMITTED' :
          !receipt.reviewId || receipt.decision !== 'REVIEWED' || receipt.resultId !== t.resultId ||
          receipt.resultRevision !== request.expectedResultRevision || receipt.resultStatus?.toUpperCase() !== 'REVIEWED' ||
          t.workpaperId && receipt.workpaperId !== t.workpaperId)) throw new Error('Incorrect exact workpaper receipt');
    this.pending.set(null); this.basis.set(null); this.receipt.set(receipt);
    this.message.set('Verified workpaper command receipt: ' + t.action + '.'); this.updated.emit();
  }
}
