import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, Res, UseFilters } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import { choosePortalEngagement, portalSessionTokenFromCookieHeader, requirePortalCsrf } from '../../platform/portal-auth.js';
import { csrfCookie, requireSameOrigin } from '../../platform/portal-auth-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { clientDecision, clientPackage, clientPdf, clientReceipt } from './portal-package.js';
import { portalClientSession, portalClientWorkspace, portalFinalDocuments } from './portal-client-workspace.js';
import { acknowledgePortalBundle } from './audit-deliverables-amendments.js';
import { SelfChecked } from '../../platform/access-policy.js';
import { PortalSession } from '../../platform/portal-session-guard.js';

const engagementChoice = z.strictObject({ engagementId: z.guid().toLowerCase() });
const INPUT_FIRST = 'The service checks its input before the session, then resolves the portal session and client scope.';

type Request = { headers: { cookie?: string; origin?: string; 'x-csrf-token'?: string }; portalToken?: string };
const token = (req: Request) => portalSessionTokenFromCookieHeader(req.headers.cookie) ?? '';
async function commandToken(req: Request) {
  requireSameOrigin(req);
  const session = token(req);
  await requirePortalCsrf(session, csrfCookie(req));
  return session;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal')
export class PortalPackageController {
  @Get('session')
  @Header('cache-control', 'no-store')
  @PortalSession()
  session(@Req() req: Request) {
    return portalClientSession(token(req));
  }

  @Post('session/engagement')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @PortalSession(commandToken)
  async chooseEngagement(@Req() req: Request, @Body() body: unknown) {
    const choice = engagementChoice.safeParse(body);
    if (!choice.success) throw new UiError(400, 'request.invalid');
    await choosePortalEngagement(req.portalToken!, choice.data.engagementId);
    return { value: true };
  }

  @Get()
  @Header('cache-control', 'no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  workspace(@Req() req: Request, @Query() query: unknown) {
    return portalClientWorkspace(token(req), query);
  }

  @Get('accounting/packages/:id')
  @Header('cache-control', 'no-store')
  @PortalSession()
  read(@Req() req: Request, @Param('id') id: string) {
    return clientPackage(token(req), id.toLowerCase());
  }

  @Get('accounting/packages/:id/decision-receipts/:requestId')
  @Header('cache-control', 'no-store')
  @PortalSession()
  receipt(@Req() req: Request, @Param('id') id: string, @Param('requestId') requestId: string) {
    return clientReceipt(token(req), id.toLowerCase(), requestId.toLowerCase());
  }

  @Post('accounting/packages/:id/decision')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @PortalSession(commandToken)
  decide(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    return clientDecision(req.portalToken!, id.toLowerCase(), body);
  }

  @Post('accounting/packages/:id/compositions/:compositionId/pdf')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Header('x-content-type-options', 'nosniff')
  @PortalSession(commandToken)
  async pdf(@Req() req: Request, @Param('id') id: string, @Param('compositionId') compositionId: string,
    @Res({ passthrough: true }) reply: { header(name: string, value: string): unknown }) {
    const file = await clientPdf(req.portalToken!, id.toLowerCase(), compositionId.toLowerCase());
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', 'attachment; filename="' + file.name + '"');
    reply.header('x-statement-composition-pdf-sha256', file.digest);
    return file.bytes;
  }

  @Get('bundles')
  @Header('cache-control', 'no-store')
  @PortalSession()
  finalDocuments(@Req() req: Request) {
    return portalFinalDocuments(token(req));
  }

  @Post('bundles/:id/acknowledge')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @PortalSession(commandToken)
  async acknowledgeBundle(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    return { value: await acknowledgePortalBundle(req.portalToken!, id.toLowerCase(), body) };
  }
}
