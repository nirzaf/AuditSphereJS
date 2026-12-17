import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { routeGuid } from '../../core/api';
import { FieldworkInvestigations } from './fieldwork-investigations';

@Component({
  selector: 'audit-native-investigations-page',
  imports: [RouterLink, FieldworkInvestigations],
  template: `
    @if (engagementId(); as id) {
      <nav aria-label="Investigation location"><a [routerLink]="['/app/engagements', id, 'audit-plan']">Audit plan</a></nav>
      <h1>Scoped investigation suggestions</h1>
      <audit-fieldwork-investigations [engagementId]="id" [nativeOnly]="true" />
    } @else { <p role="alert">Invalid engagement identifier.</p> }
  `,
})
export class NativeInvestigationsPage {
  readonly engagementId = routeGuid();
}
