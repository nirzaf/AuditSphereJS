import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from '../../platform/staff-session-controller.js';
import { DOCX_CONTENT_TYPE } from '../../platform/docx.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  approveFinanceProfile, approveInvoice, BillingRefusal, createFinanceProfileDraft, postInvoice, readFinanceProfile, sendInvoice, submitInvoice,
} from './billing.js';
import { allocateReceipt, billingCommandReceipt, issueCreditNote, recordReceipt } from './billing-commands.js';
import { requestAllocationReversal, reviewAllocationReversal } from './allocation-reversals.js';
import { reviewInvoicePaymentTerms, submitInvoicePaymentTerms } from './invoice-payment-terms.js';
import { invoiceDocument, invoiceWorkbench, invoiceWorkspace } from './invoice-workspace.js';
import { receivablesAgingExport, receivablesAgingView } from './receivables-aging.js';
import { unbilledTime } from './unbilled-time.js';
import {
  approveFirmJournal, closeFirmPeriod, createFirmAccount, createFirmJournalDraft, createFirmPeriod, firmFinanceWorkspace, firmJournalEvidence,
  postFirmJournal, reopenFirmPeriod, reverseFirmPosting, submitFirmJournal,
} from './firm-ledger.js';
import {
  firmAccountInput, firmPeriodInput, journalActionInput, readJournalForm, reasonInput, reversePostingInput, type JournalUploadRequest,
} from './firm-ledger-input.js';
import { firmBooksWorkspace, lookupFirmExpenseCreation, postFirmExpense, recordFirmExpense, reviewFirmExpense, submitFirmExpense } from './firm-books.js';
import { expenseReviewInput, readExpenseForm } from './firm-books-input.js';
import { exportFirmBooksTrialBalance, firmBooksTrialBalance } from './firm-trial-balance.js';
import { confirmEndOfServiceTreatment, createEndOfServiceAccrualDraft, endOfServiceWorkspace, recordEndOfServiceTreatment } from './firm-end-of-service.js';
import { confirmationInput, readAccrualForm, treatmentInput } from './firm-end-of-service-input.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The source routes declare {id:guid}; any other segment matches no route. */
const guid = (value: string) => {
  if (!GUID.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
};

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };
type UiRawReply = { code(status: number): UiRawReply; header(name: string, value: string): UiRawReply; send(body: string | Buffer): unknown };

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

  @Get('finance/invoices/:id/document')
  async invoiceDocument(@Req() request: UiRequest, @Param('id') id: string, @Res() reply: UiRawReply) {
    const invoiceId = guid(id), file = await read(request, actorOf(request), () => invoiceDocument(actorOf(request), invoiceId));
    return reply.code(200).header('cache-control', 'no-store').header('content-type', DOCX_CONTENT_TYPE).header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename="${file.fileName}"`).send(file.bytes);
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

  /** Source GET /finance: the firm ledger workspace (accounts, periods, recent journals and postings) for firm-wide finance users. */
  @Get('finance')
  async ledger(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => firmFinanceWorkspace(actor));
  }

  @Post('finance/accounts')
  @HttpCode(200)
  async createAccount(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => createFirmAccount(actor, firmAccountInput(body)));
  }

  @Post('finance/periods')
  @HttpCode(200)
  async createPeriod(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => createFirmPeriod(actor, firmPeriodInput(body)));
  }

  /** Source POST /finance/journals: a multipart form with the "journal" JSON field and an optional "evidence" file. */
  @Post('finance/journals')
  @HttpCode(200)
  async createJournal(@Req() request: UiRequest & JournalUploadRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => createFirmJournalDraft(actor, await readJournalForm(request)));
  }

  /** Source POST /finance/journals/{id}/evidence: the retained supporting document, checked against its stored hash. */
  @Post('finance/journals/:id/evidence')
  @HttpCode(200)
  async journalEvidence(@Req() request: UiRequest, @Param('id') id: string, @Res() reply: UiRawReply) {
    const actor = actorOf(request);
    const journalId = guid(id);
    let file: Awaited<ReturnType<typeof firmJournalEvidence>>;
    try {
      file = await firmJournalEvidence(actor, journalId);
    } catch (error) {
      if (error instanceof BillingRefusal) throw new UiError(statusFor(error.code), error.code, error.message);
      throw error;
    }
    await stillSignedIn(request, actor);
    const asciiName = file.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
    return reply.code(200).header('cache-control', 'no-store')
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .header('x-firm-journal-evidence-sha256', file.sha256)
      .header('x-content-type-options', 'nosniff')
      .send(file.content);
  }

  @Post('finance/journals/:id/submit')
  @HttpCode(200)
  async submitJournal(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const journalId = guid(id);
    return command(async () => { await submitFirmJournal(actor, journalId); return true; });
  }

  /** Source POST /finance/journals/{id}/review: approval needs the reviewer's explicit confirmation. */
  @Post('finance/journals/:id/review')
  @HttpCode(200)
  async reviewJournal(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const journalId = guid(id);
    return command(async () => {
      if (!journalActionInput(body)) throw new BillingRefusal('ledger.review-unconfirmed', 'Confirm the journal review before approval.');
      await approveFirmJournal(actor, journalId);
      return true;
    });
  }

  /** Source POST /finance/journals/{id}/post: posting needs explicit confirmation and answers the posting id. */
  @Post('finance/journals/:id/post')
  @HttpCode(200)
  async postJournal(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const journalId = guid(id);
    return command(async () => {
      if (!journalActionInput(body)) throw new BillingRefusal('ledger.post-unconfirmed', 'Confirm the journal posting before continuing.');
      return postFirmJournal(actor, journalId);
    });
  }

  @Post('finance/periods/:id/close')
  @HttpCode(200)
  async closePeriod(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const periodId = guid(id);
    return command(async () => { await closeFirmPeriod(actor, periodId, reasonInput(body)); return true; });
  }

  @Post('finance/periods/:id/reopen')
  @HttpCode(200)
  async reopenPeriod(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const periodId = guid(id);
    return command(async () => { await reopenFirmPeriod(actor, periodId, reasonInput(body)); return true; });
  }

  @Post('finance/postings/:id/reverse')
  @HttpCode(200)
  async reversePosting(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const postingId = guid(id);
    return command(async () => {
      const input = reversePostingInput(body);
      return reverseFirmPosting(actor, postingId, input.periodId, input.reason);
    });
  }

  /** Source GET /finance/books: posting accounts, one page of firm expenses or one exact expense, and what the reader may do. */
  @Get('finance/books')
  async books(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const page = query['expensePage'];
    const expenseId = query['expenseId'];
    // Source binding: int? and Guid? query values; a value that does not bind is a bad request.
    if ((page !== undefined && (typeof page !== 'string' || !/^[+-]?\d{1,9}$/.test(page.trim()))) ||
        (expenseId !== undefined && (typeof expenseId !== 'string' || !GUID.test(expenseId))))
      throw new UiError(400, 'request.invalid', 'The request is invalid.');
    return read(request, actor, () => firmBooksWorkspace(actor, page === undefined ? 1 : Number(page), expenseId === undefined ? null : expenseId));
  }

  /** Source GET /finance/books/trial-balance: the firm trial balance, P&L and one page of activity for a period range. */
  @Get('finance/books/trial-balance')
  async trialBalance(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const { from, to, activityPage, reportIdentity } = query;
    // Source binding: required strings, an optional int and an optional string; anything else is a bad request.
    if (typeof from !== 'string' || typeof to !== 'string' || (reportIdentity !== undefined && typeof reportIdentity !== 'string') ||
        (activityPage !== undefined && (typeof activityPage !== 'string' || !/^[+-]?\d{1,9}$/.test(activityPage.trim()))))
      throw new UiError(400, 'request.invalid', 'The request is invalid.');
    return read(request, actor, () => firmBooksTrialBalance(actor, from.trim(), to.trim(), activityPage === undefined ? 1 : Number(activityPage),
      false, reportIdentity === undefined ? null : reportIdentity));
  }

  /** Source POST /finance/books/trial-balance/export: the whole report as CSV for the identity the first page returned. */
  @Post('finance/books/trial-balance/export')
  @HttpCode(200)
  async trialBalanceExport(@Req() request: UiRequest, @Body() body: unknown, @Res() reply: UiRawReply) {
    const actor = actorOf(request);
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const field = (name: string) => {
      const value = input[name];
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') throw new UiError(400, 'request.invalid', 'The request is invalid.');
      return value;
    };
    const fromPeriod = field('fromPeriod') ?? '';
    const toPeriod = field('toPeriod') ?? '';
    const reportIdentity = field('reportIdentity');
    let file: Awaited<ReturnType<typeof exportFirmBooksTrialBalance>>;
    try {
      file = await exportFirmBooksTrialBalance(actor, fromPeriod, toPeriod, reportIdentity);
    } catch (error) {
      if (error instanceof BillingRefusal) throw new UiError(statusFor(error.code), error.code, error.message);
      throw error;
    }
    await stillSignedIn(request, actor);
    return reply.code(200).header('cache-control', 'no-store')
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${file.fileName}"`)
      .header('x-firm-trial-balance-from', fromPeriod)
      .header('x-firm-trial-balance-to', toPeriod)
      .header('x-firm-trial-balance-currency', file.currency)
      .header('x-firm-trial-balance-identity', file.reportIdentity)
      .header('x-content-type-options', 'nosniff')
      .send(file.csv);
  }

  /** Source POST /finance/books/expenses: a multipart form with the expense fields, its creation reference and the source document. */
  @Post('finance/books/expenses')
  @HttpCode(200)
  async recordExpense(@Req() request: UiRequest & JournalUploadRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => recordFirmExpense(actor, await readExpenseForm(request)));
  }

  /** Source GET /finance/books/expenses/receipts/{requestId}: whether the preparer's creation reference recorded an expense. */
  @Get('finance/books/expenses/receipts/:requestId')
  async expenseReceipt(@Req() request: UiRequest, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const id = guid(requestId);
    if (typeof requestHash !== 'string') throw new UiError(400, 'request.invalid', 'The request is invalid.');
    return read(request, actor, () => lookupFirmExpenseCreation(actor, id, requestHash));
  }

  @Post('finance/books/expenses/:id/submit')
  @HttpCode(200)
  async submitExpense(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const expenseId = guid(id);
    return command(async () => { await submitFirmExpense(actor, expenseId); return true; });
  }

  @Post('finance/books/expenses/:id/review')
  @HttpCode(200)
  async reviewExpense(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const expenseId = guid(id);
    return command(async () => {
      const input = expenseReviewInput(body);
      await reviewFirmExpense(actor, expenseId, input.approve, input.comment);
      return true;
    });
  }

  @Post('finance/books/expenses/:id/post')
  @HttpCode(200)
  async postExpense(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const expenseId = guid(id);
    return command(() => postFirmExpense(actor, expenseId));
  }

  /** Source GET /finance/end-of-service: the treatment, accruals and actions for firm-wide finance or a firm Partner. */
  @Get('finance/end-of-service')
  async endOfService(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return read(request, actor, () => endOfServiceWorkspace(actor));
  }

  /** Source POST /finance/end-of-service/treatment: a finance manager records the treatment a qualified accountant named. */
  @Post('finance/end-of-service/treatment')
  @HttpCode(200)
  async recordEndOfServiceTreatment(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(() => recordEndOfServiceTreatment(actor, treatmentInput(body)));
  }

  /** Source POST /finance/end-of-service/treatment/{id}/confirm: a firm Partner other than the recorder confirms it. */
  @Post('finance/end-of-service/treatment/:id/confirm')
  @HttpCode(200)
  async confirmEndOfServiceTreatment(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const treatmentId = guid(id);
    return command(async () => { await confirmEndOfServiceTreatment(actor, treatmentId, confirmationInput(body)); return true; });
  }

  /** Source POST /finance/end-of-service/accruals: a multipart form with the accrual, its basis and an optional supporting document. */
  @Post('finance/end-of-service/accruals')
  @HttpCode(200)
  async prepareEndOfServiceAccrual(@Req() request: UiRequest & JournalUploadRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    return command(async () => createEndOfServiceAccrualDraft(actor, await readAccrualForm(request)));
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
