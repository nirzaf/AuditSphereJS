import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  approveArchiveAmendment,
  assembleAuditBundle,
  closeArchiveAmendment,
  requestArchiveAmendment,
  signAuditDeliverable,
  verifyAuditDeliverableSignature,
} from './audit-deliverables-amendments.js';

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
@Controller('api/ui')
export class AuditDeliverablesAndAmendmentsUiController {
  @Post('deliverables/:id/sign')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  sign(@Req() request: StaffRequest, @Param('id') deliverableId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, signAuditDeliverable(actor.userId, deliverableId));
  }

  @Get('deliverables/:id/signature')
  @Header('Cache-Control', 'no-store')
  signature(@Req() request: StaffRequest, @Param('id') deliverableId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, verifyAuditDeliverableSignature(actor.userId, deliverableId));
  }

  @Post('engagements/:id/completion/bundle')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  bundle(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, assembleAuditBundle(actor.userId, engagementId, body));
  }

  @Post('engagements/:id/amendments')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  requestAmendment(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, requestArchiveAmendment(actor.userId, engagementId, body));
  }

  @Post('amendments/:id/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  approveAmendment(@Req() request: StaffRequest, @Param('id') amendmentId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, approveArchiveAmendment(actor.userId, amendmentId));
  }

  @Post('amendments/:id/close')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  closeAmendment(@Req() request: StaffRequest, @Param('id') amendmentId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, closeArchiveAmendment(actor.userId, amendmentId));
  }
}
