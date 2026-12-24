import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { OverdueFeeService } from './overdue-fees.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };

/** Fees a client still owes for earlier work, and the Engagement Partner's assessment of them (R23-D01). */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/overdue-fees')
export class OverdueFeesUiController {
  constructor(@Inject(OverdueFeeService) private readonly fees: OverdueFeeService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    return this.answer(request, actor => this.fees.view(actor, engagementId));
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  record(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    return this.answer(request, actor => this.fees.record(actor, engagementId, body));
  }

  private async answer<T>(request: StaffRequest, work: (actor: StaffSessionActor) => Promise<T>) {
    const actor = request.staffActor;
    if (!actor) throw new UiError(401, 'session.unavailable');
    const result = await work(actor);
    await staffStillSignedIn(request, actor);
    return result;
  }
}
