import { Component, DestroyRef, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api, CommandState, routeGuid } from '../../core/api';
import { guidPattern } from '../../core/contracts';
import { arr, bool, dec, decode, guid, instant, int, nat, nullable, obj, oneOf, text } from '../../core/decode';
import { dohaToday, SHARED } from '../../core/ui';
import { SessionService } from '../../core/session';
import { EqrDecision } from './eqr-decision';
import { EqrApplicability } from './eqr-applicability';
import { GoingConcern } from './going-concern';
import { SubsequentEvents } from './subsequent-events';
import { OpeningBalancesPanel } from './opening-balances';
import { ReportSigning } from './report-signing';

const deliverable = obj({ id: guid, kind: text, title: text, version: nat, signed: bool, current: bool, contentSha256: text, createdAt: instant,
  signatureKind: oneOf('NONE', 'VISUAL', 'CERTIFICATE'), certificateSubject: nullable(text) });
/** Result of re-checking a signed report against its own certificate signature (ADR-0016). */
export const decodeSignatureCheck = obj({ signatureKind: oneOf('VISUAL', 'CERTIFICATE'), state: oneOf('NOT_CERTIFICATE_SIGNED', 'VALID', 'ALTERED', 'UNREADABLE'),
  subject: nullable(text), thumbprintSha256: nullable(text), message: text });
export const decodeCompletion = obj({ engagementId: guid,
  serviceRouteAvailability: obj({ serviceRoute: nullable(text), requiredServiceRoute: text, supported: bool,
    status: oneOf('AVAILABLE', 'UNAVAILABLE'), code: nullable(text), message: nullable(text) }),
  gates: arr(obj({ name: text, status: text, tone: text, authority: nullable(text), date: nullable(instant), detail: nullable(text) }), 50),
  representations: arr(obj({ id: guid, code: text, title: text, narrative: text, obtained: bool, obtainedAt: nullable(instant), signatoryName: nullable(text) }), 500),
  packageId: nullable(guid), packageStatus: text, packageEvidence: nullable(obj({ current: bool, message: text })),
  packageReviews: arr(obj({ id: guid, financialPackageId: guid, packageRevision: nat, packageGeneration: nat, packageHash: text,
    financialPackageArtifactId: guid, artifactVersion: text, artifactSha256Hex: text, presentationRevisionId: nullable(guid),
    presentationCompositionId: nullable(guid), compositionManifestDigest: nullable(text), stage: text, decision: text, evidenceMode: text,
    evidenceReference: text, decidedByUserId: nullable(guid), decidedAt: instant, sequence: nat }), 1000),
  partnerApproved: bool, partnerClearanceBasis: nullable(obj({ currentSrmId: nullable(guid), criticalCount: nat, unresolvedCriticalCount: nat,
    status: oneOf('UNAVAILABLE', 'PARTNER_REQUIRED', 'SRM_REQUIRED', 'UNRESOLVED_CRITICAL', 'OPINION_EFFECT_REQUIRED', 'READY_TO_REQUEST') })), eqrStatus: text, eqrStatusDetail: nullable(text), canRecordEqrApplicability: nullable(bool), releaseCandidateId: nullable(guid),
  release: nullable(obj({ candidateId: guid, candidateStatus: oneOf('READY', 'ISSUED'), targetKind: text, targetRevision: nat, candidateRevision: nat,
    manifestDigest: text, candidateCreatedAt: instant, checkpointId: nullable(guid), checkpointState: oneOf('ABSENT', 'VERIFIED', 'PENDING', 'MISMATCHED', 'EXPIRED'),
    checkpointVerifiedAt: nullable(instant), checkpointMatchesCandidate: bool, checkpointReadBackMatchesManifest: bool, releaseId: nullable(guid),
    releasedAt: nullable(instant), releaseCheckpointId: nullable(guid), releaseManifestDigest: nullable(text), releaseMatchesCandidate: bool,
    issueState: oneOf('NOT_ISSUED', 'ISSUED', 'RECONCILIATION_REQUIRED'),
    deliveryDisposition: oneOf('NOT_APPLICABLE', 'AWAITING_AUTHORIZATION_OR_CONFIGURATION', 'OUTCOME_UNCONFIRMED') })), canPrepareRelease: bool,
  confirmations: arr(obj({ caseId: guid, type: text, respondent: text, bookedAmount: dec, currency: text, status: text, monitoring: text,
    daysSinceDispatch: nullable(int), critical: bool, criticalityRationale: nullable(text) }), 2000),
  memorandum: nullable(obj({ version: nat, recommendations: text, sections: arr(obj({ key: text, title: text, path: text, total: nullable(text), lines: arr(obj({ label: text, detail: text }), 200) }), 20) })),
  deliverables: arr(deliverable, 500), clearance: nullable(obj({ id: guid, summaryReviewMemorandumId: guid, partnerUserId: guid, clearedAt: instant,
    missingReplies: nullable(nat), opinionEffect: nullable(oneOf('QUALIFIED', 'DISCLAIMER')), opinionEffectRationale: nullable(text) })),
  opinion: nullable(obj({ id: guid, partnerClearanceId: guid, decidedByUserId: guid, decidedAt: instant, opinionType: text, label: text, focusArea: nullable(text) })),
  opinionAreas: arr(obj({ id: guid, code: text, name: text }), 2000),
  shared: arr(obj({ title: text, openComments: arr(obj({ id: guid, body: text }), 500) }), 500),
  signedLetters: arr(obj({ id: guid, deliverableId: guid, version: nat, managementSignatory: text, contentSha256: text, uploadedAt: instant, verified: bool, current: bool, returnReason: nullable(text) }), 100),
  bundles: nullable(obj({ blockers: arr(text, 100), bundles: arr(obj({ id: guid, sha256: text, assembledAt: instant }), 100) })),
  opinionTypes: arr(text, 10),
  pendingReleaseAssembly: nullable(obj({ status: oneOf('PENDING', 'OVERDUE', 'UNVERIFIED'), dueAt: nullable(instant) })),
  freeze: nullable(obj({ state: text, reportDate: nullable(text), reportSignedAt: nullable(instant), dueAt: nullable(instant), signaturePolicyDueAt: nullable(instant),
    targetAt: nullable(instant), targetPassed: nullable(bool), keepYears: nullable(nat),
    policyDueBeforeScheduled: nullable(bool), frozenAt: nullable(instant), externalReadOnly: text, daysRemaining: int,
    overdue: bool, daysOverdue: nat, deadlineId: nullable(guid), deadlineState: nullable(text), deadlineFailedAt: nullable(instant),
    deadlineCompletedAt: nullable(instant), rearmable: bool, holdDeferred: bool, escalation: nullable(text),
    amendments: arr(obj({ id: guid, reason: text, openedAt: nullable(instant), closedAt: nullable(instant) }), 500) })),
  freezeDays: nat, trail: nullable(arr(obj({ at: instant, kind: text, actor: text, description: text, entityId: guid }), 20000)), trailCoverageNote: text,
  locks: arr(obj({ id: guid, documentKey: text, lockedBy: text, lockedAt: instant }), 500),
  holdingLetter: nullable(obj({ deliverableId: nullable(guid), issuedAt: nullable(instant), outstandingCount: nat, state: text, canRecord: bool, canDownload: bool, message: text })),
  workprogramApproval: nullable(obj({ hasApproval: bool, isCurrent: bool, approvedAt: nullable(instant), canApprove: bool })),
  reportSigning: obj({ mode: oneOf('VISUAL', 'CERTIFICATE'), method: oneOf('IMAGE', 'FIRM_FILE', 'PAPER_ORIGINAL', 'CERTIFICATE'), required: bool, ready: bool, subject: nullable(text), notAfter: nullable(instant), message: text }) });
/** Archive readiness reviewed before an early compliance lock (STE 4.4.3). */
const archiveReadiness = obj({ freezeId: guid, revision: nat, state: text, dueAt: instant, archiveReadinessDigest: nullable(text), blockers: arr(text, 50),
  overdue: bool, daysOverdue: nat, deadlineId: nullable(guid), deadlineState: nullable(text), deadlineFailedAt: nullable(instant), deadlineCompletedAt: nullable(instant),
  rearmable: bool, holdDeferred: bool, escalation: nullable(text) });
const fieldworkBasis = obj({ engagementId: guid, program: nullable(obj({ programCode: text, version: text, sourceHash: text })),
  procedures: arr(obj({ sourceProcedureId: text, title: text, applicabilityStatus: text, status: text }), 5000), canManageFieldwork: bool });
const varianceRecord = obj({ id: guid, clientId: guid, engagementId: guid, procedureId: nullable(guid), accountArea: text, periodReference: text,
  expectedAmount: dec, actualAmount: dec, differenceAmount: dec, differencePercent: nullable(dec), investigationThreshold: dec,
  exceedsThreshold: bool, explanation: nullable(text), conclusion: oneOf('EXPLAINED', 'UNEXPLAINED', 'CORROBORATED'), currency: text, evidenceReferences: arr(text, 100), revision: text,
  recordedByUserId: guid, reviewedByUserId: nullable(guid), recordedAt: instant, reviewedAt: nullable(instant), reviewedRevision: nullable(text) });
const varianceStateDecoder = obj({ engagementId: guid, clientId: guid, accountArea: text, periodReference: text, expectedRevision: text,
  reviewBasis: text, record: nullable(varianceRecord), canPrepare: bool, canReview: bool, blockers: arr(text, 100) });
const variancePreviewDecoder = obj({ requestId: guid, action: oneOf('PREPARE', 'REVIEW'), requestHash: text, reviewBasis: text,
  expectedRevision: text, canProceed: bool, blockers: arr(text, 100), currentRecord: nullable(varianceRecord), summary: text });
const varianceReceiptDecoder = obj({ id: guid, engagementId: guid, varianceInvestigationId: guid, actorId: guid, actorEpoch: text,
  requestId: guid, requestHash: text, action: oneOf('PREPARE', 'REVIEW'), createdAt: instant, preview: variancePreviewDecoder, result: varianceRecord });
const varianceLookupDecoder = obj({ found: bool, receipt: nullable(varianceReceiptDecoder) });
const isCanonicalLong = (value: string) => /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
const serverTrim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
type VarianceRecord = ReturnType<typeof varianceRecord>;
type VarianceState = ReturnType<typeof varianceStateDecoder>;
type VariancePreview = ReturnType<typeof variancePreviewDecoder>;
type VarianceReceipt = ReturnType<typeof varianceReceiptDecoder>;
type VarianceOwner = { firmId: string; userId: string; generation: string; epoch: number; engagementId: string };
type VarianceFields = { procedureId: string | null; accountArea: string; periodReference: string; expectedAmount: string; actualAmount: string;
  investigationThreshold: string; currency: string; explanation: string | null; evidenceReferences: string[] };
type VarianceIntent = { action: 'PREPARE' | 'REVIEW'; body: { requestId: string; expectedRevision: string; reviewBasis: string; fields: VarianceFields | null };
  state: VarianceState; preview: VariancePreview; basisContentHash: string | null; resultContentHash: string };
type VarianceContentIdentity = { clientId: string; engagementId: string; procedureId: string | null; accountArea: string; periodReference: string;
  expectedAmount: string; actualAmount: string; differenceAmount: string; differencePercent: string | null; investigationThreshold: string;
  exceedsThreshold: boolean; explanation: string | null; conclusion: VarianceRecord['conclusion']; currency: string; evidenceReferences: string[] };
type VariancePending = { version: 2; firmId: string; actorId: string; engagementId: string; accountArea: string; periodReference: string;
  requestId: string; requestHash: string; action: 'PREPARE' | 'REVIEW'; varianceId: string | null; actorEpoch: string;
  expectedRevision: string; reviewBasis: string; basisContentHash: string | null; resultContentHash: string };
const canonicalFixed = (value: string, scale: number): string | null => {
  const match = /^(-?)(\d{1,13})(?:\.(\d{1,6}))?$/.exec(value);
  if (!match || (match[3]?.length ?? 0) > scale) return null;
  const integer = match[2].replace(/^0+(?=\d)/, '');
  const fraction = (match[3] ?? '').padEnd(scale, '0');
  const nonZero = /[1-9]/.test(integer + fraction);
  return `${match[1] === '-' && nonZero ? '-' : ''}${integer}${scale ? `.${fraction}` : ''}`;
};
const scaledInteger = (canonical: string, scale: number): bigint => {
  const negative = canonical.startsWith('-');
  const unsigned = negative ? canonical.slice(1) : canonical;
  const [integer, fraction = ''] = unsigned.split('.');
  const value = BigInt(integer) * (10n ** BigInt(scale)) + BigInt(fraction || '0');
  return negative ? -value : value;
};
const fixedFromScaled = (value: bigint, scale: number): string => {
  const negative = value < 0n;
  const unsigned = negative ? -value : value;
  const factor = 10n ** BigInt(scale);
  const integer = (unsigned / factor).toString();
  const fraction = (unsigned % factor).toString().padStart(scale, '0');
  return `${negative && unsigned !== 0n ? '-' : ''}${integer}${scale ? `.${fraction}` : ''}`;
};
const roundedRatioToEven = (numerator: bigint, denominator: bigint): bigint => {
  const quotient = numerator / denominator, remainder = numerator % denominator;
  const twiceRemainder = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twiceRemainder > denominator || twiceRemainder === denominator && (quotient < 0n ? -quotient : quotient) % 2n === 1n)
    return quotient + (numerator < 0n ? -1n : 1n);
  return quotient;
};
type Completion = ReturnType<typeof decodeCompletion>;
const OPINION_LABELS: Record<string, string> = { UNMODIFIED: 'Clean (unmodified)', QUALIFIED: 'Qualified', ADVERSE: 'Adverse', DISCLAIMER: 'Disclaimer of opinion' };

