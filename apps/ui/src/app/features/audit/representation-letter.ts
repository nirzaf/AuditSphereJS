import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, applyEach, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, routeGuid } from '../../core/api';
import { arr, bool, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { decodeRepresentationPreview, decodeStaffRepresentations, representationKind } from '../portal/native-representation-contracts';
import { downloadRepresentation, verifyRepresentationBytes } from '../portal/native-representation-docx';

const section = obj({ heading: str(200), paragraphs: arr(str(2000), 12) });
export const representationBasis = obj({
  engagementId: guid, canEdit: bool, obstacle: nullable(str(1000)), refusedAdjustments: nat,
  contacts: arr(obj({ membershipId: guid, email: str(400), ready: bool }), 200), suggested: arr(section, 10),
  basis: nullable(obj({ id: guid, sections: arr(section, 12), preparedAt: instant, preparedBy: nullable(str(400)), preparedByMe: bool, membershipId: nullable(guid),
    signatoryName: nullable(str(200)), signatoryPosition: nullable(str(200)), authorityStatement: nullable(str(2000)) })),
});
type Basis = ReturnType<typeof representationBasis>;
type Section = Basis['suggested'][number];
type Letters = ReturnType<typeof decodeStaffRepresentations>;
type Letter = Letters['drafts'][number];

/** One text box per section. An empty line starts a new paragraph. */
const toText = (row: Section) => ({ heading: row.heading, text: row.paragraphs.join('\n\n') });
const toSection = (row: { heading: string; text: string }): Section =>
  ({ heading: row.heading.trim(), paragraphs: row.text.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean) });

