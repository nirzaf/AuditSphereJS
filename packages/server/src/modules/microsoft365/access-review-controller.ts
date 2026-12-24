import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { AccessReviewService } from './access-review.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** The quarterly review of access rights (docs/parity D-P73). The service checks the administrator. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/administration/access-review')
export class AccessReviewController {
  constructor(@Inject(AccessReviewService) private readonly reviews: AccessReviewService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request) {
    const value = await this.reviews.read(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post('confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async confirm(@Req() request: Request, @Body() body: unknown) { return { value: await this.reviews.confirm(request.staffActor, body) }; }

  @Post('complete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async complete(@Req() request: Request, @Body() body: unknown) { return { value: await this.reviews.complete(request.staffActor, body) }; }
}
