import { Body, Controller, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BalanceTriggerService } from './balance-trigger.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Finance records that the signed letter sets its own day for the balance invoice (docs/parity D-P76). */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/fee-agreements/:id/balance-trigger')
export class BalanceTriggerController {
  constructor(@Inject(BalanceTriggerService) private readonly triggers: BalanceTriggerService) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async record(@Req() request: { staffActor: StaffSessionActor }, @Param('id') id: string, @Body() body: unknown) {
    if (!UUID.test(id)) throw new UiError(404, 'not.found');
    return { value: await this.triggers.record(request.staffActor, id.toLowerCase(), body) };
  }
}
