import { mappingReport } from '../src/modules/fieldwork/mapping-workbench.js';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { allocationError, editorPage, packageLines, planMapping, reviewedMapping, type MappingBase } from '../src/modules/fieldwork/mapping-plan.js';
import { UiError } from '../src/platform/ui-errors.js';

const line = (accountCode: string, amount: string, accountName = 'Account ' + accountCode) =>
  ({ accountCode, accountName, currency: 'QAR', amount });
const destinations = ['A', 'B', 'C'].map(code => ({ code, name: code, statementSection: 'ASSETS' }));
const prior = { sourceAccountCode: '01', destinationCode: 'B', statementSection: 'ASSETS', fraction: '1.000000',
  rationale: 'prior mapping', auditArea: null, residualPolicy: 'LAST_DESTINATION' };
const base: MappingBase = {
  firmId: 'firm', userId: 'author', baseMappingId: 'v1', revision: 'a'.repeat(64), blocker: null, destinations,
  accounts: [line('01', '9007199254740993.123456', 'Cash'), line('02', '-9007199254740993.123456'), line('03', '0')],
  allocations: [prior, { ...prior, sourceAccountCode: '02' }],
};
const split = (destinationCode: string, fraction: string) => ({ destinationCode, fraction, rationale: '  asset allocation ', auditArea: ' cash ' });
const change = { accountCode: '01', splits: [split('B', '0.666667'), split('A', '0.333333')] };
const draft = { baseRevision: base.revision, requestId: 'd4fa932b-55b8-412e-9c90-0ae071522014', changes: [change] };
const refused = (status: number) => (e: unknown) => e instanceof UiError && e.getStatus() === status;

test('C10 splits retain untouched lines, bind the author and normalize exact fractions without editing the base', () => {
  const initial = JSON.stringify(base);
  const { allocations, preview } = planMapping(base, draft);
  assert.equal(preview.blocker, null);
  assert.equal(preview.canCreate, true);
  assert.deepEqual(preview.changes[0]?.before, [prior]);
  assert.equal(preview.allocationCount, 3);
  assert.deepEqual(allocations.map(a => [a.sourceAccountCode, a.destinationCode, a.fraction]), [
    ['01', 'A', '0.333333'], ['01', 'B', '0.666667'], ['02', 'B', '1.000000']]);
  assert.equal(allocations[0]?.auditArea, 'cash');
  assert.equal(allocations[0]?.rationale, 'asset allocation');
  const reversed = planMapping(base, { ...draft, changes: [{ ...change, splits: [...change.splits].reverse() }] });
  assert.equal(reversed.preview.revision, preview.revision);
  assert.equal(reversed.preview.requestHash, preview.requestHash);
  assert.notEqual(planMapping({ ...base, userId: 'other' }, draft).preview.requestHash, preview.requestHash);
  assert.notEqual(planMapping({ ...base, firmId: 'other' }, draft).preview.requestHash, preview.requestHash);
  assert.notEqual(planMapping({ ...base, baseMappingId: 'other' }, draft).preview.revision, preview.revision);
  assert.equal(JSON.stringify(base), initial);
});

test('C10 distinguishes invalid inputs from reviewable mapping blockers and stale sources', () => {
  const run = (splits: unknown[], accountCode = '01') => planMapping(base, { ...draft, changes: [{ accountCode, splits }] });
  for (const bad of ['0', '1.000001', '0.5000001', '1e0', '.5', ' 1', '-1', 1, null])
    assert.throws(() => run([{ ...split('A', '1'), fraction: bad }]), refused(400));
  for (const splits of [[], Array(21).fill(split('A', '1')), [split('a', '1')], [split(' A', '1')],
    [{ ...split('A', '1'), rationale: '  ' }], [{ ...split('A', '1'), auditArea: 'x'.repeat(101) }]])
    assert.throws(() => run(splits), refused(400));
  assert.throws(() => run(change.splits, '1'), refused(400));
  assert.throws(() => planMapping(base, { ...draft, changes: [change, change] }), refused(400));
  assert.throws(() => planMapping(base, { ...draft, baseRevision: 'b'.repeat(64) }), refused(409));
  assert.match(run([split('A', '0.999999')]).preview.blocker!, /100%/);
  assert.match(run([split('A', '0.6'), split('A', '0.4')]).preview.blocker!, /only once/);
  assert.match(run([split('A', '0.6'), split('B', '0.400001')]).preview.blocker!, /100%/);
  assert.equal(planMapping({ ...base, blocker: 'Closed' }, draft).preview.canCreate, false);
  assert.match(allocationError(base, [{ ...prior, residualPolicy: 'OTHER' }])!, /LAST_DESTINATION/);
  assert.match(allocationError(base, [{ ...prior, sourceAccountCode: 'unknown' }])!, /outside/);
  assert.match(allocationError(base, [{ ...prior, statementSection: 'REVENUE' }])!, /posting/);
});

