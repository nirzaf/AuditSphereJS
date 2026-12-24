import { CanActivate, Controller, ExecutionContext, Get, Injectable, Post, Query, Req, Res, UseFilters } from '@nestjs/common';
import { UiError, UiErrorFilter } from './ui-errors.js';
import { ApiExcludeController } from '@nestjs/swagger';
import { fixtureUser } from './auth.js';
import {
  STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE, STAFF_XSRF_HEADER, cookieFromHeader, createStaffSession, localReturnUrl,
  resolveStaffSession, confirmStaffIdentity, revokeStaffSession, staffXsrfMatches, staffXsrfToken,
} from './staff-session.js';
import type { StaffSessionActor } from './staff-session.js';
import {
  ACCESS_NOT_ASSIGNED_PAGE, STAFF_OIDC_STATE_COOKIE, beginStaffOidcSignIn, clearedStaffOidcStateCookie, completeStaffOidcSignIn,
  staffOidcConfig, staffOidcStateCookie,
} from './staff-oidc.js';
import { SETUP_ROUTE, clearedSetupTicketCookie, issueSetupTicket, setupTicketCookie } from './setup-identity.js';
import { confirmationContext } from './identity-confirmation.js';
import { Public, SelfChecked } from './access-policy.js';

type UiRequest = { method?: string; headers: Record<string, string | string[] | undefined>; actorId?: string; staffActor?: StaffSessionActor; staffSessionToken?: string };
type UiReply = {
  code(status: number): UiReply;
  header(name: string, value: string | string[]): UiReply;
  send(value?: unknown): unknown;
  redirect(url: string, code?: number): unknown;
};

const header = (request: UiRequest, name: string) => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};
const secure = () => process.env.NODE_ENV === 'production' ? '; Secure' : '';
const developmentIdentityEnabled = () => process.env.AUTH_PROVIDER !== 'entra' && process.env.NODE_ENV !== 'production' && process.env.DEV_AUTH_ENABLED === 'true';

const sessionUnavailable = () => new UiError(401, 'session.unavailable');

function sessionCookies(sessionToken: string, expiresAt: Date): string[] {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  return [
    `${STAFF_SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure()}`,
    `${STAFF_XSRF_COOKIE}=${staffXsrfToken(sessionToken)}; Path=/; SameSite=Strict; Max-Age=${maxAge}${secure()}`,
    // An application session replaces any setup ticket from an earlier sign-in.
    clearedSetupTicketCookie(),
  ];
}
function clearedCookies(): string[] {
  return [
    `${STAFF_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure()}`,
    `${STAFF_XSRF_COOKIE}=; Path=/; SameSite=Strict; Max-Age=0${secure()}`,
  ];
}

/**
 * Guards every /api/ui endpoint: a live staff session is required, and any unsafe method must
 * echo the session-bound XSRF token. The resolved identity is attached for the handler; each
 * domain command still re-checks its own capability inside its transaction.
 */
@Injectable()
export class StaffSessionGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<UiRequest>();
    const token = cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE);
    const actor = await resolveStaffSession(token);
    if (!actor || !token) throw sessionUnavailable();
    const method = (request.method ?? 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !staffXsrfMatches(token, header(request, STAFF_XSRF_HEADER)))
      throw new UiError(403, 'csrf.invalid');
    request.actorId = actor.userId;
    request.staffActor = actor;
    request.staffSessionToken = token;
    return true;
  }
}

/**
 * As in the source, a UI read re-resolves the session after it runs, so a revocation that lands
 * during the read never returns data to the revoked session.
 */
export async function staffStillSignedIn(request: UiRequest, actor: StaffSessionActor): Promise<void> {
  const current = await resolveStaffSession(cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE));
  if (!current || current.userId !== actor.userId || current.firmId !== actor.firmId || current.generation !== actor.generation)
    throw sessionUnavailable();
}

const STAFF_ENTRY = '/ui/app';

async function endStaffSession(request: UiRequest, reply: UiReply, redirect: boolean) {
  reply.header('cache-control', 'no-store');
  const token = cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE);
  const actor = await resolveStaffSession(token);
  if (!actor || !token) throw sessionUnavailable();
  if (!staffXsrfMatches(token, header(request, STAFF_XSRF_HEADER))) throw new UiError(403, 'csrf.invalid');
  await revokeStaffSession(actor.sessionId);
  reply.header('set-cookie', clearedCookies());
  return redirect ? reply.redirect('/', 302) : reply.code(204).send();
}

