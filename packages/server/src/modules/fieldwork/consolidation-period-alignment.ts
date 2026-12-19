import type { Prisma } from '../../generated/prisma/client.js';

type Tx = Prisma.TransactionClient;

/** The scope reporting period and the accounting basis its component packages must share. */
export type ConsolidationPeriod = { startDate: Date; endDate: Date; basis: string };

/** The reporting period and accounting basis claimed by one pinned component. */
export type ComponentPeriodInput = { clientName: string; startDate: Date | string; endDate: Date | string; basis: string };
export type ComponentPeriodClaim = ComponentPeriodInput & { componentId: string };

const day = (value: Date | string) => typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
const basisOf = (value: string) => value.trim().toUpperCase();

/**
 * AC-36 / M3-08: a component may only be consolidated into the period and accounting basis it reports.
 * Every message names both sides of the comparison so the user can fix the exact input.
 */
export function componentPeriodAlignmentReason(scope: ConsolidationPeriod, claim: ComponentPeriodInput): string | null {
  const sameDates = day(claim.startDate) === day(scope.startDate) && day(claim.endDate) === day(scope.endDate);
  const sameBasis = basisOf(claim.basis) === basisOf(scope.basis);
  if (sameDates && sameBasis) return null;
  const differences: string[] = [];
  if (!sameDates) differences.push(`period ${day(claim.startDate)} to ${day(claim.endDate)} instead of ${day(scope.startDate)} to ${day(scope.endDate)}`);
  if (!sameBasis) differences.push(`accounting basis "${claim.basis.trim()}" instead of "${scope.basis.trim()}"`);
  return `Component "${claim.clientName}" has an incompatible reporting period: it reports ${differences.join(' and ')}. No professionally approved alignment evidence is recorded for this component period.`;
}

/** Combines the precise reasons for every component whose period does not align with the scope. */
export function componentPeriodAlignmentBlocker(scope: ConsolidationPeriod, claims: ComponentPeriodClaim[]): string | null {
  const reasons = claims
    .map(claim => componentPeriodAlignmentReason(scope, claim))
    .filter((reason): reason is string => reason !== null);
  return reasons.length ? reasons.join(' ') : null;
}

/** Period claims for every pin on the scope, from the external pack or validated internal package source. */
export async function componentPeriodClaims(tx: Tx, scopeId: string): Promise<ComponentPeriodClaim[]> {
  return tx.$queryRaw<ComponentPeriodClaim[]>`
    SELECT c.id AS "componentId", cl.name AS "clientName",
      CASE WHEN c."packId" IS NOT NULL THEN to_char(e."periodStart", 'YYYY-MM-DD') ELSE coalesce(v."periodStart", '') END AS "startDate",
      CASE WHEN c."packId" IS NOT NULL THEN to_char(e."periodEnd", 'YYYY-MM-DD') ELSE coalesce(v."periodEnd", '') END AS "endDate",
      CASE WHEN c."packId" IS NOT NULL THEN coalesce(e.framework, '') ELSE coalesce(v."periodBasis", '') END AS basis
    FROM "ComponentPin" c
    JOIN "Client" cl ON cl.id = c."clientId"
    LEFT JOIN "ExternalPack" e ON e.id = c."packId"
    LEFT JOIN validated_component_packages v ON v."packageId" = c."packageId"
    WHERE c."scopeId" = ${scopeId}::uuid
    ORDER BY cl.name ASC, c.id ASC
  `;
}

/** Reads the current pin period claims and returns one precise blocker message (or null). */
export async function readComponentPeriodBlocker(tx: Tx, scopeId: string, scope: ConsolidationPeriod): Promise<string | null> {
  return componentPeriodAlignmentBlocker(scope, await componentPeriodClaims(tx, scopeId));
}
