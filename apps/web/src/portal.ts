import type { PortalSecondStep } from '@auditsphere/contracts';
import { Component, computed, signal, inject } from '@angular/core';
import { NgOptimizedImage } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormField, email, form, minLength, pattern, required, submit } from '@angular/forms/signals';
import { firstValueFrom } from 'rxjs';
import { PortalAuthClient } from './portal-auth-client.js';
import { PortalProposal } from './portal-proposal.js';
import { qrCode } from './qr-code.js';

/** Apps show the code with or without a space in the middle. */
const SIX_DIGITS = /^\s*\d{3}\s?\d{3}\s*$/;
const digits = (code: string) => code.replace(/\s/g, '');

type PortalMode = 'login' | 'link' | 'invitation' | 'reset-token' | 'first-password' | 'signed-in';

@Component({
  selector: 'client-portal',
  imports: [FormField, NgOptimizedImage, PortalProposal],
  host: { '(window:hashchange)': 'readLink()' },
  template: `
    <a class="skip-link" href="#portal-content">Skip to client portal</a>
    <main class="portal-layout" id="portal-content" tabindex="-1">
      <section class="portal-card" aria-labelledby="portal-title">
        <img ngSrc="/ste-logo.avif" width="128" height="93" priority alt="STE — Salem Taleb Efaifa, Auditing and Consulting">
        <div class="eyebrow">AUDITSPHERE · CLIENT ACCESS</div>
        <h1 id="portal-title">Client portal</h1>
        <p>Your engagement documents and requests, in one secure workspace.</p>

        @if (mode() === 'login' || mode() === 'invitation' || mode() === 'reset-token') {
          <div class="portal-mode-switch" aria-label="Portal access method">
            <button type="button" [class.active]="mode() === 'login'" [attr.aria-pressed]="mode() === 'login'" (click)="selectMode('login')">Sign in</button>
            <button type="button" [class.active]="mode() === 'invitation'" [attr.aria-pressed]="mode() === 'invitation'" (click)="selectMode('invitation')">Use invitation</button>
          </div>
        }

        @if (mode() === 'login') {
          <form class="portal-form" (submit)="signIn($event)" novalidate>
            <label for="client-email">Email address</label>
            <input id="client-email" type="email" autocomplete="username" [formField]="loginForm.email">
            @if (loginForm.email().touched() && loginForm.email().invalid()) {
              <p class="field-error" id="email-error">Enter a valid email address.</p>
            }
            <label for="client-password">Password</label>
            <input id="client-password" type="password" autocomplete="current-password" [formField]="loginForm.password">
            <label for="client-code">Six-digit code</label>
            <input id="client-code" type="text" inputmode="numeric" autocomplete="one-time-code" [formField]="loginForm.code" aria-describedby="code-help">
            <p id="code-help" class="field-help">The code that the sign-in app on your phone shows now.</p>
            <button class="primary" type="submit" [disabled]="busy() || loginForm().invalid()">{{ busy() ? 'Signing in…' : 'Sign in' }}</button>
            <p class="field-help">Forgot your password, or lost your phone? Ask your engagement team for a new sign-in link.</p>
            <button class="portal-text-button" type="button" (click)="selectMode('reset-token')">Reset password with a one-time code</button>
          </form>
        } @else if (mode() === 'link') {
          <form class="portal-form" (submit)="redeem($event)" novalidate>
            <p class="portal-callout">This is your personal sign-in link. Continue to set up your sign-in. Have your phone at hand. The link works once.</p>
            <button class="primary" type="submit" [disabled]="busy() || invitationForm().invalid()">{{ busy() ? 'Checking your link…' : 'Continue' }}</button>
          </form>
        } @else if (mode() === 'invitation') {
          <form class="portal-form" (submit)="redeem($event)" novalidate>
            <label for="invitation-token">Invitation code</label>
            <input id="invitation-token" type="text" autocomplete="one-time-code" [formField]="invitationForm.token" aria-describedby="invite-help">
            <p id="invite-help" class="field-help">Paste the one-time code supplied by your engagement team.</p>
            <button class="primary" type="submit" [disabled]="busy() || invitationForm().invalid()">{{ busy() ? 'Checking invitation…' : 'Continue securely' }}</button>
          </form>
        } @else if (mode() === 'reset-token') {
          <form class="portal-form" (submit)="completeReset($event)" novalidate>
            <p class="portal-callout">Enter the one-time reset code from your engagement team and choose a new password.</p>
            <label for="reset-token">Reset code</label>
            <input id="reset-token" type="text" autocomplete="one-time-code" [formField]="resetForm.token">
            <label for="reset-password">New password</label>
            <input id="reset-password" type="password" autocomplete="new-password" [formField]="resetForm.password">
            <p class="field-help">Use at least 12 characters.</p>
            <button class="primary" type="submit" [disabled]="busy() || resetForm().invalid()">{{ busy() ? 'Updating…' : 'Reset password' }}</button>
          </form>
        } @else if (mode() === 'first-password') {
          <form class="portal-form" (submit)="setFirstPassword($event)" novalidate>
            @if (app(); as setup) {
              @if (setup.ready) {
                <p class="portal-callout">Choose a new password. Confirm it with the code that the sign-in app on your phone shows now.</p>
              } @else {
                <p class="portal-callout">You sign in with a password and a code from your phone.</p>
                <ol class="portal-steps">
                  <li>On your phone, open an app that shows six-digit sign-in codes, such as Microsoft Authenticator or Google Authenticator.</li>
                  <li>Add an account in the app and scan this code.
                    @if (qr(); as code) {
                      <svg class="portal-qr" role="img" aria-label="QR code for your sign-in app" shape-rendering="crispEdges"
                        [attr.viewBox]="'-4 -4 ' + (code.size + 8) + ' ' + (code.size + 8)"><rect x="-4" y="-4" width="100%" height="100%" fill="#fff" /><path fill="#000" [attr.d]="code.path" /></svg>
                    }
                    If you read this on that phone, <a [href]="setup.uri">open the app from here</a>. You can also type this key into the app: <code>{{ key() }}</code>
                  </li>
                  <li>Choose your password below and enter the six digits that the app shows.</li>
                </ol>
              }
            }
            <label for="new-password">New password</label>
            <input id="new-password" type="password" autocomplete="new-password" [formField]="passwordForm.password">
            <p class="field-help">Use at least 12 characters and include a number.</p>
            <label for="new-code">Six-digit code</label>
            <input id="new-code" type="text" inputmode="numeric" autocomplete="one-time-code" [formField]="passwordForm.code">
            <button class="primary" type="submit" [disabled]="busy() || !app() || passwordForm().invalid()">{{ busy() ? 'Updating…' : 'Set password' }}</button>
          </form>
        } @else {
          <div class="portal-callout" role="status">
            <h2>Signed in</h2>
            <p>{{ identity()?.email }}</p>
            <p><a href="/ui/portal">Open your engagement</a></p>
          </div>
          <portal-proposal />
          <button class="secondary" type="button" [disabled]="busy()" (click)="signOut()">Sign out</button>
        }

        @if (error(); as message) { <p class="portal-error" role="alert">{{ message }}</p> }
        @if (notice(); as message) { <p class="portal-notice" role="status">{{ message }}</p> }
        <a class="portal-return" href="/">Return to the internal workspace</a>
      </section>
    </main>
  `,
})
export class Portal {
  private readonly auth = inject(PortalAuthClient);
  readonly mode = signal<PortalMode>('login');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly identity = signal<{ email: string } | null>(null);