// Keep entry same-origin. Navigation does not sign anyone in or redirect to
// an arbitrary return URL; the Angular staff guard remains authoritative.
@ApiExcludeController()
@Controller('/')
export class StaffRootController {
  @Get()
  @Public('Redirects to the UI entry and reads nothing.')
  home(@Res() reply: UiReply) {
    return reply.header('cache-control', 'no-store').redirect(STAFF_ENTRY, 302);
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui')
export class StaffSessionController {
  @Get('session')
  @SelfChecked('staff-session', 'Resolves the session in the handler, which also issues the XSRF cookie.')
  async session(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const token = cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE);
    const actor = await resolveStaffSession(token);
    if (!actor || !token) throw sessionUnavailable();
    reply.header('set-cookie', `${STAFF_XSRF_COOKIE}=${staffXsrfToken(token)}; Path=/; SameSite=Strict${secure()}`);
    return {
      userId: actor.userId, firmId: actor.firmId, generation: actor.generation, staff: actor.staff,
      ...(actor.displayName ? { displayName: actor.displayName } : {}), email: actor.email,
      microsoftAccount: !developmentIdentityEnabled() && process.env.AUTH_PROVIDER === 'entra',
    };
  }

  @Post('sign-out')
  @SelfChecked('staff-session', 'Requires the session and XSRF token before revoking.')
  async signOut(@Req() request: UiRequest, @Res() reply: UiReply) {
    return endStaffSession(request, reply, false);
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('auth')
export class StaffSignInController {
  @Get('landing')
  @Public('Reads any session itself and redirects to the entry or the refusal page.')
  async landing(@Req() request: UiRequest, @Res() reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const token = cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE);
    if (!token) return reply.redirect(STAFF_ENTRY, 302);
    const identity = await resolveStaffSession(token);
    return reply.redirect(identity?.staff ? STAFF_ENTRY : '/auth/access-not-assigned', 302);
  }

  @Post('sign-out')
  @SelfChecked('staff-session', 'Requires the session and XSRF token before revoking.')
  async staffSignOut(@Req() request: UiRequest, @Res() reply: UiReply) {
    return endStaffSession(request, reply, true);
  }

  /**
   * Starts sign-in, as in the source application. With the development identity enabled it signs
   * in the seeded fixture identity; otherwise, when Microsoft web sign-in is configured, it starts
   * the OIDC authorization code flow; with neither, it answers 503 rather than pretending to work.
   */
  @Get('sign-in')
  @Public('Starts staff sign-in.')
  async signIn(@Query('returnUrl') returnUrl: unknown, @Res() reply: UiReply) {
    reply.header('cache-control', 'no-store');
    if (!developmentIdentityEnabled()) {
      const config = staffOidcConfig();
      if (!config)
        return reply.code(503).header('content-type', 'application/problem+json')
          .send(JSON.stringify({ title: 'Microsoft sign-in is not configured for this deployment.', status: 503 }));
      const started = beginStaffOidcSignIn(config, returnUrl);
      return reply.header('set-cookie', staffOidcStateCookie(started.stateCookie)).redirect(started.location, 302);
    }
    let session: Awaited<ReturnType<typeof createStaffSession>>;
    try { session = await createStaffSession(fixtureUser); }
    catch { return reply.code(503).header('content-type', 'application/problem+json').send(JSON.stringify({ title: 'The configured development identity is unavailable.', status: 503 })); }
    return reply.header('set-cookie', sessionCookies(session.sessionToken, session.expiresAt)).redirect(localReturnUrl(returnUrl), 302);
  }

  /** A signed-in person proves again who they are, before signing a report (docs/parity D-P77). */
  @Get('confirm-identity')
  @SelfChecked('staff-session', 'Requires a live session; the answer is recorded for that session only.')
  async confirmIdentity(@Req() request: UiRequest, @Query('returnUrl') returnUrl: unknown, @Res() reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = await resolveStaffSession(cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE));
    if (!actor) throw sessionUnavailable();
    const config = developmentIdentityEnabled() ? null : staffOidcConfig(), context = confirmationContext();
    if (!config || !context)
      return reply.code(503).header('content-type', 'application/problem+json')
        .send(JSON.stringify({ title: 'Multi-factor confirmation is not configured for this deployment.', status: 503 }));
    const started = beginStaffOidcSignIn(config, returnUrl, Date.now(), { userId: actor.userId, sessionId: actor.sessionId, context });
    return reply.header('set-cookie', staffOidcStateCookie(started.stateCookie)).redirect(started.location, 302);
  }

  /** Microsoft returns here with the authorization code; the one-time state cookie is always cleared. */
  @Get('signin-oidc')
  @Public('Microsoft sign-in return; verifies the one-time state cookie.')
  async signInCallback(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res() reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const config = developmentIdentityEnabled() ? null : staffOidcConfig();
    const failed = (cookies: string[]) => reply.header('set-cookie', cookies).code(401).header('content-type', 'text/plain; charset=utf-8')
      .send('Microsoft sign-in could not be completed. Please try again.');
    if (!config) return failed([clearedStaffOidcStateCookie()]);
    const outcome = await completeStaffOidcSignIn(config, cookieFromHeader(header(request, 'cookie'), STAFF_OIDC_STATE_COOKIE), query);
    if (outcome.kind === 'not-assigned') return reply.header('set-cookie', clearedStaffOidcStateCookie()).redirect('/auth/access-not-assigned', 302);
    if (outcome.kind === 'failed') return failed([clearedStaffOidcStateCookie()]);
    if (outcome.kind === 'confirmed') {
      const actor = await resolveStaffSession(cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE));
      if (actor?.sessionId !== outcome.sessionId || actor.userId !== outcome.userId) return failed([clearedStaffOidcStateCookie()]);
      await confirmStaffIdentity(actor.sessionId);
      return reply.header('set-cookie', clearedStaffOidcStateCookie()).redirect(outcome.returnUrl, 302);
    }
    if (outcome.kind === 'setup')
      return reply.header('set-cookie', [setupTicketCookie(issueSetupTicket(config, outcome.ticket)), clearedStaffOidcStateCookie()])
        .redirect(SETUP_ROUTE, 302);
    let session: Awaited<ReturnType<typeof createStaffSession>>;
    try { session = await createStaffSession(outcome.userId); }
    catch { return reply.header('set-cookie', clearedStaffOidcStateCookie()).redirect('/auth/access-not-assigned', 302); }
    return reply.header('set-cookie', [...sessionCookies(session.sessionToken, session.expiresAt), clearedStaffOidcStateCookie()])
      .redirect(outcome.returnUrl, 302);
  }

  @Get('access-not-assigned')
  @Public('Static refusal page.')
  accessNotAssigned(@Res() reply: UiReply) {
    return reply.header('cache-control', 'no-store').code(403).header('content-type', 'text/html; charset=utf-8').send(ACCESS_NOT_ASSIGNED_PAGE);
  }
}
