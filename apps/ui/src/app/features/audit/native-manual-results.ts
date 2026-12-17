import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { arr, bool, decode, guid, nullable, nat, obj, oneOf, sha256, str } from '../../core/decode';

const evidence = arr(obj({ reference: str(500), observation: str(4000) }), 50);
type Evidence = ReturnType<typeof evidence>;
const actionCodec = oneOf('SUBMIT', 'REVIEW');
type Action = ReturnType<typeof actionCodec>;
const provenance = { definitionId: guid, publicationId: guid, applicabilityId: guid, contentHash: sha256 };
const content = { workPerformed: str(20000), conclusion: str(4000), manualEvidence: evidence };
const itemShape = obj({ ...provenance, code: str(39), title: str(200), wording: str(4000), resultId: nullable(guid),
  reviewId: nullable(guid), submittedBy: nullable(guid), workPerformed: nullable(content.workPerformed),
  conclusion: nullable(content.conclusion), manualEvidence: nullable(evidence), evidenceDigest: nullable(sha256),
  state: oneOf('APPLICABLE', 'SUBMITTED', 'REVIEWED') });
type Item = ReturnType<typeof itemShape>;
const page = obj({ nativeManualResultsOnly: bool, engagementId: guid, canSubmit: bool, canReview: bool, planningReady: bool, unavailablePriorResults: nat,
  items: arr(itemShape, 1000) });
function validEvidence(rows: Evidence): boolean {
  return rows.length > 0 && rows.every(r => r.reference.trim() === r.reference && r.observation.trim() === r.observation &&
    r.reference.length > 0 && r.observation.length > 0) &&
    new Set(rows.map(r => r.reference.toUpperCase())).size === rows.length;
}
export function decodeNativeManualResults(value: unknown, path: string) {
  const read = page(value, path);
  if (!read.nativeManualResultsOnly || new Set(read.items.map(item => item.definitionId)).size !== read.items.length ||
      read.items.some(item => !item.code.startsWith('MANUAL-') || !item.title.trim() || !item.wording.trim() ||
        (item.state === 'APPLICABLE'
          ? [item.resultId, item.reviewId, item.submittedBy, item.workPerformed, item.conclusion, item.manualEvidence, item.evidenceDigest]
            .some(value => value !== null)
          : !item.resultId || !item.submittedBy || !item.workPerformed?.trim() || !item.conclusion?.trim() ||
            !item.manualEvidence || !validEvidence(item.manualEvidence) || !item.evidenceDigest ||
            (item.state === 'REVIEWED') !== Boolean(item.reviewId)))) throw new Error('Invalid supplemental result scope or provenance');
  return read;
}
const previewCommon = { ...provenance, ...content, nativeManualResultsOnly: bool, engagementId: guid, requestId: guid,
  evidenceDigest: sha256, reviewBasis: sha256 };
const submitPreview = obj({ ...previewCommon, action: oneOf('SUBMIT') });
const reviewPreview = obj({ ...previewCommon, action: oneOf('REVIEW'), resultId: guid, rationale: str(2000) });
const receiptShape = obj({ nativeManualResultsOnly: bool, engagementId: guid, requestId: guid, action: actionCodec, actorId: guid,
  definitionId: guid, resultId: guid, reviewId: nullable(guid), evidenceDigest: sha256, reviewBasis: sha256 });
const lookupShape = obj({ found: bool, receipt: nullable(receiptShape) });
type SubmitBody = { requestId: string; definitionId: string; applicabilityId: string; workPerformed: string; conclusion: string; manualEvidence: Evidence };
type ReviewBody = { requestId: string; resultId: string; rationale: string };
type Review = { item: Item; body: SubmitBody | ReviewBody; proof: ReturnType<typeof submitPreview> | ReturnType<typeof reviewPreview> };
const sameEvidence = (a: Evidence, b: Evidence) =>
  a.length === b.length && a.every((row, i) => row.reference === b[i].reference && row.observation === b[i].observation);

