import type { IntercompanyMatch, Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { reviewedPackageLines } from '../reporting/public.js';

type Tx = Prisma.TransactionClient;
type Match = Pick<IntercompanyMatch, 'sellerClientId' | 'buyerClientId' | 'sellerTaxonomyCode' | 'buyerTaxonomyCode' | 'periodCode'>;

export async function internalMatchCodes(tx: Tx, actor: StaffSessionActor, scopeId: string, clients?: string[]) {
  const pins = await tx.componentPin.findMany({ where: { scopeId, packageId: { not: null }, approval: { isNot: null },
    ...(clients && { clientId: { in: clients } }) }, orderBy: { clientId: 'asc' }, take: 501,
    select: { packageId: true, packageHash: true, clientId: true, approval: { select: { partnerDecisionId: true } } } });
  const codes = new Set<string>();
  for (const pin of pins) {
    const decision = pin.approval?.partnerDecisionId;
    const lines = decision && pin.packageId && await reviewedPackageLines(tx, actor, pin.clientId, pin.packageId, decision, pin.packageHash);
    if (!lines) return null;
    for (const line of lines) codes.add(line.taxonomyCode);
  }
  return codes;
}

export async function requireMatchExposure(tx: Tx, actor: StaffSessionActor, scopeId: string, match: Match,
  sellerAmount: string, buyerAmount: string, matchId: string | null = null) {
  const { sellerClientId, buyerClientId, sellerTaxonomyCode, buyerTaxonomyCode, periodCode } = match;
  const codes = await internalMatchCodes(tx, actor, scopeId, [sellerClientId, buyerClientId]);
  if (!codes) throw new UiError(403, 'scope.denied');
  if (!codes.size) return;
  const [row] = await tx.$queryRaw<{ fits: boolean }[]>`
    SELECT internal_match_fits(${scopeId}::uuid, ${sellerClientId}::uuid, ${buyerClientId}::uuid,
      ${sellerTaxonomyCode}, ${buyerTaxonomyCode}, ${sellerAmount}::numeric, ${buyerAmount}::numeric,
      ${periodCode}, ${matchId}::uuid) AS fits`;
  if (!row?.fits) throw new UiError(400, 'reconciliation.rejected',
    'Check the approved perimeter, reporting period and remaining signed exposure on both accounts.');
}
