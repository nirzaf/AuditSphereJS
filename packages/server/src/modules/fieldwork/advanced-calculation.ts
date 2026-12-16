import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';

export const advancedMethods = ['ACQUISITION_NCI_V1', 'OWNERSHIP_CHANGE_V1', 'ASSET_TRANSFER_ELIMINATION_V1',
  'NESTED_GROUP_V1', 'FOREIGN_CURRENCY_RESERVE_V1'] as const;
export const engineVersion = 'auditsphere.advanced-consolidation-engine.v1';
export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const Exact = Prisma.Decimal.clone({ precision: 64, rounding: Prisma.Decimal.ROUND_HALF_EVEN });
type Amount = Prisma.Decimal;
type Fields = Record<string, unknown>;
const zero = new Exact('0');
const normalize = (x: Amount) => x.toDecimalPlaces(6, Exact.ROUND_HALF_EVEN);
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const invalid = (message: string) => new UiError(400, 'mapping.invalid', message);
const boolText = (v: boolean) => v ? 'True' : 'False';
function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Exact) throw invalid('Expected a JSON object.');
  return value as Fields;
}
function list(value: unknown) {
  if (!Array.isArray(value) || !value.length) throw invalid('A non-empty array is required.');
  return value.map(fields);
}
function text(row: Fields, key: string) {
  const v = row[key];
  if (typeof v !== 'string' || !v.trim()) throw invalid('Missing ' + key);
  return v;
}
function flag(row: Fields, key: string) {
  const v = row[key];
  if (typeof v !== 'boolean') throw invalid('Invalid ' + key);
  return v;
}
function date(row: Fields, key: string) {
  const v = text(row, key);
  if (!z.iso.date().safeParse(v).success || v.startsWith('0000')) throw invalid('Invalid ' + key);
  return v;
}

// Preserve the JSON token's scale for System.Text.Json-compatible statement hashes.
class Token extends Exact {
  readonly scale: number;
  constructor(raw: string) {
    super(raw);
    this.scale = Math.min(6, raw.split('.')[1]?.length ?? 0);
  }
}
function amount(row: Fields, key: string) {
  const value = row[key];
  if (!(value instanceof Token)) throw invalid('Expected a decimal number for ' + key);
  return value;
}
function snapshot(json: string) {
  try {
    return fields(JSON.parse(json, (_key: string, value: unknown, context?: { source?: string }) => {
      if (typeof value !== 'number') return value;
      const raw = context?.source;
      if (!raw || !/^-?\d{1,16}(?:\.\d{1,12})?$/.test(raw)) throw invalid('Unsupported decimal precision.');
      return new Token(raw);
    }));
  } catch { throw invalid('Invalid advanced input snapshot or decimal precision.'); }
}

