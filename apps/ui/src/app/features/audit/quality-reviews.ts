import { Component, computed, inject, linkedSignal, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, date, guid, nat, nullable, obj, oneOf, text } from '../../core/decode';
import { SHARED } from '../../core/ui';
import { EqrApplicability } from './eqr-applicability';
import { PublicInterestMarker, publicInterest, publicInterestText } from './public-interest';

const decodeList = obj({
  items: arr(obj({ engagementId: guid, engagementName: text, clientId: guid, clientName: text, periodEnd: nullable(date), state: text,
    publicInterest: nullable((value, path) => ({ ...obj({ version: nat })(value, path), ...publicInterest(value, path) })),
    status: oneOf('MARKER_NEEDED', 'DECISION_NEEDED', 'REVIEW_REQUIRED', 'NOT_REQUIRED') }), 50),
  page: nat, pageSize: nat, total: nat,
});
const STATUS = { MARKER_NEEDED: 'Assess the client first', DECISION_NEEDED: 'Decision needed', REVIEW_REQUIRED: 'Review required', NOT_REQUIRED: 'Not required' };

/** The quality partner's page: which audits need a quality review, and who reviews them. */
@Component({
  selector: 'audit-quality-reviews',
  imports: [MatButtonModule, EqrApplicability, PublicInterestMarker, ...SHARED],
  template: `
    <audit-page-header title="Quality reviews" eyebrow="Review & Reporting"
      description="The quality partner decides which audits need an independent quality review and appoints the reviewer." />
    <audit-state [loading]="list.loading()" [error]="list.error()" label="quality reviews" />
    @if (list.data(); as l) {
      <section class="panel" aria-labelledby="quality-list-heading">
        <h2 id="quality-list-heading">Open audits</h2>
        <div class="table-scroll"><table><caption class="sr-only">Open audit engagements and their quality review decision</caption>
          <thead><tr><th scope="col">Client</th><th scope="col">Engagement</th><th scope="col">Period end</th><th scope="col">Client marker</th><th scope="col">Quality review</th><th scope="col"><span class="sr-only">Action</span></th></tr></thead>
          <tbody>@for (row of l.items; track row.engagementId) {
            <tr [attr.aria-current]="row.engagementId === selectedId() ? 'true' : null"><th scope="row">{{ row.clientName }}</th><td>{{ row.engagementName }}</td><td>{{ row.periodEnd ?? 'Not set' }}</td>
              <td>{{ markerText(row.publicInterest) }}</td><td>{{ statusText[row.status] }}</td>
              <td><button matButton type="button" (click)="selectedId.set(row.engagementId)">Open<span class="sr-only"> {{ row.engagementName }} for {{ row.clientName }}</span></button></td></tr>
          } @empty { <tr><td colspan="6">No open audit engagements.</td></tr> }</tbody></table></div>
        @if (l.total > l.pageSize) {
          <p>Page {{ l.page }} of {{ pages() }} · {{ l.total }} open audits</p>
          <button matButton type="button" [disabled]="l.page <= 1" (click)="page.set(l.page - 1)">Previous page</button>
          <button matButton type="button" [disabled]="l.page >= pages()" (click)="page.set(l.page + 1)">Next page</button>
        }
      </section>
    }
    @if (selected(); as row) {
      <audit-public-interest [clientId]="row.clientId" [clientName]="row.clientName" [version]="row.publicInterest?.version ?? 0" [marker]="row.publicInterest" (recorded)="markerRecorded()" />
      <audit-eqr-applicability [engagementId]="row.engagementId" (decisionRecorded)="list.reload()" />
    }
  `,
  styles: `tr[aria-current=true] > * { background: var(--mat-sys-surface-container-low); }`,
})
export class QualityReviews {
  private readonly api = inject(Api);
  protected readonly page = signal(1);
  protected readonly statusText = STATUS;
  readonly list = this.api.resource(() => `/api/ui/quality-reviews?page=${this.page()}`, decodeList, 'Quality reviews are limited to the quality partner.');
  protected readonly selectedId = signal<string | null>(null);
  /** Keep the open engagement on screen while the list refreshes behind it. */
  protected readonly selected = linkedSignal<ReturnType<typeof this.find>, ReturnType<typeof this.find>>({
    source: () => this.find(), computation: (row, previous) => row ?? (this.list.loading() ? previous?.value ?? null : null) });
  protected readonly pages = computed(() => { const l = this.list.data(); return l ? Math.max(1, Math.ceil(l.total / l.pageSize)) : 1; });
  private readonly decision = viewChild(EqrApplicability);

  private find() { return this.list.data()?.items.find(row => row.engagementId === this.selectedId()) ?? null; }
  protected markerText(marker: Parameters<typeof publicInterestText>[0]): string {
    return !marker ? 'Not assessed' : marker.publicInterest ? 'Public interest' : 'Not public interest';
  }
  protected markerRecorded(): void { this.list.reload(); this.decision()?.availability.reload(); }
}
