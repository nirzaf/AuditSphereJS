import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { ClientLoginService } from './client-logins.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** Client logins on the Users & Access page (docs/parity D-P70). The service checks the administrator. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration/client-logins/:clientId')
export class ClientLoginsController {
  constructor(@Inject(ClientLoginService) private readonly logins: ClientLoginService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request, @Param('clientId') clientId: string) {
    const value = await this.logins.read(request.staffActor, clientId);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post('places')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async open(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown) {
    return { value: await this.logins.open(request.staffActor, clientId, body) };
  }

  @Post('links')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async link(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown) {
    return { value: await this.logins.link(request.staffActor, clientId, body) };
  }

  @Post('end')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async end(@Req() request: Request, @Param('clientId') clientId: string, @Body() body: unknown) {
    return { value: await this.logins.end(request.staffActor, clientId, body) };
  }
}