@Component({
  selector: 'audit-native-manual-results', imports: [FormsModule, MatButtonModule],
  template: `
  <section class="panel" aria-label="Manual supplemental results">
    <h2>Manual supplemental results</h2>
    <p>References and observations are staff attestations. They are not verified uploads, controlled-programme evidence, or engagement clearance.</p>
    @if (workspace.loading()) { <p role="status">Loading current supplemental results.</p> }
    @if (workspace.error()) { <p role="alert">Supplemental results are unavailable in your current scope.</p> }
    @if (workspace.data(); as page) {
      @if (page.unavailablePriorResults > 0) {
        <p role="status">{{ page.unavailablePriorResults }} prior supplemental results are not on the current planning basis. They are not shown as current. New work requires a new approved definition.</p>
      }
      @if (!page.planningReady) { <p>Verified planning prerequisites are not current. Result actions are unavailable.</p> }
      <fieldset [disabled]="busy() || !!pending()">
        <ul aria-label="Current supplemental results">
          @for (item of page.items; track item.definitionId) {
            <li>
              <h3>{{ item.code }} · {{ item.title }}</h3><p>{{ item.wording }}</p><p>Status: {{ item.state }}</p>
              @if (item.manualEvidence; as retainedEvidence) {
                <p>Work performed: {{ item.workPerformed }}</p><p>Conclusion: {{ item.conclusion }}</p>
                <ul aria-label="Retained manual attestations">
                  @for (e of retainedEvidence; track e.reference) { <li>{{ e.reference }} · {{ e.observation }}</li> }
                </ul>
              }
              @if (page.planningReady) {
                @if (page.canSubmit && item.state === 'APPLICABLE') {
                  <button matButton type="button" (click)="select(item, 'SUBMIT')">Prepare manual result</button>
                }
                @if (page.canReview && item.state === 'SUBMITTED' && item.submittedBy !== actorId()) {
                  <button matButton type="button" (click)="select(item, 'REVIEW')">Prepare independent result review</button>
                }
              }
            </li>
          } @empty { <li>No current supplemental results in this authorized view.</li> }
        </ul>
        @if (selected(); as s) {
          <h3>{{ s.item.code }} · {{ s.action }}</h3>
          @if (s.action === 'SUBMIT') {
            <label>Manual work performed <textarea [(ngModel)]="workPerformed" maxlength="20000" (ngModelChange)="invalidate()"></textarea></label>
            <label>Manual result conclusion <textarea [(ngModel)]="conclusion" maxlength="4000" (ngModelChange)="invalidate()"></textarea></label>
            @for (e of rows; track $index; let i = $index) {
              <label>Evidence reference {{ i + 1 }} <input [(ngModel)]="e.reference" maxlength="500" (ngModelChange)="invalidate()" /></label>
              <label>Observation {{ i + 1 }} <textarea [(ngModel)]="e.observation" maxlength="4000" (ngModelChange)="invalidate()"></textarea></label>
              @if (rows.length > 1) { <button matButton type="button" (click)="removeRow(i)">Remove reference {{ i + 1 }}</button> }
            }
            <button matButton type="button" (click)="addRow()" [disabled]="rows.length >= 50">Add reference</button>
            <button matButton type="button" (click)="preview()">Preview manual result submission</button>
          } @else {
            <label>Independent review rationale <textarea [(ngModel)]="rationale" maxlength="2000" (ngModelChange)="invalidate()"></textarea></label>
            <button matButton type="button" (click)="preview()">Preview independent result review</button>
          }
          @if (review(); as r) {
            <section aria-label="Exact manual result review">
              <h4>{{ r.proof.action }} · {{ s.item.code }}</h4>
              <p>Work performed: {{ r.proof.workPerformed }}</p><p>Conclusion: {{ r.proof.conclusion }}</p>
              <p>Evidence digest <code>{{ r.proof.evidenceDigest }}</code></p>
              <ul>@for (e of r.proof.manualEvidence; track e.reference) { <li>{{ e.reference }} · {{ e.observation }}</li> }</ul>
              @if (s.action === 'REVIEW') { <p>Review rationale: {{ rationale }}</p> }
              <label><input type="checkbox" [ngModel]="assent()" (ngModelChange)="assent.set($event)" /> I reviewed this exact manual result action.</label>
              <button matButton type="button" [disabled]="!assent()" (click)="execute()">Confirm manual result action</button>
            </section>
          }
        }
      </fieldset>
    }
    @if (pending(); as p) {
      <p>Original request {{ p.proof.requestId }}. No command will be resent.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Look up manual result receipt</button>
    }
    @if (notice()) { <p role="status">{{ notice() }}</p> }
  </section>`,
})
export class NativeManualResults {
  readonly engagementId = input.required<string>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly base = () => `/api/ui/engagements/${this.engagementId()}/native-manual-results`;
  readonly actorId = () => this.session.current()?.userId;
  readonly workspace = this.api.resource(this.base, (value, path) => {
    const read = decodeNativeManualResults(value, path);
    if (read.engagementId !== this.engagementId()) throw new Error('Different supplemental result scope');
    return read;
  });
  readonly selected = signal<{ item: Item; action: Action } | null>(null);
  readonly review = signal<Review | null>(null);
  readonly pending = signal<Review | null>(null);
  readonly assent = signal(false);
  readonly busy = signal(false);
  readonly notice = signal('');
  workPerformed = ''; conclusion = ''; rationale = '';
  rows: Evidence = [{ reference: '', observation: '' }];
  private revision = 0;
  private scopeRevision = 0;

