import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { BillingAdjustmentService } from './billing-adjustments.js';
import { BillingEntryService } from './billing-entries.js';
import { BillingRefusal } from './billing.js';
import { InvoicePolicyService } from './invoice-policy.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const guid = (value: string) => { if (!GUID.test(value)) throw new UiError(404, 'not.found'); return value.toLowerCase(); };

async function answer<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (error) {
    if (!(error instanceof BillingRefusal)) throw error;
    throw new UiError(error.code === 'scope.denied' ? 403 : ['revision.stale', 'idempotency.conflict'].includes(error.code) ? 409 : 400, error.code, error.message);
  }
}

/** VAT setting, Partner approval of credits and refunds, and billing entries in the firm ledger (docs/parity D-P75). The services check the caller. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/finance')
export class InvoiceIncomeUiController {
  constructor(
    @Inject(InvoicePolicyService) private readonly policies: InvoicePolicyService,
    @Inject(BillingAdjustmentService) private readonly adjustments: BillingAdjustmentService,
    @Inject(BillingEntryService) private readonly entries: BillingEntryService,
  ) {}

  @Get('invoice-accounting')
  @Header('Cache-Control', 'no-store')
  async workspace(@Req() request: Request) {
    const value = await answer(this.entries.workspace(request.staffActor));
    await staffStillSignedIn(request, request.staffActor);
    return value;
  }

  @Post('invoice-accounting/setting')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async record(@Req() request: Request, @Body() body: unknown) { return { value: await answer(this.policies.record(request.staffActor, body)) }; }

  @Post('invoice-accounting/setting/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async confirm(@Req() request: Request, @Body() body: unknown) { return { value: await answer(this.policies.confirm(request.staffActor, body)) }; }

  @Post('invoice-accounting/entries')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async prepare(@Req() request: Request, @Body() body: unknown) { return { value: await answer(this.entries.prepare(request.staffActor, body)) }; }

  @Post('receipts/:id/refunds')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async refund(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) { return { value: await answer(this.adjustments.requestRefund(request.staffActor, guid(id), body)) }; }

  @Post('billing-adjustments/:id/review')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async review(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) { await answer(this.adjustments.review(request.staffActor, guid(id), body)); return { value: true }; }
}
