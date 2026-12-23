import { Controller, Get, Header, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { qualityReviewList } from './eqr-applicability.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };

/** The quality partner's firm-wide workspace (R23-D09). Each engagement's decision uses the completion routes. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/quality-reviews')
export class QualityReviewsUiController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: StaffRequest, @Query('page') page?: string) {
    const actor = request.staffActor;
    if (!actor) throw new UiError(401, 'session.unavailable');
    const result = await qualityReviewList(actor, page);
    await staffStillSignedIn(request, actor);
    return result;
  }
}
