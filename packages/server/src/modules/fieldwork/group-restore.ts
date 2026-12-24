import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { calculateManifest, reportLines, type Balance, type ManifestAdjustment } from './consolidation-calculation.js';

const emptyId = '00000000-0000-0000-0000-000000000000';
const uuid = z.uuid().refine(value => value !== emptyId);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const text = z.string().min(1);
const component = z.object({
  componentId: uuid, clientId: uuid, clientName: text, packageHash: digest, currency,
  controlMethod: z.literal('CONTROLLED'), ownershipPercent: z.literal('100.000000'),
  periodBasis: text, taxonomyVersion: text, mappingVersion: text,
});
const reportAmounts = { componentAmount: text, alignmentAmount: text, eliminationAmount: text, consolidatedAmount: text };
const payload = z.object({
  formatVersion: z.literal('GROUP_DELIVERABLE_V1'), firmId: uuid, groupId: uuid, scopeVersionId: uuid,
  runId: uuid, runHash: digest, inputManifest: text, groupRevision: z.int().positive(),
  reportingCurrency: currency, method: text, openingBasis: text,
  components: z.array(z.discriminatedUnion('sourceType', [
    component.extend({ sourceType: z.literal('EXTERNAL_PACK') }),
    component.extend({ sourceType: z.literal('INTERNAL_PACKAGE'), packageId: uuid, partnerDecisionId: uuid,
      compositionId: uuid, compositionManifestDigest: digest }),
  ])).min(1),
  lines: z.array(z.strictObject({ component: text, taxonomyCode: text, currency, ...reportAmounts })).min(1).max(20000),
});

function parse(bytes: Uint8Array) {
  let json: unknown;
  try {
    // Read the original numeric tokens. The JS number may already have lost the sixth decimal.
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      (key: string, value: unknown, context?: { source?: string }) =>
        key === 'ownershipPercent' || Object.hasOwn(reportAmounts, key)
          ? typeof value === 'number' ? context?.source : null
          : value);
  } catch {
    throw new Error('Group deliverable payload is not valid UTF-8 JSON');
  }
  const parsed = payload.safeParse(json);
  if (!parsed.success) throw new Error('Group deliverable evidence schema validation failed');
  return parsed.data;
}