@Component({
  selector: 'audit-completion',
  imports: [FormsModule, RouterLink, MatButtonModule, EqrDecision, EqrApplicability, GoingConcern, SubsequentEvents, OpeningBalancesPanel, ReportSigning, ...SHARED],
  template: `
    <nav aria-label="Breadcrumb"><a routerLink="/app">Portfolio</a> / <a [routerLink]="['/app/engagements', id()]">Engagement</a> / <span>Completion</span></nav>
    @if (nativeVarianceRoute) {
      <audit-page-header title="Manual variance investigations" eyebrow="Engagement audit" description="Scoped supplemental evidence and staff-declared amounts only." />
    } @else {
    <audit-page-header title="Engagement completion checklist" eyebrow="Engagement audit" description="Completion gates, unresolved items, and the exact state required before release." />
    <audit-state [loading]="ws.loading()" [error]="ws.error()" label="completion state" />
    @if (ws.data(); as w) {
      <p role="status">{{ w.gates.length }} gate rows · {{ obtained(w) }} / {{ w.representations.length }} representations obtained · release candidate {{ w.releaseCandidateId ? 'recorded' : 'not recorded' }}</p>
      @if (!w.serviceRouteAvailability.supported) {
        <section class="panel" role="alert" data-service-route-unavailable>
          <h2>Completion is unavailable for this service route</h2>
          <p>{{ w.serviceRouteAvailability.message }}</p>
          <p>Financial-statement audit completion gates, audit opinions, report signatures and release are not available for {{ w.serviceRouteAvailability.serviceRoute ?? 'this service route' }}.</p>
        </section>
      } @else {
        <section class="panel" aria-labelledby="gates-heading">
          <h2 id="gates-heading">Completion gates</h2>
          <p>Gates reflect recorded evidence; applicability and issuance are determined by the authoritative commands. A paid invoice cannot clear any professional gate.</p>
          <div class="table-scroll" role="region" tabindex="0" aria-label="Scrollable completion gates"><table>
            <thead><tr><th scope="col">Gate</th><th scope="col">Status</th><th scope="col">Authority</th><th scope="col">Date</th></tr></thead>
            <tbody>@for (g of w.gates; track g.name) { <tr>
              <td>{{ g.name }} @if (g.detail) { <p class="hint">{{ g.detail }}</p> }</td>
              <td><audit-status [value]="g.status" /></td><td>{{ g.authority ?? '—' }}</td><td>@if (g.date) { <time [attr.datetime]="g.date" [attr.title]="g.date">{{ g.date | utcTime }}</time> } @else { — }</td></tr> }</tbody>
          </table></div>
        </section>
      }
    }
    @if (id(); as engagementId) { <audit-going-concern [engagementId]="engagementId" (refreshed)="ws.reload()" /><audit-subsequent-events [engagementId]="engagementId" (refreshed)="ws.reload()" /><audit-opening-balances [engagementId]="engagementId" (refreshed)="ws.reload()" /> }
    }
    <section class="panel" aria-labelledby="variance-investigation-heading" data-variance-investigation>
      <h2 id="variance-investigation-heading">Analytical completion variance investigation</h2>
      @if (nativeVariance()) {
        <p>Amounts are staff declarations, not verified against the ledger. References must all be from the same current independently reviewed supplemental result. This does not establish controlled programme coverage, forecast verification, completion readiness or an audit opinion.</p>
      } @else {
      <p>This is the variance investigation used by the completion gate. Preparation and review remain separate decisions; this panel does not make an accounting or audit conclusion for you.</p>
      <p>Use identifiers for current exact-engagement evidence; other uploads do not become eligible by implication. <a [routerLink]="['/app/engagements', id(), 'audit-fieldwork']">Open fieldwork evidence</a>.</p>
      }
      <div class="form-grid">
        <label>Account area<input name="varianceArea" maxlength="80" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.accountArea" (ngModelChange)="varianceSelectionChanged()" /></label>
        <label>Period reference<input name="variancePeriod" maxlength="60" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.periodReference" (ngModelChange)="varianceSelectionChanged()" /></label>
      </div>
      <button matButton="outlined" type="button" (click)="loadVarianceState()" [disabled]="varianceBusy() || !varianceForm.accountArea.trim() || !varianceForm.periodReference.trim()">Load exact variance basis</button>
      @if (varianceLoading()) { <p role="status">Loading the exact engagement variance basis…</p> }
      @if (varianceError()) { <p role="alert">{{ varianceError() }}</p> }
      @if (varianceMessage()) { <p role="status">{{ varianceMessage() }}</p> }
      @if (varianceRecoveryUnavailable()) { <p role="alert">The unresolved variance recovery reference is unreadable or unavailable. No replacement request will be sent.</p> }
      @if (variancePending(); as pending) {
        <div role="alert" data-variance-pending-reference>
          <p>An earlier {{ pending.action.toLowerCase() }} request remains unresolved for {{ pending.accountArea }} / {{ pending.periodReference }}. No business content is stored in this reference and no request will be resent automatically.</p>
          <p>Request <code>{{ pending.requestId }}</code> · hash <code>{{ pending.requestHash }}</code></p>
          @if (varianceState()?.accountArea === pending.accountArea && varianceState()?.periodReference === pending.periodReference) {
            <button matButton="outlined" type="button" (click)="lookupVarianceRequest()" [disabled]="varianceBusy()">Look up this exact request</button>
          } @else {
            <button matButton="outlined" type="button" (click)="loadPendingVarianceScope()" [disabled]="varianceBusy()">Load pending request scope</button>
          }
        </div>
      }
      @if (varianceState(); as state) {
        @if (state.engagementId !== id() || state.accountArea !== varianceForm.accountArea.trim().toUpperCase() || state.periodReference !== varianceForm.periodReference.trim().toUpperCase()) {
          <p role="alert">The displayed variance basis does not match the current engagement, account area and period. Load the exact basis again.</p>
        } @else {
          @if (varianceBasisCurrent()) {
            <p>Current basis revision {{ state.expectedRevision }} · scope {{ state.accountArea }} / {{ state.periodReference }}. Review basis <code>{{ state.reviewBasis }}</code>. Permissions below are server-derived and are rechecked when a command is submitted.</p>
          } @else {
            <p role="alert">This is the pre-submission basis only. A request may have changed the authoritative record; it is not presented as current until refreshed.</p>
          }
          @if (state.blockers.length) { <div role="alert"><strong>{{ varianceBasisCurrent() ? 'Current variance blockers' : 'Blockers from the pre-submission basis' }}</strong><ul>@for (blocker of state.blockers; track blocker) { <li>{{ blocker }}</li> }</ul></div> }
          @if (state.record; as record) {
            <dl class="facts" [attr.data-variance-record]="record.id">
              <dt>Variance identity and revision</dt><dd><code>{{ record.id }}</code> · {{ record.revision }}</dd>
              <dt>Expected</dt><dd>{{ record.expectedAmount }} {{ record.currency }}</dd><dt>Actual</dt><dd>{{ record.actualAmount }} {{ record.currency }}</dd>
              <dt>Difference</dt><dd>{{ record.differenceAmount }} {{ record.currency }}@if (record.differencePercent !== null) { · {{ record.differencePercent }}% }</dd>
              <dt>Investigation threshold</dt><dd>{{ record.investigationThreshold }} {{ record.currency }} · {{ record.exceedsThreshold ? 'exceeded' : 'not exceeded' }}</dd>
              <dt>Investigation conclusion</dt><dd>{{ record.conclusion }}</dd><dt>Explanation</dt><dd>{{ record.explanation || 'No explanation recorded' }}</dd>
              <dt>Evidence references</dt><dd>@for (reference of record.evidenceReferences; track reference) { <code>{{ reference }}</code><br /> } @empty { None recorded }</dd>
              <dt>Preparation identity</dt><dd><code>{{ record.recordedByUserId }}</code> · {{ record.recordedAt }}</dd>
              <dt>Independent review</dt><dd>@if (isVarianceReviewCurrent(record)) { Currently reviewed by <code>{{ record.reviewedByUserId }}</code> at {{ record.reviewedAt }} for revision {{ record.revision }}. } @else if (record.reviewedByUserId || record.reviewedRevision !== null) { Historical review metadata does not establish review of this current revision. } @else { Not independently reviewed. }</dd>
            </dl>
          } @else { <p>No variance investigation exists for this exact account area and period.</p> }
          @if (!variancePending() && state.canPrepare && !variancePreview()) {
            <h3>Prepare or revise the investigation</h3>
            <div class="form-grid">
              @if (!nativeVariance()) { <label>Procedure ID (optional, exact scope)<input name="varianceProcedure" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.procedureId" (ngModelChange)="clearVarianceAssent()" /></label> }
              <label>Expected amount<input name="varianceExpected" inputmode="decimal" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.expectedAmount" (ngModelChange)="clearVarianceAssent()" /></label>
              <label>Actual amount<input name="varianceActual" inputmode="decimal" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.actualAmount" (ngModelChange)="clearVarianceAssent()" /></label>
              <label>Investigation threshold<input name="varianceThreshold" inputmode="decimal" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.investigationThreshold" (ngModelChange)="clearVarianceAssent()" /></label>
              <label>Currency<input name="varianceCurrency" maxlength="3" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.currency" (ngModelChange)="clearVarianceAssent()" /></label>
              <label>Investigation explanation<textarea name="varianceExplanation" maxlength="4000" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.explanation" (ngModelChange)="clearVarianceAssent()"></textarea></label>
              <label>{{ nativeVariance() ? 'Reviewed supplemental reference labels (one per line)' : 'Exact evidence references (one per line)' }}<textarea name="varianceEvidence" maxlength="20000" [disabled]="varianceBusy()" [(ngModel)]="varianceForm.evidenceReferences" (ngModelChange)="clearVarianceAssent()"></textarea></label>
            </div>
            <button matButton="filled" type="button" (click)="previewVariancePreparation()" [disabled]="varianceBusy() || !varianceInputsValid()">Review preparation preview</button>
          }
          @if (!variancePending() && state.canReview && state.record && !variancePreview()) {
            <p>A different authorized reviewer may review this exact record after checking its current evidence and basis.</p>
            <button matButton="filled" type="button" (click)="previewVarianceReview()" [disabled]="varianceBusy()">Review current variance record</button>
          }
          @if (variancePreview(); as preview) {
            <section aria-label="Exact variance command preview" data-variance-preview>
              <h3>{{ preview.action === 'PREPARE' ? 'Preparation' : 'Independent review' }} preview</h3>
              <p>{{ preview.summary }}</p><p>Request <code>{{ preview.requestId }}</code> · hash <code>{{ preview.requestHash }}</code></p>
              <p>Expected basis revision {{ preview.expectedRevision }} · review basis <code>{{ preview.reviewBasis }}</code></p>
              @if (varianceIntentFields(); as intentFields) {
                <dl class="facts"><dt>Exact account area / period</dt><dd>{{ intentFields.accountArea }} / {{ intentFields.periodReference }}</dd>
                  <dt>Expected / actual / threshold</dt><dd>{{ intentFields.expectedAmount }} / {{ intentFields.actualAmount }} / {{ intentFields.investigationThreshold }} {{ intentFields.currency }}</dd>
                  <dt>Explanation</dt><dd>{{ intentFields.explanation || 'None supplied' }}</dd>
                  <dt>Exact evidence references</dt><dd>@for (reference of intentFields.evidenceReferences; track reference) { <code>{{ reference }}</code><br /> } @empty { None supplied }</dd>
                </dl>
              }
              @if (preview.blockers.length) { <ul>@for (blocker of preview.blockers; track blocker) { <li>{{ blocker }}</li> }</ul> }
              <label><input type="checkbox" name="varianceAssent" [disabled]="varianceBusy()" [(ngModel)]="varianceAssent" />I reviewed this exact preview and intend to submit this one request.</label>
              <button matButton="filled" type="button" (click)="submitVarianceCommand()" [disabled]="varianceBusy() || !varianceAssent || !preview.canProceed">Submit this exact request once</button>
              <button matButton="outlined" type="button" (click)="cancelVariancePreview()" [disabled]="varianceBusy()">Discard preview</button>
            </section>
          }
        }
      }
    </section>
    @if (!nativeVarianceRoute) {
    @if (confirmedEqrDecision(); as decisionId) {
      <p role="status" data-eqr-confirmation>The server confirmed EQR decision {{ decisionId }}. Current concurrence is not assumed; the completion state is refreshed separately.</p>
    }
    @if (ws.data(); as w) {
      <p class="actions" aria-label="Completion navigation"><a [routerLink]="['/app/engagements', w.engagementId, 'audit-plan']">Audit plan</a>
        <a [routerLink]="['/app/engagements', w.engagementId, 'audit-fieldwork']">Fieldwork control center</a><a [routerLink]="['/app/engagements', w.engagementId]">Engagement</a></p>

      <section class="panel" aria-labelledby="release-state-heading">
        <h2 id="release-state-heading">Final release evidence</h2>
        <p>Financial package: @if (w.packageId) { <code>{{ w.packageId }}</code> · {{ w.packageStatus | codeLabel }} } @else { No package recorded. }</p>
        @if (w.packageEvidence; as evidence) {
          <p [attr.role]="evidence.current ? 'status' : 'alert'" data-package-evidence><strong>Current package release evidence: {{ evidence.current ? 'Verified' : 'Not established' }}.</strong> {{ evidence.message }}</p>
          @if (!evidence.current) { <p>Recorded approvals remain historical evidence; they do not establish that the package is currently ready for release.</p> }
        }
        <h3>Financial package review decisions</h3>
        @if (w.packageReviews.length) {
          <div class="table-scroll" role="region" tabindex="0" aria-label="Scrollable exact financial package review decisions"><table aria-label="Exact financial package review decisions">
            <thead><tr><th scope="col">Decision identity</th><th scope="col">Package basis</th><th scope="col">Presentation and artifact</th><th scope="col">Recorded decision</th></tr></thead>
            <tbody>@for (r of w.packageReviews; track r.id) {
              <tr [attr.data-package-review]="r.id">
                <td><strong>{{ r.stage }} · {{ r.decision }}</strong><br />Review ID <code>{{ r.id }}</code><br />Reviewer user <code>{{ r.decidedByUserId ?? 'Not recorded' }}</code></td>
                <td>Package <code>{{ r.financialPackageId }}</code><br />Revision {{ r.packageRevision }} · generation {{ r.packageGeneration }}<br />Hash <code>{{ r.packageHash }}</code></td>
                <td>Artifact <code>{{ r.financialPackageArtifactId }}</code> · {{ r.artifactVersion }} · <code>{{ r.artifactSha256Hex }}</code><br />Presentation revision {{ r.presentationRevisionId ?? 'Not recorded' }}<br />Composition {{ r.presentationCompositionId ?? 'Not recorded' }}<br />Manifest {{ r.compositionManifestDigest ?? 'Not recorded' }}</td>
                <td>{{ r.evidenceMode }} · {{ r.evidenceReference }}<br />Sequence {{ r.sequence }} · <time [attr.datetime]="r.decidedAt">{{ r.decidedAt }}</time></td>
              </tr>
            }</tbody>
          </table></div>
        } @else { <p>No current package review decisions are recorded.</p> }
        @if (w.release; as r) {
          <dl class="facts">
            <dt>Candidate</dt><dd><a [routerLink]="['/app/releases', r.candidateId]">{{ r.candidateId }}</a> · {{ r.candidateStatus }} · {{ r.targetKind }} revision {{ r.targetRevision }} (candidate revision {{ r.candidateRevision }})</dd>
            <dt>Candidate manifest SHA-256</dt><dd><code>{{ r.manifestDigest }}</code></dd>
            <dt>External checkpoint</dt><dd><audit-status [value]="r.checkpointState" /> {{ r.checkpointId ?? 'No checkpoint recorded' }}@if (r.checkpointVerifiedAt) { · checked {{ r.checkpointVerifiedAt.slice(0, 16).replace('T', ' ') }} UTC }</dd>
            <dt>Checkpoint bound to candidate</dt><dd>{{ r.checkpointMatchesCandidate ? 'Yes' : 'No' }} · read-back matches manifest: {{ r.checkpointReadBackMatchesManifest ? 'Yes' : 'No' }}</dd>
            <dt>Release issue</dt><dd><audit-status [value]="r.issueState" />@if (r.releaseId) { {{ r.releaseId }} · {{ r.releasedAt?.slice(0, 16)?.replace('T', ' ') }} UTC }</dd>
            <dt>Delivery disposition</dt><dd>{{ r.deliveryDisposition | codeLabel }}</dd>
            @if (r.releaseManifestDigest) { <dt>Issued manifest SHA-256</dt><dd><code>{{ r.releaseManifestDigest }}</code></dd> }
            @if (r.releaseCheckpointId) { <dt>Issued checkpoint identity</dt><dd>{{ r.releaseCheckpointId }}</dd> }
          </dl>
          @if (r.issueState === 'NOT_ISSUED') { <p role="status">A candidate and checkpoint do not by themselves mean the package was released. This engagement has no persisted release record for the candidate.</p> }
          @if (r.issueState === 'RECONCILIATION_REQUIRED') { <p role="alert">The candidate, checkpoint, and persisted release facts do not agree. Review the exact candidate before taking a release action.</p> }
          @if (r.deliveryDisposition === 'AWAITING_AUTHORIZATION_OR_CONFIGURATION') {
            <p role="status" data-release-delivery-disposition>Release is issued; delivery is awaiting authorization or configuration. No provider delivery or recipient receipt is recorded.</p>
          }
          @if (r.deliveryDisposition === 'OUTCOME_UNCONFIRMED') {
            <p role="alert" data-release-delivery-disposition>Delivery outcome is unconfirmed. Do not treat a delivery intent as provider delivery or recipient receipt.</p>
          }
        } @else {
          <p>No release candidate is recorded for this engagement.</p>
        }
      </section>

      <section class="panel" aria-labelledby="deliverables-heading">
        <h2 id="deliverables-heading">Review, opinion and deliverables</h2>
        <h3>Third-party confirmations</h3><a [routerLink]="['/app/engagements',id(),'confirmations']">Open confirmation dashboard</a>
        <div class="table-scroll"><table aria-label="Confirmations dashboard">
          <thead><tr><th>Type</th><th>Respondent</th><th class="number">Amount</th><th>Monitoring</th><th>Critical</th><th><span class="sr-only">Action</span></th></tr></thead>
          <tbody>@for (c of w.confirmations; track c.caseId) {
            <tr><td>{{ c.type }}</td><td>{{ c.respondent }}</td><td class="number">{{ c.bookedAmount | money }} {{ c.currency }}</td>
              <td><audit-status [value]="c.monitoring" />{{ c.daysSinceDispatch !== null ? ' ' + c.daysSinceDispatch + ' day(s)' : '' }}</td><td>{{ c.critical ? 'Critical' : '—' }}</td>
              <td><a [routerLink]="['/app/engagements',id(),'confirmations']">Review criticality and evidence</a></td></tr>
          } @empty { <tr><td colspan="6">No confirmations are recorded.</td></tr> }</tbody>
        </table></div>

        @if (w.holdingLetter; as h) {
          <section aria-labelledby="holding-letter-heading">
            <h3 id="holding-letter-heading">Holding letter</h3>
            @if (h.issuedAt) {
              <p>Latest notice recorded <time [attr.datetime]="h.issuedAt">{{ h.issuedAt | utcTime }}</time>
                for {{ h.outstandingCount }} outstanding confirmation(s).</p>
            }
            <p>{{ h.message }}</p>
            @if (h.canDownload && h.deliverableId) {
              <a [href]="base() + '/holding-letter/' + h.deliverableId" download>Download management review copy</a>
              <p class="hint">Text file for review only. Downloading does not send the letter.</p>
            }
            @if (h.canRecord) {
              <button matButton="filled" (click)="recordHoldingLetter()" [disabled]="cmd.busy() || cmd.uncertain()">Record holding letter</button>
            }
          </section>
        }

        <h3>Summary Review Memorandum and Partner clearance</h3>
        <section aria-labelledby="workprogram-approval-heading" class="workprogram-approval">
          <h4 id="workprogram-approval-heading">Manager workprogramme approval</h4>
          <p>This is a distinct Manager approval of the current applicable programme after independent procedure review. It does not adopt a programme or replace Partner clearance.</p>
          @if (programBasis.loading()) { <p role="status">Loading the current applicable workprogramme set…</p> }
          @else if (programBasis.error()) { <p role="alert">The current review set could not be verified: {{ programBasis.error() }}</p> }
          @else if (programBasis.data(); as basis) {
            @if (basis.engagementId !== w.engagementId) { <p role="alert">The programme belongs to a different engagement. Refresh before approving.</p> }
            @else if (!basis.program) { <p role="alert">Approval blocked: no adopted workprogramme is available for this engagement.</p> }
            @else {
              <p>Current adopted programme: <strong>{{ basis.program.programCode }} v{{ basis.program.version }}</strong> · source <code>{{ basis.program.sourceHash }}</code> ·
                {{ applicableWorkprogrammes(basis).length }} applicable workprogramme(s) · {{ reviewedWorkprogrammes(basis) }} independently reviewed.</p>
              <div class="table-scroll"><table aria-label="Current applicable workprogramme review set">
                <thead><tr><th scope="col">Procedure</th><th scope="col">Workprogramme</th><th scope="col">Applicability</th><th scope="col">Independent review</th></tr></thead>
                <tbody>@for (p of applicableWorkprogrammes(basis); track p.sourceProcedureId) {
                  <tr><td>{{ p.sourceProcedureId }}</td><td>{{ p.title }}</td><td>{{ p.applicabilityStatus }}</td><td><audit-status [value]="p.status" /></td></tr>
                } @empty { <tr><td colspan="4">No currently applicable workprogrammes are available.</td></tr> }</tbody>
              </table></div>
              @if (unreviewedWorkprogrammes(basis).length) {
                <div role="alert"><strong>Approval blockers</strong><ul>@for (p of unreviewedWorkprogrammes(basis); track p.sourceProcedureId) {
                  <li>{{ p.sourceProcedureId }} — {{ p.title }}: independent review is {{ p.status }}.</li>
                }</ul></div>
              } @else if (applicableWorkprogrammes(basis).length === 0) {
                <p role="alert">Approval blocked: the current adopted programme has no applicable workprogrammes.</p>
              }
            }
          }
          @if (w.workprogramApproval?.hasApproval) {
            <p [attr.role]="w.workprogramApproval.isCurrent ? 'status' : 'alert'">
              Manager approval {{ w.workprogramApproval.isCurrent ? 'is current' : 'is stale and must be renewed' }}.
              @if (w.workprogramApproval.approvedAt; as approvedAt) { Recorded {{ approvedAt.slice(0, 16).replace('T', ' ') }} UTC. }
            </p>
          } @else { <p role="status">No aggregate Manager workprogramme approval is recorded.</p> }
          @if (w.workprogramApproval?.canApprove && !w.workprogramApproval.isCurrent) {
            <label>Manager rationale <textarea name="workprogramRationale" [(ngModel)]="f.workprogramRationale" rows="2" maxlength="2000" required></textarea></label>
            <label><input type="checkbox" name="workprogramReviewed" [(ngModel)]="f.workprogramReviewed" /> I reviewed the exact current applicable workprogramme set and its independent review states.</label>
            <button matButton="filled" (click)="approveWorkprograms()" [disabled]="cmd.busy() || !f.workprogramReviewed || !f.workprogramRationale.trim() || !canApproveCurrentWorkprograms()">
              Record Manager workprogramme approval
            </button>
          } @else if (!w.workprogramApproval?.canApprove && !w.workprogramApproval?.isCurrent) {
            <p role="status">This account is not authorized for the Manager approval action. The server rechecks Manager rank and engagement scope on submission.</p>
          }
        </section>
        <label>Reviewer recommendations <textarea name="rec" [(ngModel)]="f.recommendations" rows="2" maxlength="8000"></textarea></label>
        <button matButton="outlined" (click)="send(base() + '/srm', { recommendations: f.recommendations }, 'Summary Review Memorandum generated.')" [disabled]="cmd.busy()">Generate Summary Review Memorandum</button>
        @if (srm(w); as s) {
          <p>Latest SRM v{{ s.version }} is <strong>{{ s.current ? 'current' : 'stale' }}</strong>.</p>
          @if (w.memorandum; as memo) {
            <section aria-labelledby="memorandum-heading" data-memorandum>
              <h4 id="memorandum-heading">Memorandum, version {{ memo.version }}</h4>
              <p>{{ memo.recommendations }}</p>
              @for (part of memo.sections; track part.key) {
                <h5>{{ part.title }}</h5>
                @if (part.total) { <p>{{ part.total }}</p> }
                @if (part.lines.length) { <ul>@for (line of part.lines; track $index) { <li>{{ line.label }}: {{ line.detail }}</li> }</ul> }
                @else { <p>Nothing recorded.</p> }
                <a [routerLink]="'/app/engagements/' + id() + '/' + part.path">Open {{ part.title.toLowerCase() }}</a>
              }
            </section>
          }
          @if (w.partnerApproved && s.current && w.clearance?.summaryReviewMemorandumId === s.id) {
            <dl data-partner-clearance>
              <dt>Current Partner clearance</dt><dd><code>{{ w.clearance.id }}</code></dd>
              <dt>Cleared Summary Review Memorandum</dt><dd><code>{{ w.clearance.summaryReviewMemorandumId }}</code></dd>
              <dt>Engagement Partner user</dt><dd><code>{{ w.clearance.partnerUserId }}</code></dd>
              <dt>Cleared at</dt><dd>{{ w.clearance.clearedAt.slice(0, 16).replace('T', ' ') }} UTC</dd>
              @if (w.clearance.opinionEffect; as effect) {
                <dt>Effect of missing replies on the opinion</dt><dd>{{ label(effect) }} · {{ w.clearance.missingReplies }} critical confirmation(s) without a usable reply</dd>
                <dt>Reason</dt><dd>{{ w.clearance.opinionEffectRationale }}</dd>
              }
            </dl>
          } @else {
            <p>No current Partner clearance is established for this SRM.</p>
          }
          <div id="partner-clearance-basis" data-partner-clearance-basis>
            @if (w.partnerClearanceBasis; as basis) {
              @if (basis.unresolvedCriticalCount > 0) {
                <p role="alert">{{ basis.unresolvedCriticalCount }} of {{ basis.criticalCount }} registered critical confirmations remain unresolved.
                  <a [routerLink]="['/app/engagements', id(), 'confirmations']">Review critical confirmation evidence</a>.
                  A missing reply rules out an unmodified opinion, and other procedures cannot replace it.</p>
              } @else if (basis.criticalCount > 0) {
                <p role="status">No registered critical confirmations are outstanding on this snapshot. This does not itself record clearance.</p>
              } @else { <p role="status">No critical confirmations are registered on this snapshot. This does not itself record clearance.</p> }
              @switch (basis.status) {
                @case ('UNAVAILABLE') { <p role="status">Partner clearance is unavailable in the current engagement state.</p> }
                @case ('PARTNER_REQUIRED') { <p role="status">Only the effective Engagement Partner can record clearance.</p> }
                @case ('SRM_REQUIRED') { <p role="status">Refresh and review the current Summary Review Memorandum before recording clearance.</p> }
                @case ('UNRESOLVED_CRITICAL') { <p role="status">Approve each critical request, then record and review its outcome. You can decide the effect on the opinion after that.</p> }
                @case ('OPINION_EFFECT_REQUIRED') {
                  <fieldset data-opinion-effect>
                    <legend>Effect of the missing replies on the opinion</legend>
                    <p>The report then needs an engagement quality review before you can sign it. If a reply arrives, record the clearance again.</p>
                    <label>Opinion <select name="effect" [ngModel]="opinionEffect().opinion" (ngModelChange)="setOpinionEffect({ opinion: $event })" required>
                      <option value="">Choose an opinion</option>
                      <option value="QUALIFIED">{{ label('QUALIFIED') }}</option>
                      <option value="DISCLAIMER">{{ label('DISCLAIMER') }}</option>
                    </select></label>
                    <label>Reason for this effect <textarea name="effectReason" [ngModel]="opinionEffect().rationale" (ngModelChange)="setOpinionEffect({ rationale: $event })" rows="3" maxlength="2000" required></textarea></label>
                  </fieldset>
                }
              }
            } @else { <p role="status">Current Partner clearance evidence is unavailable. Refresh before continuing.</p> }
          </div>
          <label>Key risk areas reviewed <input name="risks" [(ngModel)]="f.risks" maxlength="2000" /></label>
          <label>Financial-statement notes reviewed <input name="notes" [(ngModel)]="f.notes" maxlength="2000" /></label>
          <button matButton="filled" type="button" aria-describedby="partner-clearance-basis" (click)="recordCurrentPartnerClearance()"
            [disabled]="cmd.busy() || !canRequestPartnerClearance(w, s.id)">Record Partner clearance</button>
        }

        <h3>Audit opinion</h3>
        <div class="inline-form">
          <label>Opinion <select name="op" [ngModel]="f.opinion" (ngModelChange)="selectOpinion($event)" [disabled]="!opinionScope()" required>
            <option value="">Choose an opinion</option>
            @for (t of availableOpinionTypes(); track t) { <option [value]="t">{{ label(t) }}</option> }
          </select></label>
          @if (f.opinion && f.opinion !== 'UNMODIFIED') {
            <label>Affected FSLI * <select name="focus" [ngModel]="f.focus" (ngModelChange)="selectOpinionArea($event)" required><option value="">Select from the approved reporting taxonomy</option>
              @for (a of w.opinionAreas; track a.id) { <option [value]="a.id">{{ a.code }} — {{ a.name }}</option> }</select></label>
            @if (!w.opinionAreas.length) { <p role="alert">Approve the applicable reporting taxonomy before recording a modified opinion.</p> }
          }
        </div>
        @if (f.opinion && f.opinion !== 'UNMODIFIED') {
          <label>{{ f.opinion === 'QUALIFIED' ? 'Basis for Qualified Opinion' : f.opinion === 'ADVERSE' ? 'Basis for Adverse Opinion' : 'Basis for Disclaimer of Opinion' }}
            <textarea name="basis" [(ngModel)]="f.basis" rows="3" maxlength="4000" required></textarea></label>
        }
        @if (!opinionScope()) {
          <p role="status" data-opinion-prerequisite>An offered Engagement Partner opinion and clearance of the current Summary Review Memorandum are required. A frozen file cannot be changed.</p>
        }
        <button matButton="filled" data-record-opinion (click)="recordOpinion()"
          [disabled]="cmd.busy() || cmd.uncertain() || !opinionRequest()">Record opinion (Engagement Partner)</button>
        @if (w.opinion; as o) {
          @if (srm(w); as currentSrm) {
            @if (w.partnerApproved && currentSrm.current && w.clearance?.summaryReviewMemorandumId === currentSrm.id && w.clearance.id === o.partnerClearanceId) {
              <dl class="facts" data-current-opinion>
                <dt>Current opinion</dt><dd><strong>{{ o.label }}</strong>{{ o.focusArea ? ' — ' + o.focusArea : '' }}</dd>
                <dt>Opinion decision ID</dt><dd><code>{{ o.id }}</code></dd>
                <dt>Partner clearance ID</dt><dd><code>{{ o.partnerClearanceId }}</code></dd>
                <dt>Deciding Partner user</dt><dd><code>{{ o.decidedByUserId }}</code></dd>
                <dt>Decided at</dt><dd><time [attr.datetime]="o.decidedAt">{{ o.decidedAt }}</time></dd>
              </dl>
            } @else { <p>No current opinion is established for the current Partner clearance.</p> }
          } @else { <p>No current opinion is established without a current Summary Review Memorandum.</p> }
        }

        <h3>Deliverables</h3>
        <p>The audit report appears here once the Partner records the opinion. The two letters to the client have their own pages.</p>
        <p class="actions"><a matButton="outlined" [routerLink]="['/app/engagements', id(), 'audit-fieldwork', 'unsigned-management-letter']">Management letter</a>
          <a matButton="outlined" [routerLink]="['/app/engagements', id(), 'completion', 'representation-letter']">Representation letter</a></p>
        @if (w.deliverables.length) {
          <div class="table-scroll" role="region" tabindex="0" aria-label="Scrollable generated deliverables"><table aria-label="Generated deliverables">
            <thead><tr><th>Document</th><th>Version</th><th>State</th><th>SHA-256</th><th><span class="sr-only">Actions</span></th></tr></thead>
            <tbody>@for (d of w.deliverables; track d.id) {
              <tr [attr.data-completion-deliverable]="d.id"><td><a [href]="'/api/deliverables/' + d.id + '/download'">{{ d.title }}</a><br /><small>Document ID: <code>{{ d.id }}</code></small></td><td>v{{ d.version }}{{ d.signatureKind === 'CERTIFICATE' ? ' certificate-signed' : d.signed ? ' signed (image only)' : '' }}@if (d.certificateSubject) { <small>{{ d.certificateSubject }}</small> }</td><td>{{ d.current ? 'Current' : 'Stale' }}</td><td><code>{{ d.contentSha256 }}</code></td>
                <td class="actions">
                  @if (!d.signed && d.kind === 'INDEPENDENT_AUDITORS_REPORT' && d.current && (w.reportSigning.method === 'IMAGE' || w.reportSigning.method === 'FIRM_FILE')) { <label>Report date (Doha) <input type="date" name="reportDate" required [(ngModel)]="f.reportDate" [max]="today" /></label>
                    <button matButton="filled" (click)="send('/api/ui/deliverables/' + d.id + '/sign', { reportDate: f.reportDate }, 'Report signed; the signed version, its date and its hash are recorded.')" [disabled]="cmd.busy() || !w.reportSigning.ready || !f.reportDate">{{ w.reportSigning.mode === 'CERTIFICATE' ? 'Sign with signature and firm certificate' : 'Sign with registered signature' }}</button> }
                  @if (d.signed && d.kind === 'INDEPENDENT_AUDITORS_REPORT') { <button matButton (click)="verifySignature(d.id)" [disabled]="verifying()" [attr.aria-label]="'Check the signature on ' + d.title + ' v' + d.version">Check signature</button> }
                </td></tr> }</tbody>
          </table></div>
          @if (w.reportSigning.ready && (w.reportSigning.method === 'CERTIFICATE' || w.reportSigning.method === 'PAPER_ORIGINAL')) {
            @for (d of w.deliverables; track d.id) {
              @if (!d.signed && d.current && d.kind === 'INDEPENDENT_AUDITORS_REPORT') {
                <audit-report-signing [deliverableId]="d.id" [title]="d.title" [version]="d.version" [method]="w.reportSigning.method" (recorded)="reportRecorded($event)" />
              }
            }
          }
        }
        @for (s of w.shared; track s.title) { @for (c of s.openComments; track c.id) {
          <div class="inline-form"><span>Client comment on {{ s.title }}: “{{ c.body }}”</span>
            <a matButton [routerLink]="['/app/engagements', id(), 'audit-fieldwork', 'unsigned-management-letter']">Answer on the page of the management letter</a></div> } }

        <h3 id="signed-representation">Signed representation letter</h3>
        <p>The client sends the signed letter through the portal. The Partner who leads the audit opens it and checks that the right person signed every page of the right version.</p>
        @for (scan of w.signedLetters; track scan.id) {
          <div [attr.data-signed-letter]="scan.id">
            <a [href]="'/api/representation-scans/' + scan.id + '/download'">Signed letter, {{ scan.managementSignatory }}, {{ scan.uploadedAt | dohaTime }}</a>
            <audit-status [value]="!scan.current ? 'STALE' : scan.verified ? 'VERIFIED' : scan.returnReason ? 'RETURNED' : 'PENDING_REVIEW'" />
            <p><small>Scan ID: <code>{{ scan.id }}</code> · source document: <code>{{ scan.deliverableId }}</code></small><br />SHA-256: <code>{{ scan.contentSha256 }}</code></p>
            @if (scan.returnReason) { <p>Sent back to the client: {{ scan.returnReason }}</p> }
            @if (scan.current && !scan.verified && !scan.returnReason) {
              <label>What you checked, or what the client has to correct <textarea [(ngModel)]="f.scanReason" [name]="'sr-' + scan.id" maxlength="2000"></textarea></label>
              <label><span><input type="checkbox" [(ngModel)]="f.scanReviewed" [name]="'sv-' + scan.id" /> I opened this file and checked the signature, the person and all pages.</span></label>
              <div class="actions"><button matButton="filled" (click)="send('/api/ui/representation-scans/' + scan.id + '/verify', { expectedSha256: scan.contentSha256, reason: f.scanReason.trim(), reviewed: f.scanReviewed }, 'The signed letter is checked and on file.')" [disabled]="cmd.busy() || !f.scanReviewed || f.scanReason.trim().length < 10">The letter is in order</button>
                <button matButton="outlined" (click)="send('/api/ui/representation-scans/' + scan.id + '/return', { expectedSha256: scan.contentSha256, reason: f.scanReason.trim(), reviewed: f.scanReviewed }, 'Sent back. The client sees your reason and sends a new copy.')" [disabled]="cmd.busy() || !f.scanReviewed || f.scanReason.trim().length < 10">Send it back to the client</button></div>
            }
          </div>
        } @empty { <p>The client has not sent a signed letter yet.</p> }

        <h3>Five-part final bundle</h3>
        <p>Signed report and certified financial statements; management letter; representation template and management-signed scan; correspondence audit trail; posted final balance fee note.</p>
        @if (w.bundles; as b) {
          <ul class="blockers">@for (x of b.blockers; track $index) { <li>{{ x }}</li> }</ul>
          @for (x of b.bundles; track x.id) { <p [attr.data-completion-bundle]="x.id"><a [href]="'/api/deliverable-bundles/' + x.id + '/download'">Download five-part final bundle</a><br />
            Bundle ID: <code>{{ x.id }}</code><br />SHA-256: <code>{{ x.sha256 }}</code><br />Assembled {{ x.assembledAt.slice(0, 16).replace('T', ' ') }} UTC</p> }
        }
        @if (signatureCheck(); as check) {
          <p [attr.role]="check.state === 'VALID' ? 'status' : 'alert'" data-signature-check><strong>{{ check.state === 'VALID' ? 'Signature valid' : check.state === 'ALTERED' ? 'Document changed after signing' : check.state === 'NOT_CERTIFICATE_SIGNED' ? 'Image-only signature' : 'Signature unreadable' }}.</strong>
            {{ check.message }}@if (check.subject) { Signed by {{ check.subject }}. }</p>
        }
        <p [attr.role]="w.reportSigning.ready ? null : 'alert'" data-report-signing><strong>Report signing: {{ signingMethods[w.reportSigning.method] }}{{ w.reportSigning.required ? ' (required)' : '' }}.</strong>
          {{ w.reportSigning.message }}@if (w.reportSigning.subject && w.reportSigning.notAfter) { Certificate: {{ w.reportSigning.subject }}, valid until {{ w.reportSigning.notAfter.slice(0, 10) }}. }</p>
        <label><span><input type="checkbox" name="stmts" [(ngModel)]="f.statementsReviewed" /> I reviewed the exact released financial statements for certification with this report.</span></label>
        <button matButton="filled" (click)="send(base() + '/bundle', { statementsReviewed: f.statementsReviewed }, 'Five-part final bundle assembled and available to the assigned client.')" [disabled]="cmd.busy() || !f.statementsReviewed || !w.bundles || w.bundles.blockers.length > 0">Assemble five-part bundle (Partner)</button>
        <h4>Partner signature specimen</h4>
        <p><small>A PNG image placed into the signed report as its visible signature. On its own it is not a cryptographic signature; when the firm certificate is configured the report is also certificate-signed.</small></p>
        <label>Signature PNG <input type="file" accept=".png" (change)="upload($event, '/api/ui/signatures', 'Signature specimen registered.')" /></label>
        <h4>Official firm seal</h4>
        <p><small>A firm-wide Partner or Administrator registers the approved seal. Each report retains the exact seal version used.</small></p>
        <label>Seal PNG <input type="file" accept=".png" (change)="upload($event, '/api/ui/firm-seal', 'Approved firm seal registered.')" /></label>
      </section>

      <section class="panel" aria-labelledby="records-heading">
        <h2 id="records-heading">File freeze and activity trail</h2>
        @if (w.pendingReleaseAssembly; as pending) {
          <div data-pending-assembly>
            <p>Final release is pending. The automatic freeze has not been scheduled.</p>
            @if (pending.status === 'UNVERIFIED' || !pending.dueAt) {
              <p role="alert">The signed approval could not be verified. Editing is restricted. Ask the Engagement Partner to check the authorization record.</p>
            } @else {
              <p>Assembly deadline for the authorized report <time [attr.datetime]="pending.dueAt">{{ pending.dueAt | dohaTime }}</time>.</p>
              @if (pending.status === 'OVERDUE') {
                <p role="alert">The assembly deadline has passed. Engagement notes and tasks are read-only. Ask the Engagement Partner and Records owner to review the pending release.</p>
              }
            }
          </div>
        } @else if (w.freeze; as fz) {
          <p><audit-status [value]="fz.state" />
            @if (fz.reportDate; as reportDate) { Report dated <time [attr.datetime]="reportDate">{{ reportDate }}</time>. }
            @if (fz.reportSignedAt; as signedAt) { Current report signature approved <time [attr.datetime]="signedAt">{{ signedAt | dohaTime }}</time>. }
            @else { A current report signature is not confirmed. }
            @if (fz.dueAt; as dueAt) {
              Recorded freeze deadline <time [attr.datetime]="dueAt">{{ dueAt | dohaTime }}</time>{{ fz.state === 'SCHEDULED' ? ' (' + fz.daysRemaining + ' day(s) remaining)' : '' }}.
            } @else { No automatic freeze deadline is recorded here. }
            @if (fz.frozenAt) { Local freeze recorded at <time [attr.datetime]="fz.frozenAt">{{ fz.frozenAt | dohaTime }}</time>. }</p>
          @if (fz.targetAt; as target) {
            <p data-file-target [attr.role]="fz.targetPassed ? 'alert' : null">{{ fz.targetPassed ? 'The firm’s own target for closing this file has passed:' : 'The firm’s own target for closing this file is' }} <time [attr.datetime]="target">{{ target | dohaTime }}</time>. The 60-day deadline stays the limit.</p>
          }
          @if (fz.signaturePolicyDueAt; as policyDueAt) {
            <p data-assembly-policy-date>{{ fz.reportDate ? 'Policy date, 60 days from the earlier of the report and signature dates:' : 'Signature-date policy target' }} <time [attr.datetime]="policyDueAt">{{ policyDueAt | dohaTime }}</time>. It does not reschedule the automatic freeze.</p>
            @if (fz.policyDueBeforeScheduled && fz.state !== 'FROZEN') {
              <p role="alert" data-assembly-date-review>The policy date is earlier than the recorded freeze deadline. Ask the Engagement Partner or Records owner to review both dates; do not use the later date as clearance.</p>
            }
          }
          <p><small>SharePoint read-only: <strong>{{ fz.externalReadOnly }}</strong>. {{ fz.externalReadOnly === 'BLOCKED_EXTERNAL' ? 'AuditSphere refuses changes to the frozen file; the SharePoint folder is not confirmed read-only until an authorized tenant change is observed.' : '' }}</small></p>
          <p data-retention-policy><small>The firm keeps engagement files for {{ fz.keepYears ?? 10 }} years. AuditSphere never deletes them automatically, an active legal hold blocks disposal, and any disposal needs written Partner approval.</small></p>
          @if (fz.overdue) {
            <div role="alert" data-freeze-overdue>
              <p><strong>The 60-day compliance archive freeze is OVERDUE.</strong>
                @if (fz.holdDeferred) { An active engagement hold defers the automatic freeze. }
                @if (fz.deadlineState) { Deadline state: <strong>{{ fz.deadlineState }}</strong>. }
                @if (fz.daysOverdue) { {{ fz.daysOverdue }} day(s) overdue. }</p>
              @if (fz.escalation) { <p>{{ fz.escalation }}</p> }
            </div>
          } @else if (fz.escalation) {
            <p role="status" data-freeze-escalation>{{ fz.escalation }}</p>
          }
          @if (fz.rearmable) {
            <div data-deadline-rearm>
              <p role="alert">The automatic freeze FAILED and the deadline remains overdue. An authorized Engagement Partner may rearm it for another attempt.</p>
              @if (readiness.data(); as r) {
                <label>Reason for rearming the compliance archive deadline <textarea name="rearmReason" [(ngModel)]="rearm.rationale" maxlength="2000" rows="2"></textarea></label>
                <button matButton="filled" (click)="rearmDeadline()" [disabled]="cmd.busy() || !rearm.rationale.trim()">Rearm archive freeze deadline</button>
              } @else if (readiness.error()) {
                <p role="alert">{{ readiness.error() }}</p>
              } @else { <p>Loading archive readiness…</p> }
            </div>
          }
          @if (fz.state === 'FROZEN') {
            <p><small>The original archive is terminal and remains read-only. Supplementary record requests and approvals are retained separately; they do not authorize edits to archived content.</small></p>
            <label>Reason for supplementary record <input name="amend" [(ngModel)]="f.amendment" maxlength="2000" /></label>
            <button matButton="outlined" (click)="send('/api/ui/engagements/' + w.engagementId + '/amendments', { reason: f.amendment }, 'Supplementary record request saved; the original archive remains read-only.')" [disabled]="cmd.busy()">Request supplementary record</button>
          }
          @for (a of fz.amendments; track a.id) {
            <div class="inline-form"><span>{{ a.reason }} — {{ a.closedAt ? 'closed supplement request' : a.openedAt ? 'approved supplement request' : 'awaiting Partner approval' }}</span>
              @if (!a.openedAt) { <button matButton (click)="send('/api/ui/amendments/' + a.id + '/approve', {}, 'Supplementary record request approved; the original archive remains read-only.')" [disabled]="cmd.busy()">Approve supplement request</button> }
              @else if (!a.closedAt) { <button matButton (click)="send('/api/ui/amendments/' + a.id + '/close', {}, 'Supplementary record request closed; the original archive remains read-only.')" [disabled]="cmd.busy()">Close supplement request</button> }</div>
          }
        } @else { <p>No current report signature or scheduled freeze is recorded here. An unsigned opinion does not start the assembly clock.</p> }
        <h3>Document locks</h3>
        @if (!w.pendingReleaseAssembly && !w.freeze) {
          <div class="inline-form">
            <label>Workpaper ID <input name="lock" [(ngModel)]="f.lockKey" maxlength="36" /></label>
            <button matButton="outlined" (click)="send('/api/ui/engagements/' + w.engagementId + '/locks', { documentKey: f.lockKey }, 'Document locked for you.')" [disabled]="cmd.busy() || !f.lockKey.trim()">Lock for editing</button>
          </div>
        }
        @for (l of w.locks; track l.id) {
          @if (l.documentKey === 'PORTAL_UPLOADS_FROZEN') {
            <p data-upload-freeze>Portal uploads frozen by {{ l.lockedBy }} on <time [attr.datetime]="l.lockedAt">{{ l.lockedAt | utcTime }}</time>.</p>
          } @else {
            <div class="inline-form"><span>{{ l.documentKey }} locked by {{ l.lockedBy }} since {{ l.lockedAt.slice(0, 16).replace('T', ' ') }}</span>
              <button matButton (click)="send('/api/ui/locks/' + l.id + '/release', {}, 'Lock released.')" [disabled]="cmd.busy()" [attr.aria-label]="'Release lock on ' + l.documentKey">Release</button></div>
          }
        }
        <h3>Activity trail</h3>
        <p><small>{{ w.trailCoverageNote }}</small></p>
        <label>Show <select name="kind" [ngModel]="kind()" (ngModelChange)="kind.set($event)"><option value="">All activity</option>
          @for (k of kinds(w.trail ?? []); track k) { <option [value]="k">{{ k | codeLabel }}</option> }</select></label>
        @if (w.trail; as t) {
          <div class="table-scroll"><table aria-label="Activity trail">
            <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
            <tbody>@for (e of filtered(t); track $index) { <tr><td>{{ e.at | dohaTime }}</td><td>{{ e.actor }}</td><td>{{ e.kind | codeLabel }}</td></tr> }</tbody>
          </table></div>
        } @else { <p>The activity trail is available to Managers, Partners and reviewers.</p> }
      </section>

      <section class="panel" aria-labelledby="rep-heading">
        <h2 id="rep-heading">Written representations</h2>
        <p>Management representation records are shown separately from their received status and any signed-letter evidence.</p>
        @for (r of w.representations; track r.id) {
          <article [attr.data-management-representation]="r.id">
            <p><strong>{{ r.code }}</strong> {{ r.title }}: {{ r.narrative }} <audit-status [value]="r.obtained ? 'OBTAINED' : 'PENDING'" /></p>
            <dl class="facts"><dt>Representation record ID</dt><dd><code>{{ r.id }}</code></dd>
              <dt>Signatory</dt><dd>{{ r.signatoryName ?? 'Not recorded' }}</dd>
              <dt>Obtained at</dt><dd>@if (r.obtainedAt; as obtainedAt) { <time [attr.datetime]="obtainedAt">{{ obtainedAt }}</time> } @else { Not recorded }</dd></dl>
          </article>
        }
        @empty { <p>No written representations recorded for this engagement.</p> }
      </section>
      <section class="panel" aria-labelledby="fs-heading">
        <h2 id="fs-heading">Final financial statements</h2>
        <dl class="facts"><dt>Package ID</dt><dd>{{ w.packageId ?? 'None' }}</dd><dt>Package status</dt><dd>{{ w.packageStatus | codeLabel }}</dd>
          <dt>Partner approval</dt><dd>{{ w.partnerApproved ? 'Current approval' : 'Current approval not established' }}</dd>
          <dt>Recorded EQR case status</dt><dd>{{ w.eqrStatus | codeLabel }}</dd></dl>
        @if (w.eqrStatusDetail) { <p role="status" data-eqr-status-detail>{{ w.eqrStatusDetail }}</p> }
      </section>
      @if (w.serviceRouteAvailability.supported && w.canRecordEqrApplicability === true) {
        <audit-eqr-applicability [engagementId]="w.engagementId" (decisionRecorded)="ws.reload()" />
      } @else if (w.serviceRouteAvailability.supported && w.eqrStatus !== 'NOT_ASSIGNED') {
        <button matButton type="button" [attr.aria-expanded]="applicabilityHistoryOpen(w.engagementId)" (click)="toggleApplicabilityHistory(w.engagementId)">
          {{ applicabilityHistoryOpen(w.engagementId) ? 'Hide' : 'View' }} recorded applicability decisions
        </button>
        @if (applicabilityHistoryOpen(w.engagementId)) { <audit-eqr-applicability [engagementId]="w.engagementId" [readOnly]="true" /> }
      }
      @if (w.eqrStatus === 'NOT_ASSIGNED' || w.eqrStatus === 'NOT_REQUIRED') {
        <section class="panel" aria-labelledby="eqr-unassigned-heading">
          <h2 id="eqr-unassigned-heading">Independent EQR review</h2>
          @if (w.eqrStatus === 'NOT_ASSIGNED') {
            <p>No EQR case is assigned. Whether one is needed is not established until the quality partner records a decision.</p>
          } @else if (!w.eqrStatusDetail) {
            <p>No independent review action is available from this workspace.</p>
          }
        </section>
      } @else if (w.serviceRouteAvailability.supported) {
        <audit-eqr-decision [engagementId]="w.engagementId" [caseStatus]="w.eqrStatus" (decisionRecorded)="refreshCompletion($event)" />
      }
      @if (w.freeze; as fz) {
        @if (!w.pendingReleaseAssembly && fz.dueAt && (fz.state === 'SCHEDULED' || fz.state === 'OVERDUE') && readiness.error() !== partnerOnlyMessage) {
          <section class="panel" aria-labelledby="early-lock-heading">
            <h2 id="early-lock-heading">Early compliance lock (STE 4.4.3)</h2>
            <p>@if (fz.state === 'OVERDUE') { <strong>Deadline overdue:</strong> <time [attr.datetime]="fz.dueAt">{{ fz.dueAt | dohaTime }}</time> has elapsed without a committed local freeze. } @else { Scheduled freeze <time [attr.datetime]="fz.dueAt">{{ fz.dueAt | dohaTime }}</time>, with {{ fz.daysRemaining }} day(s) remaining. } A Partner may lock it earlier once the final release and archive readiness are reviewed.</p>
            <p>Provider protection status: <strong>{{ fz.externalReadOnly }}</strong>. The AuditSphere lock does not by itself make the provider copy read-only.</p>
            @if (readiness.data(); as r) {
              <p>Archive readiness at countdown revision {{ r.revision }}: <audit-status [value]="r.state" /></p>
              @if (r.blockers.length > 0) {
                <ul>@for (b of r.blockers; track b) { <li>{{ b }}</li> }</ul>
                <p>Resolve these blockers before the file can be locked early.</p>
              } @else if (r.archiveReadinessDigest) {
                <p><small>Reviewed readiness digest: <code>{{ r.archiveReadinessDigest }}</code></small></p>
                <p><strong>Warning:</strong> an early lock takes effect immediately. The archive becomes permanently read-only in AuditSphere. A supplementary-record request and its approval do not reopen the archive.</p>
                <label><input type="checkbox" name="lockConfirm" [(ngModel)]="early.confirmed" /> I confirm the file is complete and I am locking it now as the Engagement Partner.</label>
                <label>Reason for the early lock <textarea name="lockReason" [(ngModel)]="early.rationale" maxlength="2000" rows="2"></textarea></label>
                <button matButton="filled" (click)="lockEarly(r)" [disabled]="cmd.busy() || !early.confirmed || !early.rationale.trim()">Lock audit file early</button>
              }
              <button matButton="outlined" (click)="readiness.reload()" [disabled]="cmd.busy()">Refresh archive readiness</button>
            } @else if (readiness.error()) {
              <p role="alert">{{ readiness.error() }}</p>
            } @else {
              <p>Loading archive readiness…</p>
            }
          </section>
        }
      }

      <section class="panel" aria-labelledby="actions-heading">
        <h2 id="actions-heading">Actions</h2>
        <p class="actions">
          @if (w.releaseCandidateId) { <a matButton="filled" [routerLink]="['/app/releases', w.releaseCandidateId]">View release candidate</a> }
          @else if (w.canPrepareRelease && w.packageId) { <button matButton="filled" (click)="send(base() + '/release-candidate', { packageId: w.packageId }, 'Release candidate prepared from the exact reviewed package.')" [disabled]="cmd.busy()">{{ cmd.busy() ? 'Preparing…' : 'Prepare release candidate' }}</button> }
          @if (w.packageId) { <a matButton="outlined" [routerLink]="['/app/accounting/packages', w.packageId]">Open financial package</a> }
          <a matButton [routerLink]="['/app/engagements', w.engagementId]">Back to engagement</a>
        </p>
      </section>
    }
    <audit-command-message [message]="cmd.message()" [failed]="cmd.failed()" />
    }
  `,
})
export class EngagementCompletion {
  private readonly api = inject(Api);
  readonly id = routeGuid();
  readonly nativeVarianceRoute = inject(ActivatedRoute).snapshot?.data?.['nativeVarianceOnly'] === true;
  private readonly nativeVarianceState = signal(false);
  readonly nativeVariance = computed(() => this.nativeVarianceRoute || this.nativeVarianceState());
  readonly ws = this.api.resource(() => (!this.nativeVarianceRoute && this.id() ? `/api/ui/engagements/${this.id()}/completion` : null), decodeCompletion,
    'Sign in with an authorized internal staff identity assigned to this engagement to view its completion checklist.');
  readonly programBasis = this.api.resource(() => (!this.nativeVarianceRoute && this.id() ? `/api/ui/engagements/${this.id()}/fieldwork` : null), fieldworkBasis,
    'The applicable workprogramme review set is available only within the authorized engagement scope.');
  readonly cmd = new CommandState(this.api);
  readonly kind = signal('');
  /** Only what really happened in this file, so a choice never gives an empty list. */
  kinds(t: NonNullable<Completion['trail']>): string[] { return [...new Set(t.map(e => e.kind))].sort(); }
  /** Shown for a 403/404 readiness response: the early-lock control is then hidden for this user. */
  readonly partnerOnlyMessage = 'Only the Engagement Partner in scope can review archive readiness for an early lock.';
  readonly readiness = this.api.resource(() => {
    const workspace = this.ws.data();
    const freeze = workspace?.pendingReleaseAssembly ? null : workspace?.freeze;
    return this.id() && freeze?.dueAt && (freeze.state === 'SCHEDULED' || freeze.state === 'OVERDUE')
      ? `/api/ui/engagements/${this.id()}/early-lock/readiness` : null;
  }, archiveReadiness, this.partnerOnlyMessage);
  early = { confirmed: false, rationale: '' };
  rearm = { rationale: '' };
  protected readonly signingMethods = { IMAGE: 'signature image only', FIRM_FILE: 'firm certificate', PAPER_ORIGINAL: 'paper original', CERTIFICATE: 'certificate of the Partner' };
  readonly today = dohaToday();
  f = { reportDate: dohaToday(), recommendations: '', risks: '', notes: '', opinion: '', focus: '', basis: '', scanReason: '', scanReviewed: false,
    statementsReviewed: false, amendment: '', lockKey: '', workprogramRationale: '', workprogramReviewed: false };

