import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createStatementSources, noteSourceHash, readStatementSources } from '../src/modules/reporting/statement-sources.js';

const id = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const current = { id: id(1), currency: 'QAR', sources: { notes: [id(3), id(4)], disclosures: [id(5)] },
  schedules: { noteLines: [
    { noteCode: 'z', faceDestinationCode: 'Cash', amount: '-9999999999999.999999', evidenceReference: 'نقد & + <x>' },
    { noteCode: 'a', faceDestinationCode: 'Bank', amount: '1', evidenceReference: 'a' }],
  disclosures: [{ code: 'd', response: 'ignored', notApplicable: true, rationale: 'not applicable' }] } };
const prior = { id: id(2), currency: 'QAR', sources: { notes: [], disclosures: [] } };

test('note identity matches compiled FinancialStatementService for both period sets', () => {
  assert.equal(noteSourceHash([current]), 'b8e3a438d775671aba955d16620dbddb472fa7656473f68e73f2caf012d81b3f');
  const paired = '556ea936b8e4e0868e9603f281e056a53e785958683412e755fc00ee7b602e60';
  assert.equal(noteSourceHash([prior, current]), paired);
  assert.equal(noteSourceHash([{ ...current, sources: { ...current.sources, notes: [id(4), id(3)] },
    schedules: { ...current.schedules, noteLines: [...current.schedules.noteLines].reverse() } }, prior]), paired);
  assert.notEqual(noteSourceHash([{ ...current, currency: 'USD' }, prior]), paired);
  assert.notEqual(noteSourceHash([{ ...current, sources: { ...current.sources, disclosures: [id(6)] } }, prior]), paired);
});

test('incomplete or unsupported lineage cannot yield a note digest', () => {
  assert.throws(() => noteSourceHash([current, current]));
  assert.throws(() => noteSourceHash([{ ...current, sources: prior.sources }]));
  assert.throws(() => noteSourceHash([{ ...current, schedules: { ...current.schedules,
    noteLines: current.schedules.noteLines.map(n => ({ ...n, sourceAllocations: [{ generalLedgerLineId: id(7), signedAmount: '1' }] })) } }]));
});

test('source evidence cannot be rebound to another package or extended with unrelated rows', () => {
  const saved = createStatementSources(id(1), 'QAR');
  assert.deepEqual(readStatementSources(saved, id(1), 'QAR'), saved);
  for (const bad of [null, { ...saved, equity: [id(4)] }, { ...saved, allocations: [[]] }, { ...saved, noteHash: '0'.repeat(64) }])
    assert.throws(() => readStatementSources(bad, id(1), 'QAR'));
  assert.throws(() => readStatementSources(saved, id(2), 'QAR'));
});
