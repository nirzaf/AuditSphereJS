import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal, refusal } from './billing.js';
import {
  listWorkflowReminderRules, publishWorkflowReminderRule, resumeWorkflowReminderRule, reviewWorkflowReminderRule,
  saveWorkflowReminderRuleDraft, suspendWorkflowReminderRule, workflowReminderRuleHistory, workflowReminderRuleReceipt,
  workflowReminderRuleRevision,
} from './workflow-reminder-rules.js';
import {
  queryGuid, queryInstant, queryInt, workflowReminderRuleDecisionInput, workflowReminderRuleDraftInput,
  workflowReminderRuleStateInput,
} from './workflow-reminder-rules-input.js';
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

/** Source "WorkflowExperience:Enabled": with the experience off every reminder-rule route answers 404 (D-P28). */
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

const validPageSize = (pageSize: number | null) => pageSize === null || (pageSize >= 1 && pageSize <= 100);

/**
 * Practice workflow reminder rules (source UiEndpoints.WorkflowReminderRules): the firm catalog, a revision, the draft
 * and its receipt, independent review, publication, suspension and history. The execution log is not served yet,
 * because reminder execution is not ported (D-P29). Every command is a CSRF-checked POST answered without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/practice/reminder-rules')
export class WorkflowReminderRulesUiController {
  @Get()
  async list(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, async () => {
      const afterCreatedAt = queryInstant(query.afterCreatedAt), afterRuleId = queryGuid(query.afterRuleId);
      const pageSize = queryInt(query.pageSize);
      if ((afterCreatedAt === null) !== (afterRuleId === null) || !validPageSize(pageSize))
        throw refusal('request.invalid', 'Provide the complete rule cursor and a page size from 1 to 100.');
      const cursor = afterCreatedAt !== null && afterRuleId !== null ? { createdAt: afterCreatedAt, ruleId: afterRuleId } : null;
      return listWorkflowReminderRules(actor, cursor, pageSize ?? 25);
    });
  }

  @Get(':ruleId/revisions/:revisionId')
  async revision(@Req() request: UiRequest, @Param('ruleId') ruleId: string, @Param('revisionId') revisionId: string,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const rule = guid(ruleId), revision = guid(revisionId);
    const actor = actorOf(request);
    return read(request, actor, () => workflowReminderRuleRevision(actor, rule, revision));
  }

  @Post('drafts')
  @HttpCode(200)
  async saveDraft(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => saveWorkflowReminderRuleDraft(actor, workflowReminderRuleDraftInput(body)));
  }

  @Get('drafts/:requestKey/receipt')
  async receipt(@Req() request: UiRequest, @Param('requestKey') requestKey: string, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const key = guid(requestKey);
    const actor = actorOf(request);
    return read(request, actor, () => workflowReminderRuleReceipt(actor, key));
  }

  @Post(':ruleId/revisions/:revisionId/review')
  @HttpCode(200)
  async review(@Req() request: UiRequest, @Param('ruleId') ruleId: string, @Param('revisionId') revisionId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const rule = guid(ruleId), revision = guid(revisionId);
    const actor = actorOf(request);
    return command(() => reviewWorkflowReminderRule(actor, rule, revision, workflowReminderRuleDecisionInput(body)));
  }

  @Post(':ruleId/revisions/:revisionId/publish')
  @HttpCode(200)
  async publish(@Req() request: UiRequest, @Param('ruleId') ruleId: string, @Param('revisionId') revisionId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const rule = guid(ruleId), revision = guid(revisionId);
    const actor = actorOf(request);
    return command(() => publishWorkflowReminderRule(actor, rule, revision, workflowReminderRuleDecisionInput(body)));
  }

  @Post(':ruleId/suspend')
  @HttpCode(200)
  async suspend(@Req() request: UiRequest, @Param('ruleId') ruleId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const rule = guid(ruleId);
    const actor = actorOf(request);
    return command(() => suspendWorkflowReminderRule(actor, rule, workflowReminderRuleStateInput(body)));
  }

  @Post(':ruleId/resume')
  @HttpCode(200)
  async resume(@Req() request: UiRequest, @Param('ruleId') ruleId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const rule = guid(ruleId);
    const actor = actorOf(request);
    return command(() => resumeWorkflowReminderRule(actor, rule, workflowReminderRuleStateInput(body)));
  }

  @Get(':ruleId/history')
  async history(@Req() request: UiRequest, @Param('ruleId') ruleId: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const rule = guid(ruleId);
    const actor = actorOf(request);
    return read(request, actor, async () => {
      const afterId = queryGuid(query.afterId), pageSize = queryInt(query.pageSize);
      if (!validPageSize(pageSize)) throw refusal('request.invalid', 'Page size must be from 1 to 100.');
      return workflowReminderRuleHistory(actor, rule, afterId, pageSize ?? 25);
    });
  }
}
