import { auditPlan } from './audit-plan.js';
import { planningCommand, planningLookup, planningState } from './planning-commands.js';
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

  @Get('engagements/:id/audit-plan')
  plan(@Req() request: Request, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => auditPlan(request.staffActor, id, query));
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