  /** The sign-in app while the person chooses a password. Its key is shown once, here. */
  readonly app = signal<PortalSecondStep | null>(null);
  protected readonly qr = computed(() => { const app = this.app(); return app && !app.ready ? qrCode(app.uri) : null; });
  protected readonly key = computed(() => { const app = this.app(); return app && !app.ready ? app.key.match(/.{4}/g)!.join(' ') : ''; });

  readonly loginModel = signal({ email: '', password: '', code: '' });
  readonly invitationModel = signal({ token: '' });
  readonly resetModel = signal({ token: '', password: '' });
  readonly passwordModel = signal({ password: '', code: '' });
  readonly loginForm = form(this.loginModel, (path) => { required(path.email); email(path.email); required(path.password); required(path.code); pattern(path.code, SIX_DIGITS); });
  readonly invitationForm = form(this.invitationModel, (path) => { required(path.token); minLength(path.token, 64); });
  readonly resetForm = form(this.resetModel, (path) => { required(path.token); minLength(path.token, 64); required(path.password); minLength(path.password, 12); });
  readonly passwordForm = form(this.passwordModel, (path) => { required(path.password); minLength(path.password, 12); required(path.code); pattern(path.code, SIX_DIGITS); });

  constructor() {
    this.readLink();
    if (this.mode() === 'login' && this.auth.hasSession()) void this.resume();
  }

