import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import { decodeTimeDraft, decodeTimeEmpty, decodeTimeQuery, decodeTimeReturn, decodeTimeTask, NativeTimeInputError } from './native-time-input.js';
import { createNativeTimeTask, reviewNativeTime, saveNativeTime } from './native-time.js';
import { nativeTimeWorkspace } from './native-time-workspace.js';
import { decodeNativeTimeChange } from './native-time-change-input.js';
import { nativeTimeChangeHistory, nativeTimeChangeLookup } from './native-time-change-query.js';
import { changeNativeTime } from './native-time-change.js';
import { workflowExperience } from '../../platform/feature-switches.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

function entryId(value: string) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
}

function changeId(value: unknown) {
  if (typeof value !== 'string' || value === '00000000-0000-0000-0000-000000000000')
    throw new UiError(400, 'time.invalid');
  return entryId(value);
}

async function respond<T>(request: Request, reply: Reply, work: (actor: StaffSessionActor) => Promise<T>) {
  reply.header('cache-control', 'no-store');
  if (!workflowExperience()) throw new UiError(404, 'not.found');
  if (!request.staffActor?.staff) throw new UiError(403, 'scope.denied');
  try {
    const result = await work(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return result;
  } catch (error) {
    if (error instanceof NativeTimeInputError) throw new UiError(error.status, error.code, error.message);
    if (error instanceof BillingRefusal) throw new UiError(error.code === 'scope.denied' ? 403 : 400, error.code, error.message);
    throw error;
  }
}

/** This workspace is only for unpriced time on native engagement tasks. Daily
 * priced time and client-wide task creation have separate rules. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/practice/time')
export class NativeTimeUiController {
  @Get()
  workspace(@Req() request: Request, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, actor => nativeTimeWorkspace(actor, decodeTimeQuery(query)));
  }

  @Post('tasks')
  @HttpCode(200)
  createTask(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, async actor => ({ value: await createNativeTimeTask(actor, decodeTimeTask(body)) }));
  }

  @Post('entries')
  @HttpCode(200)
  save(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, async actor => ({ value: await saveNativeTime(actor, decodeTimeDraft(body)) }));
  }

  @Get('entries/:id/changes')
  history(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, actor => {
      if (Object.keys(query).some(k => k !== 'beforeReceiptId')) throw new UiError(400, 'request.invalid');
      const cursor = query.beforeReceiptId === undefined ? null : changeId(query.beforeReceiptId);
      return nativeTimeChangeHistory(actor, changeId(id), cursor);
    });
  }

  @Get('entries/:id/changes/requests/:requestId')
  changeRequest(@Req() request: Request, @Param('id') id: string, @Param('requestId') requestId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, actor => nativeTimeChangeLookup(actor, changeId(id), changeId(requestId)));
  }

  @Post('entries/:id/changes')
  @HttpCode(200)
  change(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, async actor => ({ value: await changeNativeTime(actor, changeId(id), decodeNativeTimeChange(body)) }));
  }

  @Post('entries/:id/submit')
  @HttpCode(200)
  submit(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, async actor => {
      decodeTimeEmpty(body);
      return { value: await reviewNativeTime(actor, entryId(id), 'SUBMITTED') };
    });
  }

  @Post('entries/:id/return')
  @HttpCode(200)
  returnForReview(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, async actor => ({ value: await reviewNativeTime(actor, entryId(id), 'RETURNED', decodeTimeReturn(body)) }));
  }

  @Post('entries/:id/approve')
  @HttpCode(200)
  approve(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, async actor => {
      decodeTimeEmpty(body);
      return { value: await reviewNativeTime(actor, entryId(id), 'APPROVED') };
    });
  }
}
