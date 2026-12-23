import { Body, Controller, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { PublicInterestService } from './public-interest.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };

/** The marker form on the quality partner's page (R23-D09). */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/quality-reviews/clients')
export class PublicInterestUiController {
  constructor(@Inject(PublicInterestService) private readonly markers: PublicInterestService) {}

  @Post(':id/public-interest')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async record(@Req() request: StaffRequest, @Param('id') clientId: string, @Body() body: unknown) {
    const actor = request.staffActor;
    if (!actor) throw new UiError(401, 'session.unavailable');
    const result = await this.markers.record(actor, clientId, body);
    await staffStillSignedIn(request, actor);
    return result;
  }
}
