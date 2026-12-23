import { Controller, Get, Header, Param, Req, Res, UseFilters } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { readPortalBranding, readPortalBrandingLogo } from './portal-branding.js';
import { SelfChecked } from '../../platform/access-policy.js';

const REFUSAL = 'The service resolves the portal session and answers with this route\'s own refusal.';

type Request = { headers: { cookie?: string } };
const token = (request: Request) => portalSessionTokenFromCookieHeader(request.headers.cookie) ?? '';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal')
export class PortalBrandingController {
  @Get('branding')
  @Header('cache-control', 'no-store')
  @SelfChecked('portal-session', REFUSAL)
  branding(@Req() request: Request) {
    return readPortalBranding(token(request));
  }

  @Get('branding/:profileId/logo')
  @Header('cache-control', 'no-store')
  @Header('x-content-type-options', 'nosniff')
  @SelfChecked('portal-session', REFUSAL)
  async logo(@Req() request: Request, @Param('profileId') profileId: string,
    @Res({ passthrough: true }) reply: { header(name: string, value: string): unknown }) {
    const { bytes, digest } = await readPortalBrandingLogo(token(request), profileId);
    reply.header('content-type', 'image/png');
    reply.header('x-logo-sha256', digest);
    return bytes;
  }
}
