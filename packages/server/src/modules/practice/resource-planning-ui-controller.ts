import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal, refusal } from './billing.js';
import { certificationReview, reviewCertification } from './resource-certification-reviews.js';
import {
  addStaffAvailability, addStaffCertification, resourcePlanningWorkspace, saveStaffProfile, setStaffAllocation, todayDay,
} from './resource-planning.js';
import { executePlanningCommand, lookupPlanningReceipt, previewPlanningCommand } from './resource-planning-commands.js';
import {
  allocationInput, availabilityInput, certificationInput, certificationReviewInput, planningCommandInput, queryWeeks, routeGuid,
  sourceDate, sourceDecimal, staffProfileInput,
} from './resource-planning-input.js';

/** The source routes declare {id:guid}; any other segment matches no route. */
const guid = (value: string) => {
  const id = routeGuid(value);
  if (id === null) throw new UiError(404, 'not.found');
  return id;
};

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };

const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};

/** Source UiEndpoints.StatusFor. */
const statusFor = (code: string) =>
  code === 'scope.denied' ? 403 : code === 'generation.stale' || code === 'revision.stale' || code === 'idempotency.conflict' ? 409 : 400;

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

/** Source UiEndpoints.Invalid: request.invalid with the route's own message. */
const invalidInput = (message: string) => refusal('request.invalid', message);

/**
 * Practice resource planning (source UiEndpoints.Resources): the capacity grid, direct planning edits, reviewed planning
 * commands with recoverable receipts, and independent certification review. Every command is a CSRF-checked POST
 * answered without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/practice/resources')
export class ResourcePlanningUiController {
  @Get()
  async workspace(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, async () => {
      // A malformed start reads from today, as the source does; a malformed week count refuses the request.
      const start = typeof query.start === 'string' ? sourceDate(query.start) : null;
      const weeks = queryWeeks(query.weeks);
      return resourcePlanningWorkspace(actor, start ?? todayDay(), weeks ?? 4);
    });
  }

  @Post('profiles')
  @HttpCode(200)
  async profile(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => {
      const input = staffProfileInput(body);
      const target = sourceDecimal(input.targetUtilizationPercent);
      if (target === null) throw invalidInput('Enter a target utilization percentage.');
      return saveStaffProfile(actor, { ...input, targetUtilizationPercent: target });
    });
  }

  @Post('certifications')
  @HttpCode(200)
  async certification(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => {
      const input = certificationInput(body);
      const expires = sourceDate(input.expiresOn);
      if (input.expiresOn !== null && input.expiresOn.trim() !== '' && expires === null) throw invalidInput('Enter the expiry as a date.');
      return addStaffCertification(actor, { userId: input.userId, name: input.name, issuer: null, expiresOn: expires });
    });
  }

  @Get('certifications/:certificationId/review')
  async certificationReview(@Req() request: UiRequest, @Param('certificationId') certificationId: string,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const id = guid(certificationId);
    const actor = actorOf(request);
    return read(request, actor, () => certificationReview(actor, id));
  }

  @Post('certifications/reviews')
  @HttpCode(200)
  async reviewCertification(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => {
      const input = certificationReviewInput(body);
      if (!input.reviewed || input.request === null)
        throw refusal('resource.review-invalid', 'Review the exact source and decision before publishing.');
      return reviewCertification(actor, input.request);
    });
  }

  @Post('availability')
  @HttpCode(200)
  async availability(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => {
      const input = availabilityInput(body);
      const start = sourceDate(input.startDate), end = sourceDate(input.endDate);
      if (start === null || end === null) throw invalidInput('Enter the unavailable dates.');
      return addStaffAvailability(actor, { userId: input.userId, startDate: start, endDate: end, kind: input.kind, minutesPerDay: input.minutesPerDay });
    });
  }

  @Post('allocations')
  @HttpCode(200)
  async allocation(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => {
      const input = allocationInput(body);
      const week = sourceDate(input.weekStart);
      if (week === null) throw invalidInput('Choose the allocation week.');
      return setStaffAllocation(actor, { ...input, weekStart: week });
    });
  }

  @Post('preview')
  @HttpCode(200)
  async preview(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => previewPlanningCommand(actor, planningCommandInput(body)));
  }

  @Post('commands')
  @HttpCode(200)
  async execute(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => executePlanningCommand(actor, planningCommandInput(body)));
  }

  @Get('receipts/:requestId')
  async receipt(@Req() request: UiRequest, @Param('requestId') requestId: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const id = guid(requestId);
    const actor = actorOf(request);
    return read(request, actor, () =>
      lookupPlanningReceipt(actor, id, typeof query.requestHash === 'string' ? query.requestHash : null));
  }
}
