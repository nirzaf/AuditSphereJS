import { Controller, Get, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { readPracticeForecast } from './native-practice-forecast.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativePracticeForecastUiController {
  @Get('practice/forecasts')
  async forecast(@Req() request: Request, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    reply.header('cache-control', 'no-store');
    const result = await readPracticeForecast(request.staffActor, query);
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }
}
