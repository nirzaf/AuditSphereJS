import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { archiveContentState } from '../governance/public.js';

// Before final release, the authorized signature can already have closed assembly.
export async function withinAssemblyWindow(tx: Prisma.TransactionClient, scope: Scope, state: string) {
  return state !== 'DELIVERABLE_RELEASE' || await archiveContentState(tx, scope) === 'WRITABLE';
}

export async function requireAssemblyWindow(tx: Prisma.TransactionClient, scope: Scope, state: string) {
  if (!await withinAssemblyWindow(tx, scope, state))
    throw new UiError(409, 'protected-state.denied', 'The signed report assembly window is closed or cannot be verified.');
}
