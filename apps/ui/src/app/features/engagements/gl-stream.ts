import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { bool, dec, decode, guid, nat, obj, sha256, str } from '../../core/decode';
import { decodeGlUpload, GlUploadReview } from './gl-upload-contracts';

const progress = obj({
  streamId: guid,
  expectedParts: nat,
  expectedLines: nat,
  expectedJournals: nat,
  receivedParts: nat,
  lastFileSha256: sha256,
});
const receipt = obj({
  streamId: guid,
  partNumber: nat,
  receivedParts: nat,
  fileSha256: sha256,
  chunkDigest: sha256,
});
const summary = obj({
  streamId: guid,
  receivedParts: nat,
  journals: nat,
  lines: nat,
  debit: dec,
  credit: dec,
  explicitRiskMetadata: bool,
  normalizedDatasetDigest: sha256,
  revision: sha256,
});
const published = obj({
  importBatchId: guid,
  sourceHash: sha256,
  revision: sha256,
  importState: str(30),
});
type Stream = Omit<ReturnType<typeof progress>, 'lastFileSha256'> & {
  lastFileSha256: string | null;
};

@Component({
  selector: 'audit-gl-stream',
  imports: [MatButtonModule, RouterLink],
  templateUrl: './gl-stream.html',
  styles: ['details {overflow-wrap:anywhere} label {display:block;margin-block:1rem}'],
})
export class GlStream {
  readonly engagement = input.required<string>();
  readonly client = input.required<string>();
  readonly activeChange = output<boolean>();
  private readonly api = inject(Api);
  private readonly destroy = inject(DestroyRef);
  readonly stream = signal<Stream | null>(null);
  readonly part = signal<GlUploadReview | null>(null);
  readonly totals = signal<ReturnType<typeof summary> | null>(null);
  readonly batch = signal<ReturnType<typeof published> | null>(null);
  readonly pending = signal<AbortController | null>(null);
  readonly message = signal('');
  private file?: File;
  constructor() {
    this.destroy.onDestroy(() => this.pending()?.abort());
  }
  private base() {
    return '/api/ui/engagements/' + this.engagement() + '/general-ledger';
  }
  private async run(work: (cancel: AbortSignal) => Promise<() => void>) {
    if (this.pending()) return;
    const controller = new AbortController();
    this.pending.set(controller);
    this.message.set('');
    try {
      const apply = await work(controller.signal);
      controller.signal.throwIfAborted();
      if (!this.destroy.destroyed) apply();
    } catch (error) {
      if (!this.destroy.destroyed)
        this.message.set(
          (error instanceof Error && !controller.signal.aborted
            ? error.message
            : 'Request stopped.') +
            ' Check saved progress before retrying. A completed write stays saved.',
        );
    } finally {
      this.pending.set(null);
    }
  }
  private setStream(s: Stream | null) {
    this.stream.set(s);
    this.activeChange.emit(!!s);
    this.part.set(null);
    this.file = undefined;
    this.totals.set(null);
    this.batch.set(null);
    this.message.set('');
  }
  close() {
    if (!this.pending()) this.setStream(null);
  }
  start(expectedParts: number, expectedJournals: number, expectedLines: number) {
    if (this.pending() || this.stream()) return;
    if (
      ![expectedParts, expectedJournals, expectedLines].every(Number.isSafeInteger) ||
      expectedParts < 1 ||
      expectedParts > 10000 ||
      expectedJournals < expectedParts ||
      expectedJournals > Math.min(100000, 1000 * expectedParts) ||
      expectedLines < expectedJournals ||
      expectedLines > Math.min(500000, 5000 * expectedParts)
    ) {
      this.message.set('Enter valid whole totals within the part limits.');
      return;
    }
    this.setStream({
      streamId: crypto.randomUUID(),
      expectedParts,
      expectedLines,
      expectedJournals,
      receivedParts: 0,
      lastFileSha256: null,
    });
  }
  resume(id: string) {
    return this.run(async () => {
      const key = decode(guid, id.trim().toLowerCase());
      const { value } = await this.api.get(this.base() + '/stage/' + key, obj({ value: progress }));
      if (
        value.streamId !== key ||
        !value.receivedParts ||
        value.receivedParts > value.expectedParts
      )
        throw new Error('Unexpected stream progress.');
      return () => this.setStream(value);
    });
  }
  pick(input: HTMLInputElement) {
    const file = input.files?.[0],
      s = this.stream();
    if (!file || !s || s.receivedParts >= s.expectedParts || this.pending()) return;
    input.value = '';
    this.part.set(null);
    this.file = undefined;
    return this.run(async (cancel) => {
      if (!/\.csv$/i.test(file.name) || !file.size || file.size > 10000000)
        throw new Error('Choose a GL CSV file up to 10,000,000 bytes.');
      const body = new FormData();
      body.set('file', file);
      const result = await this.api.upload(this.base() + '/preview', body, cancel);
      if (!result.ok) throw new Error(result.message);
      const p = decode(decodeGlUpload, result.value);
      if (p.engagementId !== this.engagement() || p.clientId !== this.client() || !p.canImport)
        throw new Error(p.blocker || 'Part unavailable in this scope.');
      return () => {
        this.file = file;
        this.part.set(p);
      };
    });
  }
  stage() {
    const s = this.stream(),
      p = this.part(),
      file = this.file;
    if (!s || !p || !file || this.pending()) return;
    return this.run(async (cancel) => {
      const body = new FormData();
      body.set('file', file);
      body.set('reviewed', 'true');
      body.set('revision', p.revision);
      body.set('fileSha256', p.fileSha256);
      const query = new URLSearchParams({
        streamId: s.streamId,
        partNumber: String(s.receivedParts),
        expectedParts: String(s.expectedParts),
        expectedJournals: String(s.expectedJournals),
        expectedLines: String(s.expectedLines),
      });
      const result = await this.api.upload(this.base() + '/stage?' + query, body, cancel);
      if (!result.ok) throw new Error(result.message);
      const r = decode(receipt, result.value);
      if (
        r.streamId !== s.streamId ||
        r.fileSha256 !== p.fileSha256 ||
        r.partNumber !== s.receivedParts ||
        r.receivedParts !== s.receivedParts + 1
      )
        throw new Error('Unexpected part receipt.');
      return () =>
        this.setStream({
          ...s,
          receivedParts: r.receivedParts,
          lastFileSha256: r.fileSha256,
        });
    });
  }
  review() {
    const s = this.stream();
    if (!s || s.receivedParts !== s.expectedParts || this.pending() || this.batch()) return;
    this.totals.set(null);
    return this.run(async (cancel) => {
      const result = await this.api.command(
        this.base() + '/stage/' + s.streamId + '/review',
        {},
        'POST',
        cancel,
      );
      if (!result.ok) throw new Error(result.message);
      const t = decode(summary, result.value);
      if (
        t.streamId !== s.streamId ||
        t.receivedParts !== s.expectedParts ||
        t.lines !== s.expectedLines ||
        t.journals !== s.expectedJournals ||
        t.debit !== t.credit
      )
        throw new Error('Unexpected stream totals.');
      return () => this.totals.set(t);
    });
  }
  publish() {
    const t = this.totals();
    if (!t || this.batch() || this.pending()) return;
    return this.run(async (cancel) => {
      const result = await this.api.command(
        this.base() + '/stage/' + t.streamId + '/publish',
        { reviewed: true, revision: t.revision },
        'POST',
        cancel,
      );
      if (!result.ok) throw new Error(result.message);
      const b = decode(published, result.value);
      if (
        b.sourceHash !== t.normalizedDatasetDigest ||
        b.revision !== t.revision ||
        b.importState !== 'SEALED'
      )
        throw new Error('Unexpected publication receipt.');
      return () => this.batch.set(b);
    });
  }
}
