import { z } from 'zod';
import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';
import { foreignMethod } from './component-translation-evidence.js';

const observationId = z.guid();
const rateDate = z.iso.date();
const emptyId = '00000000-0000-0000-0000-000000000000';
const zero = '0.000000';
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const blocked = (reason: string) => new UiError(400, 'gate.blocked', reason);

type Basis = { method: string; reportingCurrency: string; openingBasis: string; priorScopeVersionId?: string | null; openingRunHash?: string | null; groupRevision: number };
export type Balance = { componentId: string; sourceLineId: string; taxonomyCode: string; amount: string; currency: string;
  packageHash: string; periodBasis: string; taxonomyVersion: string; mappingVersion: string;
  translation?: { digest: string; fromCurrency: string; observationId: string; rateDate: string; rate: string; purpose: string } };
export type Elimination = { id: string; taxonomyCode: string; amount: string; currency: string; side: 'SELLER' | 'BUYER' | '';
  kind: string; journalId: string | null; intercompanyMatchId: string | null };

// The v1 manifest records the adjustment kind and line ID, not the parent journal ID.
export type ManifestAdjustment = Omit<Elimination, 'journalId' | 'intercompanyMatchId'> & { journal: boolean };

export function calculateGroup(scope: Basis, balances: Balance[], eliminations: Elimination[]) {
  const manifest = calculateManifest(scope, balances, eliminations.map(e => ({ ...e, journal: !!e.journalId })));
  return { ...manifest, lines: [...balances, ...eliminations] };
}

