import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  approveManagedGroup,
  bindDirectoryIdentity,
  changeManagedGroupMembership,
  createDirectoryUser,
  getDirectoryBinding,
  inviteDirectoryGuest,
  listManagedGroupMembers,
  previewManagedGroupChange,
  retireManagedGroup,
  searchDirectory,
} from './directory-groups-admin.js';
import {
  activateSecondaryArchiveResource,
  enrollMailAuthorizationEvidence,
  getExternalOperation,
  requestClientSiteIntent,
  resumeExternalOperation,
  reviewClientSiteIntent,
} from './m365-operations-admin.js';
import {
  executePbcStorageCommand,
  getPbcStorageBackfillPlan,
  getPbcStorageCleanupPlan,
  getPbcStorageCommandReceipt,
  getPbcStorageCommandState,
  previewPbcStorageCommand,
} from './pbc-storage-admin.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor; staffSessionToken?: string };

function actorOf(request: StaffRequest): StaffSessionActor {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
}

async function runRead<T>(request: StaffRequest, work: (actor: StaffSessionActor) => Promise<T>): Promise<T> {
  const actor = actorOf(request);
  const value = await work(actor);
  await staffStillSignedIn(request, actor);
  return value;
}

async function runCommand<T>(request: StaffRequest, work: (actor: StaffSessionActor) => Promise<T>): Promise<{ value: T }> {
  const actor = actorOf(request);
  const value = await work(actor);
  await staffStillSignedIn(request, actor);
  return { value };
}

/**
 * Administration endpoints for Microsoft directory & managed groups, M365 client-site / external
 * operation recovery / mail evidence / secondary archive resource activation, and PBC storage
 * backfill/cleanup administration (23 UI routes under `/api/ui/administration`).
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration')
export class AdminDirectoryGroupsM365UiController {
  @Get('directory/binding')
  @Header('Cache-Control', 'no-store')
  directoryBinding(@Req() request: StaffRequest, @Query() query: unknown) {
    return runRead(request, (actor) => getDirectoryBinding(actor, query));
  }

  @Post('directory/search')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  directorySearch(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => searchDirectory(actor, body, request.staffSessionToken!));
  }

  @Post('directory/bind')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  directoryBind(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => bindDirectoryIdentity(actor, body));
  }

  @Post('directory/create')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  directoryCreate(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => createDirectoryUser(actor, body));
  }

  @Post('directory/invite')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  directoryInvite(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => inviteDirectoryGuest(actor, body));
  }

  @Post('groups/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  approveGroup(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => approveManagedGroup(actor, body));
  }

  @Post('groups/change')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  changeGroup(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => changeManagedGroupMembership(actor, body));
  }

  @Post('groups/:id/members')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  groupMembers(@Req() request: StaffRequest, @Param('id') id: string, @Body() body: unknown) {
    return runCommand(request, (actor) => listManagedGroupMembers(actor, id, body));
  }

  @Post('groups/:id/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  groupPreview(@Req() request: StaffRequest, @Param('id') id: string, @Body() body: unknown) {
    return runCommand(request, (actor) => previewManagedGroupChange(actor, id, body));
  }

  @Post('groups/:id/retire')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  groupRetire(@Req() request: StaffRequest, @Param('id') id: string, @Body() body: unknown) {
    return runCommand(request, (actor) => retireManagedGroup(actor, id, body));
  }

  @Get('microsoft365/client-sites/:id/review')
  @Header('Cache-Control', 'no-store')
  clientSiteReview(@Req() request: StaffRequest, @Param('id') id: string) {
    return runRead(request, (actor) => reviewClientSiteIntent(actor, id, false));
  }

  @Get('microsoft365/client-sites/:id/staff-review')
  @Header('Cache-Control', 'no-store')
  clientSiteStaffReview(@Req() request: StaffRequest, @Param('id') id: string) {
    return runRead(request, (actor) => reviewClientSiteIntent(actor, id, true));
  }

  @Post('microsoft365/client-sites/:id/request')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  clientSiteRequest(@Req() request: StaffRequest, @Param('id') id: string, @Body() body: unknown) {
    return runCommand(request, (actor) => requestClientSiteIntent(actor, id, body));
  }

  @Get('microsoft365/operations/:id')
  @Header('Cache-Control', 'no-store')
  externalOperation(@Req() request: StaffRequest, @Param('id') id: string) {
    return runRead(request, (actor) => getExternalOperation(actor, id));
  }

  @Post('microsoft365/operations/:id/resume')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  externalOperationResume(@Req() request: StaffRequest, @Param('id') id: string, @Body() body: unknown) {
    return runCommand(request, (actor) => resumeExternalOperation(actor, id, body));
  }

  @Post('microsoft365/mail-authorization-evidence/enroll')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  enrollMailEvidence(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => enrollMailAuthorizationEvidence(actor, body));
  }

  @Post('microsoft365/resources/activate-archive')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  activateArchiveResource(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => activateSecondaryArchiveResource(actor, body));
  }

  @Get('pbc-storage/backfill/plan')
  @Header('Cache-Control', 'no-store')
  pbcBackfillPlan(@Req() request: StaffRequest) {
    return runRead(request, (actor) => getPbcStorageBackfillPlan(actor));
  }

  @Get('pbc-storage/cleanup/plan')
  @Header('Cache-Control', 'no-store')
  pbcCleanupPlan(@Req() request: StaffRequest) {
    return runRead(request, (actor) => getPbcStorageCleanupPlan(actor));
  }

  @Get('pbc-storage/commands/state')
  @Header('Cache-Control', 'no-store')
  pbcCommandState(@Req() request: StaffRequest) {
    return runRead(request, (actor) => getPbcStorageCommandState(actor));
  }

  @Post('pbc-storage/commands/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  pbcCommandPreview(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => previewPbcStorageCommand(actor, body));
  }

  @Post('pbc-storage/commands/actions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  pbcCommandExecute(@Req() request: StaffRequest, @Body() body: unknown) {
    return runCommand(request, (actor) => executePbcStorageCommand(actor, body));
  }

  @Get('pbc-storage/commands/receipts/:requestId')
  @Header('Cache-Control', 'no-store')
  pbcCommandReceipt(@Req() request: StaffRequest, @Param('requestId') requestId: string, @Query() query: unknown) {
    return runRead(request, (actor) => getPbcStorageCommandReceipt(actor, requestId, query));
  }
}
