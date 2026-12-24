import { Component, computed, input, linkedSignal, output } from '@angular/core';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import type { EditableTerms } from './letter-terms-contracts';

const fields = [
  ['scope', 'Scope of work'], ['deliverables', 'Deliverables'], ['timeline', 'Timeline'],
  ['exclusions', 'Exclusions'], ['dependencies', 'Client responsibilities and dependencies'],
] as const;
export type AmendmentRequest = { changes: Partial<Record<keyof EditableTerms, string>>; reason: string; trigger: EventTarget | null };

@Component({
  selector: 'audit-letter-amendment',
  imports: [FormsModule, ReactiveFormsModule, MatButtonModule],
  styles: `
    details { margin-block: 1rem; }
    summary { cursor: pointer; }
    label { display: grid; gap: .375rem; margin-block: .75rem; }
    textarea { box-sizing: border-box; width: 100%; min-width: 0; }
    fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    dd { white-space: pre-wrap; overflow-wrap: anywhere; margin-inline-start: 1rem; }
  `,
  template: `
    <details>
      <summary>Amend accepted letter</summary>
      <p>Start with the accepted terms. Clear an optional field to remove it. The new letter needs fresh Partner authorization, dispatch and client acceptance.</p>
      @if (dataPlaceNews()) { <p>Client data is kept elsewhere now. The amended letter tells the client, also when no term changes.</p> }
      @for (field of fields; track field[0]) {
        <label>{{ field[1] }}
          <textarea rows="3" maxlength="4000" [disabled]="blocked()" [required]="field[0] === 'scope' || field[0] === 'deliverables'"
            [ngModel]="draft().values[field[0]]" (ngModelChange)="edit(field[0], $event)"></textarea>
        </label>
      }
      <label>Reason for amendment (at least 10 characters)
        <textarea rows="2" maxlength="2000" required [disabled]="blocked()" [ngModel]="draft().reason"
          (ngModelChange)="edit('reason', $event)"></textarea>
      </label>
      @if (changes().length) {
        <h5>Review changes</h5>
        <dl>
          @for (change of changes(); track change.key) {
            <dt>{{ change.label }}</dt>
            <dd>Accepted · {{ basis()[change.key] || 'None recorded' }}</dd>
            <dd>Proposed · {{ change.value || 'Remove this term' }}</dd>
          }
        </dl>
      }
      @if (issue()) { <p role="status">{{ issue() }}</p> }
      <fieldset [disabled]="blocked() || !!issue()">
        <label class="check"><input type="checkbox" [formControl]="draft().reviewed" /> I reviewed the changes against the accepted letter.</label>
      </fieldset>
      <button matButton type="button" [disabled]="blocked() || !draft().reviewed.value || !!issue()"
        (click)="submit($event.currentTarget)">Create amended letter</button>
    </details>
  `,
})
export class LetterAmendment {
  readonly basis = input.required<EditableTerms>();
  readonly blocked = input.required<boolean>();
  /** Client data is kept elsewhere now, which is news enough for an amended letter. */
  readonly dataPlaceNews = input(false);
  readonly amend = output<AmendmentRequest>();
  readonly fields = fields;
  readonly draft = linkedSignal(() => ({ values: this.basis(), reason: '', reviewed: new FormControl(false, { nonNullable: true }) }));
  readonly changes = computed(() => fields.flatMap(([key, label]) => {
    const value = this.draft().values[key]?.trim() ?? '';
    return value === (this.basis()[key]?.trim() ?? '') ? [] : [{ key, label, value }];
  }));
  readonly issue = computed(() => {
    if (!this.changes().length && !this.dataPlaceNews()) return 'Change at least one term.';
    if (this.changes().some(c => !c.value && (c.key === 'scope' || c.key === 'deliverables')))
      return 'Scope of work and deliverables are required.';
    if (this.changes().some(c => c.value.length > 4000)) return 'Each changed term must be at most 4,000 characters.';
    const length = this.draft().reason.trim().length;
    return length < 10 || length > 2000 ? 'Enter a reason of 10 to 2,000 characters.' : '';
  });
  edit(key: keyof EditableTerms | 'reason', value: string) {
    this.draft().reviewed.reset();
    this.draft.update(d => key === 'reason' ? { ...d, reason: value }
      : { ...d, values: { ...d.values, [key]: value } });
  }
  submit(trigger: EventTarget | null) {
    if (this.blocked() || this.issue() || !this.draft().reviewed.value) return;
    const changes = Object.fromEntries(this.changes().map(c => [c.key, c.value]));
    this.draft().reviewed.reset();
    this.amend.emit({ changes, reason: this.draft().reason.trim(), trigger });
  }
}