  private readonly opinionProjectionOwner = signal<{ projection: Completion; viewer: string } | null>(null);
  private opinionDraftScope: string | null = null;
  private selectedOpinionArea: string | null = null;
  readonly availableOpinionTypes = computed(() =>
    [...new Set((this.ws.data()?.opinionTypes ?? []).filter((type) => Object.hasOwn(OPINION_LABELS, type)))]);
  readonly opinionScope = computed(() => {
    const w = this.ws.data(), owner = this.opinionProjectionOwner(), viewer = this.eqrContext();
    if (!w || !viewer || !owner || owner.projection !== w || owner.viewer !== viewer ||
        w.engagementId.toLowerCase() !== this.id() || !this.availableOpinionTypes().length || w.freeze?.state === 'FROZEN') return null;
    const srm = this.srm(w), clearance = w.clearance;
    if (!w.partnerApproved || !srm?.current || !clearance || clearance.summaryReviewMemorandumId !== srm.id || !/^[0-9a-f]{64}$/i.test(srm.contentSha256)) return null;
    // This only binds the visible draft. The server must still establish professional authority and current Records writability.
    return JSON.stringify([viewer, w.engagementId, srm.id, srm.version, srm.contentSha256,
      clearance.id, clearance.partnerUserId, clearance.clearedAt, this.availableOpinionTypes()]);
  });

