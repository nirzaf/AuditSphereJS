import {
  ApiCreatedResponse, ApiDefaultResponse, ApiOkResponse, ApiTags,
} from '@nestjs/swagger';
import {
  Body, Controller, Get, Header, Post, Req, Res, SerializeOptions, StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe, UnauthorizedException, UseInterceptors, UsePipes,
} from '@nestjs/common';
import {
  apiProblemSchema, portalAuthResultSchema, portalFirstPasswordRequestSchema,
  portalIdentitySchema, portalInvitationRedeemRequestSchema, portalLoginRequestSchema,
  portalLogoutResultSchema, portalPasswordResetRequestSchema, portalPasswordResetResultSchema, portalSecondStepSchema,
} from '@auditsphere/contracts';
import type {
  PortalFirstPasswordRequest, PortalInvitationRedeemRequest, PortalLoginRequest,
  PortalPasswordResetRequest,
} from '@auditsphere/contracts';
import {
  completePortalFirstLogin,
  completePortalPasswordReset,
  loginPortalUser,
  logoutPortalSession,
  PORTAL_SESSION_COOKIE,
  PORTAL_SOCKET_SESSION_COOKIE,
  portalSessionTokenFromCookieHeader,
  redeemPortalInvitation,
  resolvePortalSession,
  startPortalSecondStep,
} from './portal-auth.js';
import { Public, SelfChecked } from './access-policy.js';

type PortalRequest = { headers: { cookie?: string; origin?: string; 'x-csrf-token'?: string } };
type PortalReply = { header: (name: string, value: string | string[]) => PortalReply };

