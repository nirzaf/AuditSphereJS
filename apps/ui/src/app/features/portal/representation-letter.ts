import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { decodeClientRepresentations, representationRoot, type RepresentationDocument } from './native-representation-contracts';
import { downloadRepresentation, verifyRepresentationBytes } from './native-representation-docx';
import { decodeScopedRepresentationScan, exactScope } from './native-representation-scan-contracts';
import { reviewSelectedPdf } from './native-representation-scan-pdf';

/** Management downloads the letter, signs it on the company's letterhead and sends the signed copy back. */
@Component({
  selector: 'audit-portal-representation-letter',
  imports: [MatButtonModule, RouterLink, ...SHARED],
  styles: `
    ol { padding-inline-start: 1.25rem; }
    li { margin-block: 1rem; }
    label { display: block; margin-block: .5rem; }
    .check { display: flex; align-items: start; gap: .5rem; }
    input[type=file] { max-width: 100%; }
    p, li { overflow-wrap: anywhere; }
  `,
  template: `
    <nav aria-label="Breadcrumb"><a routerLink="/portal">Client portal</a> / <span>Representation letter</span></nav>
    <audit-page-header title="Representation letter"
      description="In this letter your management confirms in writing what it told the auditors. The audit report can only be issued when the signed letter is on file." />
    <audit-state [loading]="letters.loading() || scan.loading() || busy()" [error]="letters.error() || scan.error()" label="representation letter" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (letters.data(); as data) {
      @if (letter(); as d) {
        <section class="panel" aria-labelledby="letter-steps" [attr.data-representation-review-id]="d.reviewId">
          <h2 id="letter-steps">What to do</h2>
          <ol>
            <li><strong>Read the letter.</strong>
              <p><button matButton="outlined" type="button" (click)="download(d)" [disabled]="busy()">Download the letter</button></p>
              <p>If something in it is not right, tell your audit team before you sign.</p></li>
            <li><strong>Confirm that you received it.</strong>
              @if (d.acknowledgedAt) { <p>Confirmed on {{ d.acknowledgedAt | dohaTime }}.</p> }
              @else {
                <label class="check"><input type="checkbox" [checked]="received()" [disabled]="busy()" (change)="received.set($any($event.target).checked)" /> I received this letter and passed it to the person who signs it.</label>
                <button matButton="filled" type="button" (click)="acknowledge(d)" [disabled]="busy() || !received()">Confirm</button>
              }</li>
            @if (scan.data(); as s) {
              <li><strong>Sign it and send it back.</strong>
                <p>Print the letter on the letterhead of the company. {{ s.authorizedSignatory }} signs and dates it. Then scan all pages into one PDF of at most 10 MB.</p>
                @if (s.scan; as copy) {
                  @if (copy.status === 'MANUALLY_VERIFIED') { <p role="status">Your signed letter arrived and is checked. Nothing more is needed.</p> }
                  @else if (copy.status === 'PENDING') { <p role="status">Your signed letter arrived on {{ copy.uploadedAt | dohaTime }}. The audit team checks it.</p> }
                  @else { <p role="alert">The audit team sent the copy of {{ copy.uploadedAt | dohaTime }} back: {{ copy.returnReason }} Please send a new one.</p> }
                }
                @if (s.canUpload) {
                  <label>Signed letter as PDF <input type="file" accept="application/pdf,.pdf" [disabled]="busy()" (change)="choose($event)" /></label>
                  @if (file(); as chosen) {
                    <label class="check"><input type="checkbox" [checked]="signed()" [disabled]="busy()" (change)="signed.set($any($event.target).checked)" /> {{ chosen.name }} has all pages of the letter, signed by {{ s.authorizedSignatory }}.</label>
                    <button matButton="filled" type="button" (click)="upload(s.letterSha256, s.authorizedSignatory!)" [disabled]="busy() || !signed()">Send the signed letter</button>
                  }
                  <p><small>If somebody else signs, tell your audit team first. They prepare a new letter with the right name.</small></p>
                }</li>
            }
          </ol>
        </section>
      } @else { <p>There is no letter for you to sign at the moment.</p> }
    }
  `,
})
export class PortalRepresentationLetter {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly scope = computed(() => {
    const user = this.session.current();
    return user && !user.staff ? JSON.stringify([user.firmId, user.userId, user.generation, this.session.invalidation()]) : null;
  });
  protected readonly letters = this.api.resource(() => this.scope() ? representationRoot : null, decodeClientRepresentations);
  /** Only the newest letter counts. An earlier one is replaced. */
  protected readonly letter = computed(() => this.letters.data()?.documents[0] ?? null);
  protected readonly scan = this.api.resource(() => {
    const d = this.letter();
    return d?.nativeRepresentationScanAvailable ? `${representationRoot}/${d.deliverableId}/native-scan` : null;
  }, (value, path) => {
    const d = this.letter(), state = decodeScopedRepresentationScan(value, path, false);
    if (!d) throw new Error(path + ': no letter');
    return exactScope(state, { deliverableId: d.deliverableId, reviewId: d.reviewId, letterSha256: d.sha256 });
  });
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly received = signal(false);
  protected readonly signed = signal(false);
  protected readonly file = signal<File | null>(null);

