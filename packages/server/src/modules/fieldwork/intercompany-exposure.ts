import type { IntercompanyMatch } from '../../generated/prisma/client.js';
import { Decimal6 } from '../../platform/decimal6.js';

type Source = Pick<IntercompanyMatch, 'sellerClientId' | 'buyerClientId' | 'periodCode' | 'currency' |
  'accountNature' | 'sellerTaxonomyCode' | 'buyerTaxonomyCode' | 'transactionReference'>;

// A grouping label, evidence note or revised amount cannot create a new source in this perimeter.
export function matchSource(scopeId: string, source: Source) {
  const { sellerClientId, buyerClientId, periodCode, currency, accountNature,
    sellerTaxonomyCode, buyerTaxonomyCode, transactionReference } = source;
  return { scopeId, sellerClientId, buyerClientId, periodCode, currency, accountNature,
    sellerTaxonomyCode, buyerTaxonomyCode, transactionReference };
}

type LinkedLine = { intercompanyMatchId: string | null; debit: string; credit: string };

/** Debit and credit represent the two sides of an elimination. Never net them against each other. */
export function fitsMatchAmounts(lines: readonly LinkedLine[], limits: ReadonlyMap<string, Decimal6>): boolean {
  const totals = new Map<string, { debit: Decimal6; credit: Decimal6 }>();
  for (const { intercompanyMatchId: id, debit, credit } of lines) {
    if (!id) continue;
    const limit = limits.get(id);
    if (!limit) return false;
    const used = totals.get(id) ?? { debit: Decimal6.zero(), credit: Decimal6.zero() };
    used.debit = used.debit.add(Decimal6.from(debit));
    used.credit = used.credit.add(Decimal6.from(credit));
    if (used.debit.compare(limit) > 0 || used.credit.compare(limit) > 0) return false;
    totals.set(id, used);
  }
  return true;
}
