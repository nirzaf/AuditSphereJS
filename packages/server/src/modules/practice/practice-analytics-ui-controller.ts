import { Controller, Get, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingRefusal } from './billing.js';
import { practiceAnalytics } from './practice-analytics.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

/** Source GET /ui/practice/analytics: scope.denied answers 403, any other refusal 400; the session is rechecked after the read. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class PracticeAnalyticsUiController {
  @Get('practice/analytics')
  async analytics(@Req() request: Request, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    reply.header('cache-control', 'no-store');
    try {
      const result = await practiceAnalytics(request.staffActor, query);
      await staffStillSignedIn(request, request.staffActor);
      return result;
    } catch (error) {
      if (error instanceof BillingRefusal) throw new UiError(error.code === 'scope.denied' ? 403 : 400, error.code, error.message);
      throw error;
    }
  }
}
