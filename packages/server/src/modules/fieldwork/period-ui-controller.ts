import { previewComponentTranslation, submitComponentTranslation, readComponentTranslation, approveComponentTranslation } from './component-translation.js';
import { saveDimensionDraft, reviewDimensionDraft, publishDimensionDraft, resolveDimensionRevision } from './client-dimension-schema.js';
import { advancedWorkspace, submitSchedule, reviewSchedule, runAdvanced, reviewExecution } from './advanced-consolidation.js';
import { buildDeliverable, decideDelivery, readDelivery } from './group-deliverables.js';
import { createGroupJournal, decideJournal } from './group-journals.js';
import { addMatch, approveMatch } from './intercompany.js';
import { pinPack, approvePin, packPage, packDetail, submitPack, decidePack } from './external-packs.js';
import { pinInternal, calculateRun, approveRun, approvePerimeter, scopeWorkspace, ownershipWorkspace, addOwnership, matchOptions, scopeHistory } from './consolidation-workspace.js';
import { scopeOptions, createScope } from './consolidation-scopes.js';
import { consolidationOverview, createConsolidationGroup, groupMembers, addGroupMember } from './consolidation-groups.js';
import { accountingTaskOwners } from './accounting-task-owners.js';
import { remeasurementChoices, remeasurementWorkspace, remeasurementDetail, prepareRemeasurement, approveRemeasurement } from './remeasurement.js';
import { changeCounterparty, readCounterparties } from './counterparties.js';
import { accountRoleList, changeAccountRole } from './account-roles.js';
import { readNativeJournals, createNativeJournal, readNativeJournalProof, changeNativeJournal,
  postNativeJournal, nativeJournalPostReceipt, nativeLedgerPeriod, reverseNativeJournal } from './native-operational-journals.js';
import { getNativeOpening, prepareNativeOpening, approveNativeOpening } from './native-operational-opening.js';
import { nativeAllocationHistory,
  pendingNativeAllocations,
  nativeAllocationReceipt,
  previewNativeAllocation,
  submitNativeAllocation,
  reviewNativeAllocationPreview,
  reviewNativeAllocation } from './native-linked-allocations.js';
import {
  previewNativeTrialBalance,
  sealNativeTrialBalance,
  viewNativeTrialBalance,
  nativeTrialBalanceArtifact,
  previewNativeGeneralLedger,
  sealNativeGeneralLedger,
  viewNativeGeneralLedger,
  nativeGeneralLedgerArtifact,
  nativeLedgerCaptureReceipt,
} from './native-ledger-captures.js';
import { nativeSettlementOptions,
  previewNativeSettlement,
  draftNativeSettlement,
  nativeSettlementReceipt } from './native-settlements.js';
import { listNativeCredits, nativeCreditReceipt, previewNativeCredit, previewNativeCreditReturn,
  decideNativeCredit, submitNativeCredit } from './native-credit-notes.js';
import { nativePurchaseHistory, nativeSalesLifecycle } from './native-invoice-history.js';
import { externalDraftRollForwardState, externalPeriodMaintenance, periodReadiness } from './external-period-maintenance.js';
import { readNativeOpenItems } from './native-open-item-reads.js';
import { previewNativeInvoice, submitNativeInvoice, previewNativeInvoiceReturn,
  decideNativeInvoice, nativeInvoiceReceipt } from './native-invoice-review.js';
import { getNativeInvoice, listNativePurchaseDrafts, saveNativeInvoice } from './native-invoices.js';
import { accountingClients, accountingClient, saveAccountingProfile } from './accounting-profile.js';
import { currencyCatalogue, currencyDetail, createCurrencyConfiguration, addCurrencyRate, approveCurrencyConfiguration } from './currency-configuration.js';
import { procedureWorkpaper, planningProcedures } from './procedure-workpaper.js';
import { reviewedWorkpaperAction, workpaperCommand, workpaperLookup, workpaperState } from './workpaper-commands.js';
import { reserveWorkpaper, releaseWorkpaper } from './workpaper-reservations.js';
import { workpaperRecord } from './workpaper-record.js';
import { evidenceState, evidenceLookup, evidenceCommand } from './evidence-actions.js';
import { inspectAnalysis, procedureResults } from './procedure-links.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  clientCharts, createClientChart, chartAccounts, addChartAccounts, chartAliases, addChartAliases,
  reviewClientChart, publishClientChart, clientDimensions, addClientDimensions,
} from './client-chart.js';
import { createReportingBook, periodEvidence, periodEvidenceIndex } from './period-evidence.js';
import {
  activateReportingPeriod,
  closeReportingPeriod,
  reopenReportingPeriod,
  rollforwardReportingPeriod,
} from './client-period-lifecycle.js';
import { proofWorkspace, proofPlan, proofReview, prepareProof, decideProof } from './ledger-proof.js';
import { ledgerStageProgress, publishStagedLedger, reviewStagedLedger, stageLedgerPart } from './ledger-part.js';
import { ledgerUpload } from './ledger-upload.js';
import { exportMappedStatement, readMappedBalances, statementDrillDown } from './statement-basis.js';
import { journalRiskAnalysis, recordJournalRisk } from './journal-risk.js';
import { maxLedgerBytes } from './ledger-csv.js';
import { ledgerCatalogue, ledgerSource, ledgerJournal } from './ledger-source.js';
import { readAcceptance, acceptPeriodSource } from './period-acceptance.js';
import { approveMappingVersion, mappingRecords, mappingWorkbench, approveMapping, createPeriodMapping, mappingEditor, mappingMemory, mappingReceipt, previewMapping, readMappingApproval, submitMapping } from './period-mapping.js';
import { reconciliationContext, reconciliationState, reconciliationLookup, prepareReconciliation } from './reconciliation-preparation.js';
import { prepareValuation, valuationLookup, valuationState } from './valuation-preparation.js';
import { inspectReconciliation } from './reconciliation-inspection.js';
import { accountingEvidenceQueue } from './accounting-evidence-queue.js';
import { specialistContext, specialistState, specialistLookup, prepareSpecialist } from './specialist-preparation.js';
import { packageInputs, scheduleSources } from './package-inputs.js';
import { planOptions, planQueue, planReview, planHistory } from './adjustment-plan.js';
import { executePlan, lookupPlan, previewPlan } from './plan-commands.js';
import { journalManagement, previewManagement, executeManagement, managementLookup } from './journal-management.js';
import { downloadJournalInstructions, journalDetail, journalWorkspace, journalHistory } from './journal-review.js';
import { previewAction, executeAction, actionLookup, reconcileJournal, postReviewedJournal } from './journal-actions.js';
import { createPeriodJournal, journalQueue, journalReceipt, journalSource, previewJournal } from './period-journal.js';
import { readTrialBalanceCurrencyReview } from './trial-balance-currency-review.js';
import { readPeriodSource, exportPeriodSource } from './period-source.js';
import { createReportingPeriod, periodUpload, periodWorkspace, type IntakeForm } from './period-ui.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { raw: import('node:http').ServerResponse; header(name: string, value: string): Reply };
type Upload = Request & {
  isMultipart(): boolean;
  parts(options: { limits: Record<string, number> }): AsyncIterable<
    { type: 'field'; fieldname: string; value: unknown; valueTruncated?: boolean } |
    { type: 'file'; fieldname: string; filename: string; file: { truncated: boolean }; toBuffer(): Promise<Buffer> }
  >;
};
// The source transport ceiling is 25 MiB. Workbook and CSV parsers apply their smaller decimal byte limits.
function guid(value: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
}

