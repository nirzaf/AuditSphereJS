import { Body, Controller, Get, HttpCode, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { ArchiveLibraryService } from './archive-library.js';
import { TenantRefusal } from './tenant-administration.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};
const invalid = () => new UiError(400, 'request.invalid', 'The request is invalid.');
const text = (value: unknown): string => { if (typeof value !== 'string' || value.length > 2048) throw invalid(); return value; };
async function answer<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) {
    if (!(error instanceof TenantRefusal)) throw error;
    throw new UiError(error.code === 'scope.denied' ? 403 : error.code === 'revision.stale' ? 409 : 400, error.code, error.message);
  }
}
const reviewed = (body: unknown, keys: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'reviewed' && !keys.includes(key))) throw invalid();
  if ((body as Record<string, unknown>).reviewed !== true) throw new UiError(400, 'review.required', 'Look at the library first and confirm it.');
  return body as Record<string, unknown>;
};

/** The library for the second SharePoint archive: enter it and check it (D-P119). Administrators only. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration/microsoft365/archive-library')
export class ArchiveLibraryUiController {
  constructor(private readonly archive: ArchiveLibraryService) {}

  @Get()
  async view(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const view = await answer(() => this.archive.view(actor));
    await staffStillSignedIn(request, actor);
    return view;
  }

  @Post('save')
  @HttpCode(200)
  async save(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), b = reviewed(body, ['expectedRevision', 'siteUrl', 'siteId', 'driveId', 'rootFolderId']);
    if (typeof b.expectedRevision !== 'string' || !/^[0-9]{1,18}$/.test(b.expectedRevision)) throw invalid();
    const input = { expectedRevision: BigInt(b.expectedRevision), siteUrl: text(b.siteUrl), siteId: text(b.siteId), driveId: text(b.driveId), rootFolderId: text(b.rootFolderId) };
    return { value: await answer(() => this.archive.save(actor, input)) };
  }

  @Post('check')
  @HttpCode(200)
  async check(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request), { libraryId } = reviewed(body, ['libraryId']);
    if (typeof libraryId !== 'string' || !GUID.test(libraryId)) throw invalid();
    return { value: await answer(() => this.archive.check(actor, libraryId.toLowerCase())) };
  }
}