  private readonly eqrReceipt = signal<{ context: string; decisionId: string } | null>(null);
  /** The Partner's decision on missing critical replies, discarded when the engagement or its evidence changes. */
  protected readonly opinionEffect = linkedSignal<string, { opinion: string; rationale: string }>({
    source: () => { const w = this.ws.data(); return JSON.stringify([w?.engagementId, w?.clearance?.id, w?.partnerClearanceBasis]); },
    computation: () => ({ opinion: '', rationale: '' }),
  });
  protected setOpinionEffect(change: Partial<{ opinion: string; rationale: string }>): void {
    this.opinionEffect.update(value => ({ ...value, ...change }));
  }
  protected canRequestPartnerClearance(w: Completion, srmId: string): boolean {
    const basis = w.partnerClearanceBasis;
    if (!w.serviceRouteAvailability.supported || w.engagementId.toLowerCase() !== this.id() || basis?.currentSrmId !== srmId ||
        w.freeze?.state === 'FROZEN') return false;
    if (basis.status === 'READY_TO_REQUEST') return basis.unresolvedCriticalCount === 0;
    const effect = this.opinionEffect();
    return basis.status === 'OPINION_EFFECT_REQUIRED' && basis.unresolvedCriticalCount > 0 && !!effect.opinion && effect.rationale.trim().length >= 10;
  }
  protected async recordCurrentPartnerClearance(): Promise<void> {
    const w = this.ws.data(), srm = w ? this.srm(w) : null;
    if (!w || !srm?.current || !this.canRequestPartnerClearance(w, srm.id) || this.cmd.busy()) return;
    const effect = this.opinionEffect();
    await this.send(this.base() + '/clearance', { srmId: srm.id, keyRiskAreasComment: this.f.risks, notesComment: this.f.notes,
      ...(w.partnerClearanceBasis?.status === 'OPINION_EFFECT_REQUIRED' && { confirmationEffect: { opinion: effect.opinion, rationale: effect.rationale.trim() } }),
    }, 'Partner clearance recorded.');
  }
  private readonly applicabilityHistorySession = inject(SessionService);
  private readonly openApplicabilityHistory = signal<{ staff: string; engagementId: string } | null>(null);
  protected applicabilityHistoryOpen(engagementId: string): boolean {
    const open = this.openApplicabilityHistory();
    return !!open && open.engagementId === engagementId && open.staff === this.applicabilityHistorySession.staffScopeKey();
  }
  protected toggleApplicabilityHistory(engagementId: string): void {
    const staff = this.applicabilityHistorySession.staffScopeKey();
    this.openApplicabilityHistory.set(!staff || this.applicabilityHistoryOpen(engagementId) ? null : { staff, engagementId });
  }

