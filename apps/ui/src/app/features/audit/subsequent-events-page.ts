import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { routeGuid } from '../../core/api';
import { SubsequentEvents } from './subsequent-events';

@Component({
  selector: 'audit-subsequent-events-page',
  imports: [RouterLink, SubsequentEvents],
  template: `
    @if (engagementId(); as id) {
      <nav aria-label="Subsequent events location"><a [routerLink]="['/app/engagements', id]">Engagement overview</a></nav>
      <audit-subsequent-events [engagementId]="id" [manualOnly]="true" />
    } @else { <p role="alert">Invalid engagement identifier.</p> }
  `,
})
export class SubsequentEventsPage {
  readonly engagementId = routeGuid();
}
