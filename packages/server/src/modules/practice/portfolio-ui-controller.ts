import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { portfolioClients, portfolioContextChoices, portfolioExport, portfolioWorkspace, workspaceAvailability } from './portfolio-ui.js';
import type { PortfolioWorkspaceQuery } from './portfolio-ui.js';
import { menuEntries } from '../../platform/menu-hint.js';
import { commercialMenu } from '../commercial/public.js';
import { accountingMenu } from '../fieldwork/public.js';
import { packageReviewScope } from '../reporting/public.js';
import { practiceMenu } from './practice-menu.js';
import { approveRateCard, initializeSteRateBaseline, rateCardWorkspace, saveRateCard } from './rate-cards-ui.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The source routes declare {id:guid}; any other segment matches no route. */
const guid = (value: string) => {
  if (!GUID.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
};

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
    view.destinations.push(...(await Promise.all([practiceMenu(actor), commercialMenu(actor), accountingMenu(actor),
      menuEntries([[['reviews'], async () => (await packageReviewScope(actor)).size > 0]])])).flat());
    await stillSignedIn(request, actor);
    return view;
  }

  @Get('portfolio')
  async clients(@Req() request: UiRequest, @Query() query: PortfolioWorkspaceQuery, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const page = await portfolioClients(actor, query);
    await stillSignedIn(request, actor);
    return page;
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
  @Get('practice/rate-cards')
  async rateCards(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const view = await rateCardWorkspace(actor);
    await stillSignedIn(request, actor);
    return view;
  }

  @Post('practice/rate-cards')
  @HttpCode(200)
  async saveRateCard(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return saveRateCard(actorOf(request), body);
  }

  @Post('practice/rate-cards/ste-baseline')
  @HttpCode(200)
  async steRateBaseline(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return initializeSteRateBaseline(actorOf(request));
  }

  @Post('practice/rate-cards/:id/approve')
  @HttpCode(200)
  async approveRateCard(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return approveRateCard(actorOf(request), guid(id));
  }
}
