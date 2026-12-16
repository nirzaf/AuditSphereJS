import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { candidateContent } from '../src/modules/reporting/statement-readiness.js';
import { statementAmount } from '../src/modules/reporting/statement-pdf.js';

const pin = { id: 'draft', snapshotHash: 'a'.repeat(64), actorId: 'preparer' };
const approval = { id: 'review', pinId: pin.id, snapshotHash: pin.snapshotHash, decision: 'APPROVED', actorId: 'reviewer' };
const snapshot = { status: 'UNAPPROVED_DRAFT', canPin: false,
  checks: ['NOTE_CONTENT', 'CASH_FLOW_BRIDGE', 'EQUITY_SOURCE_LINEAGE', 'COMPARATIVE', 'CASH_FLOW_BRIDGE']
    .map(code => ({ code, passed: false, detail: 'pending' })),
  warnings: ['NOTE_CONTENT_PENDING', 'EQUITY_READINESS_PENDING', 'DISPLAY_ROUNDING'].map(code => ({ code, detail: 'notice' })) };

test('exact approval resolves professional checks only and preserves mechanical failures in presentation order', () => {
  const result = candidateContent(pin, snapshot, approval);
  assert.deepEqual(result.unresolved, ['CASH_FLOW_BRIDGE', 'COMPARATIVE']);
  assert.deepEqual(result.warnings, [snapshot.warnings[2]]);
  assert.equal(result.checks[2]?.code, 'EQUITY_EVIDENCE_REVIEW');
  assert.match(result.checks[2]!.detail, /reviewed manual evidence/);
  assert.equal(snapshot.checks[2]?.passed, false);
  assert.deepEqual(candidateContent(pin, { ...snapshot, checks: snapshot.checks.map(c =>
    ['COMPARATIVE', 'CASH_FLOW_BRIDGE'].includes(c.code) ? { ...c, passed: true } : c) }, approval).unresolved, []);
});

test('an absent, returned, self-authored or unrelated decision clears no checks', () => {
  for (const latest of [null, { ...approval, decision: 'RETURNED' }, { ...approval, actorId: pin.actorId },
    { ...approval, snapshotHash: 'b'.repeat(64) }, { ...approval, pinId: 'other' }]) {
    const result = candidateContent(pin, snapshot, latest);
    assert.deepEqual(result.checks, snapshot.checks);
    assert.deepEqual(result.warnings, snapshot.warnings);
  }
  for (const bad of [null, { ...snapshot, checks: [] }, { ...snapshot, status: 'APPROVED' }])
    assert.throws(() => candidateContent(pin, bad, approval));
});

test('statement PDF amounts follow whole-unit half-even display without floating point conversion', () => {
  assert.deepEqual([null, '0', '-0.49', '2.5', '-3.5', '9999999999999.999999'].map(statementAmount),
    ['Not available', '–', '–', '2', '(4)', '10,000,000,000,000']);
});