test('C10 bounds the source, allocation and destination populations and the editor window independently', () => {
  const accounts = Array.from({ length: 20000 }, (_, i) => line(String(i).padStart(5, '0'), '0'));
  const context = { ...base, accounts, allocations: [] };
  const last = editorPage(context, 800, '');
  assert.equal(last.accounts.length, 25);
  assert.equal(last.accounts[24]?.accountCode, '19999');
  assert.equal(editorPage(context, 1, 'missing').filteredCount, 0);
  assert.equal(editorPage(base, 1, '  cASh ').accounts[0]?.allocations[0]?.sourceAccountCode, '01');
  assert.throws(() => editorPage(context, 801, ''), refused(400));
  assert.throws(() => editorPage(context, 1, 'x'.repeat(81)), refused(400));
  assert.throws(() => editorPage({ ...context, accounts: [...accounts, line('X', '0')] }, 1, ''), refused(400));
  assert.throws(() => editorPage({ ...context, destinations: Array(5001).fill(destinations[0]) }, 1, ''), refused(400));
  assert.throws(() => allocationError(context, Array(5001).fill(prior)), refused(400));
  const changes = accounts.slice(0, 201).map(a => ({ accountCode: a.accountCode, splits: [split('A', '1')] }));
  assert.equal(planMapping(context, { ...draft, changes: changes.slice(0, 200) }).preview.canCreate, true);
  assert.throws(() => planMapping(context, { ...draft, changes }), refused(400));
});

test('C10 package lines allocate the final micro-unit after half-even rounding in ordinal order', () => {
  const halves = (code: string) => ['C', 'A'].map(destinationCode =>
    ({ ...prior, sourceAccountCode: code, destinationCode, fraction: '0.500000' }));
  const actual = packageLines({ ...base, accounts: [line('02', '-0.000003'), line('01', '0.000001')],
    allocations: [...halves('02'), ...halves('01')] });
  assert.deepEqual(actual.map(a => [a.sourceAccountCode, a.destinationCode, a.amount, a.roundingResidual]), [
    ['01', 'A', '0.000000', '0.000000'], ['01', 'C', '0.000001', '0.000001'],
    ['02', 'A', '-0.000002', '0.000000'], ['02', 'C', '-0.000001', '0.000001'],
  ]);
  assert.throws(() => packageLines({ ...base, accounts: [...base.accounts, line('04', '0.000001')] }), refused(400));
});

// .NET 11 FinancialStatementCalculator.BuildPackageLines, source cc146bdf, in C/B/A input order.
test('C10 three-way splits reproduce the .NET debit, credit and signed residual vectors', () => {
  const allocations = ['C', 'B', 'A'].map(destinationCode => ({
    ...prior, destinationCode, fraction: destinationCode === 'C' ? '0.333334' : '0.333333',
  }));
  for (const [amount, first, last, residual] of [
    ['0.000001', '0.000000', '0.000001', '0.000001'],
    ['-0.000003', '-0.000001', '-0.000001', '0.000000'],
    ['9007199254740993.123456', '3002396749180579.460821', '3002405756379834.201814', '0.000000'],
    ['-9007199254740993.123456', '-3002396749180579.460821', '-3002405756379834.201814', '0.000000'],
    ['0.000005', '0.000002', '0.000001', '-0.000001'],
    ['0.000002', '0.000001', '0.000000', '-0.000001'],
  ] as const) {
    const lines = packageLines({ ...base, accounts: [line('01', amount)], allocations });
    assert.deepEqual(lines.map(row => [row.destinationCode, row.amount, row.roundingResidual]), [
      ['A', first, '0.000000'], ['B', first, '0.000000'], ['C', last, residual],
    ], amount);
  }
});

