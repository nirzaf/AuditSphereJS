import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  approveFinanceProfile, approveInvoice, BillingRefusal, createFinanceProfileDraft, postInvoice, readFinanceProfile, sendInvoice, submitInvoice,
} from './billing.js';
import { allocateReceipt, billingCommandReceipt, issueCreditNote, recordReceipt } from './billing-commands.js';
import { requestAllocationReversal, reviewAllocationReversal } from './allocation-reversals.js';
import { reviewInvoicePaymentTerms, submitInvoicePaymentTerms } from './invoice-payment-terms.js';
import { invoiceWorkbench, invoiceWorkspace } from './invoice-workspace.js';
import { receivablesAgingExport, receivablesAgingView } from './receivables-aging.js';
import { unbilledTime } from './unbilled-time.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The source routes declare {id:guid}; any other segment matches no route. */
const guid = (value: string) => {
  if (!GUID.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
};

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };
type UiRawReply = { code(status: number): UiRawReply; header(name: string, value: string): UiRawReply; send(body: string): unknown };

const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};

/** Source UiEndpoints.StatusFor: the generic command and read failure statuses. */
const statusFor = (code: string) =>
  code === 'scope.denied' ? 403 : code === 'generation.stale' || code === 'revision.stale' || code === 'idempotency.conflict' ? 409 : 400;

/** Source CommandAsync: a refusal answers { code, message } with StatusFor; success answers { value }. */
async function command<T>(work: () => Promise<T>): Promise<{ value: T }> {
  try {
    return { value: await work() };
  } catch (error) {
    if (error instanceof BillingRefusal) throw new UiError(statusFor(error.code), error.code, error.message);
    throw error;
  }
}

/** Source ReadAsync: scope.denied answers 403, any other refusal its StatusFor status; the session is rechecked after the read. */
async function read<T>(request: UiRequest, actor: StaffSessionActor, work: () => Promise<T>): Promise<T> {
  try {
    const view = await work();
    await stillSignedIn(request, actor);
    return view;
  } catch (error) {
    if (error instanceof BillingRefusal) throw new UiError(statusFor(error.code), error.code, error.message);
    throw error;
  }
}

/**
 * Firm finance routes (source UiEndpoints.Finance): the maker/checker finance profile, the invoice status commands, and
 * receipts, receipt allocations and credit notes with their retained command receipts.
 * Every command is a CSRF-checked POST answered without caching.
 */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class FinanceUiController {
  @Get('finance/profile')
  async profile(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    try {
      const view = await readFinanceProfile(actor);
      await stillSignedIn(request, actor);
      return view;
    } catch (error) {
      // Source ReadAsync: scope.denied answers 403; any other refusal keeps its StatusFor status.
      if (error instanceof BillingRefusal) throw new UiError(statusFor(error.code), error.code, error.message);
      throw error;
    }
  }

  @Get('finance/invoices')
  async invoices(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => invoiceWorkbench(actor, query));
  }

  @Get('finance/invoices/:id')
  async invoice(@Req() request: UiRequest, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const invoiceId = guid(id);
    return read(request, actor, () => invoiceWorkspace(actor, invoiceId, query));
  }

  /** Source GET /finance/unbilled-time: approved time and its billing-source reservations, read for firm-wide finance users. */
  @Get('finance/unbilled-time')
  async unbilledTime(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => unbilledTime(actor, query));
  }

  /** Source GET /finance/receivables-aging: the first asOf value, as the source endpoint reads it. */
  @Get('finance/receivables-aging')
  async receivablesAging(@Req() request: UiRequest, @Query('asOf') asOf: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => receivablesAgingView(actor, asOf));
  }

  /** Source POST /finance/receivables-aging/export: a CSV file; scope.denied answers 403 and any other refusal 400. */
  @Post('finance/receivables-aging/export')
  @HttpCode(200)
  async receivablesAgingExport(@Req() request: UiRequest, @Body() body: unknown, @Res() reply: UiRawReply) {
    const actor = actorOf(request);
    let file: Awaited<ReturnType<typeof receivablesAgingExport>>;
    try {
      file = await receivablesAgingExport(actor, body);
    } catch (error) {
      if (error instanceof BillingRefusal) throw new UiError(error.code === 'scope.denied' ? 403 : 400, error.code, error.message);
      throw error;
    }
    await stillSignedIn(request, actor);
    return reply.code(200).header('cache-control', 'no-store')
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${file.fileName}"`)
      .header('x-receivables-as-of', file.asOfDate)
      .send(file.csv);
  }

  @Post('finance/profile')
  @HttpCode(200)
  async createProfile(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => createFinanceProfileDraft(actor, body));
  }

  @Post('finance/profile/:id/approve')
  @HttpCode(200)
  async approveProfile(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const profileId = guid(id);
    return command(() => approveFinanceProfile(actor, profileId, body));
  }

  @Post('finance/invoices/:id/submit')
  @HttpCode(200)
  async submit(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const invoiceId = guid(id);
    return command(async () => { await submitInvoice(actor, invoiceId); return true; });
  }

  @Post('finance/invoices/:id/approve')
  @HttpCode(200)
  async approve(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const invoiceId = guid(id);
    return command(async () => { await approveInvoice(actor, invoiceId); return true; });
  }

  @Post('finance/invoices/:id/post')
  @HttpCode(200)
  async post(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const invoiceId = guid(id);
    return command(async () => { await postInvoice(actor, invoiceId); return true; });
  }

  @Post('finance/invoices/:id/send')
  @HttpCode(200)
  async send(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const invoiceId = guid(id);
    return command(async () => { await sendInvoice(actor, invoiceId); return true; });
  }

  @Post('finance/billing-accounts/:id/receipts')
  @HttpCode(200)
  async receipt(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const accountId = guid(id);
    return command(() => recordReceipt(actor, accountId, body));
  }

  @Post('finance/receipts/:id/allocations')
  @HttpCode(200)
  async allocation(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const receiptId = guid(id);
    return command(() => allocateReceipt(actor, receiptId, body));
  }

  @Post('finance/invoices/:id/credit-notes')
  @HttpCode(200)
  async creditNote(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const invoiceId = guid(id);
    return command(() => issueCreditNote(actor, invoiceId, body));
  }

  @Post('finance/allocations/:id/reversals')
  @HttpCode(200)
  async allocationReversal(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const allocationId = guid(id);
    return command(() => requestAllocationReversal(actor, allocationId, body));
  }

  @Post('finance/allocation-reversals/:id/review')
  @HttpCode(200)
  async allocationReversalReview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const reversalId = guid(id);
    return command(async () => { await reviewAllocationReversal(actor, reversalId, body); return true; });
  }

  @Post('finance/invoices/:id/payment-terms')
  @HttpCode(200)
  async paymentTerms(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const invoiceId = guid(id);
    return command(() => submitInvoicePaymentTerms(actor, invoiceId, body));
  }

  @Post('finance/invoice-payment-terms/:id/review')
  @HttpCode(200)
  async paymentTermsReview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const revisionId = guid(id);
    return command(async () => { await reviewInvoicePaymentTerms(actor, revisionId, body); return true; });
  }

  @Get('finance/commands/receipts/:requestId')
  async commandReceipt(@Req() request: UiRequest, @Param('requestId') requestId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const id = guid(requestId);
    try {
      const view = await billingCommandReceipt(actor, id);
      await stillSignedIn(request, actor);
      return view;
    } catch (error) {
      if (error instanceof BillingRefusal) throw new UiError(statusFor(error.code), error.code, error.message);
      throw error;
    }
  }
}
