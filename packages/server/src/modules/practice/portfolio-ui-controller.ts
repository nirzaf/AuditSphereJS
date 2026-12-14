import { Body, Controller, Get, HttpCode, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { portfolioContextChoices, portfolioExport, portfolioWorkspace, workspaceAvailability } from './portfolio-ui.js';
import type { PortfolioWorkspaceQuery } from './portfolio-ui.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor; staffSessionToken?: string };
type UiReply = { header(name: string, value: string): UiReply; code(status: number): UiReply; send(value?: unknown): unknown };

const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class PortfolioUiController {
  @Get('workspace-availability')
  async availability(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const view = await workspaceAvailability(actor);
    await stillSignedIn(request, actor);
    return view;
  }

  @Get('portfolio/workspace')
  async workspace(@Req() request: UiRequest, @Query() query: PortfolioWorkspaceQuery, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const view = await portfolioWorkspace(actor, query);
    await stillSignedIn(request, actor);
    return view;
  }

  @Get('portfolio/context-choices')
  async contextChoices(@Req() request: UiRequest, @Query() query: { clientId?: unknown; pageSize?: unknown; cursor?: unknown }, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const page = await portfolioContextChoices(actor, request.staffSessionToken!, query);
    await stillSignedIn(request, actor);
    return page;
  }

  @Post('portfolio/export')
  @HttpCode(200)
  async export(@Req() request: UiRequest, @Body() body: unknown, @Res() reply: UiReply) {
    const actor = actorOf(request);
    const file = await portfolioExport(actor, body);
    await stillSignedIn(request, actor);
    return reply.code(200).header('cache-control', 'no-store')
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${file.fileName}"`)
      .header('x-portfolio-clients', String(file.clientCount))
      .send(file.csv);
  }
}
