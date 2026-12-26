import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, CommandState } from '../../core/api';
import { arr, bool, guid, instant, nat, obj, oneOf, sha256, str } from '../../core/decode';
import { SHARED } from '../../core/ui';

const action = oneOf('BACKFILL', 'CLEANUP');
const plan = obj({ action, firmId: guid, storageProvider: str(40), candidateCount: nat, totalBytes: nat, sampleIds: arr(guid, 25), reviewBasis: sha256, observedAt: instant });
export const fileStorage = obj({ firmId: guid, places: arr(obj({ provider: str(40), files: nat, bytes: nat }), 10), storageProvider: str(40), backfill: plan, cleanup: plan,
  recentReceipts: arr(obj({ receiptId: guid, requestId: guid, action, reason: str(1000), reviewBasis: sha256, requestHash: sha256, candidateCount: nat, status: str(32),
    actorId: guid, actorName: str(500), createdAt: instant }), 25) });
const preview = obj({ requestId: guid, action, reason: str(1000), candidateCount: nat, totalBytes: nat, sampleIds: arr(guid, 25), reviewBasis: sha256, requestHash: sha256, ready: bool, observedAt: instant });
type Preview = ReturnType<typeof preview>;
const PLACES: Record<string, string> = { graph: 'Microsoft SharePoint', 'local-s3': 'Local test storage' };
const RESULTS: Record<string, string> = { COMPLETED: 'Done', NO_OP: 'Nothing to do', BLOCKED_EXTERNAL: 'Not carried out', QUEUED: 'Not carried out' };

/** Where the files of the firm are, and the clean-up of uploads that were never finished. */
@Component({
  selector: 'audit-file-storage',
  imports: [FormsModule, MatButtonModule, RouterLink, ...SHARED],
  styles: `textarea { display: block; width: 100%; max-width: 42rem; box-sizing: border-box; }`,
  template: `
    <a routerLink="/app/administration">← Back to administration</a>
    <audit-page-header title="File storage" eyebrow="Administration" description="Where the documents of the engagements are kept, and uploads that were never finished." />
    <button matButton="outlined" type="button" [disabled]="state.loading()" (click)="state.reload()">Refresh</button>
    <audit-state [loading]="state.loading()" [error]="state.error()" label="file storage" />
    @if (state.data(); as s) {
      <section class="panel" aria-labelledby="storage-places">
        <h2 id="storage-places">Where the files are</h2>
        <p>New files go to: <strong>{{ place(s.storageProvider) }}</strong>.</p>
        <ul>
          @for (row of s.places; track row.provider) { <li>{{ place(row.provider) }}: {{ row.files }} {{ row.files === 1 ? 'file version' : 'file versions' }}, {{ size(row.bytes) }}</li> }
          @empty { <li>No document is stored yet.</li> }
        </ul>
        @if (stranded(); as files) {
          <p role="alert">{{ files }} {{ files === 1 ? 'file version is' : 'file versions are' }} still in the local test storage and cannot be opened by this installation.
            AuditSphere does not move them. Upload the documents again, or keep the test installation for them.</p>
        }
        @if (s.backfill.candidateCount) {
          <p>{{ atLeast(s.backfill.candidateCount) }} stored {{ s.backfill.candidateCount === 1 ? 'file has' : 'files have' }} no confirmed place, usually after an interrupted upload.
            Open the document to check it, and upload it again if it is missing. AuditSphere does not repair this by itself.</p>
        }
      </section>
      <section class="panel" aria-labelledby="storage-cleanup">
        <h2 id="storage-cleanup">Uploads that were never finished</h2>
        <audit-command-message [message]="command.message()" [failed]="command.failed()" />
        @if (s.cleanup.candidateCount) {
          <p>{{ atLeast(s.cleanup.candidateCount) }} {{ s.cleanup.candidateCount === 1 ? 'upload has' : 'uploads have' }} expired without becoming a document. Ending them changes no document.</p>
          <p><label for="cleanup-reason">Reason (at least 5 characters)
            <textarea id="cleanup-reason" rows="2" maxlength="1000" [ngModel]="reason()" (ngModelChange)="reason.set($event)" [disabled]="command.busy() || command.uncertain()"></textarea></label></p>
          @if (command.uncertain()) {
            <button matButton="outlined" type="button" [disabled]="command.busy()" (click)="end()">Retry the same request</button>
          } @else if (reviewed(); as shown) {
            <p>{{ atLeast(shown.candidateCount) }} {{ shown.candidateCount === 1 ? 'upload' : 'uploads' }} will be ended.</p>
            <button matButton="filled" type="button" [disabled]="command.busy()" (click)="end()">End these uploads</button>
          } @else {
            <button matButton="outlined" type="button" [disabled]="command.busy() || reason().trim().length < 5" (click)="check()">Check what will be ended</button>
          }
        } @else { <p>There is nothing to clean up.</p> }
      </section>
      <section class="panel" aria-labelledby="storage-history">
        <h2 id="storage-history">History</h2>
        <ul>
          @for (row of s.recentReceipts; track row.receiptId) {
            <li>{{ row.createdAt | dohaTime }}: {{ row.action === 'CLEANUP' ? 'Clean-up' : 'Repair request' }} by {{ row.actorName }}, {{ row.candidateCount }}. {{ result(row.status) }}. {{ row.reason }}</li>
          } @empty { <li>Nothing was done yet.</li> }
        </ul>
      </section>
    }`,
})
export class FileStorage {
  private readonly api = inject(Api);
  readonly state = this.api.resource(() => '/api/ui/administration/pbc-storage/commands/state', fileStorage, 'Current firm-wide Administrator access is required.');
  readonly command = new CommandState(this.api);
  readonly reason = signal('');
  /** The checked request. Another reason needs another check. */
  readonly reviewed = linkedSignal<string, Preview | null>({ source: this.reason, computation: () => null });
  /** Files that a live installation cannot reach. */
  readonly stranded = computed(() => {
    const s = this.state.data();
    return s?.storageProvider === 'graph' ? s.places.filter(row => row.provider !== 'graph').reduce((sum, row) => sum + row.files, 0) : 0;
  });
  protected place(provider: string): string { return PLACES[provider] ?? provider; }
  protected result(status: string): string { return RESULTS[status] ?? 'Unknown'; }
  /** The server counts up to 500. */
  protected atLeast(count: number): string { return count >= 500 ? 'At least 500' : String(count); }
  protected size(bytes: number): string {
    return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  async check(): Promise<void> {
    const reason = this.reason().trim();
    if (reason.length < 5 || this.command.busy()) return;
    let shown: Preview | null = null;
    await this.command.run<unknown>('/api/ui/administration/pbc-storage/commands/preview', { requestId: crypto.randomUUID(), action: 'CLEANUP', reason }, '', value => { shown = preview(value, 'preview'); });
    // A check changes nothing, so an unknown answer is simply asked again.
    this.command.uncertain.set(false);
    if (shown && reason === this.reason().trim()) this.reviewed.set(shown);
  }

  /** The request number makes a repeated request harmless. */
  async end(): Promise<void> {
    const shown = this.reviewed();
    if (!shown || this.command.busy()) return;
    this.command.uncertain.set(false);
    const { requestId, action: kind, reason, reviewBasis, requestHash } = shown;
    await this.command.run('/api/ui/administration/pbc-storage/commands/actions', { requestId, action: kind, reason, reviewBasis, requestHash, reviewed: true }, 'The unfinished uploads are ended.', () => this.reason.set(''));
    if (this.command.uncertain()) return;
    this.reviewed.set(null);
    this.state.reload();
  }
}
