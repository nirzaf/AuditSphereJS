import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  archiveCopyDestinations,
  createArchiveCopyOperation,
  createArchiveCopyTarget,
  getArchiveCopyEvidence,
  getArchiveCopyVerificationPlan,
} from './records-archive-copies.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };

function actorOf(request: StaffRequest): StaffSessionActor {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
}

async function runWithSessionCheck<T>(request: StaffRequest, actor: StaffSessionActor, work: Promise<T>): Promise<T> {
  const result = await work;
  await staffStillSignedIn(request, actor);
  return result;
}

/**
 * Secondary SharePoint archive copy targets, copy requests, evidence, and verification plans
 * (5 UI routes under `/api/ui/records`).
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/records')
export class RecordsArchiveCopiesUiController {
  @Get('archive-copy-targets')
  @Header('Cache-Control', 'no-store')
  destinations(@Req() request: StaffRequest) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, archiveCopyDestinations(actor));
  }

  @Post('archive-copy-targets')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  createTarget(@Req() request: StaffRequest, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, createArchiveCopyTarget(actor, body));
  }

  @Post('archive-copies')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  createCopy(@Req() request: StaffRequest, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, createArchiveCopyOperation(actor, body));
  }

  @Get('archive-copies/:operationId/evidence')
  @Header('Cache-Control', 'no-store')
  evidence(@Req() request: StaffRequest, @Param('operationId') operationId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getArchiveCopyEvidence(actor, operationId));
  }

  @Get('archive-copies/:operationId/verification-plan')
  @Header('Cache-Control', 'no-store')
  verificationPlan(@Req() request: StaffRequest, @Param('operationId') operationId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getArchiveCopyVerificationPlan(actor, operationId));
  }
}
