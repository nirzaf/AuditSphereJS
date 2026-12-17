import { listManualResults, manualResultReceipt, manualResultAction } from './native-manual-result.js';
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
@Controller('api/ui/engagements/:id/native-manual-results')
export class NativeManualResultUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get()
  list(@Req() request: Request, @Param('id') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => listManualResults(request.staffActor, key, query));
  }

  @Get('receipts/:requestId')
  receipt(@Req() request: Request, @Param('id') key: string, @Param('requestId') id: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => manualResultReceipt(request.staffActor, key, id, query));
  }

  @Post('submit/preview')
  @HttpCode(200)
  submitPreview(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => manualResultAction(request.staffActor, key, body, false, true));
  }

  @Post('submit')
  @HttpCode(200)
  submit(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => manualResultAction(request.staffActor, key, body, false, false));
  }

  @Post('review/preview')
  @HttpCode(200)
  reviewPreview(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => manualResultAction(request.staffActor, key, body, true, true));
  }

  @Post('review')
  @HttpCode(200)
  review(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => manualResultAction(request.staffActor, key, body, true, false));
  }
}
