import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { Api } from './api';
import { SessionService, type PortalEngagement } from './session';
import { contextBarStyles, serviceLabel } from './workspace-context';

/** The engagement the client portal shows and, for a contact with several, the way to another one. The server keeps the choice. */
@Component({
  selector: 'audit-portal-engagement-switch',
  imports: [FormField, MatButtonModule],
  template: `
    @if (shown(); as current) {
      <section class="context-bar" aria-label="Current engagement">
        <div class="context-summary" aria-live="polite">
          <span class="context-caption">Current engagement</span>
          <strong>{{ current.clientName }}</strong>
          <span>{{ label(current) }}</span>
        </div>
        <form class="context-actions" (submit)="open($event)">
          <label>
            <span>Switch to</span>
            <select [formField]="choice.engagementId">
              @for (item of others(); track item.id) {
                <option [value]="item.id">{{ item.clientName === current.clientName ? '' : item.clientName + ' · ' }}{{ label(item) }}</option>
              }
            </select>
          </label>
          <button matButton="outlined" type="submit" [disabled]="opening()">Open engagement</button>
          @if (failed()) { <span role="alert">The engagement could not be opened. Try again.</span> }
        </form>
      </section>
    }
  `,
  styles: contextBarStyles,
})
export class PortalEngagementSwitch {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  readonly shown = computed(() => {
    const { engagements = [], engagementId } = this.session.current() ?? {};
    return engagements.length > 1 ? engagements.find(engagement => engagement.id === engagementId) : undefined;
  });
  readonly others = computed(() => this.session.current()?.engagements?.filter(engagement => engagement.id !== this.shown()?.id) ?? []);
  readonly choice = form(linkedSignal(() => ({ engagementId: this.others()[0]?.id ?? '' })));
  readonly opening = this.session.opening;
  readonly failed = signal(false);

  label({ serviceRoute, periodStart, periodEnd }: PortalEngagement): string {
    return serviceLabel(serviceRoute ?? '') + (periodStart && periodEnd ? ` · ${periodStart} to ${periodEnd}` : '');
  }

  async open(event: Event): Promise<void> {
    event.preventDefault();
    const { engagementId } = this.choice().value();
    if (this.opening() || !engagementId) return;
    this.opening.set(true);
    this.failed.set(false);
    try {
      // The start page first: a page with unsaved work can still keep the client where they are.
      if (this.router.url.split(/[?#]/)[0] !== '/portal' && !await this.router.navigateByUrl('/portal')) return;
      await this.api.command('/api/ui/portal/session/engagement', { engagementId });
      // Whatever the answer was, the session tells which engagement the portal shows now.
      await this.session.recheck();
      this.failed.set(this.session.current()?.engagementId !== engagementId);
    } finally {
      this.opening.set(false);
    }
  }
}
