import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import { workflowQueue } from './workflow-queue.js';
import {
  cancelWorkflowTask, changeWorkflowTaskDueDate, completeWorkflowTask, confirmWorkflowTaskNotApplicable, createWorkflowTask, ensureWorkflowTaskScope,
  holdWorkflowTask, reopenWorkflowTask, setWorkflowTaskAssignee, workflowTaskActivity, workflowTaskAssignees,
  workflowTaskMappingOptions, workflowTaskWorkspace,
} from './workflow-tasks.js';
import { changeWorkflowEvidence, workflowEvidenceReceipt, workflowEvidenceWorkspace } from './workflow-task-evidence.js';
import { changeWorkflowDependency, workflowDependencyReceipt, workflowDependencyWorkspace } from './workflow-dependencies.js';
import {
  queryGuid, workflowDependencyChangeInput, workflowEvidenceChangeInput, workflowTaskActivityQuery, workflowTaskAssignmentInput, workflowTaskCompletionInput, workflowTaskCreateInput,
  workflowTaskDueDateInput, workflowTaskReasonInput,
} from './workflow-tasks-input.js';
import { workflowExperience } from '../../platform/feature-switches.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The source routes declare {engagementId:guid} and {taskId:guid}; any other segment matches no route. */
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

/** Source "WorkflowExperience:Enabled": with the experience off every workflow-task route answers 404 (D-P28). */
const enabled = () => {
  if (!workflowExperience()) throw new UiError(404, 'not.found');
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
 * Engagement workflow tasks (source UiEndpoints.WorkflowTasks): the task workspace, mapping and assignee options,
 * creation, assignment, completion, due dates, cancellation, hold and reopening, and the activity timeline. Every task
 * command first checks that the task is bound to the engagement in the route. Task dependencies are served (D-P48);
 * retained contextual materiality is evaluated live, not granted by the plan. Every command is a CSRF-checked POST answered
 * without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:engagementId/workflow/tasks')
export class WorkflowTasksUiController {
  @Get()
  async workspace(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement);
    const actor = actorOf(request);
    return read(request, actor, () => workflowTaskWorkspace(actor, engagementId, queryGuid(query.taskId)));
  }

  @Get('mapping-options')
  async mappingOptions(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement);
    const actor = actorOf(request);
    return read(request, actor, () => workflowTaskMappingOptions(actor, engagementId));
  }

  @Get('assignees')
  async assignees(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement);
    const actor = actorOf(request);
    return read(request, actor, () => workflowTaskAssignees(actor, engagementId));
  }

  @Get(':taskId/evidence')
  async evidence(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return read(request, actor, () => workflowEvidenceWorkspace(actor, engagementId, taskId));
  }

  @Get(':taskId/evidence/receipts/:key')
  async evidenceReceipt(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Param('key') key: string, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task), idempotencyKey = guid(key);
    const actor = actorOf(request);
    return read(request, actor, () => workflowEvidenceReceipt(actor, engagementId, taskId, idempotencyKey));
  }

  @Post(':taskId/evidence')
  @HttpCode(200)
  async changeEvidence(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(() => changeWorkflowEvidence(actor, engagementId, taskId, workflowEvidenceChangeInput(body)));
  }

  @Get(':taskId/dependencies')
  async dependencies(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return read(request, actor, () => workflowDependencyWorkspace(actor, engagementId, taskId));
  }

  @Get(':taskId/dependencies/receipts/:key')
  async dependencyReceipt(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Param('key') key: string, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task), idempotencyKey = guid(key);
    const actor = actorOf(request);
    return read(request, actor, () => workflowDependencyReceipt(actor, engagementId, taskId, idempotencyKey));
  }

  @Post(':taskId/dependencies')
  @HttpCode(200)
  async changeDependency(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(() => changeWorkflowDependency(actor, engagementId, taskId, workflowDependencyChangeInput(body)));
  }

  @Get(':taskId/activity')
  async activity(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return read(request, actor, () => workflowTaskActivity(actor, engagementId, taskId, workflowTaskActivityQuery(query)));
  }

  @Post()
  @HttpCode(200)
  async create(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement);
    const actor = actorOf(request);
    return command(() => createWorkflowTask(actor, engagementId, workflowTaskCreateInput(body)));
  }

  @Post(':taskId/assign')
  @HttpCode(200)
  async assign(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    return this.assignment(request, engagement, task, body, reply, false);
  }

  @Post(':taskId/reassign')
  @HttpCode(200)
  async reassign(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    return this.assignment(request, engagement, task, body, reply, true);
  }

  @Post(':taskId/complete')
  @HttpCode(200)
  async complete(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(async () => {
      const input = workflowTaskCompletionInput(body);
      await ensureWorkflowTaskScope(actor, engagementId, taskId);
      return completeWorkflowTask(actor, taskId, input.expectedRevision);
    });
  }

  @Post(':taskId/cancel')
  @HttpCode(200)
  async cancel(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(async () => {
      const input = workflowTaskReasonInput(body, 'Review the current task revision and enter a cancellation reason of 1 to 2000 characters.');
      await ensureWorkflowTaskScope(actor, engagementId, taskId);
      return cancelWorkflowTask(actor, taskId, input.reason, input.expectedRevision);
    });
  }

  @Post(':taskId/not-applicable')
  @HttpCode(200)
  async notApplicable(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(async () => {
      const input = workflowTaskReasonInput(body, 'Review the current task revision and say in 1 to 2000 characters why the task does not apply.');
      await ensureWorkflowTaskScope(actor, engagementId, taskId);
      return confirmWorkflowTaskNotApplicable(actor, taskId, input.reason, input.expectedRevision);
    });
  }

  @Post(':taskId/reopen')
  @HttpCode(200)
  async reopen(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(async () => {
      const input = workflowTaskReasonInput(body, 'Review the current task revision and enter a reopening reason of 1 to 2000 characters.');
      await ensureWorkflowTaskScope(actor, engagementId, taskId);
      return reopenWorkflowTask(actor, taskId, input.reason, input.expectedRevision);
    });
  }

  @Post(':taskId/suspend')
  @HttpCode(200)
  async suspend(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    return this.hold(request, engagement, task, body, reply, true);
  }

  @Post(':taskId/resume')
  @HttpCode(200)
  async resume(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    return this.hold(request, engagement, task, body, reply, false);
  }

  @Post(':taskId/due-date')
  @HttpCode(200)
  async dueDate(@Req() request: UiRequest, @Param('engagementId') engagement: string, @Param('taskId') task: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(async () => {
      const input = workflowTaskDueDateInput(body);
      await ensureWorkflowTaskScope(actor, engagementId, taskId);
      return changeWorkflowTaskDueDate(actor, taskId, input.dueDate, input.expectedRevision);
    });
  }

  private assignment(request: UiRequest, engagement: string, task: string, body: unknown, reply: UiReply, reassign: boolean) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(async () => {
      const input = workflowTaskAssignmentInput(body);
      await ensureWorkflowTaskScope(actor, engagementId, taskId);
      return setWorkflowTaskAssignee(actor, taskId, input.assigneeUserId, reassign, input.expectedRevision);
    });
  }

  private hold(request: UiRequest, engagement: string, task: string, body: unknown, reply: UiReply, hold: boolean) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(engagement), taskId = guid(task);
    const actor = actorOf(request);
    return command(async () => {
      const input = workflowTaskReasonInput(body, 'Review the current task revision and enter a reason of 1 to 2000 characters.');
      await ensureWorkflowTaskScope(actor, engagementId, taskId);
      return holdWorkflowTask(actor, taskId, hold, input.reason, input.expectedRevision);
    });
  }
}

/** Bounded native rows only. Never unlock the legacy workspace or its summary by implication. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/work')
export class WorkflowTaskQueueUiController {
  @Get('tasks')
  async tasks(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => workflowQueue(actor, query));
  }
}
