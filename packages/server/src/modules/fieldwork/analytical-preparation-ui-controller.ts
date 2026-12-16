import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { analyticalContext, analyticalLookup, analyticalState, prepareAnalytical } from './analytical-preparation.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/analytical-preparation')
export class AnalyticalPreparationUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get()
  context(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => analyticalContext(request.staffActor, id));
  }

  @Get('state')
  state(@Req() request: Request, @Param('id') id: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => analyticalState(request.staffActor, id, query));
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await prepareAnalytical(request.staffActor, id, body, false) }));
  }

  @Post()
  @HttpCode(200)
  prepare(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await prepareAnalytical(request.staffActor, id, body, true) }));
  }

  @Get('receipts/:requestId')
  lookup(@Req() request: Request, @Param('id') id: string, @Param('requestId') requestId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => analyticalLookup(request.staffActor, id, requestId, query));
  }
}
