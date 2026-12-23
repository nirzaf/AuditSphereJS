import { readNativeJournals, createNativeJournal, readNativeJournalProof, changeNativeJournal, postNativeJournal, nativeJournalPostReceipt, nativeLedgerPeriod, reverseNativeJournal } from './native-operational-journals.js';
import { getNativeOpening, prepareNativeOpening, approveNativeOpening } from './native-operational-opening.js';
import { nativeAllocationHistory, pendingNativeAllocations, nativeAllocationReceipt, previewNativeAllocation, submitNativeAllocation, reviewNativeAllocationPreview, reviewNativeAllocation } from './native-linked-allocations.js';
import { previewNativeTrialBalance, sealNativeTrialBalance, viewNativeTrialBalance, nativeTrialBalanceArtifact, previewNativeGeneralLedger, sealNativeGeneralLedger, viewNativeGeneralLedger, nativeGeneralLedgerArtifact, nativeLedgerCaptureReceipt } from './native-ledger-captures.js';
import { nativeSettlementOptions, previewNativeSettlement, draftNativeSettlement, nativeSettlementReceipt } from './native-settlements.js';
import { readNativeOpenItems } from './native-open-item-reads.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Operational journals, open items, sealed native sources, settlements and opening balances. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeLedgerUiController {
  @Get('accounting/clients/:clientId/operational-journals')
  operationalJournals(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readNativeJournals(request.staffActor, guid(client), null, query));
  }

  @Get('accounting/clients/:clientId/operational-journals/:journalId')
  operationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readNativeJournals(request.staffActor, guid(client), guid(journal), {}));
  }

  @Post('accounting/clients/:clientId/operational-journals')
  @HttpCode(200)
  saveOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createNativeJournal(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/operational-journals/:journalId/preview')
  previewOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () =>
      readNativeJournalProof(request.staffActor, guid(client), guid(journal), 'PREVIEW'));
  }

  @Get('accounting/clients/:clientId/operational-journals/:journalId/snapshots')
  snapshotsOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () =>
      readNativeJournalProof(request.staffActor, guid(client), guid(journal), 'SNAPSHOTS'));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/submit')
  @HttpCode(200)
  submitOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'SUBMIT', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/return')
  @HttpCode(200)
  returnOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'RETURN', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/edit')
  @HttpCode(200)
  editOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'EDIT', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/rework')
  @HttpCode(200)
  reworkOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () =>
      changeNativeJournal(request.staffActor, guid(client), guid(journal), 'REWORK', body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/post')
  @HttpCode(200)
  approveOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => postNativeJournal(request.staffActor, guid(client), guid(journal), body));
  }

  @Get('accounting/clients/:clientId/open-item-allocations/history')
  linkedAllocationHistory(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeAllocationHistory(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/open-item-allocation-submissions')
  linkedAllocationSubmissions(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => pendingNativeAllocations(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/open-item-allocation-requests/:commandId')
  linkedAllocationReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeAllocationReceipt(request.staffActor, guid(client), guid(target), query));
  }

  @Post('accounting/clients/:clientId/open-item-allocations/preview')
  @HttpCode(200)
  linkedAllocationPreview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeAllocation(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/open-item-allocations/submit')
  @HttpCode(200)
  linkedAllocationSubmit(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitNativeAllocation(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/open-item-allocation-submissions/:submissionId/preview')
  linkedAllocationReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reviewNativeAllocationPreview(request.staffActor, guid(client), guid(target), query));
  }

  @Post('accounting/clients/:clientId/open-item-allocation-reviews')
  @HttpCode(200)
  linkedAllocationReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reviewNativeAllocation(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/native-tb-sources/preview')
  @HttpCode(200)
  previewNativeTrialBalance(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeTrialBalance(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/native-tb-sources/seal')
  @HttpCode(200)
  sealNativeTrialBalance(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => sealNativeTrialBalance(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/native-tb-sources/:datasetId')
  viewNativeTrialBalance(@Req() request: Request, @Param('clientId') client: string, @Param('datasetId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => viewNativeTrialBalance(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/native-tb-sources/:datasetId/artifact')
  nativeTrialBalanceArtifact(@Req() request: Request, @Param('clientId') client: string, @Param('datasetId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeTrialBalanceArtifact(request.staffActor, guid(client), guid(target), query));
  }

  @Post('accounting/clients/:clientId/native-gl-sources/preview')
  @HttpCode(200)
  previewNativeGeneralLedger(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeGeneralLedger(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/native-gl-sources/seal')
  @HttpCode(200)
  sealNativeGeneralLedger(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => sealNativeGeneralLedger(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/native-gl-sources/:importBatchId')
  viewNativeGeneralLedger(@Req() request: Request, @Param('clientId') client: string, @Param('importBatchId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => viewNativeGeneralLedger(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/native-gl-sources/:importBatchId/artifact')
  nativeGeneralLedgerArtifact(@Req() request: Request, @Param('clientId') client: string, @Param('importBatchId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeGeneralLedgerArtifact(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/native-ledger-capture-requests/:requestId')
  nativeLedgerCaptureReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('requestId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeLedgerCaptureReceipt(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/manual-settlement-options')
  settlementOptions(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeSettlementOptions(request.staffActor, guid(client), query));
  }

  @Post('accounting/clients/:clientId/manual-settlements/preview')
  @HttpCode(200)
  settlementDraftPreview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, async () => {
      const {view,intentHash} = await previewNativeSettlement(request.staffActor,guid(client),body);
      reply.header('X-AuditSphere-Intent-Hash',intentHash);
      return view;
    });
  }

  @Post('accounting/clients/:clientId/manual-settlements')
  @HttpCode(200)
  retainSettlementDraft(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => draftNativeSettlement(request.staffActor, guid(client), body));
  }

  @Get('accounting/clients/:clientId/manual-settlement-requests/:commandId')
  settlementRequest(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeSettlementReceipt(request.staffActor, guid(client), guid(target), query));
  }

  @Get('accounting/clients/:clientId/open-item-balances')
  nativeOpenItemBalances(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readNativeOpenItems(request.staffActor, guid(client), query, 'balances'));
  }

  @Get('accounting/clients/:clientId/open-item-control-reconciliation')
  nativeControlReconciliation(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readNativeOpenItems(request.staffActor, guid(client), query, 'controls'));
  }

  @Get('accounting/clients/:clientId/operational-opening-balances/:periodId')
  operationalOpening(@Req() request: Request, @Param('clientId') client: string, @Param('periodId') period: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => getNativeOpening(request.staffActor, guid(client), guid(period)));
  }

  @Post('accounting/clients/:clientId/operational-opening-balances')
  @HttpCode(200)
  prepareOperationalOpening(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => prepareNativeOpening(request.staffActor, guid(client), body));
  }

  @Post('accounting/clients/:clientId/operational-opening-balances/:openingId/approve')
  @HttpCode(204)
  approveOperationalOpening(@Req() request: Request, @Param('clientId') client: string, @Param('openingId') opening: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveNativeOpening(request.staffActor, guid(client), guid(opening), body));
  }

  @Post('accounting/clients/:clientId/operational-journals/:journalId/reversal')
  @HttpCode(200)
  reverseOperationalJournal(@Req() request: Request, @Param('clientId') client: string, @Param('journalId') journal: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reverseNativeJournal(request.staffActor, guid(client), guid(journal), body));
  }

  @Get('accounting/clients/:clientId/operational-posting-receipts/:commandId')
  operationalReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') command: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeJournalPostReceipt(request.staffActor, guid(client), guid(command)));
  }

  @Get('accounting/clients/:clientId/operational-ledger')
  operationalLedger(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeLedgerPeriod(request.staffActor, guid(client), query));
  }
}
