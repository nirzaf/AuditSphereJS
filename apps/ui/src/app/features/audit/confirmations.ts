import {
  Component,
  DestroyRef,
  HostListener,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { form, FormField, required, maxLength, applyEach } from '@angular/forms/signals';
import { RouterLink } from '@angular/router';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { TabDrafts, DraftRead, DraftScope } from '../../core/tab-drafts';
import { UnsavedChangesDialog } from '../../core/unsaved-changes';
import {
  emptyCreate,
  emptyBatchCase,
  emptyBatch,
  emptyAction,
  intent,
  createDraft,
  batchDraft,
  actionDraft,
  DraftKind,
} from './confirmation-drafts';
import { MatButtonModule } from '@angular/material/button';
import { Api, routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import {
  confirmationPage,
  confirmationDetail,
  confirmationAmount,
  confirmationPrepared,
  confirmationBatchPrepared,
  nativeConfirmationAmount,
  confirmationBankSourcePage,
  confirmationBankSourceOption,
  confirmationAreaLabel,
  criticalByDefault,
} from './confirmation-contracts';
import type {
  ConfirmationBankSourceOption,
  ConfirmationBookedSourcePin,
} from './confirmation-contracts';
type BankSourceSelection = {
  reconciliationId: string;
  expectedSnapshotSha256: string;
  state: 'loading' | 'current' | 'stale' | 'unavailable';
  source: ConfirmationBankSourceOption | null;
  message: string;
};
@Component({
  selector: 'audit-confirmations',
  imports: [FormField, RouterLink, MatButtonModule, ...SHARED],
  template: `
    <nav aria-label="Breadcrumb">
      <a [routerLink]="['/app/engagements', id()]">Engagement</a> /
      <a [routerLink]="['/app/engagements', id(), 'audit-fieldwork']">Fieldwork</a>
    </nav>
    <audit-page-header
      title="Confirmations"
      eyebrow="Audit evidence"
      [description]="ws.data()?.nativeManualPreDispatchOnly ? 'Prepare internal requests and check which confirmations remain outstanding.' : 'Prepare cases, record observed dispatch and responses, and independently review alternative work.'"
    />
    @if (ws.data()?.nativeManualPreDispatchOnly) {
      <p>This register does not send requests. Booked amounts and contact sources are manually declared. Critical cases require a reliable, independently reviewed response after approval. Banks and facilities, investments held by custodians and lawyers are critical by default.</p>
    } @else if (ws.data()) {
    <p>
      Preparation and approval do not send a confirmation. Dispatch is recorded only from an
      observed approved-channel reference; this workspace sends no external messages.
    </p>
    <section class="panel" aria-label="Confirmation draft recovery">
      <h2>Unsubmitted tab drafts</h2>
      <p>
        Save only in this browser tab for up to four hours. Drafts are not evidence or shared server
        records. No review authorization, credentials or files are retained. Recover explicitly
        after loading the current authorized revision, then review again.
      </p>
      @for (kind of draftKinds; track kind) {
        @if (kind !== 'action' || (action() && !isAssessment())) {
          <section [attr.aria-label]="draftLabel(kind) + ' draft'">
            <h3>{{ draftLabel(kind) }}</h3>
            <button
              matButton
              (click)="saveDraft(kind)"
              [disabled]="!hasIntent(kind) || busy() || !scope(kind)"
            >
              Save {{ draftLabel(kind) }} draft in tab
            </button>
            @if (candidates()[kind] === 'ready') {
              <button matButton (click)="recoverDraft(kind)" [disabled]="busy() || hasIntent(kind)">
                Recover {{ draftLabel(kind) }} draft
              </button>
            }
            @if (candidates()[kind] === 'stale') {
              <p role="status">
                Saved {{ draftLabel(kind) }} draft belongs to an expired, unsupported or changed
                revision. It cannot be recovered.
              </p>
            }
            @if (candidates()[kind] === 'unavailable') {
              <p role="status">Tab storage is unavailable. Edits remain in memory only.</p>
            }
            @if (
              candidates()[kind] === 'ready' || candidates()[kind] === 'stale' || hasIntent(kind)
            ) {
              <button matButton (click)="discardDraft(kind)" [disabled]="busy()">
                Discard {{ draftLabel(kind) }} draft
              </button>
            }
            @if (stale(kind)) {
              <p role="alert">
                Current evidence changed. Your edits are retained, but submission is blocked.
              </p>
              <button matButton (click)="rebase(kind)" [disabled]="busy() || !scope(kind)">
                Use refreshed revision for {{ draftLabel(kind) }} draft
              </button>
            }
          </section>
        }
      }
      @if (draftMessage()) {
        <p role="status">{{ draftMessage() }}</p>
      }
    </section>
    }
    <button matButton (click)="refresh()" [disabled]="busy()">Refresh confirmation register</button>
    <audit-state [loading]="ws.loading()" [error]="ws.error()" label="confirmation register" />
    @if (ws.data(); as w) {
      @if (w.outstandingCritical) {
        <p role="alert">
          {{ w.outstandingCritical }} critical confirmation(s) remain outstanding.
          @if (w.nativeManualPreDispatchOnly) { This count covers all pages and filters. }
          @else { Report generation remains held until the required evidence and human review clear the server gates. }
        </p>
      }
      <label
        >Confirmation filter
        <select
          [value]="filter()"
          (change)="filterFromEvent($event)"
          [disabled]="busy() || uncertain()"
        >
          <option value="ALL">All cases</option>
          <option value="OUTSTANDING">Outstanding cases</option>
          <option value="CRITICAL">Critical cases</option>
        </select></label
      >
      <div class="table-scroll">
        <table>
          <caption>
            Authorized confirmation cases
          </caption>
          <thead>
            <tr>
              <th>Source / respondent</th>
              <th>Booked amount</th>
              <th>State</th>
              <th>Criticality</th>
              <th>Dispatch / follow-up</th>
              <th>Owner</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            @for (c of w.items; track c.id) {
              <tr>
                <td>{{ areaLabel(c.areaCode) }} · {{ c.sourceRecordId }}<br />{{ c.respondent }}</td>
                <td>
                  {{ w.nativeManualPreDispatchOnly ? c.bookedAmount : (c.bookedAmount | money) }} {{ c.currency }}<br />
                  <small>{{ w.nativeManualPreDispatchOnly ? 'Manually declared, not verified' : 'Booked-source proof is shown in case detail.' }}</small>
                </td>
                <td><audit-status [value]="c.status" /></td>
                <td>{{ c.critical ? 'Critical' : 'Not marked critical' }}</td>
                <td>
                  @if ('outstanding' in c) {
                    {{ c.outstanding ? 'Outstanding' : c.critical ? 'Response independently reviewed' : 'Request approved' }}
                    <br /><small>Dispatch unverified</small>
                  } @else {
                    {{ c.dispatchedAt ?? 'Not dispatched' }}<br />{{ c.monitoring }}
                  }
                </td>
                <td>
                  <code>{{ c.ownerId }}</code>
                </td>
                <td>
                  <button
                    matButton
                    (click)="select(c.id)"
                    [disabled]="busy() || uncertain()"
                    [attr.aria-label]="'Review confirmation for ' + c.respondent"
                  >
                    Review case
                  </button>
                </td>
              </tr>
            } @empty {
              <tr>
                <td colspan="7">No confirmation cases match this authorized filter.</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <nav aria-label="Confirmation pages">
        <button matButton (click)="move(-1)" [disabled]="page() === 0 || busy() || uncertain()">
          Previous confirmation page</button
        >Page {{ page() + 1
        }}<button matButton (click)="move(1)" [disabled]="!w.hasMore || busy() || uncertain()">
          Next confirmation page
        </button>
      </nav>
      @if (w.canPrepare) {
        <details
          class="panel"
          [open]="createExpanded()"
          (toggle)="createExpanded.set($any($event.target).open)"
        >
          <summary>Prepare confirmation</summary>
          <form (submit)="$event.preventDefault(); create()">
            <fieldset [disabled]="busy() || uncertain() || bankSourceBusy()">
              <legend>New case identity</legend>
              <label>Confirmation area<select [formField]="createForm.areaCode"><option value="" disabled>Select an area</option>@for (code of w.areaCodes; track code) { <option [value]="code">{{ areaLabel(code) }}</option> }</select></label
              >@if (w.nativeManualPreDispatchOnly && criticalByDefault(createModel().areaCode)) { <p role="status" data-critical-default>Critical by default. The Engagement Partner can change this until the request is approved for sending. Include nil and closed bank accounts.</p> }
              <label>Source record<input [formField]="createForm.sourceRecordId" /></label>
              @if (!w.nativeManualPreDispatchOnly && createModel().areaCode === 'CASH_BANK') {
                <section aria-label="Approved Bank booked-source selection">
                  <h3>Approved Bank booked source</h3>
                  <p>
                    Selecting a source derives the exact signed ledger balance and currency. The
                    respondent, source-record reference, account scope and contact evidence remain
                    your explicit declarations; no bank schedule is mapped to them automatically.
                  </p>
                  <button matButton type="button" (click)="loadBankSourceCandidates()"
                    [disabled]="busy() || uncertain() || bankSourceBusy()">
                    {{ bankSourceListRequested() ? 'Refresh approved Bank source candidates' : 'Load approved Bank source candidates' }}
                  </button>
                  @if (bankSourceListRequested()) {
                    <audit-state [loading]="bankSources.loading()" [error]="bankSources.error()" label="approved Bank booked sources" />
                  }
                  @if (bankSources.data(); as bankPage) {
                    @for (source of bankPage.sources; track source.reconciliationId) {
                      <article>
                        <h4>{{ source.entityIdentifier }} · as of {{ source.sourceAsOfDate }}</h4>
                        <p>
                          Ledger booked amount <code>{{ source.bookedAmount ?? 'Unavailable' }}</code>
                          {{ source.currency }} · reconciliation <code>{{ source.reconciliationId }}</code>
                        </p>
                        <p>
                          Ledger schedule <code>{{ source.ledgerScheduleId }}</code> · statement schedule
                          <code>{{ source.statementScheduleId }}</code> · generation {{ source.inputGeneration }}
                        </p>
                        <p>{{ source.eligible ? 'Eligible source candidate' : 'Unavailable source' }}{{ source.blocker ? ' · ' + source.blocker : '' }}</p>
                        <button matButton type="button" (click)="selectCreateBankSource(source)"
                          [disabled]="busy() || uncertain() || bankSourceBusy() || !source.eligible || source.bookedAmount === null || source.snapshotSha256 === null">
                          Select this exact Bank source
                        </button>
                      </article>
                    } @empty {
                      <p role="status">No Bank source candidates are available on this page.</p>
                    }
                    <nav aria-label="Approved Bank source pages">
                      <button matButton type="button" (click)="moveBankSourcePage(-1)"
                        [disabled]="bankSourcePage() === 0 || bankSourceBusy()">Previous Bank source page</button>
                      Page {{ bankPage.page + 1 }}
                      <button matButton type="button" (click)="moveBankSourcePage(1)"
                        [disabled]="(bankPage.page + 1) * bankPage.pageSize >= bankPage.total || bankSourceBusy()">Next Bank source page</button>
                    </nav>
                  }
                  @if (sourceSelection('create'); as selection) {
                    <p [attr.role]="selection.state === 'stale' || selection.state === 'unavailable' ? 'alert' : 'status'">
                      {{ selection.message }} · pinned hash <code>{{ selection.expectedSnapshotSha256 }}</code>
                    </p>
                    @if (selection.source; as source) {
                      <p>Source as of {{ source.sourceAsOfDate }}; confirmation date remains {{ createModel().confirmationDate || 'not entered' }}.</p>
                    }
                    <button matButton type="button" (click)="clearCreateBankSource()" [disabled]="busy() || uncertain() || bankSourceBusy()">
                      Discard source selection and switch to manual unverified entry
                    </button>
                  }
                </section>
              }
              @if (!w.nativeManualPreDispatchOnly && createModel().bookedSource && createModel().areaCode !== 'CASH_BANK') {
                <p role="alert">A Bank source pin can only be used for the CASH_BANK area.</p>
                <button matButton type="button" (click)="clearCreateBankSource()" [disabled]="busy() || uncertain() || bankSourceBusy()">
                  Discard incompatible Bank source pin
                </button>
              }
              @if (!createModel().bookedSource) {
                <p role="status">Manual booked amount entry has no typed approved-source proof and remains unverified.</p>
              }
              <label for="confirmation-booked-amount">Booked amount
                @if (createModel().bookedSource) {
                  <input id="confirmation-booked-amount" [value]="createModel().bookedAmount" readonly aria-describedby="amount-help" />
                } @else {
                  <input id="confirmation-booked-amount" [formField]="createForm.bookedAmount" inputmode="decimal" aria-describedby="amount-help" />
                }
              </label>
              <p id="amount-help">
                Use an exact decimal amount with up to {{ w.nativeManualPreDispatchOnly ? 13 : 14 }} whole digits and 6 decimal places.
                Unsupported precision is refused. No browser financial calculation determines the
                result.
              </p>
              @if (w.nativeManualPreDispatchOnly) { <p>Required engagement currency: {{ w.currency }}.</p> }
              <label for="confirmation-currency">Currency
                @if (createModel().bookedSource) {
                  <input id="confirmation-currency" [value]="createModel().currency" readonly />
                } @else {
                  <input id="confirmation-currency" [formField]="createForm.currency" />
                }
              </label
              ><label
                >Confirmation date<input type="date" [formField]="createForm.confirmationDate"
              /></label>
              <label>Respondent<input [formField]="createForm.respondent" /></label
              ><label
                >{{ w.nativeManualPreDispatchOnly ? 'Declared contact source' : 'Validated contact source' }}<textarea
                  [formField]="createForm.contactValidationSource"
                ></textarea>
              </label>
              <label
                ><input type="checkbox" [formField]="createForm.reviewed" />I reviewed the case
                identity, amount, date and contact source.</label
              >
              <button matButton="filled" [disabled]="!canCreate()">
                Prepare reviewed confirmation
              </button>
            </fieldset>
          </form>
        </details>
      }
      @if (w.canPrepare) {
        <details
          class="panel"
          [open]="batchExpanded()"
          (toggle)="batchExpanded.set($any($event.target).open)"
        >
          <summary>Prepare confirmation batch</summary>
          <form (submit)="$event.preventDefault(); createBatch()">
            <fieldset [disabled]="busy() || uncertain() || bankSourceBusy()">
              <legend>Reviewed batch identity</legend>
              <p>
                Every case is prepared together or the entire batch is refused. This prepares local
                drafts and sends no confirmations. Up to 100 cases may share an area, currency and
                confirmation date.
              </p>
              <label>Batch confirmation area<select [formField]="batchForm.areaCode"><option value="" disabled>Select an area</option>@for (code of w.areaCodes; track code) { <option [value]="code">{{ areaLabel(code) }}</option> }</select></label>
              @if (w.nativeManualPreDispatchOnly && criticalByDefault(batchModel().areaCode)) { <p role="status">Every case in this batch starts as critical. The Engagement Partner can change this until a request is approved for sending.</p> }
              <label for="confirmation-batch-currency">Batch currency
                @if (batchHasTypedSource()) {
                  <input id="confirmation-batch-currency" [value]="batchModel().currency" readonly />
                } @else {
                  <input id="confirmation-batch-currency" [formField]="batchForm.currency" />
                }
              </label>
              <label
                >Batch confirmation date<input type="date" [formField]="batchForm.confirmationDate"
              /></label>
              @if (!w.nativeManualPreDispatchOnly) { <label
                >Linked applicable procedure ID (optional)<input
                  [formField]="batchForm.procedureId"
              /></label> }
              @for (c of batchModel().cases; track $index; let i = $index) {
                <fieldset>
                  <legend>Batch case {{ i + 1 }}</legend>
                  <label
                    >Batch source record {{ i + 1
                    }}<input [formField]="batchForm.cases[i].sourceRecordId"
                  /></label>
                  @if (!w.nativeManualPreDispatchOnly && batchModel().areaCode === 'CASH_BANK') {
                    <section [attr.aria-label]="'Approved Bank source selection for batch case ' + (i + 1)">
                      <h4>Approved Bank booked source</h4>
                      <p>Source selection derives the signed ledger balance. Respondent, source-record reference and validated contact remain human declared.</p>
                      <button matButton type="button" (click)="loadBankSourceCandidates()" [disabled]="busy() || uncertain() || bankSourceBusy()">
                        {{ bankSourceListRequested() ? 'Refresh approved Bank source candidates' : 'Load approved Bank source candidates' }}
                      </button>
                      @if (bankSourceListRequested()) {
                        <audit-state [loading]="bankSources.loading()" [error]="bankSources.error()" label="approved Bank booked sources" />
                      }
                      @if (bankSources.data(); as bankPage) {
                        @for (source of bankPage.sources; track source.reconciliationId) {
                          <article>
                            <p>{{ source.entityIdentifier }} · as of {{ source.sourceAsOfDate }} ·
                              <code>{{ source.bookedAmount ?? 'Unavailable' }}</code> {{ source.currency }}</p>
                            <p>Reconciliation <code>{{ source.reconciliationId }}</code> · ledger <code>{{ source.ledgerScheduleId }}</code> · statement <code>{{ source.statementScheduleId }}</code> · generation {{ source.inputGeneration }}</p>
                            <p>{{ source.eligible ? 'Eligible source candidate' : 'Unavailable source' }}{{ source.blocker ? ' · ' + source.blocker : '' }}</p>
                            <button matButton type="button" (click)="selectBatchBankSource(i, source)"
                              [disabled]="busy() || uncertain() || bankSourceBusy() || !source.eligible || source.bookedAmount === null || source.snapshotSha256 === null">
                              Select this exact source for case {{ i + 1 }}
                            </button>
                          </article>
                        } @empty {
                          <p role="status">No Bank source candidates are available on this page.</p>
                        }
                        <nav [attr.aria-label]="'Approved Bank source pages for case ' + (i + 1)">
                          <button matButton type="button" (click)="moveBankSourcePage(-1)" [disabled]="bankSourcePage() === 0 || bankSourceBusy()">Previous source page</button>
                          Page {{ bankPage.page + 1 }}
                          <button matButton type="button" (click)="moveBankSourcePage(1)" [disabled]="(bankPage.page + 1) * bankPage.pageSize >= bankPage.total || bankSourceBusy()">Next source page</button>
                        </nav>
                      }
                      @if (sourceSelection('batch:' + i); as selection) {
                        <p [attr.role]="selection.state === 'stale' || selection.state === 'unavailable' ? 'alert' : 'status'">
                          {{ selection.message }} · pinned hash <code>{{ selection.expectedSnapshotSha256 }}</code>
                        </p>
                        @if (selection.source; as source) {
                          <p>Source as of {{ source.sourceAsOfDate }}; batch confirmation date remains {{ batchModel().confirmationDate || 'not entered' }}.</p>
                        }
                        <button matButton type="button" (click)="clearBatchBankSource(i)" [disabled]="busy() || uncertain() || bankSourceBusy()">
                          Discard source selection and use manual unverified entry
                        </button>
                      }
                    </section>
                  }
                  @if (c.bookedSource && batchModel().areaCode !== 'CASH_BANK') {
                    <p role="alert">A Bank source pin can only be used for the CASH_BANK area.</p>
                    <button matButton type="button" (click)="clearBatchBankSource(i)" [disabled]="busy() || uncertain() || bankSourceBusy()">
                      Discard incompatible Bank source pin
                    </button>
                  }
                  @if (!c.bookedSource) {
                    <p role="status">Manual booked amount entry has no typed approved-source proof and remains unverified.</p>
                  }
                  <label [for]="'confirmation-batch-amount-' + i">Batch booked amount {{ i + 1 }}
                    @if (c.bookedSource) {
                      <input [id]="'confirmation-batch-amount-' + i" [value]="c.bookedAmount" readonly />
                    } @else {
                      <input [id]="'confirmation-batch-amount-' + i" [formField]="batchForm.cases[i].bookedAmount" inputmode="decimal" />
                    }
                  </label>
                  <label
                    >Batch respondent {{ i + 1 }}<input [formField]="batchForm.cases[i].respondent"
                  /></label>
                  <label
                    >{{ w.nativeManualPreDispatchOnly ? 'Batch declared contact source' : 'Batch validated contact source' }} {{ i + 1
                    }}<textarea [formField]="batchForm.cases[i].contactValidationSource"></textarea>
                  </label>
                  <button
                    matButton
                    type="button"
                    (click)="removeBatchCase(i)"
                    [disabled]="batchModel().cases.length === 1"
                    [attr.aria-label]="'Remove batch case ' + (i + 1)"
                  >
                    Remove case
                  </button>
                </fieldset>
              }
              <button
                matButton
                type="button"
                (click)="addBatchCase()"
                [disabled]="batchModel().cases.length >= 100"
              >
                Add batch case
              </button>
              <p role="status">
                {{ batchModel().cases.length }} case(s) selected. Review each exact amount, identity
                and contact source above. Typed source rows require a current exact pin; any manual
                row remains unverified. Duplicate trimmed source records and unsupported amounts are refused.
              </p>
              <label
                ><input type="checkbox" [formField]="batchForm.reviewed" />I reviewed every batch
                case and the shared area, currency and date. @if (!w.nativeManualPreDispatchOnly) { I reviewed the procedure, if linked. }</label
              >
              <button matButton="filled" [disabled]="!canCreateBatch()">
                Prepare reviewed batch
              </button>
            </fieldset>
          </form>
        </details>
      }
    }
    <audit-state
      [loading]="detail.loading()"
      [error]="detail.error()"
      label="current confirmation evidence"
    />
    @if (detail.data(); as d) {
      <section class="panel" aria-labelledby="case-review">
        <h2 id="case-review">{{ d.case.respondent }} · current case review</h2>
        <p>
          <code>{{ d.case.id }}</code> · {{ d.case.status }} ·
          {{ d.case.critical ? 'Critical' : 'Not marked critical' }}
        </p>
        <p>
          Source {{ areaLabel(d.case.areaCode) }} · {{ d.case.sourceRecordId }} · confirmation date
          {{ d.case.confirmationDate }}
        </p>
        <p>
          Exact booked amount <code>{{ d.case.bookedAmount }}</code> {{ d.case.currency }}
        </p>
        @if (d.nativeManualPreDispatchOnly) {
          @if (d.case.criticalityRationale) { <p>Criticality reason: {{ d.case.criticalityRationale }}</p> }
          @if (d.case.critical && d.case.status === 'APPROVED') { <p>This request is approved for sending, so it stays critical. If no usable reply comes back, the Engagement Partner decides the effect on the opinion in Completion.</p> }
          <p>Declared contact source: {{ d.contactValidationSource }}</p>
          <p>The booked amount, contact source and dispatch are unverified here. Check original evidence independently.</p>
          @if (d.assessment; as assessment) {
            @if (assessment.source; as source) {
              <section aria-label="Current response evidence">
                <h3>Response assessment · revision {{ assessment.revision }}</h3>
                <audit-status [value]="assessment.outcome ?? ''" />
                <dl>
                  <dt>Recorded at</dt><dd>{{ assessment.recordedAt }}</dd>
                  <dt>Prepared by</dt><dd><code>{{ assessment.preparerId }}</code></dd>
                  @if (assessment.reviewerId) { <dt>Reviewed by</dt><dd><code>{{ assessment.reviewerId }}</code></dd> }
                  <dt>Source and channel</dt><dd>{{ source.origin }} · {{ source.channel }}</dd>
                  <dt>Dispatch reference</dt><dd>{{ source.dispatchReference }}</dd>
                  @if (source.original; as original) {
                    <dt>Finalized upload version</dt><dd>{{ original.documentVersionId }}</dd>
                    <dt>Original SHA-256</dt><dd style="overflow-wrap:anywhere">{{ original.sha256 }}</dd>
                    <dt>Retained file</dt><dd><button matButton type="button" [disabled]="busy()"
                      (click)="downloadOriginal(assessment.revision, original)">Download original file</button></dd>
                  }
                  @if (source.alternative; as alternative) {
                    <dt>Alternative procedures</dt><dd>{{ alternative.procedure }}</dd>
                    <dt>Alternative evidence reference</dt><dd>{{ alternative.reference }}</dd>
                  }
                  @if (source.reminder; as reminder) {
                    <dt>Recorded reminder</dt><dd>{{ reminder.sentOn }} UTC · {{ reminder.channel }} · {{ reminder.reference }}</dd>
                  }
                  <dt>Original evidence reference</dt><dd>{{ source.reference }}</dd>
                  <dt>Preparer assessment</dt><dd>{{ source.assessment }}</dd>
                  @if (assessment.confirmedAmount !== null) {
                    <dt>Confirmed amount</dt><dd>{{ assessment.confirmedAmount }} {{ d.case.currency }}</dd>
                    <dt>Difference from booked amount</dt><dd>{{ assessment.differenceAmount }} {{ d.case.currency }}</dd>
                  }
                  @if (assessment.conclusion) { <dt>Reviewer conclusion</dt><dd>{{ assessment.conclusion }}</dd> }
                </dl>
              </section>
            }
            @if (assessment.history.length) {
              <details>
                <summary>Previous response revisions ({{ assessment.history.length }})</summary>
                <p>Historical evidence only. Only the latest assessment affects clearance.</p>
                @if (assessment.hasOlder) { <p>Showing the ten most recent prior revisions.</p> }
                @for (prior of assessment.history; track prior.revision) {
                  <article>
                    <h4>Revision {{ prior.revision }} · {{ prior.outcome }}</h4>
                    <p>{{ prior.recordedAt }} · Prepared by <code>{{ prior.preparerId }}</code></p>
                    @if (prior.reviewerId) { <p>Reviewed by <code>{{ prior.reviewerId }}</code></p> }
                    @if (prior.source; as evidence) {
                      <p>{{ evidence.origin }} · {{ evidence.channel }} · Case revision {{ evidence.caseRevision }}</p>
                      <p>Dispatch reference: {{ evidence.dispatchReference }}</p>
                      @if (evidence.original; as original) {
                        <button matButton type="button" [disabled]="busy()" (click)="downloadOriginal(prior.revision, original)">
                          Download original for revision {{ prior.revision }}</button>
                        <p style="overflow-wrap:anywhere">Finalized upload version: {{ original.documentVersionId }} · SHA-256: {{ original.sha256 }}</p>
                      }
                      @if (evidence.alternative; as alternative) {
                        <p>Alternative procedures: {{ alternative.procedure }} · {{ alternative.reference }}</p>
                      }
                      @if (evidence.reminder; as reminder) {
                        <p>Recorded reminder: {{ reminder.sentOn }} UTC · {{ reminder.channel }} · {{ reminder.reference }}</p>
                      }
                      <p>Evidence reference: {{ evidence.reference }}</p>
                      <p>Preparer assessment: {{ evidence.assessment }}</p>
                    }
                    @if (prior.confirmedAmount !== null) { <p>Confirmed amount: {{ prior.confirmedAmount }} {{ d.case.currency }}</p> }
                    @if (prior.differenceAmount !== null) { <p>Difference: {{ prior.differenceAmount }} {{ d.case.currency }}</p> }
                    @if (prior.conclusion) { <p>Reviewer conclusion: {{ prior.conclusion }}</p> }
                  </article>
                }
              </details>
            }
          }
        } @else {
        @if (d.bookedSource; as source) {
          <section aria-label="Retained booked-source proof">
            <h3>Typed booked-source proof</h3>
            <p>
              Currentness:
              {{ source.currentness === 'CURRENT' ? 'CURRENT' : source.currentness === 'STALE' ? 'STALE' : 'UNAVAILABLE' }}
            </p>
            <p>
              Original source {{ source.kind }} · reconciliation <code>{{ source.reconciliationId }}</code>
            </p>
            <p>
              Source as of {{ source.sourceAsOfDate ?? 'Unavailable' }} · confirmation date
              {{ d.case.confirmationDate }} · retained amount
              <code>{{ source.bookedAmount ?? 'Unavailable' }}</code> {{ source.currency ?? '' }}
            </p>
            <p>Source snapshot SHA-256 <code>{{ source.snapshotSha256 }}</code></p>
            <p>
              Ledger schedule <code>{{ source.ledgerScheduleId }}</code> · source hash
              <code>{{ source.ledgerSourceHash ?? 'Unavailable' }}</code>
            </p>
            <p>
              Statement schedule <code>{{ source.statementScheduleId }}</code> · source hash
              <code>{{ source.statementSourceHash ?? 'Unavailable' }}</code>
            </p>
            @if (source.currentness === 'STALE') {
              <p role="alert">The retained source proof is stale. Its original amount, hash and IDs remain unchanged.</p>
            } @else if (source.currentness === 'UNAVAILABLE') {
              <p role="alert">Current source state is unavailable. The retained source proof is not treated as current.</p>
            }
            @if (source.blocker) {
              <p role="alert">Source blocker: {{ source.blocker }}</p>
            }
          </section>
        } @else {
          <p role="status">
            Legacy/manual confirmation: no typed approved booked-source proof is retained. The booked amount is unverified.
          </p>
        }
        <p>Contact validation: {{ d.contactValidationSource }}</p>
        <p>
          Observed dispatch: {{ d.case.dispatchedAt ?? 'Not dispatched' }} · reference
          {{ d.dispatchReference ?? 'None' }}
        </p>
        <h3>Response revisions</h3>
        @for (r of d.responses; track r.id) {
          <article>
            <h4>Revision {{ r.revision }} · {{ r.decision }}</h4>
            <p>
              {{ r.origin }} / {{ r.channel }} · {{ r.reference }} · received {{ r.receivedAt }}
            </p>
            <p>
              Exact confirmed amount <code>{{ r.confirmedAmount ?? 'No amount observed' }}</code> ·
              exact difference <code>{{ r.differenceAmount ?? 'Not applicable' }}</code>
              {{ d.case.currency }}
            </p>
            <p>{{ r.authenticityAssessment }}</p>
            <p>
              Independent reviewer {{ r.reviewerId ?? 'Required' }} ·
              {{ r.reviewedAt ?? 'Not reviewed' }}
            </p>
          </article>
        } @empty {
          <p>No response observations recorded.</p>
        }
        <h3>Alternative procedure revisions</h3>
        @for (a of d.alternatives; track a.id) {
          <article>
            <h4>{{ a.purpose }} · {{ a.status }}</h4>
            <ul>
              @for (ref of a.evidenceReferences; track $index) {
                <li>
                  <code>{{ ref }}</code>
                </li>
              }
            </ul>
            <p>{{ a.conclusion }}</p>
            <p>Reviewer {{ a.reviewerId ?? 'Required' }} · {{ a.reviewedAt ?? 'Not reviewed' }}</p>
          </article>
        } @empty {
          <p>No alternative work recorded.</p>
        }
        @if (d.closure; as closure) {
          <section aria-label="Retained closure decision">
            <h3>Retained closure decision</h3>
            <p>{{ closure.conclusion }}</p>
            <p>
              Closed by <code>{{ closure.closedByUserId }}</code> at {{ closure.closedAt }}
            </p>
            <p>
              Reviewed evidence SHA-256 <code>{{ closure.evidenceSha256 }}</code>
            </p>
          </section>
        } @else if (d.case.status === 'CLOSED') {
          <p role="status">
            Historical closure has no retained reviewer conclusion or evidence snapshot. No closure
            proof is inferred.
          </p>
        }
        }
        @if (!d.nativeManualPreDispatchOnly || actions().length) {
        <label
          >Case action<select
            aria-label="Case action"
            [value]="action()"
            (change)="actionFromEvent($event)"
            [disabled]="busy() || uncertain()"
          >
            <option value="">Select reviewed action</option>
            @for (a of actions(); track a) {
              <option [value]="a">{{ label(a) }}</option>
            }
          </select></label
        >
        }
        @if (action() && actions().includes(action())) {
          <form (submit)="$event.preventDefault(); act()">
            <fieldset [disabled]="busy() || uncertain()">
              <legend>{{ label(action()) }}</legend>
              @if (action() === 'OBSERVE') {
                <p>Record a reference to retained original evidence. This replaces the current assessment for review and cannot clear a critical case.</p>
                <label>Response source<select [formField]="actionForm.origin">
                  <option value="">Select source</option>
                  <option value="DIRECT">Direct from respondent</option>
                  <option value="FORWARDED">Forwarded copy</option>
                  <option value="NO_RESPONSE">No response</option>
                </select></label>
                @if (actionModel().origin === 'DIRECT' || actionModel().origin === 'FORWARDED') {
                  <fieldset>
                    <legend>Link original file (optional)</legend>
                    <p>Copy both values from your finalized fieldwork upload receipt. A file match does not verify the sender.</p>
                    <label>Document version ID<input [formField]="originalForm.documentVersionId" /></label>
                    <label>File SHA-256<input [formField]="originalForm.sha256" /></label>
                  </fieldset>
                }
                <label>Observed dispatch reference<input [formField]="actionForm.purpose" /></label>
                <label>Communication channel<input [formField]="actionForm.channel" /></label>
                <label>Original response or nonresponse reference<input [formField]="actionForm.reference" /></label>
                <fieldset>
                  <legend>Previously sent reminder (optional)</legend>
                  <p>Record one reminder with this observation. Complete all three fields or leave all blank. This does not send a message.</p>
                  <label>Reminder date (UTC)<input type="date" [formField]="reminderForm.sentOn" /></label>
                  <label>Reminder channel<input [formField]="reminderForm.channel" /></label>
                  <label>Reminder evidence reference<input [formField]="reminderForm.reference" /></label>
                </fieldset>
                @if (!d.case.critical && actionModel().origin === 'NO_RESPONSE') {
                  <fieldset>
                    <legend>Alternative procedures (optional)</legend>
                    <p>Provide both fields for independent review. This does not establish a direct response.</p>
                    <label>Procedures performed<textarea [formField]="actionForm.rationale"></textarea></label>
                    <label>Alternative evidence reference<input [formField]="actionForm.evidence" /></label>
                  </fieldset>
                }
                <label>Confirmed amount if applicable<input [formField]="actionForm.confirmedAmount" inputmode="decimal" /></label>
                <label>Assessment of source and authenticity<textarea [formField]="actionForm.authenticityAssessment"></textarea></label>
              }
              @if (action() === 'ASSESS_ALTERNATIVE') {
                <label>Alternative evidence decision<select [formField]="actionForm.decision">
                  <option value="AGREED">Select a decision</option>
                  <option value="SUFFICIENT">Sufficient evidence</option>
                  <option value="INSUFFICIENT">Further work required</option>
                </select></label>
                <label>Independent procedure conclusion<textarea [formField]="actionForm.conclusion"></textarea></label>
              }
              @if (action() === 'ASSESS') {
                <p>Check the retained original, independent contact verification and any difference from the booked amount. Forwarded copies cannot clear the case.</p>
                <label>Reliability decision<select [formField]="actionForm.decision">
                  <option value="AGREED">Select a decision</option>
                  @if (d.nativeManualPreDispatchOnly && d.assessment?.source?.origin === 'DIRECT') {
                    <option value="RELIABLE">Verified direct response</option>
                  }
                  <option value="UNRELIABLE">Unreliable response</option>
                </select></label>
                <label>Independent conclusion and difference review<textarea [formField]="actionForm.conclusion"></textarea></label>
              }
              @if (action() === 'DISPATCH') {
                <p>
                  This records evidence of actual dispatch. Preparing a document or pressing this
                  button is not delivery evidence.
                </p>
                <label
                  >Observed dispatch reference<input [formField]="actionForm.reference"
                /></label>
              }
              @if (action() === 'RESPONSE') {
                <label>Response origin<input [formField]="actionForm.origin" /></label
                ><label>Channel<input [formField]="actionForm.channel" /></label
                ><label
                  >Receipt / nonresponse observation reference<input
                    [formField]="actionForm.reference" /></label
                ><label
                  >Confirmed amount (leave blank if no amount)<input
                    [formField]="actionForm.confirmedAmount"
                    inputmode="decimal" /></label
                ><label
                  >Authenticity assessment<textarea
                    [formField]="actionForm.authenticityAssessment"
                  ></textarea></label
                ><label
                  >Explicit decision<select
                    aria-label="Explicit decision"
                    [formField]="actionForm.decision"
                  >
                    <option value="AGREED">Agreed</option>
                    <option value="DIFFERENCE">Difference</option>
                    <option value="NO_RESPONSE">No response</option>
                    <option value="ALTERNATIVE_REQUIRED">Alternative required</option>
                  </select></label
                >
                <p>A late response creates a new revision requiring fresh independent review.</p>
              }
              @if (action() === 'ALTERNATIVE') {
                <label>Purpose<textarea [formField]="actionForm.purpose"></textarea></label
                ><label
                  >Evidence references (one per line)<textarea
                    [formField]="actionForm.evidence"
                  ></textarea></label
                ><label
                  >Professional conclusion<textarea [formField]="actionForm.conclusion"></textarea>
                </label>
              }
              @if (action() === 'CLOSE') {
                <label
                  >Reviewer conclusion<textarea [formField]="actionForm.conclusion"></textarea>
                </label>
                <p>
                  Closure requires reviewed substantive response or current independently reviewed
                  alternative work. Nonresponse alone does not clear the gate.
                </p>
              }
              @if (action() === 'CRITICALITY') {
                <label
                  ><input type="checkbox" [formField]="actionForm.critical" />{{ d.nativeManualPreDispatchOnly ? 'Mark internal record critical' : 'Critical to the report' }}</label
                ><label
                  >Criticality rationale<textarea [formField]="actionForm.rationale"></textarea>
                </label>
              }
              <label
                ><input type="checkbox" [formField]="actionForm.reviewed" />I reviewed this exact
                case{{ d.nativeManualPreDispatchOnly && !isAssessment() ? ' as an internal pre-dispatch record' : ' and its current evidence revisions' }}.</label
              >
              <button matButton="filled" [disabled]="!canAct()">{{ label(action()) }}</button>
            </fieldset>
          </form>
        }
      </section>
    }
    @if (uncertain()) {
      <p role="status">
        Outcome unknown. No automatic retry occurs. Refresh persisted cases and evidence, then
        select and review again.
      </p>
    }
    @if (bankSourceMessage()) {
      <p role="status">{{ bankSourceMessage() }}</p>
    }
    <audit-command-message [message]="message()" [failed]="failed()" />
  `,
  styles: `
    label {
      display: block;
      margin-block: 0.8rem;
    }
    input:not([type='checkbox']),
    textarea,
    select {
      display: block;
      max-width: 100%;
      box-sizing: border-box;
    }
    form {
      display: block;
      min-width: 0;
      max-width: 100%;
    }
    textarea {
      width: 100%;
      min-width: 0;
    }
    fieldset {
      border: 0;
      padding: 0;
      margin: 0;
      min-inline-size: 0;
    }
    nav {
      display: flex;
      flex-wrap: wrap;
      gap: 1rem;
    }
    code {
      overflow-wrap: anywhere;
    }
  `,
})
export class Confirmations {
  private readonly api = inject(Api);
  private readonly drafts = inject(TabDrafts);
  private readonly dialogs = inject(MatDialog);
  private readonly session = inject(SessionService);
  protected readonly areaLabel = confirmationAreaLabel;
  protected readonly criticalByDefault = criticalByDefault;
  readonly id = routeGuid();
  readonly page = signal(0);
  readonly filter = signal('ALL');
  readonly selected = signal<string | null>(null);
  readonly ws = this.api.resource(
    () => (this.id() ? this.base() + '?page=' + this.page() + '&filter=' + this.filter() : null),
    (raw, path) => {
      const w = confirmationPage(raw, path);
      if (w.nativeManualPreDispatchOnly && (w.engagementId !== this.id() || w.page !== this.page())) throw new Error('Wrong confirmation register scope');
      return w;
    },
  );
  readonly detail = this.api.resource(
    () => (this.id() && this.selected() ? this.base() + '/' + this.selected() : null),
    (raw, path) => {
      const d = confirmationDetail(raw, path);
      if (d.nativeManualPreDispatchOnly && (d.case.id !== this.selected() || (this.ws.data()?.nativeManualPreDispatchOnly && d.case.currency !== this.ws.data()?.items.find(item => item.id === d.case.id)?.currency))) throw new Error('Wrong confirmation case scope');
      return d;
    },
  );
  readonly createModel = signal(emptyCreate());
  readonly createForm = form(this.createModel, (p) => {
    required(p.areaCode);
    maxLength(p.areaCode, 40);
    required(p.sourceRecordId);
    maxLength(p.sourceRecordId, 200);
    required(p.bookedAmount);
    required(p.currency);
    maxLength(p.currency, 3);
    required(p.confirmationDate);
    required(p.respondent);
    maxLength(p.respondent, 500);
    required(p.contactValidationSource);
    maxLength(p.contactValidationSource, 2000);
  });
  readonly batchModel = signal(emptyBatch());
  readonly batchForm = form(this.batchModel, (p) => {
    required(p.areaCode);
    maxLength(p.areaCode, 40);
    required(p.currency);
    maxLength(p.currency, 3);
    required(p.confirmationDate);
    maxLength(p.procedureId, 36);
    applyEach(p.cases, (c) => {
      required(c.sourceRecordId);
      maxLength(c.sourceRecordId, 200);
      required(c.bookedAmount);
      required(c.respondent);
      maxLength(c.respondent, 500);
      required(c.contactValidationSource);
      maxLength(c.contactValidationSource, 2000);
    });
  });
  readonly bankSourcePage = signal(0);
  readonly bankSourceListRequested = signal(false);
  readonly bankSources = this.api.resource(
    () => {
      const selectingBank =
        this.createModel().areaCode === 'CASH_BANK' || this.batchModel().areaCode === 'CASH_BANK';
      return this.id() && !this.ws.data()?.nativeManualPreDispatchOnly && selectingBank && this.bankSourceListRequested()
        ? this.base() + '/bank-sources?page=' + this.bankSourcePage() + '&pageSize=5'
        : null;
    },
    confirmationBankSourcePage,
    'Approved Bank booked sources are unavailable in this engagement.',
  );
  readonly bankSourceBusy = signal(false);
  readonly bankSourceMessage = signal('');
  readonly bankSourceSelections = signal<Record<string, BankSourceSelection>>({});
  readonly createExpanded = signal(false);
  readonly batchExpanded = signal(false);
  readonly draftKinds: DraftKind[] = ['create', 'batch', 'action'];
  readonly candidates = signal<Record<DraftKind, DraftRead<unknown>['state']>>({
    create: 'absent',
    batch: 'absent',
    action: 'absent',
  });
  readonly draftMessage = signal('');
  private readonly bases: Record<DraftKind, string> = { create: '', batch: '', action: '' };
  private readonly saved: Record<DraftKind, string> = { create: '', batch: '', action: '' };
  private readonly signatures: Record<DraftKind, string> = { create: '', batch: '', action: '' };
  private currentCase = '';
  private leaveDialog: MatDialogRef<UnsavedChangesDialog> | null = null;

  readonly original = signal({ documentVersionId: '', sha256: '' });
  readonly originalForm = form(this.original);
  private originalReceipt() {
    if (!['DIRECT', 'FORWARDED'].includes(this.actionModel().origin)) return undefined;
    const documentVersionId = this.original().documentVersionId.trim().toLowerCase();
    const sha256 = this.original().sha256.trim().toLowerCase();
    return documentVersionId || sha256 ? { documentVersionId, sha256 } : undefined;
  }
  readonly reminder = signal({ sentOn: '', channel: '', reference: '' });
  readonly reminderForm = form(this.reminder, p => {
    maxLength(p.channel, 40);
    maxLength(p.reference, 500);
  });
  private recordedReminder() {
    const { sentOn, channel, reference } = this.reminder();
    return sentOn || channel.trim() || reference.trim()
      ? { sentOn, channel: channel.trim(), reference: reference.trim() } : undefined;
  }
  readonly actionModel = signal(emptyAction());
  readonly actionForm = form(this.actionModel, (p) => {
    maxLength(p.reference, 500);
    maxLength(p.origin, 40);
    maxLength(p.channel, 40);
    maxLength(p.authenticityAssessment, 4000);
    maxLength(p.purpose, 2000);
    maxLength(p.evidence, 20000);
    maxLength(p.conclusion, 4000);
    maxLength(p.rationale, 4000);
  });
  readonly action = signal('');
  readonly busy = signal(false);
  readonly uncertain = signal(false);
  readonly message = signal('');
  readonly failed = signal(false);
  private refreshing = false;
  constructor() {
    effect(() => {
      this.id();
      this.session.invalidation();
      untracked(() => {
        this.leaveDialog?.close('keep');
        this.selected.set(null);
        this.reset('create');
        this.reset('batch');
        this.reset('action');
        this.action.set('');
        this.currentCase = '';
        this.createExpanded.set(false);
        this.batchExpanded.set(false);
        this.message.set('');
        this.draftMessage.set('');
        this.uncertain.set(false);
        this.candidates.set({ create: 'absent', batch: 'absent', action: 'absent' });
        this.bankSourcePage.set(0);
        this.bankSourceListRequested.set(false);
        this.bankSourceBusy.set(false);
        this.bankSourceMessage.set('');
        this.bankSourceSelections.set({});
      });
    });
    effect(() => {
      const d = this.detail.data();
      if (d)
        untracked(() => {
          if (d.case.id !== this.currentCase) {
            this.currentCase = d.case.id;
            this.reset('action');
            this.action.set('');
          }
          this.actionModel.update((m) => ({ ...m, reviewed: false }));
          if (this.stale('action')) this.saved.action = '';
          this.checkCandidate('action');
        });
    });
    effect(() => {
      const w = this.ws.data();
      if (w)
        untracked(() => {
          this.createModel.update((m) => ({ ...m, reviewed: false }));
          this.batchModel.update((m) => ({ ...m, reviewed: false }));
          if (this.stale('create')) this.saved.create = '';
          if (this.stale('batch')) this.saved.batch = '';
          this.checkCandidate('create');
          this.checkCandidate('batch');
          if (this.refreshing) {
            this.refreshing = false;
            this.uncertain.set(false);
            this.message.set('Persisted register refreshed. Select the case and review again.');
          }
        });
    });
    for (const kind of this.draftKinds)
      effect(() => {
        const signature = JSON.stringify(this.value(kind));
        const base = this.scope(kind)?.baseRevision;
        if (signature !== this.signatures[kind])
          untracked(() => {
            this.signatures[kind] = signature;
            if (this.hasIntent(kind) && !this.bases[kind] && base) this.bases[kind] = base;
            this.unreview(kind);
          });
      });
    inject(DestroyRef).onDestroy(() => this.leaveDialog?.close('keep'));
  }
  draftLabel(kind: DraftKind) {
    return kind === 'create' ? 'case' : kind === 'batch' ? 'batch' : 'action';
  }
  isAssessment() { return this.action() === 'OBSERVE' || this.action() === 'ASSESS' || this.action() === 'ASSESS_ALTERNATIVE'; }
  scope(kind: DraftKind): DraftScope | null {
    if (kind === 'action' && this.isAssessment()) return null;
    const baseRevision =
      kind === 'action' ? this.detail.data()?.reviewToken : this.ws.data()?.createReviewToken;
    const entity =
      'confirmations/' +
      this.id() +
      '/' +
      (kind === 'action' ? this.selected() + '/' + this.action() : kind);
    return this.id() && baseRevision && (kind !== 'action' || (this.selected() && this.action()))
      ? { entity, baseRevision }
      : null;
  }
  private value(kind: DraftKind) {
    if (kind === 'action' && this.action() === 'OBSERVE')
      return { ...intent(this.actionModel()), original: this.originalReceipt(), reminder: this.recordedReminder() };
    return intent(
      kind === 'create'
        ? this.createModel()
        : kind === 'batch'
          ? this.batchModel()
          : this.actionModel(),
    );
  }
  private validate(kind: DraftKind, raw: unknown): unknown | null {
    return kind === 'create'
      ? createDraft(raw)
      : kind === 'batch'
        ? batchDraft(raw)
        : actionDraft(raw);
  }
  hasIntent(kind: DraftKind) {
    const empty =
      kind === 'create'
        ? emptyCreate()
        : kind === 'batch'
          ? emptyBatch()
          : { ...emptyAction(), critical: this.detail.data()?.case.critical ?? false };
    return JSON.stringify(this.value(kind)) !== JSON.stringify(intent(empty));
  }
  private dirty(kind: DraftKind) {
    return this.hasIntent(kind) && JSON.stringify(this.value(kind)) !== this.saved[kind];
  }
  stale(kind: DraftKind) {
    const base = this.scope(kind)?.baseRevision;
    return !!base && !!this.bases[kind] && base !== this.bases[kind] && this.hasIntent(kind);
  }
  private unreview(kind: DraftKind) {
    if (kind === 'create') this.createModel.update((m) => ({ ...m, reviewed: false }));
    else if (kind === 'batch') this.batchModel.update((m) => ({ ...m, reviewed: false }));
    else this.actionForm.reviewed().reset(false);
  }
  private reset(kind: DraftKind) {
    if (kind === 'action') this.original.set({ documentVersionId: '', sha256: '' });
    if (kind === 'action') this.reminder.set({ sentOn: '', channel: '', reference: '' });
    if (kind === 'create') this.createModel.set(emptyCreate());
    else if (kind === 'batch') this.batchModel.set(emptyBatch());
    else
      this.actionModel.set({
        ...emptyAction(),
        critical: this.detail.data()?.case.critical ?? false,
      });
    this.bases[kind] = '';
    this.saved[kind] = '';
    this.signatures[kind] = '';
  }
  private checkCandidate(kind: DraftKind) {
    const scope = this.scope(kind);
    if (scope)
      this.candidates.update((c) => ({
        ...c,
        [kind]: this.drafts.read(scope, (raw) => this.validate(kind, raw)).state,
      }));
  }
  saveDraft(kind: DraftKind, pending = this.uncertain()): boolean {
    const scope = this.scope(kind);
    if (!scope || (!this.hasIntent(kind) && !pending)) return false;
    if (this.stale(kind)) {
      this.draftMessage.set(
        'Evidence changed. Keep this page open, inspect the refreshed revision and explicitly use it before saving your edits.',
      );
      return false;
    }
    const stored = this.drafts.save(
      { ...scope, baseRevision: this.bases[kind] || scope.baseRevision },
      this.value(kind),
      (raw) => this.validate(kind, raw),
      pending,
    );
    this.draftMessage.set(
      stored
        ? 'Draft saved in this tab only. It expires in four hours; recovery requires fresh review.'
        : 'Draft could not be saved. Your edits remain in memory only; keep this page open.',
    );
    if (stored) {
      this.saved[kind] = JSON.stringify(this.value(kind));
      this.checkCandidate(kind);
    }
    return stored;
  }
  recoverDraft(kind: DraftKind) {
    const scope = this.scope(kind);
    if (!scope || this.busy() || this.hasIntent(kind)) return;
    const read = this.drafts.read(scope, (raw) => this.validate(kind, raw));
    this.candidates.update((c) => ({ ...c, [kind]: read.state }));
    if (read.state !== 'ready') return;
    if (kind === 'create') {
      this.createExpanded.set(true);
      const v = createDraft(read.draft.value);
      if (v) this.createModel.set({ ...v, reviewed: false });
    } else if (kind === 'batch') {
      this.batchExpanded.set(true);
      const v = batchDraft(read.draft.value);
      if (v) this.batchModel.set({ ...v, reviewed: false });
    } else {
      const v = actionDraft(read.draft.value);
      if (v) this.actionModel.set({ ...v, reviewed: false });
    }
    this.bases[kind] = scope.baseRevision;
    this.saved[kind] = JSON.stringify(this.value(kind));
    this.uncertain.set(read.draft.submissionPending);
    this.draftMessage.set(
      read.draft.submissionPending
        ? 'Submission may have started. Refresh persisted evidence before another action; no retry occurs.'
        : 'Draft recovered explicitly. Review the current evidence and your fields again before submitting.',
    );
    if (kind === 'create' || kind === 'batch') void this.inspectRecoveredBankSources(kind);
  }
  discardDraft(kind: DraftKind) {
    if (this.busy()) return;
    const scope = this.scope(kind);
    const removed = scope ? this.drafts.clear(scope.entity) : false;
    this.reset(kind);
    this.checkCandidate(kind);
    this.draftMessage.set(
      removed
        ? 'Tab draft discarded.'
        : 'Edits discarded from memory. Tab storage could not be cleared.',
    );
  }
  rebase(kind: DraftKind) {
    const scope = this.scope(kind);
    if (!scope || this.busy()) return;
    this.bases[kind] = scope.baseRevision;
    this.saved[kind] = '';
    this.unreview(kind);
    this.draftMessage.set(
      'Edits retained against the refreshed revision. Independently inspect current evidence and review again.',
    );
  }
  @HostListener('window:beforeunload', ['$event']) beforeUnload(event: BeforeUnloadEvent) {
    if (this.busy() || this.draftKinds.some((k) => this.dirty(k))) {
      event.preventDefault();
      event.returnValue = '';
    }
  }
  confirmNavigation(): boolean | Promise<boolean> {
    if (!this.session.current()) return true;
    if (this.busy()) return false;
    if (!this.draftKinds.some((k) => this.dirty(k))) return true;
    return this.resolveNavigation();
  }
  private async resolveNavigation(): Promise<boolean> {
    if (this.leaveDialog) return false;
    const epoch = this.session.invalidation(),
      engagement = this.id();
    const dialog = this.dialogs.open(UnsavedChangesDialog, {
      width: '540px',
      maxWidth: '95vw',
      disableClose: true,
    });
    this.leaveDialog = dialog;
    const result = await firstValueFrom(dialog.afterClosed());
    this.leaveDialog = null;
    if (epoch !== this.session.invalidation() || engagement !== this.id()) return false;
    if (result === 'save')
      return this.draftKinds
        .filter((k) => this.dirty(k))
        .map((k) => this.saveDraft(k))
        .every(Boolean);
    if (result === 'discard') {
      for (const k of this.draftKinds) if (this.dirty(k)) this.discardDraft(k);
      return true;
    }
    return false;
  }
  private protect(change: () => void) {
    const decision = this.confirmNavigation();
    if (typeof decision === 'boolean') {
      if (decision) change();
    } else
      void decision.then((ok) => {
        if (ok) change();
      });
  }
  addBatchCase() {
    if (!this.busy() && !this.uncertain() && this.batchModel().cases.length < 100)
      this.batchModel.update((m) => ({
        ...m,
        reviewed: false,
        cases: [...m.cases, emptyBatchCase()],
      }));
  }
  removeBatchCase(index: number) {
    if (!this.busy() && !this.uncertain() && !this.bankSourceBusy() && this.batchModel().cases.length > 1) {
      this.batchModel.update((m) => ({
        ...m,
        reviewed: false,
        cases: m.cases.filter((_, i) => i !== index),
      }));
      this.reindexBatchSourceSelections(index);
    }
  }
  sourceSelection(key: string) {
    return this.bankSourceSelections()[key] ?? null;
  }
  moveBankSourcePage(change: number) {
    if (this.bankSourceBusy() || this.busy() || this.uncertain()) return;
    this.bankSourcePage.update((page) => Math.max(0, page + change));
  }
  loadBankSourceCandidates() {
    if (
      this.ws.data()?.nativeManualPreDispatchOnly ||
      this.busy() ||
      this.uncertain() ||
      this.bankSourceBusy() ||
      (this.createModel().areaCode !== 'CASH_BANK' && this.batchModel().areaCode !== 'CASH_BANK')
    )
      return;
    const page = this.bankSourcePage();
    this.bankSourcePage.set(0);
    if (this.bankSourceListRequested()) {
      if (page === 0) this.bankSources.reload();
    } else this.bankSourceListRequested.set(true);
  }
  batchHasTypedSource() {
    return this.batchModel().cases.some((c) => !!c.bookedSource);
  }
  private bankSourcePin(option: ConfirmationBankSourceOption): ConfirmationBookedSourcePin | null {
    return option.eligible && option.bookedAmount !== null && option.snapshotSha256 !== null
      ? {
          kind: 'BANK_RECONCILIATION',
          reconciliationId: option.reconciliationId,
          expectedSnapshotSha256: option.snapshotSha256,
        }
      : null;
  }
  async selectCreateBankSource(option: ConfirmationBankSourceOption) {
    const pin = this.bankSourcePin(option);
    if (!pin || this.bankSourceBusy() || this.busy() || this.uncertain()) return;
    this.createModel.update((m) => ({
      ...m,
      bookedSource: pin,
      bookedAmount: '',
      currency: '',
      reviewed: false,
    }));
    await this.inspectBankSource('create', pin, option, 'create', -1, true);
  }
  async selectBatchBankSource(index: number, option: ConfirmationBankSourceOption) {
    const pin = this.bankSourcePin(option),
      model = this.batchModel();
    if (!pin || this.bankSourceBusy() || this.busy() || this.uncertain() || !model.cases[index]) return;
    this.batchModel.update((m) => ({
      ...m,
      reviewed: false,
      cases: m.cases.map((c, i) =>
        i === index ? { ...c, bookedSource: pin, bookedAmount: '' } : c,
      ),
    }));
    await this.inspectBankSource('batch:' + index, pin, option, 'batch', index, true);
  }
  clearCreateBankSource() {
    if (this.busy() || this.uncertain() || this.bankSourceBusy()) return;
    this.createModel.update((m) => {
      const manual = { ...m };
      delete manual.bookedSource;
      return { ...manual, bookedAmount: '', currency: '', reviewed: false };
    });
    this.bankSourceSelections.update((all) => {
      const next = { ...all };
      delete next['create'];
      return next;
    });
    this.bankSourceMessage.set('Typed source discarded. Manual amount entry is unverified and requires fresh review.');
  }
  clearBatchBankSource(index: number) {
    if (this.busy() || this.uncertain() || this.bankSourceBusy() || !this.batchModel().cases[index]) return;
    this.batchModel.update((m) => {
      const hasOtherTypedSource = m.cases.some((c, i) => i !== index && !!c.bookedSource);
      return {
        ...m,
        currency: hasOtherTypedSource ? m.currency : '',
        reviewed: false,
        cases: m.cases.map((c, i) => {
          if (i !== index) return c;
          const manual = { ...c };
          delete manual.bookedSource;
          return { ...manual, bookedAmount: '' };
        }),
      };
    });
    this.bankSourceSelections.update((all) => {
      const next = { ...all };
      delete next['batch:' + index];
      return next;
    });
    this.bankSourceMessage.set('Typed source discarded. Manual amount entry is unverified and requires fresh review.');
  }
  private reindexBatchSourceSelections(removedIndex: number) {
    this.bankSourceSelections.update((all) => {
      const next: Record<string, BankSourceSelection> = {};
      for (const [key, value] of Object.entries(all)) {
        const match = /^batch:(\d+)$/.exec(key);
        if (!match) {
          next[key] = value;
          continue;
        }
        const index = Number(match[1]);
        if (index < removedIndex) next[key] = value;
        else if (index > removedIndex) next['batch:' + (index - 1)] = value;
      }
      return next;
    });
  }
  private bankSourceProblem(
    source: ConfirmationBankSourceOption,
    pin: ConfirmationBookedSourcePin,
    option: ConfirmationBankSourceOption | null,
  ): { state: 'stale' | 'unavailable'; message: string } | null {
    if (source.reconciliationId !== pin.reconciliationId)
      return { state: 'unavailable', message: 'The exact Bank source read returned a different identity.' };
    if (source.snapshotSha256 !== null && source.snapshotSha256 !== pin.expectedSnapshotSha256)
      return { state: 'stale', message: 'The Bank source hash changed after selection. Refresh the page and select it again explicitly.' };
    if (!source.eligible || source.blocker)
      return { state: 'unavailable', message: 'The selected Bank source is unavailable or blocked: ' + (source.blocker ?? 'source not eligible') };
    if (
      option &&
      (option.reconciliationId !== source.reconciliationId ||
        option.entityIdentifier !== source.entityIdentifier ||
        option.inputGeneration !== source.inputGeneration ||
        option.snapshotSha256 !== source.snapshotSha256 ||
        option.bookedAmount !== source.bookedAmount ||
        option.currency !== source.currency ||
        option.sourceAsOfDate !== source.sourceAsOfDate ||
        option.ledgerScheduleId !== source.ledgerScheduleId ||
        option.statementScheduleId !== source.statementScheduleId ||
        option.eligible !== source.eligible ||
        option.blocker !== source.blocker)
    )
      return { state: 'stale', message: 'The bounded candidate changed before exact-ID read. Refresh and select the current candidate again.' };
    if (source.snapshotSha256 !== pin.expectedSnapshotSha256)
      return { state: 'stale', message: 'The selected Bank source no longer has the pinned snapshot hash. Select the current source explicitly.' };
    if (
      source.sourceAsOfDate === null ||
      source.bookedAmount === null ||
      confirmationAmount(source.bookedAmount) !== source.bookedAmount ||
      source.currency === null ||
      !/^[A-Z]{3}$/.test(source.currency)
    )
      return { state: 'unavailable', message: 'The exact Bank source lacks a usable signed amount, currency or as-of date.' };
    return null;
  }
  private async inspectBankSource(
    ownerKey: string,
    pin: ConfirmationBookedSourcePin,
    option: ConfirmationBankSourceOption | null,
    formKind: 'create' | 'batch',
    caseIndex: number,
    applySourceAmount: boolean,
  ): Promise<boolean> {
    const epoch = this.session.invalidation(),
      engagement = this.id();
    this.bankSourceSelections.update((all) => ({
      ...all,
      [ownerKey]: {
        reconciliationId: pin.reconciliationId,
        expectedSnapshotSha256: pin.expectedSnapshotSha256,
        state: 'loading',
        source: null,
        message: 'Rechecking the exact Bank reconciliation and pinned snapshot…',
      },
    }));
    this.bankSourceBusy.set(true);
    this.bankSourceMessage.set('');
    try {
      const source = await this.api.get(
        this.base() + '/bank-sources/' + pin.reconciliationId,
        confirmationBankSourceOption,
      );
      if (epoch !== this.session.invalidation() || engagement !== this.id()) return false;
      let problem = this.bankSourceProblem(source, pin, option);
      if (!problem && formKind === 'create') {
        const model = this.createModel();
        if (
          model.areaCode !== 'CASH_BANK' ||
          model.bookedSource?.reconciliationId !== pin.reconciliationId ||
          model.bookedSource.expectedSnapshotSha256 !== pin.expectedSnapshotSha256
        )
          return false;
        if (!applySourceAmount && (model.bookedAmount !== source.bookedAmount || model.currency !== source.currency))
          problem = { state: 'stale', message: 'Recovered amount or currency no longer matches the pinned Bank source.' };
        else if (applySourceAmount)
          this.createModel.update((m) => ({ ...m, bookedAmount: source.bookedAmount!, currency: source.currency!, reviewed: false }));
      } else if (!problem && formKind === 'batch') {
        const model = this.batchModel(),
          item = model.cases[caseIndex];
        if (
          model.areaCode !== 'CASH_BANK' ||
          !item ||
          item.bookedSource?.reconciliationId !== pin.reconciliationId ||
          item.bookedSource.expectedSnapshotSha256 !== pin.expectedSnapshotSha256
        )
          return false;
        if (model.currency && model.currency !== source.currency)
          problem = { state: 'stale', message: 'Batch currency does not match this Bank source. No amount was applied.' };
        else if (!applySourceAmount && (item.bookedAmount !== source.bookedAmount || model.currency !== source.currency))
          problem = { state: 'stale', message: 'Recovered batch amount or currency no longer matches the pinned Bank source.' };
        else if (applySourceAmount)
          this.batchModel.update((m) => ({
            ...m,
            currency: m.currency || source.currency!,
            reviewed: false,
            cases: m.cases.map((c, i) => i === caseIndex ? { ...c, bookedAmount: source.bookedAmount! } : c),
          }));
      }
      if (epoch !== this.session.invalidation() || engagement !== this.id()) return false;
      const selection: BankSourceSelection = {
        reconciliationId: pin.reconciliationId,
        expectedSnapshotSha256: pin.expectedSnapshotSha256,
        state: problem?.state ?? 'current',
        source,
        message: problem?.message ?? 'Current exact Bank source is pinned; amount and currency are source-derived.',
      };
      this.bankSourceSelections.update((all) => ({ ...all, [ownerKey]: selection }));
      if (problem) this.bankSourceMessage.set(problem.message);
      return !problem;
    } catch (error) {
      if (epoch !== this.session.invalidation() || engagement !== this.id()) return false;
      const message = error instanceof Error ? error.message : 'The selected Bank source is unavailable.';
      this.bankSourceSelections.update((all) => ({
        ...all,
        [ownerKey]: {
          reconciliationId: pin.reconciliationId,
          expectedSnapshotSha256: pin.expectedSnapshotSha256,
          state: 'unavailable',
          source: null,
          message,
        },
      }));
      this.bankSourceMessage.set(message);
      return false;
    } finally {
      if (epoch === this.session.invalidation() && engagement === this.id()) this.bankSourceBusy.set(false);
    }
  }
  private async inspectRecoveredBankSources(kind: 'create' | 'batch') {
    if (kind === 'create') {
      const model = this.createModel();
      if (model.bookedSource)
        await this.inspectBankSource('create', model.bookedSource, null, 'create', -1, false);
      return;
    }
    for (const [index, item] of this.batchModel().cases.entries()) {
      if (item.bookedSource)
        await this.inspectBankSource('batch:' + index, item.bookedSource, null, 'batch', index, false);
    }
  }
  private bankSourceIsReady(
    ownerKey: string,
    pin: ConfirmationBookedSourcePin,
    amount: string,
    currency: string,
  ) {
    const selection = this.bankSourceSelections()[ownerKey],
      source = selection?.source;
    return !!selection &&
      selection.state === 'current' &&
      selection.reconciliationId === pin.reconciliationId &&
      selection.expectedSnapshotSha256 === pin.expectedSnapshotSha256 &&
      !!source &&
      source.eligible &&
      source.snapshotSha256 === pin.expectedSnapshotSha256 &&
      source.bookedAmount === amount &&
      source.currency === currency &&
      source.sourceAsOfDate !== null &&
      source.blocker === null;
  }
  canCreateBatch() {
    const m = this.batchModel(), w = this.ws.data(),
      sources = m.cases.map((c) => c.sourceRecordId.trim());
    return (
      !!w?.canPrepare &&
      (!w.nativeManualPreDispatchOnly || (!m.procedureId && m.currency === w.currency && w.areaCodes.some(code => code === m.areaCode) &&
        m.cases.every(c => !c.bookedSource && nativeConfirmationAmount(c.bookedAmount) !== null))) &&
      !this.batchForm().invalid() &&
      m.reviewed &&
      !this.stale('batch') &&
      !this.busy() &&
      !this.bankSourceBusy() &&
      !this.uncertain() &&
      m.cases.length >= 1 &&
      m.cases.length <= 100 &&
      new Set(sources).size === sources.length &&
      (m.cases.every((c) => !c.bookedSource) || m.areaCode === 'CASH_BANK') &&
      /^[A-Z]{3}$/.test(m.currency) &&
      /^\d{4}-\d{2}-\d{2}$/.test(m.confirmationDate) &&
      (!m.procedureId ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(m.procedureId)) &&
      m.cases.every(
        (c, i) =>
          !!confirmationAmount(c.bookedAmount) &&
          !!c.sourceRecordId.trim() &&
          !!c.respondent.trim() &&
          !!c.contactValidationSource.trim() &&
          (!c.bookedSource || this.bankSourceIsReady('batch:' + i, c.bookedSource, c.bookedAmount, m.currency)),
      )
    );
  }
  async createBatch() {
    if (!this.canCreateBatch()) return;
    const w = this.ws.data()!,
      m = this.batchModel();
    await this.send(
      'batch',
      this.base() + '/batch',
      {
        ...m,
        procedureId: m.procedureId || null,
        reviewToken: w.createReviewToken,
        cases: m.cases.map((c) => w.nativeManualPreDispatchOnly ? {
          sourceRecordId: c.sourceRecordId.trim(), respondent: c.respondent.trim(), contactValidationSource: c.contactValidationSource.trim(),
          bookedAmount: nativeConfirmationAmount(c.bookedAmount), bookedSource: null,
        } : { ...c, bookedAmount: confirmationAmount(c.bookedAmount) }),
      },
      () => this.reset('batch'),
    );
  }

  async downloadOriginal(revision: number, receipt: { documentVersionId: string; sha256: string }) {
    const detail = this.detail.data();
    if (this.busy() || !detail?.nativeManualPreDispatchOnly || !detail.assessment || detail.case.id !== this.selected()) return;
    const url = this.base() + '/' + detail.case.id + '/original';
    this.busy.set(true);
    try {
      const result = await this.api.download(url, {
        reviewToken: detail.reviewToken, headRevision: detail.assessment.revision, revision, ...receipt,
      }, ({ headers, byteCount, contentType }) => this.detail.data() === detail && detail.case.id === this.selected() &&
        byteCount > 0 && contentType === 'application/octet-stream' &&
        headers['x-confirmation-revision'] === String(revision) && headers['x-document-version-id'] === receipt.documentVersionId &&
        headers['x-auditsphere-document-sha256'] === receipt.sha256);
      if (this.detail.data() !== detail) return;
      this.failed.set(!result.ok);
      this.message.set(result.ok ? 'Original file download started.' : result.message);
    } finally {
      this.busy.set(false);
    }
  }
  private base() {
    return '/api/ui/engagements/' + this.id() + '/confirmations';
  }
  refresh() {
    if (this.busy()) return;
    this.protect(() => {
      this.refreshing = true;
      this.ws.reload();
      this.detail.reload();
    });
  }
  select(id: string) {
    if (!this.busy() && !this.uncertain() && id !== this.selected())
      this.protect(() => {
        this.reset('action');
        this.action.set('');
        this.selected.set(id);
      });
  }
  filterChanged(value: string) {
    if (!['ALL', 'OUTSTANDING', 'CRITICAL'].includes(value) || this.busy() || this.uncertain())
      return;
    this.protect(() => {
      this.reset('action');
      this.action.set('');
      this.selected.set(null);
      this.page.set(0);
      this.filter.set(value);
    });
  }
  move(change: number) {
    if (this.busy() || this.uncertain()) return;
    this.protect(() => {
      this.reset('action');
      this.action.set('');
      this.selected.set(null);
      this.page.update((p) => Math.max(0, p + change));
    });
  }
  filterFromEvent(event: Event) {
    const target = event.target as HTMLSelectElement,
      value = target.value;
    target.value = this.filter();
    this.filterChanged(value);
  }
  actionFromEvent(event: Event) {
    const target = event.target as HTMLSelectElement,
      value = target.value;
    target.value = this.action();
    this.chooseAction(value);
  }
  chooseAction(value: string) {
    if (value === this.action()) return;
    this.protect(() => {
      this.reset('action');
      this.action.set(this.actions().includes(value) ? value : '');
      this.checkCandidate('action');
    });
  }
  label(a: string) {
    return (
      (
        {
          OBSERVE: 'Record response evidence',
          ASSESS: 'Assess current response',
          ASSESS_ALTERNATIVE: 'Assess alternative procedures',
          APPROVE: 'Approve preparation',
          DISPATCH: 'Record observed dispatch',
          RESPONSE: 'Record response observation',
          REVIEW_RESPONSE: 'Review current response',
          ALTERNATIVE: 'Record alternative work',
          REVIEW_ALTERNATIVE: 'Review current alternative',
          CLOSE: 'Close reviewed case',
          CRITICALITY: 'Record criticality',
        } as Record<string, string>
      )[a] ?? 'Select action'
    );
  }
  actions(): string[] {
    const d = this.detail.data(),
      w = this.ws.data();
    if (!d || !w) return [];
    if (w.nativeManualPreDispatchOnly !== d.nativeManualPreDispatchOnly) return [];
    if (d.nativeManualPreDispatchOnly) {
      if (w.engagementId !== this.id() || !w.items.some(item => item.id === d.case.id && item.ownerId === d.case.ownerId)) return [];
      const result: string[] = [];
      if (w.canPrepare && d.assessment?.canPrepare) result.push('OBSERVE');
      if (w.canReview && d.assessment?.canReview) result.push(d.assessment.source?.alternative ? 'ASSESS_ALTERNATIVE' : 'ASSESS');
      if (w.canReview && d.canApprove && !d.preparedByMe) result.push('APPROVE');
      if (w.canSetCriticality && d.canSetCriticality) result.push('CRITICALITY');
      return result;
    }
    const result: string[] = [];
    if (w.canPrepare) {
      if (d.case.status === 'APPROVED') result.push('DISPATCH');
      if (d.case.dispatchedAt && d.case.status !== 'CLOSED') result.push('RESPONSE');
      if (['NO_RESPONSE', 'ALTERNATIVE_REQUIRED'].includes(d.case.status))
        result.push('ALTERNATIVE');
    }
    if (w.canReview) {
      if (d.case.status === 'DRAFT' && !d.preparedByMe) result.push('APPROVE');
      const r = d.responses[0],
        a = d.alternatives[0];
      if (r && !r.preparedByMe && !r.reviewerId) result.push('REVIEW_RESPONSE');
      if (a && !a.preparedByMe && a.status !== 'REVIEWED') result.push('REVIEW_ALTERNATIVE');
      if (!['DRAFT', 'CLOSED'].includes(d.case.status)) result.push('CLOSE');
    }
    if (w.canSetCriticality) result.push('CRITICALITY');
    return result;
  }
  canCreate() {
    const m = this.createModel(), w = this.ws.data();
    return (
      !!w?.canPrepare &&
      (!w.nativeManualPreDispatchOnly || (w.areaCodes.some(code => code === m.areaCode) && !m.bookedSource &&
        nativeConfirmationAmount(m.bookedAmount) !== null && m.currency === w.currency &&
        !!m.sourceRecordId.trim() && !!m.respondent.trim() && !!m.contactValidationSource.trim())) &&
      !this.createForm().invalid() &&
      m.reviewed &&
      !this.stale('create') &&
      !!confirmationAmount(m.bookedAmount) &&
      !this.bankSourceBusy() &&
      (!m.bookedSource || (m.areaCode === 'CASH_BANK' && this.bankSourceIsReady('create', m.bookedSource, m.bookedAmount, m.currency))) &&
      /^\d{4}-\d{2}-\d{2}$/.test(m.confirmationDate) &&
      !this.busy() &&
      !this.uncertain()
    );
  }
  canAct() {
    const m = this.actionModel(),
      a = this.action();
    if (
      this.stale('action') ||
      this.actionForm().invalid() ||
      !m.reviewed ||
      !this.actions().includes(a) ||
      this.busy() ||
      this.uncertain()
    )
      return false;
    if (a === 'ASSESS_ALTERNATIVE') return ['SUFFICIENT', 'INSUFFICIENT'].includes(m.decision) &&
      m.conclusion.trim().length >= 5 && m.conclusion.length <= 2000;
    if (a === 'OBSERVE' && m.origin === 'NO_RESPONSE' && (m.rationale.trim() || m.evidence.trim()) &&
        (m.rationale.trim().length < 5 || m.rationale.length > 2000 || !m.evidence.trim() || m.evidence.length > 500)) return false;
    const original = this.originalReceipt();
    if (a === 'OBSERVE' && original && (!guidPattern.test(original.documentVersionId) || !/^[a-f0-9]{64}$/.test(original.sha256))) return false;
    const reminder = this.recordedReminder();
    if (a === 'OBSERVE') return (!reminder || (!!reminder.sentOn && !!reminder.channel && !!reminder.reference &&
      !this.reminderForm().invalid() && reminder.sentOn <= new Date().toISOString().slice(0, 10))) && !!m.origin && !!m.channel.trim() && !!m.reference.trim() &&
      !!m.purpose.trim() && m.purpose.trim().length <= 500 && m.authenticityAssessment.trim().length >= 5 &&
      m.authenticityAssessment.length <= 2000 && (!m.confirmedAmount.trim() ||
        (m.origin !== 'NO_RESPONSE' && nativeConfirmationAmount(m.confirmedAmount) !== null));
    if (a === 'ASSESS') return ['RELIABLE','UNRELIABLE'].includes(m.decision) &&
      m.conclusion.trim().length >= 5 && m.conclusion.length <= 2000;
    if (a === 'DISPATCH') return !!m.reference.trim();
    if (a === 'RESPONSE')
      return (
        !!m.origin.trim() &&
        !!m.channel.trim() &&
        !!m.reference.trim() &&
        !!m.authenticityAssessment.trim() &&
        (!m.confirmedAmount.trim() || !!confirmationAmount(m.confirmedAmount))
      );
    if (a === 'ALTERNATIVE')
      return !!m.purpose.trim() && !!m.evidence.trim() && !!m.conclusion.trim();
    if (a === 'CLOSE') return !!m.conclusion.trim();
    if (a === 'CRITICALITY') return !!m.rationale.trim();
    return true;
  }
  async create() {
    if (!this.canCreate()) return;
    const w = this.ws.data()!,
      m = this.createModel();
    await this.send(
      'create',
      this.base(),
      w.nativeManualPreDispatchOnly ? { areaCode: m.areaCode, sourceRecordId: m.sourceRecordId.trim(),
        respondent: m.respondent.trim(), contactValidationSource: m.contactValidationSource.trim(), currency: m.currency,
        bookedAmount: nativeConfirmationAmount(m.bookedAmount), confirmationDate: m.confirmationDate, procedureId: null,
        bookedSource: null, reviewed: true, reviewToken: w.createReviewToken } :
        { ...m, bookedAmount: confirmationAmount(m.bookedAmount), reviewToken: w.createReviewToken },
      () => this.reset('create'),
    );
  }
  async act() {
    if (!this.canAct()) return;
    const d = this.detail.data()!,
      m = this.actionModel(),
      a = this.action();
    if (d.nativeManualPreDispatchOnly && d.assessment && this.isAssessment()) {
      const command = { action: a, reviewToken: d.reviewToken, revision: d.assessment.revision, reviewed: true };
      const assessment = a === 'OBSERVE' ? { ...command, original: this.originalReceipt(), reminder: this.recordedReminder(), origin: m.origin, channel: m.channel.trim(),
        ...(m.origin === 'NO_RESPONSE' && m.evidence.trim() ? { alternative: {
          procedure: m.rationale.trim(), reference: m.evidence.trim() } } : {}),
        reference: m.reference.trim(), dispatchReference: m.purpose.trim(), assessment: m.authenticityAssessment.trim(),
        confirmedAmount: m.confirmedAmount.trim() ? nativeConfirmationAmount(m.confirmedAmount) : null } :
        a === 'ASSESS_ALTERNATIVE' ? { ...command, sufficient: m.decision === 'SUFFICIENT', conclusion: m.conclusion.trim() } :
        { ...command, reliable: m.decision === 'RELIABLE', conclusion: m.conclusion.trim() };
      await this.send('action', this.base() + '/' + d.case.id + '/response-assessments', assessment, () => {
        this.reset('action');
        this.action.set('');
        this.detail.reload();
      });
      return;
    }
    const body = d.nativeManualPreDispatchOnly ? {
      action: a, reviewToken: d.reviewToken, reviewed: true,
      ...(a === 'CRITICALITY' ? { critical: m.critical, rationale: m.rationale.trim() } : {}),
    } : {
      ...m,
      action: a,
      reviewToken: d.reviewToken,
      evidenceId:
        a === 'REVIEW_RESPONSE'
          ? d.responses[0]?.id
          : a === 'REVIEW_ALTERNATIVE'
            ? d.alternatives[0]?.id
            : null,
      confirmedAmount: m.confirmedAmount.trim() ? confirmationAmount(m.confirmedAmount) : null,
      evidenceReferences: m.evidence
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    };
    await this.send('action', this.base() + '/' + d.case.id + '/actions', body, () => {
      this.reset('action');
      this.action.set('');
      this.detail.reload();
    });
  }
  private async send(kind: DraftKind, url: string, body: unknown, after: () => void) {
    const epoch = this.session.invalidation(),
      engagement = this.id();
    const native = this.ws.data()?.nativeManualPreDispatchOnly === true;
    if (!native) this.saveDraft(kind, true);
    this.busy.set(true);
    try {
      const r = await this.api.command(url, body);
      if (epoch !== this.session.invalidation() || engagement !== this.id()) return;
      this.createModel.update((m) => ({ ...m, reviewed: false }));
      this.batchModel.update((m) => ({ ...m, reviewed: false }));
      this.actionModel.update((m) => ({ ...m, reviewed: false }));
      if (native && r.ok) {
        try {
          if (kind === 'create') confirmationPrepared(r.value, 'confirmation receipt');
          else if (kind === 'batch') {
            const result = confirmationBatchPrepared(r.value, 'confirmation batch receipt');
            if (result.areaCode !== this.batchModel().areaCode || result.createdCount !== this.batchModel().cases.length ||
                result.cases.length !== result.createdCount ||
                new Set(result.cases.map(item => item.confirmationCaseId)).size !== result.createdCount) throw new Error('Wrong batch receipt');
          } else if (r.value !== true) throw new Error('Wrong action receipt');
        } catch {
          this.failed.set(true);
          this.message.set('The confirmation receipt could not be verified. Refresh persisted state before any new command.');
          this.uncertain.set(true);
          return;
        }
      }
      this.failed.set(!r.ok);
      this.message.set(r.ok ? (native ? 'Internal confirmation record saved. Nothing was sent.' :
        'Local evidence recorded. Review current persisted state.') : r.message);
      if (r.ok) {
        const scope = this.scope(kind);
        if (scope) this.drafts.clear(scope.entity);
        after();
        this.ws.reload();
      } else if (r.unknown) this.uncertain.set(true);
      else {
        if (!native) this.saveDraft(kind, false);
        this.selected.set(null);
        this.reset('action');
        this.action.set('');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
