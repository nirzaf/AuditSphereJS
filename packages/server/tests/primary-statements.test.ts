import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fixture from './fixtures/primary-statements.json' with { type: 'json' };
import { primaryStatements } from '../src/modules/reporting/primary-statements.js';
import { layoutLines } from '../src/modules/reporting/statement-layout.js';

// FinancialStatementPresentationTests.Build() at a4bbafa. Decimal amounts use string transport.
const layout = layoutLines.parse(fixture.layout);
const current = { currency: 'QAR', balances: fixture.current, notes: fixture.notes };
const prior = { currency: 'QAR', balances: fixture.prior, notes: [] };

test('both primary statements reproduce every .NET row, depth, amount and note number', () => {
  const result = primaryStatements(layout, { currency: 'QAR', balances: [...current.balances].reverse(), notes: [...current.notes].reverse() }, prior);
  assert.deepEqual(result.statements, fixture.statements);
  assert.deepEqual(result.notes, fixture.presentedNotes);
  assert.deepEqual(result.warnings, []);
  const single = primaryStatements(layout, current);
  assert.ok(single.statements.every(s => s.rows.every(row => row.prior === null)));
});

test('comparative notes cross-cast only against their period and share stable face numbering', () => {
  const note = { currency: 'QAR', evidenceReference: 'prior', noteCode: ' 5 ', faceDestinationCode: 'ppe', amount: '34101' };
  const result = primaryStatements(layout, current, { ...prior, notes: [note] });
  assert.deepEqual(result.statements, fixture.statements);
  assert.throws(() => primaryStatements(layout, current, { ...prior, notes: current.notes }), /NOTE_CROSS_CAST/);
  assert.throws(() => primaryStatements(layout, { ...current, notes: [...current.notes, note] }), /NOTE_POINTER_UNIQUE/);
  assert.throws(() => primaryStatements(layout, { ...current, notes: [{ ...note, faceDestinationCode: 'unknown' }] }), /NOTE_REFERENCE/);
});

test('refuse missing mappings, mixed sections, wrong signs and one micro-unit differences', () => {
  const extra = { destinationCode: 'unknown', statementSection: 'ASSETS', amount: '0.000001' };
  const add = (...rows: typeof extra[]) => ({ ...current, balances: [...current.balances, ...rows] });
  assert.throws(() => primaryStatements(layout, add(extra)), /TB_BALANCED/);
  assert.throws(() => primaryStatements(layout, current, add(extra)), /PRIOR_TB_BALANCED/);
  assert.throws(() => primaryStatements(layout, add(extra, { ...extra, destinationCode: 'CASH', amount: '-0.000001' })), /BALANCES_MAPPED/);
  assert.throws(() => primaryStatements(layout, add({ ...extra, destinationCode: 'share_capital' })), /BALANCE_SECTION/);
  assert.throws(() => primaryStatements(layout.map(l => l.lineCode === 'REV' ? { ...l, displaySign: 'SIGNED' } : l), current), /DISPLAY_SIGNS/);
  assert.throws(() => primaryStatements(layout, { currency: 'QAR', balances: Array(20001).fill(extra), notes: [] }), /BOUNDS/);
});

test('half-even display is applied after aggregation and does not hide incorrect subtotal signs', () => {
  const balance = (destinationCode: string, amount: string, statementSection = 'ASSETS') => ({ destinationCode, statementSection, amount });
  const period = { currency: 'QAR', notes: [], balances: [balance('cash', '0.250000'), balance('CASH', '0.25'), balance('RECEIVABLES', '2.5'),
    balance('SHARE_CAPITAL', '-3', 'EQUITY')] };
  const result = primaryStatements(layout, period);
  const amounts = new Map(result.statements[0]!.rows.map(r => [r.code, r.current]));
  assert.equal(amounts.get('CASH'), '0');
  assert.equal(amounts.get('RECV'), '2');
  assert.equal(amounts.get('CA'), '3');
  assert.deepEqual(result.warnings.map(w => w.code), ['DISPLAY_ROUNDING']);
  assert.throws(() => primaryStatements(layout.map(l => l.lineCode === 'CA' ? { ...l, displaySign: 'INVERTED' } : l), period), /DISPLAY_FOOTING/);
});

test('disclosures remain unreviewed, linked first and isolated by period', () => {
  const supplied = { code: ' 5 ', response: 'Property schedule', notApplicable: false };
  const absent = { code: 'A', response: '', notApplicable: true, rationale: 'No activity' };
  const { notes } = primaryStatements(layout, { ...current, disclosures: [absent, supplied] }, prior);
  assert.equal(notes[0]?.current.state, 'PREPARER_SUPPLIED_UNREVIEWED');
  assert.equal(notes[0]?.comparative.state, 'NOT_SUPPLIED');
  assert.equal(notes.at(-1)?.current.rationale, 'No activity');
  assert.equal(notes.at(-1)?.number, 7);
  const show = (...disclosures: typeof supplied[]) => primaryStatements(layout, { ...current, disclosures });
  assert.throws(() => show(supplied, { ...supplied, code: '5' }), /DISCLOSURE_CODE_UNIQUE/);
  assert.throws(() => show({ ...absent, code: '5' }), /APPLICABILITY_CONFLICT/);
  assert.throws(() => show({ ...supplied, response: 'bad\u0000text' }), /CONTENT_BOUNDS/);
  assert.throws(() => show(...Array(101).fill(supplied)), /NOTE_BOUNDS/);
  assert.throws(() => primaryStatements(layout, current, { ...prior, currency: 'USD' }), /NOTE_CURRENCY/);
});
