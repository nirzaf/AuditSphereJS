import { DatePipe } from '@angular/common';
import { Component, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';

/** The clause of the signed letter that sets the day of the balance invoice. Null clause: the standard applies again. */
export interface BalanceTrigger { version: number; clause: string | null; recordedBy: string; recordedAt: string }

/** When the balance is invoiced: on release of the signed report, or on the day the signed letter names (R23-D01). */
@Component({
  selector: 'audit-balance-trigger',
  imports: [DatePipe, FormsModule, MatButtonModule],
  styles: `
    .fields { display: grid; gap: .75rem; grid-template-columns: minmax(0, 1fr); }
    .fields > label { display: grid; gap: .25rem; min-width: 0; }
    .fields > .choice { display: flex; align-items: flex-start; gap: .5rem; }
    textarea { max-width: 100%; }
    button { justify-self: start; max-width: 100%; }
    p { overflow-wrap: anywhere; }
  `,
  template: `
    <h3>When the balance is invoiced</h3>
    @if (trigger()?.clause; as clause) {
      <p>The signed letter sets its own day: {{ clause }}</p>
    } @else {
      <p>The Engagement Partner’s release of the signed report drafts the balance invoice, if the advance is fully paid. Finance posts it. An unpaid balance never holds the report.</p>
    }
    @if (trigger(); as t) { <p>Recorded by {{ t.recordedBy }}, <time [attr.datetime]="t.recordedAt">{{ t.recordedAt | date:'medium' }}</time>.</p> }
    @if (canRecord()) {
      <div class="fields">
        @if (!trigger()?.clause) {
          <label for="balance-trigger-clause">Clause of the signed letter
            <textarea id="balance-trigger-clause" [ngModel]="clause()" (ngModelChange)="clause.set($event)" [disabled]="busy()" rows="2" maxlength="1000"></textarea></label>
        }
        <label class="choice"><input id="balance-trigger-read" type="checkbox" [ngModel]="read()" (ngModelChange)="read.set($event)" [disabled]="busy()" />
          <span>{{ trigger()?.clause ? 'I read the signed letter again' : 'I read this clause in the signed letter' }}</span></label>
        @if (trigger()?.clause) {
          <button matButton="outlined" type="button" [disabled]="busy() || !read()" (click)="record(null)">Use the standard trigger again</button>
        } @else {
          <button matButton="outlined" type="button" [disabled]="busy() || !read() || clause().trim().length < 10" (click)="record(clause().trim())">Record the letter’s own trigger</button>
        }
      </div>
    }
    @if (problem()) { <p role="alert">{{ problem() }}</p> }`,
})
export class BalanceTriggerPanel {
  readonly agreementId = input.required<string>();
  readonly trigger = input.required<BalanceTrigger | null>();
  readonly canRecord = input.required<boolean>();
  readonly changed = output<void>();
  private readonly api = inject(Api);
  private readonly source = () => `${this.agreementId()}:${this.trigger()?.version ?? 0}`;
  protected readonly clause = linkedSignal({ source: this.source, computation: () => '' });
  protected readonly read = linkedSignal({ source: this.source, computation: () => false });
  protected readonly busy = signal(false);
  protected readonly problem = linkedSignal({ source: this.source, computation: () => '' });

  protected async record(clause: string | null): Promise<void> {
    if (this.busy() || !this.read()) return;
    this.busy.set(true); this.problem.set('');
    try {
      const response = await this.api.command(`/api/ui/fee-agreements/${this.agreementId()}/balance-trigger`, { version: this.trigger()?.version ?? 0, clause, reviewed: true });
      if (response.ok) this.changed.emit();
      else this.problem.set(response.unknown ? 'The result could not be confirmed. Refresh the fee agreement before you try again.' : response.message);
    } finally { this.busy.set(false); }
  }
}
