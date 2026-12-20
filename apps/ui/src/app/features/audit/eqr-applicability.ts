import { DatePipe } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { guidPattern } from '../../core/contracts';
import { arr, bool, decode, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';

const result = { id: guid, version: nat, required: bool, reviewerUserId: nullable(guid) };
const receipt = obj(result);
const retained = obj({ ...result, rationale: str(4000), decidedAt: instant });
const workspace = obj({ current: nullable(retained), canRecord: bool, reviewersAvailable: bool,
  reviewers: arr(obj({ userId: guid, name: str(200) }), 40) });
type Workspace = ReturnType<typeof workspace>;
type Intent = { requestKey: string; expectedVersion: number; required: boolean; rationale: string; reviewerUserId: string | null };

@Component({
  selector: 'audit-eqr-applicability',
  imports: [DatePipe, FormsModule, MatButtonModule],
  styles: `
    .decision-fields { display: grid; gap: .75rem; }
    .decision-fields > label { display: grid; gap: .25rem; min-width: 0; }
    .decision-fields > .reviewed { display: flex; align-items: flex-start; gap: .5rem; }
    select, textarea { max-width: 100%; }
    .decision-fields > button { justify-self: start; max-width: 100%; }
  `,
  template: `
    <section class="panel" aria-labelledby="eqr-applicability-heading">
      <h2 id="eqr-applicability-heading">Quality review applicability</h2>
      <p>The assigned Engagement Partner records this decision against the applicable approach, not a default. Recording it does not complete quality review or authorize signing.</p>
      @if (availability.loading()) { <p role="status">Loading current applicability and reviewer options…</p> }
      @if (availability.error()) { <p role="alert">{{ availability.error() }}</p> }
      @if (message()) { <p role="status">{{ message() }}</p> }
      @if (problem()) { <p role="alert">{{ problem() }}</p> }
      @if (availability.data(); as a) {
        @if (a.current; as c) {
          <p>Current decision, revision {{ c.version }}: {{ c.required ? 'Review required' : 'Review not required' }}.
            <time [attr.datetime]="c.decidedAt">{{ c.decidedAt | date:'medium' }}</time></p>
          @if (c.required) { <p>Assigned reviewer: {{ reviewerName(a, c.reviewerUserId) ?? 'not listed among current eligible options' }}.</p> }
          <p>{{ c.rationale }}</p>
        } @else { <p>No decision is recorded for this engagement.</p> }
        @if (!a.canRecord) { <p>This decision cannot be recorded by this account in the current engagement state.</p> }
        @else if (pending()) {
          <p>The outcome of the original reviewed decision is uncertain. Check the current revision, then retry only the original request to confirm its outcome.</p>
          <p>Original request: {{ pending()?.required ? 'Review required' : 'Review not required' }} against revision {{ pending()?.expectedVersion }}.</p>
          <button matButton type="button" [disabled]="busy()" (click)="submit(a)">Retry original applicability request</button>
        } @else {
          <div class="decision-fields">
          <label for="eqr-applicability-choice">Is an independent quality review required?
          <select id="eqr-applicability-choice" [ngModel]="choice()" (ngModelChange)="choose($event)" [disabled]="busy()">
            <option value="">Choose explicitly</option>
            <option value="required">Review required</option>
            <option value="notRequired">Review not required</option>
          </select></label>
          @if (choice() === 'required') {
            @if (!a.reviewersAvailable) { <p>The complete eligible reviewer choices could not be loaded. Refresh before recording a required review.</p> }
            @else if (!a.reviewers.length) { <p>No eligible independent reviewer is currently available. Resolve staffing before recording a required review.</p> }
            <label for="eqr-applicability-reviewer">Eligible independent reviewer
            <select id="eqr-applicability-reviewer" [ngModel]="reviewer()" (ngModelChange)="reviewer.set($event); clearAssent()" [disabled]="busy() || !a.reviewersAvailable || !a.reviewers.length">
              <option value="">Choose reviewer</option>
              @for (r of a.reviewers; track r.userId) { <option [value]="r.userId">{{ r.name }}</option> }
            </select></label>
          }
          <label for="eqr-applicability-rationale">Rationale under the applicable quality policy
          <textarea id="eqr-applicability-rationale" [ngModel]="rationale()" (ngModelChange)="rationale.set($event); clearAssent()" [disabled]="busy()" rows="3" maxlength="4000"></textarea></label>
          <label class="reviewed"><input #reviewed type="checkbox" [checked]="reviewedVersion() === revision(a)" (change)="reviewedVersion.set(reviewed.checked ? revision(a) : null)" [disabled]="busy()" />
            I reviewed this exact decision and the current revision.</label>
          <button matButton="filled" type="button" [disabled]="!canSubmit(a)" (click)="submit(a)">Record applicability decision</button>
          </div>
        }
      }
      <button matButton type="button" [disabled]="busy() || availability.loading()" (click)="refresh()">Refresh current applicability</button>
    </section>`,
})
export class EqrApplicability {
  readonly engagementId = input.required<string>();
  readonly decisionRecorded = output<void>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  readonly choice = signal<'required' | 'notRequired' | ''>('');
  readonly reviewer = signal('');
  readonly rationale = signal('');
  readonly reviewedVersion = signal<number | null>(null);
  readonly busy = signal(false);
  readonly pending = signal<Intent | null>(null);
  readonly message = signal('');
  readonly problem = signal('');
  private operation = 0;
  private viewScope: string | null = null;
  private readonly currentScope = computed(() => {
    const endpoint = this.endpoint(), staff = this.session.staffScopeKey();
    return endpoint && staff ? JSON.stringify([staff, endpoint]) : null;
  });
  readonly availability = this.api.resource(() => this.endpoint(), workspace, 'Current applicability is unavailable in this scope.');

  constructor() {
    effect(() => {
      const scope = this.currentScope();
      untracked(() => {
        if (scope === this.viewScope) return;
        this.viewScope = scope;
        this.operation++;
        this.pending.set(null);
        this.busy.set(false);
        this.choose('');
        this.rationale.set('');
        this.problem.set('');
        this.message.set('');
      });
    });
    inject(DestroyRef).onDestroy(() => { this.viewScope = null; this.operation++; });
  }

  private endpoint(): string | null {
    const id = this.engagementId()?.toLowerCase();
    return id && guidPattern.test(id) && this.session.current()?.staff
      ? `/api/ui/engagements/${id}/completion/eqr-applicability` : null;
  }

  protected reviewerName(a: Workspace, userId: string | null): string | null {
    return a.reviewers.find((r) => r.userId === userId)?.name ?? null;
  }
  protected revision(a: Workspace): number { return a.current?.version ?? 0; }
  protected clearAssent(): void { this.reviewedVersion.set(null); }
  protected choose(value: '' | 'required' | 'notRequired'): void {
    this.choice.set(value);
    this.reviewer.set('');
    this.clearAssent();
  }
  protected refresh(): void {
    if (this.busy()) return;
    this.clearAssent();
    this.problem.set('');
    this.availability.reload();
  }
  protected canSubmit(a: Workspace): boolean {
    return !this.busy() && !this.pending() && !!this.viewScope && this.currentScope() === this.viewScope && this.availability.data() === a && a.canRecord &&
      this.reviewedVersion() === this.revision(a) && this.rationale().trim().length >= 10 && this.rationale().trim().length <= 4000 &&
      (this.choice() === 'notRequired' || this.choice() === 'required' && a.reviewersAvailable && a.reviewers.some(r => r.userId === this.reviewer()));
  }

  protected async submit(a: Workspace): Promise<void> {
    const endpoint = this.endpoint(), scope = this.currentScope();
    const prior = this.pending();
    if (!endpoint || !scope || scope !== this.viewScope || this.busy() || this.availability.data() !== a || !a.canRecord || (!prior && !this.canSubmit(a))) return;
    const intent = prior ?? { requestKey: crypto.randomUUID(), expectedVersion: this.revision(a),
      required: this.choice() === 'required', rationale: this.rationale().trim(), reviewerUserId: this.choice() === 'required' ? this.reviewer() : null };
    const operation = ++this.operation;
    this.pending.set(intent);
    this.problem.set('');
    this.message.set('');
    this.busy.set(true);
    const current = () => this.operation === operation && this.currentScope() === scope && this.viewScope === scope;
    try {
      const response = await this.api.command(endpoint, intent);
      if (!current()) return;
      if (!response.ok) {
        this.problem.set(response.message);
        if (!response.unknown) {
          this.pending.set(null);
          this.clearAssent();
        }
        this.availability.reload();
        return;
      }
      const confirmed = decode(receipt, response.value);
      if (confirmed.version !== intent.expectedVersion + 1 || confirmed.required !== intent.required || confirmed.reviewerUserId !== intent.reviewerUserId)
        throw new Error('Unexpected applicability decision receipt');
      this.pending.set(null);
      this.choose('');
      this.rationale.set('');
      this.message.set(`Applicability decision revision ${confirmed.version} recorded.`);
      this.availability.reload();
      this.decisionRecorded.emit();
    } catch {
      if (current()) {
        this.problem.set('The result could not be confirmed. Check the fresh revision and retry only the original reviewed request.');
        this.availability.reload();
      }
    } finally {
      if (current()) this.busy.set(false);
    }
  }
}
