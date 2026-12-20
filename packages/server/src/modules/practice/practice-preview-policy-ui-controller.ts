import { Body, Controller, Get, HttpCode, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { approvedPreviewPolicyRevision, approvePreviewPolicy, previewPolicyWorkspace, proposePreviewPolicy } from './practice-preview-policy.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration/practice-reporting')
export class PracticePreviewPolicyUiController {
  @Get()
  async workspace(@Req() request: Request, @Res({ passthrough: true }) reply: { header(name: string, value: string): unknown }) {
    reply.header('cache-control', 'no-store');
    const result = await previewPolicyWorkspace(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get('revisions/:version')
  async revision(@Req() request: Request, @Param('version') version: string,
    @Res({ passthrough: true }) reply: { header(name: string, value: string): unknown }) {
    reply.header('cache-control', 'no-store');
    const result = await approvedPreviewPolicyRevision(request.staffActor, version);
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Post('proposals')
  @HttpCode(200)
  async propose(@Req() request: Request, @Body() input: unknown) {
    return proposePreviewPolicy(request.staffActor, input);
  }

  @Post('proposals/:id/approve')
  @HttpCode(200)
  async approve(@Req() request: Request, @Param('id') id: string, @Body() input: unknown) {
    return approvePreviewPolicy(request.staffActor, id, input);
  }
}
