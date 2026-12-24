import { Body, Controller, Get, HttpCode, Header, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  approveAuditWorkprogram,
  compileSummaryReviewMemorandum,
  getAuditCompletionWorkspace,
  getEqrReviewBasis,
  recordEqrApplicabilityDecision,
  recordEqrDecision,
  recordPartnerClearance,
  submitAuditWorkprogram,
} from './audit-completion.js';
import { recordAuditOpinion } from './audit-release.js';
import { UNMODIFIED_BASIS_NOTE } from './audit-report-pdf.js';
import { managementReviewCopy } from './holding-letter-copy.js';
import { getEqrApplicability } from './eqr-applicability.js';

type Reply = { header(name: string, value: string): Reply; send(data: string): unknown };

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

function normalizeOpinionInput(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const obj = body as Record<string, unknown>;
  // CURRENT 4.4.1: a modified opinion names the affected area of the statements and the reason for it.
  const modified = obj.opinionType !== 'UNMODIFIED' && typeof obj.opinionType === 'string';
  const incomplete = () => new UiError(400, 'request.invalid', 'A modified opinion needs the affected area of the financial statements and a reason of at least 10 characters.');
  if ('basisOfOpinion' in obj) {
    if (modified && !/^\[FSLI [^\]]+\] \S[^]{9,}$/.test(String(obj.basisOfOpinion))) throw incomplete();
    return body;
  }
  if ('opinionType' in obj) {
    const opinionType = obj.opinionType;
    const rawBasis = typeof obj.basis === 'string' ? obj.basis.trim() : '';
    if (modified && (rawBasis.length < 10 || typeof obj.focusArea !== 'string' || !obj.focusArea.trim())) throw incomplete();
    const focusArea = typeof obj.focusArea === 'string' && obj.focusArea.trim() ? `[FSLI ${obj.focusArea.trim()}] ` : '';
    const basisOfOpinion =
      opinionType === 'UNMODIFIED' && rawBasis.length < 10
        ? UNMODIFIED_BASIS_NOTE
        : `${focusArea}${rawBasis}`.trim();
    return { opinionType, basisOfOpinion };
  }
  return body;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/completion')
export class AuditCompletionUiController {
  @Get('holding-letter/:noticeId')
  @Header('Cache-Control', 'private, no-store')
  async holdingLetter(@Req() request: StaffRequest, @Param('id') id: string, @Param('noticeId') noticeId: string,
    @Res() reply: Reply) {
    const actor = actorOf(request);
    const copy = await runWithSessionCheck(request, actor, managementReviewCopy(actor.userId, id, noticeId));
    return reply.header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="pending-confirmations.txt"')
      .header('X-Content-Type-Options', 'nosniff')
      .send(copy);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  completion(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getAuditCompletionWorkspace(actor.userId, engagementId));
  }

  @Post('workprogram-submission')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  submitWorkprogram(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, submitAuditWorkprogram(actor.userId, engagementId, body));
  }

  @Post('workprogram-approval')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  approveWorkprogram(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, approveAuditWorkprogram(actor.userId, engagementId, body));
  }

  @Post('srm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  compileSrm(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, compileSummaryReviewMemorandum(actor.userId, engagementId, body));
  }

  @Post('clearance')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  recordClearance(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, recordPartnerClearance(actor.userId, engagementId, body));
  }

  @Get('eqr-applicability')
  @Header('Cache-Control', 'no-store')
  eqrApplicability(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getEqrApplicability(actor.userId, engagementId));
  }

  @Post('eqr-applicability')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  recordEqrApplicability(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, recordEqrApplicabilityDecision(actor.userId, engagementId, body));
  }

  @Get('eqr-review-basis')
  @Header('Cache-Control', 'no-store')
  eqrBasis(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getEqrReviewBasis(actor.userId, engagementId));
  }

  @Post('eqr-decision')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async eqrDecision(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return { value: await runWithSessionCheck(request, actor, recordEqrDecision(actor.userId, engagementId, body)) };
  }

  @Post('opinion')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  opinion(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, recordAuditOpinion(actor.userId, engagementId, normalizeOpinionInput(body)));
  }
}