/** Management confirms in writing what it told the auditors (ISA 580). One person prepares the letter, another approves and shares it. */
@Component({
  selector: 'audit-representation-letter',
  imports: [FormField, MatButtonModule, RouterLink, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 52rem); gap: .5rem; }
    form button { justify-self: start; }
    fieldset { display: grid; grid-template-columns: minmax(0, 1fr); gap: .5rem; border: 1px solid var(--mat-sys-outline-variant); padding: .75rem; }
    input:not([type=checkbox]), textarea, select { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    .row { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
    article { border-block-start: 1px solid var(--mat-sys-outline-variant); padding-block: 1rem; }
    p, li, dd { overflow-wrap: anywhere; }
  `,
  template: `
    <nav aria-label="Breadcrumb"><a routerLink="/app">Portfolio</a> / <a [routerLink]="['/app/engagements', id()]">Engagement</a> /
      <a [routerLink]="['/app/engagements', id(), 'completion']">Completion</a> / <span>Representation letter</span></nav>
    <audit-page-header title="Representation letter"
      description="Management confirms in writing what it told us. One person prepares the letter, somebody else approves it and shares it with the client, and the Partner checks the signed copy." />
    <audit-state [loading]="basis.loading() || letters.loading() || busy()" [error]="basis.error() || letters.error()" label="representation letter" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (basis.data(); as d) {
      @if (d.obstacle) { <section class="panel" role="status"><h2>What comes first</h2><p>{{ d.obstacle }}</p></section> }
      @if (d.refusedAdjustments) {
        <section class="panel" role="status"><h2>Adjustments that management did not book</h2>
          <p>Management refused {{ d.refusedAdjustments === 1 ? 'one proposed adjustment' : d.refusedAdjustments + ' proposed adjustments' }}, or booked part of it.
            What stays unbooked belongs in the <a [routerLink]="['/app/engagements', id(), 'audit-fieldwork', 'uncorrected-differences']">register of uncorrected differences</a>, because the letter lists what the register contains.</p></section>
      }
      <section class="panel" aria-labelledby="letter-basis">
        <h2 id="letter-basis">Text and signatory</h2>
        @if (d.basis; as b) {
          <dl class="facts">
            <dt>Signed by</dt><dd>{{ b.signatoryName ?? 'Not recorded' }}{{ b.signatoryPosition ? ', ' + b.signatoryPosition : '' }}</dd>
            <dt>Why this person may sign</dt><dd>{{ b.authorityStatement ?? 'Not recorded' }}</dd>
            <dt>Sent to</dt><dd>{{ emailOf(d, b.membershipId) }}</dd>
            <dt>Prepared</dt><dd>{{ b.preparedBy ?? 'Not recorded' }}, {{ b.preparedAt | dohaTime }}</dd>
          </dl>
          <details><summary>Text of the letter</summary>@for (s of b.sections; track $index) { <h3>{{ s.heading }}</h3>@for (p of s.paragraphs; track $index) { <p>{{ p }}</p> } }</details>
        } @else { <p>No letter is prepared yet.</p> }
        @if (d.canEdit && !d.obstacle) {
          @if (d.basis && !editing()) { <button matButton="outlined" type="button" (click)="editing.set(true)" [disabled]="busy()">Change the text or the signatory</button> }
          @else if (!hasReadyContact(d)) { <p role="alert">No client contact has signed in to the portal yet. Give a contact a login under the client's page first.</p> }
          @else {
            <form aria-labelledby="letter-basis" (submit)="$event.preventDefault(); save()">
              @if (d.basis) { <p>A new text replaces the letter that was prepared before. The client then signs the new one.</p> }
              <label for="letter-contact">Client contact who gets the letter</label>
              <select id="letter-contact" [formField]="fields.membershipId">
                <option value="">Choose a contact</option>
                @for (c of d.contacts; track c.membershipId) { <option [value]="c.membershipId" [disabled]="!c.ready">{{ c.email }}{{ c.ready ? '' : ' (has not signed in yet)' }}</option> }
              </select>
              <label for="letter-signatory">Name of the person who signs</label>
              <input id="letter-signatory" autocomplete="off" [formField]="fields.signatoryName" />
              <label for="letter-position">Position in the company</label>
              <input id="letter-position" autocomplete="off" [formField]="fields.signatoryPosition" />
              <label for="letter-authority">Why this person may sign for the company</label>
              <textarea id="letter-authority" rows="2" [formField]="fields.authorityStatement" aria-describedby="letter-authority-hint"></textarea>
              <small id="letter-authority-hint">For example: general manager according to the commercial registration on file.</small>
              @for (s of fields.sections; track $index) {
                <fieldset><legend>Section {{ $index + 1 }}</legend>
                  <label [for]="'letter-heading-' + $index">Heading</label><input [id]="'letter-heading-' + $index" [formField]="s.heading" />
                  <label [for]="'letter-text-' + $index">Text</label><textarea [id]="'letter-text-' + $index" rows="8" [formField]="s.text"></textarea>
                  @if (model().sections.length > 1) { <button matButton type="button" (click)="removeSection($index)" [disabled]="busy()">Remove section {{ $index + 1 }}</button> }
                </fieldset>
              }
              <p><small>An empty line starts a new paragraph. The list of uncorrected misstatements and the place for the signature are added by the application.</small></p>
              <div class="row">
                @if (model().sections.length < 10) { <button matButton="outlined" type="button" (click)="addSection()" [disabled]="busy()">Add a section</button> }
                <button matButton="outlined" type="button" (click)="suggest(d)" [disabled]="busy()">Use the suggested text</button>
              </div>
              <label class="check"><input type="checkbox" [formField]="fields.reviewed" /> I checked the text against the audit file, and who signs it.</label>
              <div class="row">
                <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid()">Save</button>
                @if (d.basis) { <button matButton type="button" (click)="editing.set(false)" [disabled]="busy()">Cancel</button> }
              </div>
            </form>
          }
        }
      </section>
      @if (d.basis && !d.obstacle && !editing()) {
        @if (letters.data(); as l) {
          <section class="panel" aria-labelledby="letter-versions">
            <h2 id="letter-versions">Letter</h2>
            @if (l.canPrepare) { <button matButton="filled" type="button" (click)="review('DRAFT')" [disabled]="busy()">Create the letter</button> }
            @if (preview(); as p) {
              <div class="panel" role="group" aria-labelledby="letter-review">
                <h3 id="letter-review">{{ p.action === 'DRAFT' ? 'Create version ' + p.version : 'Approve version ' + p.version + ' and share it' }}</h3>
                @if (p.model; as m) {
                  <p>{{ m.uncorrectedCount ? 'The letter lists ' + m.uncorrectedCount + ' uncorrected misstatements: gross ' : 'The letter says that no uncorrected misstatements were recorded.' }}
                    @if (m.uncorrectedCount) { {{ m.grossUncorrected | money }} {{ m.currency }}, net {{ m.netUncorrected | money }} {{ m.currency }}. }</p>
                  <p>It is dated today. The date must not be later than the date of the audit report.</p>
                }
                @if (p.recipientLabel) { <p>{{ p.recipientLabel }} can read the letter in the client portal as soon as you share it. By sharing it you approve the text and the person who signs.</p> }
                <div class="row"><button matButton="filled" type="button" (click)="confirm()" [disabled]="busy()">{{ p.action === 'DRAFT' ? 'Create this version' : 'Approve and share' }}</button>
                  <button matButton type="button" (click)="preview.set(null)" [disabled]="busy()">Cancel</button></div>
              </div>
            }
            @for (letter of l.drafts; track letter.deliverableId) {
              <article [attr.data-representation-id]="letter.deliverableId">
                <h3>Version {{ letter.version }}</h3>
                <p>{{ progress(letter) }}</p>
                <div class="row">
                  @if (letter.current) { <button matButton="outlined" type="button" (click)="download(letter)" [disabled]="busy()" [attr.aria-label]="'Download version ' + letter.version">Download</button> }
                  @if (letter.canShare && l.mandate) { <button matButton="filled" type="button" (click)="review('SHARE', letter)" [disabled]="busy()">Approve and share with the client</button> }
                  @if (letter.signedCopy) { <a matButton="outlined" [routerLink]="['/app/engagements', id(), 'completion']" fragment="signed-representation">Signed copy</a> }
                </div>
              </article>
            } @empty { <p>No letter is created yet.</p> }
          </section>
        }
      }
    }
  `,
})
export class RepresentationLetter {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly id = routeGuid();
  protected readonly basis = this.api.resource(() => this.id() ? `/api/ui/engagements/${this.id()}/representation-letter` : null, representationBasis,
    'Only managers and Partners on the team of this audit prepare the representation letter.');
  protected readonly letters = this.api.resource(() => this.id() ? `/api/ui/engagements/${this.id()}/native-representation` : null, decodeStaffRepresentations);
  protected readonly editing = linkedSignal({ source: this.basis.data, computation: data => !!data && !data.basis });
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly preview = signal<ReturnType<typeof decodeRepresentationPreview> | null>(null);
  protected readonly model = linkedSignal(() => {
    const d = this.basis.data(), b = d?.basis;
    return { membershipId: b?.membershipId ?? (d?.contacts.filter(c => c.ready).length === 1 ? d.contacts.find(c => c.ready)!.membershipId : ''),
      signatoryName: b?.signatoryName ?? '', signatoryPosition: b?.signatoryPosition ?? '', authorityStatement: b?.authorityStatement ?? '',
      sections: (b?.sections ?? d?.suggested ?? []).map(toText), reviewed: false };
  });
  protected readonly fields = form(this.model, p => {
    required(p.membershipId); required(p.signatoryName); minLength(p.signatoryName, 2); maxLength(p.signatoryName, 200);
    required(p.signatoryPosition); minLength(p.signatoryPosition, 2); maxLength(p.signatoryPosition, 200);
    required(p.authorityStatement); minLength(p.authorityStatement, 10); maxLength(p.authorityStatement, 2000);
    applyEach(p.sections, s => { required(s.heading); maxLength(s.heading, 140); required(s.text); maxLength(s.text, 16000); });
    required(p.reviewed); disabled(p, () => this.busy());
  });
  private readonly scope = computed(() => `${this.session.staffScopeKey()}|${this.id()}`);

  constructor() {
    effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); this.preview.set(null); }); });
  }

  protected hasReadyContact(d: Basis): boolean { return d.contacts.some(c => c.ready); }
  protected emailOf(d: Basis, membershipId: string | null): string { return d.contacts.find(c => c.membershipId === membershipId)?.email ?? 'A contact who has no access any more'; }
  protected addSection(): void { this.model.update(m => ({ ...m, reviewed: false, sections: [...m.sections, { heading: '', text: '' }] })); }
  protected removeSection(index: number): void { this.model.update(m => ({ ...m, reviewed: false, sections: m.sections.filter((_, i) => i !== index) })); }
  protected suggest(d: Basis): void { this.model.update(m => ({ ...m, reviewed: false, sections: d.suggested.map(toText) })); }
  protected progress(letter: Letter): string {
    const signed = letter.signedCopy;
    if (!letter.current) return 'Replaced. A newer text or new facts need a new version.';
    if (signed?.status === 'MANUALLY_VERIFIED') return 'Signed by the client and checked by the Partner.';
    if (signed?.status === 'RETURNED') return 'The signed copy went back to the client, who sends another one.';
    if (signed) return 'The client sent the signed copy. The Partner checks it under Completion.';
    if (letter.acknowledgedAt) return 'The client received the letter. The signed copy is still missing.';
    if (letter.reviewId) return 'Shared with the client.';
    return letter.preparedByMe ? 'Created, not shared. Somebody else approves and shares it.' : 'Created, not shared.';
  }

  protected async save(): Promise<void> {
    const d = this.basis.data();
    if (!d || this.busy() || this.fields().invalid()) return;
    const { sections, reviewed, ...person } = this.model();
    await this.send(`/api/ui/engagements/${this.id()}/representation-letter`,
      { ...person, sections: sections.map(toSection), reviewed, expectedBasisId: d.basis?.id ?? null }, 'Saved. Create the letter next.');
  }

  protected async review(action: 'DRAFT' | 'SHARE', letter?: Letter): Promise<void> {
    const l = this.letters.data(), scope = this.scope(), requestId = crypto.randomUUID();
    if (!l || this.busy()) return;
    this.busy.set(true); this.message.set(''); this.preview.set(null);
    const outcome = await this.api.command<unknown>(action === 'DRAFT' ? `/api/ui/engagements/${this.id()}/native-representation/preview`
      : `/api/ui/deliverables/${letter!.deliverableId}/native-representation-share/preview`,
    { requestId, kind: representationKind, ...(action === 'SHARE' && { mandateId: l.mandate!.mandateId }) });
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!outcome.ok);
    if (!outcome.ok) { this.message.set(outcome.message); this.reload(); return; }
    try { this.preview.set(decodeRepresentationPreview(outcome.value, 'letter')); }
    catch { this.failed.set(true); this.message.set('The letter could not be shown. Refresh the page.'); }
  }

  protected async confirm(): Promise<void> {
    const p = this.preview();
    if (!p || this.busy()) return;
    const draft = p.action === 'DRAFT';
    await this.send(draft ? `/api/ui/engagements/${this.id()}/completion/reports` : `/api/ui/deliverables/${p.deliverableId}/share`,
      { kind: representationKind, requestId: p.requestId, ...(!draft && { mandateId: p.mandateId }), reviewed: true, reviewBasis: p.reviewBasis, expectedRequestHash: p.requestHash },
      draft ? 'The letter is created. Somebody else approves and shares it.' : 'Shared. The client finds the letter in the portal.');
  }

  protected async download(letter: Letter): Promise<void> {
    const scope = this.scope();
    if (this.busy()) return;
    this.busy.set(true); this.message.set('');
    try { const file = await verifyRepresentationBytes(letter); if (this.scope() === scope) downloadRepresentation(file, letter.fileName); }
    catch { if (this.scope() === scope) { this.failed.set(true); this.message.set('The letter could not be downloaded. Refresh the page and try again.'); } }
    finally { if (this.scope() === scope) this.busy.set(false); }
  }

  private async send(url: string, body: unknown, done: string): Promise<void> {
    const scope = this.scope();
    this.busy.set(true); this.message.set('');
    const outcome = await this.api.command<unknown>(url, body);
    if (this.scope() !== scope) return;
    this.busy.set(false); this.preview.set(null); this.failed.set(!outcome.ok); this.message.set(outcome.ok ? done : outcome.message);
    if (outcome.ok || outcome.unknown || outcome.status === 409) this.reload();
  }
  private reload(): void { this.basis.reload(); this.letters.reload(); }
}
