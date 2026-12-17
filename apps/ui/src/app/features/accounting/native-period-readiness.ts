import { Component, inject, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, guid, obj, oneOf, str } from '../../core/decode';

const setupShape = obj({ periodId: guid, canRead: bool });
export type NativePeriodReadinessSetup = { periodId: string; canRead: true };
export function nativePeriodReadinessSetup(value: unknown): NativePeriodReadinessSetup {
  const setup = setupShape(value, 'periodReadiness');
  if (setup.canRead !== true || setup.periodId === '00000000-0000-0000-0000-000000000000')
    throw new Error('Invalid native period readiness scope');
  return { ...setup, canRead: true };
}

const shape = obj({
  nativePeriodReadinessOnly: bool, clientId: guid, periodId: guid, periodCode: str(100), periodStatus: oneOf('DRAFT'),
  canClose: bool, canDecideClose: bool, canReopen: bool,
  packageCount: (value, path) => {
    if (value !== null) throw new Error(`${path}: package assessment is unavailable`);
    return null;
  },
  blockers: arr(obj({ code: oneOf('native-journals.unposted', 'native-invoices.unposted', 'native-credit-notes.unposted',
    'native-opening.pending-approval', 'period.additional-checks-unavailable'), detail: str(2000) }), 5),
});
export function decodeNativePeriodReadiness(value: unknown, path: string) {
  const result = shape(value, path), codes = new Set(result.blockers.map(blocker => blocker.code));
  if (!result.nativePeriodReadinessOnly || result.canClose || result.canDecideClose || result.canReopen ||
      !result.periodCode.trim() || codes.size !== result.blockers.length ||
      !codes.has('period.additional-checks-unavailable') || result.blockers.some(blocker => !blocker.detail.trim())) {
    throw new Error(`${path}: unsupported native readiness state`);
  }
  return result;
}

@Component({
  selector: 'audit-native-period-readiness',
  imports: [MatButtonModule],
  template: `
    <section aria-label="Native period readiness">
      <h3>Native period readiness</h3>
      <p>This view checks a limited set of native records only. No close readiness determination is made.</p>
      <p>Close, reopen and restatement are not available here. Financial packages and other release checks are not assessed.</p>
      <button matButton type="button" (click)="state.reload()" [disabled]="state.loading()">Refresh native checks</button>
      @if (state.loading()) { <p role="status">Checking the current draft period.</p> }
      @if (state.error()) { <p role="alert">Native period readiness is unavailable in the current scope.</p> }
      @if (state.data(); as report) {
        <p>Period {{ report.periodCode }} · Draft</p>
        <ul aria-label="Recorded blockers and unavailable checks">
          @for (blocker of report.blockers; track blocker.code) { <li>{{ blocker.detail }}</li> }
        </ul>
      }
    </section>`,
})
export class NativePeriodReadiness {
  readonly clientId = input.required<string>();
  readonly setup = input.required<NativePeriodReadinessSetup>();
  readonly state = inject(Api).resource(() => {
    const s = this.setup();
    return s.canRead ? `/api/ui/accounting/clients/${this.clientId()}/periods/${s.periodId}/readiness` : null;
  }, (value, path) => {
    const report = decodeNativePeriodReadiness(value, path);
    if (report.clientId !== this.clientId() || report.periodId !== this.setup().periodId)
      throw new Error('Readiness is for a different client or period');
    return report;
  });
}
