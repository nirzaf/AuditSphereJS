import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { commandEvent, eventReceipt, eventState, listEvents } from './subsequent-events.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/completion/subsequent-events')
export class SubsequentEventsUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get()
  list(@Req() request: Request, @Param('id') id: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => listEvents(request.staffActor, id, query));
  }

  @Get('state')
  state(@Req() request: Request, @Param('id') id: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => eventState(request.staffActor, id, query));
  }

  @Get('receipts/:requestId')
  receipt(@Req() request: Request, @Param('id') id: string, @Param('requestId') key: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => eventReceipt(request.staffActor, id, key, query));
  }

  @Post('prepare')
  @HttpCode(200)
  prepare(@Req() request: Request, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({
      value: await commandEvent(request.staffActor, id, null, body, true),
    }));
  }

  @Post('prepare/preview')
  @HttpCode(200)
  preparePreview(@Req() request: Request, @Param('id') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({
      value: await commandEvent(request.staffActor, id, null, body, false),
    }));
  }

  @Post(':eventId/review')
  @HttpCode(200)
  review(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({
      value: await commandEvent(request.staffActor, id, eventId, body, true),
    }));
  }

  @Post(':eventId/review/preview')
  @HttpCode(200)
  reviewPreview(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({
      value: await commandEvent(request.staffActor, id, eventId, body, false),
    }));
  }
}
