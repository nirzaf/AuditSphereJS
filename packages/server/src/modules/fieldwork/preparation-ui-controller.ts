import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { reconciliationContext, reconciliationState, reconciliationLookup, prepareReconciliation } from './reconciliation-preparation.js';
import { prepareValuation, valuationLookup, valuationState } from './valuation-preparation.js';
import { inspectReconciliation } from './reconciliation-inspection.js';
import { specialistContext, specialistState, specialistLookup, prepareSpecialist } from './specialist-preparation.js';
import { scheduleSources } from './package-inputs.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Reconciliation, specialist and valuation preparation. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class PreparationUiController {
  @Get('accounting/reconciliations/:id/valuation-preparation/:kind')
  valuationState(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => valuationState(req.staffActor, guid(id), kind));
  }

  @Post('accounting/reconciliations/:id/valuation-preparation/:kind/preview')
  @HttpCode(200)
  previewValuation(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => prepareValuation(req.staffActor, guid(id), kind, body, false));
  }

  @Post('accounting/reconciliations/:id/valuation-preparation/:kind')
  @HttpCode(200)
  saveValuation(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => prepareValuation(req.staffActor, guid(id), kind, body, true));
  }

  @Get('accounting/reconciliations/:id/valuation-preparation/:kind/receipts/:requestId')
  valuationLookup(@Req() req: Request, @Param('id') id: string, @Param('kind') kind: string,
    @Param('requestId') requestId: string, @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => valuationLookup(req.staffActor, guid(id), kind, guid(requestId), hash));
  }

  @Get('accounting/reconciliations/:id')
  reconciliation(@Req() req: Request, @Param('id') id: string, @Query('page') page: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => inspectReconciliation(req.staffActor, guid(id), page));
  }

  @Get('engagements/:id/reconciliation-preparation')
  reconciliationContext(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reconciliationContext(req.staffActor, guid(id)));
  }

  @Get('engagements/:id/reconciliation-preparation/state')
  reconciliationState(@Req() req: Request, @Param('id') id: string, @Query('sourceId') source: string,
    @Query('sourceKind') kind: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reconciliationState(req.staffActor, guid(id), source, kind));
  }

  @Post('engagements/:id/reconciliation-preparation/preview')
  @HttpCode(200)
  previewReconciliation(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => prepareReconciliation(req.staffActor, guid(id), body, false));
  }

  @Post('engagements/:id/reconciliation-preparation')
  @HttpCode(200)
  saveReconciliation(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => prepareReconciliation(req.staffActor, guid(id), body, true));
  }

  @Get('engagements/:id/reconciliation-preparation/receipts/:requestId')
  lookupReconciliation(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => reconciliationLookup(req.staffActor, guid(id), guid(request), hash));
  }

  @Get('engagements/:id/specialist-preparation')
  specialistContext(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => specialistContext(req.staffActor, guid(id)));
  }

  @Get('engagements/:id/specialist-preparation/state')
  specialistState(@Req() req: Request, @Param('id') id: string, @Query('periodId') period: string,
    @Query('area') area: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => specialistState(req.staffActor, guid(id), guid(period), area));
  }

  @Post('engagements/:id/specialist-preparation/preview')
  @HttpCode(200)
  previewSpecialist(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => prepareSpecialist(req.staffActor, guid(id), body, false));
  }

  @Post('engagements/:id/specialist-preparation')
  @HttpCode(200)
  saveSpecialist(@Req() req: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => prepareSpecialist(req.staffActor, guid(id), body, true));
  }

  @Get('engagements/:id/specialist-preparation/receipts/:requestId')
  lookupSpecialist(@Req() req: Request, @Param('id') id: string, @Param('requestId') request: string,
    @Query('requestHash') hash: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => specialistLookup(req.staffActor, guid(id), guid(request), hash));
  }

  @Get('engagements/:id/specialist-preparation/source-lines')
  scheduleLines(@Req() req: Request, @Param('id') id: string, @Query('periodId') period: string,
    @Query('mappingVersionId') mapping: string | undefined, @Query('page') page = '1', @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => scheduleSources(req.staffActor, guid(id), guid(period), page,
      mapping === undefined ? undefined : guid(mapping)));
  }
}
