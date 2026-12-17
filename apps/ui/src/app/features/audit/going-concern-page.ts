import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { routeGuid } from '../../core/api';
import { GoingConcern } from './going-concern';

@Component({
  selector: 'audit-going-concern-page',
  imports: [RouterLink, GoingConcern],
  template: `
    @if (engagementId(); as id) {
      <nav aria-label="Going concern location"><a [routerLink]="['/app/engagements', id, 'audit-plan']">Audit plan</a></nav>
      <audit-going-concern [engagementId]="id" [reviewedManualEvidenceOnly]="true" />
    } @else { <p role="alert">Invalid engagement identifier.</p> }
  `,
})
export class GoingConcernPage {
  readonly engagementId = routeGuid();
}
