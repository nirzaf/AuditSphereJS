import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { StaffGradeService } from './staff-grades.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** Staff grades, on the Users & Access page (docs/parity D-P82). The service checks the administrator. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration/staff-grades')
export class StaffGradesUiController {
  constructor(@Inject(StaffGradeService) private readonly grades: StaffGradeService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request) {
    const value = await this.grades.read(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post()
  @HttpCode(200)
  async record(@Req() request: Request, @Body() body: unknown) { return { value: await this.grades.record(request.staffActor, body) }; }
}