export function methodEvidence(method: string, json: string) {
  const root = snapshot(json);
  const read = (key: string) => amount(root, key);
  const positive = (key: string) => {
    const n = read(key);
    if (n.lt(0)) throw invalid('Negative ' + key);
    return n;
  };
  const required = new Map<string, [Amount, Amount]>();
  const nestedScopes = new Set<string>();
  const manifest = [method];
  const append = (...values: Amount[]) => manifest.push(...values.map(n => n.toFixed(6)));
  switch (method) {
    case 'ACQUISITION_NCI_V1': {
      const acquired = date(root, 'acquisitionDate'), controlled = date(root, 'controlDate');
      if (controlled < acquired) throw invalid('Control cannot precede acquisition.');
      read('openingReserves');
      const net = normalize(read('fairValueNetAssets').plus(read('fairValueAdjustments')));
      const delta = normalize(positive('consideration').plus(positive('nciAtAcquisition')).minus(net));
      const opening = positive('nciOpening');
      const closing = normalize(opening.plus(read('nciProfit')).plus(read('nciOci')).minus(positive('nciDistributions')));
      required.set('NCI', [normalize(opening.neg()), closing.neg()]);
      required.set(delta.gt(0) ? 'GOODWILL' : 'BARGAIN_PURCHASE', [zero, delta.abs()]);
      manifest.push(acquired, controlled);
      append(delta.gt(0) ? delta : zero, delta.lt(0) ? delta.abs() : zero, closing);
      break;
    }
    case 'OWNERSHIP_CHANGE_V1': {
      const effective = date(root, 'effectiveDate'), lost = flag(root, 'controlLost');
      const before = positive('previousOwnershipPercent'), after = positive('newOwnershipPercent');
      if (effective === '0001-01-01' || before.gt(100) || after.gt(100) || (lost && after.gte(before)))
        throw invalid('Invalid effective ownership change.');
      const assets = positive('carryingNetAssets'), nci = positive('carryingNci');
      const proceeds = positive('consideration').plus(positive('fairValueRetainedInterest'));
      const movement = normalize(lost ? nci.neg() : before.minus(after).times(assets).div(100));
      const gain = lost ? normalize(proceeds.minus(assets).minus(nci)) : zero;
      required.set('NCI_MOVEMENT', [zero, movement]);
      required.set('OWNERSHIP_CHANGE_GAIN_LOSS', [zero, gain]);
      manifest.push(effective);
      append(movement, gain);
      manifest.push(boolText(!lost));
      break;
    }
    case 'ASSET_TRANSFER_ELIMINATION_V1': {
      const profit = normalize(positive('unrealizedProfit')), depreciation = normalize(positive('postTransferDepreciation'));
      const rate = positive('taxRate');
      if (rate.gt(1)) throw invalid('Tax rate must not exceed one.');
      const tax = normalize(profit.minus(depreciation).times(rate));
      const net = depreciation.minus(profit).plus(tax);
      required.set('ASSET_TRANSFER_ELIMINATION', [zero, net]);
      append(profit, depreciation, tax, net);
      break;
    }
    case 'FOREIGN_CURRENCY_RESERVE_V1': {
      const from = text(root, 'functionalCurrency').trim().toUpperCase(), to = text(root, 'presentationCurrency').trim().toUpperCase();
      const translate = (key: string, rateKey: string) => {
        const rate = positive(rateKey);
        if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || rate.isZero() || (from === to && !rate.eq(1)))
          throw invalid('Invalid currency translation basis.');
        return read(key).times(rate);
      };
      const opening = normalize(translate('openingNetAssets', 'openingRate'));
      const exact = translate('closingNetAssets', 'closingRate'), closing = normalize(exact);
      const profit = normalize(translate('currentProfit', 'averageRate'));
      const prior = read('openingTranslationReserve'), reserve = normalize(prior.plus(closing).minus(opening).minus(profit));
      required.set('TRANSLATION_RESERVE', [normalize(prior.neg()), reserve.neg()]);
      append(opening, closing, profit, reserve, normalize(closing.minus(exact)));
      break;
    }
    case 'NESTED_GROUP_V1': {
      const entities = new Set<string>();
      const parts = list(root['components']).map(c => {
        const key = text(c, 'economicEntityKey'), canonical = key.trim().toUpperCase();
        const id = text(c, 'sourceScopeVersionId').toLowerCase();
        if (/[,|:\r\n]/.test(key) || !z.guid().safeParse(id).success || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(id) ||
            entities.has(canonical) || nestedScopes.has(id)) throw invalid('Invalid or duplicate nested entity or source scope.');
        entities.add(canonical);
        nestedScopes.add(id);
        return { key, value: [key, id, boolText(flag(c, 'includedDirectly'))].join(':') };
      });
      manifest.push(parts.sort((a, b) => ordinal(a.key, b.key)).map(x => x.value).join(','));
      break;
    }
    default: throw invalid('Unknown advanced method.');
  }
  return { root, required, nestedScopes, manifest: manifest.join('|') };
}

export function calculateAdvanced(method: string, json: string) {
  const { root, required, manifest } = methodEvidence(method, json);
  const combined = Object.hasOwn(root, 'statementLines');
  const read = (period: 'comparative' | 'current') => {
    const rows = new Map<string, { code: string; value: Amount; formatted: string }>();
    let total = zero;
    for (const line of list(root[combined ? 'statementLines' : period + 'Statement'])) {
      const code = text(line, 'code'), key = code.toUpperCase();
      if (rows.has(key)) throw invalid('Duplicate statement code.');
      const raw = amount(line, combined ? period + 'Amount' : 'amount'), value = normalize(raw);
      rows.set(key, { code, value, formatted: value.toFixed(raw.scale) });
      total = total.plus(value);
    }
    if (!total.isZero()) throw invalid('The ' + period + ' statement must balance.');
    return rows;
  };
  const prior = read('comparative'), current = read('current');
  if (prior.size !== current.size || [...prior.keys()].some(k => !current.has(k))) throw invalid('Statement codes differ.');
  for (const [key, [a, b]] of required)
    if (!prior.get(key)?.value.eq(a) || !current.get(key)?.value.eq(b)) throw invalid('Incorrect rollforward for ' + key);
  const ordered = [...prior.values()].sort((a, b) => ordinal(a.code, b.code));
  const serialize = (rows: typeof prior) => '[' + ordered.map(({ code }) => {
    const escaped = JSON.stringify(code).replace(/[<>&'+`\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
    return '{"code":' + escaped + ',"amount":' + rows.get(code.toUpperCase())!.formatted + '}';
  }).join(',') + ']';
  const comparativeStatementJson = serialize(prior), currentStatementJson = serialize(current);
  const outputManifest = [engineVersion, method, manifest, sha256(comparativeStatementJson), sha256(currentStatementJson)].join('\n');
  return { comparativeStatementJson, currentStatementJson, outputManifest, outputDigest: sha256(outputManifest) };
}
