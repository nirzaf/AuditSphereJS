import { Body, Controller, Get, HttpCode, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { STAFF_SESSION_COOKIE, cookieFromHeader, resolveStaffSession } from '../../platform/staff-session.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { portfolioExport, portfolioWorkspace, workspaceAvailability } from './portfolio-ui.js';
import type { PortfolioWorkspaceQuery } from './portfolio-ui.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply; code(status: number): UiReply; send(value?: unknown): unknown };

const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};

/**
 * As in the source, the session is re-resolved after the read so a revocation that lands while
 * the read runs never returns data to the revoked session.
 */
async function stillSignedIn(request: UiRequest, actor: StaffSessionActor) {
  const cookie = request.headers['cookie'];
  const current = await resolveStaffSession(cookieFromHeader(Array.isArray(cookie) ? cookie[0] : cookie, STAFF_SESSION_COOKIE));
  if (!current || current.userId !== actor.userId || current.firmId !== actor.firmId || current.generation !== actor.generation)
    throw new UiError(401, 'session.unavailable', 'Sign in again.');
}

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
