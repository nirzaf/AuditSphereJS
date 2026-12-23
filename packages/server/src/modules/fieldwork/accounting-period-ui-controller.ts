import { externalDraftRollForwardState, externalPeriodMaintenance, periodReadiness } from './external-period-maintenance.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { createReportingBook, periodEvidence, periodEvidenceIndex } from './period-evidence.js';
import { activateReportingPeriod, closeReportingPeriod, reopenReportingPeriod, rollforwardReportingPeriod } from './client-period-lifecycle.js';
import { createReportingPeriod } from './period-ui.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Accounting periods, their readiness, books, rollforward and evidence index. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class AccountingPeriodUiController {
  @Get('accounting/period-maintenance/clients/:clientId/state')
  externalDraftRollForwardState(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => externalDraftRollForwardState(request.staffActor, guid(client), query));
  }

  // Destination-only read for the no-book external draft periods screen.
  @Get('accounting/external-period-maintenance')
  externalPeriodMaintenance(@Req() request: Request, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => externalPeriodMaintenance(request.staffActor, query));
  }

  @Get('accounting/clients/:id/periods/:periodId/readiness')
  periodBlockers(@Req() request: Request, @Param('id') client: string, @Param('periodId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodReadiness(request.staffActor, guid(client), guid(target), query));
  }

  @Post('accounting/clients/:id/books')
  @HttpCode(200)
  createBook(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createReportingBook(request.staffActor, guid(id), body));
  }

  @Get('accounting/periods/:id/evidence/period-references')
  periodReferences(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'period-references', query));
  }

  @Get('accounting/periods/:id/evidence/books')
  periodBooks(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'books', query));
  }

  @Get('accounting/periods/:id/evidence/trial-balances')
  periodTrialBalances(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'trial-balances', query));
  }

  @Get('accounting/periods/:id/evidence/general-ledgers')
  periodLedgers(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'general-ledgers', query));
  }

  @Get('accounting/periods/:id/evidence/completeness')
  periodCompleteness(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'completeness', query));
  }

  @Get('accounting/periods/:id/evidence/specialist-schedules')
  periodSpecialists(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'specialist-schedules', query));
  }

  @Get('accounting/periods/:id/evidence')
  evidenceIndex(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidenceIndex(request.staffActor, guid(id)));
  }

  @Get('accounting/periods/:id/evidence/tasks')
  periodTasks(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'tasks', query));
  }

  @Get('accounting/periods/:id/evidence/reconciliations')
  periodReconciliations(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'reconciliations', query));
  }

  @Get('accounting/periods/:id/evidence/pbc')
  periodPbc(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => periodEvidence(request.staffActor, guid(id), 'pbc', query));
  }

  @Post('accounting/clients/:id/periods')
  @HttpCode(200)
  create(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createReportingPeriod(request.staffActor, guid(id), body));
  }

  @Post('accounting/clients/:id/periods/:periodId/activate')
  @HttpCode(200)
  activatePeriod(@Req() request: Request, @Param('id') id: string, @Param('periodId') periodId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => activateReportingPeriod(request.staffActor, guid(id), guid(periodId), body));
  }

  @Post('accounting/clients/:id/periods/:periodId/close')
  @HttpCode(200)
  closePeriod(@Req() request: Request, @Param('id') id: string, @Param('periodId') periodId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => closeReportingPeriod(request.staffActor, guid(id), guid(periodId), body));
  }

  @Post('accounting/clients/:id/periods/:periodId/reopen')
  @HttpCode(200)
  reopenPeriod(@Req() request: Request, @Param('id') id: string, @Param('periodId') periodId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reopenReportingPeriod(request.staffActor, guid(id), guid(periodId), body));
  }

  @Post('accounting/clients/:id/rollforward')
  @HttpCode(200)
  rollforward(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => rollforwardReportingPeriod(request.staffActor, guid(id), body));
  }
}
