import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormField, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { Api } from '../../core/api';
import { SHARED, dohaToday } from '../../core/ui';

/** Signing in live use (R23-D06, docs/parity D-P77): with the Partner's own certificate, or a paper original until it is live. */
@Component({
  selector: 'audit-report-signing',
  imports: [FormField, MatButtonModule, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .5rem; }
    form button, form a { justify-self: start; }
    input:not([type=checkbox]) { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
  `,
  template: `
    <h4 id="report-signing-title">Sign {{ title() }} v{{ version() }}</h4>
    <audit-command-message [message]="message()" [failed]="failed()" />
    <form aria-labelledby="report-signing-title" (submit)="$event.preventDefault(); record()">
      <p>Confirm first that it is you. The confirmation lasts a few minutes.</p>
      <a matButton="outlined" [href]="confirmHref()">Confirm with multi-factor sign-in</a>
      <label for="report-signing-date">Report date (Doha)</label>
      <input id="report-signing-date" type="date" [max]="today" [formField]="fields.reportDate" />
      @if (method() === 'CERTIFICATE') {
        <button matButton="outlined" type="button" [disabled]="busy() || !model().reportDate" (click)="download()">Download the report to sign</button>
        <p>Sign this file with your certificate and a trusted timestamp. Change nothing else in it.</p>
        <label for="report-signing-file">Signed PDF</label>
        <input id="report-signing-file" type="file" accept="application/pdf,.pdf" [disabled]="busy()" (change)="choose($event)" />
        <button matButton="filled" type="submit" [disabled]="busy() || !file() || !model().reportDate">Record the signed report</button>
      } @else {
        <label for="report-signing-place">Where the paper original is kept</label>
        <input id="report-signing-place" autocomplete="off" [formField]="fields.reference" />
        <label class="check"><input type="checkbox" [formField]="fields.signed" /> I signed and stamped the paper original of this report.</label>
        <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid()">Record the paper original</button>
      }
    </form>
  `,
})
export class ReportSigning {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  readonly deliverableId = input.required<string>();
  readonly title = input.required<string>();
  readonly version = input.required<number>();
  readonly method = input.required<'CERTIFICATE' | 'PAPER_ORIGINAL'>();
  readonly recorded = output<string>();
  protected readonly today = dohaToday();
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly file = linkedSignal<string, File | null>({ source: this.deliverableId, computation: () => null });
  protected readonly model = linkedSignal({ source: this.deliverableId, computation: () => ({ reportDate: dohaToday(), reference: '', signed: false }) });
  protected readonly fields = form(this.model, p => {
    required(p.reportDate); required(p.reference); minLength(p.reference, 5); maxLength(p.reference, 500); required(p.signed);
    disabled(p, () => this.busy());
  });
  protected readonly confirmHref = computed(() => '/auth/confirm-identity?returnUrl=' + encodeURIComponent('/ui' + this.router.url));

  protected choose(event: Event): void { this.file.set((event.target as HTMLInputElement).files?.[0] ?? null); }

  protected async download(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true); this.message.set('');
    const result = await this.api.download(this.url('signing-copy'), { reportDate: this.model().reportDate });
    this.busy.set(false); this.failed.set(!result.ok);
    if (!result.ok) this.message.set(result.message);
  }

  protected async record(): Promise<void> {
    const { reportDate, reference, signed } = this.model(), file = this.file(), certificate = this.method() === 'CERTIFICATE';
    if (this.busy() || (certificate ? !file || !reportDate : this.fields().invalid())) return;
    if (file && file.size > 5 * 1024 * 1024) { this.failed.set(true); this.message.set('Choose the signed PDF, at most 5 MB.'); return; }
    this.busy.set(true); this.message.set('');
    const body = new FormData();
    if (file) body.append('file', file);
    const result = certificate
      ? await this.api.command(this.url('signed-copy') + '?reportDate=' + reportDate, body)
      : await this.api.command(this.url('sign'), { reportDate, paperOriginal: { signedAndStamped: signed, reference: reference.trim() } });
    this.busy.set(false); this.failed.set(!result.ok);
    if (result.ok) this.recorded.emit(certificate ? 'Signed report recorded.' : 'Paper original recorded.');
    else this.message.set(result.message);
  }

  private url(action: string): string { return `/api/ui/deliverables/${this.deliverableId()}/${action}`; }
}
