import { reportingProfileWorkspace, submitReportingProfile } from './audit-reporting-profile.js';
import { approvePlan, returnPlanForRework, submitFieldwork } from './plan-approval.js';
import { decideWorkflow, workflowDecisionGate } from './workflow-decision.js';
import { nativeEngagementWorkflow } from '../fieldwork/public.js';
import { auditPlan } from './audit-plan.js';
import { approvePeriodMateriality, calculateSourceMateriality, planningCommand, planningLookup, planningState, recordSourceProcedureRisk, roundSourceMateriality } from './planning-commands.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class PlanningUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Post('materiality/:assessmentId/approve')
  @HttpCode(200)
  async approve(@Req() request: Request, @Param('assessmentId') id: string, @Body() body: unknown,
    @Res() reply: Reply & { type(value: string): unknown; send(body: string): unknown }) {
    const json = await this.respond(request, reply, () => approvePeriodMateriality(request.staffActor, id, body));
    // Preserve the original numeric JSON contract without passing Decimal(28,6) through Number.
    reply.type('application/json; charset=utf-8');
    return reply.send(json);
  }


  @Post('engagements/:id/audit-plan/materiality/calculate')
  @HttpCode(200)
  async sourceCalculate(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res() reply: Reply & { type(value: string): unknown; send(body: string): unknown }) {
    const json=await this.respond(request,reply,()=>calculateSourceMateriality(request.staffActor,id,body));
    reply.type('application/json; charset=utf-8');
    return reply.send(json);
  }

  @Post('materiality/:assessmentId/rounding')
  @HttpCode(200)
  async sourceRounding(@Req() request: Request, @Param('assessmentId') id: string, @Body() body: unknown,
    @Res() reply: Reply & { type(value: string): unknown; send(body: string): unknown }) {
    const json=await this.respond(request,reply,()=>roundSourceMateriality(request.staffActor,id,body));
    reply.type('application/json; charset=utf-8');
    return reply.send(json);
  }


  @Post('procedures/:procedureId/risk')
  @HttpCode(200)
  sourceProcedureRisk(@Req() request: Request, @Param('procedureId') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => recordSourceProcedureRisk(request.staffActor,id,body));
  }

  @Get('engagements/:id/workflow')
  workflow(@Req() request: Request, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeEngagementWorkflow(request.staffActor, id, query, workflowDecisionGate));
  }

  @Post('engagements/:id/workflow/decision')
  @HttpCode(200)
  workflowDecision(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => decideWorkflow(request.staffActor, id, body));
  }

  @Get('engagements/:id/audit-plan')
  plan(@Req() request: Request, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => auditPlan(request.staffActor, id, query));
  }

  @Get('engagements/:id/audit-plan/reporting-profile')
  reportingProfile(@Req() request: Request, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reportingProfileWorkspace(request.staffActor, id, query));
  }

  @Post('engagements/:id/audit-plan/reporting-profile')
  @HttpCode(200)
  recordReportingProfile(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitReportingProfile(request.staffActor, id, body));
  }

  @Post('engagements/:id/audit-plan/submission')
  @HttpCode(200)
  submission(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => submitFieldwork(request.staffActor, id, body));
  }

  @Post('engagements/:id/audit-plan/rework')
  @HttpCode(200)
  rework(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => returnPlanForRework(request.staffActor, id, body));
  }

  @Post('engagements/:id/audit-plan/approval')
  @HttpCode(200)
  approval(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approvePlan(request.staffActor, id, body, 'START_FIELDWORK'));
  }

  @Post('engagements/:id/audit-plan/renewal')
  @HttpCode(200)
  renewal(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => approvePlan(request.staffActor, id, body, 'REAPPROVE_PLAN'));
  }

  @Get('engagements/:id/audit-plan/commands/state')
  state(@Req() request: Request, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => planningState(request.staffActor, id, query));
  }

  @Get('engagements/:id/audit-plan/commands/receipts/:requestId')
  receipts(@Req() request: Request, @Param('id') id: string, @Param('requestId') requestId: string, @Query('requestHash') hash: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => planningLookup(request.staffActor, id, requestId, hash));
  }

  @HttpCode(200)
  @Post('engagements/:id/audit-plan/commands/preview')
  preview(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => planningCommand(request.staffActor, id, body, false));
  }

  @HttpCode(200)
  @Post('engagements/:id/audit-plan/commands/actions')
  actions(@Req() request: Request, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => planningCommand(request.staffActor, id, body, true));
  }
}
