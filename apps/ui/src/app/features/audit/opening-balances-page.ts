import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { routeGuid } from '../../core/api';
import { OpeningBalancesPanel } from './opening-balances';

@Component({
  selector: 'audit-opening-balances-page',
  imports: [RouterLink, OpeningBalancesPanel],
  template: `
    @if (engagementId(); as id) {
      <nav aria-label="Opening-balance location"><a [routerLink]="['/app/engagements', id]">Engagement overview</a></nav>
      <audit-opening-balances [engagementId]="id" [manualOnly]="true" />
    } @else { <p role="alert">Invalid engagement identifier.</p> }
  `,
})
export class OpeningBalancesPage {
  readonly engagementId = routeGuid();
}
