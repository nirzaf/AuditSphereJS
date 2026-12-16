import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api, routeGuid } from '../../core/api';
import { arr, bool, date, decode, DecodeError, guid, instant, nullable, obj, oneOf, str, text } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

const lowerHash = (v: unknown, path: string) => {
  if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) throw new DecodeError(path + ': expected lowercase SHA-256');
  return v;
};
const draft = obj({ id: guid, requestId: guid, objective: str(2000), requestedFormat: str(200), dueDate: date,
  clientOwnerUserId: guid, reviewerUserId: guid, state: oneOf('DRAFT'), revision: oneOf('1'), contentHash: lowerHash, createdAt: instant });
export const decodePbcDraftWorkspace = obj({ engagementId: guid, periodStart: date, periodEnd: date, reviewBasis: lowerHash,
  clientOwners: arr(obj({ membershipId: guid, id: guid, email: text }), 500),
  reviewers: arr(obj({ id: guid, name: text }), 500), drafts: arr(draft, 2000) });
const lookup = obj({ found: bool, receipt: nullable(draft) });
type Draft = ReturnType<typeof draft>;

export function pbcDraftCommand(w: ReturnType<typeof decodePbcDraftWorkspace>, fields: { objective: string; format: string; member: string; reviewer: string; due: string }) {
  const objective = fields.objective.trim();
  const requestedFormat = fields.format.trim();
  const owner = w.clientOwners.find(x => x.membershipId === fields.member);
  const reviewer = w.reviewers.find(x => x.id === fields.reviewer);
  const dueDate = fields.due;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? new Date(dueDate + 'T00:00:00Z') : null;
  if (!objective || objective.length > 2000 || !requestedFormat || requestedFormat.length > 200 || !owner || !reviewer ||
      !parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dueDate || dueDate.startsWith('0000-')) return null;
  return { expectedReviewBasis: w.reviewBasis, objective, requestedFormat, clientMembershipId: owner.membershipId,
    clientOwnerUserId: owner.id, reviewerUserId: reviewer.id, dueDate, reviewed: true as const };
}

@Component({
  selector: 'audit-pbc-drafts',
  imports: [ReactiveFormsModule, RouterLink, MatButtonModule, ...SHARED],
  template: `
    <nav aria-label="PBC draft location"><a routerLink="/app">Portfolio</a> / <span>Unsent PBC drafts</span></nav>
    <audit-page-header title="Unsent PBC drafts" eyebrow="Engagement documents"
      description="Save an internal prepared-by-client draft. This does not send email or create a client portal action." />
    <audit-state [loading]="ws.loading()" [error]="ws.error()" label="the scoped draft workspace" />
    @if (current(); as w) {
      <p class="actions"><a [routerLink]="['/app/engagements', w.engagementId]">Engagement overview</a></p>
      <p>Engagement period: {{ w.periodStart }} to {{ w.periodEnd }}</p>
      @if (pending()) {
        <section class="panel" aria-label="Draft receipt recovery">
          <p>A previous save was not confirmed. Check its saved receipt before creating another draft.</p>
          <button matButton type="button" (click)="recover()" [disabled]="busy()">Check saved draft</button>
        </section>
      } @else {
        <section class="panel" aria-labelledby="new-pbc-draft">
          <h2 id="new-pbc-draft">New unsent draft</h2>
          <form class="inline-form" [formGroup]="form" (ngSubmit)="save()">
            <fieldset [disabled]="busy()">
              <label>Files required <textarea formControlName="objective" maxlength="2000" required></textarea></label>
              <label>Requested format <input formControlName="format" maxlength="200" required /></label>
              <label>Client owner <select formControlName="member" required><option value="">Select client owner</option>
                @for (u of w.clientOwners; track u.membershipId) { <option [value]="u.membershipId">{{ u.email }}</option> }</select></label>
              <label>Reviewer <select formControlName="reviewer" required><option value="">Select reviewer</option>
                @for (u of w.reviewers; track u.id) { <option [value]="u.id">{{ u.name }}</option> }</select></label>
              <label>Due date <input type="date" formControlName="due" required /></label>
              <label><input type="checkbox" [checked]="approved()" (change)="review($event)" /> I reviewed these details and want to save an unsent draft.</label>
              <button matButton="filled" type="submit" [disabled]="!approved() || !w.clientOwners.length || !w.reviewers.length">Save unsent draft</button>
            </fieldset>
          </form>
        </section>
      }
      <audit-command-message [message]="message()" [failed]="failed()" />
      <section class="panel" aria-labelledby="own-pbc-drafts">
        <h2 id="own-pbc-drafts">Your unsent drafts</h2>
        @for (item of w.drafts; track item.id) {
          <p><strong>{{ item.objective }}</strong> · {{ item.requestedFormat }} · due {{ item.dueDate }} · Unsent</p>
        } @empty { <p>No drafts saved.</p> }
      </section>
    }
  `,
})
export class PbcDrafts {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  readonly id = routeGuid();
  private readonly context = computed(() => {
    const session = this.session.current();
    const id = this.id();
    const epoch = this.session.invalidation();
    return session?.staff && id ? { id, session, epoch, url: `/api/ui/engagements/${id}/pbc/drafts`,
      key: `auditsphere:pbc-draft:${session.firmId}:${session.userId}:${session.generation}:${epoch}:${id}` } : null;
  });
  readonly ws = this.api.resource(() => this.context()?.url ?? null, decodePbcDraftWorkspace);
  readonly current = computed(() => {
    const w = this.ws.data();
    return this.context()?.id === w?.engagementId.toLowerCase() ? w : null;
  });
  readonly form = inject(NonNullableFormBuilder).group({ objective: '', format: '', member: '', reviewer: '', due: '' });
  readonly approved = signal(false);
  readonly pending = signal('');
  readonly busy = signal(false);
  readonly message = signal('');
  readonly failed = signal(false);
  private reviewedCommand = '';
  private destroyed = false;

