import { Decimal6 } from '../../platform/decimal6.js';
import { profitSections } from './package-calculation.js';
import { equityMovements, type EquitySchedule } from './package-request.js';

type Period = EquitySchedule & { balances: readonly { statementSection: string; amount: string }[] };
type Movement = ReturnType<typeof equityMovements>[number];
const normalize = (value: string) => value.trim().toUpperCase();
const money = Decimal6.fromInput;

function period(input: Period) {
  if ((input.equityLines?.length ?? 0) > 35 || (input.equityTransfers?.length ?? 0) > 100) throw new Error('SUPPLEMENTARY_BOUNDS');
  const movements = equityMovements(input);
  const components = new Map(movements.map(m => [normalize(m.lineCode), m]));
  const transfers = new Map((input.equityTransfers ?? []).map(t => {
    const source = normalize(t.sourceLineCode), destination = normalize(t.destinationLineCode);
    return [[normalize(t.transferReference), source, destination].join('\0'), { ...t, source, destination }] as const;
  }));
  const totals = new Map<string, Decimal6>();
  for (const balance of input.balances) {
    const section = normalize(balance.statementSection);
    const key = profitSections.has(section) ? 'PROFIT' : section;
    totals.set(key, (totals.get(key) ?? Decimal6.zero()).add(money(balance.amount)));
  }
  // Most companies have no other comprehensive income. The schedule states it for every component, so a client without an OCI
  // account is complete when all of them say zero (docs/parity D-P91).
  const complete = components.size > 0 && ['PROFIT', 'EQUITY'].every(k => totals.has(k));
  const noOci = Decimal6.zero();
  const sum = (key: 'closingAmount' | 'profitOrLossAmount' | 'ociAmount') => Decimal6.sum(movements.map(m => money(m[key])));
  const roll = movements.length > 0 && movements.every(m => m.reconciled);
  const profit = complete && sum('profitOrLossAmount').add(totals.get('PROFIT')!).isZero();
  const oci = complete && sum('ociAmount').add(totals.get('OCI') ?? noOci).isZero();
  const closing = complete && totals.get('EQUITY')!.add(totals.get('PROFIT')!).add(totals.get('OCI') ?? noOci);
  const scheduled = sum('closingAmount');
  const sfp = !!closing && scheduled.add(closing).isZero();
  return { components, transfers, roll, profit, oci, closing, scheduled, sfp };
}

const fields: [string, (m: Movement) => Decimal6][] = [
  ['Opening balance', m => money(m.openingAmount)], ['Profit or loss', m => money(m.profitOrLossAmount)],
  ['Other comprehensive income', m => money(m.ociAmount)], ['Capital movements', m => money(m.capitalMovementAmount)],
  ['Dividends and distributions', m => money(m.dividendsAmount)], ['Reserve/component transfers in', m => m.incoming],
  ['Reserve/component transfers out', m => m.outgoing.negate()], ['Closing balance', m => money(m.closingAmount)],
];

