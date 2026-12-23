import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { STAFF_SESSION_COOKIE, cookieFromHeader, resolveStaffSession } from '../../platform/staff-session.js';
import { identityChallenge, tenantConsentConfig } from '../../platform/tenant-consent-config.js';
import { beginIdentityVerification, completeConsentCallback, completeIdentityVerification, verifyCapabilities } from './tenant-consent.js';
import { Public } from '../../platform/access-policy.js';

type ConsentRequest = { headers: Record<string, string | string[] | undefined>; log?: { warn(value: unknown, message: string): void } };
type ConsentReply = {
  code(status: number): ConsentReply; header(name: string, value: string): ConsentReply; redirect(url: string, status: number): unknown; send(value?: unknown): unknown;
};
/** Source AngularRouteOwnership.Destination("/app/administration/microsoft365/tenant-connection") under this UI's base. */
export const CONSENT_PAGE = '/ui/app/administration/microsoft365/tenant-connection';

const header = (request: ConsentRequest, name: string) => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};
/** A query value present at most once; a repeated parameter is refused, as in the source. */
const single = (query: Record<string, unknown>, name: string): string | null | undefined => {
  const value = query[name];
  if (value === undefined) return null;
  return typeof value === 'string' ? value : undefined;
};

/**
 * Microsoft's two returns for tenant consent (source /auth/m365-consent/callback and identity-callback, docs/parity C03
 * and D-P56). Both need the staff session that started consent, are never cached and send no referrer. The first records
 * what Microsoft returned and starts a nonce-bound sign-in that names the consenting administrator; the second verifies
 * that sign-in and records a capability check. Every outcome ends on the tenant connection page.
 */
@ApiExcludeController()
@Controller('auth/m365-consent')
export class TenantConsentCallbackController {
  @Get('callback')
  @Public('Microsoft consent return: checks the staff session and consent state itself and answers with a redirect or an empty refusal.')
  async callback(@Req() request: ConsentRequest, @Query() query: Record<string, unknown>, @Res() reply: ConsentReply) {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const config = tenantConsentConfig();
    if (!config) return reply.code(404).send();
    const state = single(query, 'state'), tenant = single(query, 'tenant'), consent = single(query, 'admin_consent'), error = single(query, 'error');
    if (!state || tenant === undefined || consent === undefined || error === undefined) return reply.redirect(`${CONSENT_PAGE}?result=blocked`, 302);
    const actor = await resolveStaffSession(cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE));
    if (!actor) return reply.code(403).send();
    try {
      const returned = await completeConsentCallback(actor, {
        state, tenant, adminConsent: consent?.toLowerCase() === 'true', providerError: !!error?.trim(),
      });
      // The consent callback cannot identify who granted consent; a nonce-bound sign-in must follow.
      const challenge = await beginIdentityVerification(actor, returned.attemptId);
      return reply.redirect(identityChallenge(config, challenge.state, challenge.nonce), 302);
    } catch {
      return reply.redirect(`${CONSENT_PAGE}?result=blocked`, 302);
    }
  }

  @Get('identity-callback')
  @Public('Microsoft consent return: checks the staff session and consent state itself and answers with a redirect or an empty refusal.')
  async identityCallback(@Req() request: ConsentRequest, @Query() query: Record<string, unknown>, @Res() reply: ConsentReply) {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const config = tenantConsentConfig();
    if (!config) return reply.code(404).send();
    const state = single(query, 'state'), code = single(query, 'code'), error = single(query, 'error');
    if (!state || code === undefined || error === undefined) return reply.redirect(`${CONSENT_PAGE}?result=blocked`, 302);
    const actor = await resolveStaffSession(cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE));
    if (!actor) return reply.code(403).send();
    try {
      await completeIdentityVerification(actor, config, { state, code, providerError: !!error?.trim() });
    } catch {
      return reply.redirect(`${CONSENT_PAGE}?result=identity-blocked`, 302);
    }
    try { await verifyCapabilities(actor); }
    catch (failure) { request.log?.warn({ failure: failure instanceof Error ? failure.name : 'unknown' }, 'Capability check after consent failed'); }
    return reply.redirect(`${CONSENT_PAGE}?result=verified`, 302);
  }
}
