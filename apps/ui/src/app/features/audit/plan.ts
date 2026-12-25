import { ChangeDetectorRef, Component, computed, DestroyRef, effect, inject, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { Api, CommandState, routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { decode, decimalInput, guid } from '../../core/decode';
import { calculatedMilestones, decodeAuditPlanRead, decodeNativeFindingCreation, decodeNativePopulationCreation, decodePlan, source, workpaperProcedure, workpaperFieldwork } from './plan-contracts';
export { decodePlan } from './plan-contracts';
import { WorkprogramEditor } from './workprogram-editor';
import { ReportingProfile, reportingFields } from './reporting-profile.js';
import { PlanningCommandState } from './planning-command-state';
import { PlanningCommandReview } from './planning-command-review';
import { NativeManualResults } from './native-manual-results';
import { NativeSupplementalProcedures } from './native-supplemental-procedures';
import { SHARED } from '../../core/ui';

type Plan = ReturnType<typeof decodePlan>;
interface RowInput { accountCode: string; likelihood: number; magnitude: number; fraud: boolean; criticalEstimate: boolean; rationale: string; owner: string; note: string }
interface WorkpaperContext { engagementId: string; generation: number; actorKey: string }
const existingSuggestedRatePercent = '1';

function benchmarkRateUnits(value: string): bigint | null {
  const decimal = decimalInput(value, 6);
  if (decimal === null || decimal.startsWith('-')) return null;
  const [whole, fraction = ''] = decimal.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}


@Component({
  selector: 'audit-plan',
  styles: ['[data-plan-workprogram], [data-return-reason], .risk-response, [data-receipted-service], .proposal-terms dd, .letter-history dd, [data-reporting-profile] dd { white-space: pre-wrap; overflow-wrap: anywhere; }'],
  imports: [FormsModule, RouterLink, MatButtonModule, WorkprogramEditor, ReportingProfile, PlanningCommandReview, NativeSupplementalProcedures, NativeManualResults, ...SHARED],
  template: `
    <nav aria-label="Breadcrumb"><a routerLink="/app">Portfolio</a> / <a [routerLink]="['/app/engagements', id()]">Engagement</a> / <span>Audit plan</span></nav>
    <audit-page-header title="Audit plan & strategy" eyebrow="Engagement audit" description="Planning, risk assessment, materiality, and program adoption for this engagement." />
    <audit-state [loading]="plan.loading()" [error]="plan.error()" label="audit plan" />
    @if (unavailable(); as applicability) {
      <section class="panel" role="status" aria-labelledby="planning-unavailable-heading" data-audit-planning-unavailable>
        <h2 id="planning-unavailable-heading">Financial-statement audit planning is unavailable</h2>
        <p>{{ applicability.serviceRoute | codeLabel }} does not have an approved financial-statement audit planning profile.</p>
        <a [routerLink]="['/app/engagements', applicability.engagementId]">Return to the engagement</a>
      </section>
    }
    @if (plan.data(); as p) {
      <p class="actions" aria-label="Audit plan navigation">
        <audit-status [value]="p.professionalWorkBlocked ? 'PLANNING_BLOCKED' : 'PLANNING_ACTIVE'" />
        <a [routerLink]="['/app/engagements', p.engagementId, 'audit-fieldwork']">Fieldwork control center</a>
        @if (p.nativeInvestigations && !p.professionalWorkBlocked) {
          <a [routerLink]="['/app/engagements', p.engagementId, 'audit-fieldwork', 'investigations']">Scoped investigation suggestions</a>
        }
        @if (p.nativeVarianceInvestigations && !p.professionalWorkBlocked) {
          <a [routerLink]="['/app/engagements', p.engagementId, 'completion', 'variance-investigations']">Manual variance investigations</a>
        }
        @if (p.nativeQualitativeRisk && !p.professionalWorkBlocked) {
          <a [routerLink]="['/app/engagements', p.engagementId, 'audit-plan', 'qualitative-risks']">Qualitative risk register</a>
        }
        @if (p.nativeGoingConcern && !p.professionalWorkBlocked) {
          <a [routerLink]="['/app/engagements', p.engagementId, 'completion', 'going-concern']">Going-concern assessment</a>
        }
        @if (p.nativeSharedPbcAvailable && !p.professionalWorkBlocked) {
          <a [routerLink]="['/app/engagements', p.engagementId, 'pbc', 'portal-text']">Requests to the client</a>
        }
        @if (p.nativePhysicalCustody) { <a [routerLink]="['/app/engagements', p.engagementId, 'physical']">Physical custody register</a> }
        <a routerLink="/app/audit/library">Program library</a>
        <a [routerLink]="['/app/engagements', p.engagementId, 'completion']">Completion checklist</a>
      </p>
      <!-- Some procedures are due after fieldwork, when the plan itself is closed. -->
      <audit-workprogram-editor [engagementId]="p.engagementId" [startOpen]="openProgram" (closed)="refreshPlan()" />
      @if (approvalMessage(); as message) { <p role="status">{{ message }}</p> }
      @if (p.fieldwork?.returnReason; as reason) {
        <section class="panel" aria-labelledby="corrections-heading">
          <h2 id="corrections-heading">Returned for corrections</h2>
          <p data-return-reason><bdi>{{ reason }}</bdi></p>
          @if (p.fieldwork?.renewed) { <p>The Partner renewed the plan after this return.</p> }
          @if (!submission()) { <p>Check the latest plan and workprogram before resubmitting fieldwork.</p> }
        </section>
      }
      @if (submission(); as review) {
        <section class="panel" data-fieldwork-submission aria-labelledby="submission-heading">
          <h2 id="submission-heading">Send fieldwork for manager review</h2>
          @if (review.pendingProgram; as program) {
            <p>{{ program.programCode }} · Version {{ program.programVersion }} · {{ review.submittedProcedures }} procedures ready</p>
            <p>Submitting will record workprogram submission {{ review.submissionVersion }} and send the fieldwork to the manager.</p>
          } @else {
            <p>Workprogram submission {{ review.submissionVersion }} · {{ review.submittedProcedures }} procedures submitted</p>
          }
          <label><input type="checkbox" [disabled]="approvalBusy() || approvalBlocked()"
            [ngModel]="approvalReviewed()" (ngModelChange)="approvalReviewed.set($event)" />
            I checked the current workprogram against the approved plan and addressed any returned work.
          </label>
          <div class="actions">
            <button type="button" matButton="filled" [disabled]="!canSubmitReview()" (click)="submitReview()">Submit for review</button>
            <button type="button" matButton="outlined" [disabled]="approvalBusy()" (click)="refreshPlan()">Refresh plan</button>
          </div>
        </section>
      }
      @if (rework(); as review) {
        <section class="panel" data-plan-rework aria-labelledby="rework-heading">
          <h2 id="rework-heading">{{ review.withdrawsReport ? 'Withdraw the report' : 'Return to fieldwork' }}</h2>
          @if (review.withdrawsReport) {
            <p>The report is signed but was not delivered. Withdraw it if the plan changed or you learned of facts that could change the report. Make sure that no signed copy has left the firm.</p>
          }
          @if (review.sections === null) {
            <p>The plan could not be compared with a current approval. Check outstanding requirements before resubmission.</p>
          } @else if (review.sections.length) {
            <p>These changes need Partner review before the team can resubmit fieldwork.</p>
            <ul>@for (section of review.sections; track section) { <li>{{ sectionLabels[section] }}</li> }</ul>
          } @else {
            <p>The plan matches the last approval. You can still return work for corrections.</p>
          }
          <p>An audit opinion or report signature recorded before this return must be recorded again afterwards.</p>
          <label>Reason for rework
            <textarea maxlength="500" rows="3" [disabled]="approvalBusy() || approvalBlocked()"
              [ngModel]="approvalReason()" (ngModelChange)="approvalReason.set($event); approvalReviewed.set(false)"></textarea>
          </label>
          <label><input type="checkbox" [disabled]="approvalBusy() || approvalBlocked() || !approvalReason().trim()"
            [ngModel]="approvalReviewed()" (ngModelChange)="approvalReviewed.set($event)" />
            {{ review.withdrawsReport ? 'No signed copy has left the firm. Withdraw the report and return this engagement to fieldwork.' : 'Return this engagement for corrections.' }} Open notes and holds remain in effect.
          </label>
          <div class="actions">
            <button type="button" matButton="filled" [disabled]="!canSubmitReview()" (click)="submitReview()">{{ review.withdrawsReport ? 'Withdraw the report' : 'Return for rework' }}</button>
            <button type="button" matButton="outlined" [disabled]="approvalBusy()" (click)="refreshPlan()">Refresh plan</button>
          </div>
        </section>
      }
      @if (p.reportingProfileAvailable && !p.professionalWorkBlocked) {
        @if (profileOpen()) {
          <audit-reporting-profile [engagementId]="p.engagementId" (saved)="profileSaved($event)" (closed)="refreshPlan()" />
        } @else {
          <button type="button" matButton="outlined" [disabled]="approvalBusy()" (click)="approvalMessage.set(''); profileOpen.set(true)">Manage audit reporting profile</button>
        }
      }
      @if (p.reportingBlocker; as blocker) {
        <section class="panel" role="status" data-reporting-blocker>
          <h2>Plan approval is blocked</h2>
          @if (blocker.reason === 'SCOPE_MISMATCH') {
            <p>Audit reporting profile revision {{ blocker.revision }} does not match the engagement activation, period or currency. Record a matching revision and obtain independent approval.</p>
          } @else {
            <p>Audit reporting profile revision {{ blocker.revision }} needs independent method-owner approval. Record that decision before reviewing the plan.</p>
          }
        </section>
      }
      @if (p.openItems.length) {
        <section class="panel" role="status" aria-labelledby="open-items-heading"><h2 id="open-items-heading">Still open before the plan can be approved</h2>
          <ul>@for (item of p.openItems; track $index) { <li>{{ item }}</li> }</ul></section>
      }
      @if (approval(); as review) {
        <section class="panel" aria-labelledby="impact-heading"
            [attr.data-plan-renewal]="review.kind === 'renewal' ? '' : null"
            [attr.data-plan-approval]="review.kind === 'approval' ? '' : null">
          <h2 id="impact-heading">{{ review.kind === 'approval' ? 'Review the plan before starting fieldwork' : 'Review changes to the approved plan' }}</h2>
          <p>Engagement service profile · <bdi>{{ review.serviceProfileId || 'Not recorded' }}</bdi></p>
          @if (review.kind === 'renewal' && review.sections.includes('scope')) {
            <p>Previously approved service profile · <bdi>{{ review.previousScope.serviceProfileId || 'Not recorded' }}</bdi></p>
            @if (review.previousScope.periodStart !== review.periodStart || review.previousScope.periodEnd !== review.periodEnd) {
              <p>Previously approved period · {{ review.previousScope.periodStart ?? 'Not recorded' }} to {{ review.previousScope.periodEnd ?? 'Not recorded' }}</p>
            }
          }
          @if (review.periodStart && review.periodEnd) { <p>Reporting period {{ review.periodStart }} to {{ review.periodEnd }}</p> }
          @if (review.currency && review.balanceCurrency) {
            <p>Engagement currency · {{ review.currency }}</p>
            @if (review.kind === 'renewal' && review.previousScope.currency && review.previousScope.currency !== review.currency) {
              <p>Previously approved engagement currency · {{ review.previousScope.currency }}</p>
            }
            <p>Trial balance currency · {{ review.balanceCurrency }}</p>
            @if (review.currency !== review.balanceCurrency) {
              <p>Review the different currencies before approving the plan. No conversion is applied here.</p>
            }
          }
          @if (review.reportingProfile; as profile) {
            <h3>Audit reporting profile · Revision {{ profile.revision }}</h3>
            <dl data-reporting-profile>
              @for (field of reportingFields; track field.key) {
                <dt>{{ field.label }}</dt>
                <dd>
                  <bdi>{{ profile[field.key] }}</bdi>
                  @if (review.kind === 'renewal' && review.previousReportingProfile; as previous) {
                    @if (previous[field.key] !== profile[field.key]) {
                      <div data-previous-reporting>Previously approved · <bdi>{{ previous[field.key] }}</bdi></div>
                    }
                  }
                </dd>
              }
            </dl>
            @if (review.kind === 'renewal' && review.sections.includes('reporting')) {
              @if (review.previousReportingProfile; as previous) {
                <p>Compared with revision {{ previous.revision }} from the last approved plan.</p>
              } @else {
                <p>The last approved plan did not include a reporting profile.</p>
              }
            }
          } @else {
            <p>No approved reporting framework or edition is attached to this plan.</p>
          }
          @if (review.accountingBasis) {
            <p>Accounting basis · <bdi>{{ review.accountingBasis }}</bdi></p>
          }
          @if (review.kind === 'renewal' && review.previousAccountingBasis && review.previousAccountingBasis !== review.accountingBasis) {
            <p>Previously approved accounting basis · <bdi>{{ review.previousAccountingBasis }}</bdi></p>
            @if (!review.accountingBasis) { <p>Current source has no recorded accounting basis.</p> }
          }
          @if (review.mandate === 'ACCEPTED_LETTER') {
            <p>Financial statement audit · Accepted engagement letter</p>
            @if (review.acceptedProposal; as proposal) {
              <h3>Engagement letter history</h3>
              <dl class="letter-history">
                <dt>Partner authorized</dt><dd>{{ proposal.letter.authorizedAt | utcTime }}</dd>
                <dt>Dispatched · {{ proposal.letter.dispatchChannel | codeLabel }}</dt><dd>{{ proposal.letter.dispatchedAt | utcTime }}</dd>
                <dt>Client accepted · {{ proposal.letter.acceptanceChannel | codeLabel }}</dt><dd>{{ proposal.letter.acceptedAt | utcTime }}</dd>
                <dt>Letter SHA-256</dt><dd><code>{{ proposal.letter.letterSha256 }}</code></dd>
              </dl>
              <a [href]="'/api/commercial/documents/' + proposal.letter.documentId + '/download'" download>Download accepted engagement letter</a>
              @if (proposal.letter.amended) {
                <p>The client accepted an amended letter. Review it for the current scope and deliverables.</p>
                @if (proposal.letter.amendedTerms; as terms) {
                  <h3>Current accepted terms</h3>
                  <dl class="proposal-terms" data-amended-terms>
                    <dt>Scope of work</dt><dd>{{ terms.scope }}</dd>
                    <dt>Deliverables</dt><dd>{{ terms.deliverables }}</dd>
                    <dt>Timeline</dt><dd>{{ terms.timeline || 'None recorded' }}</dd>
                    <dt>Client responsibilities and dependencies</dt><dd>{{ terms.dependencies || 'None recorded' }}</dd>
                    <dt>Exclusions</dt><dd>{{ terms.exclusions || 'None recorded' }}</dd>
                  </dl>
                } @else {
                  <p>Current terms could not be displayed. Download the accepted letter to review them.</p>
                }
                <h3>Original proposal for comparison · Revision {{ proposal.revision }}</h3>
              } @else {
                <h3>Accepted proposal · Revision {{ proposal.revision }}</h3>
              }
              <dl class="proposal-terms">
                <dt>Proposal service profile</dt><dd><bdi>{{ proposal.serviceProfileId }}</bdi></dd>
                <dt>Scope of work</dt><dd>{{ proposal.scope }}</dd>
                <dt>Deliverables</dt><dd>{{ proposal.deliverables }}</dd>
                @if (proposal.timeline) { <dt>Timeline</dt><dd>{{ proposal.timeline }}</dd> }
                @if (proposal.dependencies) { <dt>Client responsibilities and dependencies</dt><dd>{{ proposal.dependencies }}</dd> }
                <dt>Exclusions</dt><dd>{{ proposal.exclusions || 'None recorded' }}</dd>
              </dl>
              @if (review.serviceProfileId && review.serviceProfileId !== proposal.serviceProfileId) {
                <p>The proposal and engagement use different service profiles. Review the scope before approving.</p>
              }
            }
            @if (review.signedPdfVerifiedAt) {
              <p>Signed PDF reviewed by a Partner · {{ review.signedPdfVerifiedAt | utcTime }}</p>
            }
          }
          @if (review.receiptedProposalRevision || review.mandate === 'RECEIPTED_PROPOSAL') {
            <p>{{ review.mandate === 'RECEIPTED_PROPOSAL' ? 'Financial statement audit · ' : '' }}Issued letter and receipted advance
              @if (review.receiptedProposalRevision) { · Proposal revision {{ review.receiptedProposalRevision }} }
            </p>
            @if (review.receiptedService; as issued) {
              <p>Service on the receipted proposal · <bdi data-receipted-service>{{ issued.service }}</bdi></p>
              <p>Letter issued · {{ issued.issuedAt | utcTime }}</p>
            }
          }
          @if (review.kind === 'approval' ? review : review.currentPlan; as details) {
            <p>
              @if (details.periodMappingVersion !== null) { Accepted reporting-period trial balance · Mapping version {{ details.periodMappingVersion }} }
              @else { Trial balance publication {{ details.publication }} }
              · {{ details.reviewedProcedures }} planning procedures reviewed
            </p>
            @let program = details.workprogram;
            <div data-plan-workprogram>
              <h3>Adopted workprogram</h3>
              <p><bdi>{{ program.catalogCode }}</bdi> · Catalogue version {{ program.catalogVersion }}
                · Adoption {{ program.adoptionVersion }} · {{ program.total }} procedures</p>
              <details>
                <summary>Catalogue digest and linked library versions ({{ program.libraries.length }})</summary>
                <p>Catalogue SHA-256 · <code>{{ program.catalogSha256 }}</code></p>
                @if (program.libraries.length) {
                  <ul>
                    @for (pin of program.libraries; track pin.versionId) {
                      <li>Version <code>{{ pin.versionId }}</code> · {{ pin.procedures }} linked {{ pin.procedures === 1 ? 'procedure' : 'procedures' }}
                        <br>SHA-256 · <code>{{ pin.digest }}</code></li>
                    }
                  </ul>
                }
              </details>
            </div>
            <h3>Assigned team</h3>
            <ul>@for (member of details.team; track $index) { <li>{{ member.name }} · {{ member.role }}</li> }</ul>
            <h3>Milestones</h3>
            <p>Fieldwork {{ details.fieldworkStart }} · Draft report {{ details.draftReport }} · Final report {{ details.finalReport }} · Filing cutoff {{ details.filingCutoff }}</p>
          }
          @if (review.kind === 'renewal') {
            <p>Fieldwork submission is blocked until the Engagement Partner reviews the changes.</p>
            <ul>@for (section of review.sections; track section) { <li>{{ sectionLabels[section] }}</li> }</ul>
          }
          @if (significantRisks().length) {
            <h3>Significant risk reviewers</h3>
            <ul>@for (risk of significantRisks(); track risk.riskId) {
              <li>{{ risk.area }} · {{ risk.assertion }} — {{ risk.responsibleReviewer?.name ?? 'Reviewer required' }}</li>
            }</ul>
            <p>Approval records these review responsibilities in the plan.</p>
          }
          <label>{{ review.kind === 'approval' ? 'Reason for approving the plan' : 'Impact on the audit and reason for approval' }}
            <textarea maxlength="500" rows="3" [disabled]="approvalBusy() || approvalBlocked()"
              [ngModel]="approvalReason()" (ngModelChange)="approvalReason.set($event); approvalReviewed.set(false)"></textarea>
          </label>
          <label><input type="checkbox" [disabled]="approvalBusy() || approvalBlocked() || !approvalReason().trim()"
            [ngModel]="approvalReviewed()" (ngModelChange)="approvalReviewed.set($event)" />
            {{ review.kind === 'approval' ? 'I reviewed the scope, terms, materiality, risks, procedures, team and milestones. Start fieldwork.'
              : 'I reviewed the changed sections and their impact on the planned procedures.' }}
          </label>
          <div class="actions">
            <button type="button" matButton="filled" [disabled]="!canSubmitReview()" (click)="submitReview()">{{ review.kind === 'approval' ? 'Approve plan and start fieldwork' : 'Approve revised plan' }}</button>
            <button type="button" matButton="outlined" [disabled]="approvalBusy()" (click)="refreshPlan()">Refresh plan</button>
          </div>
        </section>
      }
      @if (p.limitedPlanning) {
        <p role="status">{{ p.risks.length }} identified risks · {{ p.workpapers.length }} workpapers · Limited planning access</p>
      } @else {
      <p role="status">{{ p.risks.length }} identified risks · {{ p.populations.length }} populations · {{ p.findings.length }} findings · {{ p.workpapers.length }} workpapers</p>
      }
      @if (p.professionalWorkBlocked) { <p role="alert">Planning edits are unavailable at this stage or while a hold is active.</p> }
      <button matButton="outlined" (click)="refreshPlan()">Refresh plan</button>
      @if (p.nativeManualResults && !p.professionalWorkBlocked) {
        <audit-native-manual-results [engagementId]="p.engagementId" />
      }
      @if (p.nativeSupplementalProcedures && !p.professionalWorkBlocked) {
        <audit-native-supplemental-procedures [engagementId]="p.engagementId" />
      }

      <section class="panel" aria-labelledby="milestones-heading">
        <h2 id="milestones-heading">Statutory filing & operational schedule (§4.2.2)</h2>
        <p>Statutory filing deadlines must be explicitly stored and never silently assumed. Milestones calculate fieldwork commencement, draft delivery, final signed report, and the 60-day archive freeze (ISA 230). Scheduling warnings require documented partner or manager override.</p>
        @if (p.milestonePlan; as m) {
          <dl class="facts" aria-label="Statutory milestones">
            <div><dt>Period end</dt><dd>{{ m.periodEnd }}</dd></div>
            <div><dt>Statutory filing cutoff</dt><dd><strong>{{ m.statutoryFilingCutoff }}</strong></dd></div>
            <div><dt>Fieldwork start</dt><dd>{{ m.fieldworkStartDate }}</dd></div>
            <div><dt>Draft report delivery</dt><dd>{{ m.draftReportDate }}</dd></div>
            <div><dt>Final signed report</dt><dd>{{ m.finalReportDate }}</dd></div>
            <div><dt>60-day archive freeze (ISA 230)</dt><dd><strong>{{ m.archiveDeadlineDate }}</strong></dd></div>
            <div><dt>Revision</dt><dd>{{ m.revision }}</dd></div>
          </dl>
          @if (m.warnings.length > 0) {
            <div role="alert">
              <strong>Scheduling warnings:</strong>
              <ul>@for (w of m.warnings; track w) { <li>{{ w }}</li> }</ul>
              @if (m.warningOverrideReason) { <p><em>Override reason:</em> {{ m.warningOverrideReason }}</p> }
            </div>
          }
          @if (m.notes.length > 0) {
            <div class="milestone-notes"><strong>Calendar notes:</strong>
              <ul>@for (note of m.notes; track note) { <li>{{ note }}</li> }</ul></div>
          }
          @if (m.adjustmentReason) { <p><em>Adjustment reason:</em> {{ m.adjustmentReason }}</p> }
        } @else {
          <p>{{ p.limitedPlanning ? 'The statutory schedule is unavailable in this workspace.' : 'No statutory milestone plan has been recorded for this engagement yet.' }}</p>
        }
        @if (!p.limitedPlanning && p.canAssignOwners && !p.professionalWorkBlocked) {
          <details>
            <summary>{{ p.milestonePlan ? 'Update statutory milestones & schedule' : 'Configure statutory milestones' }}</summary>
            <form (ngSubmit)="saveMilestones()">
              <label>Statutory filing cutoff (YYYY-MM-DD) <input name="mc" type="date" [(ngModel)]="milestone.cutoff" (ngModelChange)="invalidateMilestonePreview()" required /></label>
              <label>Fieldwork commencement date (optional override) <input name="mf" type="date" [(ngModel)]="milestone.fieldwork" (ngModelChange)="invalidateMilestonePreview()" /></label>
              <label>Draft report delivery date (optional override) <input name="md" type="date" [(ngModel)]="milestone.draft" (ngModelChange)="invalidateMilestonePreview()" /></label>
              <label>Final signed report date (optional override) <input name="mr" type="date" [(ngModel)]="milestone.finalReport" (ngModelChange)="invalidateMilestonePreview()" /></label>
              <label>Adjustment reason (required if modifying defaults) <textarea name="ma" [(ngModel)]="milestone.adjustment" (ngModelChange)="invalidateMilestonePreview()" rows="2"></textarea></label>
              <label>Warning override reason (required if warnings triggered) <textarea name="mo" [(ngModel)]="milestone.override" (ngModelChange)="invalidateMilestonePreview()" rows="2"></textarea></label>
              @if (milestonePreview(); as preview) {
                <section aria-label="Calculated statutory milestone preview" aria-live="polite">
                  <h3>Calculated schedule preview</h3>
                  <dl class="facts">
                    <div><dt>Period end</dt><dd>{{ preview.periodEnd }}</dd></div>
                    <div><dt>Statutory filing cutoff</dt><dd>{{ preview.statutoryFilingCutoff }}</dd></div>
                    <div><dt>Fieldwork start</dt><dd>{{ preview.fieldworkStartDate }}</dd></div>
                    <div><dt>Draft report delivery</dt><dd>{{ preview.draftReportDate }}</dd></div>
                    <div><dt>Final signed report</dt><dd>{{ preview.finalReportDate }}</dd></div>
                    <div><dt>60-day archive freeze</dt><dd>{{ preview.archiveDeadlineDate }}</dd></div>
                  </dl>
                  @if (preview.warnings.length > 0) {
                    <div role="alert">
                      <strong>Scheduling warnings — review before saving:</strong>
                      <ul>@for (warning of preview.warnings; track warning) { <li>{{ warning }}</li> }</ul>
                      @if (preview.warningOverrideRequired) {
                        <p>A documented manager or partner override reason is required. Enter it above; save will independently revalidate the schedule.</p>
                      } @else if (milestone.override.trim()) {
                        <p>Override reason entered: {{ milestone.override.trim() }}</p>
                      }
                    </div>
                  } @else {
                    <p role="status">No scheduling warnings were returned for these inputs.</p>
                  }
                  @if (preview.notes.length > 0) {
                    <div class="milestone-notes" role="status"><strong>Calendar and amendment notes — dates are not moved automatically:</strong>
                      <ul>@for (note of preview.notes; track note) { <li>{{ note }}</li> }</ul></div>
                  }
                  @if (preview.hasAdjustments) { <p>The schedule differs from calculated defaults; an adjustment reason is required.</p> }
                </section>
              }
              @if (milestonePreviewBusy()) { <p role="status">Calculating milestone schedule…</p> }
              @if (milestonePreviewMessage()) { <p role="alert">{{ milestonePreviewMessage() }}</p> }
              <button matButton="outlined" type="button" (click)="previewMilestones()" [disabled]="cmd.busy() || milestonePreviewBusy() || !milestone.cutoff.trim()">Preview calculated schedule</button>
              <button matButton="filled" type="submit" [disabled]="cmd.busy()">Save milestone schedule</button>
            </form>
          </details>
        }
      </section>

      <section class="panel" aria-labelledby="materiality-engine-heading">
        <h2 id="materiality-engine-heading">Materiality calculator</h2>
        <p><a routerLink="/app/administration/settings" [queryParams]="{ engagementId: p.engagementId }">Rules of this engagement</a></p>
        <p>Multiply the selected benchmark by the base rate to calculate overall materiality. Performance materiality is {{ percent(p.performanceMin) }}–{{ percent(p.performanceMax) }}% of overall materiality. The clearly trivial threshold is {{ percent(p.trivialMin) }}–{{ percent(p.trivialMax) }}% of overall materiality. The benchmark-rate ranges follow the active STE policy. For one-off profit adjustments, the assigned engagement partner must review the amounts and reasons before approval.</p>
        @if (p.latestCalculation; as c) {
          @if (calculationContextMatches(p)) {
          <p><audit-status [value]="c.state" /> {{ c.route }}</p>
          <dl class="facts" aria-label="Materiality thresholds">
            <dt>Overall materiality</dt><dd>{{ c.planningMateriality | money }} {{ c.currency }}</dd>
            <dt>Performance materiality</dt><dd>{{ c.tolerableError | money }} {{ c.currency }}</dd>
            <dt>Clearly trivial threshold</dt><dd>{{ c.sadThreshold | money }} {{ c.currency }}</dd>
          </dl>
          <p><small>{{ c.benchmarkKind | codeLabel }}{{ c.destinationCode ? ' (' + c.destinationCode + ')' : '' }} of {{ c.benchmarkAmount | money }} {{ c.currency }} from {{ c.sourceLineCount }} mapped line(s), mapping version {{ c.mappingVersionNumber ?? 'unavailable' }}; rate {{ c.ratePercent }}%, performance materiality {{ c.performancePercent }}% of overall materiality, clearly trivial threshold {{ c.trivialPercent }}% of overall materiality ({{ c.policyVersion }}).</small></p>
          @if (c.state === 'DRAFT' && p.canApproveMateriality && approvalContextMatches(p)) { <button matButton="outlined" (click)="approveMateriality(c.assessmentId)" [disabled]="cmd.busy() || !planning.canPrepare('APPROVE_MATERIALITY')">Preview materiality approval</button> }
          @if (c.rounding; as r) {
            <h3>Practical rounding (STE 3.2)</h3>
            <p><small>Recorded at <time>{{ r.decidedAt }}</time>. Rationale: {{ r.rationale }}</small></p>
            <table aria-label="Computed and rounded thresholds">
              <thead><tr><th scope="col">Threshold</th><th scope="col">Computed</th><th scope="col">Effective (rounded)</th><th scope="col">Delta</th></tr></thead>
              <tbody>
                <tr><th scope="row">Overall materiality</th><td>{{ c.planningMateriality | money }}</td><td>{{ r.adjustedPlanningMateriality | money }}</td><td>{{ r.planningDeltaPercent }}%</td></tr>
                <tr><th scope="row">Performance materiality</th><td>{{ c.tolerableError | money }}</td><td>{{ r.adjustedTolerableError | money }}</td><td>{{ r.tolerableDeltaPercent }}%</td></tr>
                <tr><th scope="row">Clearly trivial threshold</th><td>{{ c.sadThreshold | money }}</td><td>{{ r.adjustedSadThreshold | money }}</td><td>{{ r.sadDeltaPercent }}%</td></tr>
              </tbody>
            </table>
            <p><small>Each effective threshold stays within ±5% of its computed value. The computed calculation is kept unchanged.</small></p>
          }
          @if (p.canApplyPracticalRounding && c.state === 'DRAFT' && calculationContextMatches(p)) {
            <h3>Apply practical rounding (STE 3.2)</h3>
            <p><small>Round each threshold within ±5% of its computed value, keeping the clearly trivial threshold at or below performance materiality and performance materiality at or below overall materiality. Partner approval then applies to the rounded values. Leave a field blank to keep its computed value.</small></p>
            <div class="inline-form">
              <label>Overall materiality <input name="roundPm" inputmode="decimal" placeholder="{{ c.planningMateriality }}" [(ngModel)]="round.pm" /></label>
              <label>Performance materiality <input name="roundTe" inputmode="decimal" placeholder="{{ c.tolerableError }}" [(ngModel)]="round.te" /></label>
              <label>Clearly trivial threshold <input name="roundSad" inputmode="decimal" placeholder="{{ c.sadThreshold }}" [(ngModel)]="round.sad" /></label>
            </div>
            <label>Rationale for the rounding <textarea name="roundRationale" [(ngModel)]="round.rationale" maxlength="2000" rows="2"></textarea></label>
            <button matButton="outlined" (click)="applyRounding(c)" [disabled]="cmd.busy() || !planning.canPrepare('ROUND_MATERIALITY')">Preview practical rounding</button>
          }
          } @else {
            <p role="status">Materiality values from another reporting context are hidden. Select and review the exact context before continuing.</p>
          }
        }
        @if (p.materialityContexts.length > 0) {
          <label>Reporting context
            <select name="materialityContext" [ngModel]="selectedMappingId() ?? ''" (ngModelChange)="selectMaterialityContext($event, p)">
              <option value="">Use the only unambiguous context</option>
              @for (context of p.materialityContexts; track context.mappingId) {
                <option [value]="context.mappingId" [disabled]="!context.eligible">
                  {{ context.periodStart }} to {{ context.periodEnd }} · {{ context.bookId ?? 'no book' }} · {{ context.basis ?? 'basis unspecified' }} · {{ context.currency }} · {{ context.legalEntityKey }} · mapping v{{ context.mappingVersion }}
                  {{ context.eligible ? '' : ' — unavailable' }}
                </option>
              }
            </select>
          </label>
        }
        @if (selectedMaterialitySource(p); as s) {
          <p>Source: mapping version {{ s.mappingVersion }} over trial balance <code>{{ s.datasetDigest.slice(0, 12) }}</code> ({{ s.currency }}).</p>
          <div class="inline-form">
            <label>Benchmark <select name="option" [ngModel]="option(p)" (ngModelChange)="selectBenchmark($event)">
              @for (o of s.options; track o.kind + (o.destinationCode ?? '')) { @if (o.amount !== null) { <option [value]="o.kind + '|' + (o.destinationCode ?? '')">{{ o.label }} — {{ o.amount | money }}</option> } }</select></label>
            <label>Base rate % <input name="rate" inputmode="decimal" [ngModel]="benchmarkRateInput(p)" (ngModelChange)="calc.rate = $event"
              aria-describedby="benchmark-rate-guidance" [attr.aria-invalid]="calc.rate !== null && !validBenchmarkRate(p) ? 'true' : null" /></label>
            <label>Performance materiality (% of overall) <input name="te" inputmode="decimal" [(ngModel)]="calc.performance" /></label>
            <label>Clearly trivial threshold (% of overall) <input name="sad" inputmode="decimal" [(ngModel)]="calc.trivial" /></label>
          </div>
          <p id="benchmark-rate-guidance">
            @if (range(p); as r) {
              <small>Policy range for this benchmark: {{ r.minRatePercent }}%–{{ r.maxRatePercent }}%; performance materiality {{ p.performanceMin }}–{{ p.performanceMax }}% of overall materiality; clearly trivial threshold {{ p.trivialMin }}–{{ p.trivialMax }}% of overall materiality.</small>
              @if (!validBenchmarkRate(p)) { <br /><small>Enter a base rate within the policy range before previewing.</small> }
              @else if (calc.rate === null) { <br /><small>The suggested entry is a starting point, not an approved assessment.</small> }
            } @else { <small>No policy rate range is available for this benchmark.</small> }
          </p>
          @if (p.canCalculateMateriality ?? !p.limitedPlanning) {
            @if (option(p) === 'PROFIT_BEFORE_TAX|') {
              @for (item of calc.adjustments; track item; let i = $index) {
                <fieldset>
                  <legend>One-off profit adjustment {{ i + 1 }}</legend>
                  <label>Description <input name="description{{ i }}" [(ngModel)]="item.description" maxlength="200" /></label>
                  <label>Signed amount (negative to deduct) <input name="amount{{ i }}" [(ngModel)]="item.amount" maxlength="30" /></label>
                  <label>Reason <textarea name="reason{{ i }}" [(ngModel)]="item.reason" maxlength="500"></textarea></label>
                  <button type="button" matButton (click)="removeAdjustment(i)">Remove adjustment</button>
                </fieldset>
              }
              <button type="button" matButton (click)="addAdjustment()" [disabled]="calc.adjustments.length >= 20">Add one-off profit adjustment</button>
            }
            <label>Rationale for the benchmark <textarea name="calcRationale" [(ngModel)]="calc.rationale" maxlength="2000" rows="2"></textarea></label>
            <button matButton="filled" (click)="calculate(p)" [disabled]="cmd.busy() || !planning.canPrepare('CALCULATE_MATERIALITY') || !validBenchmarkRate(p)">Preview materiality calculation</button>
          } @else {
            <p>Mapped benchmarks are available for review. New calculations from this reporting context are unavailable.</p>
          }
        } @else { <p>{{ selectedMappingId() ? 'Refresh the selected reporting context before materiality planning.' : (p.materialitySourceMessage ?? 'Select an eligible reporting context when more than one is available.') }}</p> }
      </section>

      <section class="panel" aria-labelledby="materiality-heading">
        <h2 id="materiality-heading">Materiality (§19.2)</h2>
        @if (p.materiality; as m) {
          @if (materialityContextMatches(p)) {
          <dl class="facts">
            <dt>Overall</dt><dd>{{ m.overallMateriality | money }}</dd><dt>Performance</dt><dd>{{ m.performanceMateriality | money }}</dd>
            <dt>Clearly trivial</dt><dd>{{ m.clearlyTrivialThreshold | money }}</dd><dt>Benchmark</dt><dd>{{ m.benchmarkSource | codeLabel }} ({{ m.benchmarkVersion }})</dd>
            <dt>Benchmark amount</dt><dd>{{ m.benchmarkAmount | money }} × {{ m.rateApplied }}</dd><dt>Rationale</dt><dd>{{ m.rationale }}</dd><dt>Status</dt><dd>{{ m.status | codeLabel }}</dd>
          </dl>
          @if (p.canApproveMateriality && approvalContextMatches(p)) { <button matButton="filled" (click)="approveMateriality(m.id)" [disabled]="cmd.busy() || !planning.canPrepare('APPROVE_MATERIALITY')">Preview materiality approval</button> }
          @if (m.approvedAt) { <p><small>Approved by {{ m.approvedByUserId }} at {{ m.approvedAt.slice(0, 16).replace('T', ' ') }}.</small></p> }
          @if (m.status === 'RECALCULATION_REQUIRED') { <p class="warning-text">A prior approval is not a verified independent Partner approval under the current policy. Recalculate and obtain Partner approval.</p> }
          @if (m.qualitativeConsiderations) { <p>Qualitative considerations: {{ m.qualitativeConsiderations }}</p> }
          } @else {
            <p role="status">The retained materiality assessment is not for the selected reporting context and is hidden.</p>
          }
        } @else { <p>No materiality assessment has been recorded for this engagement.</p> }
        @if (p.materiality && !p.latestCalculation && materialityContextMatches(p)) {
          <p class="muted">This historical/manual assessment is read-only and cannot receive a new approval. Recalculate materiality from the current approved mapping and sealed trial balance.</p>
        }
      </section>

      <section class="panel" aria-labelledby="risks-heading">
        <h2 id="risks-heading">Identified risks (§19.3)</h2>
        <div class="table-scroll"><table>
          <thead><tr><th scope="col">Area</th><th scope="col">Description</th><th scope="col">Assertion</th><th scope="col">Severity</th><th scope="col">Status</th></tr></thead>
          <tbody>@for (r of p.risks; track r.id) { <tr><td>{{ r.accountArea }}</td><td>{{ r.description }}</td><td>{{ r.assertion }}</td><td><audit-status [value]="r.severity" /></td><td>{{ r.status }}</td></tr> }
          @empty { <tr><td colspan="5">No audit risks have been recorded for this engagement.</td></tr> }</tbody>
        </table></div>
      @if (p.canCreateRisk ?? !p.limitedPlanning) {
        <details><summary>Record an identified risk</summary>
          <form class="inline-form" (submit)="$event.preventDefault(); recordRisk()">
            <label>Account or disclosure area <input name="ra" [(ngModel)]="risk.area" maxlength="200" required /></label>
            <label>Assertion <input name="rs" [(ngModel)]="risk.assertion" maxlength="100" required /></label>
            <label>Risk description <textarea name="rd" [(ngModel)]="risk.description" rows="2" required></textarea></label>
            <label>Drivers <textarea name="rdr" [(ngModel)]="risk.drivers" rows="2" required></textarea></label>
            <label>Significance decision <select name="rsig" [(ngModel)]="risk.significance"><option value="NORMAL">NORMAL</option><option value="SIGNIFICANT">SIGNIFICANT</option></select></label>
            <label>Planned response <textarea name="rre" [(ngModel)]="risk.response" rows="2" required></textarea></label>
            <button matButton="filled" type="submit" [disabled]="cmd.busy() || !planning.canPrepare('CREATE_RISK') || p.professionalWorkBlocked">Preview identified risk</button>
          </form></details>
      }
      </section>

      <section class="panel" aria-labelledby="risk-routing-heading">
        <h2 id="risk-routing-heading">Risk routing</h2>
        @if (p.limitedPlanning) {
          <p><small>Significant risks, fraud risks, critical estimates and balances at or above overall materiality are red. Other balances at or above performance materiality are amber. Smaller balances are green. ({{ p.riskRuleVersion }})</small></p>
        } @else {
        <p><small>Green: a Staff Associate may perform. Amber: Senior Auditor or above performs, Manager reviews. Red (any significant or fraud risk, a recorded critical accounting estimate, or likelihood × magnitude ≥ 6): Audit Manager or above performs and the Engagement Partner must review before completion. ({{ p.riskRuleVersion }})</small></p>
        }
        @if (p.routing.length && !fieldwork.loading() && !proceduresByRisk()) {
          <p role="status">Procedure links are unavailable for this engagement. Check fieldwork access before reviewing risk coverage.</p>
        }
        @for (row of p.routing; track row.riskId) {
          <article class="panel" [attr.data-risk]="row.area">
            <p><strong>{{ row.area }}</strong> — {{ row.assertion }} <span class="status-chip" [attr.aria-label]="'Band ' + (row.band ?? 'not assessed')">{{ row.band ?? 'NOT ASSESSED' }}</span>
              @if (row.partnerReviewRequired) { <span [class.error-text]="!row.partnerCleared">{{ row.partnerCleared ? 'Partner reviewed (' + (row.partnerName || 'name unavailable') + ')' : 'Partner review required' }}</span> }</p>
            <p><small>{{ row.route }} {{ row.ownerName ? 'Owner: ' + row.ownerName + ' (' + row.ownerLevel + ').' : '' }}</small></p>
            @if (row.significanceDecision === 'SIGNIFICANT') {
              @if (row.responsibleReviewer; as reviewer) {
                <p>{{ reviewer.approved ? 'Reviewer in the last approved plan' : 'Proposed reviewer' }} · {{ reviewer.name }}</p>
              } @else {
                <p class="error-text">Assign the execution owner and an independent engagement Partner with risk review authority.</p>
              }
            }
            @if (row.response?.trim()) {
              <details>
                <summary>Planned response for {{ row.area }}</summary>
                <p class="risk-response" dir="auto">{{ row.response }}</p>
              </details>
            } @else if (row.significanceDecision === 'SIGNIFICANT') {
              <p class="error-text">No planned response is recorded for this significant risk.</p>
            }
            @if (proceduresByRisk(); as links) {
              @if (links.get(row.riskId); as procedures) {
                <p>Linked applicable procedures</p>
                <ul>
                  @for (procedure of procedures; track procedure.id) {
                    <li>{{ procedure.sourceProcedureId }} — {{ procedure.title }} · {{ procedure.status }}</li>
                  }
                </ul>
              } @else if (row.significanceDecision === 'SIGNIFICANT') {
                <p class="error-text">No applicable procedure is linked to this significant risk.</p>
                @if (!p.professionalWorkBlocked && row.identified) {
                  <a [routerLink]="['/app/engagements', p.engagementId, 'audit-fieldwork']">Review procedure risk links</a>
                }
              }
            }
            @if (row.accountCode && row.assessmentId) {
              <p>Account {{ row.accountCode }} @if (row.criticalEstimate) { · Critical accounting estimate }</p>
              @if (row.assessmentRationale) { <p>{{ row.assessmentRationale }}</p> }
            }
            @if (!p.limitedPlanning || (p.canAssessRisk && row.identified)) {
            <div class="inline-form">
              @if (p.limitedPlanning) {
                <label>Trial balance account code <input [(ngModel)]="input(row).accountCode" [name]="'a-' + row.riskId" maxlength="120" required /></label>
              }
              <label>Likelihood <select [(ngModel)]="input(row).likelihood" [name]="'l-' + row.riskId"><option [ngValue]="1">1 Low</option><option [ngValue]="2">2 Moderate</option><option [ngValue]="3">3 High</option></select></label>
              <label>Magnitude <select [(ngModel)]="input(row).magnitude" [name]="'m-' + row.riskId"><option [ngValue]="1">1 Low</option><option [ngValue]="2">2 Moderate</option><option [ngValue]="3">3 High</option></select></label>
              <label><span><input type="checkbox" [(ngModel)]="input(row).fraud" [name]="'f-' + row.riskId" /> Fraud risk</span></label>
              <label><span><input type="checkbox" [(ngModel)]="input(row).criticalEstimate" [name]="'e-' + row.riskId" /> Critical accounting estimate</span></label>
              <label>Rationale <input [(ngModel)]="input(row).rationale" [name]="'r-' + row.riskId" maxlength="500" required [attr.aria-label]="'Band rationale for ' + row.area" /></label>
              <button matButton="outlined" (click)="assess(row.riskId)" [disabled]="cmd.busy() || !planning.canPrepare('ASSESS_RISK') || (p.limitedPlanning && !input(row).accountCode.trim()) || !input(row).rationale.trim()" [attr.aria-label]="'Assess band for ' + row.area">Assess band</button>
            </div>
            }
            @if (!p.limitedPlanning || row.identified) {
            @if (row.band && p.canAssignOwners && p.team.length && (!p.limitedPlanning || !row.partnerReviewRequired || row.partnerCleared)) {
              <div class="inline-form">
                <label>Owner <select [(ngModel)]="input(row).owner" [name]="'o-' + row.riskId" [attr.aria-label]="'Owner for ' + row.area"><option value="">Select</option>@for (t of p.team; track t.userId) { <option [value]="t.userId">{{ t.name }} ({{ t.levelLabel }})</option> }</select></label>
                <button matButton (click)="assign(row.riskId)" [disabled]="cmd.busy() || !planning.canPrepare('ASSIGN_RISK_OWNER') || !input(row).owner" [attr.aria-label]="'Assign owner for ' + row.area">Assign owner</button>
              </div>
            }
            @if (row.partnerReviewRequired && !row.partnerCleared && (p.canClearRisk ?? p.isPartner) && row.assessedByUserId !== session.current()?.userId) {
              <div class="inline-form">
                <label>Partner review note <input [(ngModel)]="input(row).note" [name]="'n-' + row.riskId" maxlength="1000" required [attr.aria-label]="'Partner review note for ' + row.area" /></label>
                <button matButton="filled" (click)="clear(row.riskId)" [disabled]="cmd.busy() || !planning.canPrepare('CLEAR_RISK') || !input(row).note.trim()" [attr.aria-label]="'Record Partner review for ' + row.area">Record Partner review</button>
              </div>
            }
      }
          </article>
        } @empty { <p>No risks are recorded yet.</p> }
      </section>

      @if (p.fsliStratification[0]; as firstLine) {
        <section class="panel" aria-labelledby="fsli-stratification-heading">
          <h2 id="fsli-stratification-heading">FSLI Risk Stratification</h2>
          <p><small>Risk uses the absolute balance before display rounding. Green is below performance materiality.
            Amber starts at performance materiality and ends below overall materiality. Red starts at overall materiality.
            Significant risk, fraud risk, critical estimates or high inherent risk also require red review.</small></p>
          <p>Performance materiality {{ firstLine.tolerableError }} {{ firstLine.currency }} ·
            Overall materiality {{ firstLine.planningMateriality }} {{ firstLine.currency }}</p>
          <div class="table-scroll"><table>
            <thead><tr><th scope="col">Code</th><th scope="col">Section</th><th scope="col">Area</th><th scope="col" class="number">Balance</th><th scope="col">Band</th><th scope="col">Execution</th><th scope="col">Review</th><th scope="col">Explanation</th></tr></thead>
            <tbody>@for (row of p.fsliStratification; track row) {
              <tr>
                <td><code>{{ row.destinationCode }}</code></td>
                <td>{{ row.statementSection }}</td>
                <td>{{ row.auditArea ?? '—' }}</td>
                <td class="number">{{ row.balance | money }} {{ row.currency }}</td>
                <td><span class="status-chip" [attr.aria-label]="'Band ' + row.band">{{ row.band }}</span></td>
                <td><small>{{ row.performerRole }}</small></td>
                <td><small>{{ row.reviewerRole }}</small></td>
                <td><small>{{ row.explanation }}</small></td>
              </tr>
            }</tbody>
          </table></div>
        </section>
      }

      @if (p.limitedPlanning) {
        @if (p.fsliStratification.length) {
          @if (!p.nativeDeclaredOnly) { <p role="status">Populations are unavailable here.</p> }
          @if (!p.nativeManualFindings) { <p role="status">Findings are unavailable here.</p> }
        } @else if (!p.nativeDeclaredOnly && !p.nativeManualFindings) {
          <p role="status">Populations, findings and line-item stratification are unavailable in this workspace.</p>
        } @else {
          <p role="status">Line-item stratification is unavailable in this workspace. @if (!p.nativeDeclaredOnly) { Populations are unavailable here. } @if (!p.nativeManualFindings) { Findings are unavailable here. }</p>
        }
      }
      @if (!p.limitedPlanning || p.nativeDeclaredOnly) {
      <section class="panel" aria-labelledby="populations-heading">
        <h2 id="populations-heading">Populations (§20.1)</h2>
        @if (p.nativeDeclaredOnly) {
          <p>Manual population declarations only. A typed source receipt is not verified extraction or evidence. Registration does not approve a population or perform sampling.</p>
          @if (populationUncertain() === id()) { <p role="alert">Population registration could not be confirmed. Inspect retained declarations before another request. No request was retried.</p> }
        }
        <div class="table-scroll"><table>
          <thead><tr><th scope="col">Purpose</th><th scope="col">Assertion</th><th scope="col" class="number">Rows</th><th scope="col" class="number">Control total</th><th scope="col">Status</th></tr></thead>
          <tbody>@for (x of p.populations; track x.id) { <tr><td><a [routerLink]="['/app/audit/populations', x.id]">{{ x.purpose }}</a></td><td>{{ x.assertion }}</td><td class="number">{{ x.rowCount }}</td><td class="number">{{ x.currency }} {{ p.nativeDeclaredOnly ? x.monetaryControlTotal : (x.monetaryControlTotal | money) }}</td><td>{{ x.status }}</td></tr> }
          @empty { <tr><td colspan="5">@if (p.nativeDeclaredOnly) { No manual population declarations are recorded for this engagement. } @else { No population has been extracted for this engagement. }</td></tr> }</tbody>
        </table></div>
        @if (!p.nativeDeclaredOnly || p.canRegisterPopulation) { <details><summary>{{ p.nativeDeclaredOnly ? 'Register a manual population' : 'Record a population version' }}</summary>
          <form class="inline-form" (submit)="$event.preventDefault(); recordPopulation()">
            <label>Purpose <input name="pp" [(ngModel)]="pop.purpose" maxlength="300" required /></label>
            <label>Assertion <input name="pa" [(ngModel)]="pop.assertion" maxlength="100" required /></label>
            <label>{{ p.nativeDeclaredOnly ? 'Manually declared source receipt reference' : 'Source receipt reference' }} <input name="pr" [(ngModel)]="pop.receipt" maxlength="200" required /></label>
            <label>{{ p.nativeDeclaredOnly ? 'Declared extraction parameters' : 'Extraction parameters' }} <textarea name="pe" [attr.maxlength]="p.nativeDeclaredOnly ? 20000 : null" [(ngModel)]="pop.extraction" rows="2" required></textarea></label>
            <label>Row count <input name="pn" type="number" min="0" [(ngModel)]="pop.rows" required /></label>
            <label>Monetary control total <input name="pt" inputmode="decimal" [(ngModel)]="pop.total" required /></label>
            <label>Currency (ISO 4217) <input name="pc" [(ngModel)]="pop.currency" maxlength="3" required /></label>
            <button matButton="filled" type="submit" [disabled]="cmd.busy() || p.professionalWorkBlocked || populationBusy() || populationUncertain() === id()">Record population</button>
          </form></details> }
      </section>

      }
      @if (!p.limitedPlanning || p.nativeManualFindings) {
      <section class="panel" aria-labelledby="findings-heading">
        <h2 id="findings-heading">Findings (§23)</h2>
        @if (p.nativeManualFindings) {
          <p>Manually recorded findings only. No procedure linkage or client letter generation, issue or delivery.</p>
          @if (findingUncertain() === id()) { <p role="alert">Creation was not confirmed. Inspect the retained findings before another request; the original request is not retried.</p> }
        }
        <ul>@for (f of p.findings; track f.id) { <li>{{ f.findingType }} · {{ f.status }} · {{ f.monetaryAmount === null ? 'unquantified' : (f.monetaryAmount | money) }} <a [routerLink]="['/app/findings', f.id]">Open</a></li> }
          @empty { <li>No finding has been recorded for this engagement.</li> }</ul>
        @if (!p.nativeManualFindings || p.canCreateFinding) { <details><summary>Record a finding</summary>
          <form class="inline-form" (submit)="$event.preventDefault(); recordFinding()">
            <label>Finding type <input name="ft" [(ngModel)]="finding.type" maxlength="100" required /></label>
            <label>Impact description <textarea name="fi" [(ngModel)]="finding.impact" rows="2" required></textarea></label>
            <label>Monetary amount (optional) <input name="fa" inputmode="decimal" [(ngModel)]="finding.amount" /></label>
            <button matButton="filled" type="submit" [disabled]="cmd.busy() || p.professionalWorkBlocked || findingBusy() || findingUncertain() === id()">Record finding</button>
          </form></details> }
      </section>

      }
      <section class="panel" aria-labelledby="workpapers-heading">
        <h2 id="workpapers-heading">Audit workpapers (§21.1)</h2>
        <ul>@for (w of p.workpapers; track w.id) { <li>{{ w.index }} — {{ w.title }} <small>Status: {{ w.status }} · Revision {{ w.revision }}</small> <a [routerLink]="['/app/audit/workpapers', w.id]">Open</a></li> }
          @empty { <li>No workpapers created for this audit plan yet.</li> }</ul>
        <h3>Procedure working papers</h3>
        <audit-state [loading]="fieldwork.loading()" [error]="fieldwork.error()" label="authorized procedures" />
        @if (workpaperMessage() && workpaperUncertainProcedureId() === null) { <p role="alert">{{ workpaperMessage() }}</p> }
        @if (fieldwork.data(); as fw) {
          @if (fw.canManageFieldwork) {
            <ul aria-label="Authorized procedures and working papers">
              @for (procedure of fw.procedures; track procedure.id) {
                <li>
                  <strong>{{ procedure.sourceProcedureId }} — {{ procedure.title }}</strong>
                  <small>Applicability: {{ procedure.applicabilityStatus }} · Procedure: {{ procedure.status }} · Paper: {{ paperState(procedure.workpaperId, p) }}</small>
                  @if (procedure.applicabilityStatus === 'APPLICABLE' && !p.professionalWorkBlocked) {
                    <button matButton="outlined" type="button" (click)="openWorkpaper(procedure)"
                      [disabled]="workpaperBusy() || (workpaperUncertainProcedureId() !== null && workpaperUncertainProcedureId() !== procedure.id)">
                      {{ procedure.workpaperId ? 'Open workpaper' : 'Create WORKING workpaper' }}
                    </button>
                    @if (workpaperUncertainProcedureId() === procedure.id) {
                      <p role="alert">{{ workpaperMessage() }}</p>
                      <button matButton type="button" (click)="recoverWorkpaper(procedure)" [disabled]="workpaperBusy()">Recheck, then retry if no paper exists</button>
                    }
                  }
                </li>
              } @empty { <li>No authorized procedures are available in this engagement.</li> }
            </ul>
          } @else {
            <p role="status">Your current access does not permit creating a procedure workpaper.</p>
          }
        }
      </section>
      <audit-planning-command-review [flow]="planning" />
    }
    <audit-command-message [message]="cmd.message()" [failed]="cmd.failed()" />
  `,
})
export class AuditPlan {
  private readonly procedureEditor = viewChild(WorkprogramEditor);
  confirmNavigation() { return this.procedureEditor()?.confirmNavigation() ?? true; }

  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly changeDetector = inject(ChangeDetectorRef);
  readonly session = inject(SessionService);
  readonly id = routeGuid();
  protected readonly openProgram = this.route.snapshot.queryParamMap.has('workprogram');
  readonly selectedMappingId = toSignal(this.route.queryParamMap.pipe(map(params => params.get('mappingId'))),
    { initialValue: this.route.snapshot.queryParamMap.get('mappingId') });
  private readonly readback = this.api.resource(() => {
    const id = this.id(), mappingId = this.selectedMappingId();
    return id ? `/api/ui/engagements/${id}/audit-plan${mappingId ? `?mappingId=${encodeURIComponent(mappingId)}` : ''}` : null;
  }, decodeAuditPlanRead,
    'Sign in with an authorized internal staff identity assigned to this engagement to view its audit plan.');
  protected readonly unavailable = computed(() => {
    const result = this.readback.data();
    return result?.kind === 'UNAVAILABLE' && result.engagementId === this.id() ? result : null;
  });
  readonly plan = { ...this.readback, data: computed(() => {
    const result = this.readback.data();
    return result?.kind === 'PLAN' && result.plan.engagementId === this.id() ? result.plan : null;
  }) };
  protected readonly reportingFields = reportingFields;
  protected readonly profileOpen = linkedSignal({ source: this.plan.data, computation: () => false });
  protected profileSaved(message: string) {
    this.approvalMessage.set(message);
    this.plan.reload();
  }
  protected readonly sectionLabels = {
    scope: 'Engagement scope, currency or reporting period', reporting: 'Audit reporting profile', terms: 'Accepted engagement terms', source: 'Trial balance or mapping',
    materiality: 'Materiality assessment', staffing: 'Team assignments', milestones: 'Milestone schedule',
    risks: 'Risk assessments, ownership or clearance', procedures: 'Procedure definitions, applicability or risk links',
  };
  protected readonly significantRisks = computed(() => this.plan.data()?.routing.filter(row => row.significanceDecision === 'SIGNIFICANT') ?? []);
  protected readonly approval = computed(() => {
    const plan = this.plan.data();
    if (!plan || plan.rework || this.profileOpen() || plan.reportingBlocker || plan.professionalWorkBlocked || this.plan.loading() || (plan.initialApproval && plan.renewal)) return null;
    if (plan.initialApproval) return { ...plan.initialApproval, kind: 'approval' as const };
    return plan.renewal ? { ...plan.renewal, kind: 'renewal' as const } : null;
  });
  protected readonly rework = computed(() => {
    const plan = this.plan.data();
    return plan?.rework && plan.professionalWorkBlocked && !plan.initialApproval && !plan.renewal &&
      !this.plan.loading() ? { ...plan.rework, kind: 'rework' as const } : null;
  });
  protected readonly submission = computed(() => {
    const plan = this.plan.data();
    return plan?.fieldwork?.submission && !plan.professionalWorkBlocked && !plan.reportingBlocker && !plan.rework &&
      !plan.initialApproval && !plan.renewal && !this.profileOpen() && !this.plan.loading()
      ? { ...plan.fieldwork.submission, kind: 'submission' as const } : null;
  });
  private readonly reviewAction = computed(() => this.approval() ?? this.rework() ?? this.submission());
  protected readonly approvalReason = linkedSignal({ source: this.reviewAction, computation: () => '' });
  protected readonly approvalReviewed = linkedSignal({ source: this.reviewAction, computation: () => false });
  protected readonly approvalBlocked = linkedSignal({ source: this.reviewAction, computation: () => false });
  protected readonly approvalBusy = signal(false);
  protected readonly approvalMessage = linkedSignal({ source: () => [this.id(), this.session.invalidation()], computation: () => '' });
  protected readonly canSubmitReview = computed(() => !!this.reviewAction() && !this.approvalBusy() && !this.approvalBlocked() &&
    this.approvalReviewed() && (!!this.submission() || (!!this.approvalReason().trim() && this.approvalReason().length <= 500)));

  protected async submitReview() {
    const review = this.reviewAction(), id = this.id();
    if (!id || !review || !this.canSubmitReview()) return;
    this.approvalBusy.set(true);
    this.approvalMessage.set('');
    try {
      const result = await this.api.command<{ state: string; version: number }>(`/api/ui/engagements/${id}/audit-plan/${review.kind}`, {
        ...(review.kind === 'rework' ? {} : { expectedPlanDigest: review.expectedPlanDigest }), expectedVersion: review.expectedVersion, idempotencyKey: crypto.randomUUID(),
        ...(review.kind === 'submission' ? {} : { reason: this.approvalReason().trim() }), reviewed: true,
      });
      if (this.reviewAction() !== review || this.id() !== id) return;
      this.approvalBlocked.set(true);
      const expectedState = review.kind === 'submission' ? 'MANAGERIAL_REVIEW' : 'FIELDWORK_EXECUTION';
      if (result.ok && result.value?.state === expectedState && result.value.version === review.expectedVersion + 1) {
        this.approvalMessage.set(review.kind === 'submission' ? 'Fieldwork submitted for manager review.'
          : review.kind === 'rework' ? review.withdrawsReport ? 'The report is withdrawn. The engagement is back in fieldwork.' : 'Returned to fieldwork for corrections.'
          : review.kind === 'approval' ? 'Plan approved. Fieldwork started.' : 'Revised plan approved. Fieldwork continues.');
        this.plan.reload();
      } else {
        const action = review.kind === 'submission' ? 'Submission' : review.kind === 'rework' ? 'Return to fieldwork' : 'Approval';
        this.approvalMessage.set(!result.ok && !result.unknown ? action + ' was refused. Refresh the plan and review the latest changes.'
          : action + ' could not be confirmed. Refresh the plan before taking further action.');
      }
    } finally {
      this.approvalBusy.set(false);
    }
  }

  protected refreshPlan() {
    if (!this.confirmNavigation()) return;
    // Clear the previous links and wait for a readable plan before fetching procedures again.
    this.fieldworkEngagement.set(null);
    this.plan.reload();
  }

  private readonly fieldworkEngagement = linkedSignal({
    source: () => ({ id: this.id(), actor: this.session.current(), generation: this.session.invalidation(),
      result: this.readback.data(), loading: this.readback.loading() }),
    computation: (current, previous): string | null => {
      if (current.result?.kind === 'PLAN' && current.result.plan.engagementId === current.id) return current.id;
      // A mapping refresh within the same staff session does not change an engagement-wide fieldwork read.
      if (current.loading && previous && previous.source.id === current.id && previous.source.actor === current.actor &&
          previous.source.generation === current.generation) return previous.value;
      return null;
    },
  });
  readonly fieldwork = this.api.resource(() => {
    const id = this.fieldworkEngagement();
    return id ? `/api/ui/engagements/${id}/fieldwork` : null;
  }, (value, path) => {
    const result = workpaperFieldwork(value, path);
    if (result.engagementId !== this.id()) throw new Error('Procedure engagement mismatch');
    return result;
  }, 'No authorized procedure context is available for this engagement.');
  protected readonly proceduresByRisk = computed(() => {
    const fieldwork = this.fieldwork.data();
    if (!fieldwork?.canManageFieldwork || fieldwork.engagementId !== this.plan.data()?.engagementId) return null;
    const links = new Map<string, typeof fieldwork.procedures>();
    for (const procedure of [...fieldwork.procedures, ...(fieldwork.workprogramProcedures ?? [])]) {
      if (!procedure.riskId || procedure.applicabilityStatus !== 'APPLICABLE') continue;
      const group = links.get(procedure.riskId);
      if (group) group.push(procedure);
      else links.set(procedure.riskId, [procedure]);
    }
    return links;
  });
  readonly workpaperBusy = signal(false);
  readonly workpaperUncertainProcedureId = signal<string | null>(null);
  readonly workpaperMessage = signal('');
  private workpaperContextGeneration = 0;
  readonly cmd = new CommandState(this.api);
  readonly planning = new PlanningCommandState(() => this.id(), () => this.plan.data(),
    () => !!this.plan.data() && !this.plan.loading() && !this.plan.error() && !this.plan.data()!.professionalWorkBlocked,
    () => this.cmd.busy() || this.cmd.uncertain(), () => this.plan.reload(),
    ['CALCULATE_MATERIALITY', 'ROUND_MATERIALITY', 'APPROVE_MATERIALITY', 'CREATE_RISK', 'ASSESS_RISK', 'ASSIGN_RISK_OWNER', 'CLEAR_RISK'],
    () => { this.inputs.clear(); this.inputHeads.clear(); this.plan.reload(); });

  private readonly inputs = new Map<string, RowInput>();
  private readonly inputHeads = new Map<string, string | null>();
  calc = this.planning.protect({ adjustments: [] as { description: string; amount: string; reason: string }[], option: '', rate: null as string | null, performance: '75', trivial: '5', rationale: '' });
  round = this.planning.protect({ pm: '', te: '', sad: '', rationale: '' });
  private roundPrefilledFor = '';
  private handledPlanningReceipt = '';
  /** Prefills the rounding inputs with the computed thresholds of each new draft; edits survive a refresh of the same draft. */
  private readonly prefillRounding = effect(() => {
    const c = this.plan.data()?.latestCalculation;
    untracked(() => {
      if (!c || c.state !== 'DRAFT' || this.roundPrefilledFor === c.assessmentId) return;
      this.roundPrefilledFor = c.assessmentId;
      this.round = this.planning.protect({ pm: c.planningMateriality, te: c.tolerableError, sad: c.sadThreshold, rationale: '' });
      this.changeDetector.markForCheck();
    });
  });
  risk = this.planning.protect({ area: '', assertion: '', description: '', drivers: '', significance: 'NORMAL', response: '' });
  pop = { purpose: '', assertion: '', receipt: '', extraction: '', rows: 0, total: '', currency: '' };
  finding = { type: '', impact: '', amount: '' };
  milestone = { cutoff: '', fieldwork: '', draft: '', finalReport: '', adjustment: '', override: '' };
  readonly milestonePreview = signal<ReturnType<typeof calculatedMilestones> | null>(null);
  readonly milestonePreviewBusy = signal(false);
  readonly milestonePreviewMessage = signal('');
  private milestonePreviewGeneration = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.workpaperContextGeneration++; });
    effect(() => {
      const receipt = this.planning.receipt();
      if (!receipt || receipt.id === this.handledPlanningReceipt) return;
      untracked(() => {
        this.handledPlanningReceipt = receipt.id;
        if (receipt.action === 'CREATE_RISK') this.risk = this.planning.protect({ area: '', assertion: '', description: '', drivers: '', significance: 'NORMAL', response: '' });
        if (receipt.action === 'CALCULATE_MATERIALITY') this.calc = this.planning.protect({ ...this.calc, adjustments: [], rationale: '' });
        if (receipt.action === 'ROUND_MATERIALITY') this.round = this.planning.protect({ ...this.round, rationale: '' });
        this.changeDetector.markForCheck();
      });
    });
    effect(() => {
      this.id(); this.session.current(); this.session.invalidation();
      untracked(() => {
        this.invalidateMilestonePreview();
        this.milestone = { cutoff: '', fieldwork: '', draft: '', finalReport: '', adjustment: '', override: '' };
        this.workpaperContextGeneration++;
        this.pop = { purpose: '', assertion: '', receipt: '', extraction: '', rows: 0, total: '', currency: '' };
        this.workpaperBusy.set(false);
        this.workpaperUncertainProcedureId.set(null);
        this.workpaperMessage.set('');
        this.inputs.clear(); this.inputHeads.clear(); this.roundPrefilledFor = '';
        this.calc = this.planning.protect({ adjustments: [] as { description: string; amount: string; reason: string }[], option: '', rate: null as string | null, performance: '75', trivial: '5', rationale: '' });
        this.round = this.planning.protect({ pm: '', te: '', sad: '', rationale: '' });
        this.risk = this.planning.protect({ area: '', assertion: '', description: '', drivers: '', significance: 'NORMAL', response: '' });
        this.changeDetector.markForCheck();
      });
    });
  }

  saveMilestones(): void {
    this.invalidateMilestonePreview();
    const cutoff = this.milestone.cutoff.trim();
    if (!cutoff) return this.invalid('Enter the statutory filing cutoff date in YYYY-MM-DD format.');
    this.send(`/api/ui/engagements/${this.id()}/milestones`, {
      statutoryFilingCutoff: cutoff,
      fieldworkStartDate: this.milestone.fieldwork.trim() || null,
      draftReportDate: this.milestone.draft.trim() || null,
      finalReportDate: this.milestone.finalReport.trim() || null,
      adjustmentReason: this.milestone.adjustment.trim() || null,
      warningOverrideReason: this.milestone.override.trim() || null,
    }, 'Statutory milestones and archive deadline recorded.');
  }

  invalidateMilestonePreview(): void {
    this.milestonePreviewGeneration++;
    this.milestonePreview.set(null);
    this.milestonePreviewBusy.set(false);
    this.milestonePreviewMessage.set('');
  }

  async previewMilestones(): Promise<void> {
    const engagementId = this.id();
    const cutoff = this.milestone.cutoff.trim();
    if (!engagementId || !cutoff) {
      this.invalidateMilestonePreview();
      this.milestonePreviewMessage.set('Enter the statutory filing cutoff date before previewing.');
      return;
    }

    const generation = ++this.milestonePreviewGeneration;
    const sessionGeneration = this.session.invalidation();
    const request = {
      statutoryFilingCutoff: cutoff,
      fieldworkStartDate: this.milestone.fieldwork.trim() || null,
      draftReportDate: this.milestone.draft.trim() || null,
      finalReportDate: this.milestone.finalReport.trim() || null,
      adjustmentReason: this.milestone.adjustment.trim() || null,
      warningOverrideReason: this.milestone.override.trim() || null,
    };
    this.milestonePreview.set(null);
    this.milestonePreviewMessage.set('');
    this.milestonePreviewBusy.set(true);
    try {
      const result = await this.api.command<unknown>(`/api/ui/engagements/${engagementId}/milestones/calculate`, request);
      if (generation !== this.milestonePreviewGeneration || engagementId !== this.id() || sessionGeneration !== this.session.invalidation()) return;
      if (!result.ok) {
        this.milestonePreviewMessage.set(result.message);
        return;
      }
      const preview = decode(calculatedMilestones, result.value);
      this.milestonePreview.set(preview);
    } catch {
      if (generation === this.milestonePreviewGeneration && engagementId === this.id() && sessionGeneration === this.session.invalidation())
        this.milestonePreviewMessage.set('The server returned an unsupported milestone preview. Refresh and try again.');
    } finally {
      if (generation === this.milestonePreviewGeneration) this.milestonePreviewBusy.set(false);
    }
  }

  paperState(workpaperId: string | null, plan: Plan): string {
    if (!workpaperId) return 'Not created';
    return plan.workpapers.find((paper) => paper.id === workpaperId)?.status ?? 'Existing linked paper';
  }

  async openWorkpaper(procedure: ReturnType<typeof workpaperProcedure>): Promise<void> {
    const fw = this.fieldwork.data();
    const plan = this.plan.data();
    if (this.workpaperBusy() || !this.session.current()?.staff || !fw?.canManageFieldwork || !plan || plan.professionalWorkBlocked ||
        plan.engagementId !== this.id() || fw.engagementId !== this.id() ||
        procedure.applicabilityStatus !== 'APPLICABLE' || !fw.procedures.some((item) => item.id === procedure.id)) return;
    if (this.workpaperUncertainProcedureId() === procedure.id) return this.recoverWorkpaper(procedure);
    const context = this.workpaperContext();
    this.workpaperBusy.set(true);
    this.workpaperMessage.set('');
    try {
      await this.createOrOpenWorkpaper(procedure, context);
    } finally {
      if (this.isCurrentWorkpaperContext(context)) this.workpaperBusy.set(false);
    }
  }

  async recoverWorkpaper(procedure: ReturnType<typeof workpaperProcedure>): Promise<void> {
    const engagementId = this.id();
    if (this.workpaperBusy() || this.workpaperUncertainProcedureId() !== procedure.id || !engagementId ||
        !this.session.current()?.staff) return;
    const context = this.workpaperContext();
    this.workpaperBusy.set(true);
    this.workpaperMessage.set('Checking the current authorized procedure/workpaper association…');
    try {
      const current = await this.api.get(`/api/ui/engagements/${engagementId}/fieldwork`, workpaperFieldwork);
      if (!this.isCurrentWorkpaperContext(context)) return;
      if (current.engagementId !== engagementId || !current.canManageFieldwork) {
        this.workpaperMessage.set('The procedure context is no longer authorized. Refresh the plan before continuing.');
        return;
      }
      const refreshed = current.procedures.find((item) => item.id === procedure.id);
      if (!refreshed || refreshed.applicabilityStatus !== 'APPLICABLE') {
        this.workpaperMessage.set('The procedure is no longer available as applicable. Refresh and review its current state.');
        return;
      }
      if (refreshed.workpaperId) {
        this.workpaperUncertainProcedureId.set(null);
        this.fieldwork.reload();
        await this.router.navigate(['/app/audit/workpapers', refreshed.workpaperId]);
        return;
      }
      await this.createOrOpenWorkpaper(refreshed, context);
    } catch (error) {
      if (!this.isCurrentWorkpaperContext(context)) return;
      this.workpaperMessage.set((error as Error).message || 'The current paper association could not be verified. No retry was sent.');
    } finally {
      if (this.isCurrentWorkpaperContext(context)) this.workpaperBusy.set(false);
    }
  }

  private workpaperContext(): WorkpaperContext {
    const actor = this.session.current();
    return { engagementId: this.id() ?? '', generation: this.workpaperContextGeneration,
      actorKey: actor ? `${actor.userId}:${actor.firmId}:${actor.generation}:${actor.staff}:${this.session.invalidation()}` : '' };
  }

  private isCurrentWorkpaperContext(context: WorkpaperContext): boolean {
    const current = this.workpaperContext();
    return current.engagementId === context.engagementId && current.generation === context.generation &&
      current.actorKey === context.actorKey;
  }

  private async createOrOpenWorkpaper(procedure: ReturnType<typeof workpaperProcedure>, context: WorkpaperContext): Promise<void> {
    const result = await this.api.command<unknown>(`/api/ui/procedures/${procedure.id}/workpaper`, {});
    if (!this.isCurrentWorkpaperContext(context)) return;
    if (result.ok) {
      let workpaperId: string;
      try { workpaperId = decode(guid, result.value); }
      catch {
        this.workpaperMessage.set('The server returned an unsupported workpaper identity. Refresh the procedure state before continuing.');
        return;
      }
      this.workpaperUncertainProcedureId.set(null);
      this.fieldwork.reload();
      await this.router.navigate(['/app/audit/workpapers', workpaperId]);
      return;
    }
    if (!result.unknown) {
      this.workpaperMessage.set(result.message);
      return;
    }
    this.workpaperUncertainProcedureId.set(procedure.id);
    this.workpaperMessage.set('The create/open outcome is unknown. Checking the saved procedure association before any retry.');
    try {
      const current = await this.api.get(`/api/ui/engagements/${context.engagementId}/fieldwork`, workpaperFieldwork);
      if (!this.isCurrentWorkpaperContext(context)) return;
      const associated = current.engagementId === context.engagementId && current.canManageFieldwork
        ? current.procedures.find((item) => item.id === procedure.id)?.workpaperId ?? null : null;
      if (associated) {
        this.workpaperUncertainProcedureId.set(null);
        this.fieldwork.reload();
        await this.router.navigate(['/app/audit/workpapers', associated]);
        return;
      }
      this.workpaperMessage.set('No paper association is visible yet. Recheck before an explicit idempotent retry.');
    } catch {
      if (!this.isCurrentWorkpaperContext(context)) return;
      this.workpaperMessage.set('The saved association could not be checked. No retry was sent; recheck when the service is available.');
    }
  }

  option(p: Plan): string {
    if (this.calc.option) return this.calc.option;
    const first = p.materialitySource?.options.find((o) => o.amount !== null && !o.amount.startsWith('-') && !/^0(\.0*)?$/.test(o.amount));
    return first ? first.kind + '|' + (first.destinationCode ?? '') : '';
  }
  selectedMaterialitySource(p: Plan): ReturnType<typeof source> | null {
    const selected = this.selectedMappingId(), current = p.materialitySource;
    if (selected && current?.mappingVersionId.toLowerCase() !== selected.toLowerCase()) return null;
    return current;
  }
  calculationContextMatches(p: Plan): boolean {
    const selected = this.selectedMappingId(), calculation = p.latestCalculation;
    if (!calculation?.mappingVersionId) return (p.limitedPlanning ? !p.materialityContexts.length : p.materialityContexts.length <= 1) && !selected;
    const expected = selected ?? (p.materialityContexts.length === 1 ? p.materialityContexts[0].mappingId : null);
    return expected !== null && calculation.mappingVersionId.toLowerCase() === expected.toLowerCase();
  }
  materialityContextMatches(p: Plan): boolean {
    return p.latestCalculation
      ? this.calculationContextMatches(p)
      : p.materialityContexts.length <= 1 && !this.selectedMappingId();
  }
  approvalContextMatches(p: Plan): boolean {
    return this.calculationContextMatches(p);
  }
  selectMaterialityContext(mappingId: string, p: Plan): void {
    if (this.plan.data() !== p) return;
    const selected = mappingId || null;
    if (selected && !p.materialityContexts.some(context => context.mappingId.toLowerCase() === selected.toLowerCase() && context.eligible)) return;
    if ((this.selectedMappingId() ?? '').toLowerCase() === (selected ?? '').toLowerCase()) return;
    this.planning.invalidate();
    this.calc.option = '';
    this.calc.rate = null;
    this.calc.rationale = '';
    this.calc.adjustments = [];
    this.round.pm = '';
    this.round.te = '';
    this.round.sad = '';
    this.round.rationale = '';
    this.roundPrefilledFor = '';
    void this.router.navigate([], { relativeTo: this.route, queryParams: { mappingId: selected }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  protected percent(value: string) { return value.replace(/\.?0+$/, ''); }
  range(p: Plan) { const kind = this.option(p).split('|')[0]; return p.rateRanges.find((r) => r.kind === kind) ?? null; }
  protected selectBenchmark(value: string): void {
    if (this.calc.option === value) return;
    this.calc.option = value;
    this.calc.rate = null;
    // The usual percentages, moved to the nearest one that the firm's rules allow.
    const p = this.plan.data();
    if (p) {
      const within = (entered: string, min: string, max: string) => Number(entered) > Number(max) ? this.percent(max) : Number(entered) < Number(min) ? this.percent(min) : entered;
      this.calc.performance = within(this.calc.performance, p.performanceMin, p.performanceMax);
      this.calc.trivial = within(this.calc.trivial, p.trivialMin, p.trivialMax);
    }
    this.calc.rationale = '';
    this.calc.adjustments = [];
  }
  private rateWithinBenchmarkRange(p: Plan, value: string): string | null {
    const range = this.range(p);
    if (!range) return null;
    const units = benchmarkRateUnits(value);
    const min = benchmarkRateUnits(range.minRatePercent);
    const max = benchmarkRateUnits(range.maxRatePercent);
    return units !== null && min !== null && max !== null && units >= min && units <= max
      ? decimalInput(value, 6) : null;
  }
  protected benchmarkRateInput(p: Plan): string {
    return this.calc.rate ?? this.rateWithinBenchmarkRange(p, existingSuggestedRatePercent) ?? '';
  }
  protected validBenchmarkRate(p: Plan): boolean {
    return this.rateWithinBenchmarkRange(p, this.benchmarkRateInput(p)) !== null;
  }

  input(row: { riskId: string; accountCode?: string | null; assessmentId?: string | null; likelihood: number | null; magnitude: number | null; fraudRisk: boolean; criticalEstimate: boolean }): RowInput {
    const head = row.assessmentId ?? null;
    if (this.inputHeads.get(row.riskId) !== head) { this.inputs.delete(row.riskId); this.inputHeads.set(row.riskId, head); }
    let i = this.inputs.get(row.riskId);
    if (!i) this.inputs.set(row.riskId, (i = this.planning.protect({ accountCode: row.accountCode ?? '', likelihood: row.likelihood ?? 1, magnitude: row.magnitude ?? 1, fraud: row.fraudRisk, criticalEstimate: row.criticalEstimate, rationale: '', owner: '', note: '' })));
    return i;
  }
  send(url: string, body: unknown, ok: string, after?: () => void): void {
    if (this.cmd.busy() || this.cmd.uncertain() || this.planning.busy() || this.planning.uncertain()) return;
    this.cmd.run(url, body, ok, after).finally(() => this.plan.reload());
  }
  private invalid(m: string): void { this.cmd.failed.set(true); this.cmd.message.set(m); }
  private base(): string { return `/api/ui/engagements/${this.id()}/audit-plan`; }
  addAdjustment(): void {
    this.calc.adjustments = [...this.calc.adjustments, this.planning.protect({ description: '', amount: '', reason: '' })];
  }
  removeAdjustment(index: number): void {
    this.calc.adjustments = this.calc.adjustments.filter((_, i) => i !== index);
  }
  async calculate(p: Plan): Promise<void> {
    if (this.plan.data() !== p || p.professionalWorkBlocked || !(p.canCalculateMateriality ?? !p.limitedPlanning)) return;
    const selectedSource = this.selectedMaterialitySource(p);
    if (!selectedSource) return this.invalid('Refresh and select an eligible reporting context before materiality calculation.');
    const [kind, destination] = this.option(p).split('|');
    if (!kind || !p.materialitySource?.options.some(o => o.kind === kind && (o.destinationCode ?? '') === (destination ?? '') && o.amount !== null)) return this.invalid('Choose a current materiality benchmark.');
    const ratePercent = this.rateWithinBenchmarkRange(p, this.benchmarkRateInput(p));
    if (ratePercent === null) return this.invalid('Enter a base rate within the benchmark’s policy range before previewing.');
    const periodAdjustments = this.calc.adjustments.map(item => ({
      description: item.description.trim(), amount: item.amount.trim(), reason: item.reason.trim(),
    }));
    for (const item of periodAdjustments) {
      if (kind !== 'PROFIT_BEFORE_TAX' || item.description.length < 3 || item.reason.length < 10 ||
          !/^-?(0|[1-9]\d{0,21})(\.\d{1,6})?$/.test(item.amount) || !/[1-9]/.test(item.amount))
        return this.invalid('Enter a description (3 or more characters), a nonzero signed amount with up to six decimals and a reason (10 or more characters).');
      const [whole, fraction = ''] = item.amount.split('.');
      item.amount = whole + '.' + fraction.padEnd(6, '0');
    }
    await this.planning.prepare(() => ({ action: 'CALCULATE_MATERIALITY', calculate: { benchmarkKind: kind.trim().toUpperCase(),
      ...(periodAdjustments.length && { periodAdjustments }),
      destinationCode: kind === 'MAPPED_LINE' ? destination?.trim().toUpperCase() || null : null, ratePercent, performancePercent: decimalInput(this.calc.performance, 6),
      trivialPercent: decimalInput(this.calc.trivial, 6), rationale: this.calc.rationale.trim(), qualitativeConsiderations: null,
      mappingId: this.selectedMappingId() ? selectedSource.mappingVersionId : null,
      expectedDatasetId: this.selectedMappingId() ? selectedSource.datasetId : null,
      expectedMappingVersion: this.selectedMappingId() ? String(selectedSource.mappingVersion) : null,
      expectedDatasetDigest: this.selectedMappingId() ? selectedSource.datasetDigest : null } }));
  }
  private roundingInput(value: string): string | null {
    // Canonical source amounts use six places; remove only insignificant zeroes.
    const exact = decimalInput(value, 6);
    return exact === null ? null : decimalInput(exact.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), 2);
  }
  async applyRounding(c: { assessmentId: string; planningMateriality: string; tolerableError: string; sadThreshold: string }): Promise<void> {
    const p = this.plan.data();
    if (!p?.canApplyPracticalRounding || p.professionalWorkBlocked || p.latestCalculation?.assessmentId !== c.assessmentId || p.latestCalculation.state !== 'DRAFT') return;
    if (!this.round.rationale.trim()) return this.invalid('Enter the rationale for the practical rounding.');
    await this.planning.prepare(() => ({ action: 'ROUND_MATERIALITY', round: { assessmentId: c.assessmentId,
      planningMateriality: this.roundingInput(this.round.pm.trim() || c.planningMateriality), tolerableError: this.roundingInput(this.round.te.trim() || c.tolerableError),
      sadThreshold: this.roundingInput(this.round.sad.trim() || c.sadThreshold), rationale: this.round.rationale.trim() } }));
  }
  async approveMateriality(assessmentId: string): Promise<void> {
    const p = this.plan.data();
    if (!p?.canApproveMateriality || p.professionalWorkBlocked || p.latestCalculation?.state !== 'DRAFT' || p.latestCalculation.assessmentId !== assessmentId || p.materiality?.preparedByUserId === this.session.current()?.userId) return;
    await this.planning.prepare(() => ({ action: 'APPROVE_MATERIALITY', approve: { assessmentId } }));
  }
  async recordRisk(): Promise<void> {
    const p = this.plan.data();
    if (!p || p.professionalWorkBlocked || !(p.canCreateRisk ?? !p.limitedPlanning)) return;
    await this.planning.prepare(() => ({ action: 'CREATE_RISK', createRisk: { area: this.risk.area.trim(), assertion: this.risk.assertion.trim(),
      description: this.risk.description.trim(), drivers: this.risk.drivers.trim(), significanceDecision: this.risk.significance,
      response: this.risk.response.trim(), controlsConsidered: null } }));
  }
  readonly populationBusy = signal(false);
  readonly populationUncertain = signal<string | null>(null);
  async recordPopulation(): Promise<void> {
    const x = this.pop, plan = this.plan.data();
    const total = decimalInput(x.total, 6);
    const rows = plan?.nativeDeclaredOnly ? x.rows : Math.trunc(Number(x.rows));
    if (total === null || !Number.isSafeInteger(rows) || rows < 0) return this.invalid('Enter a nonnegative whole row count and an exact monetary control total.');
    const reset = () => (this.pop = { purpose: '', assertion: '', receipt: '', extraction: '', rows: 0, total: '', currency: '' });
    if (!plan?.nativeDeclaredOnly) {
      if (!plan || plan.limitedPlanning) return;
      this.send(this.base() + '/populations', { purpose: x.purpose, assertion: x.assertion, sourceReceiptReference: x.receipt, extractionParameters: x.extraction,
        rowCount: rows, monetaryControlTotal: total, currency: x.currency.toUpperCase() }, 'The population version was recorded as pending approval.', reset);
      return;
    }
    const id = this.id(), actor = this.session.current(), context = this.workpaperContext();
    if (!id || plan.engagementId !== id || plan.professionalWorkBlocked || !plan.canRegisterPopulation || !actor?.staff ||
        this.populationBusy() || this.populationUncertain() === id) return;
    const purpose = x.purpose.trim(), assertion = x.assertion.trim(), sourceReceiptReference = x.receipt.trim();
    const extractionParameters = x.extraction.trim(), currency = x.currency.trim().toUpperCase();
    if (!purpose || purpose.length > 300 || !assertion || assertion.length > 100 || !sourceReceiptReference ||
        sourceReceiptReference.length > 200 || !extractionParameters || extractionParameters.length > 20000 || !/^[A-Z]{3}$/.test(currency))
      return this.invalid('Complete each declaration field and enter a three-letter currency.');
    const fixedSix = (amount: string): bigint => { const [whole, frac = ''] = amount.replace(/^-/, '').split('.');
      return BigInt(whole + frac.padEnd(6, '0')) * (amount.startsWith('-') ? -1n : 1n); };
    this.populationBusy.set(true);
    try {
      const result = await this.api.command(this.base() + '/populations', { purpose, assertion, sourceReceiptReference, extractionParameters,
        rowCount: rows, monetaryControlTotal: total, currency });
      if (!this.isCurrentWorkpaperContext(context)) return;
      if (!result.ok) throw new Error('Population creation not confirmed');
      const receipt = decodeNativePopulationCreation(result.value, 'population creation');
      if (receipt.purpose !== purpose || receipt.rowCount !== rows || fixedSix(receipt.monetaryControlTotal) !== fixedSix(total))
        throw new Error('Wrong population creation');
      reset();
      this.cmd.failed.set(false); this.cmd.message.set('Manual population registered as pending approval.');
    } catch {
      if (this.isCurrentWorkpaperContext(context)) { this.populationUncertain.set(id); this.invalid('Population registration could not be confirmed.'); }
    } finally {
      this.populationBusy.set(false);
      if (this.isCurrentWorkpaperContext(context)) this.plan.reload();
    }
  }
  readonly findingBusy = signal(false);
  readonly findingUncertain = signal<string | null>(null);
  async recordFinding(): Promise<void> {
    const amount = this.finding.amount.trim() ? decimalInput(this.finding.amount, 6) : '';
    if (amount === null) return this.invalid('Enter the monetary amount as a number or leave it blank.');
    const plan = this.plan.data();
    if (!plan?.nativeManualFindings) {
      this.send(this.base() + '/findings', { findingType: this.finding.type, impactDescription: this.finding.impact, monetaryAmount: amount || null },
        'The finding was recorded as open.', () => (this.finding = { type: '', impact: '', amount: '' }));
      return;
    }
    const id = this.id(), actor = this.session.current(), epoch = this.session.invalidation();
    const findingType = this.finding.type.trim(), impactDescription = this.finding.impact.trim();
    if (!id || plan.engagementId !== id || plan.professionalWorkBlocked || !plan.canCreateFinding || !actor?.staff ||
        this.findingBusy() || this.findingUncertain() === id || !findingType || findingType.length > 100 ||
        !impactDescription || impactDescription.length > 20000) return;
    const current = () => id === this.id() && actor === this.session.current() && epoch === this.session.invalidation();
    this.findingBusy.set(true);
    try {
      const result = await this.api.command(this.base() + '/findings', { findingType, impactDescription, monetaryAmount: amount || null });
      if (!current()) return;
      if (!result.ok) {
        this.findingUncertain.set(id); this.invalid('Finding creation could not be confirmed. Inspect the retained findings.');
        return;
      }
      const created = decodeNativeFindingCreation(result.value, 'finding creation');
      if (created.findingType !== findingType) throw new Error('Wrong finding creation');
      this.finding = { type: '', impact: '', amount: '' };
      this.cmd.failed.set(false); this.cmd.message.set('The finding was recorded as open.');
    } catch {
      if (current()) { this.findingUncertain.set(id); this.invalid('Finding creation could not be confirmed. Inspect the retained findings.'); }
    } finally {
      this.findingBusy.set(false);
      if (current()) this.plan.reload();
    }
  }
  async assess(riskId: string): Promise<void> {
    const row = this.plan.data()?.routing.find(r => r.riskId === riskId), i = this.inputs.get(riskId);
    const plan = this.plan.data();
    if (!plan || !row || !i || plan.professionalWorkBlocked ||
        (plan.limitedPlanning && (!plan.canAssessRisk || !row.identified || !i.accountCode.trim()))) return;
    await this.planning.prepare(() => ({ action: 'ASSESS_RISK', assessRisk: { riskId,
      ...(plan.limitedPlanning && { accountCode: i.accountCode.trim() }), likelihood: i.likelihood, magnitude: i.magnitude,
      fraud: i.fraud, criticalEstimate: i.criticalEstimate, rationale: i.rationale.trim() } }));
  }
  async assign(riskId: string): Promise<void> {
    const p = this.plan.data(), row = p?.routing.find(r => r.riskId === riskId), i = this.inputs.get(riskId);
    if (!p?.canAssignOwners || p.professionalWorkBlocked || !row?.assessmentId || !i || !p.team.some(t => t.userId === i.owner) ||
        (p.limitedPlanning && (!row.identified || (row.partnerReviewRequired && !row.partnerCleared)))) return;
    await this.planning.prepare(() => ({ action: 'ASSIGN_RISK_OWNER', assignRiskOwner: { riskId, expectedAssessmentId: row.assessmentId, ownerUserId: i.owner } }));
  }
  async clear(riskId: string): Promise<void> {
    const p = this.plan.data(), row = p?.routing.find(r => r.riskId === riskId), i = this.inputs.get(riskId);
    if (!p || !(p.canClearRisk ?? p.isPartner) || p.professionalWorkBlocked || !row?.assessmentId || !row.partnerReviewRequired || row.partnerCleared || row.assessedByUserId === this.session.current()?.userId || !i) return;
    await this.planning.prepare(() => ({ action: 'CLEAR_RISK', clearRisk: { riskId, expectedAssessmentId: row.assessmentId, note: i.note.trim() } }));
  }
}
