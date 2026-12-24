import { Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormField, disabled, form } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, routeGuid } from '../../core/api';
import { arr, bool, guid, nullable, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

const choice = obj({
  engagementId: guid, clientId: guid, clientName: str(2000), serviceRoute: str(200), periodStart: str(100), periodEnd: str(100),
  canOpenClient: bool, partner: nullable(str(400)),
  candidates: arr(obj({ userId: guid, name: str(400), problem: nullable(oneOf('OTHER_PLACE', 'SEPARATE_TEAM', 'CERTIFICATION')) }), 100),
});
const NOBODY = { userId: '', reviewed: false };
/** The staffing command answers only a code. */
const REFUSED: Record<string, string> = {
  'scope.denied': 'You can no longer choose this Engagement Partner. Another person may have chosen one.',
  'staffing.certification': 'This partner has no verified certification.',
  'staffing.independence': 'This partner works, or worked, on a service to this client that needs a separate team.',
  'staffing.conflict': 'This partner or this engagement changed. Review the list and choose again.',
};

/** A new engagement has no team: another partner, or whoever prepares the client, chooses who leads it (docs/parity D-P5). */
@Component({
  selector: 'audit-engagement-partner',
  imports: [FormField, MatButtonModule, RouterLink, ...SHARED],
  styles: `
    section { margin-block: 1.5rem; }
    dl { display: grid; grid-template-columns: minmax(7rem, auto) 1fr; gap: .5rem 1rem; }
    dt { font-weight: 600; } dd { margin: 0; overflow-wrap: anywhere; }
    /* A select is as wide as its longest option, so the column must be allowed to shrink on a phone. */
    form { display: grid; grid-template-columns: minmax(0, 36rem); gap: .5rem; }
    .check { display: flex; align-items: flex-start; gap: .5rem; margin-block: .5rem; }
    button { justify-self: start; }
  `,
  template: `
    <audit-page-header title="Engagement Partner" eyebrow="New engagement"
      description="Every engagement is led by an Engagement Partner, who adds the rest of its team. Nobody can choose themself." />
    <audit-state [loading]="state.loading() || busy()" label="Engagement Partner" />
    @if (state.error()) {
      <section role="alert">
        <h2>There is nothing to choose here</h2>
        <p>{{ state.error() }}</p>
        <p>You need a commercial right for this client, and the engagement must not have an approver yet. After that its Engagement Partner manages the team.</p>
        <button matButton type="button" (click)="state.reload()">Check again</button>
      </section>
    }
    @if (state.data(); as c) {
      <section aria-labelledby="partner-engagement">
        <h2 id="partner-engagement">{{ c.clientName }}</h2>
        <dl>
          <dt>Service</dt><dd>{{ c.serviceRoute | codeLabel }}</dd>
          <dt>Period</dt><dd>{{ c.periodStart }} to {{ c.periodEnd }}</dd>
        </dl>
        @if (c.canOpenClient) { <a [routerLink]="['/app/clients', c.clientId]">Client profile</a> }
      </section>
      @if (c.partner) {
        <section>
          <h2 #result tabindex="-1">{{ c.partner }} is the Engagement Partner</h2>
          <p>They can now open this engagement and add the rest of its team. Nobody else can open it until they do.</p>
        </section>
      } @else {
        <section aria-labelledby="partner-choice">
          <h2 id="partner-choice">Choose the Engagement Partner</h2>
          @if (c.candidates.length) {
            <form (submit)="$event.preventDefault(); choose()">
              <label for="engagement-partner">Partner</label>
              <select id="engagement-partner" [formField]="fields.userId">
                <option value="">Choose a partner</option>
                @for (person of c.candidates; track person.userId) {
                  <option [value]="person.userId" [disabled]="person.problem !== null">{{ person.name }}{{ reason(person.problem) }}</option>
                }
              </select>
              <label class="check" for="partner-reviewed"><input id="partner-reviewed" type="checkbox" [formField]="fields.reviewed" />
                <span>I reviewed the role and its access: this person opens the engagement, adds its team and approves its work.</span></label>
              <button matButton="filled" type="submit" [disabled]="!ready()">Choose Engagement Partner</button>
            </form>
            @if (unverified()) { <p>A partner with firm-wide rights records a certification under Resources. An administrator then verifies it there.</p> }
          } @else { <p>No other partner has access to AuditSphere. An administrator adds staff and their rights.</p> }
          <p>If you should lead this engagement yourself, send the address of this page to another partner with firm-wide commercial rights.</p>
        </section>
        @if (message()) { <p role="alert">{{ message() }}</p> }
      }
    }`,
})
export class EngagementPartner {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly id = routeGuid();
  protected readonly state = this.api.resource(() => this.id() && `/api/ui/engagements/${this.id()}/partner`, choice,
    'The choice of an Engagement Partner is not open to you for this engagement.');
  private readonly model = signal(NOBODY);
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly fields = form(this.model, p => { disabled(p, () => this.busy()); });
  private readonly person = computed(() => this.state.data()?.candidates.find(p => p.userId === this.model().userId && p.problem === null));
  protected readonly ready = computed(() => !this.busy() && !!this.person() && this.model().reviewed);
  protected readonly unverified = computed(() => this.state.data()?.candidates.some(p => p.problem === 'CERTIFICATION'));
  private readonly scope = computed(() => JSON.stringify([this.session.staffScopeKey(), this.id()]));
  private readonly result = viewChild<ElementRef<HTMLElement>>('result');
  private readonly chosen = signal(false);

  constructor() {
    effect(() => {
      this.scope();
      untracked(() => { this.model.set(NOBODY); this.busy.set(false); this.message.set(''); this.chosen.set(false); });
    });
    // The review is about one person: another choice needs its own.
    const userId = computed(() => this.model().userId);
    effect(() => { userId(); untracked(() => this.model.update(m => ({ ...m, reviewed: false }))); });
    // The form the person used is gone once the choice is made, so the outcome takes the focus.
    effect(() => { if (this.chosen()) this.result()?.nativeElement.focus(); });
  }

  protected reason(problem: 'OTHER_PLACE' | 'SEPARATE_TEAM' | 'CERTIFICATION' | null): string {
    return problem === 'OTHER_PLACE' ? ' (already on this team in another role)' : problem === 'SEPARATE_TEAM' ? ' (works on a service that needs a separate team)'
      : problem === 'CERTIFICATION' ? ' (no verified certification)' : '';
  }

  protected async choose(): Promise<void> {
    const person = this.person(), scope = this.scope();
    if (!person || !this.ready()) return;
    this.busy.set(true); this.message.set('');
    const result = await this.api.command(`/api/ui/engagements/${this.id()}/staffing`, { userId: person.userId, level: 'ENGAGEMENT_PARTNER', reviewedClientSiteAccess: true });
    if (this.scope() !== scope) return;
    this.busy.set(false); this.model.set(NOBODY);
    this.chosen.set(result.ok);
    if (!result.ok) this.message.set(REFUSED[result.code] ?? result.message);
    // Also after an unknown outcome the reloaded page shows whether the choice was recorded.
    this.state.reload();
  }
}
