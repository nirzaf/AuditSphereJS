import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { guidPattern } from '../../core/contracts';
import { AccountingCharts } from './charts';

@Component({
  imports: [AccountingCharts],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Independent client dimension review</h2>
    @if (clientId(); as id) {
      <audit-accounting-charts [clientId]="id" [reviewOnly]="true" />
    } @else {
      <p role="alert">Invalid client reference.</p>
    }
  `,
})
export class DimensionReviewRoute {
  private readonly parameters = toSignal(inject(ActivatedRoute).paramMap);
  protected readonly clientId = computed(() => {
    const id = this.parameters()?.get('clientId')?.toLowerCase();
    return id && guidPattern.test(id) ? id : null;
  });
}
