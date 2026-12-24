import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormField, disabled, form, maxLength, minLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { arr, bool, guid, instant, nat, nullable, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { codeLabel, dohaTime, SHARED } from '../../core/ui';

const right = obj({ scope: oneOf('FIRM', 'CLIENT', 'ENGAGEMENT'), id: nullable(guid), name: nullable(str(2000)), closed: bool, team: nullable(str(100)),
  capabilities: arr(str(200), 500), from: nullable(instant), until: nullable(instant) });
export const accessReview = obj({
  quarter: str(7), dueOn: str(10), missed: arr(str(7), 8),
  people: arr(obj({ kind: oneOf('STAFF', 'CLIENT'), id: guid, name: str(400), email: str(320), role: nullable(str(100)), active: bool, own: bool,
    shown: arr(right, 5000), rights: str(64), confirmed: nullable(obj({ by: str(400), at: instant })) }), 4000),
  completed: arr(obj({ quarter: str(7), staff: nat, clientLogins: nat, microsoftCheck: str(1000), by: str(400), at: instant }), 20),
});
type Person = ReturnType<typeof accessReview>['people'][number];
type Right = Person['shown'][number];

const REVIEW = '/api/ui/administration/access-review';
const ONLY = 'Only a firm-wide administrator reviews access rights.';
/** `2027-Q1` as people say it. */
export const quarterName = (quarter: string) => `quarter ${quarter.slice(6)} of ${quarter.slice(0, 4)}`;
const day = (iso: string) => dohaTime(iso + 'T00:00:00.000Z').slice(0, 11);

/** One line on the Administration page: how far this quarter's review is. */
@Component({
  selector: 'audit-access-review-notice',
  imports: [MatButtonModule, RouterLink, ...SHARED],
  template: `
    <section class="panel" aria-labelledby="access-review-notice">
      <h2 id="access-review-notice">Quarterly access review</h2>
      <audit-state [loading]="state.loading()" [error]="state.error()" label="access review" />
      @if (state.data(); as d) {
        <p>{{ text() }}</p>
        @if (d.missed.length) { <p>Not completed: {{ missed() }}.</p> }
      }
      <a matButton="outlined" routerLink="/app/administration/access-review">Review access rights</a>
    </section>
  `,
})
export class AccessReviewNotice {
  protected readonly state = inject(Api).resource(() => REVIEW, accessReview, ONLY);
  protected readonly missed = computed(() => this.state.data()?.missed.map(quarterName).join(', ') ?? '');
  protected readonly text = computed(() => {
    const d = this.state.data();
    if (!d) return '';
    const name = quarterName(d.quarter), done = d.completed.find(review => review.quarter === d.quarter);
    if (done) return `The rights for ${name} were reviewed on ${dohaTime(done.at)}.`;
    return `${d.people.filter(person => person.confirmed).length} of ${d.people.length} people confirmed for ${name}. Due on ${day(d.dueOn)}.`;
  });
}

/** An administrator checks the rights of every person once a quarter (R23-D08, docs/parity D-P73). */
@Component({
  selector: 'audit-access-review',
  imports: [FormField, MatButtonModule, RouterLink, ...SHARED],
  styles: `
    textarea { display: block; width: 100%; max-width: 42rem; min-width: 0; }
    .person { display: grid; gap: .5rem; padding-block: 1rem; border-block-start: 1px solid var(--as-line, #dfe6ee); overflow-wrap: anywhere; }
    .person h3, .person p, .person ul { margin: 0; }
    .person ul { padding-inline-start: 1.25rem; }
    .person button, form button { justify-self: start; }
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .5rem; }
  `,
  template: `
    <audit-page-header title="Quarterly access review" eyebrow="Firm administration"
      description="Once every quarter an administrator checks which rights each staff member and each client contact has." />
    <p><button matButton="outlined" type="button" (click)="state.reload()">Refresh rights</button></p>
    <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="access review" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (state.data(); as d) {
      <section class="panel" aria-labelledby="review-quarter">
        <h2 id="review-quarter">Review of {{ name(d.quarter) }}</h2>
        @if (done(); as review) {
          <p>Completed by {{ review.by }} on {{ review.at | dohaTime }}: {{ review.staff }} staff and {{ review.clientLogins }} client contacts. The next review opens with the next quarter.</p>
        } @else {
          <p role="status">{{ d.people.length - open().length }} of {{ d.people.length }} people confirmed. Due on {{ due() }}.</p>
          <p>Take away every right that is not needed any more before you confirm the rest: firm and client rights in <a routerLink="/app/administration/users">Users & Access</a>,
            engagement rights in the team of the engagement, and client logins in Users & Access. A confirmation lasts for the quarter unless the person is given another right.</p>
        }
        @if (d.missed.length) { <p>Not completed: {{ missed() }}. A past quarter cannot be reviewed any more.</p> }
      </section>
      @for (group of groups(); track group.kind) {
        <section class="panel" [attr.aria-labelledby]="'review-' + group.kind">
          <h2 [id]="'review-' + group.kind">{{ group.title }}</h2>
          @for (p of group.people; track p.id) {
            <article class="person" [attr.aria-labelledby]="'person-' + p.id">
              <h3 [id]="'person-' + p.id">{{ p.name }}</h3>
              <p>{{ p.email }}@if (p.role) { {{ ' · ' }}{{ p.role | codeLabel }} }@if (!p.active) { {{ ' · Disabled account. These rights return if it is enabled again.' }} }</p>
              <ul [attr.aria-label]="'Rights of ' + p.name">
                @for (r of p.shown; track $index) {
                  <li>
                    @if (r.capabilities.length > 8) {
                      <details><summary>{{ place(r) }}: {{ r.capabilities.length }} rights{{ period(r) }}</summary>{{ rights(r) }}</details>
                    } @else { {{ p.kind === 'CLIENT' ? place(r) : place(r) + ': ' + rights(r) + period(r) }} }
                  </li>
                }
              </ul>
              @if (p.confirmed; as c) { <p>Confirmed by {{ c.by }} on {{ c.at | dohaTime }}.</p> }
              @else if (!done()) {
                @if (p.own) { <p>Another administrator must confirm your rights.</p> }
                @else { <button matButton="outlined" type="button" [disabled]="busy()" (click)="confirm(p)" [attr.aria-label]="'Confirm the rights of ' + p.name">These rights are right</button> }
              }
            </article>
          } @empty { <p>{{ group.none }}</p> }
        </section>
      }
      @if (!done()) {
        <section class="panel" aria-labelledby="review-complete">
          <h2 id="review-complete">Complete the review</h2>
          @if (open().length) { <p>{{ open().length === 1 ? 'One person is' : open().length + ' people are' }} not confirmed yet.</p> }
          @else {
            <form (submit)="$event.preventDefault(); complete()">
              <p>AuditSphere does not see rights that were given directly in Microsoft 365. Check the document sites there too: only administrators have full control, and staff have no direct rights.</p>
              <label for="microsoft-check">Who checked the rights in Microsoft 365, and what was found?</label>
              <textarea id="microsoft-check" rows="3" [formField]="fields.microsoftCheck"></textarea>
              <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid()">Complete the review</button>
            </form>
          }
        </section>
      }
      <section class="panel" aria-labelledby="review-history">
        <h2 id="review-history">Completed reviews</h2>
        <ul>
          @for (review of d.completed; track review.quarter) {
            <li>{{ capital(name(review.quarter)) }}: {{ review.at | dohaTime }}, {{ review.by }}. {{ review.staff }} staff, {{ review.clientLogins }} client contacts. Microsoft 365: {{ review.microsoftCheck }}</li>
          } @empty { <li>None yet.</li> }
        </ul>
      </section>
    }
  `,
})
export class AccessReview {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly state = this.api.resource(() => REVIEW, accessReview, ONLY);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  private readonly model = signal({ microsoftCheck: '' });
  protected readonly fields = form(this.model, p => { required(p.microsoftCheck); minLength(p.microsoftCheck, 5); maxLength(p.microsoftCheck, 1000); disabled(p, () => this.busy()); });
  protected readonly name = quarterName;
  protected readonly due = computed(() => day(this.state.data()?.dueOn ?? ''));
  protected readonly missed = computed(() => this.state.data()?.missed.map(quarterName).join(', ') ?? '');
  protected readonly done = computed(() => { const d = this.state.data(); return d?.completed.find(review => review.quarter === d.quarter); });
  /** Whoever still needs a look comes first. */
  protected readonly open = computed(() => this.state.data()?.people.filter(person => !person.confirmed) ?? []);
  protected readonly groups = computed(() => {
    const people = [...this.open(), ...this.state.data()?.people.filter(person => person.confirmed) ?? []];
    return [
      { kind: 'STAFF', title: 'Staff', none: 'No staff member has a right.', people: people.filter(person => person.kind === 'STAFF') },
      { kind: 'CLIENT', title: 'Client contacts', none: 'No client contact has a login.', people: people.filter(person => person.kind === 'CLIENT') },
    ];
  });
  private readonly scope = computed(() => this.session.staffScopeKey());

  constructor() {
    effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); this.model.set({ microsoftCheck: '' }); }); });
  }

  protected capital(text: string): string { return text[0]!.toUpperCase() + text.slice(1); }
  protected place(r: Right): string {
    const place = r.scope === 'FIRM' ? 'The whole firm' : `${r.scope === 'CLIENT' ? 'Client' : 'Engagement'} ${r.name ?? r.id!.slice(0, 8)}${r.closed ? ' (closed, read only)' : ''}`;
    return r.team ? `${place}, in the team as ${codeLabel(r.team)}` : place;
  }
  protected rights(r: Right): string { return r.capabilities.length ? r.capabilities.map(codeLabel).join(', ') : 'member of the team without any right'; }
  protected period(r: Right): string { return `${r.from ? `, from ${dohaTime(r.from)}` : ''}${r.until ? `, until ${dohaTime(r.until)}` : ''}`; }

  protected confirm(person: Person): Promise<void> {
    return this.send('confirm', { kind: person.kind, id: person.id, rights: person.rights }, `The rights of ${person.name} are confirmed.`);
  }
  protected complete(): Promise<void> {
    if (this.fields().invalid()) return Promise.resolve();
    return this.send('complete', { microsoftCheck: this.model().microsoftCheck.trim() }, 'The review of this quarter is complete.');
  }
  private async send(path: string, body: object, done: string): Promise<void> {
    if (this.busy()) return;
    const scope = this.scope();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command<unknown>(`${REVIEW}/${path}`, body);
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!result.ok); this.message.set(result.ok ? done : result.message);
    // Also after an unknown outcome the reloaded list shows what was recorded.
    this.state.reload();
  }
}