  constructor() {
    const sub = this.form.valueChanges.subscribe(() => { this.reviewedCommand = ''; this.approved.set(false); });
    inject(DestroyRef).onDestroy(() => { this.destroyed = true; sub.unsubscribe(); });
    effect(() => {
      const c = this.context();
      untracked(() => {
        this.form.reset();
        this.busy.set(false);
        this.message.set('');
        this.failed.set(false);
        this.pending.set(c ? this.readPending(c.key) : '');
      });
    });
    effect(() => {
      if (this.ws.error()) untracked(() => { this.form.reset(); this.message.set(''); });
    });
  }
  private readPending(key: string): string {
    try { return decode(guid, sessionStorage.getItem(key)); } catch { return ''; }
  }
  review(event: Event): void {
    const w = this.current();
    const fields = this.form.getRawValue();
    const command = w && event.target instanceof HTMLInputElement && event.target.checked ? pbcDraftCommand(w, fields) : null;
    if (!command && event.target instanceof HTMLInputElement) event.target.checked = false;
    this.reviewedCommand = command ? JSON.stringify(command) : '';
    this.approved.set(!!command);
  }
  async save(): Promise<void> {
    const c = this.context();
    const w = this.current();
    const fields = this.form.getRawValue();
    const command = w && pbcDraftCommand(w, fields);
    if (!c || !command || this.pending() || this.busy() || !this.approved() || JSON.stringify(command) !== this.reviewedCommand) return;
    const requestId = globalThis.crypto.randomUUID();
    try { sessionStorage.setItem(c.key, requestId); }
    catch { this.fail('Draft recovery storage is unavailable. Nothing was sent.'); return; }
    this.pending.set(requestId);
    this.busy.set(true);
    this.message.set('');
    const result = await this.api.command(c.url, { requestId, ...command });
    if (this.destroyed || this.context() !== c) return;
    this.busy.set(false);
    if (!this.current()) return;
    if (!result.ok) {
      if (!result.unknown && result.status !== 401 && result.status !== 403 && result.code !== 'idempotency.conflict') this.clear(c.key);
      this.form.reset();
      if (!result.unknown) this.ws.reload();
      this.fail(result.unknown ? 'Save not confirmed. Check the saved draft; do not resend.' : result.message);
      return;
    }
    try {
      const receipt = decode(draft, result.value);
      if (receipt.requestId.toLowerCase() !== requestId || receipt.objective !== command.objective || receipt.requestedFormat !== command.requestedFormat ||
          receipt.dueDate !== command.dueDate || receipt.clientOwnerUserId !== command.clientOwnerUserId || receipt.reviewerUserId !== command.reviewerUserId) {
        throw new DecodeError('Draft receipt does not match the reviewed request.');
      }
      this.confirm(c.key, receipt);
    } catch { this.fail('Save not confirmed. Check the saved draft; do not resend.'); }
  }
  async recover(): Promise<void> {
    const c = this.context();
    const requestId = this.pending();
    if (!c || !this.current() || !requestId || this.busy()) return;
    this.busy.set(true);
    this.message.set('');
    try {
      const result = await this.api.get(`${c.url}/requests/${requestId}`, lookup);
      if (this.destroyed || this.context() !== c || !this.current()) return;
      if (!result.found || result.receipt?.requestId.toLowerCase() !== requestId.toLowerCase()) {
        this.fail('No matching saved draft was confirmed. Nothing was resent.');
        return;
      }
      this.confirm(c.key, result.receipt);
    } catch {
      if (!this.destroyed && this.context() === c) {
        this.ws.reload();
        this.fail('Could not confirm a saved draft. Nothing was resent.');
      }
    } finally {
      if (!this.destroyed && this.context() === c) this.busy.set(false);
    }
  }
  private clear(key: string): void {
    try { sessionStorage.removeItem(key); this.pending.set(''); } catch { /* Keep recovery visible if storage cannot be cleared. */ }
  }
  private confirm(key: string, receipt: Draft): void {
    this.clear(key);
    this.form.reset();
    this.failed.set(false);
    this.message.set('Unsent draft saved: ' + receipt.id + '. No email or client portal action.');
    this.ws.reload();
  }
  private fail(message: string): void { this.failed.set(true); this.message.set(message); }
}
