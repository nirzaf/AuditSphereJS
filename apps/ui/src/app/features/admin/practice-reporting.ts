import { Component, computed, effect, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, guid, instant, nullable, obj, oneOf, str, text } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

type PreviewMode = 'SHOW_PREVIEW' | 'HIDE_PREVIEW';
const previewMode = oneOf('SHOW_PREVIEW', 'HIDE_PREVIEW');
const proposal = obj({ id: guid, version: text, mode: previewMode, proposalReason: text, proposedAt: instant,
  status: oneOf('AWAITING_REVIEW', 'APPROVED', 'STALE'), canApprove: bool, approvedAt: nullable(instant), approvalReason: nullable(text) });
type Proposal = ReturnType<typeof proposal>;
const workspace = obj({
  effective: obj({ version: text, mode: previewMode, effectiveAt: nullable(instant) }),
  canPropose: bool,
  proposals: arr(proposal, 50),
});
const PATH = '/api/ui/administration/practice-reporting';
const meaningful = (reason: string) => reason.trim().length >= 10 && reason.trim().length <= 500;
const validVersion = (value: string) => /^(0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
const approvedRevision = obj({ version: str(19), mode: previewMode, currentlyEffective: bool,
  effectiveAt: nullable(instant), decision: nullable(obj({ proposalId: guid, proposedByUserId: guid, proposedAt: instant,
    proposalReason: str(500), approvedByUserId: guid, approvalReason: str(500) })) });

@Component({
  selector: 'audit-practice-reporting-policy',
  imports: [MatButtonModule, ...SHARED],
  template: `
    <audit-page-header title="Practice reporting settings" eyebrow="Finance administration"
      description="Control visibility of the billing realization preview. This setting does not change fees, accounting, access or existing metrics." />
    <button type="button" matButton (click)="ws.reload()" [disabled]="busy()">Refresh settings</button>
    <audit-state [loading]="ws.loading()" [error]="ws.error()" label="practice reporting settings" />
    <p role="status">{{ message() }}</p>
    @if (ws.data(); as w) {
      <section class="panel" aria-labelledby="effective-reporting">
        <h2 id="effective-reporting">Effective setting</h2>
        <p>{{ modeLabel(w.effective.mode) }} · {{ w.effective.version === '0' ? 'Default (no approved change)' : 'Version ' + w.effective.version }}</p>
        @if (w.effective.effectiveAt; as at) { <p>Effective since <time [attr.datetime]="at">{{ at }}</time></p> }
      </section>
      @if (w.canPropose) {
        <section class="panel" aria-labelledby="propose-reporting">
          <h2 id="propose-reporting">Propose a change</h2>
          <p>Another Finance reviewer must approve the exact proposal before it is applied.</p>
          <form (submit)="submitProposal($event)">
            <label>Preview visibility
              <select [value]="desired()" (change)="choose($event)">
                <option value="SHOW_PREVIEW">Show preview</option>
                <option value="HIDE_PREVIEW">Hide preview</option>
              </select>
            </label>
            <label>Reason (10 to 500 characters)
              <textarea maxlength="500" [value]="proposalReason()" (input)="changeProposalReason($event)"></textarea>
            </label>
            <label><input type="checkbox" [checked]="proposalReviewed()" (change)="proposalReviewed.set(checked($event))" /> I reviewed this proposal.</label>
            <button matButton type="submit" [disabled]="busy() || desired() === w.effective.mode || !proposalReviewed() || !meaningful(proposalReason())">Submit proposal</button>
          </form>
        </section>
      }
      @if (selected(); as row) {
        <section class="panel" aria-labelledby="review-reporting">
          <h2 id="review-reporting">Review version {{ row.version }}</h2>
          <p>{{ modeLabel(row.mode) }}. Proposal reason: {{ row.proposalReason }}</p>
          <form (submit)="approve($event)">
            <label>Approval reason (10 to 500 characters)
              <textarea maxlength="500" [value]="approvalReason()" (input)="changeApprovalReason($event)"></textarea>
            </label>
            <label><input type="checkbox" [checked]="approvalReviewed()" (change)="approvalReviewed.set(checked($event))" /> I reviewed this exact version.</label>
            <button matButton type="submit" [disabled]="busy() || !approvalReviewed() || !meaningful(approvalReason())">Approve version {{ row.version }}</button>
            <button matButton type="button" [disabled]="busy()" (click)="chooseReview(null)">Cancel review</button>
          </form>
        </section>
      }
      <section class="panel" aria-labelledby="lookup-reporting">
        <h2 id="lookup-reporting">Look up an approved preview revision</h2>
        <form (submit)="lookupRevision($event)">
          <label>Policy version from the report
            <input type="text" inputmode="numeric" maxlength="19" [value]="revisionInput()"
              aria-describedby="lookup-reporting-help" (input)="revisionInput.set(value($event))" />
          </label>
          <p id="lookup-reporting-help">Look up an exact approved version, or use 0 for the built-in default. This does not change the effective setting.</p>
          <button matButton type="submit" [disabled]="!canLookUp()">Look up revision</button>
        </form>
        @if (revisionVersion() !== null) {
          <audit-state [loading]="policyRevision.loading()" [error]="policyRevision.error()" label="preview policy revision" />
        }
        @if (policyRevision.data(); as proof) {
          <div data-preview-policy-revision>
            <h3>Version {{ proof.version }} · {{ modeLabel(proof.mode) }}</h3>
            <p>{{ proof.currentlyEffective ? 'Effective at lookup' : 'Historical setting' }}</p>
            @if (proof.decision; as decision) {
              <p>Approved <time [attr.datetime]="proof.effectiveAt">{{ proof.effectiveAt }}</time> · {{ decision.approvalReason }}</p>
              <details>
                <summary>Independent approval references</summary>
                <p>Proposal <code>{{ decision.proposalId }}</code></p>
                <p>Proposed <time [attr.datetime]="decision.proposedAt">{{ decision.proposedAt }}</time> · {{ decision.proposalReason }}</p>
                <p>Proposed by <code>{{ decision.proposedByUserId }}</code></p>
                <p>Approved by <code>{{ decision.approvedByUserId }}</code></p>
              </details>
            } @else {
              <p>Built-in default. No approval was recorded for this version.</p>
            }
          </div>
        }
      </section>
      <section class="panel" aria-labelledby="history-reporting">
        <h2 id="history-reporting">Recent proposals and approvals</h2>
        <p>Shows up to 50 recent proposals. Use the exact-version lookup for an older approval.</p>
        @for (row of w.proposals; track row.id) {
          <article>
            <h3>Version {{ row.version }} · {{ modeLabel(row.mode) }}</h3>
            <p>{{ statusLabel(row.status) }} · <time [attr.datetime]="row.proposedAt">{{ row.proposedAt }}</time></p>
            <p>{{ row.proposalReason }}</p>
            @if (row.approvedAt && row.approvalReason) {
              <p>Approved <time [attr.datetime]="row.approvedAt">{{ row.approvedAt }}</time> · {{ row.approvalReason }}</p>
            }
            @if (row.canApprove) {
              <button matButton type="button" [disabled]="busy()" (click)="chooseReview(row)">Review version {{ row.version }}</button>
            }
          </article>
        } @empty { <p>No Finance proposals have been recorded.</p> }
      </section>
    }
  `,
})
export class PracticeReportingPolicy {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  readonly ws = this.api.resource(() => PATH, workspace, 'Firm-wide Finance authority is required.');
  protected readonly revisionInput = signal('');
  protected readonly revisionVersion = signal<string | null>(null);
  protected readonly policyRevision = this.api.resource(() => {
    const version = this.revisionVersion();
    return version === null ? null : PATH + '/revisions/' + version;
  }, (raw, path) => {
    const proof = approvedRevision(raw, path);
    if (proof.version !== this.revisionVersion() || (proof.version === '0'
      ? proof.mode !== 'SHOW_PREVIEW' || proof.decision !== null || proof.effectiveAt !== null
      : !proof.decision || proof.effectiveAt === null ||
        proof.decision.proposedByUserId === proof.decision.approvedByUserId ||
        !meaningful(proof.decision.proposalReason) || !meaningful(proof.decision.approvalReason)))
      throw new Error('Inconsistent approved preview policy revision.');
    return proof;
  }, 'No approved preview policy with that version is available in your firm.', 'Firm-wide Finance authority is required.');
  protected readonly canLookUp = computed(() => !!this.ws.data() && validVersion(this.revisionInput().trim()) && !this.busy());
  readonly message = signal('');
  readonly desired = signal<PreviewMode>('SHOW_PREVIEW');
  readonly proposalReason = signal('');
  readonly proposalReviewed = signal(false);
  readonly approvalReason = signal('');
  readonly approvalReviewed = signal(false);
  readonly selected = signal<Proposal | null>(null);
  readonly busy = signal(false);
  readonly meaningful = meaningful;

  constructor() {
    effect(() => {
      this.session.staffScopeKey();
      this.desired.set('SHOW_PREVIEW');
      this.proposalReason.set('');
      this.proposalReviewed.set(false);
      this.message.set('');
      this.revisionInput.set('');
      this.revisionVersion.set(null);
      this.chooseReview(null);
    });
  }

  modeLabel(mode: PreviewMode) { return mode === 'SHOW_PREVIEW' ? 'Show the to-date preview' : 'Hide the to-date preview'; }
  statusLabel(status: Proposal['status']) { return status === 'APPROVED' ? 'Approved' : status === 'STALE' ? 'Stale' : 'Awaiting independent review'; }
  value(event: Event) { return (event.target as HTMLInputElement).value; }
  checked(event: Event) { return (event.target as HTMLInputElement).checked; }
  changeProposalReason(event: Event) {
    this.proposalReason.set(this.value(event));
    this.proposalReviewed.set(false);
  }
  changeApprovalReason(event: Event) {
    this.approvalReason.set(this.value(event));
    this.approvalReviewed.set(false);
  }
  choose(event: Event) {
    const next = this.value(event);
    if (next === 'SHOW_PREVIEW' || next === 'HIDE_PREVIEW') this.desired.set(next);
    this.proposalReviewed.set(false);
  }
  chooseReview(row: Proposal | null) {
    this.selected.set(row);
    this.approvalReason.set('');
    this.approvalReviewed.set(false);
  }

  protected lookupRevision(event: Event) {
    event.preventDefault();
    if (!this.canLookUp() || !this.session.staffScopeKey()) return;
    const version = this.revisionInput().trim();
    if (this.revisionVersion() === version) this.policyRevision.reload();
    else this.revisionVersion.set(version);
  }

  async submitProposal(event: Event) {
    event.preventDefault();
    const w = this.ws.data();
    const scope = this.session.staffScopeKey();
    if (!w?.canPropose || !scope || this.busy() || this.desired() === w.effective.mode ||
        !this.proposalReviewed() || !meaningful(this.proposalReason())) return;
    this.busy.set(true);
    try {
      const outcome = await this.api.command(PATH + '/proposals', { mode: this.desired(), expectedEffectiveVersion: w.effective.version,
        reviewed: true, reason: this.proposalReason().trim() });
      if (scope !== this.session.staffScopeKey()) return;
      this.proposalReviewed.set(false);
      this.message.set(outcome.ok ? 'Proposal submitted for independent review. The effective setting is unchanged.' : outcome.message);
      if (outcome.ok) this.proposalReason.set('');
      this.ws.reload();
    } finally { this.busy.set(false); }
  }

  async approve(event: Event) {
    event.preventDefault();
    const row = this.selected();
    const scope = this.session.staffScopeKey();
    if (!row || !scope || this.busy() || !this.ws.data()?.proposals.some(p => p.id === row.id && p.canApprove) ||
        !this.approvalReviewed() || !meaningful(this.approvalReason())) return;
    this.busy.set(true);
    try {
      const outcome = await this.api.command(PATH + '/proposals/' + row.id + '/approve', { expectedProposalVersion: row.version,
        reviewed: true, reason: this.approvalReason().trim() });
      if (scope !== this.session.staffScopeKey()) return;
      this.chooseReview(null);
      if (outcome.ok) this.revisionVersion.set(null);
      this.message.set(outcome.ok ? 'Approved. The new preview setting applies to new analytics reads.' : outcome.message);
      this.ws.reload();
    } finally { this.busy.set(false); }
  }
}
