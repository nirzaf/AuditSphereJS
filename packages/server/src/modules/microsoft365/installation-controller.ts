import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { db } from '../../platform/db.js';
import {
  SETUP_COOKIE, clearedSetupTicketCookie, installationOptions, readSetupTicket, setupXsrfToken,
} from '../../platform/setup-identity.js';
import { staffOidcConfig } from '../../platform/staff-oidc-config.js';
import {
  STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE, STAFF_XSRF_HEADER, cookieFromHeader, resolveStaffSession, staffXsrfToken,
} from '../../platform/staff-session.js';
import { SETUP_LOGIN_MESSAGE, isSetupLoginRefusal } from '../../platform/setup-login.js';
import { bootstrapInstallation, installationStatus, SCOPE_DENIED, type InstallationIdentity, type InstallationRefusal } from './installation.js';
import { SelfChecked } from '../../platform/access-policy.js';

type SetupRequest = { id?: string; headers: Record<string, string | string[] | undefined>; log?: { error(value: unknown, message: string): void } };
type SetupReply = { code(status: number): SetupReply; header(name: string, value: string | string[]): SetupReply; send(value?: unknown): unknown };
type Caller = { identity: InstallationIdentity | null; xsrf: string };

const header = (request: SetupRequest, name: string) => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};
const secure = () => process.env.NODE_ENV === 'production' ? '; Secure' : '';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statusFor = (code: string) => code === 'scope.denied' ? 403 : code === 'session.unavailable' ? 401 : 400;

/**
 * The authenticated Microsoft identity for setup (source /api/setup group). The setup ticket issued at sign-in to the
 * approved, not yet bound identity comes first; an existing staff session contributes its user's mapped identity.
 */
async function caller(request: SetupRequest): Promise<Caller | null> {
  const cookies = header(request, 'cookie');
  const ticketValue = cookieFromHeader(cookies, SETUP_COOKIE);
  const ticket = readSetupTicket(staffOidcConfig(), ticketValue);
  if (ticket && ticketValue) return { identity: ticket, xsrf: setupXsrfToken(ticketValue) };
  const token = cookieFromHeader(cookies, STAFF_SESSION_COOKIE);
  const actor = await resolveStaffSession(token);
  if (!actor || !token) return null;
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { tenantId: true, entraObjectId: true, email: true, displayName: true } });
  if (!user?.tenantId || !user.entraObjectId) return { identity: null, xsrf: staffXsrfToken(token) };
  return { identity: { tenantId: user.tenantId, objectId: user.entraObjectId, email: user.email, displayName: user.displayName ?? '' }, xsrf: staffXsrfToken(token) };
}

const sameToken = (expected: string, received: string | undefined) =>
  typeof received === 'string' && /^[0-9a-f]{64}$/.test(received) && received === expected;

const field = (body: unknown, name: string): unknown => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const key = Object.keys(body).find(candidate => candidate.toLowerCase() === name);
  return key === undefined ? undefined : (body as Record<string, unknown>)[key];
};

/**
 * Initial installation endpoints (source ApiHost.Installation, docs/parity C03 and D-P55). Every answer is no-store
 * with no referrer; a fault answers 503 setup.unavailable so the operator signs in again to read the recorded state.
 */
@ApiExcludeController()
@Controller('api/setup')
export class InstallationSetupController {
  private async run(request: SetupRequest, reply: SetupReply, work: (caller: Caller & { identity: InstallationIdentity }) => Promise<unknown>) {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const refuse = (refusal: InstallationRefusal, status = statusFor(refusal.code)) =>
      reply.code(status).header('content-type', 'application/json; charset=utf-8').send(refusal);
    try {
      const current = await caller(request);
      if (!current) return refuse({ code: 'session.unavailable', message: 'Sign in again.' }, 401);
      if (!current.identity || !UUID.test(current.identity.tenantId) || !UUID.test(current.identity.objectId)) return refuse(SCOPE_DENIED, 403);
      return await work(current as Caller & { identity: InstallationIdentity });
    } catch (error) {
      if (isSetupLoginRefusal(error)) return refuse({ code: 'setup.operator-required', message: SETUP_LOGIN_MESSAGE }, 400);
      request.log?.error({ errorType: error instanceof Error ? error.name : typeof error, correlationId: request.id }, 'Installation request failed');
      return reply.code(503).header('content-type', 'application/json; charset=utf-8').send({
        code: 'setup.unavailable', message: 'Setup could not be confirmed. Sign in again to check the recorded state.', correlationId: request.id,
      });
    }
  }

  @Get('session')
  @SelfChecked('setup', 'Accepts the setup ticket or a staff session and checks the approved identity.')
  session(@Req() request: SetupRequest, @Res() reply: SetupReply) {
    return this.run(request, reply, async ({ identity, xsrf }) => {
      const result = await installationStatus(installationOptions(), identity.tenantId, identity.objectId);
      if (!result.ok) return reply.code(statusFor(result.refusal.code)).header('content-type', 'application/json; charset=utf-8').send(result.refusal);
      return reply.header('set-cookie', `${STAFF_XSRF_COOKIE}=${xsrf}; Path=/; SameSite=Strict${secure()}`)
        .code(200).header('content-type', 'application/json; charset=utf-8').send(result.value);
    });
  }

  @Post('bootstrap')
  @SelfChecked('setup', 'Accepts the setup ticket or a staff session and checks the approved identity.')
  bootstrap(@Req() request: SetupRequest, @Body() body: unknown, @Res() reply: SetupReply) {
    return this.run(request, reply, async ({ identity, xsrf }) => {
      const json = (status: number, value: unknown) => reply.code(status).header('content-type', 'application/json; charset=utf-8').send(value);
      if (!sameToken(xsrf, header(request, STAFF_XSRF_HEADER))) return json(403, { code: 'csrf.invalid', message: 'Refresh setup and review again.' });
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { code: 'request.invalid', message: 'The request could not be completed.' });
      const proof = field(body, 'proof'), reviewed = field(body, 'reviewed');
      const result = await bootstrapInstallation(installationOptions(), identity, typeof proof === 'string' ? proof : '', reviewed === true);
      if (!result.ok) return json(statusFor(result.refusal.code), result.refusal);
      // The ticket is spent: the bound administrator signs in afresh to receive an application session.
      return reply.header('set-cookie', clearedSetupTicketCookie()).code(200).header('content-type', 'application/json; charset=utf-8')
        .send({ completed: true, requiresFreshSignIn: true });
    });
  }
}
