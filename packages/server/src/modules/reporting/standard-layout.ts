import { layoutLines, type StatementLine } from './statement-layout.js';

export type LayoutSource = { code: string; label: string; section: string };
type Draft = { lineCode: string; label: string; kind: string; displaySign?: string; taxonomyNodeCode?: string; childLineCodes?: string[]; referencedLineCodes?: string[]; isSubtotal?: boolean };

/**
 * The two primary statements in their usual order, built from the statement lines that a client's accounts are mapped to.
 * The profit of the year and other comprehensive income are part of equity, so the statement of financial position balances
 * before the year is closed. The team changes the draft and somebody else publishes it.
 */
export function standardLayout(source: readonly LayoutSource[]): StatementLine[] {
  const own = new Set(source.map(item => item.code.toUpperCase()));
  const free = (name: string) => { let code = name; while (own.has(code)) code += '_'; own.add(code); return code; };
  const of = (section: string) => source.filter(item => item.section === section);
  const mapped = (items: readonly LayoutSource[], displaySign: string): Draft[] => items.map(item => ({ lineCode: item.code, label: item.label, kind: 'MAPPED_TAXONOMY_BALANCE', displaySign, taxonomyNodeCode: item.code }));
  const codes = (items: readonly { code: string }[]) => items.map(item => item.code);
  const heading = (name: string, label: string): Draft => ({ lineCode: free(name), label, kind: 'HEADING' });
  /** Adds lines of different signs or statements. A subtotal of lines with one sign is checked for its displayed sum as well. */
  const total = (name: string, label: string, referencedLineCodes: string[]): Draft => ({ lineCode: free(name), label, kind: 'TOTAL_REFERENCED_LINES', displaySign: 'INVERTED', referencedLineCodes, isSubtotal: true });
  const subtotal = (name: string, label: string, childLineCodes: string[], displaySign: string): Draft => ({ lineCode: free(name), label, kind: 'SUM_CHILD_LINES', displaySign, childLineCodes, isSubtotal: true });

  const income = of('INCOME'), expense = of('EXPENSE'), other = of('OCI'), assets = of('ASSETS'), equity = of('EQUITY'), liabilities = of('LIABILITIES');
  const revenue = income.filter(item => item.code === 'REVENUE'), cost = expense.filter(item => item.code === 'COST_OF_SALES');
  const gross = revenue.length && cost.length ? total('GROSS_PROFIT', 'Gross profit', ['REVENUE', 'COST_OF_SALES']) : null;
  const first = gross ? [...revenue, ...cost] : [], rest = (items: readonly LayoutSource[]) => items.filter(item => !first.includes(item));
  const profit = income.length + expense.length ? total('PROFIT', 'Profit for the year', codes([...income, ...expense])) : null;
  const profitOrLoss = [...(gross ? [...mapped(revenue, 'INVERTED'), ...mapped(cost, 'SIGNED'), gross] : []), ...mapped(rest(income), 'INVERTED'), ...mapped(rest(expense), 'SIGNED'), ...(profit ? [profit] : [])];
  const comprehensive = other.length ? [...mapped(other, 'INVERTED'), total('COMPREHENSIVE_INCOME', 'Total comprehensive income', [...(profit ? [profit.lineCode] : []), ...codes(other)])] : [];

  const result = profit && { ...total('PROFIT_IN_EQUITY', 'Profit for the year', [profit.lineCode]), isSubtotal: false };
  const otherInEquity = other.length ? { ...total('OCI_IN_EQUITY', 'Other comprehensive income for the year', codes(other)), isSubtotal: false } : null;
  const equityTotal = total('TOTAL_EQUITY', 'Total equity', [...codes(equity), ...[result, otherInEquity].flatMap(line => line ? [line.lineCode] : [])]);
  const liabilityTotal = liabilities.length ? subtotal('TOTAL_LIABILITIES', 'Total liabilities', codes(liabilities), 'INVERTED') : null;
  const position = [
    ...(assets.length ? [heading('ASSETS_HEADING', 'Assets'), ...mapped(assets, 'SIGNED'), subtotal('TOTAL_ASSETS', 'Total assets', codes(assets), 'SIGNED')] : []),
    heading('EQUITY_HEADING', 'Equity'), ...mapped(equity, 'INVERTED'), ...(result ? [result] : []), ...(otherInEquity ? [otherInEquity] : []),
    ...(equityTotal.referencedLineCodes!.length ? [equityTotal] : []),
    ...(liabilityTotal ? [heading('LIABILITIES_HEADING', 'Liabilities'), ...mapped(liabilities, 'INVERTED'), liabilityTotal] : []),
    ...(equityTotal.referencedLineCodes!.length ? [total('TOTAL_EQUITY_AND_LIABILITIES', 'Total equity and liabilities', [equityTotal.lineCode, ...(liabilityTotal ? [liabilityTotal.lineCode] : [])])] : []),
  ];
  const numbered = (section: string, lines: readonly Draft[]) => lines.map((line, i) => ({ ...line, section, order: i + 1, ...(line.referencedLineCodes && { operations: line.referencedLineCodes.map(() => 'ADD') }) }));
  return layoutLines.parse([...numbered('FINANCIAL_POSITION', position), ...numbered('PROFIT_OR_LOSS', profitOrLoss), ...numbered('OCI', comprehensive)]);
}
