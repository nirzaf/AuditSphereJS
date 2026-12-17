import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, guid, obj, oneOf, str } from '../../core/decode';
import { StateBlock } from '../../core/ui';

const groupLabels = {
  TRANSACTIONS: 'Journal indicators',
  MOVEMENTS: 'Financial movements',
  EVIDENCE: 'Outstanding evidence',
  REVIEWS: 'Unresolved findings and review points',
} as const;
const matchingSources = {
  TRANSACTIONS: ['JOURNAL_RISK'],
  MOVEMENTS: ['ANALYTICAL'],
  EVIDENCE: ['TASK'],
  REVIEWS: ['FINDING', 'REVIEW_POINT'],
} as const;
const suggestion = obj({
  sourceId: guid,
  sourceKind: oneOf('JOURNAL_RISK', 'ANALYTICAL', 'TASK', 'FINDING', 'REVIEW_POINT'),
  subject: str(300), observation: str(500), nextStep: str(500),
});
const page = obj({
  engagementId: guid, canOpenGeneralLedger: bool,
  nativeInvestigationSubset: (raw, path) => raw === undefined ? false : bool(raw, path),
  nativeEvidenceLinksAvailable: (raw, path) => raw === undefined ? null : bool(raw, path),
  evaluatedGroups: (raw, path) => raw === undefined ? null : arr(oneOf('TRANSACTIONS', 'MOVEMENTS'), 2)(raw, path),
  groups: arr(obj({ category: oneOf('TRANSACTIONS', 'MOVEMENTS', 'EVIDENCE', 'REVIEWS'),
    isPartial: bool, items: arr(suggestion, 10) }), 4),
});
type Suggestion = ReturnType<typeof suggestion>;

export function decodeInvestigations(value: unknown, path: string, engagementId: string) {
  const result = page(value, path);
  if (result.engagementId !== engagementId || new Set(result.groups.map(group => group.category)).size !== result.groups.length ||
      result.groups.some(group => {
        const sources: readonly string[] = matchingSources[group.category];
        return group.items.some(item => !sources.includes(item.sourceKind)) ||
          new Set(group.items.map(item => `${item.sourceKind}/${item.sourceId}`)).size !== group.items.length;
      })) throw new Error('Investigation sources did not match this engagement.');
  if (result.nativeInvestigationSubset) {
    const categories = result.groups.map(group => group.category);
    if (result.nativeEvidenceLinksAvailable === null || !result.evaluatedGroups || !result.evaluatedGroups.length ||
        categories.length !== result.evaluatedGroups.length || categories.some((category, i) => category !== result.evaluatedGroups?.[i]) ||
        result.groups.some(group => group.items.some(item => !item.subject.trim() || !item.observation.trim() || !item.nextStep.trim())))
      throw new Error('Unsupported native investigation projection');
  } else if (result.nativeEvidenceLinksAvailable !== null || result.evaluatedGroups !== null)
    throw new Error('Native investigation metadata requires its capability marker');
  return result;
}

@Component({
  selector: 'audit-fieldwork-investigations',
  imports: [RouterLink, MatButtonModule, StateBlock],
  template: `
    <details class="panel" (toggle)="expanded.set(disclosure.open)" #disclosure>
      <summary>Investigation suggestions</summary>
      @if (expanded()) {
        <p>Suggestions use recorded evidence for this engagement. Review the source before deciding what to do.</p>
        <button mat-button type="button" (click)="data.reload()" [disabled]="data.loading()">Refresh suggestions</button>
        <audit-state [loading]="data.loading()" [error]="data.error()" label="investigation suggestions" />
        @if (current(); as result) {
          @if (result.nativeInvestigationSubset) {
            <p>Only authorized journal indicators and financial movements are evaluated here. Evidence coverage, unresolved findings, and review points are not assessed. Indicators do not establish fraud or audit clearance.</p>
          }
          @if (result.canOpenGeneralLedger) {
            <p><a [routerLink]="['/app/engagements', result.engagementId, 'general-ledger']">Open general ledger analysis</a></p>
          }
          @if (!result.groups.length) { <p>No suggestion categories are available in your current scope.</p> }
          @for (group of result.groups; track group.category) {
            <section [attr.aria-labelledby]="'investigations-' + group.category">
              <h3 [id]="'investigations-' + group.category">{{ labels[group.category] }}</h3>
              @if (group.isPartial) { <p>This list shows a limited set. Check the source workspace for more records.</p> }
              @if (!group.items.length) { <p>No suggestions in the evaluated records.</p> }
              @else {
                <ul>
                  @for (item of group.items; track item.sourceKind + item.sourceId) {
                    <li>
                      <strong>{{ item.subject }}</strong>
                      <p>{{ item.observation }}</p>
                      <p>{{ item.nextStep }}</p>
                      @if (!result.nativeInvestigationSubset || result.nativeEvidenceLinksAvailable) { <a [routerLink]="sourceRoute(item)" [queryParams]="item.sourceKind === 'TASK' ? { engagementId: result.engagementId, taskId: item.sourceId } : null"
                        [attr.aria-label]="'Open source for ' + item.subject">Open source</a> }
                    </li>
                  }
                </ul>
              }
            </section>
          }
        }
      }
    </details>`,
  styles: [`
    :host { display: block; min-inline-size: 0; }
    summary { font-weight: 600; cursor: pointer; }
    section { margin-block-start: 1rem; overflow-wrap: anywhere; }
    ul { padding-inline-start: 1.25rem; }
    li { padding-block: .5rem; }
    li p { margin-block: .25rem; }
  `],
})
export class FieldworkInvestigations {
  readonly engagementId = input.required<string>();
  readonly nativeOnly = input(false);
  readonly expanded = signal(false);
  readonly labels = groupLabels;
  readonly data = inject(Api).resource(() => this.expanded() ?
    `/api/ui/engagements/${this.engagementId()}/fieldwork/investigations` : null,
  (raw, path) => {
    const result = decodeInvestigations(raw, path, this.engagementId());
    if (this.nativeOnly() && !result.nativeInvestigationSubset) throw new Error('Scoped native investigations not available');
    return result;
  });
  readonly current = computed(() => {
    const result = this.data.data();
    return result?.engagementId === this.engagementId() ? result : null;
  });

  sourceRoute(item: Suggestion): string[] {
    switch (item.sourceKind) {
      case 'JOURNAL_RISK':
      case 'ANALYTICAL': return ['/app/accounting/evidence', item.sourceKind, item.sourceId];
      case 'TASK': return ['/app/work'];
      case 'FINDING': return ['/app/findings', item.sourceId];
      case 'REVIEW_POINT': return ['/app/reviews', item.sourceId];
    }
  }
}
