import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { PortalTermsService } from './portal-terms.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** The client portal terms, on the Commercial settings page (docs/parity D-P85). The service checks the Partner. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/commercial-settings/portal-terms')
export class PortalTermsController {
  constructor(@Inject(PortalTermsService) private readonly terms: PortalTermsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request) {
    const value = await this.terms.read(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async approve(@Req() request: Request, @Body() body: unknown) { return { value: await this.terms.approve(request.staffActor, body) }; }
}
