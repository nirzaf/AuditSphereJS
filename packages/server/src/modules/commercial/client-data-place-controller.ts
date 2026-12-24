import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { ClientDataPlaceService } from './client-data-place.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** Where client data is kept, on the Commercial settings page (docs/parity D-P74). The service checks the Partner. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/commercial-settings/data-place')
export class ClientDataPlaceController {
  constructor(@Inject(ClientDataPlaceService) private readonly places: ClientDataPlaceService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request) {
    const value = await this.places.read(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async approve(@Req() request: Request, @Body() body: unknown) { return { value: await this.places.approve(request.staffActor, body) }; }
}
