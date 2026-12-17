import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { arr, bool, decode, guid, nat, nullable, obj, oneOf, sha256, str } from '../../core/decode';

const codePattern = /^MANUAL-[A-Z0-9][A-Z0-9-]{0,31}$/;
const fields = { code: str(39), title: str(200), wording: str(4000), rationale: str(2000) };
const actionType = oneOf('AUTHOR', 'PUBLISH', 'APPLICABLE');
const itemShape = obj({ ...fields, id: guid, contentHash: sha256, authorId: guid, publicationId: nullable(guid),
  applicabilityId: nullable(guid), status: oneOf('DRAFT', 'PUBLISHED', 'APPLICABLE') });
type Item = ReturnType<typeof itemShape>;
type Action = ReturnType<typeof actionType>;
const pageShape = obj({ nativeSupplementalOnly: bool, nativeSourceApplicability: (raw, path) => raw === undefined ? false : bool(raw, path), engagementId: guid, canAuthor: bool, canPublish: bool, items: arr(itemShape, 1000) });
const baseProof = { ...fields, nativeSupplementalOnly: bool, engagementId: guid, requestId: guid, contentHash: sha256, reviewBasis: sha256 };
const authorProof = obj({ ...baseProof, kind: oneOf('AUTHOR') });
const decisionProof = obj({ ...baseProof, kind: oneOf('PUBLISH', 'APPLICABLE'), definitionId: guid,
  publicationId: nullable(guid), definitionRationale: str(2000) });
const receiptShape = obj({ nativeSupplementalOnly: bool, engagementId: guid, requestId: guid, contentHash: sha256, reviewBasis: sha256,
  definitionId: guid, recordId: guid, actorId: guid, action: actionType });
const originalApplicability = obj({ nativeSupplementalOnly: bool, auditProcedureId: guid, sourceProcedureId: str(39),
  status: oneOf('APPLICABLE'), procedureStatus: oneOf('IN_PROGRESS'), decisionId: guid,
  applicabilityRevision: nat, action: oneOf('APPLICABLE') });
export function sourceApplicabilityBody(input: Decision, reviewBasis: string) {
  if (input.kind !== 'APPLICABLE' || !input.publicationId || !input.rationale.trim() || input.rationale.length > 1000)
    throw new Error('Exact reviewed publication and rationale required');
  return { decision: 'APPLICABLE', rationale: input.rationale, expectedApplicabilityRevision: 0, expectedDefinitionRevision: 1,
    commandId: input.requestId, proposalDecisionId: null, publicationId: input.publicationId, reviewBasis, reviewed: true };
}
const lookup = obj({ found: bool, receipt: nullable(receiptShape) });
type Receipt = ReturnType<typeof receiptShape>;
type Definition = { requestId: string; code: string; title: string; wording: string; rationale: string };
type Decision = { requestId: string; definitionId: string; kind: 'PUBLISH' | 'APPLICABLE'; publicationId: string | null; rationale: string };
type Review = { action: Action; body: Definition | Decision; item: Item | null; proof: ReturnType<typeof authorProof> | ReturnType<typeof decisionProof> };

export function decodeNativeSupplementalPage(value: unknown, path: string) {
  const page = pageShape(value, path);
  if (!page.nativeSupplementalOnly || new Set(page.items.map(item => item.id)).size !== page.items.length ||
      page.items.some(item => !codePattern.test(item.code) || !item.title.trim() || !item.wording.trim() || !item.rationale.trim() ||
        item.status === 'DRAFT' && (item.publicationId || item.applicabilityId) ||
        item.status === 'PUBLISHED' && (!item.publicationId || item.applicabilityId) ||
        item.status === 'APPLICABLE' && (!item.publicationId || !item.applicabilityId))) {
    throw new Error('Invalid supplemental procedure lineage');
  }
  return page;
}

