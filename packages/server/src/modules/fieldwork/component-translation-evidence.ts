import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ComponentTranslation, ConsolidationScope, ExternalPack, Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';
import { componentBridge, translationPurpose } from './component-bridge.js';
import { translationObservation } from './consolidation-translation.js';
import { verify } from './pack-integrity.js';

export const foreignMethod = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1';
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
type Basis = ConsolidationScope & { period: { startDate: Date; endDate: Date } };
const day = (date: Date) => date.toISOString().slice(0, 10);
export const translationInput = z.strictObject({
  expectedGroupRevision: z.int().positive(),
  expectedPackDigest: z.string().regex(/^[a-f0-9]{64}$/),
  selections: z.array(z.strictObject({
    lineId: z.uuid().toLowerCase(),
    purpose: z.literal('TRANSACTION').optional(),
    rateDate: z.iso.date().refine(s => !s.startsWith('0000-')),
    evidence: z.string().max(2000).trim().min(1),
  })).max(500),
});

const saved = z.object({ groupRevision: z.int(), packDigest: z.string(),
  lines: z.array(z.object({ id: z.uuid(), purpose: z.string(), rateDate: z.iso.date(), evidence: z.string().nullable() })).max(500) });

async function packBasis(tx: Prisma.TransactionClient, scope: Basis, pack: ExternalPack) {
  if (scope.method !== foreignMethod || (scope.openingBasis !== 'INITIAL_CONSOLIDATION' &&
      !(scope.openingBasis === 'APPROVED_PRIOR_SCOPE' && scope.priorScopeVersionId && scope.openingRunHash)) ||
    scope.translationRateType !== 'CLOSING' || scope.translationRateDate?.getTime() !== scope.period.endDate.getTime() ||
    !scope.exchangeRateSetVersionId || !scope.translationPolicyVersionId || pack.reportingCurrency === scope.reportingCurrency)
    throw blocked('Translation requires a supported foreign consolidation with a period-end closing rate.');
  const basis = await translationObservation(tx, scope);
  if (basis.blocker || !basis.observationId) throw blocked(basis.blocker ?? 'Missing closing observation.');
  const source = verify(pack);
  const taxonomy = z.uuid().safeParse(pack.taxonomyVersion);
  if (!taxonomy.success) throw blocked('Pin an approved taxonomy version ID in the external pack.');
  const sections = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: taxonomy.data,
    taxonomyVersion: { firmId: scope.firmId, status: 'APPROVED' }, code: { in: source.map(l => l.taxonomyCode) } },
    select: { code: true, statementSection: true } });
  return { source, sections: new Map(sections.map(s => [s.code, s.statementSection])),
    setId: scope.exchangeRateSetVersionId, closingId: basis.observationId };
}

export async function translationChoices(tx: Prisma.TransactionClient, scope: Basis, pack: ExternalPack) {
  const { source, sections, setId, closingId } = await packBasis(tx, scope, pack);
  const observations = await tx.currencyObservation.findMany({ where: { configurationId: setId,
    fromCurrency: pack.reportingCurrency, toCurrency: scope.reportingCurrency,
    OR: [{ id: closingId }, { rateType: 'HISTORICAL', rateDate: { lte: scope.period.endDate } },
      { rateType: { in: ['AVERAGE', 'TRANSACTION'] }, rateDate: { gte: scope.period.startDate, lte: scope.period.endDate } }] },
    orderBy: [{ rateDate: 'desc' }, { rateType: 'asc' }], take: 1001 });
  if (observations.length > 1000 || !observations.some(r => r.id === closingId))
    throw blocked('Check the approved rate set and component currency.');
  return { status: 'DRAFT', scopeId: scope.id, groupRevision: scope.groupRevision, packDigest: pack.packDigest,
    fromCurrency: pack.reportingCurrency, toCurrency: scope.reportingCurrency,
    lines: source.map(l => ({ ...l, purpose: translationPurpose(sections.get(l.taxonomyCode)) })),
    rates: observations.map(r => ({ purpose: r.rateType, rateDate: day(r.rateDate), rate: r.rate.toFixed(6) })) };
}

