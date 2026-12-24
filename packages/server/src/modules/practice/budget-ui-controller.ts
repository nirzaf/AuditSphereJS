import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import {
  executeBudgetApproval, executeBudgetPreparation, lookupBudgetApproval, lookupBudgetPreparation, previewBudgetApproval,
  previewBudgetPreparation,
} from './budget-workspaces.js';
import { approveEngagementBudget, saveEngagementBudget } from './engagement-budgets.js';
import { engagementPlanning } from './engagement-planning.js';
import { assignStaffing, engagementPartnerChoice, executeStaffingChange, lookupStaffingChange, previewStaffingChange, revokeStaffing } from './engagement-staffing.js';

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
 * Engagement planning and budgets (source UiEndpoints planning and budgets, UiEndpoints.BudgetPreparation and UiEndpoints.BudgetApproval,
 * docs/parity D-P50). The two plain routes answer the source's { id } or { code } shapes; the reviewed workspaces answer
 * the UI value envelope, and receipt lookups answer the lookup directly. Every response is uncached.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class BudgetUiController {
  /** Source GET /api/ui/engagements/{id}/planning: a refusal answers 403 with its code only. */
  @Get('engagements/:id/planning')
  async planning(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const actor = actorOf(request);
    try {
      const view = await engagementPlanning(actor, engagementId);
      await stillSignedIn(request, actor);
      return view;
    } catch (error) {
      throw error instanceof BillingRefusal ? new UiError(403, error.code) : error;
    }
  }

  @Post('engagements/:id/budgets')
  @HttpCode(200)
  async save(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return saveEngagementBudget(actorOf(request), guid(id), body);
  }

  @Post('engagements/:id/budgets/:budgetId/approve')
  @HttpCode(204)
  async approve(@Req() request: UiRequest, @Param('id') id: string, @Param('budgetId') budgetId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await approveEngagementBudget(actorOf(request), guid(id), guid(budgetId));
  }

  @Post('engagements/:id/budget-preparation/preview')
  @HttpCode(200)
  async preparationPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    return command(() => previewBudgetPreparation(actorOf(request), engagementId, body));
  }

  @Post('engagements/:id/budget-preparation')
  @HttpCode(200)
  async preparation(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    return command(() => executeBudgetPreparation(actorOf(request), engagementId, body));
  }

  @Get('engagements/:id/budget-preparation/receipts/:requestId')
  async preparationReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string,
    @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const reference = guid(requestId);
    if (typeof requestHash !== 'string') throw new UiError(400, 'request.invalid');
    const actor = actorOf(request);
    return read(request, actor, () => lookupBudgetPreparation(actor, engagementId, reference, requestHash));
  }

  @Post('engagements/:id/budget-approval/preview')
  @HttpCode(200)
  async approvalPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    return command(() => previewBudgetApproval(actorOf(request), engagementId, body));
  }

  @Post('engagements/:id/budget-approval')
  @HttpCode(200)
  async approval(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    return command(() => executeBudgetApproval(actorOf(request), engagementId, body));
  }

  @Get('engagements/:id/budget-approval/receipts/:requestId')
  async approvalReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string,
    @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const reference = guid(requestId);
    if (typeof requestHash !== 'string') throw new UiError(400, 'request.invalid');
    const actor = actorOf(request);
    return read(request, actor, () => lookupBudgetApproval(actor, engagementId, reference, requestHash));
  }

  /** docs/parity D-P5: whom the first Engagement Partner of an engagement without a team can be. POST staffing assigns them. */
  @Get('engagements/:id/partner')
  async partner(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), actor = actorOf(request);
    return read(request, actor, () => engagementPartnerChoice(actor, engagementId));
  }

  /** Source POST /api/ui/engagements/{id}/staffing: { id }, or { code } with 403 for scope.denied and 400 otherwise. */
  @Post('engagements/:id/staffing')
  @HttpCode(200)
  async staff(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    const value = (name: string) => input[Object.keys(input).find(k => k.toLowerCase() === name.toLowerCase()) ?? ''];
    if (value('reviewedClientSiteAccess') !== true) throw new UiError(400, 'staffing.review-required');
    try {
      return { id: await assignStaffing(actorOf(request), engagementId, value('userId'), value('level')) };
    } catch (error) {
      throw error instanceof BillingRefusal ? new UiError(error.code === 'scope.denied' ? 403 : 400, error.code) : error;
    }
  }

  /** Source POST /api/ui/engagements/{id}/staffing/{assignmentId}/revoke: 204, or 403 with the refusal code. */
  @Post('engagements/:id/staffing/:assignmentId/revoke')
  @HttpCode(204)
  async unstaff(@Req() request: UiRequest, @Param('id') id: string, @Param('assignmentId') assignmentId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id), assignment = guid(assignmentId);
    try {
      await revokeStaffing(actorOf(request), engagementId, assignment);
    } catch (error) {
      throw error instanceof BillingRefusal ? new UiError(403, error.code) : error;
    }
  }

  @Post('engagements/:id/staffing-change/preview')
  @HttpCode(200)
  async staffingPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    return command(() => previewStaffingChange(actorOf(request), engagementId, body));
  }

  @Post('engagements/:id/staffing-change')
  @HttpCode(200)
  async staffingChange(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    return command(() => executeStaffingChange(actorOf(request), engagementId, body));
  }

  @Get('engagements/:id/staffing-change/receipts/:requestId')
  async staffingReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string,
    @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const engagementId = guid(id);
    const reference = guid(requestId);
    if (typeof requestHash !== 'string') throw new UiError(400, 'request.invalid');
    const actor = actorOf(request);
    return read(request, actor, () => lookupStaffingChange(actor, engagementId, reference, requestHash));
  }
}
