import { Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { arr, bool, decode, guid, instant, nat, nullable, obj, oneOf, sha256, str } from '../../core/decode';

const native = (raw: unknown, path: string): true => {
  if (raw !== true) throw new Error(`${path}: supplemental authority marker required`);
  return true;
};
const stamp = (raw: unknown, path: string) => {
  const value = instant(raw, path);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)) throw new Error('Original exact microsecond cursor required');
  return value;
};
const reviewRow = obj({ resultId: guid, procedureId: guid, engagementId: guid, clientName: str(500), serviceRoute: oneOf('FinancialStatementAudit'),
  engagementPeriod: str(80), sourceProcedureId: str(39), procedureTitle: str(200), revision: nat, preparedByDisplayName: str(200),
  submittedAt: stamp });
const cursorShape = obj({ submittedAt: stamp, resultId: guid });
type Row = ReturnType<typeof reviewRow>;
type Cursor = ReturnType<typeof cursorShape>;
const inbox = obj({ nativeSupplementalOnly: native, reviews: arr(reviewRow, 25), hasMore: bool, nextCursor: nullable(cursorShape) });
function before(row: Cursor, after: Cursor) {
  return row.submittedAt < after.submittedAt || row.submittedAt === after.submittedAt && row.resultId.toLowerCase() < after.resultId.toLowerCase();
}
export function supplementalReviewInbox(raw: unknown, path: string) {
  const page = inbox(raw, path), last = page.reviews.at(-1);
  if (Boolean(page.nextCursor) !== page.hasMore || page.hasMore && (!last || page.reviews.length !== 25 ||
      last.resultId !== page.nextCursor?.resultId || last.submittedAt !== page.nextCursor?.submittedAt) ||
      new Set(page.reviews.map(row => row.resultId)).size !== page.reviews.length ||
      page.reviews.some((row, i) => row.revision !== 1 || !row.sourceProcedureId.startsWith('MANUAL-') ||
        !row.procedureTitle.trim() || i > 0 && !before(row, page.reviews[i - 1]))) throw new Error('Inconsistent supplemental review page');
  return page;
}
const detailShape = obj({
  nativeSupplementalOnly: native, procedureId: guid, storedEvidenceAvailable: bool, physicalAssociationsOnly: native,
  physicalAssociationsAvailable: bool,
  currentResult: obj({ id: guid, revision: nat, workPerformed: str(20000), conclusion: str(4000),
    submittedEvidenceJson: str(50000), evidenceDigest: sha256, evidenceReferencesJson: str(50000), nativeEvidenceDigest: sha256, workpaperId: guid }),
  evidence: arr(str(0), 0),
  notes: arr(obj({ noteId: guid, resultRevision: nat, field: oneOf('WORK_PERFORMED', 'CONCLUSION'), excerpt: str(500),
    startOffset: nat, body: str(4000), authorName: str(200), createdAt: instant, open: bool,
    events: arr(obj({ id: guid, kind: oneOf('RESPONSE', 'RESOLVED'), body: str(4000), createdAt: instant }), 100) }), 50),
  physicalEvidence: arr(obj({ linkId: guid, itemId: guid, fileIndex: str(40), boxReference: str(40), description: str(4000),
    currentLocation: str(500), linkedAt: instant }), 1000),
});
const evidenceShape = obj({ version: nat, selections: arr(obj({ kind: oneOf('MANUAL_REFERENCE'), manualReference: str(500),
  observation: str(4000), recordedByUserId: guid, recordedAt: instant }), 50), legacyReferences: arr(str(0), 0) });
export function supplementalReviewDetail(raw: unknown, path: string) {
  const detail = detailShape(raw, path), r = detail.currentResult, refs = decode(arr(str(500), 50), JSON.parse(r.evidenceReferencesJson));
  const evidence = decode(evidenceShape, JSON.parse(r.submittedEvidenceJson));
  if (detail.storedEvidenceAvailable || !detail.physicalAssociationsAvailable && detail.physicalEvidence.length ||
      r.revision !== 1 || !r.workPerformed.trim() || !r.conclusion.trim() || evidence.version !== 1 ||
      !refs.length || refs.length !== evidence.selections.length || new Set(refs).size !== refs.length ||
      refs.some((ref, i) => !ref.trim() || evidence.selections[i].manualReference !== ref || !evidence.selections[i].observation.trim()) ||
      new Set(detail.notes.map(n => n.noteId)).size !== detail.notes.length ||
      detail.notes.some(n => {
        const matching = n.field === 'WORK_PERFORMED' ? r.workPerformed : r.conclusion;
        const resolved = n.events.findIndex(event => event.kind === 'RESOLVED');
        return n.resultRevision !== r.revision || !n.excerpt.trim() || matching.indexOf(n.excerpt) !== n.startOffset ||
          new Set(n.events.map(e => e.id)).size !== n.events.length ||
          (n.open ? resolved !== -1 : resolved < 0 || resolved !== n.events.length - 1);
      }) || new Set(detail.physicalEvidence.map(link => link.linkId)).size !== detail.physicalEvidence.length)
    throw new Error('Unverified exact supplemental review detail');
  return { ...detail, manualAttestations: evidence.selections };
}

