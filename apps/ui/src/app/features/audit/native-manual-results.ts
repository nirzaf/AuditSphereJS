import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { arr, bool, decode, guid, instant, nullable, nat, obj, oneOf, sha256, str } from '../../core/decode';

import { NativeSupplementalCommand, SupplementalCommandTarget } from './native-supplemental-command';

const evidence = arr(obj({ reference: str(500), observation: str(4000) }), 50);
type Evidence = ReturnType<typeof evidence>;
const actionCodec = oneOf('SUBMIT', 'REVIEW');
type Action = ReturnType<typeof actionCodec>;
const provenance = { definitionId: guid, publicationId: guid, applicabilityId: guid, contentHash: sha256 };
const content = { workPerformed: str(20000), conclusion: str(4000), manualEvidence: evidence };
const noteField = oneOf('WORK_PERFORMED', 'CONCLUSION');
type NoteField = ReturnType<typeof noteField>;
const eventShape = obj({ kind: oneOf('RESPONSE', 'RESOLVED'), body: str(4000), actorUserId: guid, createdAt: instant });
const noteShape = obj({ id: guid, field: noteField, excerpt: str(500), start: nat,
  body: str(4000), actorUserId: guid, canResolve: bool, status: oneOf('OPEN', 'RESOLVED'),
  createdAt: instant, events: arr(eventShape, 100) });
const notesShape = obj({ canOpen: bool, canRespond: bool, canResolve: bool, items: arr(noteShape, 50) });
type Note = ReturnType<typeof noteShape>;
const noteBody = (raw: string, max: number) => raw.trim().length > 0 && raw.trim().length <= max;
const itemShape = obj({ ...provenance, code: str(39), title: str(200), wording: str(4000), resultId: nullable(guid),
  reviewId: nullable(guid), submittedBy: nullable(guid), workPerformed: nullable(content.workPerformed),
  conclusion: nullable(content.conclusion), manualEvidence: nullable(evidence), evidenceDigest: nullable(sha256),
  state: oneOf('APPLICABLE', 'SUBMITTED', 'REVIEWED'),
  nativeSupplementalReviewPointsOnly: (raw, path) => raw===undefined ? false : bool(raw,path),
  nativeWorkpaperCommand: (raw, path) => raw === undefined ? false : bool(raw, path),
  workpaperId: (raw, path) => raw === undefined ? null : nullable(guid)(raw, path),
  notes: (raw, path) => raw === undefined || raw === null ? null : notesShape(raw, path) });
type Item = ReturnType<typeof itemShape>;
const page = obj({ nativeManualResultsOnly: bool, engagementId: guid, canSubmit: bool, canReview: bool, planningReady: bool, unavailablePriorResults: nat,
  nativeSupplementalCommands: (raw, path) => raw === undefined ? false : bool(raw, path),
  nativeAnchoredNotes: (raw, path) => raw === undefined ? false : bool(raw, path),
  unresolvedHiddenNotes: (raw, path) => raw === undefined ? 0 : nat(raw, path),
  items: arr(itemShape, 1000) });
