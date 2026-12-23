import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { criticalConfirmationCompletionEvidence } from '../fieldwork/public.js';

export const CONFIRMATION_OPINION_EFFECTS = ['QUALIFIED', 'DISCLAIMER'] as const;
const EFFECT_LABELS: Readonly<Record<string, string>> = { QUALIFIED: 'a qualified opinion', DISCLAIMER: 'a disclaimer of opinion' };

const sameCases = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && [...left].sort().every((id, index) => id === right[index]);

/**
 * R23-D05: Critical confirmation replies and the latest Partner clearance, read together. The clearance holds only
 * while it names exactly the Critical cases still without a reply and none of them awaits an outcome or review.
 */
export async function confirmationClearance(tx: Prisma.TransactionClient, scope: Scope) {
  const { firmId, clientId, engagementId } = scope;
  const [evidence, clearance] = await Promise.all([
    criticalConfirmationCompletionEvidence(tx, scope),
    tx.auditPartnerClearance.findFirst({
      where: { firmId, clientId, engagementId }, orderBy: [{ version: 'desc' }, { id: 'desc' }],
      select: { id: true, summaryReviewMemorandumId: true, unresolvedCriticalCaseIds: true, opinionEffect: true },
    }),
  ]);
  const current = !!clearance && evidence.awaitingCriticalCount === 0 &&
    sameCases(clearance.unresolvedCriticalCaseIds, evidence.unresolvedCriticalCaseIds);
  return { evidence, clearance, current };
}

/**
 * Why Critical confirmations stop this opinion, or null. A missing reply blocks every opinion except the qualified
 * opinion or disclaimer the Partner recorded for exactly those cases. R23-D09 separately requires the quality review.
 */
export async function confirmationOpinionBlocker(tx: Prisma.TransactionClient, scope: Scope, opinionType: string | null) {
  const { evidence, clearance, current } = await confirmationClearance(tx, scope);
  const effect = clearance?.opinionEffect ?? null;
  if (!evidence.unresolvedCriticalCount && !effect) return null;
  if (!effect) return 'Resolve all Critical third-party confirmations first, or have the Partner record the effect of the missing replies on the opinion.';
  if (!current) return 'Critical confirmations changed after the Partner recorded their effect on the opinion. Record the Partner clearance again.';
  if (opinionType !== effect) return `The Partner recorded that the missing Critical confirmations require ${EFFECT_LABELS[effect]}. No other opinion can be issued.`;
  return null;
}
