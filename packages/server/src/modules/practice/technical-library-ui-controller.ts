import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import { createLibraryEntry, draftLibraryVersion, libraryCatalogue, openLibraryEntry, publishLibraryVersion, searchLibrary } from './technical-library.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The source routes declare {id:guid}; any other segment matches no route. */
const guid = (value: string) => {
  if (!GUID.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
};

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };

const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};

/** Source UiEndpoints.StatusFor, which answers a duplicate library code as a conflict. */
const statusFor = (code: string) =>
  code === 'scope.denied' ? 403
    : code === 'generation.stale' || code === 'revision.stale' || code === 'idempotency.conflict' || code === 'library.duplicate-code' ? 409 : 400;

const refused = (error: unknown) =>
  error instanceof BillingRefusal ? new UiError(statusFor(error.code), error.code, error.message) : error;

async function command<T>(work: () => Promise<T>): Promise<{ value: T }> {
  try {
    return { value: await work() };
  } catch (error) {
    throw refused(error);
  }
}

async function read<T>(request: UiRequest, actor: StaffSessionActor, work: () => Promise<T>): Promise<T> {
  try {
    const view = await work();
    await stillSignedIn(request, actor);
    return view;
  } catch (error) {
    throw refused(error);
  }
}

/** Source binding of an optional int query value: an Int32 with optional sign and surrounding white space. */
function optionalInt(value: unknown): number | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^\s*[+-]?\d+\s*$/.test(value)) throw new UiError(400, 'request.invalid', 'Choose a valid version.');
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < -2147483648 || parsed > 2147483647) throw new UiError(400, 'request.invalid', 'Choose a valid version.');
  return parsed;
}

/** Source TryDate: an exact yyyy-MM-dd calendar date. */
function effectiveDate(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value >= '0001-01-01') return value;
  }
  throw new UiError(400, 'request.invalid', 'Choose an effective date.');
}

const fields = (body: unknown): Record<string, unknown> => body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};

/**
 * Technical library (source UiEndpoints.PracticeInsights library routes): the catalogue, search, an entry at a version,
 * and the create, draft version and publish commands. Every command is a CSRF-checked POST answered without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/library')
export class TechnicalLibraryUiController {
  @Get()
  async catalogue(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => libraryCatalogue(actor));
  }

  @Get('search')
  async search(@Req() request: UiRequest, @Query('term') term: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    if (typeof term !== 'string') throw new UiError(400, 'request.invalid', 'Enter a search term.');
    return read(request, actor, () => searchLibrary(actor, term));
  }

  @Get(':id')
  async open(@Req() request: UiRequest, @Param('id') id: string, @Query('v') v: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const documentId = guid(id);
    const actor = actorOf(request);
    const version = optionalInt(v);
    return read(request, actor, () => openLibraryEntry(actor, documentId, version));
  }

  @Post()
  @HttpCode(200)
  async create(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const input = fields(body);
    return command(() => createLibraryEntry(actor, {
      code: input.code, title: input.title, category: input.category, audience: input.audience, body: input.body, sourceReference: input.sourceReference,
    }));
  }

  @Post(':id/versions')
  @HttpCode(200)
  async draft(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const documentId = guid(id);
    const actor = actorOf(request);
    const input = fields(body);
    const effective = effectiveDate(input.effectiveFrom);
    return command(() => draftLibraryVersion(actor, documentId, { body: input.body, sourceReference: input.sourceReference }, effective));
  }

  @Post('versions/:versionId/publish')
  @HttpCode(200)
  async publish(@Req() request: UiRequest, @Param('versionId') versionId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const id = guid(versionId);
    const actor = actorOf(request);
    return command(() => publishLibraryVersion(actor, id));
  }
}
