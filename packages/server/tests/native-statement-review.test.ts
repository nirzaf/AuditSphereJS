import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Decimal6 } from '../src/platform/decimal6.js';
import { test } from 'bun:test';
import { UiError } from '../src/platform/ui-errors.js';
import {
  nativeStatementContexts, nativeStatementContributions, nativeStatementDrilldown, nativeStatementExport,
  nativeStatementWorkspace, projectNativeStatement,
  type NativeStatementBasis,
} from '../src/modules/fieldwork/native-statement-review.js';

const basis = {
  engagementId: 'engagement', clientId: 'client', mappingId: 'mapping', mappingVersion: 2, datasetId: 'accepted-source',
  datasetRevision: 1, datasetDigest: 'b'.repeat(64), currency: 'QAR', periodStart: '2025-01-01', periodEnd: '2025-12-31',
  taxonomyVersion: 'current', chartVersionId: 'approved', generation: 3, reviewerId: 'independent',
  reviewedAt: '2026-09-14T12:00:00Z', revision: 'c'.repeat(64),
} satisfies NativeStatementBasis;
const account = (accountCode: string, amount: string) => ({ accountCode, accountName: 'Account ' + accountCode, currency: 'QAR', amount });
const destination = (code: string, statementSection: string) => ({ code, name: code, statementSection });
const allocation = (sourceAccountCode: string, destinationCode: string, statementSection: string,
  fraction = '1', auditArea: string | null = null) =>
  ({ sourceAccountCode, destinationCode, statementSection, fraction, rationale: 'Reviewed', auditArea, residualPolicy: 'LAST_DESTINATION' });
const base = {
  basis, accounts: [account('20', '-30'), account('40', '20'), account('30', '-90'), account('10', '100')],
  destinations: [destination('BANK', 'ASSETS'), destination('CREDIT', 'LIABILITIES'), destination('SALES', 'INCOME'),
    destination('ADMIN', 'EXPENSE')],
  allocations: [allocation('10', 'BANK', 'ASSETS', '1', 'Cash and equivalents'), allocation('20', 'CREDIT', 'LIABILITIES'),
    allocation('30', 'SALES', 'INCOME'), allocation('40', 'ADMIN', 'EXPENSE')],
};
const refusal = (status: number) => (e: unknown) => e instanceof UiError && e.getStatus() === status;

test('projected sections preserve exact signed lines, totals, filtering and unavailable controls', () => {
  const initial = JSON.stringify(base);
  const projected = projectNativeStatement(base);
  const unfiltered = nativeStatementWorkspace(projected, { section: 'split', page: 1 });
  assert.equal(unfiltered.nativeMappedBalancesOnly, true);
  assert.equal(unfiltered.basis.revision, basis.revision);
  assert.equal(unfiltered.balances, true);
  assert.deepEqual(unfiltered.lines.map(l => [l.destinationCode, l.amount]),
    [['SALES', '90.000000'], ['ADMIN', '-20.000000'], ['BANK', '100.000000'], ['CREDIT', '30.000000']]);
  assert.equal(unfiltered.profitOrLoss.currentTotal, '70.000000');
  assert.equal(unfiltered.financialPosition.currentTotal, '70.000000');
  assert.equal(unfiltered.profitOrLoss.priorTotal, null);
  assert.equal(unfiltered.lines[0]?.priorAmount, null);
  assert.equal(unfiltered.lines[0]?.procedureCount, null);
  assert.equal(unfiltered.lines[0]?.riskBand, null);
  assert.equal(unfiltered.lines[0]?.reviewStatus, null);
  const filtered = nativeStatementWorkspace(projected, { section: 'split', page: 1, filter: '  CASH  ' });
  assert.equal(filtered.lineCount, 4);
  assert.equal(filtered.filteredCount, 1);
  assert.equal(filtered.total, '70.000000');
  assert.equal(filtered.lines[0]?.destinationCode, 'BANK');
  assert.equal(filtered.financialPosition.lineCount, 1);
  const detail = nativeStatementContributions(projected, { section: 'position', destinationCode: 'CREDIT', statementSection: 'LIABILITIES', page: 1 });
  assert.equal(detail.nativeMappedBalancesOnly, true);
  assert.equal(detail.lineTotal, '30.000000');
  assert.deepEqual(detail.accounts, [{ accountCode: '20', accountName: 'Account 20', amount: '30.000000' }]);
  assert.equal(detail.procedurePage, null);
  assert.equal(detail.procedureCount, null);
  assert.equal(detail.procedures, null);
  assert.equal(JSON.stringify(base), initial);
  assert.throws(() => nativeStatementWorkspace(projected, { section: 'position', page: 2 }), refusal(400));
  assert.throws(() => nativeStatementContributions(projected, { section: 'position', destinationCode: 'CREDIT', statementSection: 'ASSETS', page: 1 }), refusal(403));
  assert.throws(() => nativeStatementContributions(projected, { section: 'profit', destinationCode: 'CREDIT', statementSection: 'LIABILITIES', page: 1 }), refusal(403));
});

