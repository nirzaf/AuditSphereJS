import { Body, Controller, Get, Header, HttpCode, Inject, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { FirmSettingsService } from './firm-settings-service.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** The settings centre (docs/parity D-P80). The service checks who may read and approve. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/settings')
export class FirmSettingsController {
  constructor(@Inject(FirmSettingsService) private readonly settings: FirmSettingsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request, @Query('engagementId') engagementId?: unknown) {
    const value = await this.settings.read(request.staffActor, engagementId);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post('approvals')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async approve(@Req() request: Request, @Body() body: unknown) { return { value: await this.settings.approve(request.staffActor, body) }; }
}
