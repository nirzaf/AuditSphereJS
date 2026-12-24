import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, guid, instant, nullable, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

export const reportSigners = obj({
  method: oneOf('CERTIFICATE', 'PAPER_ORIGINAL', 'FIRM_FILE', 'IMAGE'), mayAccept: bool, mayRegister: bool,
  authorities: arr(obj({ id: guid, subject: str(1000), thumbprintSha256: str(64), notAfter: instant, basis: oneOf('LICENSED_IN_QATAR', 'ACCEPTED_BY_COUNSEL'), reference: str(1000), acceptedBy: str(400), acceptedAt: instant }), 100),
  signers: arr(obj({ id: guid, name: str(200), registryNumber: str(60), subject: nullable(str(1000)), thumbprintSha256: nullable(str(64)), notAfter: nullable(instant), recordedAt: instant,
    confirmedBy: nullable(str(400)), confirmedAt: nullable(instant), own: bool, mayConfirm: bool, mayEnd: bool }), 200),
});
const URL = '/api/ui/commercial-settings/report-signing';
const METHODS = {
  CERTIFICATE: 'Every audit report is signed by the Partner with their own certificate.', PAPER_ORIGINAL: 'No certificate is live yet. The signed and stamped paper original of a report is the legal copy.',
  FIRM_FILE: 'This test system signs reports with a certificate file.', IMAGE: 'This test system signs reports with the signature image only.',
};

