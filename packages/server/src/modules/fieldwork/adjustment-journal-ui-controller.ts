import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { planOptions, planQueue, planReview, planHistory } from './adjustment-plan.js';
import { executePlan, lookupPlan, previewPlan } from './plan-commands.js';
import { journalManagement, previewManagement, executeManagement, managementLookup } from './journal-management.js';
import { downloadJournalInstructions, journalDetail, journalWorkspace, journalHistory } from './journal-review.js';
import { previewAction, executeAction, actionLookup, reconcileJournal, postReviewedJournal } from './journal-actions.js';
import { createPeriodJournal, journalQueue, journalReceipt, journalSource, previewJournal } from './period-journal.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Adjustment plans, adjustment journals and dataset journal drafts. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class AdjustmentJournalUiController {
  @Get('accounting/adjustment-plans')
  planQueue(@Req() req: Request, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => planQueue(req.staffActor, page));
  }

  @Get('accounting/adjustment-plans/:id')
  planReview(@Req() req: Request, @Param('id') id: string, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => planReview(req.staffActor, guid(id), page));
  }

  @Get('accounting/adjustment-plans/:id/history')
  planHistory(@Req() req: Request, @Param('id') id: string, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => planHistory(req.staffActor, guid(id), page));
  }

  @Get('datasets/:id/adjustment-plans')
  planOptions(@Req() req: Request, @Param('id') id: string, @Query('page') page = '0', @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => planOptions(req.staffActor, guid(id), page));
  }

  @Post('datasets/:id/adjustment-plans/preview')
  @HttpCode(200)
  previewPlanCreate(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => previewPlan(req.staffActor, guid(id), 'CREATE', body));
  }

  @Post('datasets/:id/adjustment-plans')
  @HttpCode(200)
  executePlanCreate(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => executePlan(req.staffActor, guid(id), 'CREATE', body));
  }

  @Get('datasets/:id/adjustment-plans/receipts/:requestId')
  lookupPlanCreate(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => lookupPlan(req.staffActor, guid(id), 'CREATE', guid(request), hash));
  }

  @Post('accounting/adjustment-plans/:id/finalization/preview')
  @HttpCode(200)
  previewPlanFinalize(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => previewPlan(req.staffActor, guid(id), 'FINALIZE', body));
  }

  @Post('accounting/adjustment-plans/:id/finalization')
  @HttpCode(200)
  executePlanFinalize(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => executePlan(req.staffActor, guid(id), 'FINALIZE', body));
  }

  @Get('accounting/adjustment-plans/:id/finalization/receipts/:requestId')
  lookupPlanFinalize(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => lookupPlan(req.staffActor, guid(id), 'FINALIZE', guid(request), hash));
  }

  @Get('accounting/journals')
  journalRecords(@Req() req: Request, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => journalQueue(req.staffActor));
  }

  @Get('accounting/journals/:id/management')
  journalManagement(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => journalManagement(req.staffActor, guid(id)));
  }

  @Post('accounting/journals/:id/management/preview')
  @HttpCode(200)
  previewManagement(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => previewManagement(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/management')
  @HttpCode(200)
  executeManagement(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => executeManagement(req.staffActor, guid(id), body));
  }

  @Get('accounting/journals/:id/management/receipts/:requestId')
  managementLookup(@Req() req: Request, @Param('id') id: string, @Param('requestId') requestId: string,
    @Query('requestHash') requestHash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => managementLookup(req.staffActor, guid(id), guid(requestId), requestHash));
  }

  @Get('accounting/journals/:id')
  journalRecord(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => journalDetail(req.staffActor, guid(id)));
  }

  @Get('accounting/journals/:id/workspace')
  journalReview(@Req() req: Request, @Param('id') id: string, @Query('historyPage') page = '1',
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => journalWorkspace(req.staffActor, guid(id), page));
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
    const result = await respond(req, reply, () => downloadJournalInstructions(req.staffActor, journalId, body));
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
    return respond(req, reply, () => journalHistory(req.staffActor, guid(id), guid(event)));
  }

  @Post('accounting/journals/:id/preview')
  @HttpCode(200)
  previewAction(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => previewAction(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/actions')
  @HttpCode(200)
  executeAction(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => executeAction(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/post')
  @HttpCode(200)
  postReviewedJournal(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => postReviewedJournal(req.staffActor, guid(id), body));
  }

  @Post('accounting/journals/:id/source-reflection')
  @HttpCode(200)
  reconcileJournal(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reconcileJournal(req.staffActor, guid(id), body));
  }

  @Get('accounting/journals/:id/receipts/:requestId')
  actionReceipt(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => actionLookup(req.staffActor, guid(id), guid(request), hash));
  }

  @Get('datasets/:id/journal-drafts')
  journalDraft(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => journalSource(req.staffActor, guid(id)));
  }

  @Post('datasets/:id/journal-drafts/preview')
  @HttpCode(200)
  previewDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => previewJournal(req.staffActor, guid(id), body));
  }

  @Post('datasets/:id/journal-drafts')
  @HttpCode(200)
  createJournal(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => createPeriodJournal(req.staffActor, guid(id), body));
  }

  @Get('datasets/:id/journal-drafts/receipts/:requestId')
  journalCreationReceipt(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => journalReceipt(req.staffActor, guid(id), guid(request), hash));
  }
}
