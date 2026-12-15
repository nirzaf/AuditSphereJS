import { Controller, Get, Header, Param, Query, Req, UseFilters } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { readPortalFinance, readPortalReceipts } from './portal-finance.js';

type Request = { headers: { cookie?: string } };
const token = (request: Request) => portalSessionTokenFromCookieHeader(request.headers.cookie) ?? '';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal')
export class PortalFinanceController {
  @Get('finance')
  @Header('cache-control', 'no-store')
  finance(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return readPortalFinance(token(request), query);
  }

  @Get('finance/agreements/:agreementId/receipts')
  @Header('cache-control', 'no-store')
  receipts(@Req() request: Request, @Param('agreementId') id: string, @Query() query: Record<string, unknown>) {
    return readPortalReceipts(token(request), id, query);
  }
}