@Component({
  selector: 'audit-native-supplemental-review-inbox', imports: [MatButtonModule, RouterLink],
  template: `
    <nav aria-label="Review inbox location"><a routerLink="/app/work">Work</a></nav>
    <h1>Supplemental procedure review inbox</h1>
    <p>Read-only current submissions from authorized workpaper-backed supplemental procedures. Other reviews are not included here.</p>
    <button matButton type="button" [disabled]="queue.loading()" (click)="reload()">Refresh review inbox</button>
    @if (queue.loading()) { <p role="status">Loading the authorized review page.</p> }
    @if (queue.error()) { <p role="alert">Supplemental procedure reviews are unavailable in your current scope.</p> }
    @if (queue.data(); as page) {
      <ul aria-label="Current supplemental submissions">
        @for (row of page.reviews; track row.resultId) {
          <li><strong>{{ row.sourceProcedureId }} · {{ row.procedureTitle }}</strong>
            <p>{{ row.clientName }} · {{ row.engagementPeriod }} · {{ row.preparedByDisplayName }} · <time [attr.datetime]="row.submittedAt">{{ row.submittedAt }}</time></p>
            <button matButton type="button" (click)="open(row)" [attr.aria-label]="'Inspect submission ' + row.sourceProcedureId">Inspect submission</button>
          </li>
        } @empty { <li>No current eligible supplemental submissions on this page.</li> }
      </ul>
      @if (cursor()) { <button matButton type="button" (click)="firstPage()">First reviews page</button> }
      @if (page.nextCursor; as next) { <button matButton type="button" (click)="nextPage(next)">Next supplemental reviews</button> }
    }
    @if (detailLoading()) { <p role="status">Checking the current exact submission.</p> }
    @if (detailError()) { <p role="alert">{{ detailError() }}</p> }
    @if (detail(); as d) {
      <section aria-label="Exact supplemental submission">
        <h2>Exact supplemental submission</h2>
        <p>Result {{ d.currentResult.id }} · revision {{ d.currentResult.revision }} · retained workpaper {{ d.currentResult.workpaperId }}</p>
        <p>Work performed: {{ d.currentResult.workPerformed }}</p><p>Conclusion: {{ d.currentResult.conclusion }}</p>
        <p>Staff-attested references only. Stored files, provider evidence, and audit clearance are not verified here.</p>
        <ul aria-label="Retained manual attestations">
          @for (e of d.manualAttestations; track e.manualReference) { <li>{{ e.manualReference }} · {{ e.observation }}</li> }
        </ul>
        <h3>Retained anchored notes</h3>
        <ul>@for (note of d.notes; track note.noteId) {
          <li><blockquote>{{ note.excerpt }}</blockquote><p>{{ note.open ? 'OPEN' : 'RESOLVED' }} · {{ note.body }}</p>
            <ul>@for (event of note.events; track event.id) { <li>{{ event.kind }} · {{ event.body }}</li> }</ul>
          </li>
        } @empty { <li>No retained notes for this exact submitted result.</li> }</ul>
        <h3>Physical custody associations</h3>
        @if (!d.physicalAssociationsAvailable) { <p>Physical associations are unavailable in your current scope.</p> }
        @else { <p>Associations only; no possession or inspection is established here.</p>
          <ul>@for (p of d.physicalEvidence; track p.linkId) {
            <li>{{ p.fileIndex }} · {{ p.boxReference }} · {{ p.currentLocation }}</li>
          } @empty { <li>No authorized physical associations recorded.</li> }</ul>
        }
      </section>
    }
  `,
})
export class NativeSupplementalReviewInbox {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  readonly cursor = signal<Cursor | null>(null);
  readonly queue = this.api.resource(() => {
    const c = this.cursor();
    const params = new URLSearchParams({ pageSize: '25' });
    if (c) { params.set('afterSubmittedAt', c.submittedAt); params.set('afterResultId', c.resultId); }
    return '/api/ui/work/reviews?' + params.toString();
  }, (raw, path) => {
    const page = supplementalReviewInbox(raw, path), cursor = this.cursor();
    if (cursor && page.reviews.some(row => !before(row, cursor))) throw new Error('Supplemental page does not follow this cursor');
    return page;
  });
  readonly detail = signal<ReturnType<typeof supplementalReviewDetail> | null>(null);
  readonly detailLoading = signal(false);
  readonly detailError = signal('');
  private operation = 0;

  constructor() {
    effect(() => {
      this.session.current(); this.session.invalidation();
      untracked(() => { this.cursor.set(null); this.clear(); });
    });
    inject(DestroyRef).onDestroy(() => this.clear());
  }
  private clear() { this.operation++; this.detail.set(null); this.detailLoading.set(false); this.detailError.set(''); }
  firstPage(): void { this.clear(); this.cursor.set(null); }
  nextPage(cursor: Cursor): void { if (cursor === this.queue.data()?.nextCursor) { this.clear(); this.cursor.set(cursor); } }
  reload(): void { this.clear(); this.queue.reload(); }
  async open(row: Row): Promise<void> {
    const page = this.queue.data(), actor = this.session.current(), epoch = this.session.invalidation();
    if (!page?.reviews.includes(row) || !actor?.staff) return;
    this.clear(); this.detailLoading.set(true);
    const generation = this.operation;
    const current = () => this.operation === generation && this.queue.data() === page &&
      this.session.current() === actor && this.session.invalidation() === epoch;
    try {
      const detail = await this.api.get('/api/ui/procedures/' + row.procedureId + '/review', supplementalReviewDetail);
      if (!current()) return;
      const result = detail.currentResult;
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(result.submittedEvidenceJson));
      const calculated = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      if (!current()) return;
      if (detail.procedureId !== row.procedureId || result.id !== row.resultId || result.revision !== row.revision ||
          calculated !== result.evidenceDigest) throw new Error('Mismatched submitted snapshot');
      this.detail.set(detail);
    } catch { if (current()) this.detailError.set('The exact current supplemental submission is unavailable or no longer eligible.'); }
    finally { if (current()) this.detailLoading.set(false); }
  }
}
