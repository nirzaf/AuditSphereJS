import { Body, Controller, Get, HttpCode, Inject, Optional, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY, nativePbcSimulationPolicyId, type NativePbcVerifiedTransferTestPolicy } from './native-verified-pbc-transfer.js';
import { BillingRefusal } from './billing.js';
import { createDeferredPlanDraft, engagementPlanReceipt, executeEngagementPlan, previewDeferredPlanPack } from './workflow-plan-execution.js';
import { previewEngagementWorkflowPlan } from './workflow-plan-preview.js';
import {
  archiveWorkflowTemplate, createWorkflowTemplateDraft, engagementWorkflowTemplates, listWorkflowTemplates, publishWorkflowTemplate, reviewWorkflowTemplate,
  updateWorkflowTemplateDraft, workflowTemplateRevision,
} from './workflow-templates.js';
import { workflowTemplateArchiveInput, workflowTemplateDecisionInput, workflowTemplateDraftInput } from './workflow-templates-input.js';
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

/**
 * Source "WorkflowExperience:Enabled" (off by default): with the experience off every template route answers 404.
 * Here it is on unless the operator sets WORKFLOW_EXPERIENCE_ENABLED=false (docs/parity D-P28 and D-P86).
 */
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
 * Practice workflow templates (source UiEndpoints.WorkflowTasks MapWorkflowTemplateEndpoints): the firm catalog, a
 * revision with its steps, and the draft, edit, review, publish and archive commands. Every command is a CSRF-checked
 * POST answered without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/practice/workflow-templates')
export class WorkflowTemplatesUiController {
  @Get()
  async list(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => listWorkflowTemplates(actor));
  }

  @Get(':templateId/revisions/:revisionId')
  async revision(@Req() request: UiRequest, @Param('templateId') templateId: string, @Param('revisionId') revisionId: string,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const template = guid(templateId), revision = guid(revisionId);
    const actor = actorOf(request);
    return read(request, actor, () => workflowTemplateRevision(actor, template, revision));
  }

  @Post('drafts')
  @HttpCode(200)
  async createDraft(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => createWorkflowTemplateDraft(actor, workflowTemplateDraftInput(body)));
  }

  @Post(':templateId/revisions/:revisionId/edit')
  @HttpCode(200)
  async editDraft(@Req() request: UiRequest, @Param('templateId') templateId: string, @Param('revisionId') revisionId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const template = guid(templateId), revision = guid(revisionId);
    const actor = actorOf(request);
    return command(() => updateWorkflowTemplateDraft(actor, template, revision, { ...workflowTemplateDraftInput(body), templateId: template }));
  }

  @Post(':templateId/revisions/:revisionId/review')
  @HttpCode(200)
  async review(@Req() request: UiRequest, @Param('templateId') templateId: string, @Param('revisionId') revisionId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const template = guid(templateId), revision = guid(revisionId);
    const actor = actorOf(request);
    return command(() => {
      const input = workflowTemplateDecisionInput(body);
      return reviewWorkflowTemplate(actor, template, revision, input.expectedRevision, input.rationale);
    });
  }

  @Post(':templateId/revisions/:revisionId/publish')
  @HttpCode(200)
  async publish(@Req() request: UiRequest, @Param('templateId') templateId: string, @Param('revisionId') revisionId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const template = guid(templateId), revision = guid(revisionId);
    const actor = actorOf(request);
    return command(() => {
      const input = workflowTemplateDecisionInput(body);
      return publishWorkflowTemplate(actor, template, revision, input.expectedRevision, input.rationale);
    });
  }

  @Post(':templateId/archive')
  @HttpCode(200)
  async archive(@Req() request: UiRequest, @Param('templateId') templateId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const template = guid(templateId);
    const actor = actorOf(request);
    return command(() => archiveWorkflowTemplate(actor, template, workflowTemplateArchiveInput(body).rationale));
  }
}

/** Engagement plans and reviewed, non-delivery drafts. Firm template administration remains separately scoped. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:engagementId/task-plan')
export class EngagementWorkflowPlanUiController {
  constructor(@Optional() @Inject(NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY)
    private readonly simulationPolicy?: NativePbcVerifiedTransferTestPolicy) {}
  private simulationPolicyId() {
    return nativePbcSimulationPolicyId(this.simulationPolicy);
  }

  @Post('preview')
  @HttpCode(200)
  async preview(@Req() request: UiRequest, @Param('engagementId') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), actor = actorOf(request);
    const value = await read(request, actor, () => previewEngagementWorkflowPlan(actor, engagementId, body, this.simulationPolicyId()));
    return { value };
  }

  @Post('execute')
  @HttpCode(200)
  async execute(@Req() request: UiRequest, @Param('engagementId') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), actor = actorOf(request);
    return command(() => executeEngagementPlan(actor, engagementId, body, this.simulationPolicyId()));
  }

  @Post('pbc-pack/preview')
  @HttpCode(200)
  async draftPack(@Req() request: UiRequest, @Param('engagementId') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), actor = actorOf(request);
    const value = await read(request, actor, () => previewDeferredPlanPack(actor, engagementId, body));
    return { value };
  }

  @Post('pbc-drafts')
  @HttpCode(200)
  async draftRequests(@Req() request: UiRequest, @Param('engagementId') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), actor = actorOf(request);
    return command(() => createDeferredPlanDraft(actor, engagementId, body));
  }

  @Get('receipts/:idempotencyKey')
  async receipt(@Req() request: UiRequest, @Param('engagementId') id: string, @Param('idempotencyKey') key: string,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), actor = actorOf(request);
    return read(request, actor, () => engagementPlanReceipt(actor, engagementId, guid(key)));
  }

  @Get('templates')
  async templates(@Req() request: UiRequest, @Param('engagementId') id: string,
    @Res({ passthrough: true }) reply: UiReply) {
    enabled();
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), actor = actorOf(request);
    return read(request, actor, () => engagementWorkflowTemplates(actor, engagementId));
  }
}