@Component({
  selector: 'audit-native-supplemental-procedures',
  imports: [FormsModule, MatButtonModule],
  template: `
    <section class="panel" aria-label="Manual supplemental procedures">
      <h2>Manual supplemental procedures</h2>
      <p>These engagement-only definitions are not an official audit programme. Publication or applicability does not establish completion, independent result review or clearance.</p>
      @if (workspace.loading()) { <p role="status">Loading supplemental definitions.</p> }
      @if (workspace.error()) { <p role="alert">Supplemental procedures are unavailable in your current scope.</p> }
      @if (workspace.data(); as page) {
        <fieldset [disabled]="busy() || !!pending()">
          @if (page.canAuthor) {
            <label>Manual procedure code <input [(ngModel)]="draft.code" maxlength="39" (ngModelChange)="invalidateReview()" /></label>
            <label>Supplemental procedure title <input [(ngModel)]="draft.title" maxlength="200" (ngModelChange)="invalidateReview()" /></label>
            <label>Supplemental procedure wording <textarea [(ngModel)]="draft.wording" maxlength="4000" (ngModelChange)="invalidateReview()"></textarea></label>
            <label>Author rationale <textarea [(ngModel)]="draft.rationale" maxlength="2000" (ngModelChange)="invalidateReview()"></textarea></label>
            <button matButton type="button" (click)="preview('AUTHOR')">Preview supplemental draft</button>
          }
          @if (page.canPublish) {
            <label>Decision rationale <textarea [(ngModel)]="decisionReason" maxlength="2000" (ngModelChange)="invalidateReview()"></textarea></label>
          }
          <ul aria-label="Retained supplemental definitions">
            @for (item of page.items; track item.id) {
              <li>
                <h3>{{ item.code }} · {{ item.title }}</h3>
                <p>Status: {{ item.status }}</p><p>{{ item.wording }}</p><p>{{ item.rationale }}</p><p>Definition SHA-256 <code>{{ item.contentHash }}</code></p>
                @if (page.canPublish && item.authorId !== actorId()) {
                  @if (item.status === 'DRAFT') { <button matButton type="button" (click)="preview('PUBLISH', item)">Preview publication</button> }
                  @if (item.status === 'PUBLISHED') { <button matButton type="button" (click)="preview('APPLICABLE', item)">{{ page.nativeSourceApplicability ? 'Preview original applicability' : 'Preview applicability' }}</button> }
                }
              </li>
            } @empty { <li>No supplemental definitions recorded in this scope.</li> }
          </ul>
          @if (review(); as r) {
            <section aria-label="Exact supplemental review">
              <h3>{{ r.action }}</h3><p>{{ r.proof.code }} · {{ r.proof.title }}</p><p>{{ r.proof.wording }}</p><p>{{ r.proof.rationale }}</p>
              <p>Definition SHA-256 <code>{{ r.proof.contentHash }}</code></p>
              @if (r.item?.publicationId) { <p>Reviewed publication {{ r.item!.publicationId }}</p> }
              <label><input type="checkbox" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" /> I reviewed this exact supplemental action.</label>
              <button matButton type="button" (click)="execute()" [disabled]="!reviewed()">Confirm supplemental action</button>
            </section>
          }
        </fieldset>
      }
      @if (pending()) {
        <p>Original request {{ pending()!.body.requestId }}. Check its receipt without sending it again.</p>
        <button matButton type="button" [disabled]="busy()" (click)="recover()">Look up supplemental receipt</button>
      }
      @if (notice()) { <p role="status">{{ notice() }}</p> }
    </section>`,
})
export class NativeSupplementalProcedures {
  readonly engagementId = input.required<string>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly base = () => `/api/ui/engagements/${this.engagementId()}/native-manual-procedures`;
  readonly actorId = () => this.session.current()?.userId;
  readonly workspace = this.api.resource(this.base, (value, path) => {
    const page = decodeNativeSupplementalPage(value, path);
    if (page.engagementId !== this.engagementId()) throw new Error('Different engagement');
    return page;
  });
  draft = { code: '', title: '', wording: '', rationale: '' };
  decisionReason = '';
  readonly review = signal<Review | null>(null);
  readonly pending = signal<Review | null>(null);
  readonly reviewed = signal(false);
  readonly busy = signal(false);
  readonly notice = signal('');
  private revision = 0;
  private scopeRevision = 0;
  constructor() {
    effect(() => {
      this.engagementId(); this.session.current(); this.session.invalidation();
      untracked(() => {
        this.scopeRevision++; this.invalidateReview(); this.pending.set(null); this.busy.set(false); this.notice.set('');
        this.draft = { code: '', title: '', wording: '', rationale: '' }; this.decisionReason = '';
      });
    });
    inject(DestroyRef).onDestroy(() => { this.scopeRevision++; });
  }
  invalidateReview(): void { this.revision++; this.review.set(null); this.reviewed.set(false); }
  private ticket() {
    const scope = this.scopeRevision, id = this.engagementId(), actor = this.session.current(), epoch = this.session.invalidation();
    return () => scope === this.scopeRevision && id === this.engagementId() &&
      actor === this.session.current() && epoch === this.session.invalidation();
  }
  private resource(action: Action) { return this.base() + (action === 'AUTHOR' ? '/definitions' : '/decisions'); }
  private allowed(action: Action, item?: Item): boolean {
    const page = this.workspace.data();
    return Boolean(this.session.current()?.staff && page?.engagementId === this.engagementId() &&
      (action === 'AUTHOR' ? page.canAuthor : page.canPublish && item && item.authorId !== this.actorId() &&
       page.items.includes(item) && item.status === (action === 'PUBLISH' ? 'DRAFT' : 'PUBLISHED')));
  }
  async preview(action: Action, item?: Item): Promise<void> {
    if (this.busy() || this.pending() || !this.allowed(action, item)) return;
    this.invalidateReview(); this.notice.set('');
    const valid = this.ticket(), revision = this.revision, requestId = crypto.randomUUID();
    const author = { requestId, code: this.draft.code.trim(), title: this.draft.title.trim(), wording: this.draft.wording.trim(), rationale: this.draft.rationale.trim() };
    const decisionRationale = this.decisionReason.trim();
    let body: Definition | Decision = author;
    if (action === 'AUTHOR' && (!codePattern.test(author.code) || !author.title || author.title.length > 200 ||
        !author.wording || author.wording.length > 4000 || !author.rationale || author.rationale.length > 2000) ||
        action !== 'AUTHOR' && (!item || !decisionRationale || decisionRationale.length >
          (action === 'APPLICABLE' && this.workspace.data()?.nativeSourceApplicability ? 1000 : 2000))) {
      this.notice.set('Complete the exact required fields. Use a MANUAL- code for new definitions.');
      return;
    }
    if (action !== 'AUTHOR' && item) body = { requestId, definitionId: item.id, kind: action, publicationId: item.publicationId, rationale: decisionRationale };
    this.busy.set(true);
    try {
      const response = await this.api.command(this.resource(action) + '/preview', body);
      if (!valid() || revision !== this.revision) return;
      if (!response.ok) throw new Error('Unavailable preview');
      const proof = action === 'AUTHOR' ? decode(authorProof, response.value) : decode(decisionProof, response.value);
      if (!proof.nativeSupplementalOnly || proof.engagementId !== this.engagementId() || proof.requestId !== requestId ||
          proof.kind !== action || proof.rationale !== body.rationale ||
          (action === 'AUTHOR' ? proof.code !== author.code || proof.title !== author.title || proof.wording !== author.wording :
           !item || !('definitionId' in proof) || proof.definitionId !== item.id || proof.publicationId !== item.publicationId ||
           proof.code !== item.code || proof.title !== item.title || proof.wording !== item.wording ||
           proof.definitionRationale !== item.rationale || proof.contentHash !== item.contentHash)) throw new Error('Mismatched preview');
      this.review.set({ action, body, item: item ?? null, proof });
    } catch {
      if (valid()) this.notice.set('The exact supplemental preview could not be verified. Nothing was confirmed.');
    } finally { if (valid()) this.busy.set(false); }
  }
  async execute(): Promise<void> {
    const review = this.review();
    if (!review || this.busy() || this.pending() || !this.reviewed() || !this.allowed(review.action, review.item ?? undefined)) return;
    const valid = this.ticket();
    this.pending.set(review);
    this.invalidateReview(); this.busy.set(true);
    try {
      const original = review.action === 'APPLICABLE' && this.workspace.data()?.nativeSourceApplicability === true &&
        'kind' in review.body;
      const result = await (original && 'kind' in review.body
        ? this.api.command('/api/ui/procedures/' + review.body.definitionId + '/applicability', sourceApplicabilityBody(review.body, review.proof.reviewBasis))
        : this.api.command(this.resource(review.action), { ...review.body, reviewBasis: review.proof.reviewBasis, reviewed: true }));
      if (!valid()) return;
      if (!result.ok && !result.unknown) {
        this.pending.set(null); this.workspace.reload();
        this.notice.set('The supplemental action was refused. Refresh and review current evidence.');
        return;
      }
      if (!result.ok) throw new Error('Unknown command outcome');
      if (original) {
        const applicability = decode(originalApplicability, result.value);
        if (!applicability.nativeSupplementalOnly || applicability.auditProcedureId !== review.item?.id ||
            applicability.sourceProcedureId !== review.item?.code || applicability.applicabilityRevision !== 1) throw new Error('Incorrect applicability receipt');
        const canonical = await this.api.get(this.base() + '/receipts/' + review.body.requestId, lookup);
        if (!valid()) return;
        if (!canonical.found || !canonical.receipt || canonical.receipt.recordId !== applicability.decisionId)
          throw new Error('Original applicability could not be matched to its canonical receipt');
        this.complete(canonical.receipt, review);
      } else this.complete(decode(receiptShape, result.value), review);
    } catch { if (valid()) this.notice.set('Outcome unconfirmed. Look up the original receipt; no command will be resent.'); }
    finally { if (valid()) this.busy.set(false); }
  }
  async recover(): Promise<void> {
    const review = this.pending();
    if (!review || this.busy() || !this.session.current()?.staff) return;
    const valid = this.ticket();
    this.busy.set(true);
    try {
      const result = await this.api.get(this.base() + '/receipts/' + review.body.requestId, lookup);
      if (!valid()) return;
      if (!result.found || !result.receipt) throw new Error('Original receipt unavailable');
      this.complete(result.receipt, review);
    } catch { if (valid()) this.notice.set('Original receipt is not verified yet. No action was repeated.'); }
    finally { if (valid()) this.busy.set(false); }
  }
  private complete(receipt: Receipt, review: Review): void {
    if (!receipt.nativeSupplementalOnly || receipt.engagementId !== this.engagementId() || receipt.actorId !== this.actorId() ||
        receipt.requestId !== review.body.requestId || receipt.action !== review.action || receipt.contentHash !== review.proof.contentHash ||
        receipt.reviewBasis !== review.proof.reviewBasis || review.item && receipt.definitionId !== review.item.id)
      throw new Error('Incorrect supplemental receipt');
    this.pending.set(null); this.notice.set('Verified supplemental receipt: ' + receipt.action + '.');
    if (review.action === 'AUTHOR') this.draft = { code: '', title: '', wording: '', rationale: '' };
    this.decisionReason = ''; this.workspace.reload();
  }
}
