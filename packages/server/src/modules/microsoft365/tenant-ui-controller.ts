import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { consentRedirect, tenantConsentConfig } from '../../platform/tenant-consent-config.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { beginConsent, verifyCapabilities } from './tenant-consent.js';
import {
  TenantRefusal, currentAdministrator, lookupSetupReceipt, parseRevision, prepareTenant, previewSetup, saveSetup, tenantWorkspace,
  type SetupEdit,
} from './tenant-administration.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
async function read<T>(request: UiRequest, actor: StaffSessionActor, work: () => Promise<T>): Promise<T> {
  try {
    const view = await work();
    await stillSignedIn(request, actor);
    return view;
  } catch (error) { throw refused(error); }
}

const fields = (body: unknown): Record<string, unknown> => body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
const optionalText = (value: unknown) => typeof value === 'string' ? value : null;

/** The setup edit as the UI sends it; anything unbindable is left for the exact review check to refuse. */
function setupEdit(body: unknown): SetupEdit {
  const b = fields(body), f = fields(b.fields);
  if (f.tenantDisplayName !== undefined && f.tenantDisplayName !== null && typeof f.tenantDisplayName !== 'string')
    throw new UiError(400, 'request.invalid', 'A valid setup review is required.');
  return {
    requestId: text(b.requestId), draftId: text(b.draftId), expectedRevision: text(b.expectedRevision), reviewed: b.reviewed === true,
    requestHash: optionalText(b.requestHash), reviewBasis: optionalText(b.reviewBasis),
    fields: { tenantDisplayName: typeof f.tenantDisplayName === 'string' ? f.tenantDisplayName : null, mailState: text(f.mailState), recordsState: text(f.recordsState) },
  };
}

/**
 * Microsoft 365 tenant administration (source UiEndpoints.Administration Microsoft 365 routes, docs/parity C03 and
 * D-P56): the workspace, preparing the configured tenant's connection, starting administrator consent, recording a
 * capability check, and the reviewed local setup labels.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration/microsoft365')
export class TenantAdministrationUiController {
  @Get()
  async workspace(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => tenantWorkspace(actor));
  }

  @Post('prepare')
  @HttpCode(200)
  async prepare(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body);
    return command(async () => {
      if (!(await currentAdministrator(actor))) throw new TenantRefusal('scope.denied', 'Initial installation setup is not available to this identity.');
      const revision = parseRevision(b.expectedRevision);
      if (typeof b.draftId !== 'string' || !GUID.test(b.draftId) || revision === null)
        throw new UiError(400, 'request.invalid', 'A reviewed setup revision is required.');
      return prepareTenant(actor, { draftId: b.draftId.toLowerCase(), expectedRevision: revision, reviewed: b.reviewed === true });
    });
  }

  /** Source POST /administration/microsoft365/connect: a reviewed request starts consent at Microsoft's fixed endpoint. */
  @Post('connect')
  @HttpCode(200)
  async connect(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = fields(body);
    return command(async () => {
      if (!(await currentAdministrator(actor))) throw new TenantRefusal('scope.denied', 'Access denied.');
      const config = tenantConsentConfig();
      if (b.reviewed !== true || !config)
        throw new TenantRefusal('gate.blocked', 'Review the requested permissions and configure the deployment-owned consent callback first.');
      const begun = await beginConsent(actor, typeof b.draftId === 'string' ? b.draftId : '', config);
      return { redirect: consentRedirect(config, begun.state) };
    });
  }

  /** Source POST /administration/microsoft365/verify. */
  @Post('verify')
  @HttpCode(200)
  async verify(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => verifyCapabilities(actor));
  }

  @Post('setup/preview')
  @HttpCode(200)
  async preview(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => previewSetup(actor, setupEdit(body)));
  }

  @Post('setup/commands')
  @HttpCode(200)
  async save(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => saveSetup(actor, setupEdit(body)));
  }

  @Get('setup/receipts/:requestId')
  async receipt(@Req() request: UiRequest, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => lookupSetupReceipt(actor, requestId, typeof requestHash === 'string' ? requestHash : ''));
  }
}