function disconnectSignal(reply: Reply) {
  // IncomingMessage can close after a complete request body. Watch the response instead.
  const controller = new AbortController();
  const disconnect = () => {
    if (!reply.raw.writableFinished) controller.abort(new UiError(499, 'request.cancelled'));
  };
  if (reply.raw.destroyed) disconnect();
  else reply.raw.once('close', disconnect);
  controller.signal.throwIfAborted();
  return controller.signal;
}

async function readUpload(request: Upload, reply: Reply, writing: boolean, ledger = false): Promise<IntakeForm> {
  const signal = disconnectSignal(reply);
  const transportLimit = ledger ? maxLedgerBytes : 25 * 1024 * 1024;
  const invalid = () => new UiError(400, 'request.invalid',
    ledger ? 'Choose a GL CSV file up to 10,000,000 bytes.' : 'Choose an Excel or CSV file up to 25 MB.');
  if (!request.isMultipart()) throw invalid();
  const fields = new Map<string, string>();
  const fieldLimit = (writing ? 3 : 0) + (ledger ? 0 : 1);
  let file: { filename: string; bytes: Buffer } | undefined;
  try {
    for await (const part of request.parts({ limits: { files: 1, fields: fieldLimit, parts: fieldLimit + 2, fileSize: transportLimit + 1, fieldSize: 128 } })) {
      if (part.type === 'file') {
        const bytes = await part.toBuffer();
        if (part.file.truncated || bytes.length > transportLimit) throw new UiError(413, 'request.too-large');
        if (file || part.fieldname !== 'file' || !bytes.length || !part.filename || part.filename.length > 255) throw invalid();
        file = { filename: part.filename, bytes };
      } else {
        const allowed = part.fieldname === 'bookId' ? !ledger : writing && ['reviewed', 'revision', 'fileSha256'].includes(part.fieldname);
        if (!allowed || fields.has(part.fieldname) ||
            part.valueTruncated || typeof part.value !== 'string') throw invalid();
        fields.set(part.fieldname, part.value);
      }
    }
  } catch (error) {
    if (error instanceof UiError) throw error;
    if (error instanceof Error && 'statusCode' in error && error.statusCode === 413) throw new UiError(413, 'request.too-large');
    throw invalid();
  }
  if (!file) throw invalid();
  return { ...file, signal, ...(fields.has('bookId') && { bookId: fields.get('bookId')! }), reviewed: fields.get('reviewed') ?? '', revision: fields.get('revision') ?? '', fileSha256: fields.get('fileSha256') ?? '' };
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class PeriodIntakeController {
  @Post('consolidation/scopes/:scopeId/run')
  @HttpCode(200)
  calculateRun(@Req() request: Request, @Param('scopeId') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => calculateRun(request.staffActor, guid(id)));
  }

  @Post('consolidation/runs/:id/approve')
  @HttpCode(200)
  approveRun(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveRun(request.staffActor, guid(id)));
  }

  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get('consolidation/advanced/:scopeId')
  advancedWorkspace(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => advancedWorkspace(request.staffActor, guid(id)));
  }

  @Post('consolidation/advanced/:scopeId/schedules')
  @HttpCode(200)
  submitSchedule(@Req() request: Request, @Param('scopeId') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitSchedule(request.staffActor, guid(id), body));
  }

  @Post('consolidation/schedules/:id/approve')
  @HttpCode(200)
  reviewSchedule(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewSchedule(request.staffActor, guid(id)));
  }

  @Post('consolidation/advanced/:scopeId/executions')
  @HttpCode(200)
  runAdvanced(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => runAdvanced(request.staffActor, guid(id)));
  }

  @Post('consolidation/executions/:id/approve')
  @HttpCode(200)
  reviewExecution(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewExecution(request.staffActor, guid(id)));
  }

  @Post('consolidation/scopes/:id/approve')
  @HttpCode(200)
  approvePerimeter(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approvePerimeter(request.staffActor, guid(id)));
  }

  @Post('consolidation/scopes/:scopeId/journals')
  @HttpCode(200)
  createGroupJournal(@Req() request: Request, @Param('scopeId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createGroupJournal(request.staffActor, guid(id), input));
  }

  @Post('consolidation/journals/:id/approve')
  @HttpCode(200)
  approveGroupJournal(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideJournal(request.staffActor, guid(id), 'APPROVE'));
  }

  @Post('consolidation/journals/:id/return')
  @HttpCode(200)
  returnGroupJournal(@Req() request: Request, @Param('id') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideJournal(request.staffActor, guid(id), 'RETURN', input));
  }

  @Post('consolidation/journals/:id/resubmit')
  @HttpCode(200)
  resubmitGroupJournal(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideJournal(request.staffActor, guid(id), 'RESUBMIT'));
  }

  @Post('consolidation/scopes/:scopeId/components')
  @HttpCode(200)
  pinInternal(@Req() request: Request, @Param('scopeId') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => pinInternal(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/external-components')
  @HttpCode(200)
  pinPack(@Req() request: Request, @Param('scopeId') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => pinPack(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/components/:id/translation/preview')
  @HttpCode(200)
  previewComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewComponentTranslation(request.staffActor, guid(scope), guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/components/:id/translation')
  @HttpCode(200)
  submitComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitComponentTranslation(request.staffActor, guid(scope), guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/components/:id/translation/workspace')
  componentTranslationWorkspace(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readComponentTranslation(request.staffActor, guid(scope), guid(id), true));
  }

  @Get('consolidation/scopes/:scopeId/components/:id/translation')
  readComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readComponentTranslation(request.staffActor, guid(scope), guid(id)));
  }

  @Post('consolidation/scopes/:scopeId/components/:id/translation/approve')
  @HttpCode(200)
  approveComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveComponentTranslation(request.staffActor, guid(scope), guid(id), input));
  }

  @Post('consolidation/components/:id/approve')
  @HttpCode(200)
  approvePin(@Req() request: Request, @Param('id') id: string, @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approvePin(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/external-packs')
  packPage(@Req() request: Request, @Param('scopeId') id: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => packPage(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/external-packs/:packId')
  packDetail(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => packDetail(request.staffActor, guid(id), guid(packId), input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs')
  @HttpCode(200)
  submitPack(@Req() request: Request, @Param('scopeId') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitPack(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs/:packId/reconcile')
  @HttpCode(200)
  reconcilePack(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decidePack(request.staffActor, guid(id), guid(packId), 'RECONCILE', input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs/:packId/return')
  @HttpCode(200)
  returnPack(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decidePack(request.staffActor, guid(id), guid(packId), 'RETURN', input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs/:packId/approve')
  @HttpCode(200)
  approvePack(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decidePack(request.staffActor, guid(id), guid(packId), 'APPROVE', input));
  }

  @Get('consolidation/scopes/:scopeId')
  scopeWorkspace(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => scopeWorkspace(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/ownership-interests')
  ownershipWorkspace(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ownershipWorkspace(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/ownership-interests')
  @HttpCode(200)
  addOwnership(@Req() request: Request, @Param('scopeId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => addOwnership(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/intercompany-match-options')
  matchOptions(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => matchOptions(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/intercompany-matches')
  @HttpCode(200)
  addMatch(@Req() request: Request, @Param('scopeId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => addMatch(request.staffActor, guid(id), input));
  }

  @Post('consolidation/intercompany-matches/:matchId/approve')
  @HttpCode(200)
  approveMatch(@Req() request: Request, @Param('matchId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveMatch(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/intercompany-matches')
  scopeMatches(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => scopeHistory(request.staffActor, guid(id), input, 'matches'));
  }

  @Post('consolidation/scopes/:scopeId/deliverables/build')
  @HttpCode(200)
  buildDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => buildDeliverable(request.staffActor, guid(id), body));
  }

  @Post('consolidation/scopes/:scopeId/deliverables/:deliverableId/issue')
  @HttpCode(200)
  issueDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideDelivery(request.staffActor, guid(id), guid(item), 'ISSUE', body));
  }

  @Post('consolidation/scopes/:scopeId/deliverables/:deliverableId/archive')
  @HttpCode(200)
  archiveDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideDelivery(request.staffActor, guid(id), guid(item), 'ARCHIVE', body));
  }

  @Get('consolidation/scopes/:scopeId/deliverables/issued')
  issuedDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readDelivery(request.staffActor, guid(id), null));
  }

  @Get('consolidation/scopes/:scopeId/deliverables/issued/download')
  async downloadIssued(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    const d = await this.respond(request, reply, () => readDelivery(request.staffActor, guid(id), null));
    return deliveryFile(d, reply);
  }

  @Get('consolidation/scopes/:scopeId/deliverables/:deliverableId')
  deliveryDetail(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readDelivery(request.staffActor, guid(id), guid(item)));
  }

  @Get('consolidation/scopes/:scopeId/deliverables/:deliverableId/download')
  async downloadDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Res({ passthrough: true }) reply: Reply) {
    const d = await this.respond(request, reply, () => readDelivery(request.staffActor, guid(id), guid(item)));
    return deliveryFile(d, reply);
  }

  @Get('consolidation/scopes/:scopeId/deliverables')
  scopeDeliverables(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => scopeHistory(request.staffActor, guid(id), input, 'deliverables'));
  }

  @Get('consolidation/groups/:groupId/scope-options')
  scopeOptions(@Req() request: Request, @Param('groupId') groupId: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => scopeOptions(request.staffActor, guid(groupId), input));
  }

  @Post('consolidation/scopes')
  @HttpCode(200)
  createScope(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createScope(request.staffActor, body));
  }

  @Get('consolidation')
  consolidation(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => consolidationOverview(request.staffActor));
  }

  @Post('consolidation/groups')
  @HttpCode(200)
  createGroup(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createConsolidationGroup(request.staffActor, body));
  }

  @Get('consolidation/groups/:groupId/members')
  groupMembers(@Req() request: Request, @Param('groupId') groupId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => groupMembers(request.staffActor, guid(groupId), query));
  }

  @Post('consolidation/groups/:groupId/members')
  @HttpCode(200)
  addGroupMember(@Req() request: Request, @Param('groupId') groupId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => addGroupMember(request.staffActor, guid(groupId), body));
  }

  @Get('accounting/remeasurement/choices')
  remeasurementChoices(@Req() request: Request, @Query('engagementId') engagementId: string,
    @Query('periodId') periodId: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => remeasurementChoices(request.staffActor, guid(engagementId), guid(periodId)));
  }

  @Get('accounting/remeasurement')
  remeasurementWorkspace(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => remeasurementWorkspace(request.staffActor));
  }

  @Get('accounting/remeasurement/:id')
  remeasurementDetail(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => remeasurementDetail(request.staffActor, guid(id)));
  }

  @Post('accounting/remeasurement')
  @HttpCode(200)
  prepareRemeasurement(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => prepareRemeasurement(request.staffActor, body));
  }

  @Post('accounting/remeasurement/:id/approve')
  @HttpCode(200)
  approveRemeasurement(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveRemeasurement(request.staffActor, guid(id), body));
  }

  @Get('accounting/task-owners')
  accountingTaskOwners(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => accountingTaskOwners(request.staffActor));
  }

  @Get('accounting/clients/:clientId/counterparties')
  counterparties(@Req() request: Request, @Param('clientId') clientId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readCounterparties(request.staffActor, guid(clientId), null, query));
  }

  @Get('accounting/clients/:clientId/counterparties/:partyId')
  counterparty(@Req() request: Request, @Param('clientId') clientId: string, @Param('partyId') partyId: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readCounterparties(request.staffActor, guid(clientId), guid(partyId), query));
  }

  @Post('accounting/clients/:clientId/counterparties')
  @HttpCode(200)
  createCounterparty(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => changeCounterparty(request.staffActor, guid(clientId), {}, body));
  }

  @Post('accounting/clients/:clientId/counterparties/:partyId/amendments')
  @HttpCode(200)
  proposeCounterpartyAmendment(@Req() request: Request, @Param('clientId') clientId: string,
    @Param('partyId') partyId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => changeCounterparty(request.staffActor, guid(clientId),
      { partyId: guid(partyId) }, body));
  }

  @Post('accounting/clients/:clientId/counterparties/:partyId/amendments/:amendmentId/review')
  @HttpCode(200)
  reviewCounterpartyAmendment(@Req() request: Request, @Param('clientId') clientId: string,
    @Param('partyId') partyId: string, @Param('amendmentId') amendmentId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => changeCounterparty(request.staffActor, guid(clientId),
      { partyId: guid(partyId), amendmentId: guid(amendmentId) }, body));
  }

  @Get('accounting/clients/:clientId/account-roles')
  accountRoles(@Req() request: Request, @Param('clientId') clientId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => accountRoleList(request.staffActor, guid(clientId), query));
  }

  @Post('accounting/clients/:clientId/account-roles')
  @HttpCode(200)
  proposeAccountRole(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => changeAccountRole(request.staffActor, guid(clientId), null, body));
  }

  @Post('accounting/clients/:clientId/account-roles/:configurationId/review')
  @HttpCode(200)
  reviewAccountRole(@Req() request: Request, @Param('clientId') clientId: string,
    @Param('configurationId') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => changeAccountRole(request.staffActor, guid(clientId), guid(id), body));
  }

  @Get('accounting/clients/:clientId/operational-journals')
  operationalJournals(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readNativeJournals(request.staffActor, guid(client), null, query));
  }

  @Get('accounting/clients/:clientId/operational-journals/:journalId')
  operationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readNativeJournals(request.staffActor, guid(client), guid(journal), {}));
  }

  @Post('accounting/clients/:clientId/operational-journals')
  @HttpCode(200)
  saveOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createNativeJournal(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/operational-journals/:journalId/preview')
  previewOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () =>
      readNativeJournalProof(request.staffActor, guid(client), guid(journal), 'PREVIEW'));
  }

  @Get('accounting/clients/:clientId/operational-journals/:journalId/snapshots')
  snapshotsOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () =>
      readNativeJournalProof(request.staffActor, guid(client), guid(journal), 'SNAPSHOTS'));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/submit')
  @HttpCode(200)
  submitOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'SUBMIT', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/return')
  @HttpCode(200)
  returnOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'RETURN', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/edit')
  @HttpCode(200)
  editOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'EDIT', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/rework')
  @HttpCode(200)
  reworkOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'REWORK', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/post')
  @HttpCode(200)
  approveOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => postNativeJournal(request.staffActor, guid(client), guid(journal), body));
  }

  @Get('accounting/clients/:clientId/open-item-allocations/history')
  linkedAllocationHistory(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeAllocationHistory(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/open-item-allocation-submissions')
  linkedAllocationSubmissions(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => pendingNativeAllocations(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/open-item-allocation-requests/:commandId')
  linkedAllocationReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeAllocationReceipt(request.staffActor, guid(client), guid(target), query));
  }

  @Post('accounting/clients/:clientId/open-item-allocations/preview')
  @HttpCode(200)
  linkedAllocationPreview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeAllocation(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/open-item-allocations/submit')
  @HttpCode(200)
  linkedAllocationSubmit(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitNativeAllocation(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/open-item-allocation-submissions/:submissionId/preview')
  linkedAllocationReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewNativeAllocationPreview(request.staffActor, guid(client), guid(target), query));
  }

  @Post('accounting/clients/:clientId/open-item-allocation-reviews')
  @HttpCode(200)
  linkedAllocationReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewNativeAllocation(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/native-tb-sources/preview')
  @HttpCode(200)
  previewNativeTrialBalance(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeTrialBalance(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/native-tb-sources/seal')
  @HttpCode(200)
  sealNativeTrialBalance(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => sealNativeTrialBalance(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/native-tb-sources/:datasetId')
  viewNativeTrialBalance(@Req() request: Request, @Param('clientId') client: string, @Param('datasetId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => viewNativeTrialBalance(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/native-tb-sources/:datasetId/artifact')
  nativeTrialBalanceArtifact(@Req() request: Request, @Param('clientId') client: string, @Param('datasetId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeTrialBalanceArtifact(request.staffActor, guid(client), guid(target), query));
  }

  @Post('accounting/clients/:clientId/native-gl-sources/preview')
  @HttpCode(200)
  previewNativeGeneralLedger(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeGeneralLedger(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/native-gl-sources/seal')
  @HttpCode(200)
  sealNativeGeneralLedger(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => sealNativeGeneralLedger(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/native-gl-sources/:importBatchId')
  viewNativeGeneralLedger(@Req() request: Request, @Param('clientId') client: string, @Param('importBatchId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => viewNativeGeneralLedger(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/native-gl-sources/:importBatchId/artifact')
  nativeGeneralLedgerArtifact(@Req() request: Request, @Param('clientId') client: string, @Param('importBatchId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeGeneralLedgerArtifact(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/native-ledger-capture-requests/:requestId')
  nativeLedgerCaptureReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('requestId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeLedgerCaptureReceipt(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/manual-settlement-options')
  settlementOptions(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeSettlementOptions(request.staffActor, guid(client), query));
  }

  @Post('accounting/clients/:clientId/manual-settlements/preview')
  @HttpCode(200)
  settlementDraftPreview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => {
      const {view,intentHash} = await previewNativeSettlement(request.staffActor,guid(client),body);
      reply.header('X-AuditSphere-Intent-Hash',intentHash);
      return view;
    });
  }

  @Post('accounting/clients/:clientId/manual-settlements')
  @HttpCode(200)
  retainSettlementDraft(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => draftNativeSettlement(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/manual-settlement-requests/:commandId')
  settlementRequest(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeSettlementReceipt(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/period-maintenance/clients/:clientId/state')
  externalDraftRollForwardState(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => externalDraftRollForwardState(request.staffActor, guid(client), query));
  }

  // Destination-only read for the no-book external draft periods screen.
  @Get('accounting/external-period-maintenance')
  externalPeriodMaintenance(@Req() request: Request, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => externalPeriodMaintenance(request.staffActor, query));
  }

  @Get('accounting/clients/:id/periods/:periodId/readiness')
  periodBlockers(@Req() request: Request, @Param('id') client: string, @Param('periodId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodReadiness(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/open-item-balances')
  nativeOpenItemBalances(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readNativeOpenItems(request.staffActor, guid(client), query, 'balances'));
  }

  @Get('accounting/clients/:clientId/open-item-control-reconciliation')
  nativeControlReconciliation(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readNativeOpenItems(request.staffActor, guid(client), query, 'controls'));
  }

  @Get('accounting/clients/:clientId/sales-invoices/:invoiceId/lifecycle')
  salesInvoiceLifecycle(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') invoice: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeSalesLifecycle(request.staffActor, guid(client), guid(invoice), query));
  }

  @Get('accounting/clients/:clientId/purchase-invoices')
  purchaseInvoiceSubmissions(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativePurchaseHistory(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/sales-invoices/:invoiceId/credit-notes')
  salesCredits(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => listNativeCredits(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/credit-notes/preview')
  @HttpCode(200)
  salesCreditPreview(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeCredit(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/credit-notes')
  @HttpCode(200)
  salesCreditSubmit(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitNativeCredit(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Get('accounting/clients/:clientId/sales-credit-note-submissions/:submissionId/preview')
  salesCreditReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeCreditReturn(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-credit-note-reviews')
  @HttpCode(200)
  salesCreditReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideNativeCredit(request.staffActor, guid(client), 'SALES', body));
  }

  @Get('accounting/clients/:clientId/sales-credit-note-requests/:commandId')
  salesCreditCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeCreditReceipt(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Get('accounting/clients/:clientId/purchase-credit-notes')
  purchaseCredits(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => listNativeCredits(request.staffActor, guid(client), 'PURCHASE', null, query));
  }

  @Post('accounting/clients/:clientId/purchase-credit-notes/preview')
  @HttpCode(200)
  purchaseCreditPreview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeCredit(request.staffActor, guid(client), 'PURCHASE', null, body));
  }

  @Post('accounting/clients/:clientId/purchase-credit-notes')
  @HttpCode(200)
  purchaseCreditSubmit(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitNativeCredit(request.staffActor, guid(client), 'PURCHASE', null, body));
  }

  @Get('accounting/clients/:clientId/purchase-credit-note-submissions/:submissionId/preview')
  purchaseCreditReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeCreditReturn(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/purchase-credit-note-reviews')
  @HttpCode(200)
  purchaseCreditReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideNativeCredit(request.staffActor, guid(client), 'PURCHASE', body));
  }

  @Get('accounting/clients/:clientId/purchase-credit-note-requests/:commandId')
  purchaseCreditCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeCreditReceipt(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/preview')
  @HttpCode(200)
  salesInvoiceSubmitPreview(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeInvoice(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/submit')
  @HttpCode(200)
  salesInvoiceSubmit(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitNativeInvoice(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Get('accounting/clients/:clientId/sales-invoice-submissions/:submissionId/preview')
  salesInvoiceReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeInvoiceReturn(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoice-reviews')
  @HttpCode(200)
  salesInvoiceReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideNativeInvoice(request.staffActor, guid(client), 'SALES', body));
  }

  @Get('accounting/clients/:clientId/sales-invoice-requests/:commandId')
  salesInvoiceCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeInvoiceReceipt(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/purchase-invoices/:invoiceId/preview')
  @HttpCode(200)
  purchaseInvoiceSubmitPreview(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeInvoice(request.staffActor, guid(client), 'PURCHASE', guid(target), body));
  }

  @Post('accounting/clients/:clientId/purchase-invoices/:invoiceId/submit')
  @HttpCode(200)
  purchaseInvoiceSubmit(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitNativeInvoice(request.staffActor, guid(client), 'PURCHASE', guid(target), body));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-submissions/:submissionId/preview')
  purchaseInvoiceReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewNativeInvoiceReturn(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/purchase-invoice-reviews')
  @HttpCode(200)
  purchaseInvoiceReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideNativeInvoice(request.staffActor, guid(client), 'PURCHASE', body));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-requests/:commandId')
  purchaseInvoiceCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeInvoiceReceipt(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoice-drafts')
  @HttpCode(200)
  saveSalesInvoice(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => saveNativeInvoice(request.staffActor, guid(client), 'SALES', body));
  }

  @Get('accounting/clients/:clientId/sales-invoice-drafts/:invoiceId')
  salesInvoice(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') invoice: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => getNativeInvoice(request.staffActor, guid(client), 'SALES', { invoiceId: guid(invoice) }, query));
  }

  @Get('accounting/clients/:clientId/sales-invoice-draft-requests/:commandId')
  salesInvoiceRequest(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') command: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => getNativeInvoice(request.staffActor, guid(client), 'SALES', { commandId: guid(command) }, query));
  }

  @Post('accounting/clients/:clientId/purchase-invoice-drafts')
  @HttpCode(200)
  savePurchaseInvoice(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => saveNativeInvoice(request.staffActor, guid(client), 'PURCHASE', body));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-drafts')
  purchaseInvoices(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => listNativePurchaseDrafts(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-drafts/:invoiceId')
  purchaseInvoice(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') invoice: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => getNativeInvoice(request.staffActor, guid(client), 'PURCHASE', { invoiceId: guid(invoice) }, query));
  }

  @Get('accounting/clients/:clientId/operational-opening-balances/:periodId')
  operationalOpening(@Req() request: Request, @Param('clientId') client: string, @Param('periodId') period: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => getNativeOpening(request.staffActor, guid(client), guid(period)));
  }

  @Post('accounting/clients/:clientId/operational-opening-balances')
  @HttpCode(200)
  prepareOperationalOpening(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => prepareNativeOpening(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/operational-opening-balances/:openingId/approve')
  @HttpCode(204)
  approveOperationalOpening(@Req() request: Request, @Param('clientId') client: string, @Param('openingId') opening: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveNativeOpening(request.staffActor, guid(client), guid(opening), body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/reversal')
  @HttpCode(200)
  reverseOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reverseNativeJournal(request.staffActor, guid(client), guid(journal), body));
  }

  @Get('accounting/clients/:clientId/operational-posting-receipts/:commandId')
  operationalReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') command: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeJournalPostReceipt(request.staffActor, guid(client), guid(command)));
  }

  @Get('accounting/clients/:clientId/operational-ledger')
  operationalLedger(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeLedgerPeriod(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients')
  accountingClients(@Req() request: Request, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => accountingClients(request.staffActor, query));
  }

  @Get('accounting/clients/:id')
  accountingClient(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => accountingClient(request.staffActor, guid(id)));
  }

  @Post('accounting/clients/:id/profile')
  @HttpCode(200)
  saveAccountingProfile(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => saveAccountingProfile(request.staffActor, guid(id), body));
  }

  @Get('accounting/currency-configuration')
  currencyCatalogue(@Req() request: Request,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => currencyCatalogue(request.staffActor));
  }

  @Get('accounting/currency-configuration/sets/:id')
  currencySet(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => currencyDetail(request.staffActor, 'SET', guid(id)));
  }

  @Get('accounting/currency-configuration/policies/:id')
  currencyPolicy(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => currencyDetail(request.staffActor, 'POLICY', guid(id)));
  }

  @Post('accounting/currency-configuration/sets')
  @HttpCode(200)
  createCurrencySet(@Req() request: Request, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createCurrencyConfiguration(request.staffActor, 'SET', body));
  }

  @Post('accounting/currency-configuration/policies')
  @HttpCode(200)
  createCurrencyPolicy(@Req() request: Request, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createCurrencyConfiguration(request.staffActor, 'POLICY', body));
  }

  @Post('accounting/currency-configuration/sets/:id/rates')
  @HttpCode(200)
  addCurrencyRate(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => addCurrencyRate(request.staffActor, guid(id), body));
  }

  @Post('accounting/currency-configuration/sets/:id/approve')
  @HttpCode(200)
  approveCurrencySet(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveCurrencyConfiguration(request.staffActor, 'SET', guid(id), body));
  }

  @Post('accounting/currency-configuration/policies/:id/approve')
  @HttpCode(200)
  approveCurrencyPolicy(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveCurrencyConfiguration(request.staffActor, 'POLICY', guid(id), body));
  }

  @Post('clients/:clientId/dimension-schemas/drafts')
  @HttpCode(200)
  saveDimensionDraft(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => saveDimensionDraft(request.staffActor, guid(clientId), body));
  }

  @Get('clients/:clientId/dimension-schemas/:schemaId/drafts/:draftId/review')
  reviewDimensionDraft(@Req() request: Request, @Param('clientId') clientId: string, @Param('schemaId') schemaId: string,
    @Param('draftId') draftId: string, @Query('expectedCanonicalDigest') expected: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewDimensionDraft(request.staffActor, guid(clientId), guid(schemaId), guid(draftId), expected));
  }

  @Post('clients/:clientId/dimension-schemas/:schemaId/publish')
  @HttpCode(200)
  publishDimensionDraft(@Req() request: Request, @Param('clientId') clientId: string, @Param('schemaId') schemaId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => publishDimensionDraft(request.staffActor, guid(clientId), guid(schemaId), body));
  }

  @Get('clients/:clientId/dimension-schemas/:schemaId/revisions/:revision')
  resolveDimensionRevision(@Req() request: Request, @Param('clientId') clientId: string, @Param('schemaId') schemaId: string,
    @Param('revision') revision: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => resolveDimensionRevision(request.staffActor, guid(clientId), guid(schemaId), revision, query));
  }

  @Get('accounting/clients/:id/charts')
  clientCharts(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => clientCharts(request.staffActor, guid(id)));
  }

  @Post('accounting/clients/:id/charts')
  @HttpCode(200)
  createClientChart(@Req() request: Request, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createClientChart(request.staffActor, guid(id), body));
  }

  @Get('accounting/clients/:id/charts/:chartId/accounts')
  chartAccounts(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => chartAccounts(request.staffActor, guid(id), guid(chartId), query));
  }

  @Post('accounting/clients/:id/charts/:chartId/accounts')
  @HttpCode(204)
  addChartAccounts(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => addChartAccounts(request.staffActor, guid(id), guid(chartId), body));
  }

  @Get('accounting/clients/:id/charts/:chartId/aliases')
  chartAliases(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => chartAliases(request.staffActor, guid(id), guid(chartId)));
  }

  @Post('accounting/clients/:id/charts/:chartId/aliases')
  @HttpCode(204)
  addChartAliases(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => addChartAliases(request.staffActor, guid(id), guid(chartId), body));
  }

  @Get('accounting/clients/:id/charts/:chartId/publication')
  reviewClientChart(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewClientChart(request.staffActor, guid(id), guid(chartId)));
  }

  @Post('accounting/clients/:id/charts/:chartId/publish')
  @HttpCode(204)
  publishClientChart(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => publishClientChart(request.staffActor, guid(id), guid(chartId), body));
  }

  @Get('accounting/clients/:id/dimensions')
  clientDimensions(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => clientDimensions(request.staffActor, guid(id)));
  }

  @Post('accounting/clients/:id/dimensions')
  @HttpCode(204)
  addClientDimensions(@Req() request: Request, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => addClientDimensions(request.staffActor, guid(id), body));
  }

  @Get('gl-sources/:id/completeness')
  proofWorkspace(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => proofWorkspace(request.staffActor, guid(id), query));
  }

  @Get('gl-sources/:id/completeness/plan')
  proofPlan(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => proofPlan(request.staffActor, guid(id), query));
  }

  @Post('gl-sources/:id/completeness')
  @HttpCode(200)
  prepareProof(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => prepareProof(request.staffActor, guid(id), body));
  }

  @Get('gl-completeness/:id')
  proofReview(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => proofReview(request.staffActor, guid(id), query));
  }

  @Post('gl-completeness/:id/review')
  @HttpCode(200)
  decideProof(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideProof(request.staffActor, guid(id), body));
  }

  @Get('gl-sources/:id/acceptance')
  ledgerDecision(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readAcceptance(request.staffActor, guid(id), 'GL'));
  }

  @Post('gl-sources/:id/acceptance')
  @HttpCode(200)
  acceptLedger(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => acceptPeriodSource(request.staffActor, guid(id), body, 'GL'));
  }

  @Get('engagements/:id/financial-package-inputs')
  packageInputs(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => packageInputs(req.staffActor, guid(id)));
  }

  @Get('accounting/reconciliations/:id/valuation-preparation/:kind')
  valuationState(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => valuationState(req.staffActor, guid(id), kind));
  }

  @Post('accounting/reconciliations/:id/valuation-preparation/:kind/preview')
  @HttpCode(200)
  previewValuation(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => prepareValuation(req.staffActor, guid(id), kind, body, false));
  }

  @Post('accounting/reconciliations/:id/valuation-preparation/:kind')
  @HttpCode(200)
  saveValuation(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => prepareValuation(req.staffActor, guid(id), kind, body, true));
  }

  @Get('accounting/reconciliations/:id/valuation-preparation/:kind/receipts/:requestId')
  valuationLookup(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Param('requestId') requestId: string, @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => valuationLookup(req.staffActor, guid(id), kind, guid(requestId), hash));
  }

  @Get('accounting/reconciliations/:id')
  reconciliation(@Req() req: Request, @Param('id') id: string, @Query('page') page: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => inspectReconciliation(req.staffActor, guid(id), page));
  }

  @Get('accounting/evidence')
  accountingEvidence(@Req() req: Request, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => accountingEvidenceQueue(req.staffActor));
  }

  @Get('accounting/evidence/:kind/:id')
  inspectAnalysis(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string, @Query('page') page: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => inspectAnalysis(req.staffActor, kind, guid(id), page));
  }

  @Post('accounting/evidence/:kind/:id/actions')
  @HttpCode(200)
  saveEvidence(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => evidenceCommand(req.staffActor, kind, guid(id), body, true));
  }

  @Post('accounting/evidence/:kind/:id/preview')
  @HttpCode(200)
  previewEvidence(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => evidenceCommand(req.staffActor, kind, guid(id), body, false));
  }

  @Get('accounting/evidence/:kind/:id/receipts/:requestId')
  @HttpCode(200)
  evidenceLookup(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Param('requestId') requestId: string, @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => evidenceLookup(req.staffActor, kind, guid(id), guid(requestId), hash));
  }

  @Get('accounting/evidence/:kind/:id/actions')
  @HttpCode(200)
  evidenceState(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Query('page') page: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => evidenceState(req.staffActor, kind, guid(id), page));
  }

  @Post('engagements/:id/locks')
  @HttpCode(200)
  reserveWorkpaper(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reserveWorkpaper(req.staffActor, guid(id), body));
  }

  @Post('locks/:id/release')
  @HttpCode(200)
  releaseWorkpaper(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => releaseWorkpaper(req.staffActor, guid(id), body));
  }

  @Post('audit/workpapers/:id/draft')
  @HttpCode(200)
  saveReviewedDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reviewedWorkpaperAction(req.staffActor, guid(id), 'SAVE_DRAFT', body, query));
  }

  @Post('audit/workpapers/:id/draft/discard')
  @HttpCode(200)
  discardReviewedDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reviewedWorkpaperAction(req.staffActor, guid(id), 'DISCARD_DRAFT', body, query));
  }

  @Post('audit/workpapers/:id/submit')
  @HttpCode(200)
  submitReviewedDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reviewedWorkpaperAction(req.staffActor, guid(id), 'SUBMIT', body, query));
  }

  @Get('audit/workpapers/:id/commands/state')
  workpaperState(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => workpaperState(req.staffActor, guid(id)));
  }

  @Get('audit/workpapers/:id/commands/receipts/:requestId')
  workpaperLookup(@Req() req: Request, @Param('id') id: string, @Param('requestId') requestId: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => workpaperLookup(req.staffActor, guid(id), guid(requestId), hash));
  }

  @Post('audit/workpapers/:id/commands/prepare-save')
  @HttpCode(200)
  workpaperPrepareSave(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'prepare-save'));
  }

  @Post('audit/workpapers/:id/commands/preview')
  @HttpCode(200)
  workpaperPreview(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'preview'));
  }

  @Post('audit/workpapers/:id/commands/actions')
  @HttpCode(200)
  workpaperActions(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'actions'));
  }

  @Post('audit/workpapers/:id/commands/recover')
  @HttpCode(200)
  workpaperRecover(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'recover'));
  }

  @Get('engagements/:id/fieldwork')
  planningProcedures(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => planningProcedures(req.staffActor, guid(id)));
  }

  @Post('procedures/:id/workpaper')
  @HttpCode(200)
  procedureWorkpaper(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => procedureWorkpaper(req.staffActor, guid(id)));
  }

  @Post('procedures/:id/results')
  directProcedureResult() {
    throw new UiError(400, 'request.invalid', 'Use the procedure command preview and actions routes; direct result writes are no longer accepted.');
  }

  @Post('procedure-results/:id/review')
  directProcedureReview() {
    throw new UiError(400, 'request.invalid', 'Use the procedure command preview and actions routes; direct review writes are no longer accepted.');
  }

  @Get('audit/workpapers/:id')
  workpaper(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => workpaperRecord(req.staffActor, guid(id)));
  }

  @Get('accounting/evidence/:kind/:id/procedure-results')
  procedureResults(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string, @Query('page') page: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => procedureResults(req.staffActor, kind, guid(id), page));
  }

  @Get('engagements/:id/reconciliation-preparation')
  reconciliationContext(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reconciliationContext(req.staffActor, guid(id)));
  }

  @Get('engagements/:id/reconciliation-preparation/state')
  reconciliationState(@Req() req: Request, @Param('id') id: string, @Query('sourceId') source: string,
    @Query('sourceKind') kind: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reconciliationState(req.staffActor, guid(id), source, kind));
  }

  @Post('engagements/:id/reconciliation-preparation/preview')
  @HttpCode(200)
  previewReconciliation(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => prepareReconciliation(req.staffActor, guid(id), body, false));
  }

  @Post('engagements/:id/reconciliation-preparation')
  @HttpCode(200)
  saveReconciliation(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => prepareReconciliation(req.staffActor, guid(id), body, true));
  }

  @Get('engagements/:id/reconciliation-preparation/receipts/:requestId')
  lookupReconciliation(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reconciliationLookup(req.staffActor, guid(id), guid(request), hash));
  }

  @Get('engagements/:id/specialist-preparation')
  specialistContext(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => specialistContext(req.staffActor, guid(id)));
  }

  @Get('engagements/:id/specialist-preparation/state')
  specialistState(@Req() req: Request, @Param('id') id: string, @Query('periodId') period: string,
    @Query('area') area: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => specialistState(req.staffActor, guid(id), guid(period), area));
  }

  @Post('engagements/:id/specialist-preparation/preview')
  @HttpCode(200)
  previewSpecialist(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => prepareSpecialist(req.staffActor, guid(id), body, false));
  }

  @Post('engagements/:id/specialist-preparation')
  @HttpCode(200)
  saveSpecialist(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => prepareSpecialist(req.staffActor, guid(id), body, true));
  }

  @Get('engagements/:id/specialist-preparation/receipts/:requestId')
  lookupSpecialist(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => specialistLookup(req.staffActor, guid(id), guid(request), hash));
  }

  @Get('engagements/:id/specialist-preparation/source-lines')
  scheduleLines(@Req() req: Request, @Param('id') id: string, @Query('periodId') period: string,
    @Query('mappingVersionId') mapping: string | undefined, @Query('page') page = '1', @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => scheduleSources(req.staffActor, guid(id), guid(period), page,
      mapping === undefined ? undefined : guid(mapping)));
  }

  @Get('accounting/adjustment-plans')
  planQueue(@Req() req: Request, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => planQueue(req.staffActor, page));
  }

  @Get('accounting/adjustment-plans/:id')
  planReview(@Req() req: Request, @Param('id') id: string, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => planReview(req.staffActor, guid(id), page));
  }

  @Get('accounting/adjustment-plans/:id/history')
  planHistory(@Req() req: Request, @Param('id') id: string, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => planHistory(req.staffActor, guid(id), page));
  }

  @Get('datasets/:id/adjustment-plans')
  planOptions(@Req() req: Request, @Param('id') id: string, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => planOptions(req.staffActor, guid(id), page));
  }

  @Post('datasets/:id/adjustment-plans/preview')
  @HttpCode(200)
  previewPlanCreate(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => previewPlan(req.staffActor, guid(id), 'CREATE', body));
  }

  @Post('datasets/:id/adjustment-plans')
  @HttpCode(200)
  executePlanCreate(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => executePlan(req.staffActor, guid(id), 'CREATE', body));
  }

  @Get('datasets/:id/adjustment-plans/receipts/:requestId')
  lookupPlanCreate(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => lookupPlan(req.staffActor, guid(id), 'CREATE', guid(request), hash));
  }

  @Post('accounting/adjustment-plans/:id/finalization/preview')
  @HttpCode(200)
  previewPlanFinalize(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => previewPlan(req.staffActor, guid(id), 'FINALIZE', body));
  }

  @Post('accounting/adjustment-plans/:id/finalization')
  @HttpCode(200)
  executePlanFinalize(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => executePlan(req.staffActor, guid(id), 'FINALIZE', body));
  }

  @Get('accounting/adjustment-plans/:id/finalization/receipts/:requestId')
  lookupPlanFinalize(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => lookupPlan(req.staffActor, guid(id), 'FINALIZE', guid(request), hash));
  }

  @Get('accounting/journals')
  journalRecords(@Req() req: Request, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalQueue(req.staffActor));
  }

  @Get('accounting/journals/:id/management')
  journalManagement(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalManagement(req.staffActor, guid(id)));
  }

  @Post('accounting/journals/:id/management/preview')
  @HttpCode(200)
  previewManagement(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => previewManagement(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/management')
  @HttpCode(200)
  executeManagement(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => executeManagement(req.staffActor, guid(id), body));
  }

  @Get('accounting/journals/:id/management/receipts/:requestId')
  managementLookup(@Req() req: Request, @Param('id') id: string, @Param('requestId') requestId: string,
    @Query('requestHash') requestHash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => managementLookup(req.staffActor, guid(id), guid(requestId), requestHash));
  }

  @Get('accounting/journals/:id')
  journalRecord(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalDetail(req.staffActor, guid(id)));
  }

  @Get('accounting/journals/:id/workspace')
  journalReview(@Req() req: Request, @Param('id') id: string, @Query('historyPage') page = '1',
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalWorkspace(req.staffActor, guid(id), page));
  }

  // The original URL is a strict transport alias of the current reviewed instruction export.
  // It never writes management, journal, ledger or posting state.
  @Post('accounting/journals/:id/instructions')
  @HttpCode(200)
  async directJournalInstructions(@Req() req: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    reply.header('x-content-type-options', 'nosniff');
    return this.instructions(req, id, body, reply);
  }

  @Post('accounting/journals/:id/workspace/instructions')
  @HttpCode(200)
  async instructions(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    const journalId = guid(id);
    const result = await this.respond(req, reply, () => downloadJournalInstructions(req.staffActor, journalId, body));
    reply.header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${result.fileName}"`)
      .header('x-journal-id', journalId)
      .header('x-journal-revision', String(result.revision))
      .header('x-journal-basis', result.reviewBasis);
    return Buffer.from(result.bytes);
  }

  @Get('accounting/journals/:id/history/:eventId')
  journalEvent(@Req() req: Request, @Param('id') id: string, @Param('eventId') event: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalHistory(req.staffActor, guid(id), guid(event)));
  }

  @Post('accounting/journals/:id/preview')
  @HttpCode(200)
  previewAction(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => previewAction(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/actions')
  @HttpCode(200)
  executeAction(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => executeAction(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/post')
  @HttpCode(200)
  postReviewedJournal(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => postReviewedJournal(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/source-reflection')
  @HttpCode(200)
  reconcileJournal(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => reconcileJournal(req.staffActor, guid(id), body));
  }

  @Get('accounting/journals/:id/receipts/:requestId')
  actionReceipt(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => actionLookup(req.staffActor, guid(id), guid(request), hash));
  }

  @Get('datasets/:id/journal-drafts')
  journalDraft(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalSource(req.staffActor, guid(id)));
  }

  @Post('datasets/:id/journal-drafts/preview')
  @HttpCode(200)
  previewDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => previewJournal(req.staffActor, guid(id), body));
  }

  @Post('datasets/:id/journal-drafts')
  @HttpCode(200)
  createJournal(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => createPeriodJournal(req.staffActor, guid(id), body));
  }

  @Get('datasets/:id/journal-drafts/receipts/:requestId')
  journalCreationReceipt(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalReceipt(req.staffActor, guid(id), guid(request), hash));
  }

  @Get('accounting/mappings')
  mappings(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => mappingRecords(request.staffActor));
  }

  @Get('accounting/mappings/:id')
  mapping(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => mappingWorkbench(request.staffActor, guid(id)));
  }

  @Post('accounting/mappings/:id/approve')
  @HttpCode(200)
  approveVersion(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveMappingVersion(request.staffActor, guid(id), body));
  }

  @Get('accounting/mappings/:id/editor')
  editor(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => mappingEditor(request.staffActor, guid(id), query));
  }

  @Post('accounting/mappings/:id/draft-preview')
  @HttpCode(200)
  draftPreview(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => previewMapping(request.staffActor, guid(id), body));
  }

  @Post('accounting/mappings/:id/draft')
  @HttpCode(200)
  createDraft(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitMapping(request.staffActor, guid(id), body));
  }

  @Get('accounting/mappings/:id/draft-receipts/:requestId')
  draftReceipt(@Req() request: Request, @Param('id') id: string, @Param('requestId') requestId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => mappingReceipt(request.staffActor, guid(id), guid(requestId)));
  }

  @Get('accounting/mappings/:id/approval')
  mappingApproval(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readMappingApproval(request.staffActor, guid(id)));
  }

  @Post('accounting/mappings/:id/approval')
  @HttpCode(200)
  approvePeriodMapping(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approveMapping(request.staffActor, guid(id), body));
  }

  @Get('datasets/:id/mapping-memory')
  memory(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => mappingMemory(request.staffActor, guid(id)));
  }

  @Post('datasets/:id/draft-mapping')
  @HttpCode(200)
  draftMapping(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createPeriodMapping(request.staffActor, guid(id), body));
  }

  @Get('datasets/:id/source/acceptance')
  reviewSource(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readAcceptance(request.staffActor, guid(id)));
  }

  @Post('datasets/:id/source/acceptance')
  @HttpCode(200)
  acceptSource(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => acceptPeriodSource(request.staffActor, guid(id), body));
  }

  @Get('datasets/:id/currency-review')
  currencyReview(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readTrialBalanceCurrencyReview(request.staffActor, guid(id), query));
  }

  @Get('datasets/:id/source')
  source(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => readPeriodSource(request.staffActor, guid(id), query));
  }

  @Post('datasets/:id/source/export')
  @HttpCode(200)
  async download(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    const datasetId = guid(id);
    const result = await this.respond(request, reply, () => exportPeriodSource(request.staffActor, datasetId, body));
    reply.header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${result.filename}"`)
      .header('x-dataset-id', datasetId)
      .header('x-dataset-revision', String(result.revision));
    return result.csv;
  }

  @Post('accounting/clients/:id/books')
  @HttpCode(200)
  createBook(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createReportingBook(request.staffActor, guid(id), body));
  }

  @Get('accounting/periods/:id/evidence/period-references')
  periodReferences(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'period-references', query));
  }

  @Get('accounting/periods/:id/evidence/books')
  periodBooks(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'books', query));
  }

  @Get('accounting/periods/:id/evidence/trial-balances')
  periodTrialBalances(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'trial-balances', query));
  }

  @Get('accounting/periods/:id/evidence/general-ledgers')
  periodLedgers(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'general-ledgers', query));
  }

  @Get('accounting/periods/:id/evidence/completeness')
  periodCompleteness(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'completeness', query));
  }

  @Get('accounting/periods/:id/evidence/specialist-schedules')
  periodSpecialists(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'specialist-schedules', query));
  }

  @Get('accounting/periods/:id/evidence')
  evidenceIndex(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidenceIndex(request.staffActor, guid(id)));
  }

  @Get('accounting/periods/:id/evidence/tasks')
  periodTasks(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'tasks', query));
  }

  @Get('accounting/periods/:id/evidence/reconciliations')
  periodReconciliations(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'reconciliations', query));
  }

  @Get('accounting/periods/:id/evidence/pbc')
  periodPbc(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'pbc', query));
  }

  @Post('accounting/clients/:id/periods')
  @HttpCode(200)
  create(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => createReportingPeriod(request.staffActor, guid(id), body));
  }

  @Post('accounting/clients/:id/periods/:periodId/activate')
  @HttpCode(200)
  activatePeriod(@Req() request: Request, @Param('id') id: string, @Param('periodId') periodId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => activateReportingPeriod(request.staffActor, guid(id), guid(periodId), body));
  }

  @Post('accounting/clients/:id/periods/:periodId/close')
  @HttpCode(200)
  closePeriod(@Req() request: Request, @Param('id') id: string, @Param('periodId') periodId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => closeReportingPeriod(request.staffActor, guid(id), guid(periodId), body));
  }

  @Post('accounting/clients/:id/periods/:periodId/reopen')
  @HttpCode(200)
  reopenPeriod(@Req() request: Request, @Param('id') id: string, @Param('periodId') periodId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reopenReportingPeriod(request.staffActor, guid(id), guid(periodId), body));
  }

  @Post('accounting/clients/:id/rollforward')
  @HttpCode(200)
  rollforward(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => rollforwardReportingPeriod(request.staffActor, guid(id), body));
  }

  @Post('engagements/:id/general-ledger/preview')
  @HttpCode(200)
  previewLedger(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ledgerUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false, true)));
  }

  @Get('engagements/:id/general-ledger/stage/:streamId')
  ledgerProgress(@Req() request: Request, @Param('id') id: string, @Param('streamId') streamId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ledgerStageProgress(request.staffActor, guid(id), guid(streamId)));
  }

  @Post('engagements/:id/general-ledger/stage/:streamId/publish')
  @HttpCode(200)
  publishLedgerParts(@Req() request: Request, @Param('id') id: string, @Param('streamId') streamId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => publishStagedLedger(request.staffActor, guid(id), guid(streamId), body, disconnectSignal(reply)));
  }

  @Post('engagements/:id/general-ledger/stage/:streamId/review')
  @HttpCode(200)
  reviewLedgerParts(@Req() request: Request, @Param('id') id: string, @Param('streamId') streamId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewStagedLedger(request.staffActor, guid(id), guid(streamId), disconnectSignal(reply)));
  }

  @Post('engagements/:id/general-ledger/stage')
  @HttpCode(200)
  stageLedger(@Req() request: Upload, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => stageLedgerPart(request.staffActor, guid(id), query, () => readUpload(request, reply, true, true)));
  }

  @Post('engagements/:id/general-ledger/import')
  @HttpCode(200)
  importLedger(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ledgerUpload(request.staffActor, guid(id), true, () => readUpload(request, reply, true, true)));
  }

  @Post('engagements/:id/general-ledger/reconcile')
  @HttpCode(200)
  reconcileLedger(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ledgerUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false, true)));
  }

  @Get('engagements/:id/statements')
  statementDrilldown(@Req() req: Request, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => statementDrillDown(req.staffActor, guid(id), query));
  }

  @Post('engagements/:id/statements/export')
  @HttpCode(200)
  async statementCsv(@Req() req: Request, @Param('id') id: string, @Query() query: unknown,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    const result = await this.respond(req, reply, () => exportMappedStatement(req.staffActor, guid(id), query, body));
    reply.header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${result.fileName}"`)
      .header('x-statement-basis', result.revision)
      .header('x-mapping-id', result.mappingId)
      .header('x-engagement-id', result.engagementId)
      .header('x-content-sha256', result.checksum);
    return result.bytes;
  }

  @Get('engagements/:id/statements/contexts')
  statementContexts(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'contexts', query));
  }

  @Get('engagements/:id/statements/workspace')
  statementWorkspace(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'workspace', query));
  }

  @Get('engagements/:id/statements/split')
  statementSplit(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'split', query));
  }

  @Get('engagements/:id/statements/contributions')
  statementContributions(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'contributions', query));
  }

  @Post('engagements/:id/journal-risk/flags')
  @HttpCode(200)
  journalRiskFlag(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => recordJournalRisk(req.staffActor, guid(id), body));
  }

  @Post('engagements/:id/journal-risk/analyze')
  @HttpCode(200)
  journalRisk(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(req, reply, () => journalRiskAnalysis(req.staffActor, guid(id), body));
  }

  @Get('engagements/:id/general-ledger')
  ledgerCatalogue(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ledgerCatalogue(request.staffActor, guid(id), query));
  }

  @Get('engagements/:id/general-ledger/:batchId')
  ledgerSource(@Req() request: Request, @Param('id') id: string, @Param('batchId') batchId: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ledgerSource(request.staffActor, guid(id), guid(batchId), query));
  }

  @Get('engagements/:id/general-ledger/:batchId/journal')
  ledgerJournal(@Req() request: Request, @Param('id') id: string, @Param('batchId') batchId: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => ledgerJournal(request.staffActor, guid(id), guid(batchId), query));
  }

  @Get('engagements/:id/tb-intake')
  workspace(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodWorkspace(request.staffActor, guid(id)));
  }

  @Post('engagements/:id/tb-intake/preview')
  @HttpCode(200)
  preview(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false)));
  }

  @Post('engagements/:id/tb-intake/import')
  @HttpCode(200)
  import(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodUpload(request.staffActor, guid(id), true, () => readUpload(request, reply, true)));
  }

  @Post('engagements/:id/tb-intake/reconcile')
  @HttpCode(200)
  reconcile(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => periodUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false)));
  }
}

function deliveryFile(d: Awaited<ReturnType<typeof readDelivery>>, reply: Reply) {
  const name = 'group-deliverable-' + d.scopeVersionId.replaceAll('-', '') + '-' + d.runHash.slice(0, 8) + '.json';
  reply.header('etag', '"' + d.deliverableSha256 + '"').header('content-type', 'application/json')
    .header('content-disposition', 'attachment; filename="' + name + '"');
  return Buffer.from(d.deliverableJson, 'utf8');
}
