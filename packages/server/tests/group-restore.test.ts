import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculateGroup } from '../src/modules/fieldwork/consolidation-calculation.js';
import { verifyAndRestoreGroupDeliverable } from '../src/modules/fieldwork/group-restore.js';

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