test('C10 creation requires assent to the exact author, proposed changes and retained rows', () => {
  const plan = planMapping(base, draft);
  const request = { intent: draft, reviewed: true, revision: plan.preview.revision };
  assert.deepEqual(reviewedMapping(base, { ...request, allocations: [] }), plan);
  assert.throws(() => reviewedMapping(base, { ...request, reviewed: false }), refused(400));
  assert.throws(() => reviewedMapping({ ...base, userId: 'second' }, request), refused(409));
  assert.throws(() => reviewedMapping({ ...base, blocker: 'Period closed' }, request), refused(400));
  assert.throws(() => reviewedMapping({ ...base, allocations: base.allocations.map(a => ({ ...a, rationale: 'changed' })) },
    request), refused(409));
  const changed = { ...draft, changes: [{ accountCode: '01', splits: [split('A', '0.99')] }] };
  assert.throws(() => reviewedMapping(base, { ...request, intent: changed }), refused(409));
  const blocked = planMapping(base, changed);
  assert.throws(() => reviewedMapping(base, { ...request, intent: changed, revision: blocked.preview.revision }), refused(400));
});

test('workbench rounds destination totals once while the package assigns the residual on each source', () => {
  const accounts = [line('01', '0.000001'), line('02', '0.000001')];
  const allocations = accounts.flatMap(a => ['A', 'B'].map(destinationCode =>
    ({ ...prior, sourceAccountCode: a.accountCode, destinationCode, fraction: '0.5' })));
  const report = mappingReport(accounts, destinations, allocations, [prior, { ...prior, sourceAccountCode: '03' }]);
  assert.deepEqual(report.impacts.map(i => i.amount), ['0.000001', '0.000001']);
  assert.deepEqual(report.comparison.map(c => c.status), ['CHANGED', 'NEW', 'REMOVED']);
  assert.deepEqual(packageLines({ ...base, accounts, allocations }).map(l => l.amount),
    ['0.000000', '0.000001', '0.000000', '0.000001']);
});

test('workbench suggests only best name-token matches and never allocates a suggestion', () => {
  const accounts = [line('01', '1', 'Bank/Cash (BANK)'), line('02', '-1', 'Other'), line('03', '0', 'Bank')];
  const nodes = ['Z', 'F', 'E', 'D', 'C', 'B', 'A'].map(code =>
    ({ code, name: code === 'A' ? 'Cash' : 'cash-bank', statementSection: 'ASSETS' }));
  const report = mappingReport(accounts, nodes, [], null);
  assert.equal(report.unmapped.length, 2);
  assert.equal(report.suggestions.length, 1);
  assert.equal(report.suggestions[0]!.state, 'AMBIGUOUS · REVIEW');
  assert.deepEqual(report.suggestions[0]!.candidates.map(c => c.code), ['B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(report.impacts, []);
});

test('workbench labels follow .NET custom format midpoints independently of monetary rounding', () => {
  const report = mappingReport([line('01', '0.010000')], destinations,
    [{ ...prior, fraction: '0.999950' }, { ...prior, destinationCode: 'A', fraction: '0.000050' }], []);
  assert.equal(report.comparison[0]!.current, 'A (0.01%); B (100.00%)');
  assert.deepEqual(report.impacts.map(i => i.amount), ['0.000000', '0.010000']);
});

test('an approved mapping outranks a name that points elsewhere', () => {
  const nodes = [{ code: 'B', name: 'Prepayments', statementSection: 'ASSETS' }, { code: 'C', name: 'Cash and bank', statementSection: 'ASSETS' }];
  const accounts = [line('01', '5', 'Cash in transit'), line('02', '7', 'Cash at bank')];
  // Account 01 was mapped to B before. Only the account without a mapping gets a suggestion, and nothing is applied.
  const report = mappingReport(accounts, nodes, [prior], [prior]);
  assert.deepEqual(report.suggestions.map(s => [s.accountCode, s.candidates.map(c => c.code)]), [['02', ['C']]]);
  assert.deepEqual(report.impacts.map(i => [i.destinationCode, i.amount]), [['B', '5.000000']]);
});
