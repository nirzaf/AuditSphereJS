import { procedureWorkpaper, planningProcedures } from './procedure-workpaper.js';
import { reviewedWorkpaperAction, workpaperCommand, workpaperLookup, workpaperState } from './workpaper-commands.js';
import { reserveWorkpaper, releaseWorkpaper } from './workpaper-reservations.js';
import { workpaperRecord } from './workpaper-record.js';
import { evidenceState, evidenceLookup, evidenceCommand } from './evidence-actions.js';
import { inspectAnalysis, procedureResults } from './procedure-links.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { accountingEvidenceQueue } from './accounting-evidence-queue.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Accounting evidence, edit locks, workpapers and procedures. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class WorkpaperUiController {
  @Get('accounting/evidence')
  accountingEvidence(@Req() req: Request, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => accountingEvidenceQueue(req.staffActor));
  }

  @Get('accounting/evidence/:kind/:id')
  inspectAnalysis(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string, @Query('page') page: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => inspectAnalysis(req.staffActor, kind, guid(id), page));
  }

  @Post('accounting/evidence/:kind/:id/actions')
  @HttpCode(200)
  saveEvidence(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => evidenceCommand(req.staffActor, kind, guid(id), body, true));
  }

  @Post('accounting/evidence/:kind/:id/preview')
  @HttpCode(200)
  previewEvidence(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => evidenceCommand(req.staffActor, kind, guid(id), body, false));
  }

  @Get('accounting/evidence/:kind/:id/receipts/:requestId')
  @HttpCode(200)
  evidenceLookup(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Param('requestId') requestId: string, @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => evidenceLookup(req.staffActor, kind, guid(id), guid(requestId), hash));
  }

  @Get('accounting/evidence/:kind/:id/actions')
  @HttpCode(200)
  evidenceState(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string,
    @Query('page') page: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => evidenceState(req.staffActor, kind, guid(id), page));
  }

  @Post('engagements/:id/locks')
  @HttpCode(200)
  reserveWorkpaper(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reserveWorkpaper(req.staffActor, guid(id), body));
  }

  @Post('locks/:id/release')
  @HttpCode(200)
  releaseWorkpaper(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => releaseWorkpaper(req.staffActor, guid(id), body));
  }

  @Post('audit/workpapers/:id/draft')
  @HttpCode(200)
  saveReviewedDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reviewedWorkpaperAction(req.staffActor, guid(id), 'SAVE_DRAFT', body, query));
  }

  @Post('audit/workpapers/:id/draft/discard')
  @HttpCode(200)
  discardReviewedDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reviewedWorkpaperAction(req.staffActor, guid(id), 'DISCARD_DRAFT', body, query));
  }

  @Post('audit/workpapers/:id/submit')
  @HttpCode(200)
  submitReviewedDraft(@Req() req: Request, @Param('id') id: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reviewedWorkpaperAction(req.staffActor, guid(id), 'SUBMIT', body, query));
  }

  @Get('audit/workpapers/:id/commands/state')
  workpaperState(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => workpaperState(req.staffActor, guid(id)));
  }

  @Get('audit/workpapers/:id/commands/receipts/:requestId')
  workpaperLookup(@Req() req: Request, @Param('id') id: string, @Param('requestId') requestId: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => workpaperLookup(req.staffActor, guid(id), guid(requestId), hash));
  }

  @Post('audit/workpapers/:id/commands/prepare-save')
  @HttpCode(200)
  workpaperPrepareSave(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'prepare-save'));
  }

  @Post('audit/workpapers/:id/commands/preview')
  @HttpCode(200)
  workpaperPreview(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'preview'));
  }

  @Post('audit/workpapers/:id/commands/actions')
  @HttpCode(200)
  workpaperActions(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'actions'));
  }

  @Post('audit/workpapers/:id/commands/recover')
  @HttpCode(200)
  workpaperRecover(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => workpaperCommand(req.staffActor, guid(id), body, 'recover'));
  }

  @Get('engagements/:id/fieldwork')
  planningProcedures(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => planningProcedures(req.staffActor, guid(id)));
  }

  @Post('procedures/:id/workpaper')
  @HttpCode(200)
  procedureWorkpaper(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => procedureWorkpaper(req.staffActor, guid(id)));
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
    return respond(req, reply, () => workpaperRecord(req.staffActor, guid(id)));
  }

  @Get('accounting/evidence/:kind/:id/procedure-results')
  procedureResults(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string, @Query('page') page: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => procedureResults(req.staffActor, kind, guid(id), page));
  }
}
