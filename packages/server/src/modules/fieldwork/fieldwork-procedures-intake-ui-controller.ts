import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  linkProcedureEvidence,
  recordSelectionItemSubsequentMatch,
  tailorAuditProcedure,
  updateAdHocProcedureWording,
} from './fieldwork-procedure-actions.js';
import {
  executeScheduleIntakeCapture,
  executeScheduleIntakeReview,
  getScheduleIntakePbcHeaders,
  listScheduleIntakeControlAccounts,
  listScheduleIntakeOptions,
  listScheduleIntakeReviewCandidates,
  listScheduleIntakeReviewSourceRows,
  lookupScheduleIntakeCaptureReceipt,
  lookupScheduleIntakeReviewReceipt,
  previewScheduleIntakeCapture,
  previewScheduleIntakeReview,
} from './fieldwork-schedule-intake.js';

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
export class FieldworkProceduresAndIntakeUiController {
  @Put('engagements/:id/fieldwork/ad-hoc/:procedureId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  updateAdHoc(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('procedureId') procedureId: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, updateAdHocProcedureWording(actor, engagementId, procedureId, body));
  }

  @Post('procedures/:id/tailor')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  tailor(@Req() request: StaffRequest, @Param('id') procedureId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, tailorAuditProcedure(actor, procedureId, body));
  }

  @Post('procedures/:id/evidence')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  evidence(@Req() request: StaffRequest, @Param('id') procedureId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, linkProcedureEvidence(actor, procedureId, body));
  }

  @Post('selection-items/:id/subsequent-match')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  subsequentMatch(@Req() request: StaffRequest, @Param('id') selectionItemId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, recordSelectionItemSubsequentMatch(actor, selectionItemId, body));
  }

  @Get('engagements/:id/fieldwork/schedule-intake/options')
  @Header('Cache-Control', 'no-store')
  intakeOptions(@Req() request: StaffRequest, @Param('id') engagementId: string, @Query() query: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, listScheduleIntakeOptions(actor, engagementId, query));
  }

  @Get('engagements/:id/fieldwork/schedule-intake/pbc/:receiptId/headers')
  @Header('Cache-Control', 'no-store')
  pbcHeaders(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('receiptId') receiptId: string,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getScheduleIntakePbcHeaders(actor, engagementId, receiptId));
  }

  @Get('engagements/:id/fieldwork/schedule-intake/trial-balances/:decisionId/accounts')
  @Header('Cache-Control', 'no-store')
  controlAccounts(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('decisionId') decisionId: string,
    @Query() query: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, listScheduleIntakeControlAccounts(actor, engagementId, decisionId, query));
  }

  @Post('engagements/:id/fieldwork/schedule-intake/capture/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  capturePreview(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, previewScheduleIntakeCapture(actor, engagementId, body));
  }

  @Post('engagements/:id/fieldwork/schedule-intake/capture/actions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  captureActions(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, executeScheduleIntakeCapture(actor, engagementId, body));
  }

  @Get('engagements/:id/fieldwork/schedule-intake/capture/receipts/:requestId')
  @Header('Cache-Control', 'no-store')
  captureReceipt(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('requestId') requestId: string,
    @Query() query: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, lookupScheduleIntakeCaptureReceipt(actor, engagementId, requestId, query));
  }

  @Get('engagements/:id/fieldwork/schedule-intake/review-candidates')
  @Header('Cache-Control', 'no-store')
  reviewCandidates(@Req() request: StaffRequest, @Param('id') engagementId: string, @Query() query: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, listScheduleIntakeReviewCandidates(actor, engagementId, query));
  }

  @Get('engagements/:id/fieldwork/schedule-intake/schedules/:scheduleId/review/source-rows')
  @Header('Cache-Control', 'no-store')
  reviewSourceRows(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('scheduleId') scheduleId: string,
    @Query() query: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, listScheduleIntakeReviewSourceRows(actor, engagementId, scheduleId, query));
  }

  @Post('engagements/:id/fieldwork/schedule-intake/schedules/:scheduleId/review/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reviewPreview(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('scheduleId') scheduleId: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, previewScheduleIntakeReview(actor, engagementId, scheduleId, body));
  }

  @Post('engagements/:id/fieldwork/schedule-intake/schedules/:scheduleId/review/actions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reviewActions(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('scheduleId') scheduleId: string,
    @Body() body: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, executeScheduleIntakeReview(actor, engagementId, scheduleId, body));
  }

  @Get('engagements/:id/fieldwork/schedule-intake/review/receipts/:requestId')
  @Header('Cache-Control', 'no-store')
  reviewReceipt(
    @Req() request: StaffRequest,
    @Param('id') engagementId: string,
    @Param('requestId') requestId: string,
    @Query() query: unknown,
  ) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, lookupScheduleIntakeReviewReceipt(actor, engagementId, requestId, query));
  }
}
