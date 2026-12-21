import { Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api, UNKNOWN_OUTCOME } from '../../core/api';
import { bool, decode, guid, nullable, obj, text } from '../../core/decode';

import { FirmProcedure, firmReference } from './firm-procedure';

const receipt = obj({ libraryReference: nullable(firmReference), id: guid, procedureCode: text, areaCode: text, title: text, duePhase: text, isAdHoc: bool });

@Component({
  selector: 'audit-custom-procedure',
  imports: [FormsModule, MatButtonModule, FirmProcedure],
  styles: [`
    label { display: grid; gap: .35rem; margin-block: .75rem; }
    textarea, input, select { box-sizing: border-box; width: 100%; min-width: 0; }
    .actions { flex-wrap: wrap; }
  `],
  template: `
    <h3>Engagement-specific procedure</h3>
    <p>This adds a permanent step to this engagement only. Review the impact on the plan and assign risk links in the fieldwork control center.</p>
    <audit-firm-procedure [disabled]="busy() || blocked()" />
    <label>Audit area
      <select [disabled]="busy()" [ngModel]="area()" (ngModelChange)="area.set($event)">
        <option value="">Choose an area</option>
        @for (item of areas(); track item.code) { <option [value]="item.code">{{ item.code }} · {{ item.title }}</option> }
      </select>
    </label>
    <label>Procedure code after ADHOC- (letters, digits and hyphens)
      <input maxlength="24" [disabled]="busy()" [ngModel]="suffix()" (ngModelChange)="suffix.set($event)" />
    </label>
    <label>Due phase
      <select [disabled]="busy()" [ngModel]="phase()" (ngModelChange)="phase.set($event)">
        <option value="">Choose a phase</option>
        <option value="PLANNING_APPROVAL">Planning approval</option>
        <option value="FIELDWORK_SUBMISSION">Fieldwork submission</option>
        <option value="PRE_SIGNING_REVIEW">Pre-signing review</option>
        <option value="POST_SIGNING_BEFORE_RELEASE">After signing, before release</option>
      </select>
    </label>
    <label>Assertion
      <input maxlength="250" [disabled]="busy()" [ngModel]="assertion()" (ngModelChange)="assertion.set($event)" />
    </label>
    <label>Procedure instruction (at least 5 characters)
      <textarea maxlength="500" [disabled]="busy()" [ngModel]="instruction()" (ngModelChange)="instruction.set($event)"></textarea>
    </label>
    <label>Reason for adding this procedure (at least 10 characters)
      <textarea maxlength="2000" [disabled]="busy()" [ngModel]="reason()" (ngModelChange)="reason.set($event)"></textarea>
    </label>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    <div class="actions">
      <button type="button" matButton="filled" [disabled]="!valid() || busy() || blocked()" (click)="add()">Confirm addition</button>
      <button type="button" matButton="outlined" [disabled]="busy()" (click)="finished.emit('')">Discard entry and refresh</button>
    </div>
  `,
})
export class CustomProcedure {
  readonly engagementId = input.required<string>();
  readonly adoptionId = input.required<string>();
  readonly procedureCount = input.required<number>();
  readonly areas = input.required<readonly { code: string; title: string }[]>();
  readonly finished = output<string>();
  private readonly api = inject(Api);
  protected readonly busy = signal(false);
  protected readonly blocked = signal(false);
  protected readonly error = signal('');
  protected readonly area = signal('');
  protected readonly suffix = signal('');
  protected readonly phase = signal('');
  protected readonly assertion = signal('');
  protected readonly instruction = signal('');
  protected readonly reason = signal('');
  private readonly library = viewChild(FirmProcedure);
  protected readonly valid = computed(() => (!this.library()?.opened() || !!this.library()?.reference()) && this.areas().some(item => item.code === this.area()) &&
    /^[A-Za-z0-9-]{1,24}$/.test(this.suffix().trim()) && !!this.phase() && !!this.assertion().trim() &&
    this.instruction().trim().length >= 5 && this.reason().trim().length >= 10);

  protected async add() {
    if (!this.valid() || this.busy() || this.blocked()) return;
    const source = this.library()?.reference();
    const body = { procedureCode: 'ADHOC-' + this.suffix().trim().toUpperCase(), title: this.instruction().trim(),
      areaCode: this.area(), duePhase: this.phase(), addition: { ...(source && { source }), adoptionId: this.adoptionId(),
        procedureCount: this.procedureCount(), assertion: this.assertion().trim(), reason: this.reason().trim() } };
    this.busy.set(true);
    this.error.set('');
    const result = await this.api.command('/api/ui/engagements/' + this.engagementId() + '/workprogram/procedures/ad-hoc', body);
    this.busy.set(false);
    if (!result.ok) {
      this.blocked.set(result.unknown || result.status === 409);
      this.error.set(result.status === 409 ? 'Check the current catalogue and code. Copy your entry before refreshing.' : result.message);
      return;
    }
    try {
      const row = decode(receipt, result.value);
      const pin = row.libraryReference;
      const sameSource = source ? pin && pin.versionId === source.versionId && pin.rowId === source.rowId &&
        pin.page === source.page && pin.section === source.section && pin.digest === source.digest : !pin;
      if (sameSource && row.isAdHoc && row.procedureCode === body.procedureCode && row.areaCode === body.areaCode &&
          row.duePhase === body.duePhase && row.title === body.title) {
        this.finished.emit(row.procedureCode);
        return;
      }
    } catch { /* Preserve the entry until the current catalogue is checked. */ }
    this.blocked.set(true);
    this.error.set(UNKNOWN_OUTCOME);
  }
}
