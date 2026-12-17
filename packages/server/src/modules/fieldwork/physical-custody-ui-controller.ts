import { linkPhysicalProcedure } from './native-physical-link.js';
import { movePhysicalItem, physicalHistory, physicalItems, registerPhysicalItem } from './native-physical-custody.js';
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
@Controller('api/ui')
export class PhysicalCustodyUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }
  @Get('engagements/:id/fieldwork/physical')
  list(@Req() request: Request, @Param('id') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => physicalItems(request.staffActor, key, query));
  }

  @Get('engagements/:id/fieldwork/physical/:itemId')
  detail(@Req() request: Request, @Param('id') key: string, @Param('itemId') item: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => physicalHistory(request.staffActor, key, item, query));
  }

  @Post('engagements/:id/fieldwork/physical')
  @HttpCode(200)
  register(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await registerPhysicalItem(request.staffActor, key, body) }));
  }

  @Post('physical-items/:id/link')
  @HttpCode(200)
  link(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await linkPhysicalProcedure(request.staffActor, key, body) }));
  }

  @Post('physical-items/:id/move')
  @HttpCode(200)
  move(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await movePhysicalItem(request.staffActor, key, body) }));
  }
}