  /** A phone may drop this page while its owner looks at the sign-in app. The one-time link is used by then, the session is not. */
  private async resume(): Promise<void> {
    this.busy.set(true);
    try {
      const identity = await firstValueFrom(this.auth.me());
      this.identity.set(identity);
      await this.enter(identity.mustChangePassword);
    } catch { /* Not signed in any more. */ } finally { this.busy.set(false); }
  }

  /** Shows the workspace link, or first the set-up of the sign-in. */
  private async enter(mustChangePassword: boolean): Promise<void> {
    this.loginModel.set({ email: '', password: '', code: '' });
    if (!mustChangePassword) { this.app.set(null); this.passwordModel.set({ password: '', code: '' }); this.mode.set('signed-in'); return; }
    this.mode.set('first-password');
    try { this.app.set(await firstValueFrom(this.auth.secondStep())); }
    catch { this.error.set('We could not prepare your sign-in app. Reload this page to try again.'); }
  }

  /** A link from an e-mail carries its code after "#". It leaves the address bar at once and is used on a click, never by itself. */
  protected readLink(): void {
    const token = /^#invitation=([0-9a-f]{64})$/.exec(location.hash)?.[1];
    if (!token || this.identity()) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    this.invitationModel.set({ token });
    this.error.set('');
    this.notice.set('');
    this.mode.set('link');
  }

  selectMode(mode: 'login' | 'invitation' | 'reset-token'): void {
    this.error.set('');
    this.notice.set('');
    this.mode.set(mode);
  }

  async completeReset(event: Event): Promise<void> {
    event.preventDefault();
    await submit(this.resetForm, { action: async () => {
      this.busy.set(true);
      this.error.set('');
      try {
        await firstValueFrom(this.auth.completePasswordReset(this.resetModel().token.trim(), this.resetModel().password));
        this.resetModel.set({ token: '', password: '' });
        this.mode.set('login');
        this.notice.set('Password updated. You can now sign in with your new password.');
      } catch {
        this.error.set('We could not reset your password. The code may be expired or already used. Request a new reset code.');
      } finally { this.busy.set(false); }
    } });
  }

  async signIn(event: Event): Promise<void> {
    event.preventDefault();
    await submit(this.loginForm, { action: async () => {
      this.busy.set(true);
      this.error.set('');
      try {
        const { email, password, code } = this.loginModel();
        await firstValueFrom(this.auth.login(email, password, digits(code)));
        const identity = await firstValueFrom(this.auth.me());
        this.identity.set(identity);
        await this.enter(identity.mustChangePassword);
      } catch {
        this.loginModel.update(model => ({ ...model, code: '' }));
        this.error.set('We could not sign you in. Check your email address and password, and enter the next code from your phone: each code works once. After several wrong codes, wait 15 minutes.');
      } finally { this.busy.set(false); }
    } });
  }

  async redeem(event: Event): Promise<void> {
    event.preventDefault();
    await submit(this.invitationForm, { action: async () => {
      this.busy.set(true);
      this.error.set('');
      try {
        await firstValueFrom(this.auth.redeemInvitation(this.invitationModel().token.trim()));
        const identity = await firstValueFrom(this.auth.me());
        this.identity.set(identity);
        this.invitationModel.set({ token: '' });
        await this.enter(true);
      } catch {
        this.error.set('This link or code is invalid, expired, already used, or not yet available. Ask your engagement team for a new one.');
      } finally { this.busy.set(false); }
    } });
  }

  async setFirstPassword(event: Event): Promise<void> {
    event.preventDefault();
    await submit(this.passwordForm, { action: async () => {
      this.busy.set(true);
      this.error.set('');
      try {
        await firstValueFrom(this.auth.setFirstPassword(this.passwordModel().password, digits(this.passwordModel().code)));
        const identity = await firstValueFrom(this.auth.me());
        this.identity.set(identity);
        await this.enter(false);
        this.notice.set('Your sign-in is ready. Next time you need your password and a code from your phone.');
      } catch (error) {
        this.passwordModel.update(model => ({ ...model, code: '' }));
        this.error.set(error instanceof HttpErrorResponse && error.status === 403
          ? 'That did not work. Enter the next code from your phone: each code works once. The password needs at least 12 characters and a number. After several wrong codes, wait 15 minutes.'
          : 'We could not finish your sign-in. Ask your engagement team for a new link and try again.');
      } finally { this.busy.set(false); }
    } });
  }

  async signOut(): Promise<void> {
    this.busy.set(true);
    try { await firstValueFrom(this.auth.logout()); } catch { /* local state still clears if the server is unavailable */ }
    this.identity.set(null);
    this.mode.set('login');
    this.busy.set(false);
  }
}
