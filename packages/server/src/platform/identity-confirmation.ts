import type { Prisma } from '../generated/prisma/client.js';
import { UiError } from './ui-errors.js';

/**
 * R23-D06: before a Partner signs an audit report, Microsoft confirms the person again with multi-factor sign-in (a
 * Conditional Access authentication context). The session remembers when, for a short time.
 */
const CONFIRMATION_LASTS_MS = 15 * 60_000;
export const confirmationContext = (env: Record<string, string | undefined> = process.env): string | null => env.ENTRA_SIGNING_AUTH_CONTEXT || null;

export async function requireConfirmedIdentity(client: Pick<Prisma.TransactionClient, 'staffSession'>, sessionId: string, now = new Date()): Promise<void> {
  const at = (await client.staffSession.findUnique({ where: { id: sessionId }, select: { identityConfirmedAt: true } }))?.identityConfirmedAt;
  if (!at || at > now || now.getTime() - at.getTime() >= CONFIRMATION_LASTS_MS)
    throw new UiError(400, 'identity.confirmation-required', 'Confirm that it is you with multi-factor sign-in, then sign the report.');
}
