import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import { decodePbcDraft, nativePbcDraftRequest, nativePbcDrafts, pbcId, saveNativePbcDraft } from './native-pbc-drafts.js';
import { workflowExperience } from '../../platform/feature-switches.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

async function respond<T>(request: Request, reply: Reply, id: string, query: Record<string, unknown>,
  work: (actor: StaffSessionActor, engagementId: string) => Promise<T>) {
  reply.header('cache-control', 'no-store');
  if (!workflowExperience()) throw new UiError(404, 'not.found');
  if (!request.staffActor?.staff) throw new UiError(403, 'scope.denied');
  if (Object.keys(query).length) throw new UiError(400, 'request.invalid');
  try {
    const result = await work(request.staffActor, pbcId(id));
    await staffStillSignedIn(request, request.staffActor);
    return result;
  } catch (error) {
    if (error instanceof BillingRefusal) throw new UiError(error.code === 'scope.denied' ? 403 : 409, error.code, error.message);
    throw error;
  }
}

/** Staff only. This is not the original create-and-send endpoint. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/pbc/drafts')
export class NativePbcDraftUiController {
  @Get()
  workspace(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, id, query, nativePbcDrafts);
  }

  @Get('requests/:requestId')
  receipt(@Req() request: Request, @Param('id') id: string, @Param('requestId') key: string,
    @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, id, query, (actor, engagementId) => nativePbcDraftRequest(actor, engagementId, pbcId(key)));
  }

  @Post()
  @HttpCode(200)
  save(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, id, query, async (actor, engagementId) => ({
      value: await saveNativePbcDraft(actor, engagementId, decodePbcDraft(body)),
    }));
  }
}