function reconcile(doc: z.infer<typeof payload>) {
  const components = new Map(doc.components.map(c => [c.componentId, c]));
  const packages = doc.components.flatMap(c => c.sourceType === 'INTERNAL_PACKAGE' ? [c.packageId.toLowerCase()] : []);
  if (new Set(doc.components.map(c => c.componentId.toLowerCase())).size !== doc.components.length || new Set(packages).size !== packages.length ||
      new Set(doc.components.map(c => c.clientId.toLowerCase())).size !== components.size)
    throw new Error('Duplicate group component evidence');
  const rows = doc.inputManifest.split('\n').slice(5);
  const prior = doc.openingBasis === 'APPROVED_PRIOR_SCOPE' ? rows.shift()?.split('|') : undefined;
  const balances: Balance[] = [], adjustments: ManifestAdjustment[] = [];
  const represented = new Set<string>();
  const allocations = new Map<string, Set<string>>();
  for (const row of rows) {
    const fields = row.split('|');
    if (fields.length !== 22) throw new Error('Invalid group manifest row');
    const [componentId, id, taxonomyCode, sourceLineId, amount, adjustment, code, , side, kind, packageHash,
      periodBasis, taxonomyVersion, mappingVersion, fromCurrency, translationDigest, observationId, , rateDate, purpose, , rate] = fields;
    if (!componentId) {
      if (!uuid.safeParse(id).success || (side !== 'SELLER' && side !== 'BUYER' && side !== ''))
        throw new Error('Invalid adjustment evidence');
      adjustments.push({ id, taxonomyCode, amount: adjustment, currency: code, side, kind, journal: kind === 'GROUP_JOURNAL' });
      continue;
    }
    const pin = components.get(componentId);
    if (!pin || packageHash !== pin.packageHash || periodBasis !== pin.periodBasis || taxonomyVersion !== pin.taxonomyVersion ||
        mappingVersion !== pin.mappingVersion || fromCurrency !== pin.currency)
      throw new Error('Group component evidence mismatch');
    represented.add(componentId);
    if (pin.sourceType === 'INTERNAL_PACKAGE') {
      const ordinal = sourceLineId.split(':')[3];
      if (!ordinal || !/^[1-9]\d*$/.test(ordinal) || pin.currency !== doc.reportingCurrency ||
          sourceLineId !== `PACKAGE:${pin.packageId}:${pin.partnerDecisionId}:${ordinal}`)
        throw new Error('Group internal package evidence mismatch');
      const seen = allocations.get(componentId) ?? new Set<string>();
      if (seen.has(ordinal)) throw new Error('Duplicate group internal allocation');
      seen.add(ordinal);
      allocations.set(componentId, seen);
    } else if (!uuid.safeParse(sourceLineId).success &&
        !(taxonomyCode === 'CTA_RESERVE' && sourceLineId === 'CTA:' + translationDigest && purpose === 'CLOSING')) {
      throw new Error('Group external pack evidence mismatch');
    }
    balances.push({ componentId, taxonomyCode, sourceLineId, amount, currency: code, packageHash, periodBasis,
      taxonomyVersion, mappingVersion, ...(fromCurrency !== code && { translation: {
        fromCurrency, digest: translationDigest, observationId, rateDate, purpose, rate,
      } }) });
  }
  if (represented.size !== components.size || [...allocations.values()].some(set => [...set].some(n => Number(n) > set.size)))
    throw new Error('Group component allocation evidence missing');
  const replay = calculateManifest({ ...doc, ...(prior && { priorScopeVersionId: prior[1], openingRunHash: prior[2] }) },
    balances, adjustments);
  if (replay.inputManifest !== doc.inputManifest || replay.runHash !== doc.runHash) throw new Error('Group run manifest mismatch');
  const names = new Map(doc.components.map(c => [c.componentId, c.clientName]));
  if (!isDeepStrictEqual(reportLines([...balances, ...adjustments], names), doc.lines))
    throw new Error('Group report does not match the retained run');
  const translations = new Map<string, Translated>();
  for (const { componentId, taxonomyCode, amount, translation: fx } of balances) {
    const clientId = components.get(componentId)?.clientId.toLowerCase();
    if (!fx || !clientId) continue;
    const held = translations.get(clientId) ?? { currency: fx.fromCurrency, reserve: null, carried: new Set<string>(), equity: false };
    const observation = [fx.observationId.toLowerCase(), fx.rateDate, fx.rate].join('/');
    if (taxonomyCode === 'CTA_RESERVE' && amount !== '0.000000') held.reserve = observation;
    if (fx.purpose === 'OPENING') held.carried.add(observation);
    if (fx.purpose === 'OPENING' || fx.purpose === 'HISTORICAL') held.equity = true;
    translations.set(clientId, held);
  }
  return { opening: prior ? { scopeVersionId: prior[1], runHash: prior[2] } : null, translations };
}

type Translated = { currency: string; reserve: string | null; carried: Set<string>; equity: boolean };

// The v1 bytes hold translated amounts, not last year's placement of the result. They do show that a
// component with a reserve continues in the same currency and that its unchanged equity cites the
// closing rate of the preceding period. Equity cannot be carried without such a predecessor.
function carriesReserves(before: Map<string, Translated>, after: Map<string, Translated>) {
  for (const [clientId, { currency, reserve }] of before) {
    const next = after.get(clientId);
    if (reserve && (!next || next.currency !== currency || !next.equity)) return false;
  }
  for (const [clientId, { carried }] of after) {
    const reserve = before.get(clientId)?.reserve;
    if ([...carried].some(observation => observation !== reserve)) return false;
  }
  return true;
}

