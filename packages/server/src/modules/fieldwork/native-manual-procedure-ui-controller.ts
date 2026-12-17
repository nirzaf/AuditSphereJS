import { listSupplementalProcedures, supplementalReceipt, supplementalAction } from './native-manual-procedures.js';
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
@Controller('api/ui/engagements/:id/native-manual-procedures')
export class NativeManualProcedureUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get()
  list(@Req() request: Request, @Param('id') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => listSupplementalProcedures(request.staffActor, key, query));
  }

  @Get('receipts/:requestId')
  receipt(@Req() request: Request, @Param('id') key: string, @Param('requestId') id: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => supplementalReceipt(request.staffActor, key, id, query));
  }

  @Post('definitions/preview')
  @HttpCode(200)
  definitionsPreview(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => supplementalAction(request.staffActor, key, body, false, true));
  }

  @Post('definitions')
  @HttpCode(200)
  definitions(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => supplementalAction(request.staffActor, key, body, false, false));
  }

  @Post('decisions/preview')
  @HttpCode(200)
  decisionsPreview(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => supplementalAction(request.staffActor, key, body, true, true));
  }

  @Post('decisions')
  @HttpCode(200)
  decisions(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => supplementalAction(request.staffActor, key, body, true, false));
  }
}
