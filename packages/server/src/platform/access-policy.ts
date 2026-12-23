import { SetMetadata } from '@nestjs/common';

/*
 * The declarations only. This file imports nothing of the application, so any controller can use it without a cycle;
 * access-policy-guard.ts reads them.
 */

/** Who may reach a route. Every HTTP route resolves to exactly one of these; a route without one is refused. */
export type AccessClass = 'staff-session' | 'internal-identity' | 'internal-engagement' | 'portal-session'
  | 'staff-or-portal' | 'portal-upload' | 'setup' | 'public';
export type AccessPolicy = { access: AccessClass; reason?: string };

export const ACCESS_POLICY = 'auditsphere:access-policy';

/** A route anyone may call. The reason is required and the list of public routes is reviewed by test. */
export const Public = (reason: string) => SetMetadata(ACCESS_POLICY, { access: 'public', reason } satisfies AccessPolicy);

/**
 * A restricted route whose handler or service makes the access check itself, because a guard would answer differently
 * from the route's contract. The reason says where the check is.
 */
export const SelfChecked = (access: Exclude<AccessClass, 'public'>, reason: string) =>
  SetMetadata(ACCESS_POLICY, { access, reason } satisfies AccessPolicy);
