import { statementNotes, type NotePeriod } from './statement-notes.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { PresentationLine } from './package-calculation.js';
import { evaluateLayout, presentationReady, validateLayout, type StatementLine } from './statement-layout.js';

type Balance = Pick<PresentationLine, 'destinationCode' | 'statementSection' | 'amount'>;
type Period = NotePeriod & { balances: readonly Balance[] };
const normal = (value: string) => value.trim().toUpperCase();
const zero = Decimal6.zero();
const sections = ['FINANCIAL_POSITION', 'PROFIT_OR_LOSS', 'OCI'];
const definitions = [
  { code: 'FINANCIAL_POSITION', title: 'Statement of financial position', sections: sections.slice(0, 1) },
  { code: 'PROFIT_OR_LOSS', title: 'Statement of profit or loss and other comprehensive income', sections: sections.slice(1) },
];

function aggregate(input: Period, comparative: boolean) {
  if (input.balances.length > 20000) throw new Error('BOUNDS');
  const amounts = new Map<string, Decimal6>();
  const categories = new Map<string, string>();
  for (const row of input.balances) {
    const key = normal(row.destinationCode), section = normal(row.statementSection);
    if (categories.has(key) && categories.get(key) !== section) throw new Error('BALANCE_SECTION');
    categories.set(key, section);
    amounts.set(key, (amounts.get(key) ?? zero).add(Decimal6.fromInput(row.amount)));
  }
  if (!Decimal6.sum([...amounts.values()]).isZero()) throw new Error(comparative ? 'PRIOR_TB_BALANCED' : 'TB_BALANCED');
  return { amounts, categories };
}

