import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import {
  deadlineCalendar, engagementDeadlineReminders, engagementMilestones, previewMilestones, saveMilestones,
} from './statutory-milestones.js';
import { deadlineQuery, milestoneInput } from './statutory-milestones-input.js';
import { workflowExperience } from '../../platform/feature-switches.js';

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

/** Source "WorkflowExperience:Enabled" on the calendar and reminder reads: off, they answer scope.denied. */
const requireWorkflow = () => {
  if (!workflowExperience())
    throw new UiError(403, 'scope.denied', 'Workflow task experience is not enabled on this server.');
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

/**
 * Statutory milestones and deadlines (source UiEndpoints.AuditPlan milestones, UiEndpoints.Portfolio deadlines and
 * UiEndpoints.WorkflowTasks deadline reminders, docs/parity D-P47). The milestone read answers a JSON null body when no
 * plan was recorded. Every command is a CSRF-checked POST answered without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class StatutoryMilestonesUiController {
  @Get('engagements/:id/milestones')
  async milestones(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const actor = actorOf(request);
    const plan = await read(request, actor, () => engagementMilestones(actor, engagementId));
    if (plan !== null) return plan;
    reply.header('content-type', 'application/json; charset=utf-8');
    return 'null';
  }

  @Post('engagements/:id/milestones/calculate')
  @HttpCode(200)
  async calculate(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const actor = actorOf(request);
    return command(() => previewMilestones(actor, engagementId, milestoneInput(body)));
  }

  @Post('engagements/:id/milestones')
  @HttpCode(200)
  async save(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const actor = actorOf(request);
    return command(() => saveMilestones(actor, engagementId, milestoneInput(body)));
  }

  @Get('engagements/:id/deadline-reminders')
  async reminders(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const actor = actorOf(request);
    requireWorkflow();
    return read(request, actor, () => engagementDeadlineReminders(actor, engagementId));
  }

  @Get('portfolio/deadlines')
  async deadlines(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    requireWorkflow();
    return read(request, actor, () => deadlineCalendar(actor, deadlineQuery(query)));
  }
}
