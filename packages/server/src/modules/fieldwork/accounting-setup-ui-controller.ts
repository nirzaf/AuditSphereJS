import { saveDimensionDraft, reviewDimensionDraft, publishDimensionDraft, resolveDimensionRevision } from './client-dimension-schema.js';
import { accountingTaskOwners } from './accounting-task-owners.js';
import { remeasurementChoices, remeasurementWorkspace, remeasurementDetail, prepareRemeasurement, approveRemeasurement } from './remeasurement.js';
import { changeCounterparty, readCounterparties } from './counterparties.js';
import { accountRoleList, changeAccountRole } from './account-roles.js';
import { accountingClients, accountingClient, saveAccountingProfile } from './accounting-profile.js';
import { currencyCatalogue, currencyDetail, createCurrencyConfiguration, addCurrencyRate, approveCurrencyConfiguration } from './currency-configuration.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { clientCharts, createClientChart, chartAccounts, suggestedChartAccounts, addChartAccounts, chartAliases, addChartAliases, reviewClientChart, publishClientChart, clientDimensions, addClientDimensions } from './client-chart.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Client accounting profiles, counterparties, roles, charts, dimensions, currency and remeasurement. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class AccountingSetupUiController {
  @Get('accounting/remeasurement/choices')
  remeasurementChoices(@Req() request: Request, @Query('engagementId') engagementId: string,
    @Query('periodId') periodId: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => remeasurementChoices(request.staffActor, guid(engagementId), guid(periodId)));
  }

  @Get('accounting/remeasurement')
  remeasurementWorkspace(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => remeasurementWorkspace(request.staffActor));
  }

  @Get('accounting/remeasurement/:id')
  remeasurementDetail(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => remeasurementDetail(request.staffActor, guid(id)));
  }

  @Post('accounting/remeasurement')
  @HttpCode(200)
  prepareRemeasurement(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => prepareRemeasurement(request.staffActor, body));
  }

  @Post('accounting/remeasurement/:id/approve')
  @HttpCode(200)
  approveRemeasurement(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveRemeasurement(request.staffActor, guid(id), body));
  }

  @Get('accounting/task-owners')
  accountingTaskOwners(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => accountingTaskOwners(request.staffActor));
  }

  @Get('accounting/clients/:clientId/counterparties')
  counterparties(@Req() request: Request, @Param('clientId') clientId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readCounterparties(request.staffActor, guid(clientId), null, query));
  }

  @Get('accounting/clients/:clientId/counterparties/:partyId')
  counterparty(@Req() request: Request, @Param('clientId') clientId: string, @Param('partyId') partyId: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readCounterparties(request.staffActor, guid(clientId), guid(partyId), query));
  }

  @Post('accounting/clients/:clientId/counterparties')
  @HttpCode(200)
  createCounterparty(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => changeCounterparty(request.staffActor, guid(clientId), {}, body));
  }

  @Post('accounting/clients/:clientId/counterparties/:partyId/amendments')
  @HttpCode(200)
  proposeCounterpartyAmendment(@Req() request: Request, @Param('clientId') clientId: string,
    @Param('partyId') partyId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => changeCounterparty(request.staffActor, guid(clientId),
      { partyId: guid(partyId) }, body));
  }

  @Post('accounting/clients/:clientId/counterparties/:partyId/amendments/:amendmentId/review')
  @HttpCode(200)
  reviewCounterpartyAmendment(@Req() request: Request, @Param('clientId') clientId: string,
    @Param('partyId') partyId: string, @Param('amendmentId') amendmentId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => changeCounterparty(request.staffActor, guid(clientId),
      { partyId: guid(partyId), amendmentId: guid(amendmentId) }, body));
  }

  @Get('accounting/clients/:clientId/account-roles')
  accountRoles(@Req() request: Request, @Param('clientId') clientId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => accountRoleList(request.staffActor, guid(clientId), query));
  }

  @Post('accounting/clients/:clientId/account-roles')
  @HttpCode(200)
  proposeAccountRole(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => changeAccountRole(request.staffActor, guid(clientId), null, body));
  }

  @Post('accounting/clients/:clientId/account-roles/:configurationId/review')
  @HttpCode(200)
  reviewAccountRole(@Req() request: Request, @Param('clientId') clientId: string,
    @Param('configurationId') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => changeAccountRole(request.staffActor, guid(clientId), guid(id), body));
  }

  @Get('accounting/clients')
  accountingClients(@Req() request: Request, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => accountingClients(request.staffActor, query));
  }

  @Get('accounting/clients/:id')
  accountingClient(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => accountingClient(request.staffActor, guid(id)));
  }

  @Post('accounting/clients/:id/profile')
  @HttpCode(200)
  saveAccountingProfile(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => saveAccountingProfile(request.staffActor, guid(id), body));
  }

  @Get('accounting/currency-configuration')
  currencyCatalogue(@Req() request: Request,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => currencyCatalogue(request.staffActor));
  }

  @Get('accounting/currency-configuration/sets/:id')
  currencySet(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => currencyDetail(request.staffActor, 'SET', guid(id)));
  }

  @Get('accounting/currency-configuration/policies/:id')
  currencyPolicy(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => currencyDetail(request.staffActor, 'POLICY', guid(id)));
  }

  @Post('accounting/currency-configuration/sets')
  @HttpCode(200)
  createCurrencySet(@Req() request: Request, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createCurrencyConfiguration(request.staffActor, 'SET', body));
  }

  @Post('accounting/currency-configuration/policies')
  @HttpCode(200)
  createCurrencyPolicy(@Req() request: Request, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createCurrencyConfiguration(request.staffActor, 'POLICY', body));
  }

  @Post('accounting/currency-configuration/sets/:id/rates')
  @HttpCode(200)
  addCurrencyRate(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => addCurrencyRate(request.staffActor, guid(id), body));
  }

  @Post('accounting/currency-configuration/sets/:id/approve')
  @HttpCode(200)
  approveCurrencySet(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveCurrencyConfiguration(request.staffActor, 'SET', guid(id), body));
  }

  @Post('accounting/currency-configuration/policies/:id/approve')
  @HttpCode(200)
  approveCurrencyPolicy(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveCurrencyConfiguration(request.staffActor, 'POLICY', guid(id), body));
  }

  @Post('clients/:clientId/dimension-schemas/drafts')
  @HttpCode(200)
  saveDimensionDraft(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => saveDimensionDraft(request.staffActor, guid(clientId), body));
  }

  @Get('clients/:clientId/dimension-schemas/:schemaId/drafts/:draftId/review')
  reviewDimensionDraft(@Req() request: Request, @Param('clientId') clientId: string, @Param('schemaId') schemaId: string,
    @Param('draftId') draftId: string, @Query('expectedCanonicalDigest') expected: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reviewDimensionDraft(request.staffActor, guid(clientId), guid(schemaId), guid(draftId), expected));
  }

  @Post('clients/:clientId/dimension-schemas/:schemaId/publish')
  @HttpCode(200)
  publishDimensionDraft(@Req() request: Request, @Param('clientId') clientId: string, @Param('schemaId') schemaId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => publishDimensionDraft(request.staffActor, guid(clientId), guid(schemaId), body));
  }

  @Get('clients/:clientId/dimension-schemas/:schemaId/revisions/:revision')
  resolveDimensionRevision(@Req() request: Request, @Param('clientId') clientId: string, @Param('schemaId') schemaId: string,
    @Param('revision') revision: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => resolveDimensionRevision(request.staffActor, guid(clientId), guid(schemaId), revision, query));
  }

  @Get('accounting/clients/:id/charts')
  clientCharts(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => clientCharts(request.staffActor, guid(id)));
  }

  @Post('accounting/clients/:id/charts')
  @HttpCode(200)
  createClientChart(@Req() request: Request, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createClientChart(request.staffActor, guid(id), body));
  }

  @Get('accounting/clients/:id/charts/:chartId/accounts')
  chartAccounts(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => chartAccounts(request.staffActor, guid(id), guid(chartId), query));
  }

  @Get('accounting/clients/:id/charts/:chartId/suggested-accounts')
  suggestedChartAccounts(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => suggestedChartAccounts(request.staffActor, guid(id), guid(chartId)));
  }

  @Post('accounting/clients/:id/charts/:chartId/accounts')
  @HttpCode(204)
  addChartAccounts(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => addChartAccounts(request.staffActor, guid(id), guid(chartId), body));
  }

  @Get('accounting/clients/:id/charts/:chartId/aliases')
  chartAliases(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => chartAliases(request.staffActor, guid(id), guid(chartId)));
  }

  @Post('accounting/clients/:id/charts/:chartId/aliases')
  @HttpCode(204)
  addChartAliases(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => addChartAliases(request.staffActor, guid(id), guid(chartId), body));
  }

  @Get('accounting/clients/:id/charts/:chartId/publication')
  reviewClientChart(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reviewClientChart(request.staffActor, guid(id), guid(chartId)));
  }

  @Post('accounting/clients/:id/charts/:chartId/publish')
  @HttpCode(204)
  publishClientChart(@Req() request: Request, @Param('id') id: string, @Param('chartId') chartId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => publishClientChart(request.staffActor, guid(id), guid(chartId), body));
  }

  @Get('accounting/clients/:id/dimensions')
  clientDimensions(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => clientDimensions(request.staffActor, guid(id)));
  }

  @Post('accounting/clients/:id/dimensions')
  @HttpCode(204)
  addClientDimensions(@Req() request: Request, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => addClientDimensions(request.staffActor, guid(id), body));
  }
}
