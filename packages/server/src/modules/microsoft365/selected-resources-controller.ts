import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  activateSelectedResource, approveFolderTemplate, saveFolderTemplate, saveSelectedResource, selectedResourceWorkspace, verifySelectedResource,
} from './selected-resources.js';
import { TenantRefusal, currentAdministrator, denied, parseRevision } from './tenant-administration.js';
import { clientSiteAdministration, provisionWorkspaceTarget, reviewWorkspaceTarget, workspaceAdministration } from './workspace-administration.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT64_MAX = 9223372036854775807n;

const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};
/** Source UiEndpoints.StatusFor. */
const statusFor = (code: string) => code === 'scope.denied' ? 403
  : code === 'generation.stale' || code === 'revision.stale' || code === 'idempotency.conflict' ? 409
    : code === 'session.unavailable' ? 401 : 400;
const refused = (error: unknown) => error instanceof TenantRefusal ? new UiError(statusFor(error.code), error.code, error.message) : error;

async function command<T>(work: () => Promise<T>): Promise<{ value: T }> {
  try { return { value: await work() }; } catch (error) { throw refused(error); }
}
const fields = (body: unknown): Record<string, unknown> => body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
/** A Guid the request must carry; anything else cannot bind, as with the source's typed request records. */
function guid(value: unknown): string {
  if (typeof value !== 'string' || !GUID.test(value)) throw new UiError(400, 'request.invalid', 'The request is invalid.');
  return value.toLowerCase();
}
const nonNegative = (value: unknown): bigint | null => {
  if (typeof value !== 'string' || !/^[0-9]{1,19}$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= INT64_MAX ? parsed : null;
};
async function administrator(actor: StaffSessionActor) {
  if (!(await currentAdministrator(actor))) throw denied();
}

/**
 * Selected SharePoint resources, folder templates and workspace provisioning (source UiEndpoints.SelectedResources and
 * UiEndpoints.WorkspaceProvisioning, docs/parity C03, D-P57 and D-P58).
 * AdminDirectoryGroupsM365UiController serves secondary archive activation using the same resource proof.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration/microsoft365')
export class SelectedResourcesUiController {
  @Get('resources')
  async workspace(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    try {
      const view = await selectedResourceWorkspace(actor);
      await stillSignedIn(request, actor);
      return { workspace: view.workspace, probeConfigured: view.probeConfigured };
    } catch (error) { throw refused(error); }
  }

  @Post('resources/save')
  @HttpCode(200)
  async save(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body), draftId = guid(b.draftId);
    return command(async () => {
      await administrator(actor);
      const revision = parseRevision(b.expectedRevision);
      const [siteUrl, siteId, driveId, rootFolderId, accessProfile] = [b.siteUrl, b.siteId, b.driveId, b.rootFolderId, b.accessProfile];
      if (b.reviewed !== true || revision === null || typeof siteUrl !== 'string' || typeof siteId !== 'string' || typeof driveId !== 'string'
        || typeof rootFolderId !== 'string' || typeof accessProfile !== 'string')
        throw new TenantRefusal('review.required', 'Review the exact resource draft and its current revision before saving.');
      return saveSelectedResource(actor, { draftId, expectedRevision: revision, siteUrl, siteId, driveId, rootFolderId, accessProfile });
    });
  }

  @Post('templates/save')
  @HttpCode(200)
  async saveTemplate(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body);
    return command(async () => {
      await administrator(actor);
      const version = nonNegative(b.expectedVersion);
      if (b.reviewed !== true || typeof b.purpose !== 'string' || typeof b.manifestJson !== 'string' || version === null)
        throw new TenantRefusal('review.required', 'Review the bounded folder manifest and current version before saving.');
      return saveFolderTemplate(actor, { purpose: b.purpose, manifestJson: b.manifestJson, expectedVersion: version });
    });
  }

  @Post('templates/approve')
  @HttpCode(200)
  async approve(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body), templateId = guid(b.templateId);
    return command(async () => {
      await administrator(actor);
      if (b.reviewed !== true) throw new TenantRefusal('review.required', 'Review the immutable folder template before approval.');
      return approveFolderTemplate(actor, templateId, typeof b.expectedDigest === 'string' ? b.expectedDigest : '');
    });
  }

  @Post('resources/verify')
  @HttpCode(200)
  async verify(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body), draftId = guid(b.draftId);
    return command(async () => {
      await administrator(actor);
      const revision = parseRevision(b.expectedRevision);
      if (b.reviewed !== true || revision === null)
        throw new TenantRefusal('review.required', 'Review the exact selected resource and draft revision before verification.');
      return verifySelectedResource(actor, draftId, revision);
    });
  }

  @Post('resources/activate')
  @HttpCode(200)
  async activate(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body), draftId = guid(b.draftId), templateId = guid(b.templateId);
    return command(async () => {
      await administrator(actor);
      const revision = parseRevision(b.expectedRevision);
      if (b.reviewed !== true || revision === null)
        throw new TenantRefusal('review.required', 'Review the verified resource and approved client template before activation.');
      return activateSelectedResource(actor, draftId, revision, templateId);
    });
  }

  @Get('workspaces')
  async workspaces(@Req() request: UiRequest, @Query('page') page: unknown, @Query('clientId') clientId: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    try {
      await administrator(actor);
      const parsed = page === undefined ? 0 : typeof page === 'string' && /^-?[0-9]{1,10}$/.test(page) ? Number(page) : Number.NaN;
      if (!Number.isSafeInteger(parsed)) throw new TenantRefusal('request.invalid', 'Use a bounded workspace page.');
      const view = await workspaceAdministration(actor, parsed, process.env, clientId === undefined ? undefined : guid(clientId));
      await stillSignedIn(request, actor);
      return view;
    } catch (error) { throw refused(error); }
  }

  // These are separate source operations. The endpoint selects the resource kind;
  // neither a query flag, a body field nor a differently scoped review token can change it.
  @Get('workspaces/clients/:id/review')
  reviewClient(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    return this.reviewWorkspace(request, id, reply, false);
  }

  @Get('workspaces/engagements/:id/review')
  reviewEngagement(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    return this.reviewWorkspace(request, id, reply, true);
  }

  private async reviewWorkspace(request: UiRequest, id: string, reply: UiReply, engagement: boolean) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), targetId = guid(id);
    try {
      const view = await reviewWorkspaceTarget(actor, targetId, engagement);
      await administrator(actor);
      await stillSignedIn(request, actor);
      return view;
    } catch (error) { throw refused(error); }
  }

  @Post('workspaces/clients/provision')
  @HttpCode(200)
  provisionClient(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    return this.provisionWorkspace(request, body, reply, false);
  }

  @Post('workspaces/engagements/provision')
  @HttpCode(200)
  provisionEngagement(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    return this.provisionWorkspace(request, body, reply, true);
  }

  private async provisionWorkspace(request: UiRequest, body: unknown, reply: UiReply, engagement: boolean) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body), targetId = guid(b.targetId);
    return command(async () => {
      await administrator(actor);
      if (Object.keys(b).some(key => !['targetId', 'reviewToken', 'reason', 'reviewed'].includes(key)))
        throw new TenantRefusal('request.invalid', 'Use only the exact reviewed workspace fields.');
      if (b.reviewed !== true || typeof b.reviewToken !== 'string' || typeof b.reason !== 'string')
        throw new TenantRefusal('review.required', 'Review the exact target, resource binding and templates and provide a reason before provisioning.');
      await stillSignedIn(request, actor);
      return provisionWorkspaceTarget(actor, { targetId, engagement, reviewToken: b.reviewToken, reason: b.reason });
    });
  }

  /** Dedicated client sites are off (D-P59): the panel reports that every client stays in the selected working site. */
  @Get('client-sites')
  async clientSites(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    try {
      const view = await clientSiteAdministration(actor);
      await stillSignedIn(request, actor);
      return view;
    } catch (error) { throw refused(error); }
  }
}
