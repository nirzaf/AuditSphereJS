import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormField, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, guid, instant, nat, nullable, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { dohaTime, SHARED } from '../../core/ui';

const place = obj({ id: guid, engagementId: guid, version: nat, state: oneOf('OPEN', 'NOT_STARTED', 'RELEASED', 'CLOSED', 'ENDED') });
export const clientLogins = obj({
  clientId: guid, clientName: str(2000), archived: bool, sendsEmail: bool,
  engagements: arr(obj({ id: guid, serviceRoute: nullable(str(200)), periodStart: nullable(str(10)), periodEnd: nullable(str(10)), stage: oneOf('NOT_STARTED', 'OPEN', 'CLOSED') }), 200),
  contacts: arr(obj({ id: guid, name: str(400), email: str(400) }), 200),
  logins: arr(obj({
    id: guid, email: str(320), contactId: nullable(guid), contactName: nullable(str(400)), state: oneOf('ACTIVE', 'NO_PASSWORD', 'CONTACT_INACTIVE', 'ENDED'),
    addressChanged: bool, codes: oneOf('READY', 'PAUSED', 'STOPPED'), lastSignInAt: nullable(instant), linkValidUntil: nullable(instant),
    link: nullable(obj({ state: oneOf('QUEUED', 'SENDING', 'SENT', 'REFUSED', 'UNKNOWN', 'HANDED_OVER', 'WITHDRAWN'), code: nullable(str(120)), at: instant })),
    places: arr(place, 200),
  }), 200),
});
type Login = ReturnType<typeof clientLogins>['logins'][number];
type Place = Login['places'][number];
const opened = obj({ loginId: guid, link: oneOf('EMAILED', 'NEEDED', 'NONE') });
const handedOver = obj({ link: nullable(str(2000)), validUntil: nullable(instant) });

const LOGIN: Record<Login['state'], string> = {
  ACTIVE: 'Active', NO_PASSWORD: 'Sign-in not set up yet', CONTACT_INACTIVE: 'Stopped: the contact is not active', ENDED: 'Ended' };
const CODES: Record<Login['codes'], string> = {
  READY: '', PAUSED: 'Several wrong codes in a row. Someone may know the password. Signing in is possible again 15 minutes after the last one.',
  STOPPED: 'Too many wrong codes. This contact can sign in again only with a link for a new phone.' };
const PLACE: Record<Place['state'], string> = {
  OPEN: 'Open', NOT_STARTED: 'Opens when the advance is paid and the engagement is activated',
  RELEASED: 'Only the final documents, until the engagement file closes', CLOSED: 'Closed with the engagement', ENDED: 'Ended' };
const NOBODY = { contactId: '', engagementId: '' };

