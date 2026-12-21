import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  addAdHocProcedure,
  adoptAuditWorkprogram,
  adoptFromEditor,
  getEngagementWorkprogram,
  listWorkprogramOptions,
  procedurePaper,
  saveProcedureDrafts,
  reviewProcedureWork,
  setProcedureApplicability,
  submitProcedureWork,
} from './workprogram-service.js';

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
@Controller('api/ui/engagements/:id/workprogram')
export class WorkprogramUiController {
  @Get()
  @Header('Cache-Control', 'no-store')
  get(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getEngagementWorkprogram(actor.userId, engagementId));
  }

  @Get('procedures/:code')
  @Header('Cache-Control', 'no-store')
  paper(@Req() request: StaffRequest, @Param('id') engagementId: string, @Param('code') code: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, procedurePaper(actor.userId, engagementId, code));
  }

  @Post('drafts')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  drafts(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    return saveProcedureDrafts(actorOf(request), engagementId, body);
  }

  @Post('adopt')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  adopt(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, adoptFromEditor(actor, engagementId, body));
  }

  @Post('procedures/ad-hoc')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  addAdHoc(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, addAdHocProcedure(actor.userId, engagementId, body, actor));
  }

  @Post('procedures/:code/applicability')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  applicability(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('code') procedureCode: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, setProcedureApplicability(actor.userId, engagementId, procedureCode, body));
  }

  @Post('procedures/:code/submit')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  submit(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('code') procedureCode: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, submitProcedureWork(actor.userId, engagementId, procedureCode, body));
  }

  @Post('procedures/:code/review')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  review(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('code') procedureCode: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, reviewProcedureWork(actor.userId, engagementId, procedureCode, body));
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/fieldwork')
export class FieldworkProgramUiController {
  @Get('program-options')
  @Header('Cache-Control', 'no-store')
  options(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, listWorkprogramOptions(actor.userId, engagementId));
  }

  @Post('program')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  adopt(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, adoptAuditWorkprogram(actor.userId, engagementId));
  }

  @Post('ad-hoc')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  addAdHoc(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, addAdHocProcedure(actor.userId, engagementId, body, actor));
  }
}
