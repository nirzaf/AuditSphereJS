import { Controller, Get, Header, Inject, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { FirmSetupService } from './firm-setup.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** What the firm still has to fill in, on the settings page (docs/parity D-P81). */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/settings/firm-setup')
export class FirmSetupController {
  constructor(@Inject(FirmSetupService) private readonly setup: FirmSetupService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request) {
    const value = await this.setup.read(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }
}