test('exact half-even allocation and ordinal residual reconcile a negative credit and a high precision amount', () => {
  const projected = projectNativeStatement({
    basis, accounts: [account('1', '9999999999999.999999'), account('2', '-9999999999999.999998'),
      account('3', '-0.000001')],
    destinations: [destination('A', 'EQUITY'), destination('B', 'EQUITY'), destination('BANK', 'ASSET')],
    allocations: [allocation('3', 'B', 'EQUITY', '0.5'), allocation('1', 'BANK', 'ASSET'),
      allocation('2', 'A', 'EQUITY'), allocation('3', 'A', 'EQUITY', '0.5')],
  });
  const page = nativeStatementWorkspace(projected, { section: 'position', page: 1 });
  assert.equal(page.balances, true);
  assert.equal(page.total, '0.000000');
  assert.equal(page.profitOrLoss.currentTotal, '0.000000');
  assert.deepEqual(page.profitOrLoss.lines, []);
  assert.deepEqual(page.lines.map(line => [line.destinationCode, line.amount]),
    [['BANK', '9999999999999.999999'], ['A', '9999999999999.999998'], ['B', '0.000001']]);
  const detail = nativeStatementContributions(projected, { section: 'position', destinationCode: 'A', statementSection: 'EQUITY', page: 1 });
  assert.deepEqual(detail.accounts.map(a => a.amount), ['9999999999999.999998', '0.000000']);
});

test('counts, roll-ups and both pagination layers are independent of the visible window', () => {
  const rows = Array.from({ length: 26 }, (_, i) => String(i).padStart(2, '0'));
  const inputs = {
    basis, accounts: [...rows.map(r => account(r, '1')), account('99', '-26')],
    destinations: [...rows.map(r => destination(r, 'ASSETS')), destination('CAP', 'EQUITY')],
    allocations: [...rows.map(r => allocation(r, r, 'ASSETS')), allocation('99', 'CAP', 'EQUITY')],
  };
  const page = nativeStatementWorkspace(projectNativeStatement(inputs), { section: 'position', page: 2 });
  assert.equal(page.pageSize, 25);
  assert.equal(page.filteredCount, 27);
  assert.deepEqual(page.lines.map(l => l.destinationCode), ['25', 'CAP']);
  const combined = projectNativeStatement({ ...inputs, allocations: [...rows.map(r => allocation(r, '00', 'ASSETS')), allocation('99', 'CAP', 'EQUITY')] });
  const detail = nativeStatementContributions(combined, { section: 'position', destinationCode: '00', statementSection: 'ASSETS', page: 2 });
  assert.equal(detail.accountCount, 26);
  assert.equal(detail.lineTotal, '26.000000');
  assert.deepEqual(detail.accounts.map(a => a.accountCode), ['25']);
});

test('refuses unsupported/inexact or incomplete basis data and does not invent context options', () => {
  assert.throws(() => projectNativeStatement({ ...base, allocations: base.allocations.slice(1) }), refusal(409));
  assert.throws(() => projectNativeStatement({ ...base, allocations: [allocation('10', 'BANK', 'ASSETS', '0.5'), ...base.allocations.slice(1)] }), refusal(409));
  assert.throws(() => projectNativeStatement({ ...base, allocations: [allocation('10', 'BANK', 'UNKNOWN'), ...base.allocations.slice(1)] }), refusal(409));
  assert.throws(() => projectNativeStatement({ ...base, accounts: [account('20', '-30.0000001'), ...base.accounts.slice(1)] }), refusal(409));
  assert.throws(() => projectNativeStatement({ ...base, accounts: [account('20', '-35'), ...base.accounts.slice(1)] }), refusal(409));
  const eligible = { ...basis, periodId: 'period', bookId: 'book', basis: 'BASE', legalEntityKey: 'entity', eligible: true, blocker: null };
  const stale = { ...eligible, mappingId: 'old', eligible: false, blocker: 'Current approved mapping required.' };
  const contexts = nativeStatementContexts([eligible, stale]);
  assert.equal(contexts[1]?.eligible, false);
  assert.equal(contexts[0]?.nativeMappedBalancesOnly, true);
  assert.equal('reviewerId' in (contexts[0] ?? {}), false);
  assert.throws(() => nativeStatementContexts([eligible, eligible]), refusal(409));
});

test('native unadjusted drill-down and CSV use exact complete rows and neutralize formula-like labels', () => {
  const hostile = { ...base, accounts: base.accounts.map(account => ({ ...account,
    accountName: account.accountCode === '10' ? '  =HYPERLINK("unsafe")' : account.accountCode === '20' ? 'A\tB' : account.accountName,
  })) };
  const projection = projectNativeStatement(hostile);
  const drill = nativeStatementDrilldown(projection);
  assert.equal(drill.basisRevision, basis.revision);
  assert.equal(drill.profitOrLoss.total, '70.000000');
  assert.equal(drill.financialPosition.total, '70.000000');
  assert.deepEqual(drill.financialPosition.lines.map(line => [line.sourceAccounts, line.procedures]),
    [[['10'],null],[['20'],null]]);
  const first = nativeStatementExport(projection);
  const rows = first.bytes.toString('utf8').split('\r\n');
  assert.equal(rows.length, 6);
  assert.equal(rows[0]?.split(',').length, 17);
  assert.ok(rows[1]?.includes('"profit","SALES","INCOME"'));
  assert.ok(rows[2]?.endsWith(',-20.000000,-20.000000,70.000000'));
  assert.ok(rows[3]?.includes("\"'  =HYPERLINK(\"\"unsafe\"\")\""));
  assert.ok(rows[4]?.includes("\"'A\tB\""));
  assert.equal(rows[5], '');
  assert.equal(first.checksum, createHash('sha256').update(first.bytes).digest('hex'));
  assert.deepEqual(nativeStatementExport(projection), first);
});

test('an oversized UTF-8 statement CSV never returns a partial file', () => {
  const projected = projectNativeStatement(base);
  const group = projected.position.groups[0]!;
  const huge = '字'.repeat(1900);
  // Isolate byte accounting: logical character count is below the byte cap.
  group.accounts = Array.from({ length: 1600 }, (_, index) => ({ ...group.accounts[0]!,
    accountCode: 'C' + index, accountName: huge, amount: index === 0 ? group.amount : Decimal6.zero() }));
  assert.throws(() => nativeStatementExport(projected), refusal(409));
});