export function equityStatement(current: Period, prior?: Period) {
  const now = period(current), then = prior && period(prior);
  const checks: { code: string; passed: boolean; detail: string }[] = [];
  const warnings: { code: string; detail: string }[] = [];
  const check = (code: string, passed: boolean, detail: string) => checks.push({ code, passed, detail });
  const row = (kind: string, code: string, label: string, depth: number, current: string | null, prior: string | null) =>
    ({ kind, code, label, depth, noteReference: null, current, prior });
  const rows: ReturnType<typeof row>[] = [];
  const codes = [...new Set([...now.components.keys(), ...(then?.components.keys() ?? [])])].sort();
  if (!codes.length) {
    rows.push(row('LINE', 'EQUITY_NOT_SUPPLIED', 'Equity movement schedule not supplied', 0, null, null));
    check('EQUITY_SCHEDULE', false, 'No equity movement schedule is available for this package.');
  } else {
    check('EQUITY_ROLLFORWARD', now.roll, now.roll
      ? 'Each current-period equity line reconciles its opening balance and recorded movements to closing balance.'
      : 'Current-period equity movements are missing or do not reconcile to closing balance.');
    check('EQUITY_PROFIT_CROSS_CAST', now.profit, now.profit
      ? 'Equity profit movements agree to the signed profit-or-loss balances.'
      : 'Equity profit movements do not cross-cast to a complete mapped profit-or-loss balance.');
    check('EQUITY_OCI_CROSS_CAST', now.oci, now.oci
      ? 'Equity OCI movements agree to the signed mapped OCI balances.'
      : 'Equity OCI movements do not cross-cast to a complete mapped OCI balance.');
    check('EQUITY_SFP_CROSS_CAST', now.sfp, now.sfp
      ? 'Equity schedule closing components cross-cast to mapped SFP equity plus current-period profit and OCI.'
      : !now.closing ? 'Mapped SFP equity and current-period profit/OCI are incomplete; the equity schedule cannot be cross-cast.'
      : 'Equity schedule closing components ' + now.scheduled.toTrimmed() +
        ' do not offset signed mapped SFP equity plus current-period profit and OCI ' + now.closing.toTrimmed() + '.');
    if (then) {
      check('EQUITY_COMPARATIVE_ROLLFORWARD', then.roll, then.roll ? 'Each comparative equity line reconciles to closing balance.'
        : 'The bound comparative has no complete equity rollforward; comparative amounts remain unavailable or unverified.');
      check('EQUITY_COMPARATIVE_PROFIT_CROSS_CAST', then.profit, then.profit
        ? 'Comparative equity profit movements cross-cast to mapped comparative profit or loss.'
        : 'Comparative equity profit movements do not cross-cast to a complete mapped comparative profit-or-loss balance.');
      check('EQUITY_COMPARATIVE_OCI_CROSS_CAST', then.oci, then.oci
        ? 'Comparative equity OCI movements cross-cast to mapped comparative OCI.'
        : 'Comparative equity OCI movements do not cross-cast to a complete mapped comparative OCI balance.');
      check('EQUITY_COMPARATIVE_SFP_CROSS_CAST', then.sfp, then.sfp
        ? 'Comparative equity schedule closing components cross-cast to mapped comparative SFP equity, profit and OCI.'
        : 'The comparative equity schedule does not cross-cast to a complete mapped comparative SFP equity, profit and OCI balance.');
    }
    for (const [index, code] of codes.entries()) {
      const left = now.components.get(code), right = then?.components.get(code);
      const prefix = 'EQ_' + index + '_';
      rows.push(row('HEADING', prefix + 'HEADING', (left ?? right!).description, 0, null, null));
      for (const [label, value] of fields) rows.push(row(label === 'Closing balance' ? 'TOTAL' : 'LINE',
        prefix + label.replaceAll(' ', '_').toUpperCase(), label, 1,
        left ? value(left).toTrimmed() : null, right ? value(right).toTrimmed() : null));
    }
    const keys = new Set([...now.transfers.keys(), ...(then?.transfers.keys() ?? [])]);
    for (const [index, key] of [...keys].sort().entries()) {
      const left = now.transfers.get(key), right = then?.transfers.get(key);
      const t = left ?? right!;
      const name = t.source + ' to ' + t.destination + ' (' + t.transferReference + '; evidence ' + t.evidenceReference + ')';
      const prefix = 'EQ_TRANSFER_' + index;
      rows.push(row('LINE', prefix + '_OUT', 'Component transfer out: ' + name, 0,
        left ? money(left.amount).negate().toTrimmed() : null, right ? money(right.amount).negate().toTrimmed() : null));
      rows.push(row('LINE', prefix + '_IN', 'Component transfer in: ' + name, 0,
        left ? money(left.amount).toTrimmed() : null, right ? money(right.amount).toTrimmed() : null));
    }
    check('EQUITY_SOURCE_LINEAGE', false, 'Equity evidence references are preparer-entered text and are not resolved to accepted source records.');
    warnings.push({ code: 'EQUITY_READINESS_PENDING',
      detail: 'Equity movements remain an unapproved draft; source-record lineage and professional policy are incomplete.' });
  }
  if (then && !then.components.size) check('EQUITY_COMPARATIVE', false,
    'The comparative package has no equity movement schedule; comparative amounts are shown as unavailable.');
  return { statement: { code: 'CHANGES_IN_EQUITY', title: 'Statement of changes in equity', rows }, checks, warnings };
}
