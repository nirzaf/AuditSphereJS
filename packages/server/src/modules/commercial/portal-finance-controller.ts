import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { readPortalFinance, readPortalReceipts } from './portal-finance.js';

import { csrfCookie, requireSameOrigin } from '../../platform/portal-auth-controller.js';
import { nativePortalActivity } from './native-portal-activity.js';
import { nativeAcceptPortalTerms, nativePortalTermsState } from './native-portal-first-sign-in.js';
import { UiError } from '../../platform/ui-errors.js';
import { SelfChecked } from '../../platform/access-policy.js';

const INPUT_FIRST = 'The service checks its input before the session, then resolves the portal session and client scope.';

type Request = { headers: { cookie?: string; origin?: string; 'x-csrf-token'?: string } };
const token = (request: Request) => portalSessionTokenFromCookieHeader(request.headers.cookie) ?? '';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal')
export class PortalFinanceController {
  @Get('activity')
  @Header('cache-control', 'no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  activity(@Req() request: Request, @Query() query: unknown) {
    return nativePortalActivity(token(request), query);
  }

  @Get('first-sign-in')
  @Header('cache-control', 'no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  terms(@Req() request: Request, @Query() query: unknown) {
    return nativePortalTermsState(token(request), query);
  }

  @Post('first-sign-in')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  consent(@Req() request: Request, @Query() query: Record<string, unknown>, @Body() body: unknown) {
    requireSameOrigin(request);
    if (Object.keys(query).length) throw new UiError(400, 'request.invalid');
    return nativeAcceptPortalTerms(token(request), csrfCookie(request), body);
  }

  @Get('finance')
  @Header('cache-control', 'no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  finance(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return readPortalFinance(token(request), query);
  }

  @Get('finance/agreements/:agreementId/receipts')
  @Header('cache-control', 'no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  receipts(@Req() request: Request, @Param('agreementId') id: string, @Query() query: Record<string, unknown>) {
    return readPortalReceipts(token(request), id, query);
  }
}
