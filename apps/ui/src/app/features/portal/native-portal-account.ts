import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { bool, nullable, obj, sha256, str } from '../../core/decode';
import { PortalActivity } from './activity';

const termsShape = obj({ available: bool, completed: bool, termsVersion: nullable(str(80)),
  termsDigest: nullable(sha256), termsText: nullable(str(32768)) });
export function portalTermsState(raw: unknown, path: string) {
  const value = termsShape(raw, path);
  const shown = value.available || value.completed;
  if (value.available && value.completed || (shown
    ? !value.termsVersion || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(value.termsVersion) ||
      !value.termsDigest || !value.termsText?.trim() || new TextEncoder().encode(value.termsText).length > 32768
    : value.termsVersion !== null || value.termsDigest !== null || value.termsText !== null))
    throw new Error('Unsupported exact portal terms response');
  return value;
}
type Terms = ReturnType<typeof portalTermsState>;
const endpoint = '/api/ui/portal/first-sign-in';

@Component({
  selector: 'audit-native-portal-account', imports: [FormsModule, MatButtonModule, RouterLink, PortalActivity],
  template: `
    <nav aria-label="Portal account location"><a routerLink="/portal">Client portal</a></nav>
    <h1>Client portal account</h1>
    <section aria-label="Exact portal terms">
      <h2>First sign-in terms</h2>
      @if (loading()) { <p role="status">Checking exact current terms.</p> }
      @if (error()) { <p role="alert">{{ error() }}</p> }
      @if (pending()) {
        <p role="status">Acceptance is not confirmed yet. Check the recorded terms status; no acceptance request will be sent again.</p>
        <button matButton type="button" [disabled]="busy() || loading()" (click)="load()">Check recorded terms acceptance</button>
      } @else {
        @if (state(); as s) {
          @if (s.available || s.completed) {
            <p>Terms version: {{ s.termsVersion }} · SHA-256 <code>{{ s.termsDigest }}</code></p>
            <pre class="terms">{{ s.termsText }}</pre>
          }
          @if (s.available) {
            @if (severalEngagements()) { <p>You accept these terms separately for each of your engagements.</p> }
            <label><input type="checkbox" [ngModel]="assent()" (ngModelChange)="assent.set($event)" [disabled]="busy()" />
              I have read and accept these exact portal terms.</label>
            <button matButton type="button" [disabled]="!assent() || busy() || loading()" (click)="accept()">Accept exact portal terms</button>
          } @else if (s.completed) {
            <p role="status">Exact portal terms acceptance is recorded.</p>
          } @else { <p>The current terms are not available to accept in this account. Contact your audit team.</p> }
        }
        <button matButton type="button" [disabled]="busy() || loading()" (click)="load()">Refresh portal terms status</button>
      }
    </section>
    @if (state()?.completed && !pending()) {
      <audit-portal-activity [nativeFinanceOnly]="true" />
    }
  `,
  styles: `.terms { white-space: pre-wrap; overflow-wrap: anywhere; max-width: 80ch; }`,
})
export class NativePortalAccount {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  readonly state = signal<Terms | null>(null);
  readonly pending = signal<{ termsDigest: string; termsVersion: string } | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly assent = signal(false);
  readonly error = signal('');
  readonly severalEngagements = computed(() => (this.session.current()?.engagements?.length ?? 0) > 1);
  private operation = 0;
  constructor() {
    effect(() => {
      const actor = this.session.current();
      this.session.invalidation();
      untracked(() => {
        this.operation++; this.state.set(null); this.pending.set(null); this.assent.set(false);
        this.busy.set(false); this.loading.set(false); this.error.set('');
        if (actor?.staff === false && actor.nativePortalAccount) void this.load();
        else this.error.set('The native portal account is not enabled for this session.');
      });
    });
    inject(DestroyRef).onDestroy(() => { this.operation++; });
  }
  private ticket() {
    const step = this.operation, actor = this.session.current(), epoch = this.session.invalidation();
    return () => step === this.operation && actor === this.session.current() && epoch === this.session.invalidation();
  }
  async load(): Promise<void> {
    const actor = this.session.current();
    if (actor?.staff !== false || !actor.nativePortalAccount || this.loading() || this.busy()) return;
    this.operation++;
    const current = this.ticket();
    this.state.set(null); this.assent.set(false); this.error.set(''); this.loading.set(true);
    try {
      const terms = await this.api.get(endpoint, portalTermsState);
      if (!current()) return;
      if (terms.termsText !== null) {
        const bytes = new TextEncoder().encode(terms.termsText);
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
        if (!current()) return;
        if (digest !== terms.termsDigest) throw new Error('Term text unavailable');
      }
      const pending = this.pending();
      if (pending) {
        if (!terms.completed || terms.termsDigest !== pending.termsDigest || terms.termsVersion !== pending.termsVersion) {
          this.error.set('The original acceptance is not verified for this exact version. No acceptance was repeated.'); return;
        }
        this.pending.set(null);
      }
      this.state.set(terms);
    } catch { if (current()) this.error.set('Exact portal terms cannot be verified in the current session.'); }
    finally { if (current()) this.loading.set(false); }
  }
  async accept(): Promise<void> {
    const s = this.state(), actor = this.session.current();
    if (!actor || actor.staff || !actor.nativePortalAccount || !s?.available || !s.termsDigest || !s.termsVersion ||
        !this.assent() || this.loading() || this.busy() || this.pending()) return;
    const valid = this.ticket(), termsDigest = s.termsDigest;
    this.pending.set({ termsDigest, termsVersion: s.termsVersion });
    this.state.set(null); this.assent.set(false); this.busy.set(true); this.error.set('');
    try {
      const result = await this.api.command(endpoint, { acknowledged: true, termsDigest, engagementId: actor.engagementId });
      if (!valid()) return;
      if (!result.ok && !result.unknown) {
        this.pending.set(null);
        this.error.set('Acceptance was refused. Refresh the current exact portal terms.');
        return;
      }
      if (!result.ok || result.value !== true) throw new Error('Outcome unknown');
      this.busy.set(false);
      await this.load();
    } catch { if (valid()) this.error.set('The acceptance response was not confirmed. Check the recorded terms status.'); }
    finally { if (valid()) this.busy.set(false); }
  }
}
