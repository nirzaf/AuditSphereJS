import { applyDecorators, Injectable, SetMetadata, UseGuards, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ACCESS_POLICY, type AccessPolicy } from './access-policy.js';
import { portalSessionTokenFromCookieHeader, resolvePortalSession } from './portal-auth.js';

export type PortalRequest = { headers: { cookie?: string; origin?: string; 'x-csrf-token'?: string }; portalToken?: string };
/** Answers the session token once the request has passed, or throws the route's own refusal. */
export type PortalCheck<R extends PortalRequest = PortalRequest> = (request: R) => Promise<string>;

const PORTAL_CHECK = 'auditsphere:portal-check';

/** The read check: a live portal session that has completed its first password. It changes nothing. */
export const livePortalSession: PortalCheck = async request => {
  const token = portalSessionTokenFromCookieHeader(request.headers.cookie) ?? '';
  await resolvePortalSession(token);
  return token;
};

@Injectable()
export class PortalSessionGuard implements CanActivate {
  private readonly reflector = new Reflector();

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const check = this.reflector.getAllAndOverride<PortalCheck>(PORTAL_CHECK, [context.getHandler(), context.getClass()]);
    const request = context.switchToHttp().getRequest<PortalRequest>();
    request.portalToken = await check(request);
    return true;
  }
}

/**
 * A portal route checked before its handler runs. `check` holds the route's origin, CSRF and session checks in the order
 * it answers them; the handler reads `request.portalToken`, and services still enforce client scope.
 */
export const PortalSession = <R extends PortalRequest>(check?: PortalCheck<R>) => applyDecorators(
  SetMetadata(ACCESS_POLICY, { access: 'portal-session' } satisfies AccessPolicy),
  SetMetadata(PORTAL_CHECK, check ?? livePortalSession),
  UseGuards(PortalSessionGuard),
);
