import { expect, test } from 'bun:test';
import { primaryStatements } from '../src/modules/reporting/primary-statements.js';
import { standardLayout } from '../src/modules/reporting/standard-layout.js';
import { validateLayout } from '../src/modules/reporting/statement-layout.js';

const balances = [['PPE', 'ASSETS', '95000'], ['CASH', 'ASSETS', '195000'], ['CAPITAL', 'EQUITY', '-100000'], ['RETAINED', 'EQUITY', '-70000'], ['LOANS', 'LIABILITIES', '-83000'],
  ['REVENUE', 'INCOME', '-380000'], ['OTHER_INCOME', 'INCOME', '-1000'], ['COST_OF_SALES', 'EXPENSE', '230000'], ['EXPENSES', 'EXPENSE', '116000'], ['OCI', 'OCI', '-2000']] as const;
const source = (rows: readonly (readonly [string, string, string])[]) => rows.map(([code, section]) => ({ code, label: `Line ${code}`, section }));
const statements = (rows: readonly (readonly [string, string, string])[]) => primaryStatements(standardLayout(source(rows)), {
  balances: rows.map(([destinationCode, statementSection, amount]) => ({ destinationCode, statementSection, amount })), currency: 'QAR', notes: [], disclosures: [] })
  .statements.map(({ code, rows }) => [code, rows.map(row => [row.code, row.current])]);

test('the standard layout balances with the profit and the other comprehensive income of the year in equity', () => {
  expect(validateLayout(standardLayout(source(balances)))).toEqual([]);
  expect(statements(balances)).toEqual([
    ['FINANCIAL_POSITION', [['ASSETS_HEADING', null], ['PPE', '95000'], ['CASH', '195000'], ['TOTAL_ASSETS', '290000'], ['EQUITY_HEADING', null], ['CAPITAL', '100000'], ['RETAINED', '70000'],
      ['PROFIT_IN_EQUITY', '35000'], ['OCI_IN_EQUITY', '2000'], ['TOTAL_EQUITY', '207000'], ['LIABILITIES_HEADING', null], ['LOANS', '83000'], ['TOTAL_LIABILITIES', '83000'],
      ['TOTAL_EQUITY_AND_LIABILITIES', '290000']]],
    ['PROFIT_OR_LOSS', [['REVENUE', '380000'], ['COST_OF_SALES', '230000'], ['GROSS_PROFIT', '150000'], ['OTHER_INCOME', '1000'], ['EXPENSES', '116000'], ['PROFIT', '35000'],
      ['OCI', '2000'], ['COMPREHENSIVE_INCOME', '37000']]],
  ]);
});

test('a client without sales, liabilities or other comprehensive income gets a valid layout too', () => {
  const rows = [['CASH', 'ASSETS', '90'], ['CAPITAL', 'EQUITY', '-100'], ['EXPENSES', 'EXPENSE', '10']] as const;
  expect(validateLayout(standardLayout(source(rows)))).toEqual([]);
  expect(statements(rows)[0]).toEqual(['FINANCIAL_POSITION', [['ASSETS_HEADING', null], ['CASH', '90'], ['TOTAL_ASSETS', '90'], ['EQUITY_HEADING', null], ['CAPITAL', '100'], ['PROFIT_IN_EQUITY', '-10'],
    ['TOTAL_EQUITY', '90'], ['TOTAL_EQUITY_AND_LIABILITIES', '90']]]);
  // A line of the firm that already uses the name of a total keeps it.
  const own = standardLayout([...source(rows), { code: 'PROFIT', label: 'Own line', section: 'INCOME' }]);
  expect([new Set(own.map(line => line.lineCode)).size, own.find(line => line.label === 'Own line')?.lineCode]).toEqual([own.length, 'PROFIT']);
});
