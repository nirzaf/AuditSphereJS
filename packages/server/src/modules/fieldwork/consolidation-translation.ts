import type { ConsolidationScope, Prisma } from '../../generated/prisma/client.js';

type TranslationBasis = Pick<ConsolidationScope, 'firmId' | 'reportingCurrency' | 'exchangeRateSetVersionId' |
  'translationPolicyVersionId' | 'translationRateDate' | 'translationRateType'>;

/** Approved observations are immutable and unique by set, pair, date and purpose. */
export async function translationObservation(tx: Prisma.TransactionClient, scope: TranslationBasis) {
  const { firmId, reportingCurrency, exchangeRateSetVersionId, translationPolicyVersionId,
    translationRateDate, translationRateType } = scope;
  if (!exchangeRateSetVersionId || !translationPolicyVersionId || !translationRateDate ||
    !['CLOSING', 'AVERAGE', 'HISTORICAL'].includes(translationRateType))
    return { blocker: 'Foreign-currency consolidation requires an approved rate set, policy, date and rate type.' };

  const policy = await tx.currencyConfiguration.findFirst({
    where: { id: translationPolicyVersionId, firmId, kind: 'POLICY', presentationCurrency: reportingCurrency,
      approval: { isNot: null } },
    select: { functionalCurrency: true },
  });
  if (!policy?.functionalCurrency) return { blocker: 'Select an approved policy for the reporting currency.' };
  const observation = await tx.currencyObservation.findFirst({
    where: { configurationId: exchangeRateSetVersionId, fromCurrency: policy.functionalCurrency, toCurrency: reportingCurrency,
      rateDate: translationRateDate, rateType: translationRateType,
      configuration: { firmId, kind: 'SET', approval: { isNot: null } } },
    select: { id: true },
  });
  if (!observation) {
    const day = translationRateDate.toISOString().slice(0, 10);
    return { blocker: `Select an approved rate set with a direct ${translationRateType} rate from ${policy.functionalCurrency} to ${reportingCurrency} on ${day}.` };
  }
  return { blocker: null, observationId: observation.id };
}
