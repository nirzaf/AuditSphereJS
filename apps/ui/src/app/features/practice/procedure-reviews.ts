import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { arr, guid, instant, nat, obj, str } from '../../core/decode';
import { SHARED } from '../../core/ui';

const shape = obj({ page: nat, pageSize: nat, totalCount: nat, items: arr(obj({ engagementId: guid, engagementName: str(500), clientName: str(500),
  procedureCode: str(32), title: str(500), revision: nat, submittedBy: str(500), submittedAt: instant }), 25) });

/** Submitted working papers over all engagements that wait for this reviewer. */
@Component({
  selector: 'audit-procedure-reviews',
  imports: [DatePipe, MatButtonModule, RouterLink, ...SHARED],
  template: `
    @if (state.error()) { <p role="alert">The working papers waiting for your review could not be loaded. <button matButton type="button" (click)="state.reload()">Retry</button></p> }
    @if (state.data(); as s) {
      @if (s.totalCount) {
        <section class="panel" aria-labelledby="procedure-reviews-heading">
          <h2 id="procedure-reviews-heading">Working papers waiting for your review ({{ s.totalCount }})</h2>
          <ul>
            @for (row of s.items; track row.engagementId + row.procedureCode) {
              <li><a [routerLink]="['/app/engagements', row.engagementId, 'audit-plan']" [queryParams]="{ workprogram: 'open' }">{{ row.procedureCode }} {{ row.title }}</a>
                · {{ row.clientName }} · version {{ row.revision }} by {{ row.submittedBy }}, <time [attr.datetime]="row.submittedAt">{{ row.submittedAt | date: 'mediumDate' }}</time></li>
            } @empty { <li>This page is empty now. Go back to the first page.</li> }
          </ul>
          @if (pages() > 1) {
            <p>Page {{ s.page }} of {{ pages() }}
              <button matButton type="button" [disabled]="s.page <= 1 || state.loading()" (click)="page.set(s.page - 1)">Previous page</button>
              <button matButton type="button" [disabled]="s.page >= pages() || state.loading()" (click)="page.set(s.page + 1)">Next page</button></p>
          }
        </section>
      }
    }`,
})
export class ProcedureReviews {
  readonly page = signal(1);
  readonly state = inject(Api).resource(() => `/api/ui/work/procedure-reviews?page=${this.page()}`, shape);
  readonly pages = computed(() => { const s = this.state.data(); return s ? Math.max(1, Math.ceil(s.totalCount / s.pageSize)) : 1; });
}