  constructor() {
    effect(() => { this.scope(); this.letter(); untracked(() => { this.received.set(false); this.signed.set(false); this.file.set(null); }); });
    effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); }); });
  }

  protected async download(d: RepresentationDocument): Promise<void> {
    const scope = this.scope();
    if (this.busy()) return;
    this.busy.set(true); this.message.set('');
    try { const file = await verifyRepresentationBytes(d, d.reviewId); if (this.scope() === scope) downloadRepresentation(file, d.fileName); }
    catch { if (this.scope() === scope) this.fail('The letter could not be downloaded. Refresh the page and try again.'); }
    finally { if (this.scope() === scope) this.busy.set(false); }
  }

  protected acknowledge(d: RepresentationDocument): Promise<void> {
    return this.send(() => this.api.command(`${representationRoot}/${d.reviewId}/acknowledge`, { sha256: d.sha256, reviewed: true }), 'Thank you. The signed letter comes next.');
  }

  protected async choose(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.item(0) ?? null, scope = this.scope();
    this.signed.set(false); this.file.set(null); this.message.set('');
    if (!file) return;
    try { await reviewSelectedPdf(file); if (this.scope() === scope) this.file.set(file); }
    catch { if (this.scope() === scope) this.fail('Choose one PDF of at most 10 MB. A photo has to be saved as PDF first.'); }
  }

  protected upload(letterSha256: string, signatory: string): Promise<void> {
    const file = this.file(), d = this.letter();
    if (!file || !d) return Promise.resolve();
    // The name of the file on the client's computer is of no use to the audit file, and it may hold characters the server refuses.
    const body = new FormData();
    body.append('file', new File([file], 'signed-representation-letter.pdf', { type: 'application/pdf' }));
    body.append('expectedHash', letterSha256); body.append('signatory', signatory);
    return this.send(() => this.api.upload(`/api/ui/portal/documents/${d.deliverableId}/signed-representation`, body), 'Thank you. Your signed letter arrived. The audit team checks it.');
  }

  private fail(message: string): void { this.failed.set(true); this.message.set(message); }

  private async send(run: () => ReturnType<Api['command']>, done: string): Promise<void> {
    const scope = this.scope();
    if (this.busy()) return;
    this.busy.set(true); this.message.set('');
    const outcome = await run();
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!outcome.ok);
    this.message.set(outcome.ok ? done : outcome.code === 'request.invalid' ? 'The file could not be read. Check that it opens and is not protected with a password.' : outcome.message);
    if (outcome.ok || outcome.unknown || outcome.status === 409) { this.letters.reload(); if (this.scan.data()) this.scan.reload(); }
  }
}
