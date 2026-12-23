import { ForbiddenException, Injectable, Logger, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { ACCESS_POLICY, type AccessClass, type AccessPolicy } from './access-policy.js';
import { InternalGuard, InternalIdentityGuard } from './auth.js';
import { StaffSessionGuard } from './staff-session-controller.js';

/** A declared authentication guard is itself the policy of the routes it covers. */
const BY_GUARD = new Map<unknown, AccessClass>([
  [StaffSessionGuard, 'staff-session'],
  [InternalIdentityGuard, 'internal-identity'],
  [InternalGuard, 'internal-engagement'],
]);

export function guardAccessOf(target: object): AccessClass | undefined {
  const guards = (Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[];
  for (const guard of guards) {
    const access = BY_GUARD.get(typeof guard === 'function' ? guard : (guard as object).constructor);
    if (access) return access;
  }
  return undefined;
}

/** The handler's declaration wins over the controller's; at each level an explicit policy wins over a guard. */
export function accessPolicyOf(controller: object, handler: object): AccessPolicy | undefined {
  for (const target of [handler, controller]) {
    const declared = Reflect.getMetadata(ACCESS_POLICY, target) as AccessPolicy | undefined;
    if (declared) return declared;
    const access = guardAccessOf(target);
    if (access) return { access };
  }
  return undefined;
}

/**
 * The application-wide gate. It only refuses routes that declare nothing; authentication stays with the guard or check
 * each route declares, so no session is resolved twice.
 */
@Injectable()
export class AccessPolicyGuard implements CanActivate {
  private readonly logger = new Logger('AccessPolicy');

  canActivate(context: ExecutionContext): boolean {
    // The realtime gateway authenticates when a client joins. Nothing else is served over another transport.
    if (context.getType() === 'ws') return true;
    if (context.getType() === 'http' && accessPolicyOf(context.getClass(), context.getHandler())) return true;
    // Names only: no header, cookie, parameter or body reaches the log.
    this.logger.error(`Refused ${context.getClass().name}.${context.getHandler().name}: it declares no access policy`);
    throw new ForbiddenException('Access is not permitted');
  }
}
