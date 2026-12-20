import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  approveClientRestatement,
  approveOpeningBridge,
  createClientRestatement,
  executePeriodMaintenanceAction,
  getPeriodMaintenanceClientContext,
  getPeriodMaintenanceOverview,
  listClientPeriodSources,
  lookupPeriodMaintenanceReceipt,
  previewPeriodMaintenanceAction,
} from './accounting-period-maintenance.js';
import {
  approveOperationalOpeningSuccessor,
  createOperationalOpeningSuccessor,
  getOperationalOpeningSuccessorCatalog,
  getOperationalOpeningSuccessorView,
  previewOperationalOpeningSuccessor,
} from './operational-opening-successors.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };

const actorOf = (request: StaffRequest) => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable');
  return request.staffActor;
};

async function runWithSessionCheck<T>(request: StaffRequest, actor: StaffSessionActor, work: Promise<T>): Promise<T> {
  const result = await work;
  await staffStillSignedIn(request, actor);
  return result;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/accounting')
export class AccountingMaintenanceAndSuccessorsUiController {
  @Get('period-maintenance')
  @Header('Cache-Control', 'no-store')
  overview(@Req() request: StaffRequest, @Query() query: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getPeriodMaintenanceOverview(actor, query));
  }

  @Get('period-maintenance/clients/:id')
  @Header('Cache-Control', 'no-store')
  clientOverview(@Req() request: StaffRequest, @Param('id') clientId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getPeriodMaintenanceClientContext(actor, clientId));
  }

  @Get('period-maintenance/clients/:clientId/context')
  @Header('Cache-Control', 'no-store')
  clientContext(@Req() request: StaffRequest, @Param('clientId') clientId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getPeriodMaintenanceClientContext(actor, clientId));
  }

  @Post('period-maintenance/clients/:clientId/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  previewMaintenance(@Req() request: StaffRequest, @Param('clientId') clientId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, previewPeriodMaintenanceAction(actor, clientId, body));
  }

  @Post('period-maintenance/clients/:clientId/actions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  executeMaintenance(@Req() request: StaffRequest, @Param('clientId') clientId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, executePeriodMaintenanceAction(actor, clientId, body));
  }

  @Get('period-maintenance/clients/:clientId/receipts/:requestId')
  @Header('Cache-Control', 'no-store')
  maintenanceReceipt(
    @Req() request: StaffRequest,
    @Param('clientId') clientId: string,
    @Param('requestId') requestId: string,
    @Query() query: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, lookupPeriodMaintenanceReceipt(actor, clientId, requestId, query));
  }

  @Get('clients/:id/periods/:periodId/sources')
  @Header('Cache-Control', 'no-store')
  periodSources(@Req() request: StaffRequest, @Param('id') clientId: string, @Param('periodId') periodId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, listClientPeriodSources(actor, clientId, periodId));
  }

  @Post('clients/:id/opening-bridges/:bridgeId/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  approveBridge(
    @Req() request: StaffRequest,
    @Param('id') clientId: string,
    @Param('bridgeId') bridgeId: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, approveOpeningBridge(actor, clientId, bridgeId, body));
  }

  @Post('clients/:id/restatements')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  createRestatement(@Req() request: StaffRequest, @Param('id') clientId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, createClientRestatement(actor, clientId, body));
  }

  @Post('restatements/:id/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  approveRestatement(@Req() request: StaffRequest, @Param('id') restatementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, approveClientRestatement(actor, restatementId, body));
  }

  @Get('clients/:clientId/operational-opening-successors/catalog/:periodId')
  @Header('Cache-Control', 'no-store')
  successorCatalog(
    @Req() request: StaffRequest,
    @Param('clientId') clientId: string,
    @Param('periodId') periodId: string,
    @Query() query: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getOperationalOpeningSuccessorCatalog(actor, clientId, periodId, query));
  }

  @Post('clients/:clientId/operational-opening-successors/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  successorPreview(@Req() request: StaffRequest, @Param('clientId') clientId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, previewOperationalOpeningSuccessor(actor, clientId, body));
  }

  @Post('clients/:clientId/operational-opening-successors/create')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  successorCreate(@Req() request: StaffRequest, @Param('clientId') clientId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, createOperationalOpeningSuccessor(actor, clientId, body));
  }

  @Get('clients/:clientId/operational-opening-successors/:openingId')
  @Header('Cache-Control', 'no-store')
  successorView(
    @Req() request: StaffRequest,
    @Param('clientId') clientId: string,
    @Param('openingId') openingId: string,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getOperationalOpeningSuccessorView(actor, clientId, openingId));
  }

  @Post('clients/:clientId/operational-opening-successors/:openingId/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  successorApprove(
    @Req() request: StaffRequest,
    @Param('clientId') clientId: string,
    @Param('openingId') openingId: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, approveOperationalOpeningSuccessor(actor, clientId, openingId, body));
  }
}