function validEvidence(rows: Evidence): boolean {
  return rows.length > 0 && rows.every(r => r.reference.trim() === r.reference && r.observation.trim() === r.observation &&
    r.reference.length > 0 && r.observation.length > 0) &&
    new Set(rows.map(r => r.reference.toUpperCase())).size === rows.length;
}
export function decodeNativeManualResults(value: unknown, path: string) {
  const read = page(value, path);
  if (!read.nativeManualResultsOnly || (!read.nativeAnchoredNotes && read.unresolvedHiddenNotes > 0) ||
      new Set(read.items.map(item => item.definitionId)).size !== read.items.length ||
      read.items.some(item => !item.code.startsWith('MANUAL-') || !item.title.trim() || !item.wording.trim() ||
        (item.state === 'APPLICABLE'
          ? [item.resultId, item.reviewId, item.submittedBy, item.workPerformed, item.conclusion, item.manualEvidence, item.evidenceDigest]
            .some(value => value !== null)
          : !item.resultId || !item.submittedBy || !item.workPerformed?.trim() || !item.conclusion?.trim() ||
            !item.manualEvidence || !validEvidence(item.manualEvidence) || !item.evidenceDigest ||
            (item.state === 'REVIEWED') !== Boolean(item.reviewId)))) throw new Error('Invalid supplemental result scope or provenance');
  for (const item of read.items) {
    if (item.nativeSupplementalReviewPointsOnly && (!item.nativeWorkpaperCommand||!item.workpaperId||!item.reviewId||item.state!=='REVIEWED')) throw new Error('Inconsistent reviewed workpaper point scope');
    if (item.nativeWorkpaperCommand && (!read.nativeSupplementalCommands || !item.resultId) ||
        item.workpaperId && !item.nativeWorkpaperCommand) throw new Error('Inconsistent supplemental command origin');
    const n = item.notes;
    if ((!read.nativeAnchoredNotes && n) || (read.nativeAnchoredNotes && !!n !== !!item.resultId))
      throw new Error('Missing or unsupported note scope');
    if (!n) continue;
    if ((item.state !== 'SUBMITTED' && (n.canOpen || n.canRespond || n.canResolve)) ||
        n.canResolve !== n.items.some(note => note.canResolve) ||
        n.canRespond && !n.items.some(note => note.status === 'OPEN') ||
        new Set(n.items.map(note => note.id)).size !== n.items.length ||
        n.items.some(note => {
          const text = note.field === 'WORK_PERFORMED' ? item.workPerformed : item.conclusion;
          const resolution = note.events.findIndex(event => event.kind === 'RESOLVED');
          return !note.excerpt.trim() || !note.body.trim() || !text || text.indexOf(note.excerpt) !== note.start ||
            note.canResolve && note.status !== 'OPEN' ||
            (note.status === 'RESOLVED' ? resolution < 0 || resolution !== note.events.length - 1 : resolution !== -1);
        })) throw new Error('Inconsistent anchored note and result lineage');
  }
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
  selector: 'audit-native-manual-results', imports: [FormsModule, RouterLink, MatButtonModule, NativeSupplementalCommand],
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
      @if (page.unresolvedHiddenNotes > 0) {
        <p role="status">Open notes on results outside this view: {{ page.unresolvedHiddenNotes }}. They still block manager handoff and cannot be resolved here.</p>
      }
      @if (!page.planningReady) { <p>Verified planning prerequisites are not current. Result actions are unavailable.</p> }
      <fieldset [disabled]="busy() || !!pending()">
        <ul aria-label="Current supplemental results">
          @for (item of page.items; track item.definitionId) {
            <li>
              <h3>{{ item.code }} · {{ item.title }}</h3><p>{{ item.wording }}</p><p>Status: {{ item.state }}</p>
              @if (item.nativeWorkpaperCommand && item.workpaperId && item.resultId) {
                <p>Retained workpaper <code>{{ item.workpaperId }}</code> · submission <code>{{ item.resultId }}</code></p>
              }
              @if (item.nativeSupplementalReviewPointsOnly && item.workpaperId) {
                <p><a [routerLink]="['/app/engagements', page.engagementId, 'fieldwork', 'supplemental-workpapers', item.workpaperId, 'review-points']">Administrative review points</a></p>
              }
              @if (item.manualEvidence; as retainedEvidence) {
                <p>Work performed: {{ item.workPerformed }}</p><p>Conclusion: {{ item.conclusion }}</p>
                <ul aria-label="Retained manual attestations">
                  @for (e of retainedEvidence; track e.reference) { <li>{{ e.reference }} · {{ e.observation }}</li> }
                </ul>
              }
              @if (item.notes; as notes) {
                <section aria-label="Exact result review notes">
                  <h4>Review notes</h4>
                  @if (hasOpenNotes(item)) { <p>Independent review is blocked while an exact review note remains open.</p> }
                  @if (notes.canOpen && item.submittedBy !== actorId()) {
                    <button matButton type="button" (click)="beginNote(item, 'OPEN')">Prepare anchored review note</button>
                  }
                  <ul aria-label="Retained review notes">
                    @for (note of notes.items; track note.id) {
                      <li>
                        <p>{{ note.status }} · {{ note.field === 'WORK_PERFORMED' ? 'Work performed' : 'Conclusion' }} · exact offset {{ note.start }}</p>
                        <blockquote>{{ note.excerpt }}</blockquote><p>{{ note.body }}</p>
                        <ul>@for (event of note.events; track $index) { <li>{{ event.kind }} · {{ event.body }}</li> }</ul>
                        @if (note.status === 'OPEN' && notes.canRespond && item.submittedBy === actorId()) {
                          <button matButton type="button" (click)="beginNote(item, 'RESPONSE', note)">Prepare note response</button>
                        }
                        @if (note.status === 'OPEN' && notes.canResolve && note.canResolve && note.actorUserId === actorId()) {
                          <button matButton type="button" (click)="beginNote(item, 'RESOLVED', note)">Prepare resolution</button>
                        }
                      </li>
                    } @empty { <li>No review notes in this exact result.</li> }
                  </ul>
                </section>
              }
              @if (page.planningReady) {
                @if (page.canSubmit && item.state === 'APPLICABLE') {
                  @if (page.nativeSupplementalCommands) {
                    <button matButton type="button" (click)="selectCommand(item, 'SUBMIT_RESULT')">Prepare workpaper-backed result</button>
                    <button matButton type="button" (click)="select(item, 'SUBMIT')">Prepare manual result without workpaper</button>
                  } @else {
                    <button matButton type="button" (click)="select(item, 'SUBMIT')">Prepare manual result</button>
                  }
                }
                @if (page.canReview && item.state === 'SUBMITTED' && item.submittedBy !== actorId() && !hasOpenNotes(item)) {
                  @if (page.nativeSupplementalCommands && item.nativeWorkpaperCommand) {
                    <button matButton type="button" (click)="selectCommand(item, 'REVIEW_RESULT')">Prepare independent workpaper review</button>
                  } @else {
                    <button matButton type="button" (click)="select(item, 'REVIEW')">Prepare independent result review</button>
                  }
                }
              }
            </li>
          } @empty { <li>No current supplemental results in this authorized view.</li> }
        </ul>
        @if (noteIntent(); as intent) {
          <section aria-label="Review exact note action">
            <h3>{{ intent.action }} · {{ intent.item.code }}</h3>
            @if (intent.action === 'OPEN') {
              <label>Result field <select [(ngModel)]="noteField" (ngModelChange)="noteAssent.set(false)">
                <option value="">Choose exact field</option><option value="WORK_PERFORMED">Work performed</option>
                <option value="CONCLUSION">Conclusion</option></select></label>
              <label>Exact literal excerpt <input [(ngModel)]="noteExcerpt" maxlength="500" (ngModelChange)="noteAssent.set(false)" /></label>
            } @else { <p>{{ intent.note?.excerpt }}</p><p>{{ intent.note?.body }}</p> }
            <label>Note action text <textarea [(ngModel)]="noteText" maxlength="4000" (ngModelChange)="noteAssent.set(false)"></textarea></label>
            <label><input type="checkbox" [ngModel]="noteAssent()" (ngModelChange)="noteAssent.set($event)" /> I reviewed this exact note action.</label>
            <button matButton type="button" [disabled]="!noteReady()" (click)="sendNote()">Confirm exact note action</button>
            <button matButton type="button" (click)="clearNote()">Cancel note action</button>
          </section>
        }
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
        @if (commandTarget(); as target) {
          <audit-native-supplemental-command [engagementId]="engagementId()" [target]="target" (updated)="workspace.reload()" (closed)="commandTarget.set(null)" />
        }
    @if (pending(); as p) {
      <p>Original request {{ p.proof.requestId }}. No command will be resent.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Look up manual result receipt</button>
    }
    @if (noteUncertain()) {
      <p role="status">The note action is unconfirmed. Refresh retained notes to inspect what was recorded; this is not a receipt and nothing is resent.</p>
      <button matButton type="button" (click)="inspectNotes()" [disabled]="busy()">Inspect current retained notes</button>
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
  readonly noteIntent = signal<{ item: Item; action: 'OPEN' | 'RESPONSE' | 'RESOLVED'; note: Note | null } | null>(null);
  readonly noteAssent = signal(false);
  readonly noteUncertain = signal(false);
  noteField: NoteField | '' = '';
  noteExcerpt = ''; noteText = '';
  hasOpenNotes(item: Item): boolean { return item.notes?.items.some(note => note.status === 'OPEN') ?? false; }
  clearNote(): void { this.noteIntent.set(null); this.noteAssent.set(false); this.noteField = ''; this.noteExcerpt = ''; this.noteText = ''; }
  private allowedNote(item: Item, action: 'OPEN' | 'RESPONSE' | 'RESOLVED', note: Note | null): boolean {
    const page = this.workspace.data(), n = item.notes, actor = this.actorId();
    if (!actor || !n || !page?.nativeAnchoredNotes || !page.planningReady || page.engagementId !== this.engagementId() ||
        item.state !== 'SUBMITTED' || !item.resultId || !page.items.includes(item)) return false;
    if (action === 'OPEN') return n.canOpen && item.submittedBy !== actor;
    return !!note && n.items.includes(note) && note.status === 'OPEN' && (action === 'RESPONSE'
      ? n.canRespond && item.submittedBy === actor : n.canResolve && note.canResolve && note.actorUserId === actor);
  }
  beginNote(item: Item, action: 'OPEN' | 'RESPONSE' | 'RESOLVED', note: Note | null = null): void {
    if (this.busy() || this.pending() || this.noteUncertain() || this.commandTarget() || !this.allowedNote(item, action, note)) return;
    this.clear(); this.clearNote(); this.notice.set(''); this.noteIntent.set({ item, action, note });
  }
  noteReady(): boolean {
    const intent = this.noteIntent();
    if (!intent || this.busy() || this.pending() || this.noteUncertain() || !this.noteAssent() ||
        !this.allowedNote(intent.item, intent.action, intent.note) || !noteBody(this.noteText, 4000)) return false;
    if (intent.action !== 'OPEN') return true;
    const full = this.noteField === 'WORK_PERFORMED' ? intent.item.workPerformed : this.noteField === 'CONCLUSION' ? intent.item.conclusion : null;
    return !!full && !!this.noteExcerpt.trim() && this.noteExcerpt.trim().length <= 500 && full.indexOf(this.noteExcerpt.trim()) >= 0;
  }
  inspectNotes(): void {
    if (this.busy()) return;
    this.clearNote(); this.notice.set('Inspect retained notes before deciding whether another action is needed. No command was repeated.');
    this.workspace.reload(); this.noteUncertain.set(false);
  }
  async sendNote(): Promise<void> {
    const i = this.noteIntent();
    if (!i || !this.noteReady()) return;
    const valid = this.ticket();
    const body = this.noteText.trim();
    const command = i.action === 'OPEN'
      ? { url: '/api/ui/review-notes', body: { resultId: i.item.resultId, field: this.noteField, excerpt: this.noteExcerpt.trim(), body } }
      : { url: '/api/ui/review-notes/' + i.note!.id + '/events', body: { kind: i.action, body } };
    this.clearNote(); this.busy.set(true); this.notice.set('');
    try {
      const result = await this.api.command(command.url, command.body);
      if (!valid()) return;
      if (result.ok) {
        if (i.action === 'OPEN') decode(guid, result.value);
        else if (result.value !== true) throw new Error('Unexpected note response');
        this.notice.set('Note action acknowledged. Refreshing retained notes.'); this.workspace.reload();
      } else if (result.unknown) this.noteUncertain.set(true);
      else { this.notice.set('Note action refused. Refreshing the current result.'); this.workspace.reload(); }
    } catch { if (valid()) this.noteUncertain.set(true); }
    finally { if (valid()) this.busy.set(false); }
  }
  readonly commandTarget = signal<SupplementalCommandTarget | null>(null);
  selectCommand(item: Item, action: SupplementalCommandTarget['action']): void {
    const page = this.workspace.data();
    if (this.busy() || this.pending() || this.noteUncertain() || this.commandTarget() ||
        !page?.nativeSupplementalCommands || !page.planningReady || !page.items.includes(item) ||
        (action === 'SUBMIT_RESULT' ? !page.canSubmit || item.state !== 'APPLICABLE' :
          !page.canReview || !item.nativeWorkpaperCommand || item.state !== 'SUBMITTED' ||
          item.submittedBy === this.actorId() || this.hasOpenNotes(item))) return;
    this.clear(); this.clearNote(); this.notice.set('');
    this.commandTarget.set({ definitionId: item.definitionId, code: item.code, resultId: item.resultId, workpaperId: item.workpaperId, action });
  }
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
        this.scopeRevision++; this.clear(); this.clearNote(); this.commandTarget.set(null); this.noteUncertain.set(false); this.pending.set(null); this.busy.set(false); this.notice.set('');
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
        page.canReview && !item.nativeWorkpaperCommand && item.state === 'SUBMITTED' && item.submittedBy !== this.actorId() && !this.hasOpenNotes(item)));
  }
  select(item: Item, action: Action): void {
    if (!this.busy() && !this.pending() && !this.noteUncertain() && !this.commandTarget() && this.allowed(item, action)) {
      this.clear(); this.clearNote(); this.notice.set(''); this.selected.set({ item, action });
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
