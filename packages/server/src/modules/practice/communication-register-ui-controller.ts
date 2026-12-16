import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import { communicationInput, communicationReceipt, communicationRegister, recordCommunication } from './communication-register.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The source routes declare {id:guid} and {requestId:guid}; any other segment matches no route. */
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

/** Source UiEndpoints.StatusFor, which answers a missing register receipt with 404. */
const statusFor = (code: string) =>
  code === 'scope.denied' ? 403 : code === 'idempotency.conflict' ? 409 : code === 'communication.receipt-not-found' ? 404 : 400;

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

/** Source binding of the optional int page: an Int32 with optional sign and surrounding white space; absent means page 0. */
function pageOf(value: unknown): number {
  if (value === undefined) return 0;
  const parsed = typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value) ? Number(value.trim()) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < -2147483648 || parsed > 2147483647)
    throw new UiError(400, 'request.invalid', 'Choose a valid register page.');
  return parsed;
}

/**
 * Engagement communication register (source UiEndpoints communication-register group): a page of internal notes, the
 * append-only record command and the author's receipt lookup. Recording contacts no one. Every command is a CSRF-checked
 * POST answered without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/communication-register')
export class CommunicationRegisterUiController {
  @Get()
  async register(@Req() request: UiRequest, @Param('id') id: string, @Query('page') page: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const actor = actorOf(request);
    const pageNumber = pageOf(page);
    return read(request, actor, () => communicationRegister(actor, engagementId, pageNumber));
  }

  @Post()
  @HttpCode(200)
  async record(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const actor = actorOf(request);
    return command(async () => recordCommunication(actor, engagementId, communicationInput(body)));
  }

  @Get('receipts/:requestId')
  async receipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const key = guid(requestId);
    const actor = actorOf(request);
    return read(request, actor, () => communicationReceipt(actor, engagementId, key));
  }
}
