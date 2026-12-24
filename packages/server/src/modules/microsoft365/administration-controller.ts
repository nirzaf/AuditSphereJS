import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { endAccess, revokeAccess } from './access-revocation.js';
import { assignAccess, previewAccess } from './access-assignment.js';
import { assignWithInvitation, copyableInvitation, markInvitationCopied } from './access-invitations.js';
import { bindIdentity } from './identity-binding.js';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { access, administratorRead, catalogue, overview, runtime } from './administration.js';
import { discover, operations } from './operation-discovery.js';
import { commandExecute, commandLookup, commandPreview, commandState, firmSafety, reviewedAlias } from './operation-commands.js';
import { TenantRefusal } from './tenant-administration.js';
import { projectProgress } from './project-progress.js';
import { oversightAccessPage } from './oversight-access.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };

async function read<T>(request: Request, work: (actor: StaffSessionActor) => Promise<T>) {
  const actor = request.staffActor;
  if (!actor) throw new UiError(401, 'session.unavailable');
  try {
    const value = await administratorRead(actor, () => work(actor));
    await staffStillSignedIn(request, actor);
    return value;
  } catch (error) {
    if (error instanceof TenantRefusal && error.code === 'scope.denied') throw new UiError(403, 'scope.denied');
    throw error;
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class AdministrationController {
  @Post('administration/access/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async preview(@Req() request: Request, @Body() body: unknown) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    return { value: await previewAccess(request.staffActor, body) };
  }

  @Post('administration/access/assign')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async assign(@Req() request: Request, @Body() body: unknown) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    return { value: await assignAccess(request.staffActor, body) };
  }

  @Post('administration/access/assign-invitation')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async assignInvitation(@Req() request: Request, @Body() body: unknown) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    return { value: await assignWithInvitation(request.staffActor, body) };
  }

  @Get('administration/access/invitations/:id')
  @Header('Cache-Control', 'no-store')
  async invitation(@Req() request: Request, @Param('id') id: string) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    const value = await copyableInvitation(request.staffActor, id);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post('administration/access/invitations/:id/copied')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async invitationCopied(@Req() request: Request, @Param('id') id: string) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    return { value: await markInvitationCopied(request.staffActor, id) };
  }

  @Post('administration/access/bind-manual')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async bindManual(@Req() request: Request, @Body() body: unknown) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    return { value: await bindIdentity(request.staffActor, body) };
  }

  @Post('administration/access/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revoke(@Req() request: Request, @Body() body: unknown) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    return { value: await revokeAccess(request.staffActor, body) };
  }

  @Post('administration/access/end')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async end(@Req() request: Request, @Body() body: unknown) {
    if (!request.staffActor) throw new UiError(401, 'session.unavailable');
    return { value: await endAccess(request.staffActor, body) };
  }

  @Get('administration/project-progress')
  @Header('Cache-Control', 'no-store')
  progress(@Req() request: Request) { return read(request, async () => projectProgress()); }

  @Get('administration/overview')
  @Header('Cache-Control', 'no-store')
  overview(@Req() request: Request) { return read(request, actor => overview(actor)); }

  @Get('administration/runtime')
  @Header('Cache-Control', 'no-store')
  runtime(@Req() request: Request) { return read(request, async actor => runtime(actor.firmId, process.env, await firmSafety(actor.firmId))); }

  @Get('administration/access')
  @Header('Cache-Control', 'no-store')
  access(@Req() request: Request) { return read(request, actor => access(actor.firmId)); }

  @Get('administration/oversight-access')
  @Header('Cache-Control', 'no-store')
  oversightAccess(@Req() request: Request, @Query() query: unknown) { return read(request, actor => oversightAccessPage(actor, query)); }

  @Get('administration/role-catalogue')
  @Header('Cache-Control', 'no-store')
  roles(@Req() request: Request) { return read(request, async () => catalogue); }

  @Get('operations')
  @Header('Cache-Control', 'no-store')
  operations(@Req() request: Request) { return read(request, actor => operations(actor.firmId)); }

  @Get('operations/discovery')
  @Header('Cache-Control', 'no-store')
  discovery(@Req() request: Request, @Query() query: unknown) { return read(request, actor => discover(actor.firmId, query)); }

  @Get('operations/commands/state')
  @Header('Cache-Control', 'no-store')
  commandState(@Req() request: Request, @Query() query: unknown) { return read(request, actor => commandState(actor, query)); }

  @Get('operations/commands/receipts/:requestId')
  @Header('Cache-Control', 'no-store')
  commandReceipt(@Req() request: Request, @Param('requestId') requestId: string, @Query() query: unknown) {
    return read(request, actor => commandLookup(actor, requestId, query));
  }

  @Post('operations/commands/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async commandPreview(@Req() request: Request, @Body() body: unknown) { return { value: await read(request, actor => commandPreview(actor, body)) }; }

  @Post('operations/commands/actions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async commandAction(@Req() request: Request, @Body() body: unknown) { return { value: await read(request, actor => commandExecute(actor, body)) }; }

  // The legacy URLs stay as aliases, but never bypass the preview, fresh assent and receipt.
  @Post('operations/lift-quarantine')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async liftQuarantine(@Req() request: Request, @Body() body: unknown) {
    return { value: await read(request, actor => reviewedAlias(actor, body, 'LIFT_QUARANTINE', null)) };
  }

  @Post('operations/:id/retry')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async retryOperation(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return { value: await read(request, actor => reviewedAlias(actor, body, 'RETRY', id)) };
  }

  @Post('operations/:id/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async cancelOperation(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return { value: await read(request, actor => reviewedAlias(actor, body, 'CANCEL', id)) };
  }
}
