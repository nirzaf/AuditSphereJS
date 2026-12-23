import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { ServiceIndependenceService } from './service-independence.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };

/** The other services of an audit client, and the Engagement Partner's independence decision (R23-D03). */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/service-independence')
export class ServiceIndependenceUiController {
  constructor(@Inject(ServiceIndependenceService) private readonly independence: ServiceIndependenceService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    return this.answer(request, actor => this.independence.view(actor, engagementId));
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  record(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    return this.answer(request, actor => this.independence.record(actor, engagementId, body));
  }

  private async answer<T>(request: StaffRequest, work: (actor: StaffSessionActor) => Promise<T>) {
    const actor = request.staffActor;
    if (!actor) throw new UiError(401, 'session.unavailable');
    const result = await work(actor);
    await staffStillSignedIn(request, actor);
    return result;
  }
}