/** Certificate providers and the Partners who sign audit reports (R23-D06, docs/parity D-P77). */
@Component({
  selector: 'audit-report-signers',
  imports: [FormField, MatButtonModule, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .5rem; margin-block-start: 1rem; }
    button { justify-self: start; }
    input:not([type=checkbox]), select { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    p, li, code { overflow-wrap: anywhere; }
    li { margin-block-end: 1rem; }
    li button { margin-block-start: .5rem; margin-inline-end: .5rem; }
  `,
  template: `
    <h2 id="report-signers-title">Signing audit reports</h2>
    <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="report signing" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (state.data(); as d) {
      <p>{{ methods[d.method] }}</p>
      <h3>Partners who sign</h3>
      @if (d.signers.length) {
        <ul>
          @for (s of d.signers; track s.id) {
            <li>
              <strong>{{ s.name }}</strong>, registry number {{ s.registryNumber }}.
              @if (s.subject && s.notAfter) { Certificate: {{ s.subject }}, valid until {{ s.notAfter | dohaTime }}. Fingerprint: <code>{{ s.thumbprintSha256 }}</code> } @else { No certificate. }
              @if (s.confirmedAt) { <p>Confirmed by {{ s.confirmedBy }} on {{ s.confirmedAt | dohaTime }}.</p> } @else { <p>Waits for the confirmation of another person.</p> }
              @if (s.mayConfirm) {
                <label class="check"><input type="checkbox" [checked]="compared() === s.id" [disabled]="busy()" (change)="compared.set($any($event.target).checked ? s.id : null)" /> I compared the name, the registry number and the certificate with the papers.</label>
                <button matButton="filled" type="button" [disabled]="busy() || compared() !== s.id" (click)="send('/signers/' + s.id + '/confirm', { compared: true }, 'Confirmed.')">Confirm {{ s.name }}</button>
              }
              @if (s.mayEnd) { <button matButton="outlined" type="button" [disabled]="busy()" (click)="send('/signers/' + s.id + '/end', {}, 'Ended.')">End for {{ s.name }}</button> }
            </li>
          }
        </ul>
      } @else { <p>No Partner is recorded yet.</p> }
      @if (d.mayRegister) {
        <form aria-label="Record yourself as signing Partner" (submit)="$event.preventDefault(); register()">
          <label for="signer-name">Your name on the report</label>
          <input id="signer-name" autocomplete="name" [formField]="signer.name" />
          <label for="signer-number">Your number in the register of auditors</label>
          <input id="signer-number" autocomplete="off" [formField]="signer.registryNumber" />
          <label for="signer-file">Your certificate, without the private key{{ d.method === 'CERTIFICATE' ? '' : ' (optional until it is issued)' }}</label>
          <input id="signer-file" type="file" accept=".cer,.crt,.pem,.der" [disabled]="busy()" (change)="read($event, signerFile)" />
          <button matButton="filled" type="submit" [disabled]="busy() || signer().invalid() || d.method === 'CERTIFICATE' && !signerFile()">Record</button>
        </form>
      }
      <h3>Accepted certificate providers</h3>
      @if (d.authorities.length) {
        <ul>
          @for (a of d.authorities; track a.id) {
            <li>
              <strong>{{ a.subject }}</strong>, valid until {{ a.notAfter | dohaTime }}. Fingerprint: <code>{{ a.thumbprintSha256 }}</code>
              <p>{{ a.basis === 'LICENSED_IN_QATAR' ? 'Licensed in Qatar' : 'Accepted by legal counsel' }}: {{ a.reference }}. Accepted by {{ a.acceptedBy }} on {{ a.acceptedAt | dohaTime }}.</p>
              @if (d.mayAccept) { <button matButton="outlined" type="button" [disabled]="busy()" [attr.aria-label]="'Stop accepting ' + a.subject" (click)="send('/authorities/' + a.id + '/end', {}, 'No longer accepted.')">Stop accepting</button> }
            </li>
          }
        </ul>
      } @else { <p>None yet.</p> }
      @if (d.mayAccept) {
        <form aria-label="Accept a certificate provider" (submit)="$event.preventDefault(); accept()">
          <label for="authority-file">Certificate of the authority that issues the certificates, or the timestamps</label>
          <input id="authority-file" type="file" accept=".cer,.crt,.pem,.der" [disabled]="busy()" (change)="read($event, authorityFile)" />
          <label for="authority-basis">Why the firm may use it</label>
          <select id="authority-basis" [formField]="authority.basis">
            <option value="">Choose</option><option value="LICENSED_IN_QATAR">Licensed in Qatar</option><option value="ACCEPTED_BY_COUNSEL">Accepted by our legal counsel</option>
          </select>
          <label for="authority-reference">Licence number, or the advice and its date</label>
          <input id="authority-reference" autocomplete="off" [formField]="authority.reference" />
          <label class="check"><input type="checkbox" [formField]="authority.secureHardware" /> The provider keeps the private keys in secure hardware.</label>
          <button matButton="filled" type="submit" [disabled]="busy() || authority().invalid() || !authorityFile()">Accept this provider</button>
        </form>
      }
    }
  `,
})
export class ReportSigners {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly methods = METHODS;
  protected readonly state = this.api.resource(() => URL, reportSigners, 'Only Partners and administrators manage the signing of reports.');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly compared = signal<string | null>(null);
  protected readonly signerFile = signal<string | null>(null);
  protected readonly authorityFile = signal<string | null>(null);
  private readonly scope = computed(() => this.session.staffScopeKey());
  private readonly signerModel = linkedSignal({ source: this.scope, computation: () => ({ name: '', registryNumber: '' }) });
  private readonly authorityModel = linkedSignal({ source: this.scope, computation: () => ({ basis: '', reference: '', secureHardware: false }) });
  protected readonly signer = form(this.signerModel, p => { required(p.name); minLength(p.name, 2); maxLength(p.name, 200); required(p.registryNumber); maxLength(p.registryNumber, 60); disabled(p, () => this.busy()); });
  protected readonly authority = form(this.authorityModel, p => { required(p.basis); required(p.reference); minLength(p.reference, 5); maxLength(p.reference, 1000); required(p.secureHardware); disabled(p, () => this.busy()); });

  constructor() {
    effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); this.compared.set(null); this.signerFile.set(null); this.authorityFile.set(null); }); });
  }

  /** PEM text as it is; a binary certificate as base64. */
  protected async read(event: Event, target: typeof this.signerFile): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    target.set(null);
    if (!file) return;
    if (file.size > 20_000) { this.failed.set(true); this.message.set('This file is too large for a certificate.'); return; }
    const bytes = new Uint8Array(await file.arrayBuffer()), text = new TextDecoder().decode(bytes);
    if (text.includes('PRIVATE KEY')) { this.failed.set(true); this.message.set('This file holds a private key. Choose the certificate only, and never share the key.'); return; }
    target.set(text.includes('-----BEGIN CERTIFICATE-----') ? text : btoa(String.fromCharCode(...bytes)));
  }

  protected register(): Promise<void> {
    if (this.signer().invalid()) return Promise.resolve();
    const { name, registryNumber } = this.signerModel();
    return this.send('/signers', { name: name.trim(), registryNumber: registryNumber.trim(), certificate: this.signerFile() }, 'Recorded. Another Partner or an administrator confirms it.');
  }
  protected accept(): Promise<void> {
    if (this.authority().invalid() || !this.authorityFile()) return Promise.resolve();
    const { basis, reference } = this.authorityModel();
    return this.send('/authorities', { certificate: this.authorityFile(), basis, reference: reference.trim(), secureHardware: true }, 'Accepted.');
  }

  protected async send(path: string, body: unknown, done: string): Promise<void> {
    if (this.busy()) return;
    const scope = this.scope();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command(URL + path, body);
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!result.ok); this.compared.set(null);
    this.message.set(result.ok ? done : result.message);
    // Also after an unknown outcome the reloaded record shows what was saved.
    this.state.reload();
  }
}
