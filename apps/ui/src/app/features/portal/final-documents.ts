import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, date, guid, instant, nullable, obj, sha256, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { dohaTime, SHARED } from '../../core/ui';
import { serviceLabel } from '../../core/workspace-context';

const finalDocuments = obj({ bundles: arr(obj({ id: guid, sha256, manifestSha256: sha256, releasedAt: instant, acknowledgedAt: nullable(instant),
  engagement: obj({ id: guid, clientName: str(2000), serviceRoute: nullable(str(200)), periodStart: nullable(date), periodEnd: nullable(date) }) }), 1000) });
type Bundle = ReturnType<typeof finalDocuments>['bundles'][number];

/** The released final documents of every engagement of the client whose file is still open. */
@Component({
  selector: 'audit-portal-final-documents',
  imports: [MatButtonModule, ...SHARED],
  template: `
    <audit-state [error]="released.error()" label="your final documents" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (released.data()?.bundles; as bundles) {
      @if (bundles.length) {
        <section class="panel" aria-labelledby="final-documents">
          <h2 id="final-documents">Final documents</h2>
          <p>Keep a copy. You can download them here until the audit team closes the engagement file.</p>
          @for (bundle of bundles; track bundle.id) {
            <article [attr.aria-label]="name(bundle)">
              <h3>{{ name(bundle) }}</h3>
              <p>Released {{ dohaTime(bundle.releasedAt) }}. One ZIP file with the signed auditor's report and statements as a PDF, and the records that belong to it.</p>
              <p><a matButton="filled" [href]="'/api/deliverable-bundles/' + bundle.id + '/download'" [attr.aria-label]="'Download the final documents of ' + name(bundle)">Download final documents</a></p>
              @if (bundle.acknowledgedAt) {
                <p>You confirmed the receipt on {{ dohaTime(bundle.acknowledgedAt) }}.</p>
              } @else {
                <button matButton="outlined" type="button" [disabled]="busy()" [attr.aria-label]="'Confirm that you received the final documents of ' + name(bundle)" (click)="confirm(bundle)">I received these documents</button>
              }
              <p class="fingerprint">SHA-256 of the ZIP file: {{ bundle.sha256 }}</p>
            </article>
          }
        </section>
      }
    }
  `,
  styles: `article + article { margin-block-start: 1.5rem; } .fingerprint { overflow-wrap: anywhere; font-size: .875rem; }`,
})
export class PortalFinalDocuments {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly dohaTime = dohaTime;
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly message = signal('');
  private readonly scope = computed(() => {
    const actor = this.session.current();
    return actor?.staff === false && !this.session.opening() ? JSON.stringify([actor.userId, actor.generation, this.session.invalidation()]) : null;
  });
  protected readonly released = this.api.resource(() => this.scope() ? '/api/ui/portal/bundles' : null, finalDocuments);

  protected name({ engagement: { clientName, serviceRoute, periodStart, periodEnd } }: Bundle): string {
    return [clientName, serviceLabel(serviceRoute ?? ''), periodStart && periodEnd ? `${periodStart} to ${periodEnd}` : ''].filter(Boolean).join(' · ');
  }

  protected async confirm(bundle: Bundle): Promise<void> {
    if (this.busy()) return;
    const scope = this.scope();
    this.busy.set(true);
    this.message.set('');
    try {
      const result = await this.api.command(`/api/ui/portal/bundles/${bundle.id}/acknowledge`,
        { contentSha256: bundle.sha256, manifestSha256: bundle.manifestSha256, received: true });
      if (scope !== this.scope()) return;
      this.failed.set(!result.ok);
      this.message.set(result.ok ? 'Thank you. Your confirmation is recorded.' : result.message);
      if (result.ok || result.unknown) this.released.reload();
    } finally {
      this.busy.set(false);
    }
  }
}