// A retry can finish an interrupted restore of the same bytes. Publish the receipt last.
function publish(root: string, files: [string, Uint8Array][]) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error('Use an isolated group restore directory');
  const missing = ([name, bytes]: [string, Uint8Array]) => {
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return true;
    if (!stat.isFile() || stat.size !== bytes.byteLength || !readFileSync(path).equals(bytes))
      throw new Error('Group restore destination already contains different evidence. Use a new isolated directory.');
    return false;
  };
  const pending = files.filter(missing);
  if (!pending.length) return;
  const stage = mkdtempSync(join(root, '.group-restore-'));
  try {
    for (const [name, bytes] of pending)
      writeFileSync(join(stage, name), bytes, { mode: 0o600, flag: 'wx', flush: true });
    for (const file of pending) {
      const [name] = file;
      try {
        linkSync(join(stage, name), join(root, name));
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST' || missing(file)) throw error;
      }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

type ExpectedGroup = { firmId: string; groupId: string };
type ExpectedReport = { scopeVersionId: string; expectedSha256: string };

function verifyReport(deliverableBytes: Uint8Array, expected: ExpectedGroup & ExpectedReport) {
  const actualSha = createHash('sha256').update(deliverableBytes).digest('hex');
  if (actualSha !== expected.expectedSha256.toLowerCase()) throw new Error('Group deliverable SHA-256 verification failed');
  const doc = parse(deliverableBytes);
  if (doc.firmId !== expected.firmId.toLowerCase() || doc.groupId !== expected.groupId.toLowerCase() ||
      doc.scopeVersionId !== expected.scopeVersionId.toLowerCase())
    throw new Error('Group deliverable firm, group, or scope identity mismatch');
  const link = reconcile(doc);
  const manifest = {
    schemaVersion: 'group-retention-manifest.v1',
    firmId: doc.firmId, groupId: doc.groupId, scopeVersionId: doc.scopeVersionId,
    runId: doc.runId, runHash: doc.runHash, deliverableSha256: actualSha,
    componentCount: doc.components.length, lineCount: doc.lines.length,
  };
  return { manifest, ...link, method: doc.method, groupRevision: doc.groupRevision, currency: doc.reportingCurrency };
}

export function verifyAndRestoreGroupDeliverable(
  deliverableBytes: Uint8Array,
  expected: ExpectedGroup & ExpectedReport,
  targetDir: string,
) {
  const { manifest } = verifyReport(deliverableBytes, expected);
  publish(resolve(targetDir), [
    ['group-deliverable.json', deliverableBytes],
    ['retention-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2))],
  ]);
  return { ...manifest, restoredFiles: ['group-deliverable.json', 'retention-manifest.json'] as const };
}

// Oldest first. The archived v1 bytes identify prior scopes and runs, but do
// not independently establish calendar dates, approval authority or custody.
export function verifyAndRestoreGroupHistory(
  expected: ExpectedGroup,
  reports: readonly (ExpectedReport & { bytes: Uint8Array })[],
  targetDir: string,
) {
  if (!reports.length) throw new Error('Group history requires at least one report');
  const scopes = new Set<string>();
  const runs = new Set<string>();
  const files: [string, Uint8Array][] = [];
  const periods = [];
  let previous: ReturnType<typeof verifyReport> | undefined;
  for (const { bytes, scopeVersionId, expectedSha256 } of reports) {
    const current = verifyReport(bytes, { ...expected, scopeVersionId, expectedSha256 });
    const { manifest, opening } = current;
    const runKey = manifest.runId.toLowerCase();
    if (scopes.has(manifest.scopeVersionId) || runs.has(runKey))
      throw new Error('Duplicate group history scope or run');
    if (previous ? !opening || opening.scopeVersionId !== previous.manifest.scopeVersionId ||
        opening.runHash !== previous.manifest.runHash || previous.method !== current.method ||
        previous.currency !== current.currency || previous.groupRevision !== current.groupRevision :
        opening !== null)
      throw new Error('Group history does not match the retained opening');
    if (!carriesReserves(previous?.translations ?? new Map(), current.translations))
      throw new Error('Group history does not carry a nonzero translated opening reserve forward');
    scopes.add(manifest.scopeVersionId);
    runs.add(runKey);
    const file = 'group-deliverable-' + manifest.scopeVersionId + '.json';
    files.push([file, bytes]);
    periods.push({ file, ...manifest, opening });
    previous = current;
  }
  const receipt = { schemaVersion: 'group-retention-history.v1', periods };
  files.push(['retention-history.json', Buffer.from(JSON.stringify(receipt, null, 2))]);
  publish(resolve(targetDir), files);
  return receipt;
}