  constructor() {
    effect(() => {
      this.engagementId(); this.session.current(); this.session.invalidation();
      untracked(() => {
        this.scopeRevision++; this.clear(); this.pending.set(null); this.busy.set(false); this.notice.set('');
      });
    });
    inject(DestroyRef).onDestroy(() => { this.scopeRevision++; });
  }
  private clear() {
    this.selected.set(null); this.invalidate(); this.workPerformed = ''; this.conclusion = ''; this.rationale = '';
    this.rows = [{ reference: '', observation: '' }];
  }
  invalidate(): void { this.revision++; this.review.set(null); this.assent.set(false); }
  addRow(): void { if (this.rows.length < 50) { this.rows.push({ reference: '', observation: '' }); this.invalidate(); } }
  removeRow(index: number): void { if (this.rows.length > 1) { this.rows.splice(index, 1); this.invalidate(); } }
  private allowed(item: Item, action: Action): boolean {
    const page = this.workspace.data();
    return !!(this.session.current()?.staff && page?.engagementId === this.engagementId() && page.planningReady &&
      page.items.includes(item) && (action === 'SUBMIT' ? page.canSubmit && item.state === 'APPLICABLE' :
        page.canReview && item.state === 'SUBMITTED' && item.submittedBy !== this.actorId()));
  }
  select(item: Item, action: Action): void {
    if (!this.busy() && !this.pending() && this.allowed(item, action)) {
      this.clear(); this.notice.set(''); this.selected.set({ item, action });
    }
  }
  private ticket() {
    const generation = this.scopeRevision, id = this.engagementId(), actor = this.session.current(), epoch = this.session.invalidation();
    return () => generation === this.scopeRevision && id === this.engagementId() &&
      actor === this.session.current() && epoch === this.session.invalidation();
  }
  async preview(): Promise<void> {
    const selected = this.selected();
    if (!selected || this.busy() || this.pending() || !this.allowed(selected.item, selected.action)) return;
    const { item, action } = selected;
    this.invalidate(); this.notice.set('');
    const valid = this.ticket(), revision = this.revision, requestId = crypto.randomUUID();
    const submit = { requestId, definitionId: item.definitionId, applicabilityId: item.applicabilityId,
      workPerformed: this.workPerformed.trim(), conclusion: this.conclusion.trim(),
      manualEvidence: this.rows.map(row => ({ reference: row.reference.trim(), observation: row.observation.trim() })) };
    const rationale = this.rationale.trim();
    if (action === 'SUBMIT' && (!submit.workPerformed || submit.workPerformed.length > 20000 || !submit.conclusion ||
        submit.conclusion.length > 4000 || !validEvidence(submit.manualEvidence) || submit.manualEvidence.length > 50 ||
        submit.manualEvidence.some(e => e.reference.length > 500 || e.observation.length > 4000) ||
        new TextEncoder().encode(JSON.stringify(submit)).length > 79000) ||
        action === 'REVIEW' && (!item.resultId || !rationale || rationale.length > 2000)) {
      this.notice.set('Complete the required exact content with distinct evidence references or the review rationale.');
      return;
    }
    const expectedReview = { requestId, resultId: item.resultId!, rationale };
    const body = action === 'SUBMIT' ? submit : expectedReview;
    this.busy.set(true);
    try {
      const response = await this.api.command(this.base() + '/' + action.toLowerCase() + '/preview', body);
      if (!valid() || revision !== this.revision || !this.allowed(item, action)) return;
      if (!response.ok) throw new Error('Preview unavailable');
      const proof = action === 'SUBMIT' ? decode(submitPreview, response.value) : decode(reviewPreview, response.value);
      const expected = action === 'SUBMIT' ? submit : item;
      if (!proof.nativeManualResultsOnly || proof.engagementId !== this.engagementId() || proof.requestId !== requestId ||
          proof.contentHash !== item.contentHash || proof.definitionId !== item.definitionId || proof.publicationId !== item.publicationId ||
          proof.applicabilityId !== item.applicabilityId || proof.workPerformed !== expected.workPerformed ||
          proof.conclusion !== expected.conclusion || !expected.manualEvidence || !sameEvidence(proof.manualEvidence, expected.manualEvidence) ||
          ('resultId' in proof && (proof.resultId !== expectedReview.resultId || proof.rationale !== expectedReview.rationale ||
            proof.evidenceDigest !== item.evidenceDigest))) throw new Error('Preview mismatch');
      this.review.set({ item, body, proof });
    } catch { if (valid()) this.notice.set('The exact supplemental result preview could not be verified.'); }
    finally { if (valid()) this.busy.set(false); }
  }
  async execute(): Promise<void> {
    const review = this.review();
    if (!review || !this.assent() || this.busy() || this.pending() || !this.allowed(review.item, review.proof.action)) return;
    const valid = this.ticket();
    this.pending.set(review); this.invalidate(); this.busy.set(true);
    try {
      const result = await this.api.command(this.base() + '/' + review.proof.action.toLowerCase(),
        { ...review.body, reviewBasis: review.proof.reviewBasis, reviewed: true });
      if (!valid()) return;
      if (!result.ok && !result.unknown) {
        this.pending.set(null); this.clear(); this.workspace.reload();
        this.notice.set('The action was refused. Review the latest supplemental result state.');
        return;
      }
      if (!result.ok) throw new Error('Unknown result');
      this.complete(decode(receiptShape, result.value), review);
    } catch { if (valid()) this.notice.set('Outcome unconfirmed. Look up the original receipt; no action will be resent.'); }
    finally { if (valid()) this.busy.set(false); }
  }
  async recover(): Promise<void> {
    const review = this.pending();
    if (!review || this.busy() || !this.session.current()?.staff) return;
    const valid = this.ticket();
    this.busy.set(true);
    try {
      const read = await this.api.get(this.base() + '/receipts/' + review.proof.requestId, lookupShape);
      if (!valid()) return;
      if (!read.found || !read.receipt) throw new Error('Unconfirmed result');
      this.complete(read.receipt, review);
    } catch { if (valid()) this.notice.set('Original receipt not verified yet. Nothing was resent.'); }
    finally { if (valid()) this.busy.set(false); }
  }
  private complete(receipt: ReturnType<typeof receiptShape>, review: Review) {
    const p = review.proof;
    if (!receipt.nativeManualResultsOnly || receipt.engagementId !== this.engagementId() || receipt.actorId !== this.actorId() ||
        receipt.requestId !== p.requestId || receipt.definitionId !== p.definitionId || receipt.action !== p.action ||
        receipt.evidenceDigest !== p.evidenceDigest || receipt.reviewBasis !== p.reviewBasis ||
        (p.action === 'SUBMIT' ? receipt.reviewId !== null : !receipt.reviewId || receipt.resultId !== p.resultId))
      throw new Error('Incorrect supplemental result receipt');
    this.pending.set(null); this.clear(); this.workspace.reload();
    this.notice.set('Verified manual result receipt: ' + receipt.action + '.');
  }
}