const openingSource = z.strictObject({ scopeId: z.uuid(), componentId: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/), closingReserve: z.literal('0.000000') });

async function openingEvidence(tx: Prisma.TransactionClient, scope: Basis, componentId: string) {
  if (!scope.openingRunHash) return { version: 'INITIAL_EXTERNAL_TRANSLATION_V1' };
  const opening = { version: 'ZERO_OPENING_TRANSLATION_V1', openingRunHash: scope.openingRunHash };
  const [row] = await tx.$queryRaw<{ legacy: boolean; source: unknown }[]>`
    SELECT EXISTS (SELECT FROM "ComponentTranslation" WHERE "componentId" = ${componentId}::uuid
      AND NOT ("resultJson"::jsonb ? 'openingSource')) AS legacy,
      component_opening_source(${componentId}::uuid) AS source`;
  // Only an immutable pre-migration submission can take the original byte-for-byte replay path.
  if (row?.legacy) return opening;
  const source = openingSource.safeParse(row?.source);
  if (!source.success || source.data.scopeId !== scope.priorScopeVersionId)
    throw blocked('A matching approved prior translation with a zero closing reserve is required for this component.');
  return { ...opening, openingSource: source.data };
}

export async function translatePack(tx: Prisma.TransactionClient, scope: Basis, componentId: string, pack: ExternalPack,
  body: z.infer<typeof translationInput>) {
  const scopeId = scope.id;
  const { source, sections, setId, closingId } = await packBasis(tx, scope, pack);
  const rates = await tx.currencyObservation.findMany({ where: { configurationId: setId,
    fromCurrency: pack.reportingCurrency, toCurrency: scope.reportingCurrency,
    rateDate: { in: [scope.period.endDate, ...body.selections.map(s => new Date(s.rateDate))] } } });
  const closing = rates.find(r => r.id === closingId);
  if (!closing) throw blocked('The component currency must match the approved policy.');
  const result = { ...await openingEvidence(tx, scope, componentId), scopeId, componentId, groupRevision: scope.groupRevision,
    packId: pack.id, packDigest: pack.packDigest, taxonomyVersion: pack.taxonomyVersion, mappingVersion: pack.mappingVersion,
    policyId: scope.translationPolicyVersionId, setId: scope.exchangeRateSetVersionId,
    fromCurrency: pack.reportingCurrency, toCurrency: scope.reportingCurrency, closingObservationId: closing.id,
    closingRate: closing.rate.toFixed(6), closingDate: day(closing.rateDate),
    ...componentBridge(source, sections, closing, rates,
      body.selections, day(scope.period.startDate)) };
  const resultJson = JSON.stringify(result);
  return { result, resultJson, digest: createHash('sha256').update(resultJson).digest('hex') };
}

export async function replayTranslation(tx: Prisma.TransactionClient, scope: Basis, pack: ExternalPack, row: ComponentTranslation) {
  const stale = () => new UiError(409, 'generation.stale', 'The retained translation does not match the current component.');
  const stored = saved.safeParse(JSON.parse(row.resultJson));
  if (!stored.success) throw stale();
  const input = translationInput.safeParse({
    expectedGroupRevision: stored.data.groupRevision, expectedPackDigest: stored.data.packDigest,
    selections: stored.data.lines.flatMap(l => l.evidence === null ? [] :
      [{ lineId: l.id, rateDate: l.rateDate, evidence: l.evidence,
        ...(l.purpose === 'TRANSACTION' && { purpose: l.purpose }) }]),
  });
  if (!input.success || input.data.expectedGroupRevision !== scope.groupRevision ||
    input.data.expectedPackDigest !== pack.packDigest || pack.scopeId !== scope.id || pack.firmId !== scope.firmId) throw stale();
  const rebuilt = await translatePack(tx, scope, row.componentId, pack, input.data);
  if (rebuilt.digest !== row.digest || rebuilt.resultJson !== row.resultJson) throw stale();
  return rebuilt.result;
}