export function calculateManifest(scope: Basis, balances: Balance[], eliminations: ManifestAdjustment[]) {
  const { method, reportingCurrency, openingBasis, groupRevision } = scope;
  const foreign = method === foreignMethod;
  const prior = openingBasis === 'APPROVED_PRIOR_SCOPE';
  if (prior ? !scope.priorScopeVersionId || !/^[0-9a-f-]{36}$/.test(scope.priorScopeVersionId) ||
    !scope.openingRunHash || !/^[a-f0-9]{64}$/.test(scope.openingRunHash) :
    openingBasis !== 'INITIAL_CONSOLIDATION' || scope.priorScopeVersionId || scope.openingRunHash)
    throw blocked('Invalid consolidation opening evidence.');
  const engineVersion = foreign
    ? prior ? 'auditsphere.consolidation-engine.fx.opening.v1' : 'auditsphere.consolidation-engine.fx.v1'
    : prior ? 'auditsphere.consolidation-engine.opening.v1' : 'auditsphere.consolidation-engine.v1';
  if (foreign ? !balances.some(b => b.translation) :
    method !== 'FULLY_OWNED_SAME_CURRENCY' || balances.some(b => b.translation))
    throw blocked('The consolidation method requires compatible reviewed inputs.');
  if (!/^[A-Z]{3}$/.test(reportingCurrency) || !openingBasis.trim() || !balances.length)
    throw blocked('An approved reporting currency and component balances are required.');
  if (!Number.isSafeInteger(groupRevision) || groupRevision < 1 || /[|\r\n]/.test(openingBasis))
    throw blocked('Invalid consolidation basis.');
  const amount = (value: string) => {
    if (!/^-?\d{1,13}\.\d{6}$/.test(value) || Decimal6.from(value).toString() !== value)
      throw blocked('Expected canonical six-place amounts.');
    return Decimal6.from(value);
  };
  const sources = new Set<string>();
  const observations = new Map<string, string>();
  const rateKeys = new Map<string, string>();
  const componentTranslations = new Map<string, Balance['translation']>();
  const rows: { code: string; component: string; adjustment: string; source: string; fields: string[] }[] = [];
  let total = Decimal6.zero();
  for (const b of balances) {
    // Compare database identities without rewriting the retained manifest.
    const componentKey = b.componentId.toLowerCase();
    const key = componentKey + '/' + b.sourceLineId.toLowerCase();
    if (!b.sourceLineId || b.sourceLineId === emptyId || sources.has(key) || b.currency !== reportingCurrency ||
        !/^[a-f0-9]{64}$/.test(b.packageHash) || !b.periodBasis || !b.taxonomyVersion || !b.mappingVersion)
      throw blocked('Each approved component needs unique source lines and current package metadata.');
    const fx = b.translation;
    if (foreign && b.taxonomyCode.toUpperCase() === 'CTA_RESERVE' && (!fx || b.sourceLineId !== 'CTA:' + fx.digest))
      throw blocked('Only a reviewed translation can supply the cumulative translation reserve.');
    if (fx && (!/^[a-f0-9]{64}$/.test(fx.digest) || !/^[A-Z]{3}$/.test(fx.fromCurrency) ||
      fx.fromCurrency === reportingCurrency || fx.observationId === emptyId || !observationId.safeParse(fx.observationId).success ||
      !rateDate.safeParse(fx.rateDate).success ||
      !['CLOSING', 'AVERAGE', 'HISTORICAL', 'TRANSACTION', 'OPENING'].includes(fx.purpose) || !amount(fx.rate).isPositive()))
      throw blocked('Invalid translation evidence.');
    // A component pins one reviewed translation. Rate observations vary by line.
    if (foreign) {
      if (!componentTranslations.has(componentKey)) componentTranslations.set(componentKey, fx);
      const pinned = componentTranslations.get(componentKey);
      if (pinned?.digest !== fx?.digest || pinned?.fromCurrency !== fx?.fromCurrency)
        throw blocked('Inconsistent component translation evidence.');
    }
    if (fx) {
      // A run has one approved rate set and reporting currency. Mirror CurrencyObservation's unique key.
      const id = fx.observationId.toLowerCase();
      const rateKey = [fx.fromCurrency, fx.rateDate, fx.purpose].join('/');
      const value = rateKey + '/' + fx.rate;
      if ((observations.has(id) && observations.get(id) !== value) ||
          (rateKeys.has(rateKey) && rateKeys.get(rateKey) !== id))
        throw blocked('Conflicting translation observation evidence.');
      observations.set(id, value);
      rateKeys.set(rateKey, id);
    }
    sources.add(key);
    total = total.add(amount(b.amount));
    rows.push({ code: b.taxonomyCode, component: b.componentId, adjustment: '', source: b.sourceLineId,
      fields: [b.componentId, '', b.taxonomyCode, b.sourceLineId, b.amount, zero, b.currency, '', '', '',
        b.packageHash, b.periodBasis, b.taxonomyVersion, b.mappingVersion,
        ...(fx ? [fx.fromCurrency, fx.digest, fx.observationId, b.componentId, fx.rateDate, fx.purpose, '', fx.rate]
          : [b.currency, emptyId, emptyId, emptyId, '', '', '', zero])] });
  }
  const sides = new Set<string>();
  const unmatched = new Map<string, { kind: string; magnitude: bigint }>();
  for (const e of eliminations) {
    const adjustmentId = e.id.toLowerCase();
    const key = adjustmentId + '/' + e.side;
    if (foreign && e.taxonomyCode.toUpperCase() === 'CTA_RESERVE')
      throw blocked('The cumulative translation reserve cannot be an elimination.');
    if (e.currency !== reportingCurrency || sides.has(key) || (e.journal
      ? e.kind !== 'GROUP_JOURNAL' || e.side !== ''
      : (e.side !== 'SELLER' && e.side !== 'BUYER') || !['RECEIVABLE_PAYABLE', 'REVENUE_EXPENSE', 'DIVIDEND', 'INVESTMENT_EQUITY'].includes(e.kind)))
      throw blocked('Invalid or duplicate elimination.');
    sides.add(key);
    const signed = amount(e.amount);
    // Automatic eliminations come from one approved matched amount. Journal lines can be split.
    if (!e.journal) {
      const first = unmatched.get(adjustmentId);
      const magnitude = signed.abs().minor;
      if (!first) unmatched.set(adjustmentId, { kind: e.kind, magnitude });
      else if (first.kind !== e.kind || first.magnitude !== magnitude)
        throw blocked('Inconsistent intercompany match pair.');
      else unmatched.delete(adjustmentId);
    }
    total = total.add(signed);
    rows.push({ code: e.taxonomyCode, component: '', adjustment: e.id, source: '',
      fields: ['', e.id, e.taxonomyCode, '', zero, e.amount, e.currency, e.id, e.side, e.kind, ...Array<string>(12).fill('')] });
  }
  if (unmatched.size) throw blocked('Incomplete intercompany match pair.');
  if (total.minor !== 0n) throw blocked('The consolidated working trial balance is not balanced.');
  const header = [engineVersion, method, openingBasis, reportingCurrency, String(groupRevision)];
  if (prior) header.push(`PRIOR|${scope.priorScopeVersionId}|${scope.openingRunHash}`);
  const ordered = rows.sort((a, b) => ordinal(a.code, b.code) || ordinal(a.component, b.component) ||
    ordinal(a.adjustment, b.adjustment) || ordinal(a.source, b.source));
  const manifest = [...header, ...ordered.map(r => {
    if (!r.code.trim() || r.fields.some(f => /[|\r\n]/.test(f))) throw blocked('Ambiguous consolidation manifest field.');
    return r.fields.join('|');
  })].join('\n');
  return { engineVersion, inputManifest: manifest, runHash: createHash('sha256').update(manifest).digest('hex'),
    signedTotal: total.toString() };
}

