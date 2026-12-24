import { spawnSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculateGroup, reportLines, type Elimination } from '../src/modules/fieldwork/consolidation-calculation.js';
import { foreignMethod } from '../src/modules/fieldwork/component-translation-evidence.js';
import { verifyAndRestoreGroupDeliverable, verifyAndRestoreGroupHistory } from '../src/modules/fieldwork/group-restore.js';

const identity = { firmId: randomUUID(), groupId: randomUUID(), scopeVersionId: randomUUID() };
const basis = { reportingCurrency: 'QAR', method: 'FULLY_OWNED_SAME_CURRENCY', openingBasis: 'APPROVED_PRIOR_SCOPE',
  groupRevision: 2, priorScopeVersionId: randomUUID(), openingRunHash: 'a'.repeat(64) };
const pin = { componentId: randomUUID(), currency: 'QAR', packageHash: 'b'.repeat(64),
  periodBasis: 'Accrual', taxonomyVersion: 'T1', mappingVersion: 'M1' };
const amount = '9000000000000.000001';
const run = calculateGroup(basis, [
  { ...pin, sourceLineId: randomUUID(), amount, taxonomyCode: 'ASSET' },
  { ...pin, sourceLineId: randomUUID(), amount: '-' + amount, taxonomyCode: 'CAPITAL' },
], []);
const payload = JSON.stringify({ ...identity, formatVersion: 'GROUP_DELIVERABLE_V1', runId: randomUUID(),
  reportingCurrency: basis.reportingCurrency, groupRevision: basis.groupRevision, method: basis.method,
  openingBasis: basis.openingBasis, runHash: run.runHash, inputManifest: run.inputManifest,
  components: [{ ...pin, sourceType: 'EXTERNAL_PACK', clientId: randomUUID(), clientName: 'Example',
    ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' }],
  lines: run.lines.map(line => ({ component: 'Example', taxonomyCode: line.taxonomyCode, currency: line.currency,
    componentAmount: line.amount, alignmentAmount: '0.000000', eliminationAmount: '0.000000', consolidatedAmount: line.amount })),
}).replace(/"(-?\d+\.\d{6})"/g, '$1');

function restore(root: string, data = Buffer.from(payload)) {
  return verifyAndRestoreGroupDeliverable(data, { ...identity,
    expectedSha256: createHash('sha256').update(data).digest('hex') }, root);
}

test('prior-run restore detects one millionth at a magnitude beyond floating point precision', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-precision-'));
  try {
    const wrong = payload.replace('"consolidatedAmount":' + amount, '"consolidatedAmount":9000000000000.000002');
    expect(() => restore(root, Buffer.from(wrong))).toThrow('Group report');
    const invalid = Buffer.from(payload);
    invalid[invalid.indexOf('Example')] = 0xff;
    expect(() => restore(root, invalid)).toThrow('UTF-8');
    expect(readdirSync(root)).toEqual([]);
    expect(restore(root).runHash).toBe(run.runHash);
    expect(readFileSync(join(root, 'group-deliverable.json'), 'utf8')).toBe(payload);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a different snapshot or receipt stops restore before either destination changes', () => {
  for (const name of ['group-deliverable.json', 'retention-manifest.json']) {
    const root = mkdtempSync(join(tmpdir(), 'group-preservation-'));
    try {
      writeFileSync(join(root, name), 'prior evidence');
      expect(() => restore(root)).toThrow('different evidence');
      expect(readdirSync(root)).toEqual([name]);
      expect(readFileSync(join(root, name), 'utf8')).toBe('prior evidence');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('retry after an interrupted restore publishes the missing receipt only for identical bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-retry-'));
  try {
    writeFileSync(join(root, 'group-deliverable.json'), payload);
    const restored = restore(root);
    expect(JSON.parse(readFileSync(join(root, 'retention-manifest.json'), 'utf8')).runHash).toBe(restored.runHash);
    expect(restore(root)).toEqual(restored);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function retained(prior?: { scopeVersionId: string; runHash: string }, fxReserve?: boolean, adjustments: Elimination[] = []) {
  const scopeVersionId = randomUUID();
  const translated = fxReserve !== undefined;
  const method = translated ? foreignMethod : basis.method;
  const opening = prior ? { openingBasis: 'APPROVED_PRIOR_SCOPE', priorScopeVersionId: prior.scopeVersionId,
    openingRunHash: prior.runHash } : { openingBasis: 'INITIAL_CONSOLIDATION' };
  const translation = { digest: 'c'.repeat(64), fromCurrency: 'USD', observationId: randomUUID(),
    rateDate: '2026-12-31', rate: '3.640000', purpose: 'CLOSING' };
  const row = { ...pin, ...(translated && { translation }) };
  const result = calculateGroup({ ...opening, method, reportingCurrency: 'QAR', groupRevision: 2 }, [
    { ...row, taxonomyCode: 'ASSET', sourceLineId: randomUUID(), amount: '5.000000' },
    { ...row, taxonomyCode: 'CAPITAL', sourceLineId: randomUUID(), amount: fxReserve ? '-4.000000' : '-5.000000' },
    ...(fxReserve ? [{ ...row, taxonomyCode: 'CTA_RESERVE', sourceLineId: 'CTA:' + translation.digest, amount: '-1.000000' }] : []),
  ], adjustments);
  const bytes = Buffer.from(JSON.stringify({ ...identity, scopeVersionId, formatVersion: 'GROUP_DELIVERABLE_V1',
    method, openingBasis: opening.openingBasis, reportingCurrency: 'QAR', groupRevision: 2, runId: randomUUID(),
    inputManifest: result.inputManifest, runHash: result.runHash,
    components: [{ ...pin, currency: translated ? 'USD' : 'QAR', sourceType: 'EXTERNAL_PACK', clientId: randomUUID(),
      clientName: 'Example', ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' }],
    lines: reportLines(result.lines, new Map([[pin.componentId, 'Example']])),
  }).replace(/"(-?\d+\.\d{6})"/g, '$1'));
  return { bytes, scopeVersionId, expectedSha256: createHash('sha256').update(bytes).digest('hex'), runHash: result.runHash };
}

test('history restore validates every link before publishing and never replaces another history', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-chain-'));
  try {
    const first = retained(), second = retained(first), third = retained(second);
    const restoreChain = (...items: ReturnType<typeof retained>[]) => verifyAndRestoreGroupHistory(identity, items, root);
    expect(() => restoreChain()).toThrow('at least one');
    expect(() => restoreChain(second, third)).toThrow('retained opening');
    expect(() => restoreChain(first, third)).toThrow('retained opening');
    expect(() => restoreChain(first, second, first)).toThrow('Duplicate');
    expect(() => restoreChain(first, second, { ...third, expectedSha256: first.expectedSha256 })).toThrow('SHA-256');
    expect(() => verifyAndRestoreGroupHistory({ ...identity, firmId: randomUUID() }, [first, second], root)).toThrow('identity');
    expect(readdirSync(root)).toEqual([]);
    const chain = restoreChain(first, second, third);
    expect(chain.periods.map(p => p.runHash)).toEqual([first.runHash, second.runHash, third.runHash]);
    expect(restoreChain(first, second, third)).toEqual(chain);
    expect(() => restoreChain(first, second, retained(second))).toThrow('different evidence');
    expect(readdirSync(root).length).toBe(4);
    expect(JSON.parse(readFileSync(join(root, 'retention-history.json'), 'utf8'))).toEqual(chain);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('translated history cannot roll a nonzero component reserve into a successor', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-translated-'));
  try {
    const nonzero = retained(undefined, true), zero = retained(undefined, false);
    // Recompute both hashes so the component evidence itself must reject the mixed approvals.
    const mixed = zero.bytes.toString().replace('|USD|' + 'c'.repeat(64), '|USD|' + 'd'.repeat(64));
    const runHash = createHash('sha256').update(JSON.parse(mixed).inputManifest).digest('hex');
    expect(runHash).not.toBe(zero.runHash);
    const bytes = Buffer.from(mixed.replace(zero.runHash, runHash));
    const expectedSha256 = createHash('sha256').update(bytes).digest('hex');
    expect(() => verifyAndRestoreGroupHistory(identity, [{ ...zero, bytes, expectedSha256 }], root)).toThrow('translation');
    expect(() => verifyAndRestoreGroupHistory(identity, [nonzero, retained(nonzero, false)], root)).toThrow('nonzero');
    expect(() => verifyAndRestoreGroupHistory(identity, [zero, retained(zero)], root)).toThrow('retained opening');
    expect(readdirSync(root)).toEqual([]);
    const chain = verifyAndRestoreGroupHistory(identity, [zero, retained(zero, true)], root);
    expect(chain.periods).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('translated history follows a component reserve into the next period', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-reserve-'));
  try {
    const clientId = randomUUID(), close = [randomUUID(), randomUUID()] as const;
    const period = (n: 0 | 1, prior?: { scopeVersionId: string; runHash: string }, patch: { cites?: string; currency?: string; client?: string } = {}) => {
      const scopeVersionId = randomUUID(), componentId = pin.componentId;
      const from = patch.currency ?? 'USD';
      const fx = { digest: (n ? 'e' : 'c').repeat(64), fromCurrency: from, observationId: close[n],
        rateDate: n ? '2027-12-31' : '2026-12-31', rate: n ? '3.700000' : '3.640000', purpose: 'CLOSING' };
      const opening = prior ? { openingBasis: 'APPROVED_PRIOR_SCOPE', priorScopeVersionId: prior.scopeVersionId, openingRunHash: prior.runHash }
        : { openingBasis: 'INITIAL_CONSOLIDATION' };
      const equity = n ? { ...fx, observationId: patch.cites ?? close[0], rateDate: '2026-12-31', rate: '3.640000', purpose: 'OPENING' }
        : { ...fx, observationId: randomUUID(), rateDate: '2026-01-01', rate: '3.600000', purpose: 'HISTORICAL' };
      const result = calculateGroup({ ...opening, method: foreignMethod, reportingCurrency: 'QAR', groupRevision: 2 }, [
        { ...pin, translation: fx, taxonomyCode: 'ASSET', sourceLineId: randomUUID(), amount: n ? '6.000000' : '5.000000' },
        { ...pin, translation: equity, taxonomyCode: 'CAPITAL', sourceLineId: randomUUID(), amount: '-4.000000' },
        { ...pin, translation: fx, taxonomyCode: 'CTA_RESERVE', sourceLineId: 'CTA:' + fx.digest, amount: n ? '-2.000000' : '-1.000000' }], []);
      const bytes = Buffer.from(JSON.stringify({ ...identity, scopeVersionId, formatVersion: 'GROUP_DELIVERABLE_V1',
        method: foreignMethod, openingBasis: opening.openingBasis, reportingCurrency: 'QAR', groupRevision: 2, runId: randomUUID(),
        inputManifest: result.inputManifest, runHash: result.runHash,
        components: [{ ...pin, currency: from, sourceType: 'EXTERNAL_PACK', clientId: patch.client ?? clientId,
          clientName: 'Example', ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' }],
        lines: reportLines(result.lines, new Map([[componentId, 'Example']])),
      }).replace(/"(-?\d+\.\d{6})"/g, '$1'));
      return { bytes, scopeVersionId, expectedSha256: createHash('sha256').update(bytes).digest('hex'), runHash: result.runHash };
    };
    const first = period(0);
    for (const patch of [{ cites: randomUUID() }, { currency: 'EUR' }, { client: randomUUID() }])
      expect(() => verifyAndRestoreGroupHistory(identity, [first, period(1, first, patch)], root)).toThrow('nonzero');
    expect(readdirSync(root)).toEqual([]);
    expect(verifyAndRestoreGroupHistory(identity, [first, period(1, first)], root).periods).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('offline restore command requires independently pinned local files and an isolated destination', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-offline-'));
  try {
    const first = retained(), second = retained(first);
    const index = join(root, 'trusted.json'), target = join(root, 'output');
    const reports = [first, second].map(({ scopeVersionId, expectedSha256, bytes }, i) => {
      const file = 'group-' + i + '.json';
      writeFileSync(join(root, file), bytes);
      return { scopeVersionId, expectedSha256, file };
    });
    const runRestore = (out: string, file = reports[1]!.file) => {
      writeFileSync(index, JSON.stringify({ firmId: identity.firmId, groupId: identity.groupId,
        reports: [reports[0], { ...reports[1], file }] }));
      return spawnSync(process.execPath, ['--no-env-file', 'packages/server/scripts/restore-group-history.ts', index, root, out],
        { env: { PATH: process.env.PATH }, encoding: 'utf8' });
    };
    expect(runRestore(root).status).toBe(1);
    expect(runRestore(target, '../private.json').status).toBe(1);
    expect(runRestore(target, reports[0]!.file).status).toBe(1);
    expect(readdirSync(root)).not.toContain('output');
    const restored = runRestore(target);
    expect(restored.stderr).toBe('');
    expect(restored.status).toBe(0);
    expect(readdirSync(target)).toHaveLength(3);
    expect(runRestore(target).status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('[AC-37] offline replay rejects a balanced report with unrelated match sides before publication', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-match-'));
  try {
    const id = randomUUID();
    const seller: Elimination = { id, intercompanyMatchId: id, journalId: null, kind: 'RECEIVABLE_PAYABLE',
      side: 'SELLER', taxonomyCode: 'AR', amount: '-1.000000', currency: 'QAR' };
    const valid = retained(undefined, undefined, [seller, { ...seller, side: 'BUYER', taxonomyCode: 'AP', amount: '1.000000' }]);
    const doc = JSON.parse(valid.bytes.toString());
    const manifest = doc.inputManifest.split('\n').map((line: string) =>
      line.includes('|BUYER|') ? line.replaceAll(id, randomUUID()) : line).join('\n');
    const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
    const bytes = Buffer.from(valid.bytes.toString().replace(JSON.stringify(doc.inputManifest), JSON.stringify(manifest))
      .replace(valid.runHash, hash(manifest)));
    const broken = { ...valid, bytes, expectedSha256: hash(bytes) };
    expect(() => verifyAndRestoreGroupHistory(identity, [broken], root)).toThrow(/match pair/);
    expect(readdirSync(root)).toEqual([]);
    expect(verifyAndRestoreGroupHistory(identity, [valid], root).periods[0]?.runHash).toBe(valid.runHash);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('[AC-38] case variants of a run ID cannot occupy two periods in a restored history', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-run-'));
  try {
    const runId = 'abcdefab-0000-4000-8000-000000000001';
    const withRun = (item: ReturnType<typeof retained>, value: string) => {
      const bytes = Buffer.from(item.bytes.toString().replace(JSON.parse(item.bytes.toString()).runId, value));
      return { ...item, bytes, expectedSha256: createHash('sha256').update(bytes).digest('hex') };
    };
    const first = withRun(retained(), runId);
    const second = retained(first);
    expect(() => verifyAndRestoreGroupHistory(identity, [first, withRun(second, runId.toUpperCase())], root))
      .toThrow('Duplicate group history');
    expect(readdirSync(root)).toEqual([]);
    expect(verifyAndRestoreGroupHistory(identity, [first, second], root).periods.length).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('[AC-38] restore checks component, client and internal package UUIDs independently of case', () => {
  const root = mkdtempSync(join(tmpdir(), 'group-pins-'));
  try {
    const first = { ...pin, sourceType: 'INTERNAL_PACKAGE', clientName: 'Example',
      componentId: 'abcdefab-0000-4000-8000-000000000001', clientId: 'abcdefab-0000-4000-8000-000000000002',
      packageId: 'abcdefab-0000-4000-8000-000000000003', partnerDecisionId: randomUUID(),
      compositionId: randomUUID(), compositionManifestDigest: 'c'.repeat(64),
      ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' };
    const second = { ...first, componentId: randomUUID(), clientId: randomUUID(), packageId: randomUUID(),
      partnerDecisionId: randomUUID(), compositionId: randomUUID(), clientName: 'Other' };
    const report = (other: typeof first) => {
      const components = [first, other];
      const balances = components.flatMap(c => ['1.000000', '-1.000000'].map((value, index) => ({
        ...c, sourceLineId: `PACKAGE:${c.packageId}:${c.partnerDecisionId}:${index + 1}`,
        amount: value, taxonomyCode: index ? 'CAPITAL' : 'ASSET',
      })));
      const result = calculateGroup(basis, balances, []);
      return Buffer.from(JSON.stringify({ ...identity, ...basis, formatVersion: 'GROUP_DELIVERABLE_V1', runId: randomUUID(),
        components, inputManifest: result.inputManifest, runHash: result.runHash,
        lines: reportLines(result.lines, new Map(components.map(c => [c.componentId, c.clientName]))),
      }).replace(/"(-?\d+\.\d{6})"/g, '$1'));
    };
    for (const key of ['componentId', 'clientId', 'packageId'] as const) {
      const bytes = report({ ...second, [key]: first[key].toUpperCase() });
      expect(() => restore(root, bytes)).toThrow('Duplicate group component evidence');
    }
    expect(readdirSync(root)).toEqual([]);
    expect(restore(root, report(second)).componentCount).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
