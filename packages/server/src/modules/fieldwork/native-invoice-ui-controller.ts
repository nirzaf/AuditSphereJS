import { listNativeCredits, nativeCreditReceipt, previewNativeCredit, previewNativeCreditReturn, decideNativeCredit, submitNativeCredit } from './native-credit-notes.js';
import { nativePurchaseHistory, nativeSalesLifecycle } from './native-invoice-history.js';
import { previewNativeInvoice, submitNativeInvoice, previewNativeInvoiceReturn, decideNativeInvoice, nativeInvoiceReceipt } from './native-invoice-review.js';
import { getNativeInvoice, listNativePurchaseDrafts, saveNativeInvoice } from './native-invoices.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Sales and purchase invoices, their drafts and credit notes. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeInvoiceUiController {
  @Get('accounting/clients/:clientId/sales-invoices/:invoiceId/lifecycle')
  salesInvoiceLifecycle(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') invoice: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeSalesLifecycle(request.staffActor, guid(client), guid(invoice), query));
  }

  @Get('accounting/clients/:clientId/purchase-invoices')
  purchaseInvoiceSubmissions(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativePurchaseHistory(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/sales-invoices/:invoiceId/credit-notes')
  salesCredits(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => listNativeCredits(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/credit-notes/preview')
  @HttpCode(200)
  salesCreditPreview(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeCredit(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/credit-notes')
  @HttpCode(200)
  salesCreditSubmit(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitNativeCredit(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Get('accounting/clients/:clientId/sales-credit-note-submissions/:submissionId/preview')
  salesCreditReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeCreditReturn(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-credit-note-reviews')
  @HttpCode(200)
  salesCreditReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideNativeCredit(request.staffActor, guid(client), 'SALES', body));
  }

  @Get('accounting/clients/:clientId/sales-credit-note-requests/:commandId')
  salesCreditCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeCreditReceipt(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Get('accounting/clients/:clientId/purchase-credit-notes')
  purchaseCredits(@Req() request: Request, @Param('clientId') client: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => listNativeCredits(request.staffActor, guid(client), 'PURCHASE', null, query));
  }

  @Post('accounting/clients/:clientId/purchase-credit-notes/preview')
  @HttpCode(200)
  purchaseCreditPreview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeCredit(request.staffActor, guid(client), 'PURCHASE', null, body));
  }

  @Post('accounting/clients/:clientId/purchase-credit-notes')
  @HttpCode(200)
  purchaseCreditSubmit(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitNativeCredit(request.staffActor, guid(client), 'PURCHASE', null, body));
  }

  @Get('accounting/clients/:clientId/purchase-credit-note-submissions/:submissionId/preview')
  purchaseCreditReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeCreditReturn(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/purchase-credit-note-reviews')
  @HttpCode(200)
  purchaseCreditReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideNativeCredit(request.staffActor, guid(client), 'PURCHASE', body));
  }

  @Get('accounting/clients/:clientId/purchase-credit-note-requests/:commandId')
  purchaseCreditCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeCreditReceipt(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/preview')
  @HttpCode(200)
  salesInvoiceSubmitPreview(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeInvoice(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Post('accounting/clients/:clientId/sales-invoices/:invoiceId/submit')
  @HttpCode(200)
  salesInvoiceSubmit(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitNativeInvoice(request.staffActor, guid(client), 'SALES', guid(target), body));
  }

  @Get('accounting/clients/:clientId/sales-invoice-submissions/:submissionId/preview')
  salesInvoiceReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeInvoiceReturn(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoice-reviews')
  @HttpCode(200)
  salesInvoiceReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideNativeInvoice(request.staffActor, guid(client), 'SALES', body));
  }

  @Get('accounting/clients/:clientId/sales-invoice-requests/:commandId')
  salesInvoiceCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeInvoiceReceipt(request.staffActor, guid(client), 'SALES', guid(target), query));
  }

  @Post('accounting/clients/:clientId/purchase-invoices/:invoiceId/preview')
  @HttpCode(200)
  purchaseInvoiceSubmitPreview(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeInvoice(request.staffActor, guid(client), 'PURCHASE', guid(target), body));
  }

  @Post('accounting/clients/:clientId/purchase-invoices/:invoiceId/submit')
  @HttpCode(200)
  purchaseInvoiceSubmit(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') target: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitNativeInvoice(request.staffActor, guid(client), 'PURCHASE', guid(target), body));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-submissions/:submissionId/preview')
  purchaseInvoiceReviewPreview(@Req() request: Request, @Param('clientId') client: string, @Param('submissionId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewNativeInvoiceReturn(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/purchase-invoice-reviews')
  @HttpCode(200)
  purchaseInvoiceReview(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideNativeInvoice(request.staffActor, guid(client), 'PURCHASE', body));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-requests/:commandId')
  purchaseInvoiceCommandReceipt(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') target: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => nativeInvoiceReceipt(request.staffActor, guid(client), 'PURCHASE', guid(target), query));
  }

  @Post('accounting/clients/:clientId/sales-invoice-drafts')
  @HttpCode(200)
  saveSalesInvoice(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => saveNativeInvoice(request.staffActor, guid(client), 'SALES', body));
  }

  @Get('accounting/clients/:clientId/sales-invoice-drafts/:invoiceId')
  salesInvoice(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') invoice: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => getNativeInvoice(request.staffActor, guid(client), 'SALES', { invoiceId: guid(invoice) }, query));
  }

  @Get('accounting/clients/:clientId/sales-invoice-draft-requests/:commandId')
  salesInvoiceRequest(@Req() request: Request, @Param('clientId') client: string, @Param('commandId') command: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => getNativeInvoice(request.staffActor, guid(client), 'SALES', { commandId: guid(command) }, query));
  }

  @Post('accounting/clients/:clientId/purchase-invoice-drafts')
  @HttpCode(200)
  savePurchaseInvoice(@Req() request: Request, @Param('clientId') client: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => saveNativeInvoice(request.staffActor, guid(client), 'PURCHASE', body));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-drafts')
  purchaseInvoices(@Req() request: Request, @Param('clientId') client: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => listNativePurchaseDrafts(request.staffActor, guid(client), query));
  }

  @Get('accounting/clients/:clientId/purchase-invoice-drafts/:invoiceId')
  purchaseInvoice(@Req() request: Request, @Param('clientId') client: string, @Param('invoiceId') invoice: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => getNativeInvoice(request.staffActor, guid(client), 'PURCHASE', { invoiceId: guid(invoice) }, query));
  }
}
