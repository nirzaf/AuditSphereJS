import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { bool, decode, guid, nat, nullable, obj, oneOf } from '../../core/decode';
import { SessionService } from '../../core/session';

const CATEGORIES = [
  { code: 'LISTED', label: 'Listed company' }, { code: 'BANK', label: 'Bank' },
  { code: 'INSURER', label: 'Insurer' }, { code: 'OTHER', label: 'Other public-interest entity' },
] as const;
type Category = (typeof CATEGORIES)[number]['code'];
const category = oneOf<Category>(...CATEGORIES.map(item => item.code));
export const publicInterest = obj({ publicInterest: bool, category: nullable(category) });
export type PublicInterest = ReturnType<typeof publicInterest>;
const receipt = obj({ id: guid, version: nat, publicInterest: bool, category: nullable(category) });
type Intent = { requestKey: string; expectedVersion: number; publicInterest: boolean; category: Category | null; rationale: string };

export function publicInterestText(marker: PublicInterest | null): string {
  if (!marker) return 'not yet assessed as a public-interest entity.';
  return marker.publicInterest ? `public-interest entity (${CATEGORIES.find(item => item.code === marker.category)?.label.toLowerCase() ?? 'category not given'}).`
    : 'not a public-interest entity.';
}

/** The quality partner's versioned public-interest marker of one client. The server decides who may record it. */
@Component({
  selector: 'audit-public-interest',
  imports: [FormsModule, MatButtonModule],
  styles: `
    .fields { display: grid; gap: .75rem; }
    .fields > label { display: grid; gap: .25rem; min-width: 0; }
    select, textarea { max-width: 100%; }
    .fields > button { justify-self: start; max-width: 100%; }
  `,
  template: `
    <section class="panel" aria-labelledby="public-interest-heading">
      <h2 id="public-interest-heading">Public-interest marker</h2>
      <p>{{ clientName() }}: {{ currentText() }}</p>
      @if (message()) { <p role="status">{{ message() }}</p> }
      @if (problem()) { <p role="alert">{{ problem() }}</p> }
      @if (pending()) {
        <p>The outcome of the last request is uncertain. Retry only that request to confirm it.</p>
        <button matButton type="button" [disabled]="busy()" (click)="submit()">Retry original marker request</button>
      } @else {
        <div class="fields">
          <label for="public-interest-choice">Is this client a public-interest entity?
            <select id="public-interest-choice" [ngModel]="choice()" (ngModelChange)="choice.set($event)" [disabled]="busy()">
              <option value="">Choose explicitly</option>
              <option value="NONE">No</option>
              @for (item of categories; track item.code) { <option [value]="item.code">Yes: {{ item.label.toLowerCase() }}</option> }
            </select></label>
          <label for="public-interest-rationale">What this was checked against
            <textarea id="public-interest-rationale" [ngModel]="rationale()" (ngModelChange)="rationale.set($event)" [disabled]="busy()" rows="2" maxlength="4000"></textarea></label>
          <button matButton="outlined" type="button" [disabled]="!canSubmit()" (click)="submit()">Record marker</button>
        </div>
      }
    </section>`,
})
export class PublicInterestMarker {
  readonly clientId = input.required<string>();
  readonly clientName = input.required<string>();
  readonly version = input.required<number>();
  readonly marker = input.required<PublicInterest | null>();
  readonly recorded = output<void>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly categories = CATEGORIES;
  readonly choice = signal<Category | 'NONE' | ''>('');
  readonly rationale = signal('');
  readonly busy = signal(false);
  readonly pending = signal<Intent | null>(null);
  readonly message = signal('');
  readonly problem = signal('');
  private readonly scope = computed(() => JSON.stringify([this.session.staffScopeKey(), this.clientId()]));
  protected readonly currentText = computed(() => publicInterestText(this.marker()));
  protected readonly canSubmit = computed(() => !this.busy() && this.choice() !== '' && this.rationale().trim().length >= 10);

  constructor() {
    effect(() => {
      this.scope();
      untracked(() => {
        this.pending.set(null); this.busy.set(false); this.choice.set(''); this.rationale.set(''); this.message.set(''); this.problem.set('');
      });
    });
  }

  protected async submit(): Promise<void> {
    const prior = this.pending(), choice = this.choice(), scope = this.scope();
    if (this.busy() || !prior && !this.canSubmit()) return;
    const intent: Intent = prior ?? { requestKey: crypto.randomUUID(), expectedVersion: this.version(), publicInterest: choice !== 'NONE',
      category: choice === 'NONE' || choice === '' ? null : choice, rationale: this.rationale().trim() };
    this.pending.set(intent); this.busy.set(true); this.message.set(''); this.problem.set('');
    try {
      const response = await this.api.command(`/api/ui/quality-reviews/clients/${this.clientId()}/public-interest`, intent);
      if (this.scope() !== scope) return;
      if (!response.ok) {
        this.problem.set(response.message);
        if (!response.unknown) { this.pending.set(null); this.recorded.emit(); }
        return;
      }
      const confirmed = decode(receipt, response.value);
      if (confirmed.version !== intent.expectedVersion + 1 || confirmed.publicInterest !== intent.publicInterest || confirmed.category !== intent.category)
        throw new Error('Unexpected marker receipt');
      this.pending.set(null); this.choice.set(''); this.rationale.set('');
      this.message.set(`Marker version ${confirmed.version} recorded.`);
      this.recorded.emit();
    } catch {
      if (this.scope() === scope) this.problem.set('The result could not be confirmed. Retry only the original request.');
    } finally {
      if (this.scope() === scope) this.busy.set(false);
    }
  }
}
