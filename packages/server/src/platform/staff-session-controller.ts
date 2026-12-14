import { CanActivate, Controller, ExecutionContext, Get, Injectable, Post, Query, Req, Res, UseFilters } from '@nestjs/common';
import { UiError, UiErrorFilter } from './ui-errors.js';
import { ApiExcludeController } from '@nestjs/swagger';
import { fixtureUser } from './auth.js';
import {
  STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE, STAFF_XSRF_HEADER, cookieFromHeader, createStaffSession, localReturnUrl,
  resolveStaffSession, revokeStaffSession, staffXsrfMatches, staffXsrfToken,
} from './staff-session.js';
import type { StaffSessionActor } from './staff-session.js';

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

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui')
export class StaffSessionController {
  @Get('session')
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
  async signOut(@Req() request: UiRequest, @Res() reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const token = cookieFromHeader(header(request, 'cookie'), STAFF_SESSION_COOKIE);
    const actor = await resolveStaffSession(token);
    if (!actor || !token) throw sessionUnavailable();
    if (!staffXsrfMatches(token, header(request, STAFF_XSRF_HEADER))) throw new UiError(403, 'csrf.invalid');
    await revokeStaffSession(actor.sessionId);
    return reply.header('set-cookie', clearedCookies()).code(204).send();
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('auth')
export class StaffSignInController {
  /**
   * Development identity sign-in, as in the source application: signs in the seeded fixture
   * identity and returns to a same-origin destination. Production Microsoft sign-in (server-side
   * OIDC code flow) is not yet ported, so it answers 503 rather than pretending to work.
   */
  @Get('sign-in')
  async signIn(@Query('returnUrl') returnUrl: unknown, @Res() reply: UiReply) {
    reply.header('cache-control', 'no-store');
    if (!developmentIdentityEnabled())
      return reply.code(503).header('content-type', 'application/problem+json')
        .send(JSON.stringify({ title: 'Microsoft sign-in is not configured for this deployment.', status: 503 }));
    let session: Awaited<ReturnType<typeof createStaffSession>>;
    try { session = await createStaffSession(fixtureUser); }
    catch { return reply.code(503).header('content-type', 'application/problem+json').send(JSON.stringify({ title: 'The configured development identity is unavailable.', status: 503 })); }
    return reply.header('set-cookie', sessionCookies(session.sessionToken, session.expiresAt)).redirect(localReturnUrl(returnUrl), 302);
  }
}

