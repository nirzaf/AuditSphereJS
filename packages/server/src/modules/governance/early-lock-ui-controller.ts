import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { EarlyLockService } from './early-lock.js';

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
@Controller('api/ui/engagements/:id/early-lock')
export class EarlyLockUiController {
  constructor(@Inject(EarlyLockService) private readonly earlyLock: EarlyLockService) {}

  @Get('readiness')
  @Header('Cache-Control', 'no-store')
  readiness(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, this.earlyLock.readiness(actor.userId, engagementId));
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  lock(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, this.earlyLock.lock(actor.userId, engagementId, body));
  }

  @Post('deadline/rearm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  rearmDeadline(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, this.earlyLock.rearm(actor.userId, engagementId, body));
  }
}