/** Administrators open, renew and end the logins of a client's contacts (docs/parity D-P70). */
@Component({
  selector: 'audit-client-logins',
  imports: [FormField, MatButtonModule, ...SHARED],
  styles: `
    select, textarea { display: block; width: 100%; max-width: 42rem; min-width: 0; }
    .login { display: grid; gap: .5rem; padding-block: 1rem; border-block-start: 1px solid var(--as-line, #dfe6ee); overflow-wrap: anywhere; }
    .login h3, .login p, .login ul { margin: 0; }
    .login ul { padding: 0; list-style: none; }
    .login li { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem 1rem; }
    .actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .5rem; margin-block-start: 1rem; }
    form button { justify-self: start; }
    code { overflow-wrap: anywhere; }
    .shown { margin-block: 1rem; }
  `,
  template: `
    <section class="panel" aria-labelledby="client-logins">
      <h2 id="client-logins">Client logins</h2>
      <p>Every contact signs in to the client portal with a login of their own, for their own company only. The login of the audit liaison opens by itself when an engagement is activated.</p>
      <label for="login-client">Client</label>
      <select id="login-client" #client [value]="clientId()" (change)="clientId.set(client.value)">
        <option value="">Choose a client</option>
        @for (c of clients(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
      </select>
      <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="client logins" />
      <audit-command-message [message]="message()" [failed]="failed()" />
      @if (link(); as shown) {
        <section class="shown" aria-labelledby="shown-link">
          <h3 id="shown-link">Sign-in link for {{ shown.email }}</h3>
          <p>Give it to this contact yourself, on a channel that only they read. It is shown once, works once and is valid until {{ shown.validUntil | dohaTime }}.</p>
          <p><code>{{ shown.link }}</code></p>
          <button matButton="outlined" type="button" (click)="link.set(null)">Hide link</button>
        </section>
      }
      @if (state.data(); as d) {
        @for (login of d.logins; track login.id) {
          <article class="login" [attr.aria-labelledby]="'login-' + login.id">
            <h3 [id]="'login-' + login.id">{{ login.contactName ?? login.email }}</h3>
            <p>{{ login.email }} · {{ loginText[login.state] }} · Last sign-in {{ login.lastSignInAt ? (login.lastSignInAt | dohaTime) : 'never' }}</p>
            @if (login.addressChanged && login.state !== 'ENDED') { <p>The contact has another e-mail address now. End this login and open a new one.</p> }
            @if (login.state !== 'ENDED' && login.codes !== 'READY') { <p>{{ codesText[login.codes] }}</p> }
            @if (login.state !== 'ENDED' && linkText(login); as text) { <p>{{ text }}@if (login.linkValidUntil) { {{ ' Valid until ' }}{{ login.linkValidUntil | dohaTime }}. }</p> }
            <ul [attr.aria-label]="'Engagements of ' + login.email">
              @for (p of login.places; track p.id) {
                <li>{{ engagement(p.engagementId) }} · {{ placeText[p.state] }}
                  @if (login.state !== 'ENDED' && (p.state === 'OPEN' || p.state === 'NOT_STARTED')) {
                    <button matButton type="button" [disabled]="busy()" (click)="startEnding(login, p)" [attr.aria-label]="'End ' + engagement(p.engagementId) + ' for ' + login.email">End this engagement</button>
                  }
                </li>
              }
            </ul>
            @if (login.state !== 'ENDED') {
              <div class="actions">
                @if (!d.archived && login.contactId && login.state !== 'CONTACT_INACTIVE' && !login.addressChanged) {
                  <button matButton="outlined" type="button" [disabled]="busy() || !canSignIn(login)" (click)="sendLink(login)" [attr.aria-label]="(d.sendsEmail ? 'E-mail a new sign-in link to ' : 'Show a new sign-in link for ') + login.email">
                    {{ d.sendsEmail ? 'E-mail a new sign-in link' : 'Show a new sign-in link' }}</button>
                  <button matButton="outlined" type="button" [disabled]="busy() || !canSignIn(login)" (click)="ending.set(null); newPhone.set(login)" [attr.aria-label]="'New phone for ' + login.email">Lost or new phone</button>
                }
                <button matButton="outlined" type="button" [disabled]="busy()" (click)="startEnding(login, null)" [attr.aria-label]="'End the login ' + login.email">End login</button>
              </div>
            }
            @if (newPhone()?.id === login.id) {
              <form (submit)="$event.preventDefault(); sendLink(login, true)">
                <p>The contact is signed out everywhere, and the codes of the earlier phone stop working. {{ d.sendsEmail ? 'A new link goes out by e-mail. With it' : 'You get a new link to hand over. With it' }} they set up the app again and choose a new password.
                  First make sure that the request comes from them, for example by calling a number you already know.</p>
                <div class="actions">
                  <button matButton="filled" type="submit" [disabled]="busy()">{{ d.sendsEmail ? 'E-mail a link for a new phone' : 'Show a link for a new phone' }}</button>
                  <button matButton type="button" [disabled]="busy()" (click)="newPhone.set(null)">Keep the phone</button>
                </div>
              </form>
            }
            @if (ending(); as e) {
              @if (e.login.id === login.id) {
                <form (submit)="$event.preventDefault(); end()">
                  <p>{{ e.place ? 'End ' + engagement(e.place.engagementId) + ' for this contact. Their other engagements stay open.' : 'End this login. The contact is signed out now and cannot sign in again.' }}
                    Requests shared with them must be shared again if you open it later.</p>
                  <label for="ending-reason">Reason</label>
                  <textarea id="ending-reason" rows="2" [formField]="endingForm.reason"></textarea>
                  <div class="actions">
                    <button matButton="filled" type="submit" [disabled]="busy() || endingForm().invalid()">{{ e.place ? 'End this engagement' : 'End login' }}</button>
                    <button matButton type="button" [disabled]="busy()" (click)="ending.set(null)">Keep it</button>
                  </div>
                </form>
              }
            }
          </article>
        } @empty { <p>No contact of {{ d.clientName }} has a login yet.</p> }
        @if (d.archived) { <p>This client is archived. No login can be opened.</p> }
        @else if (!available().length || !d.contacts.length) {
          <p>{{ d.contacts.length ? 'This client has no engagement that takes client logins.' : 'This client has no active contact. Add one on the client page first.' }}</p>
        } @else {
          <form aria-labelledby="open-login" (submit)="$event.preventDefault(); open()">
            <h3 id="open-login">Open a login or one more engagement</h3>
            <label for="login-contact">Contact</label>
            <select id="login-contact" [formField]="fields.contactId">
              <option value="">Choose a contact</option>
              @for (c of d.contacts; track c.id) { <option [value]="c.id">{{ c.name }} · {{ c.email }}</option> }
            </select>
            <label for="login-engagement">Engagement</label>
            <select id="login-engagement" [formField]="fields.engagementId">
              <option value="">Choose an engagement</option>
              @for (e of available(); track e.id) { <option [value]="e.id">{{ engagement(e.id) }}{{ e.stage === 'NOT_STARTED' ? ' (not activated yet)' : '' }}</option> }
            </select>
            <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid()">Open login</button>
          </form>
        }
      }
    </section>
  `,
})
export class ClientLogins {
  readonly clients = input.required<readonly { id: string; name: string }[]>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly loginText = LOGIN;
  protected readonly placeText = PLACE;
  protected readonly codesText = CODES;
  protected readonly clientId = signal('');
  protected readonly state = this.api.resource(() => this.clientId() && `/api/ui/administration/client-logins/${this.clientId()}`, clientLogins,
    'Only a firm-wide administrator manages client logins.');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly link = signal<{ email: string; link: string; validUntil: string } | null>(null);
  /** The login whose phone is lost, while the administrator confirms it. */
  protected readonly newPhone = signal<Login | null>(null);
  protected readonly ending = signal<{ login: Login; place: Place | null } | null>(null);
  private readonly model = signal(NOBODY);
  protected readonly fields = form(this.model, p => { required(p.contactId); required(p.engagementId); disabled(p, () => this.busy()); });
  private readonly endingModel = signal({ reason: '' });
  protected readonly endingForm = form(this.endingModel, p => { required(p.reason); minLength(p.reason, 5); maxLength(p.reason, 500); disabled(p, () => this.busy()); });
  protected readonly available = computed(() => this.state.data()?.engagements.filter(e => e.stage !== 'CLOSED') ?? []);
  private readonly scope = computed(() => JSON.stringify([this.session.staffScopeKey(), this.clientId()]));

