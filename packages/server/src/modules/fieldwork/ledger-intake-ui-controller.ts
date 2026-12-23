import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { proofWorkspace, proofPlan, proofReview, prepareProof, decideProof } from './ledger-proof.js';
import { ledgerStageProgress, publishStagedLedger, reviewStagedLedger, stageLedgerPart } from './ledger-part.js';
import { ledgerUpload } from './ledger-upload.js';
import { journalRiskAnalysis, recordJournalRisk } from './journal-risk.js';
import { ledgerCatalogue, ledgerSource, ledgerJournal } from './ledger-source.js';
import { readAcceptance, acceptPeriodSource } from './period-acceptance.js';
import { periodUpload, periodWorkspace } from './period-ui.js';
import { guid, disconnectSignal, readUpload, respond, type Request, type Reply, type Upload } from './ui-controller-support.js';

/** Trial balance and general ledger intake, completeness, source acceptance and journal risk. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class LedgerIntakeUiController {
  @Get('gl-sources/:id/completeness')
  proofWorkspace(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => proofWorkspace(request.staffActor, guid(id), query));
  }

  @Get('gl-sources/:id/completeness/plan')
  proofPlan(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => proofPlan(request.staffActor, guid(id), query));
  }

  @Post('gl-sources/:id/completeness')
  @HttpCode(200)
  prepareProof(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => prepareProof(request.staffActor, guid(id), body));
  }

  @Get('gl-completeness/:id')
  proofReview(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => proofReview(request.staffActor, guid(id), query));
  }

  @Post('gl-completeness/:id/review')
  @HttpCode(200)
  decideProof(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideProof(request.staffActor, guid(id), body));
  }

  @Get('gl-sources/:id/acceptance')
  ledgerDecision(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readAcceptance(request.staffActor, guid(id), 'GL'));
  }

  @Post('gl-sources/:id/acceptance')
  @HttpCode(200)
  acceptLedger(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => acceptPeriodSource(request.staffActor, guid(id), body, 'GL'));
  }

  @Post('engagements/:id/general-ledger/preview')
  @HttpCode(200)
  previewLedger(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ledgerUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false, true)));
  }

  @Get('engagements/:id/general-ledger/stage/:streamId')
  ledgerProgress(@Req() request: Request, @Param('id') id: string, @Param('streamId') streamId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ledgerStageProgress(request.staffActor, guid(id), guid(streamId)));
  }

  @Post('engagements/:id/general-ledger/stage/:streamId/publish')
  @HttpCode(200)
  publishLedgerParts(@Req() request: Request, @Param('id') id: string, @Param('streamId') streamId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => publishStagedLedger(request.staffActor, guid(id), guid(streamId), body, disconnectSignal(reply)));
  }

  @Post('engagements/:id/general-ledger/stage/:streamId/review')
  @HttpCode(200)
  reviewLedgerParts(@Req() request: Request, @Param('id') id: string, @Param('streamId') streamId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reviewStagedLedger(request.staffActor, guid(id), guid(streamId), disconnectSignal(reply)));
  }

  @Post('engagements/:id/general-ledger/stage')
  @HttpCode(200)
  stageLedger(@Req() request: Upload, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => stageLedgerPart(request.staffActor, guid(id), query, () => readUpload(request, reply, true, true)));
  }

  @Post('engagements/:id/general-ledger/import')
  @HttpCode(200)
  importLedger(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ledgerUpload(request.staffActor, guid(id), true, () => readUpload(request, reply, true, true)));
  }

  @Post('engagements/:id/general-ledger/reconcile')
  @HttpCode(200)
  reconcileLedger(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ledgerUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false, true)));
  }

  @Post('engagements/:id/journal-risk/flags')
  @HttpCode(200)
  journalRiskFlag(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => recordJournalRisk(req.staffActor, guid(id), body));
  }

  @Post('engagements/:id/journal-risk/analyze')
  @HttpCode(200)
  journalRisk(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => journalRiskAnalysis(req.staffActor, guid(id), body));
  }

  @Get('engagements/:id/general-ledger')
  ledgerCatalogue(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ledgerCatalogue(request.staffActor, guid(id), query));
  }

  @Get('engagements/:id/general-ledger/:batchId')
  ledgerSource(@Req() request: Request, @Param('id') id: string, @Param('batchId') batchId: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ledgerSource(request.staffActor, guid(id), guid(batchId), query));
  }

  @Get('engagements/:id/general-ledger/:batchId/journal')
  ledgerJournal(@Req() request: Request, @Param('id') id: string, @Param('batchId') batchId: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ledgerJournal(request.staffActor, guid(id), guid(batchId), query));
  }

  @Get('engagements/:id/tb-intake')
  workspace(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodWorkspace(request.staffActor, guid(id)));
  }

  @Post('engagements/:id/tb-intake/preview')
  @HttpCode(200)
  preview(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false)));
  }

  @Post('engagements/:id/tb-intake/import')
  @HttpCode(200)
  import(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodUpload(request.staffActor, guid(id), true, () => readUpload(request, reply, true)));
  }

  @Post('engagements/:id/tb-intake/reconcile')
  @HttpCode(200)
  reconcile(@Req() request: Upload, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodUpload(request.staffActor, guid(id), false, () => readUpload(request, reply, false)));
  }
}