// Only the two primary statements. A successful calculation never establishes package readiness.
export function primaryStatements(layout: readonly StatementLine[], current: Period, prior?: Period) {
  if (validateLayout(layout).length) throw new Error('LAYOUT_VALID');
  if (!presentationReady(layout)) throw new Error('LAYOUT_SCOPE');
  const lines = [...layout].sort((a, b) => sections.indexOf(a.section) - sections.indexOf(b.section) || a.order - b.order);
  const now = aggregate(current, false), then = prior && aggregate(prior, true);
  const leaves = new Map<string, StatementLine>();
  const parents = new Map<string, string>();
  for (const line of lines) {
    if (line.kind === 'SUM_CHILD_LINES') {
      for (const child of line.childLineCodes!) if (!parents.has(child)) parents.set(child, line.lineCode);
    }
    if (line.kind !== 'MAPPED_TAXONOMY_BALANCE') continue;
    const key = normal(line.taxonomyNodeCode!);
    if (leaves.has(key)) throw new Error('MAPPING_SINGLE_USE');
    leaves.set(key, line);
    for (const period of [now, then]) {
      const section = period?.categories.get(key);
      if (section === undefined) continue;
      const sign = ['ASSETS', 'EXPENSE'].includes(section) ? 'SIGNED'
        : ['LIABILITIES', 'EQUITY', 'INCOME', 'OCI'].includes(section) ? 'INVERTED' : null;
      if (line.displaySign !== sign) throw new Error('DISPLAY_SIGNS');
    }
  }

  for (const amounts of [now.amounts, then?.amounts]) {
    if (!amounts) continue;
    for (const [key, amount] of amounts) {
      if (!amount.isZero() && !leaves.has(key)) throw new Error('BALANCES_MAPPED');
    }
  }
  const { notes, references } = statementNotes(leaves, { ...current, amounts: now.amounts },
    prior && then ? { ...prior, amounts: then.amounts } : undefined);
  const warnings: { code: string; detail: string }[] = [];
  const byCode = new Map(lines.map(line => [line.lineCode, line]));
  function column(amounts: Map<string, Decimal6>, period: string) {
    const values = evaluateLayout(lines, amounts);
    // Verify the evaluated leaves independently of subtotal and display signs.
    const mapped = values.filter(v => byCode.get(v.lineCode)?.kind === 'MAPPED_TAXONOMY_BALANCE');
    if (!Decimal6.sum(mapped.map(v => Decimal6.from(v.canonical))).isZero()) throw new Error('ACCOUNTING_EQUATION');
    const display = new Map(values.map(v => [v.lineCode, Decimal6.from(v.display).roundTo(0)]));
    for (const line of lines) {
      if (line.kind !== 'SUM_CHILD_LINES') continue;
      const children = line.childLineCodes!.filter(code => byCode.get(code)!.kind !== 'HEADING');
      if (!children.length) continue;
      const difference = Decimal6.sum(children.map(code => display.get(code)!)).subtract(display.get(line.lineCode)!);
      // Each displayed child and the displayed total can round by half a unit.
      if (difference.abs().multiply(Decimal6.from('2')).compare(Decimal6.from(String(children.length + 1))) > 0)
        throw new Error('DISPLAY_FOOTING');
      if (!difference.isZero()) warnings.push({ code: 'DISPLAY_ROUNDING',
        detail: period + ' ' + line.lineCode + ': the displayed components differ from the displayed total by ' +
          difference.toFixed(0) + ' because of rounding; the canonical amounts foot exactly.' });
    }
    return display;
  }
  const left = column(now.amounts, 'Current period');
  const right = prior && then && column(then.amounts, 'Prior period');
  const statements = definitions.map(({ code, title, sections }) => {
    const rows = lines.filter(line => sections.includes(line.section)).map(line => {
      const id = line.lineCode;
      let depth = 0;
      for (let parent = parents.get(id); parent; parent = parents.get(parent)) depth++;
      const kind = line.kind === 'HEADING' ? 'HEADING' : line.kind === 'MAPPED_TAXONOMY_BALANCE' ? 'LINE'
        : line.kind === 'SUM_CHILD_LINES' ? 'SUBTOTAL' : 'TOTAL';
      return { kind, code: id, label: line.label, depth,
        noteReference: kind === 'LINE' ? references.get(normal(line.taxonomyNodeCode!)) ?? null : null,
        current: kind === 'HEADING' ? null : left.get(id)!.toFixed(0),
        prior: kind === 'HEADING' || !right ? null : right.get(id)!.toFixed(0) };
    });
    return { code, title, rows };
  }).filter(statement => statement.rows.some(row => row.kind !== 'HEADING'));
  if (!statements.length) throw new Error('STATEMENTS');
  const outcomes: [string, string][] = [
    ['LAYOUT_VALID', 'The statement layout passes the grammar checks.'],
    ['LAYOUT_SCOPE', 'Every layout line belongs to a supported statement and kind.'],
    ['TB_BALANCED', 'The current balances net to zero at six-decimal precision.'],
    ...(prior ? [['PRIOR_TB_BALANCED', 'The comparative balances net to zero at six-decimal precision.'] as [string, string]] : []),
    ['MAPPING_SINGLE_USE', 'Each taxonomy balance appears on at most one layout line.'],
    ['BALANCES_MAPPED', 'Every non-zero balance is presented by a layout line.'],
    ['DISPLAY_SIGNS', 'Every mapped line displays with the sign implied by its statement section.'],
    ['ACCOUNTING_EQUATION', 'Total assets equal liabilities, equity and profit for the year at six-decimal precision.'],
    ['NOTE_REFERENCE', 'Every current and comparative note points to a presented face line.'],
    ['NOTE_CROSS_CAST', "Every supplied current and comparative note cross-casts to its own period's face line."],
    ['NOTE_NUMBERING', notes.length + ' stable logical note ID(s) receive deterministic draft numbers by first face-line order, then code for unlinked disclosures.'],
    ['NOTE_CONTENT', 'Preparer-supplied disclosure text and note schedules are reproduced as unreviewed inputs; no approved applicability policy or independent note review is bound.'],
    ['DISPLAY_FOOTING', 'Every displayed subtotal foots to its components within display rounding.'],
    ['STATEMENTS', statements.length + ' primary statement(s) presented from the published layout.'],
  ];
  const checks = outcomes.map(([code, detail]) => ({ code, passed: code !== 'NOTE_CONTENT', detail }));
  return { statements, notes, warnings, checks };
}
