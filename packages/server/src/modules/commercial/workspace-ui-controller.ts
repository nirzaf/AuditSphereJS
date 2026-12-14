import { Controller, Get, Param, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { clientWorkspace, engagementWorkspace } from './workspace-ui.js';
import type { ClientWorkspaceQuery } from './workspace-ui.js';
import { annualRenewals } from './renewals-ui.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };
/** Matches the source's {id:guid} route constraint: anything else is not a route. */
const guid = (value: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
};

/** Client and engagement workspace reads for the ported AuditSphere UI. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class WorkspaceUiController {
  @Get('portfolio/renewals')
  async renewals(@Req() request: UiRequest, @Query() query: { search?: unknown; status?: unknown; page?: unknown }, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await annualRenewals(request.staffActor!, query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id')
  async client(@Req() request: UiRequest, @Param('id') id: string, @Query() query: ClientWorkspaceQuery, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientWorkspace(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('engagements/:id')
  async engagement(@Req() request: UiRequest, @Param('id') id: string, @Query() query: { holdPage?: unknown; holdPageSize?: unknown }, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await engagementWorkspace(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }
}
