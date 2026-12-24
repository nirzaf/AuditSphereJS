import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { FeeInvoiceOrderService } from './fee-invoice-order.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

/** Automatic fee invoice drafts, on the Invoice accounting page (docs/parity D-P83). The service checks the person. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/finance/automatic-invoices')
export class FeeInvoiceOrderController {
  constructor(@Inject(FeeInvoiceOrderService) private readonly orders: FeeInvoiceOrderService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: Request) {
    const value = await this.orders.read(request.staffActor);
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post()
  @HttpCode(200)
  async approve(@Req() request: Request, @Body() body: unknown) { return { value: await this.orders.approve(request.staffActor, body) }; }
}