export function consolidationClientName(client: { legalName: string | null; name: string }): string {
  return client.legalName?.trim() || client.name;
}

export function reportLines(lines: (Balance | Elimination | ManifestAdjustment)[], names: Map<string, string>) {
  const adjustmentLabel = 'Group-only adjustment';
  const nameCounts = new Map<string, number>();
  for (const name of names.values()) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  const used = new Set([adjustmentLabel, ...nameCounts.keys()]);
  const labels = new Map<string, string>();
  for (const [id, name] of [...names].sort(([a], [b]) => ordinal(a, b))) {
    if (!name) continue;
    let label = name;
    if (name === adjustmentLabel || (nameCounts.get(name) ?? 0) > 1) {
      const suffix = ` [component ${id}]`;
      do { label += suffix; } while (used.has(label));
      used.add(label);
    }
    labels.set(id, label);
  }

  const grouped = new Map<string, { component: string; taxonomyCode: string; currency: string; balance: Decimal6; adjustment: Decimal6 }>();
  for (const l of lines) {
    const componentId = 'componentId' in l ? l.componentId : null;
    const component = componentId === null ? adjustmentLabel : labels.get(componentId);
    if (!component) throw blocked('Missing component name.');
    // Display names are not a financial identity. Null is the separate group-adjustment row.
    const key = JSON.stringify([componentId, l.taxonomyCode, l.currency]);
    const row = grouped.get(key) ?? { component, taxonomyCode: l.taxonomyCode, currency: l.currency,
      balance: Decimal6.zero(), adjustment: Decimal6.zero() };
    if ('componentId' in l) row.balance = row.balance.add(Decimal6.from(l.amount));
    else row.adjustment = row.adjustment.add(Decimal6.from(l.amount));
    grouped.set(key, row);
  }
  if (grouped.size > 20000) throw blocked('The report exceeds the workspace line limit.');
  return [...grouped.values()].sort((a, b) => ordinal(a.component, b.component) || ordinal(a.taxonomyCode, b.taxonomyCode) || ordinal(a.currency, b.currency))
    .map(({ balance, adjustment, ...fields }) => ({ ...fields, componentAmount: balance.toString(), alignmentAmount: zero,
      eliminationAmount: adjustment.toString(), consolidatedAmount: balance.add(adjustment).toString() }));
}
