import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { ReportSignersService } from './report-signers.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
const guid = (value: string) => {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) throw new UiError(404, 'not.found');
  return parsed.data.toLowerCase();
};

/** Certificate providers and signing Partners, on the Commercial settings page (docs/parity D-P77). The service checks each person. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/commercial-settings/report-signing')
export class ReportSignersController {
  constructor(@Inject(ReportSignersService) private readonly signers: ReportSignersService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request) {
    const value = await this.signers.read(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post('authorities')
  @HttpCode(200)
  async accept(@Req() request: Request, @Body() body: unknown) { return { value: await this.signers.accept(request.staffActor, body) }; }

  @Post('authorities/:id/end')
  @HttpCode(200)
  async endAuthority(@Req() request: Request, @Param('id') id: string) { return { value: await this.signers.endAuthority(request.staffActor, guid(id)) }; }

  @Post('signers')
  @HttpCode(200)
  async register(@Req() request: Request, @Body() body: unknown) { return { value: await this.signers.register(request.staffActor, body) }; }

  @Post('signers/:id/confirm')
  @HttpCode(200)
  async confirm(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) { return { value: await this.signers.confirm(request.staffActor, guid(id), body) }; }

  @Post('signers/:id/end')
  @HttpCode(200)
  async endSigner(@Req() request: Request, @Param('id') id: string) { return { value: await this.signers.endSigner(request.staffActor, guid(id)) }; }
}