  private receiptContext: string | null = null;
  readonly confirmedEqrDecision = computed(() => {
    const receipt = this.eqrReceipt();
    return receipt && receipt.context === this.eqrContext() ? receipt.decisionId : null;
  });

  private eqrContext(): string | null {
    const actor = this.signatureSession.current(), id = this.id();
    return actor?.staff && id ? `${actor.firmId.toLowerCase()}:${actor.userId.toLowerCase()}:${actor.generation}:${this.signatureSession.invalidation()}:${id.toLowerCase()}` : null;
  }

  base(): string { return `/api/ui/engagements/${this.id()}/completion`; }
  refreshCompletion(result: { engagementId: string; decisionId: string }): void {
    const context = this.eqrContext();
    if (!context || this.id()?.toLowerCase() !== result.engagementId.toLowerCase() ||
        this.ws.data()?.engagementId.toLowerCase() !== result.engagementId.toLowerCase()) return;
    this.receiptContext = context;
    this.eqrReceipt.set({ context, decisionId: result.decisionId });
    this.ws.reload();
  }
  label(t: string): string { return OPINION_LABELS[t] ?? t; }
  srm(w: Completion) { return w.deliverables.filter((d) => d.kind === 'SUMMARY_REVIEW_MEMORANDUM').sort((a, b) => b.version - a.version)[0] ?? null; }
  private clearOpinionDraft(): void {
    this.opinionDraftScope = null;
    this.selectedOpinionArea = null;
    Object.assign(this.f, { opinion: '', focus: '', basis: '' });
  }
  selectOpinion(type: string): void {
    this.clearOpinionDraft();
    const scope = this.opinionScope();
    if (!scope || !this.availableOpinionTypes().includes(type)) return;
    this.f.opinion = type;
    this.opinionDraftScope = scope;
  }
  private opinionAreaAt(id: string) {
    const options = this.ws.data()?.opinionAreas.filter((area) => area.id === id) ?? [];
    return options.length === 1 ? options[0] : null;
  }
  private opinionAreaKey(area: { id: string; code: string; name: string }) {
    return JSON.stringify([area.id, area.code, area.name]);
  }
  selectOpinionArea(id: string): void {
    this.f.focus = '';
    this.selectedOpinionArea = null;
    if (!this.opinionDraftScope || this.opinionScope() !== this.opinionDraftScope || this.f.opinion === 'UNMODIFIED') return;
    const selected = this.opinionAreaAt(id);
    if (!selected) return;
    this.f.focus = selected.id;
    this.selectedOpinionArea = this.opinionAreaKey(selected);
  }
  opinionRequest() {
    const scope = this.opinionScope(), type = this.f.opinion;
    if (!scope || scope !== this.opinionDraftScope || !this.availableOpinionTypes().includes(type)) return null;
    if (type === 'UNMODIFIED') return { opinionType: type, focusArea: null, basis: null };
    const selected = this.opinionAreaAt(this.f.focus), basis = serverTrim(this.f.basis);
    if (!selected || this.opinionAreaKey(selected) !== this.selectedOpinionArea || !basis || basis.length > 4000) return null;
    return { opinionType: type, focusArea: selected.id, basis };
  }
  async recordOpinion(): Promise<void> {
    const request = this.opinionRequest(), viewer = this.eqrContext();
    if (!request || !viewer || this.cmd.busy() || this.cmd.uncertain()) return;
    const url = this.base() + '/opinion';
    this.clearOpinionDraft();
    await this.cmd.run(url, request, 'Opinion request accepted. Refreshing the recorded decision.');
    if (this.eqrContext() === viewer) this.ws.reload();
  }
  obtained(w: Completion): number { return w.representations.filter((r) => r.obtained).length; }
  filtered(t: NonNullable<Completion['trail']>) { const k = this.kind(); return k ? t.filter((e) => e.kind === k) : t; }
  applicableWorkprogrammes(basis: ReturnType<typeof fieldworkBasis>) { return basis.procedures.filter((p) => p.applicabilityStatus === 'APPLICABLE'); }
  reviewedWorkprogrammes(basis: ReturnType<typeof fieldworkBasis>) { return this.applicableWorkprogrammes(basis).filter((p) => p.status === 'REVIEWED').length; }
  unreviewedWorkprogrammes(basis: ReturnType<typeof fieldworkBasis>) { return this.applicableWorkprogrammes(basis).filter((p) => p.status !== 'REVIEWED'); }
  canApproveCurrentWorkprograms(): boolean {
    const state = this.programBasis.data();
    return !!state && state.engagementId === this.id() && !!state.program && state.canManageFieldwork &&
      this.applicableWorkprogrammes(state).length > 0 && this.unreviewedWorkprogrammes(state).length === 0;
  }
  async approveWorkprograms(): Promise<void> {
    const approval = this.ws.data()?.workprogramApproval;
    if (!approval?.canApprove || approval.isCurrent || !this.f.workprogramReviewed || !this.f.workprogramRationale.trim() || !this.canApproveCurrentWorkprograms()) return;
    await this.cmd.run(this.base() + '/workprogram-approval', { rationale: this.f.workprogramRationale.trim() },
      'Manager workprogramme approval submitted. Refreshing the current approval and SRM state from the server.');
    this.ws.reload();
    this.programBasis.reload();
  }
  protected reportRecorded(message: string): void { this.cmd.failed.set(false); this.cmd.message.set(message); this.ws.reload(); }
  send(url: string, body: unknown, ok: string): void { void this.cmd.run(url, body, ok).finally(() => this.ws.reload()); }
  readonly signatureCheck = signal<ReturnType<typeof decodeSignatureCheck> | null>(null);
  readonly verifying = signal(false);
  private readonly signatureSession = inject(SessionService);
  private readonly varianceSession = inject(SessionService);
  readonly varianceForm = { accountArea: '', periodReference: '', procedureId: '', expectedAmount: '', actualAmount: '',
    investigationThreshold: '', currency: '', explanation: '', evidenceReferences: '' };
  readonly varianceState = signal<VarianceState | null>(null);
  readonly variancePreview = signal<VariancePreview | null>(null);
  readonly variancePending = signal<VariancePending | null>(null);
  readonly varianceRecoveryUnavailable = signal(false);
  readonly varianceError = signal('');
  readonly varianceMessage = signal('');
  readonly varianceLoading = signal(false);
  readonly varianceBusy = signal(false);
  varianceAssent = false;
  private varianceActorIdentity = '';
  private varianceOperation = 0;
  private varianceLoadedState: VarianceState | null = null;
  private varianceIntent: VarianceIntent | null = null;
  readonly varianceBasisCurrent = signal(true);
  private readonly signatureLifetime = inject(DestroyRef);
  private signatureRequest = 0;
  private signatureDestroyed = false;
  constructor() {
    effect(() => {
      const projection = this.ws.data(), viewer = this.eqrContext();
      untracked(() => {
        // Changing the session never assigns an older loaded response to the new viewer.
        if (projection !== this.opinionProjectionOwner()?.projection)
          this.opinionProjectionOwner.set(projection && viewer ? { projection, viewer } : null);
        if (this.opinionDraftScope && this.opinionDraftScope !== this.opinionScope()) this.clearOpinionDraft();
      });
    });
    effect(() => {
      const id = this.id()?.toLowerCase() ?? '';
      const actor = this.varianceSession.current();
      const invalidation = this.varianceSession.invalidation();
      untracked(() => this.resetVarianceContext(id, actor, invalidation));
    });
    effect(() => {
      const context = this.eqrContext();
      untracked(() => {
        if (context !== this.receiptContext) {
          this.receiptContext = context;
          this.eqrReceipt.set(null);
        }
      });
    });
    this.signatureLifetime.onDestroy(() => { this.signatureDestroyed = true; ++this.signatureRequest; this.signatureCheck.set(null); });
    effect(() => {
      this.id(); this.ws.data(); this.signatureSession.current(); this.signatureSession.invalidation();
      untracked(() => { ++this.signatureRequest; this.signatureCheck.set(null); this.verifying.set(false); });
    });
  }
  private varianceStorageKey(owner: { firmId: string; userId: string; engagementId: string }): string {
    return `auditsphere-variance-pending-v1:${owner.firmId.toLowerCase()}:${owner.userId.toLowerCase()}:${owner.engagementId.toLowerCase()}`;
  }
  private varianceOwner() {
    const actor = this.varianceSession.current(), engagementId = this.id()?.toLowerCase() ?? '';
    return actor?.staff && guidPattern.test(engagementId) ? { firmId: actor.firmId.toLowerCase(), userId: actor.userId.toLowerCase(),
      generation: actor.generation, epoch: this.varianceSession.invalidation(), engagementId } : null;
  }
  private varianceContext(owner = this.varianceOwner()): string {
    return owner ? `${owner.firmId}:${owner.userId}:${owner.generation}:${owner.epoch}:${owner.engagementId}` : '';
  }
  private varianceIsCurrent(operation: number, context: string): boolean {
    return operation === this.varianceOperation && context !== '' && context === this.varianceActorIdentity &&
      context === this.varianceContext() && !this.signatureDestroyed;
  }
  private clearVarianceDisplay(message = ''): void {
    ++this.varianceOperation;
    this.varianceState.set(null); this.nativeVarianceState.set(false); this.variancePreview.set(null); this.varianceLoadedState = null; this.varianceIntent = null;
    this.varianceAssent = false; this.varianceLoading.set(false); this.varianceBusy.set(false); this.varianceError.set(''); this.varianceMessage.set(message);
  }
  private resetVarianceContext(engagementId: string, actor: ReturnType<SessionService['current']>, epoch: number): void {
    const next = actor?.staff && guidPattern.test(engagementId)
      ? `${actor.firmId.toLowerCase()}:${actor.userId.toLowerCase()}:${actor.generation}:${epoch}:${engagementId}` : '';
    if (next === this.varianceActorIdentity) return;
    this.varianceActorIdentity = next;
    this.clearVarianceDisplay(next ? '' : 'Sign in with an authorized internal staff identity to load an exact variance basis.');
    Object.assign(this.varianceForm, { accountArea: '', periodReference: '', procedureId: '', expectedAmount: '', actualAmount: '',
      investigationThreshold: '', currency: '', explanation: '', evidenceReferences: '' });
    this.varianceBasisCurrent.set(true);
    this.variancePending.set(null); this.varianceRecoveryUnavailable.set(false);
    const owner = actor?.staff && guidPattern.test(engagementId)
      ? { firmId: actor.firmId.toLowerCase(), userId: actor.userId.toLowerCase(), engagementId } : null;
    if (!owner) return;
    try {
      const raw = sessionStorage.getItem(this.varianceStorageKey(owner));
      if (raw === null) return;
      const pending: unknown = JSON.parse(raw);
      if (!pending || typeof pending !== 'object') throw new Error('invalid');
      const p = pending as Partial<VariancePending>;
      if (p.version !== 2 || p.firmId !== owner.firmId || p.actorId !== owner.userId || p.engagementId !== owner.engagementId ||
          !['PREPARE', 'REVIEW'].includes(p.action ?? '') || !guidPattern.test(p.requestId ?? '') || !/^[0-9a-f]{64}$/.test(p.requestHash ?? '') ||
          !isCanonicalLong(p.actorEpoch ?? '') || !isCanonicalLong(p.expectedRevision ?? '') ||
          !/^[0-9a-f]{64}$/.test(p.reviewBasis ?? '') || typeof p.accountArea !== 'string' || p.accountArea.length > 80 ||
          typeof p.periodReference !== 'string' || p.periodReference.length > 60 ||
          (p.varianceId !== null && p.varianceId !== undefined && !guidPattern.test(p.varianceId)) ||
          (p.basisContentHash !== null && !/^[0-9a-f]{64}$/.test(p.basisContentHash ?? '')) ||
          !/^[0-9a-f]{64}$/.test(p.resultContentHash ?? '')) throw new Error('invalid');
      this.variancePending.set(p as VariancePending);
    } catch {
      this.varianceRecoveryUnavailable.set(true);
      this.varianceError.set('The saved variance request reference cannot be verified. No new request will be sent.');
    }
  }
  varianceSelectionChanged(): void {
    this.clearVarianceDisplay();
    Object.assign(this.varianceForm, { procedureId: '', expectedAmount: '', actualAmount: '', investigationThreshold: '',
      currency: '', explanation: '', evidenceReferences: '' });
    this.varianceBasisCurrent.set(true);
  }
  loadPendingVarianceScope(): Promise<boolean> {
    const pending = this.variancePending();
    if (!pending || this.varianceBusy()) return Promise.resolve(false);
    this.varianceForm.accountArea = pending.accountArea; this.varianceForm.periodReference = pending.periodReference;
    Object.assign(this.varianceForm, { procedureId: '', expectedAmount: '', actualAmount: '', investigationThreshold: '',
      currency: '', explanation: '', evidenceReferences: '' });
    this.clearVarianceDisplay(); this.varianceBasisCurrent.set(true);
    return this.loadVarianceState();
  }
  clearVarianceAssent(): void {
    const invalidatingPreviewRequest = !this.variancePreview() && this.varianceBusy();
    ++this.varianceOperation;
    this.variancePreview.set(null); this.varianceIntent = null; this.varianceAssent = false;
    if (invalidatingPreviewRequest) this.varianceBusy.set(false);
  }
  private selectedVarianceScope(): { accountArea: string; periodReference: string } | null {
    const accountArea = serverTrim(this.varianceForm.accountArea).toUpperCase();
    const periodReference = serverTrim(this.varianceForm.periodReference).toUpperCase();
    return accountArea.length > 0 && accountArea.length <= 80 && periodReference.length > 0 && periodReference.length <= 60
      ? { accountArea, periodReference } : null;
  }
  async loadVarianceState(): Promise<boolean> {
    const owner = this.varianceOwner(), scope = this.selectedVarianceScope();
    if (!owner || !scope || this.varianceLoading()) return false;
    this.clearVarianceDisplay();
    const operation = this.varianceOperation, context = this.varianceContext(owner);
    this.varianceLoading.set(true);
    try {
      const decoded = await this.api.get(`/api/ui/engagements/${owner.engagementId}/completion/variance-investigations/state?accountArea=${encodeURIComponent(scope.accountArea)}&periodReference=${encodeURIComponent(scope.periodReference)}`, (raw, path) => {
        const state = varianceStateDecoder(raw, path);
        const flags = raw as Record<string, unknown>;
        const hasCapability = 'nativeReviewedManualEvidenceOnly' in flags || 'declaredAmounts' in flags;
        const native = flags['nativeReviewedManualEvidenceOnly'] === true && flags['declaredAmounts'] === true;
        if ((hasCapability || this.nativeVarianceRoute) && !native)
          throw new Error('Current reviewed supplemental variance scope is unavailable.');
        return { state, native };
      });
      if (!this.varianceIsCurrent(operation, context)) return false;
      const { state, native } = decoded;
      this.nativeVarianceState.set(native);
      if (native) this.varianceForm.procedureId = '';
      if (state.engagementId.toLowerCase() !== owner.engagementId || state.accountArea !== scope.accountArea || state.periodReference !== scope.periodReference ||
          !isCanonicalLong(state.expectedRevision) || state.expectedRevision !== (state.record?.revision ?? '0') || !/^[0-9a-f]{64}$/.test(state.reviewBasis) ||
          state.record && !this.validVarianceRecord(state.record, state)) throw new Error('The server returned a variance basis for a different scope or unsupported revision.');
      this.varianceState.set(state); this.varianceLoadedState = state;
      this.varianceBasisCurrent.set(true);
      this.varianceForm.accountArea = scope.accountArea; this.varianceForm.periodReference = scope.periodReference;
      this.varianceError.set('');
      return true;
    } catch (error) {
      if (this.varianceIsCurrent(operation, context)) this.varianceError.set(error instanceof Error ? error.message : 'The exact variance basis could not be verified.');
      return false;
    } finally { if (this.varianceIsCurrent(operation, context)) this.varianceLoading.set(false); }
  }
  varianceInputsValid(): boolean {
    const amount = (value: string, nonnegative = false) => /^-?\d{1,13}(?:\.\d{1,6})?$/.test(value.trim()) && (!nonnegative || !value.trim().startsWith('-'));
    const references = this.varianceForm.evidenceReferences.split(/\r?\n/).map(serverTrim).filter(Boolean);
    return !!this.varianceState() && this.varianceState() === this.varianceLoadedState && !this.variancePending() && !this.varianceRecoveryUnavailable() &&
      this.varianceState()!.canPrepare && amount(this.varianceForm.expectedAmount) && amount(this.varianceForm.actualAmount) &&
      amount(this.varianceForm.investigationThreshold, true) && /^[A-Za-z]{3}$/.test(serverTrim(this.varianceForm.currency)) &&
      (this.nativeVariance() ? references.length > 0 : !serverTrim(this.varianceForm.procedureId) || guidPattern.test(serverTrim(this.varianceForm.procedureId))) &&
      serverTrim(this.varianceForm.explanation).length <= 4000 && references.length <= 100 && references.every(x => x.length <= 2000) &&
      new Set(references).size === references.length;
  }
  private varianceRequestId(): string { return crypto.randomUUID(); }
  private async previewVariance(action: 'PREPARE' | 'REVIEW'): Promise<void> {
    const owner = this.varianceOwner(), state = this.varianceState(), scope = this.selectedVarianceScope();
    if (!owner || !state || state !== this.varianceLoadedState || !scope || this.variancePending() || this.varianceRecoveryUnavailable() || this.varianceBusy() ||
        state.engagementId.toLowerCase() !== owner.engagementId || state.accountArea !== scope.accountArea || state.periodReference !== scope.periodReference ||
        action === 'PREPARE' && !this.varianceInputsValid() || action === 'REVIEW' && (!state.canReview || !state.record)) return;
    const operation = ++this.varianceOperation, context = this.varianceContext(owner);
    this.varianceBusy.set(true); this.varianceError.set(''); this.varianceMessage.set(''); this.variancePreview.set(null); this.varianceAssent = false;
    const fields = action === 'PREPARE' ? { procedureId: this.nativeVariance() ? null : serverTrim(this.varianceForm.procedureId) || null, accountArea: scope.accountArea,
      periodReference: scope.periodReference, expectedAmount: this.varianceForm.expectedAmount.trim(), actualAmount: this.varianceForm.actualAmount.trim(),
      investigationThreshold: this.varianceForm.investigationThreshold.trim(), currency: serverTrim(this.varianceForm.currency).toUpperCase(),
      explanation: serverTrim(this.varianceForm.explanation) || null,
      evidenceReferences: this.varianceForm.evidenceReferences.split(/\r?\n/).map(serverTrim).filter(Boolean) } : null;
    const body = { requestId: this.varianceRequestId(), expectedRevision: state.expectedRevision, reviewBasis: state.reviewBasis, fields };
    try {
      const url = action === 'PREPARE' ? `/api/ui/engagements/${owner.engagementId}/completion/variance-investigations/prepare/preview`
        : `/api/ui/engagements/${owner.engagementId}/completion/variance-investigations/${state.record!.id}/review/preview`;
      const outcome = await this.api.command<VariancePreview>(url, body);
      if (!this.varianceIsCurrent(operation, context)) return;
      if (!outcome.ok) { this.varianceError.set(outcome.message); return; }
      const preview = decode(variancePreviewDecoder, outcome.value);
      if (preview.requestId !== body.requestId || preview.action !== action || !/^[0-9a-f]{64}$/.test(preview.requestHash) ||
          preview.expectedRevision !== state.expectedRevision || preview.reviewBasis !== state.reviewBasis ||
          !this.sameVarianceRecord(preview.currentRecord, state.record) ||
          preview.currentRecord && !this.validVarianceRecord(preview.currentRecord, state)) throw new Error('The preview does not match the exact current variance intent. Refresh before continuing.');
      const basisContent = state.record ? this.varianceRecordContent(state.record) : null;
      const resultContent = action === 'PREPARE' && body.fields ? this.varianceFieldsContent(body.fields, state) : basisContent;
      const [basisContentHash, resultContentHash] = await Promise.all([
        this.varianceContentHash(basisContent), this.varianceContentHash(resultContent),
      ]);
      if (action === 'REVIEW' && !basisContentHash || !resultContentHash) throw new Error('The exact variance content could not be bound to this preview. Refresh before continuing.');
      if (!this.varianceIsCurrent(operation, context)) return;
      this.varianceIntent = { action, body, state, preview, basisContentHash, resultContentHash };
      this.variancePreview.set(preview);
    } catch (error) {
      if (this.varianceIsCurrent(operation, context)) this.varianceError.set(error instanceof Error ? error.message : 'The exact preview could not be verified.');
    } finally { if (this.varianceIsCurrent(operation, context)) this.varianceBusy.set(false); }
  }
  private sameVarianceRecord(a: VarianceRecord | null, b: VarianceRecord | null): boolean {
    return a === null && b === null || !!a && !!b && a.id.toLowerCase() === b.id.toLowerCase() && a.revision === b.revision &&
      a.clientId.toLowerCase() === b.clientId.toLowerCase() && a.engagementId.toLowerCase() === b.engagementId.toLowerCase() &&
      a.accountArea === b.accountArea && a.periodReference === b.periodReference &&
      JSON.stringify(this.varianceRecordContent(a)) === JSON.stringify(this.varianceRecordContent(b));
  }
  private varianceRecordContent(record: VarianceRecord): VarianceContentIdentity | null {
    const expectedAmount = canonicalFixed(record.expectedAmount, 6), actualAmount = canonicalFixed(record.actualAmount, 6);
    const differenceAmount = canonicalFixed(record.differenceAmount, 6), investigationThreshold = canonicalFixed(record.investigationThreshold, 6);
    const differencePercent = record.differencePercent === null ? null : canonicalFixed(record.differencePercent, 4);
    if (!expectedAmount || !actualAmount || !differenceAmount || !investigationThreshold ||
        record.differencePercent !== null && !differencePercent) return null;
    return { clientId: record.clientId.toLowerCase(), engagementId: record.engagementId.toLowerCase(),
      procedureId: record.procedureId?.toLowerCase() ?? null, accountArea: record.accountArea, periodReference: record.periodReference,
      expectedAmount, actualAmount, differenceAmount, differencePercent, investigationThreshold,
      exceedsThreshold: record.exceedsThreshold, explanation: record.explanation, conclusion: record.conclusion,
      currency: record.currency, evidenceReferences: [...record.evidenceReferences] };
  }
  private varianceFieldsContent(fields: VarianceFields, state: VarianceState): VarianceContentIdentity | null {
    const expectedAmount = canonicalFixed(fields.expectedAmount, 6), actualAmount = canonicalFixed(fields.actualAmount, 6);
    const investigationThreshold = canonicalFixed(fields.investigationThreshold, 6);
    if (!expectedAmount || !actualAmount || !investigationThreshold) return null;
    const expected = scaledInteger(expectedAmount, 6), actual = scaledInteger(actualAmount, 6);
    const difference = actual - expected, threshold = scaledInteger(investigationThreshold, 6);
    const differencePercent = expected === 0n ? null : fixedFromScaled(
      roundedRatioToEven(difference * 100n * 10_000n, expected < 0n ? -expected : expected), 4);
    const exceedsThreshold = (difference < 0n ? -difference : difference) > threshold;
    const explanation = fields.explanation ? serverTrim(fields.explanation) || null : null;
    return { clientId: state.clientId.toLowerCase(), engagementId: state.engagementId.toLowerCase(),
      procedureId: fields.procedureId?.toLowerCase() ?? null, accountArea: serverTrim(fields.accountArea).toUpperCase(),
      periodReference: serverTrim(fields.periodReference).toUpperCase(), expectedAmount, actualAmount,
      differenceAmount: fixedFromScaled(difference, 6), differencePercent, investigationThreshold, exceedsThreshold,
      explanation, conclusion: !exceedsThreshold ? 'EXPLAINED' : explanation ? 'CORROBORATED' : 'UNEXPLAINED',
      currency: serverTrim(fields.currency).toUpperCase(), evidenceReferences: fields.evidenceReferences.map(serverTrim) };
  }
  private async varianceContentHash(content: VarianceContentIdentity | null): Promise<string | null> {
    if (!content) return null;
    const stable = JSON.stringify([content.clientId, content.engagementId, content.procedureId, content.accountArea,
      content.periodReference, content.expectedAmount, content.actualAmount, content.differenceAmount, content.differencePercent,
      content.investigationThreshold, content.exceedsThreshold, content.explanation, content.conclusion,
      content.currency, content.evidenceReferences]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stable));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  private async varianceRecordContentHash(record: VarianceRecord | null): Promise<string | null> {
    return record ? this.varianceContentHash(this.varianceRecordContent(record)) : null;
  }
  private validVarianceRecord(record: VarianceRecord, state: VarianceState): boolean {
    const exactMoney = (value: string) => /^-?\d{1,13}(?:\.\d{1,6})?$/.test(value);
    return (!this.nativeVariance() || record.procedureId === null && record.evidenceReferences.length > 0) &&
      record.clientId.toLowerCase() === state.clientId.toLowerCase() && record.engagementId.toLowerCase() === state.engagementId.toLowerCase() &&
      record.accountArea === state.accountArea && record.periodReference === state.periodReference &&
      isCanonicalLong(record.revision) && exactMoney(record.expectedAmount) && exactMoney(record.actualAmount) &&
      exactMoney(record.differenceAmount) && exactMoney(record.investigationThreshold) &&
      (record.differencePercent === null || /^-?\d{1,13}(?:\.\d{1,4})?$/.test(record.differencePercent)) && /^[A-Z]{3}$/.test(record.currency) &&
      (record.reviewedRevision === null || isCanonicalLong(record.reviewedRevision));
  }
  isVarianceReviewCurrent(record: VarianceRecord): boolean {
    return !!record.reviewedByUserId && !!record.reviewedAt && !!record.reviewedRevision &&
      isCanonicalLong(record.reviewedRevision) && isCanonicalLong(record.revision) &&
      BigInt(record.revision) === BigInt(record.reviewedRevision) + 1n;
  }
  varianceIntentFields(): VarianceFields | null { return this.varianceIntent?.body.fields ?? null; }
  previewVariancePreparation(): Promise<void> { return this.previewVariance('PREPARE'); }
  previewVarianceReview(): Promise<void> { return this.previewVariance('REVIEW'); }
  cancelVariancePreview(): void { this.clearVarianceAssent(); }
  async submitVarianceCommand(): Promise<void> {
    const owner = this.varianceOwner(), intent = this.varianceIntent, preview = this.variancePreview(), state = this.varianceState();
    const scope = this.selectedVarianceScope();
    if (!owner || !intent || !preview || state !== intent.state || !scope || !this.varianceAssent || !preview.canProceed || this.varianceBusy() ||
        preview !== intent.preview || !this.sameVarianceRecord(state.record, intent.state.record) || state.reviewBasis !== preview.reviewBasis ||
        state.expectedRevision !== preview.expectedRevision || scope.accountArea !== state.accountArea || scope.periodReference !== state.periodReference ||
        intent.action === 'PREPARE' && !this.varianceInputsValid()) return;
    const context = this.varianceContext(owner), operation = ++this.varianceOperation;
    this.varianceBusy.set(true); this.varianceError.set('');
    const pending: VariancePending = { version: 2, firmId: owner.firmId, actorId: owner.userId, engagementId: owner.engagementId,
      accountArea: state.accountArea, periodReference: state.periodReference, requestId: preview.requestId, requestHash: preview.requestHash,
      action: intent.action, varianceId: state.record?.id ?? null, actorEpoch: owner.generation,
      expectedRevision: preview.expectedRevision, reviewBasis: preview.reviewBasis, basisContentHash: intent.basisContentHash,
      resultContentHash: intent.resultContentHash };
    const key = this.varianceStorageKey(owner);
    let raw: string;
    try {
      if (sessionStorage.getItem(key) !== null) throw new Error('An unresolved variance request already exists. Look it up before starting another request.');
      raw = JSON.stringify(pending); sessionStorage.setItem(key, raw);
      if (sessionStorage.getItem(key) !== raw) throw new Error('The recovery reference could not be verified.');
    } catch (error) {
      this.varianceRecoveryUnavailable.set(true);
      this.varianceError.set(error instanceof Error ? error.message : 'The recovery reference could not be stored. No command was sent.');
      return;
    }
    this.variancePending.set(pending); this.varianceError.set('');
    this.varianceBasisCurrent.set(false);
    const url = intent.action === 'PREPARE' ? `/api/ui/engagements/${owner.engagementId}/completion/variance-investigations/prepare`
      : `/api/ui/engagements/${owner.engagementId}/completion/variance-investigations/${state.record!.id}/review`;
    try {
      const body = { ...intent.body, expectedRequestHash: preview.requestHash, reviewed: true };
      const outcome = await this.api.command<VarianceReceipt>(url, body);
      if (!this.varianceIsCurrent(operation, context)) return;
      if (!outcome.ok) {
        if (!outcome.unknown && this.definitiveVarianceRefusal(outcome) && this.clearVarianceRecovery(owner, raw)) {
          const refusalMessage = outcome.message;
          this.varianceBusy.set(false);
          const refreshed = await this.loadVarianceState();
          if (context === this.varianceContext()) {
            this.varianceMessage.set(refreshed
              ? 'The server definitively refused the first request before recording a variance change. Review the refreshed basis before forming a new intent.'
              : 'The server definitively refused the first request before recording a variance change. The current basis is unavailable; load it before forming a new intent.');
            this.varianceError.set(refusalMessage);
          }
          return;
        }
        this.varianceError.set(outcome.unknown ? 'The command outcome is unconfirmed. Look up this exact request; do not create a replacement.' : outcome.message);
        return;
      }
      const receipt = decode(varianceReceiptDecoder, outcome.value);
      const receiptMatches = await this.validVarianceReceipt(receipt, pending, state, owner);
      if (!this.varianceIsCurrent(operation, context)) return;
      if (!receiptMatches) throw new Error('The response cannot confirm this exact variance command. Its recovery reference is retained.');
      this.variancePreview.set(null); this.varianceIntent = null; this.varianceAssent = false;
      if (!this.clearVarianceRecovery(owner, raw)) return;
      this.varianceBusy.set(false);
      const refreshed = await this.loadVarianceState();
      if (context === this.varianceContext()) {
        const selected = this.selectedVarianceScope();
        this.varianceMessage.set(refreshed && selected?.accountArea === pending.accountArea && selected.periodReference === pending.periodReference
          ? `The server confirmed ${intent.action.toLowerCase()} request ${receipt.requestId}; the exact variance state was refreshed.`
          : `The server confirmed ${intent.action.toLowerCase()} request ${receipt.requestId}. Current state was not refreshed for the selected scope; reload it before relying on the display.`);
        if (refreshed && selected?.accountArea === pending.accountArea && selected.periodReference === pending.periodReference &&
            this.ws.data()?.engagementId.toLowerCase() === owner.engagementId && !this.ws.error()) this.ws.reload();
      }
    } catch (error) {
      if (this.varianceIsCurrent(operation, context)) this.varianceError.set(error instanceof Error ? error.message : 'The command outcome is unconfirmed. Look up the retained request.');
    } finally { if (this.varianceIsCurrent(operation, context)) this.varianceBusy.set(false); }
  }
  private async validVarianceReceipt(receipt: VarianceReceipt, pending: VariancePending, state: VarianceState,
    owner: VarianceOwner): Promise<boolean> {
    const identityMatches = receipt.requestId === pending.requestId && receipt.requestHash === pending.requestHash && receipt.action === pending.action && receipt.preview.canProceed &&
      pending.actorEpoch === owner.generation && receipt.actorId.toLowerCase() === owner.userId && receipt.actorEpoch === pending.actorEpoch && receipt.engagementId.toLowerCase() === owner.engagementId &&
      receipt.preview.requestId === pending.requestId && receipt.preview.requestHash === pending.requestHash && receipt.preview.action === pending.action &&
      receipt.preview.reviewBasis === pending.reviewBasis && receipt.preview.expectedRevision === pending.expectedRevision &&
      state.engagementId.toLowerCase() === pending.engagementId && state.accountArea === pending.accountArea && state.periodReference === pending.periodReference &&
      (receipt.preview.currentRecord?.id.toLowerCase() ?? null) === (pending.varianceId?.toLowerCase() ?? null) &&
      (receipt.preview.currentRecord?.revision ?? null) === (pending.varianceId ? pending.expectedRevision : null) &&
      receipt.varianceInvestigationId.toLowerCase() === receipt.result.id.toLowerCase() && receipt.result.engagementId.toLowerCase() === owner.engagementId &&
      receipt.result.accountArea === state.accountArea && receipt.result.periodReference === state.periodReference &&
      receipt.result.clientId.toLowerCase() === state.clientId.toLowerCase() && this.validVarianceRecord(receipt.result, state) &&
      (!pending.varianceId || receipt.result.id.toLowerCase() === pending.varianceId.toLowerCase()) &&
      (pending.action === 'PREPARE' ? receipt.result.recordedByUserId.toLowerCase() === owner.userId && receipt.result.reviewedByUserId === null
        : receipt.varianceInvestigationId.toLowerCase() === pending.varianceId?.toLowerCase() && receipt.result.recordedByUserId.toLowerCase() !== owner.userId &&
          receipt.result.conclusion !== 'UNEXPLAINED' && receipt.result.reviewedByUserId?.toLowerCase() === owner.userId &&
          receipt.result.reviewedAt !== null && receipt.result.reviewedRevision === pending.expectedRevision &&
          BigInt(receipt.result.revision) === BigInt(receipt.result.reviewedRevision) + 1n) &&
      (pending.action === 'PREPARE' ? BigInt(receipt.result.revision) === BigInt(pending.expectedRevision) + 1n : true);
    if (!identityMatches) return false;
    const [basisHash, resultHash] = await Promise.all([
      this.varianceRecordContentHash(receipt.preview.currentRecord), this.varianceRecordContentHash(receipt.result),
    ]);
    return basisHash === pending.basisContentHash && resultHash === pending.resultContentHash;
  }
  private definitiveVarianceRefusal(outcome: { ok: false; unknown: false; code: string; status: number }): boolean {
    return (outcome.status === 400 && ['mapping.invalid', 'gate.blocked', 'revision.stale', 'generation.stale'].includes(outcome.code)) ||
      (outcome.status === 403 && outcome.code === 'scope.denied') ||
      (outcome.status === 409 && ['revision.stale', 'generation.stale'].includes(outcome.code));
  }
  private clearVarianceRecovery(owner: { firmId: string; userId: string; engagementId: string }, expected: string): boolean {
    try {
      const key = this.varianceStorageKey(owner);
      if (sessionStorage.getItem(key) !== expected) throw new Error('reference changed');
      sessionStorage.removeItem(key);
      if (sessionStorage.getItem(key) !== null) throw new Error('remove failed');
      this.variancePending.set(null); this.varianceRecoveryUnavailable.set(false);
      return true;
    } catch {
      this.varianceError.set('The server confirmed the exact request, but its local recovery reference could not be cleared safely. It remains unresolved.');
      return false;
    }
  }
  async lookupVarianceRequest(): Promise<void> {
    const owner = this.varianceOwner(), pending = this.variancePending();
    if (!owner || !pending || this.varianceBusy() || this.varianceRecoveryUnavailable()) return;
    const state = this.varianceState(), key = this.varianceStorageKey(owner);
    if (!state || state.engagementId.toLowerCase() !== pending.engagementId || state.accountArea !== pending.accountArea || state.periodReference !== pending.periodReference) {
      this.varianceError.set('Load the exact account-area and period recorded with this request before looking it up.'); return;
    }
    let raw: string | null;
    try {
      raw = sessionStorage.getItem(key);
      if (raw === null || JSON.stringify(JSON.parse(raw)) !== JSON.stringify(pending)) throw new Error('reference changed');
    } catch { this.varianceRecoveryUnavailable.set(true); this.varianceError.set('The original recovery reference changed or is unavailable. No request was sent.'); return; }
    const operation = ++this.varianceOperation, context = this.varianceContext(owner);
    this.varianceBusy.set(true); this.varianceError.set(''); this.varianceMessage.set('');
    try {
      const lookup = await this.api.get(`/api/ui/engagements/${owner.engagementId}/completion/variance-investigations/receipts/${pending.requestId}?requestHash=${pending.requestHash}`, varianceLookupDecoder);
      if (!this.varianceIsCurrent(operation, context)) return;
      if (!lookup.found || !lookup.receipt) { this.varianceMessage.set('No receipt is currently available for this exact request. The unresolved reference remains; no new intent was sent.'); return; }
      const receiptMatches = await this.validVarianceReceipt(lookup.receipt, pending, state, owner);
      if (!this.varianceIsCurrent(operation, context)) return;
      if (!receiptMatches) throw new Error('The retained receipt does not match this exact actor, epoch, engagement and request. Its reference remains unresolved.');
      if (!this.clearVarianceRecovery(owner, raw)) return;
      this.varianceBusy.set(false);
      const refreshed = await this.loadVarianceState();
      if (context === this.varianceContext()) {
        const selected = this.selectedVarianceScope();
        this.varianceMessage.set(refreshed && selected?.accountArea === pending.accountArea && selected.periodReference === pending.periodReference
          ? `The server confirmed the retained ${pending.action.toLowerCase()} request ${pending.requestId}; the exact variance state was refreshed.`
          : `The server confirmed the retained ${pending.action.toLowerCase()} request ${pending.requestId}. Current state was not refreshed for the selected scope; reload it before relying on the display.`);
        if (refreshed && selected?.accountArea === pending.accountArea && selected.periodReference === pending.periodReference &&
            this.ws.data()?.engagementId.toLowerCase() === owner.engagementId && !this.ws.error()) this.ws.reload();
      }
    } catch (error) {
      if (this.varianceIsCurrent(operation, context)) this.varianceError.set(error instanceof Error ? error.message : 'The exact request could not be recovered. Its reference remains saved.');
    } finally { if (this.varianceIsCurrent(operation, context)) this.varianceBusy.set(false); }
  }
  /** Asks the server to re-check the stored signed report; the result is shown, never inferred in the browser. */
  async verifySignature(id: string): Promise<void> {
    const workspace = this.ws.data(), actor = this.signatureSession.current(), epoch = this.signatureSession.invalidation(), engagement = this.id();
    if (this.signatureDestroyed || this.verifying() || !actor?.staff || !workspace?.deliverables.some(d => d.id === id && d.signed && d.kind === 'INDEPENDENT_AUDITORS_REPORT')) return;
    const request = ++this.signatureRequest;
    const current = () => !this.signatureDestroyed && request === this.signatureRequest && workspace === this.ws.data() &&
      engagement === this.id() && actor === this.signatureSession.current() && epoch === this.signatureSession.invalidation();
    this.verifying.set(true); this.signatureCheck.set(null);
    try {
      const result = await this.api.get(`/api/ui/deliverables/${id}/signature`, decodeSignatureCheck);
      if (current()) this.signatureCheck.set(result);
    }
    catch { if (current()) this.signatureCheck.set({ signatureKind: 'VISUAL', state: 'UNREADABLE', subject: null, thumbprintSha256: null, message: 'The signature could not be checked. Refresh and try again.' }); }
    finally { if (current()) this.verifying.set(false); }
  }
  recordHoldingLetter(): void {
    this.send(`/api/ui/engagements/${this.id()}/holding-letter/dispatch`, {},
      'Holding letter recorded. No email was sent.');
  }
  /** One attempt only: an unknown outcome is never retried. A stale refusal reloads the readiness and keeps the reason. */
  async lockEarly(r: { revision: number; archiveReadinessDigest: string | null }): Promise<void> {
    if (!r.archiveReadinessDigest) return;
    const locked = await this.cmd.run(`/api/ui/engagements/${this.id()}/early-lock`, { expectedRevision: String(r.revision),
      partnerConfirmed: this.early.confirmed, rationale: this.early.rationale.trim(), archiveReadinessDigest: r.archiveReadinessDigest },
      'The audit file is locked early and is read-only in AuditSphere. Provider protection is recorded separately.');
    if (locked) {
      this.early = { confirmed: false, rationale: '' };
      this.ws.reload();
    } else if (this.cmd.code() === 'generation.stale') {
      this.early = { confirmed: false, rationale: this.early.rationale };
      this.readiness.reload();
    }
  }
  /** AC-34: rearm a terminal FAILED 60-day compliance archive deadline after Partner review. */
  async rearmDeadline(): Promise<void> {
    const w = this.ws.data(), r = this.readiness.data();
    if (!w?.freeze?.rearmable || !r?.rearmable || !this.rearm.rationale.trim()) return;
    const rearmed = await this.cmd.run(`/api/ui/engagements/${this.id()}/early-lock/deadline/rearm`, {
      expectedRevision: String(r.revision), rationale: this.rearm.rationale.trim(), requestKey: crypto.randomUUID(),
    }, 'The failed compliance archive deadline is rearmed and due for another freeze attempt.');
    if (rearmed) {
      this.rearm = { rationale: '' };
      this.ws.reload();
    }
  }
  upload(event: Event, url: string, ok: string): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file || file.size > 512 * 1024) { this.cmd.failed.set(true); this.cmd.message.set('Choose a PNG of at most 512 KB.'); return; }
    const form = new FormData(); form.set('file', file);
    void this.cmd.run(url, form, ok).finally(() => this.ws.reload());
  }
}