  constructor() {
    // Nothing of one client, above all no sign-in link, stays on the page of the next one.
    effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); this.link.set(null); this.ending.set(null); this.newPhone.set(null); this.model.set(NOBODY); }); });
  }

  protected engagement(id: string): string {
    const e = this.state.data()?.engagements.find(row => row.id === id);
    if (!e) return 'Engagement ' + id.slice(0, 8);
    return `${(e.serviceRoute ?? 'Engagement').replace(/([a-z])([A-Z])/g, '$1 $2')} · ${e.periodStart && e.periodEnd ? `${e.periodStart} to ${e.periodEnd}` : 'no period yet'}`;
  }
  protected canSignIn(login: Login): boolean { return login.places.some(p => p.state === 'OPEN' || p.state === 'RELEASED'); }
  protected linkText(login: Login): string {
    // A link that was used or has expired is no news any more.
    if (!login.linkValidUntil && (login.link?.state === 'SENT' || login.link?.state === 'HANDED_OVER')) return '';
    switch (login.link?.state) {
      case 'QUEUED': case 'SENDING': return `A sign-in link waits to go out by e-mail (requested ${dohaTime(login.link.at)}).`;
      case 'SENT': return 'The mail service accepted the last sign-in link.';
      case 'REFUSED': return `The last sign-in link was not sent (${login.link.code}).`;
      case 'UNKNOWN': return 'It is not known whether the last sign-in link arrived. Ask the contact, or send a new one.';
      case 'HANDED_OVER': return 'The last sign-in link was shown here to hand over.';
      default: return '';
    }
  }

  protected open(): Promise<void> {
    if (this.fields().invalid()) return Promise.resolve();
    return this.send('places', this.model(), value => {
      this.model.set(NOBODY);
      const outcome = opened(value, 'login').link;
      return outcome === 'EMAILED' ? 'The login is open. Their sign-in link goes out by e-mail.'
        : outcome === 'NEEDED' ? 'The login is open. This firm sends no e-mail from here, so show a sign-in link and hand it over.' : 'Saved.';
    });
  }
  protected sendLink(login: Login, newPhone = false): Promise<void> {
    return this.send('links', { loginId: login.id, newPhone }, value => {
      const { link, validUntil } = handedOver(value, 'link');
      if (!link || !validUntil) return 'A new sign-in link goes out by e-mail. Earlier links stop working.';
      this.link.set({ email: login.email, link, validUntil });
      return 'Earlier links no longer work.';
    });
  }
  protected startEnding(login: Login, p: Place | null): void { this.newPhone.set(null); this.endingModel.set({ reason: '' }); this.ending.set({ login, place: p }); }
  protected end(): Promise<void> {
    const e = this.ending();
    if (!e || this.endingForm().invalid()) return Promise.resolve();
    return this.send('end', { loginId: e.login.id, place: e.place && { id: e.place.id, version: e.place.version }, reason: this.endingModel().reason.trim() },
      () => e.place ? 'The engagement has ended for this contact.' : 'The login has ended.');
  }

  private async send(path: string, body: object, done: (value: unknown) => string): Promise<void> {
    if (this.busy()) return;
    const scope = this.scope();
    this.busy.set(true); this.message.set(''); this.link.set(null);
    const result = await this.api.command<unknown>(`/api/ui/administration/client-logins/${this.clientId()}/${path}`, body);
    if (this.scope() !== scope) return;
    this.busy.set(false); this.ending.set(null); this.newPhone.set(null); this.failed.set(!result.ok);
    try { this.message.set(result.ok ? done(result.value) : result.message); }
    catch { this.failed.set(true); this.message.set('It is not known whether the change was saved. The list below shows what was recorded.'); }
    // Also after an unknown outcome the reloaded list shows what was recorded.
    this.state.reload();
  }
}
