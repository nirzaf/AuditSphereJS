import { streamDocumentDownload, type DownloadReply } from '../../platform/document-downloads-controller.js';
import { confirmationOriginal, recordManualAssessment, confirmationList, confirmationDetail, createConfirmation, createConfirmationBatch, recordConfirmationAction, recordSourceConfirmationCriticality } from './native-manual-confirmations.js';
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
export class ManualConfirmationsUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }
  @Get('engagements/:id/confirmations')
  confirmationList(@Req() request: Request, @Param('id') key: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => confirmationList(request.staffActor, key, input));
  }

  @Get('engagements/:id/confirmations/:caseId')
  confirmationDetail(@Req() request: Request, @Param('id') key: string, @Param('caseId') caseId: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => confirmationDetail(request.staffActor, key, caseId, input));
  }

  @Post('engagements/:id/confirmations/:caseId/original')
  @HttpCode(200)
  async original(@Req() request: Request, @Param('id') key: string, @Param('caseId') caseId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply & DownloadReply) {
    const { file, revision } = await confirmationOriginal(request.staffActor, key, caseId, input);
    try {
      await staffStillSignedIn(request, request.staffActor);
      reply.header('X-Confirmation-Revision', String(revision));
      reply.header('X-Document-Version-Id', file.documentVersionId);
      return streamDocumentDownload(file, reply);
    } catch (error) {
      file.stream.destroy();
      await file.finish(false);
      throw error;
    }
  }

  @Post('engagements/:id/confirmations')
  @HttpCode(200)
  createConfirmation(@Req() request: Request, @Param('id') key: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await createConfirmation(request.staffActor, key, input) }));
  }

  @Post('engagements/:id/confirmations/batch')
  @HttpCode(200)
  createConfirmationBatch(@Req() request: Request, @Param('id') key: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await createConfirmationBatch(request.staffActor, key, input) }));
  }


  @Post('confirmations/:caseId/criticality')
  @HttpCode(200)
  sourceCriticality(@Req() request: Request, @Param('caseId') caseId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await recordSourceConfirmationCriticality(request.staffActor, caseId, input) }));
  }

  @Post('engagements/:id/confirmations/:caseId/response-assessments')
  @HttpCode(200)
  assessResponse(@Req() request: Request, @Param('id') key: string, @Param('caseId') caseId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await recordManualAssessment(request.staffActor, key, caseId, input) }));
  }

  @Post('engagements/:id/confirmations/:caseId/actions')
  @HttpCode(200)
  recordConfirmationAction(@Req() request: Request, @Param('id') key: string, @Param('caseId') caseId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await recordConfirmationAction(request.staffActor, key, caseId, input) }));
  }
}
