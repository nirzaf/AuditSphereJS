import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { decodeReportingWorkspace } from './plan-contracts.js';

export const reportingFields = [
  { key: 'framework', label: 'Framework' }, { key: 'edition', label: 'Edition' },
  { key: 'periodRule', label: 'Period rule' }, { key: 'currency', label: 'Currency' },
  { key: 'accountingMethod', label: 'Accounting method' }, { key: 'reviewHierarchy', label: 'Review hierarchy' },
  { key: 'templateFamily', label: 'Template family' },
] as const;
const editable = reportingFields.filter(field => field.key !== 'currency');
type Field = Exclude<typeof reportingFields[number]['key'], 'currency'>;
const empty = { framework: '', edition: '', periodRule: '', accountingMethod: '', reviewHierarchy: '', templateFamily: '' };

@Component({
  selector: 'audit-reporting-profile',
  imports: [FormsModule, MatButtonModule],
  styles: ['dd { overflow-wrap: anywhere; white-space: pre-wrap; }'],
  template: `
    <section class="panel" aria-labelledby="reporting-heading">
      <h2 id="reporting-heading">Audit reporting profile</h2>
      @if (read.loading()) { <p role="status">Loading reporting profile…</p> }
      @if (read.error() || failed()) {
        <p role="alert">{{ failed() || read.error() }}</p>
        <button type="button" matButton="outlined" (click)="refresh()">Reload reporting profile</button>
      } @else if (current(); as data) {
        <p>Engagement period {{ data.periodStart }} to {{ data.periodEnd }} · {{ data.currency }}</p>
        @if (data.profile; as profile) {
          <h3>Revision {{ profile.revision }}</h3>
          @switch (profile.status) {
            @case ('REVIEWED') { <p>Method-owner approval recorded. Plan approval is separate.</p> }
            @case ('OUTDATED') { <p>This revision covers another activation, period or currency. Check all fields before saving a replacement.</p> }
            @case ('AWAITING_OTHER_REVIEWER') { <p>A different assigned manager or Partner must record the method-owner decision.</p> }
            @case ('REVIEW_REQUIRED') { <p>Check the exact revision against the method-owner decision before recording approval.</p> }
          }
          @if (!editing()) {
            <dl>
              @for (field of fields; track field.key) {
                <dt>{{ field.label }}</dt><dd><bdi>{{ profile[field.key] }}</bdi></dd>
              }
            </dl>
            @if (profile.status === 'REVIEW_REQUIRED') {
              <label>Method-owner evidence reference
                <input maxlength="2000" [disabled]="busy()" [ngModel]="reference()"
                  (ngModelChange)="reference.set($event); confirmed.set(false)" />
              </label>
              <label><input type="checkbox" [disabled]="busy() || !reference().trim()" [ngModel]="confirmed()"
                (ngModelChange)="confirmed.set($event)" /> I verified independent method-owner approval for this exact revision.</label>
              <button type="button" matButton="filled" [disabled]="!ready()" (click)="submit()">Record method-owner approval</button>
            }
            <button type="button" matButton="outlined" [disabled]="busy()" (click)="edit(true)">Prepare a replacement</button>
          }
        }
        @if (editing()) {
          <form class="inline-form" (ngSubmit)="submit()">
            @for (field of fields; track field.key) {
              <label>{{ field.label }}
                <input required [name]="field.key" [disabled]="busy()" [maxlength]="limit(field.key)"
                  [ngModel]="draft()[field.key]" (ngModelChange)="update(field.key, $event)" />
              </label>
            }
            <p>Saving a revision blocks plan approval and submission until independent method-owner approval is recorded.</p>
            <div class="actions">
              <label><input type="checkbox" name="confirmed" [ngModel]="confirmed()" [disabled]="busy() || !validDraft()"
                (ngModelChange)="confirmed.set($event)" /> I checked these fields for this period and currency.</label>
              <button type="submit" matButton="filled" [disabled]="!ready()">Save reporting revision</button>
              @if (data.profile) { <button type="button" matButton="outlined" [disabled]="busy()" (click)="edit(false)">Cancel replacement</button> }
            </div>
          </form>
        }
      }
      <button type="button" matButton="outlined" [disabled]="busy()" (click)="closed.emit()">Close reporting profile</button>
    </section>
  `,
})
export class ReportingProfile {
  readonly engagementId = input.required<string>();
  readonly saved = output<string>();
  readonly closed = output<void>();
  private readonly api = inject(Api);
  private readonly url = computed(() => '/api/ui/engagements/' + this.engagementId() + '/audit-plan/reporting-profile');
  protected readonly read = this.api.resource(this.url, (value, path) => {
    const data = decodeReportingWorkspace(value, path);
    if (data.engagementId !== this.engagementId()) throw new Error(path);
    return data;
  });
  protected readonly current = computed(() => {
    const data = this.read.data();
    return data?.engagementId === this.engagementId() ? data : null;
  });
  protected readonly fields = editable;
  protected readonly busy = signal(false);
  protected readonly failed = linkedSignal({ source: this.current, computation: () => '' });
  protected readonly editing = linkedSignal({ source: this.current, computation: data => !data?.profile });
  protected readonly draft = linkedSignal({ source: this.current, computation: () => ({ ...empty }) });
  protected readonly confirmed = linkedSignal({ source: this.current, computation: () => false });
  protected readonly reference = linkedSignal({ source: this.current, computation: () => '' });
  protected limit(key: Field) { return key === 'edition' || key === 'framework' ? 100 : 200; }
  protected readonly validDraft = computed(() => {
    const profile = this.current()?.profile;
    return editable.every(({ key }) => this.draft()[key].trim() && this.draft()[key].length <= this.limit(key)) &&
      (!profile || profile.status === 'OUTDATED' || editable.some(({ key }) => this.draft()[key].trim() !== profile[key]));
  });
  protected readonly ready = computed(() => !this.busy() && !this.failed() && this.confirmed() &&
    (this.editing() ? this.validDraft() : this.current()?.profile?.status === 'REVIEW_REQUIRED' &&
      !!this.reference().trim() && this.reference().length <= 2000));

  protected edit(value: boolean) {
    const profile = this.current()?.profile;
    if (!profile) return;
    const draft = { ...empty };
    for (const { key } of editable) draft[key] = profile[key];
    this.draft.set(draft);
    this.editing.set(value);
    this.confirmed.set(false);
    this.reference.set('');
  }
  protected update(key: Field, value: string) {
    this.draft.update(draft => ({ ...draft, [key]: value }));
    this.confirmed.set(false);
  }
  protected refresh() {
    this.failed.set('');
    this.read.reload();
  }
  protected async submit() {
    const data = this.current();
    if (!data || !this.ready()) return;
    const create = this.editing();
    const request = create ? { action: 'CREATE', ...this.draft() }
      : { action: 'RECORD_APPROVAL', evidenceReference: this.reference().trim() };
    this.busy.set(true);
    try {
      const result = await this.api.command<{ revision: number }>(this.url(), {
        ...request, expectedDigest: data.expectedDigest, confirmed: true,
      });
      if (data !== this.current()) return;
      const revision = (data.profile?.revision ?? 0) + (create ? 1 : 0);
      if (result.ok && result.value?.revision === revision) {
        this.saved.emit(create ? 'Reporting revision ' + revision + ' saved for independent review.'
          : 'Method-owner approval recorded for revision ' + revision + '. Review the updated plan.');
      } else {
        this.failed.set(!result.ok && !result.unknown ? 'The change was refused. Reload the reporting profile and review the current revision.'
          : 'The result is uncertain. Reload the reporting profile and check the revision before trying again.');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