function cookieValue(request: PortalRequest, name: string): string | null {
  if (name === PORTAL_SESSION_COOKIE) return portalSessionTokenFromCookieHeader(request.headers.cookie);
  for (const item of request.headers.cookie?.split(';') ?? []) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(item.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

export function requireSameOrigin(request: PortalRequest): void {
  const configured = process.env.WEB_ORIGIN;
  let configuredOrigin = '';
  try { configuredOrigin = new URL(configured ?? '').origin; } catch { /* fail closed below */ }
  if (!request.headers.origin || request.headers.origin !== configuredOrigin) throw new UnauthorizedException('Portal request origin is not allowed');
}

function setPortalCookies(reply: PortalReply, sessionToken: string, csrfToken: string, expiresAt: Date): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  reply.header('set-cookie', [
    `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; Path=/api/v1/portal; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`,
    `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; Path=/api/ui/portal; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
    `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; Path=/api/commercial/documents; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
    `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; Path=/api/deliverable-bundles; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
    `${PORTAL_SOCKET_SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; Path=/socket.io; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
    `auditsphere_portal_csrf=${encodeURIComponent(csrfToken)}; Path=/; SameSite=Strict; Max-Age=${maxAge}${secure}`,
    `auditsphere_pbc_pdf_transport=; Path=/api/pbc/uploads; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `auditsphere_portal_csrf=; Path=/api/v1/portal; SameSite=Strict; Max-Age=0${secure}`,
  ]);
}

function clearPortalCookies(reply: PortalReply): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('set-cookie', [
    `${PORTAL_SESSION_COOKIE}=; Path=/api/v1/portal; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    `${PORTAL_SESSION_COOKIE}=; Path=/api/ui/portal; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `${PORTAL_SESSION_COOKIE}=; Path=/api/commercial/documents; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `${PORTAL_SESSION_COOKIE}=; Path=/api/deliverable-bundles; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `${PORTAL_SOCKET_SESSION_COOKIE}=; Path=/socket.io; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `auditsphere_pbc_pdf_transport=; Path=/api/pbc/uploads; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `auditsphere_portal_csrf=; Path=/api/v1/portal; SameSite=Strict; Max-Age=0${secure}`,
    `auditsphere_portal_csrf=; Path=/; SameSite=Strict; Max-Age=0${secure}`,
  ]);
}

export function csrfCookie(request: PortalRequest): string {
  const cookie = cookieValue(request, 'auditsphere_portal_csrf');
  const header = request.headers['x-csrf-token'];
  if (!cookie || !header || cookie.length !== 64 || header.length !== 64 || cookie !== header) throw new UnauthorizedException('Portal security token is invalid');
  return cookie;
}

@Controller('portal/auth')
@ApiTags('Portal authentication')
@ApiDefaultResponse({ standardSchema: apiProblemSchema })
@UsePipes(new StandardSchemaValidationPipe())
@UseInterceptors(StandardSchemaSerializerInterceptor)
export class PortalAuthController {
  @Post('invitations/redeem')
  @ApiCreatedResponse({ standardSchema: portalAuthResultSchema })
  @SerializeOptions({ schema: portalAuthResultSchema })
  @Public('Exchanges a one-time invitation for a session; same origin only.')
  async redeem(@Body({ schema: portalInvitationRedeemRequestSchema }) body: PortalInvitationRedeemRequest, @Req() request: PortalRequest, @Res({ passthrough: true }) reply: PortalReply) {
    requireSameOrigin(request);
    const credentials = await redeemPortalInvitation(body.token);
    setPortalCookies(reply, credentials.sessionToken, credentials.csrfToken, credentials.expiresAt);
    return { mustChangePassword: credentials.mustChangePassword };
  }

  @Post('login')
  @ApiCreatedResponse({ standardSchema: portalAuthResultSchema })
  @SerializeOptions({ schema: portalAuthResultSchema })
  @Public('Exchanges portal credentials for a session; same origin only.')
  async login(@Body({ schema: portalLoginRequestSchema }) body: PortalLoginRequest, @Req() request: PortalRequest, @Res({ passthrough: true }) reply: PortalReply) {
    requireSameOrigin(request);
    const credentials = await loginPortalUser(body.email, body.password, body.code);
    setPortalCookies(reply, credentials.sessionToken, credentials.csrfToken, credentials.expiresAt);
    return { mustChangePassword: credentials.mustChangePassword };
  }

  @Get('me')
  @ApiOkResponse({ standardSchema: portalIdentitySchema })
  @SerializeOptions({ schema: portalIdentitySchema })
  @SelfChecked('portal-session', 'Allows a session that still has to set its first password.')
  async me(@Req() request: PortalRequest) {
    const sessionToken = cookieValue(request, 'auditsphere_portal_session');
    if (!sessionToken) throw new UnauthorizedException('Portal authentication required');
    const session = await resolvePortalSession(sessionToken, true);
    return session.identity;
  }

  @Post('second-step')
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ standardSchema: portalSecondStepSchema })
  @SerializeOptions({ schema: portalSecondStepSchema })
  @SelfChecked('portal-session', 'Allows the first-password state only; checks origin, session and CSRF in the handler.')
  async secondStep(@Req() request: PortalRequest) {
    requireSameOrigin(request);
    const sessionToken = cookieValue(request, 'auditsphere_portal_session');
    if (!sessionToken) throw new UnauthorizedException('Portal authentication required');
    return startPortalSecondStep(sessionToken, csrfCookie(request));
  }

  @Post('first-password')
  @ApiCreatedResponse({ standardSchema: portalAuthResultSchema })
  @SerializeOptions({ schema: portalAuthResultSchema })
  @SelfChecked('portal-session', 'Allows the first-password state; checks origin, session and CSRF in the handler.')
  async firstPassword(@Body({ schema: portalFirstPasswordRequestSchema }) body: PortalFirstPasswordRequest, @Req() request: PortalRequest, @Res({ passthrough: true }) reply: PortalReply) {
    requireSameOrigin(request);
    const sessionToken = cookieValue(request, 'auditsphere_portal_session');
    if (!sessionToken) throw new UnauthorizedException('Portal authentication required');
    const credentials = await completePortalFirstLogin(sessionToken, csrfCookie(request), body.password, body.code);
    setPortalCookies(reply, credentials.sessionToken, credentials.csrfToken, credentials.expiresAt);
    return { mustChangePassword: false };
  }

  @Post('password-reset/complete')
  @ApiCreatedResponse({ standardSchema: portalPasswordResetResultSchema })
  @SerializeOptions({ schema: portalPasswordResetResultSchema })
  @Public('Spends a one-time reset token; same origin only.')
  async completePasswordReset(@Body({ schema: portalPasswordResetRequestSchema }) body: PortalPasswordResetRequest, @Req() request: PortalRequest) {
    requireSameOrigin(request);
    await completePortalPasswordReset(body.token, body.password);
    return { passwordReset: true, signedOut: true };
  }

  @Post('logout')
  @ApiCreatedResponse({ standardSchema: portalLogoutResultSchema })
  @SerializeOptions({ schema: portalLogoutResultSchema })
  @SelfChecked('portal-session', 'Checks origin and session in the handler; the service verifies the CSRF token.')
  async logout(@Req() request: PortalRequest, @Res({ passthrough: true }) reply: PortalReply) {
    requireSameOrigin(request);
    const sessionToken = cookieValue(request, 'auditsphere_portal_session');
    if (!sessionToken) throw new UnauthorizedException('Portal authentication required');
    await logoutPortalSession(sessionToken, csrfCookie(request));
    clearPortalCookies(reply);
    return { signedOut: true };
  }
}
