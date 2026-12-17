import { goingConcernState, goingConcernLookup, goingConcernAction } from './native-going-concern.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/completion/going-concern-assessments')
export class NativeGoingConcernUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get('state')
  list(@Req() request: Request, @Param('id') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => goingConcernState(request.staffActor, key, query));
  }

  @Get('receipts/:requestId')
  receipt(@Req() request: Request, @Param('id') key: string, @Param('requestId') id: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => goingConcernLookup(request.staffActor, key, id, query));
  }

  @Post('prepare/preview')
  @HttpCode(200)
  submitPreview(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => goingConcernAction(request.staffActor, key, body, null, true));
  }

  @Post('prepare')
  @HttpCode(200)
  submit(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => goingConcernAction(request.staffActor, key, body, null, false));
  }

  @Post(':assessmentId/review/preview')
  @HttpCode(200)
  reviewPreview(@Req() request: Request, @Param('id') key: string, @Param('assessmentId') assessmentId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => goingConcernAction(request.staffActor, key, body, assessmentId, true));
  }

  @Post(':assessmentId/review')
  @HttpCode(200)
  review(@Req() request: Request, @Param('id') key: string, @Param('assessmentId') assessmentId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => goingConcernAction(request.staffActor, key, body, assessmentId, false));
  }
}
