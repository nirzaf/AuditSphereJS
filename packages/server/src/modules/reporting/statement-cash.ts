import { Decimal6 } from '../../platform/decimal6.js';
import { includedInBridge } from './package-request.js';

type Movement = { section: string; activityCode: string | null; isNonCash: boolean; calculationRole?: string | null;
  description: string; amount: string; sourceResolved: boolean };
type Check = { code: string; passed: boolean; detail: string };
type Period = {
  cashBeginning: string | null; cashEnding: string | null;
  cashFlowLines: readonly Movement[]; fxCashEffects: readonly { currencyPair: string; amount: string }[];
  fxCashAssessment?: { state: string } | null; cashFlowSourceApproved: boolean;
  packageValidations: readonly Check[];
};
const sections = ['OPERATING', 'INVESTING', 'FINANCING'];
const roles = new Map([
  ['STARTING_PROFIT_SUBTOTAL', 'Starting profit'], ['NONCASH_PROFIT_ADJUSTMENT', 'Profit reconciliation'],
  ['OPERATING_BALANCE_MOVEMENT', 'Operating balance movement'], ['INVESTING_CASH_MOVEMENT', 'Investing cash movement'],
  ['FINANCING_CASH_MOVEMENT', 'Financing cash movement'],
  ['NONCASH_INVESTING_FINANCING_DISCLOSURE', 'Noncash investing/financing disclosure'],
]);
const normal = (value: string) => value.trim().toUpperCase();
const money = Decimal6.fromInput;
function period(p: Period) {
  if (p.cashFlowLines.length > 100 || p.fxCashEffects.length > 100) throw new Error('SUPPLEMENTARY_BOUNDS');
  const movements = new Map<string, Movement>();
  const totals = new Map<string, Decimal6>();
  for (const line of p.cashFlowLines) {
    const section = normal(line.section), role = normal(line.calculationRole ?? '');
    if (!sections.includes(section) || (role && !roles.has(role))) throw new Error('CASH_FLOW_CLASSIFICATION');
    const key = [section, normal(line.activityCode ?? ''), line.isNonCash ? 'True' : 'False', role, line.description.trim()].join('\u001f');
    if (movements.has(key)) throw new Error('CASH_FLOW_DUPLICATE');
    movements.set(key, line);
    if (includedInBridge(role, line.isNonCash))
      totals.set(section, (totals.get(section) ?? Decimal6.zero()).add(money(line.amount)));
  }
  const effects = new Map<string, Decimal6>();
  for (const effect of p.fxCashEffects) {
    const key = normal(effect.currencyPair);
    effects.set(key, (effects.get(key) ?? Decimal6.zero()).add(money(effect.amount)));
  }
  const state = p.fxCashAssessment?.state;
  const assessed = state === 'ASSESSED_ZERO' ? !effects.size
    : state === 'EFFECTS_RECORDED' && effects.size > 0 && p.fxCashEffects.every(f => !money(f.amount).isZero());
  const reviewed = assessed && p.cashFlowSourceApproved;
  const missing = sections.filter(s => !totals.has(s));
  const fx = Decimal6.sum([...effects.values()]);
  const net = reviewed && !missing.length ? Decimal6.sum([...totals.values()]).add(fx) : null;
  const bridge = net !== null && p.cashBeginning !== null && p.cashEnding !== null &&
    money(p.cashBeginning).add(net).equals(money(p.cashEnding));
  const checks = p.packageValidations.filter(c => c.code === 'CASH_FLOW_RECONCILED');
  const validation = checks.length === 1 ? checks[0] : undefined;
  return { movements, totals, effects, state, reviewed, missing, fx, net, bridge, validation };
}

export function cashStatement(current: Period, prior?: Period) {
  const now = period(current), then = prior && period(prior);
  const checks: Check[] = [], warnings: { code: string; detail: string }[] = [];
  const check = (code: string, passed: boolean, detail: string) => checks.push({ code, passed, detail });
  const text = (value?: Decimal6 | string | null) =>
    value == null ? null : (typeof value === 'string' ? money(value) : value).toTrimmed();
  const row = (kind: string, code: string, label: string, depth = 0, left?: Decimal6 | string | null, right?: Decimal6 | string | null) =>
    ({ kind, code, label, depth, noteReference: null, current: text(left), prior: text(right) });
  const rows: ReturnType<typeof row>[] = [];
  let index = 0;
  const keys = [...new Set([...now.movements.keys(), ...(then?.movements.keys() ?? [])])].sort();
  for (const section of sections) {
    const title = section[0] + section.slice(1).toLowerCase();
    const prefix = 'CF_' + section;
    rows.push(row('HEADING', prefix + '_HEADING', title + ' activities'));
    const matches = keys.filter(k => k.startsWith(section + '\u001f'));
    if (!matches.length) {
      rows.push(row('LINE', prefix + '_NOT_SUPPLIED', title + ' movements not supplied', 1));
      continue;
    }
    for (const key of matches) {
      const left = now.movements.get(key), right = then?.movements.get(key);
      const line = left ?? right!;
      const label = roles.get(normal(line.calculationRole ?? '')) ?? (line.isNonCash ? 'Noncash transaction' : '');
      rows.push(row('LINE', 'CF_' + index++, (label ? label + ' — ' : '') + line.description, 1, left?.amount, right?.amount));
    }
    rows.push(row('SUBTOTAL', prefix + '_TOTAL', 'Net ' + section.toLowerCase() + ' cash flows', 0,
      now.totals.get(section), then?.totals.get(section)));
  }
  rows.push(row('HEADING', 'CF_FX_HEADING', 'Foreign exchange effect on cash'));
  const pairs = [...new Set([...now.effects.keys(), ...(then?.effects.keys() ?? [])])].sort();
  if (pairs.length) {
    for (const pair of pairs) rows.push(row('LINE', 'CF_FX_' + index++, pair, 1, now.effects.get(pair), then?.effects.get(pair)));
    rows.push(row('SUBTOTAL', 'CF_FX_TOTAL', 'Total foreign exchange effect on cash', 0,
      now.effects.size ? now.fx : null, then?.effects.size ? then.fx : null));
  } else if (now.state === 'ASSESSED_ZERO') {
    rows.push(row('LINE', 'CF_FX_ASSESSED_ZERO', 'Foreign exchange effect assessed at zero', 1, '0',
      then?.state === 'ASSESSED_ZERO' ? '0' : null));
  } else rows.push(row('LINE', 'CF_FX_NOT_SUPPLIED', 'Foreign exchange effect not supplied', 1));
  rows.push(row('LINE', 'CF_BEGINNING_CASH', 'Cash and cash equivalents at beginning of period', 0, current.cashBeginning, prior?.cashBeginning),
    row('SUBTOTAL', 'CF_NET_CHANGE', 'Net increase / (decrease) in cash', 0, now.net, then?.net),
    row('TOTAL', 'CF_ENDING_CASH', 'Cash and cash equivalents at end of period', 0, current.cashEnding, prior?.cashEnding));

  check('CASH_FLOW_FX_ASSESSMENT', now.reviewed, now.reviewed
    ? now.state === 'ASSESSED_ZERO'
      ? 'The preparer assessed no FX cash effect with evidence, and an independent reviewer approved that exact assessment.'
      : 'The recorded FX cash effects and their evidence were independently reviewed with the cash-flow source links.'
    : !now.state ? 'The FX cash-effect population has not been assessed; missing data is not treated as zero.'
      : 'The FX assessment is inconsistent with its effect rows or has no current independent review.');
  if (then) check('PRIOR_CASH_FLOW_FX_ASSESSMENT', then.reviewed, then.reviewed
    ? 'The comparative FX cash-effect population and effect rows were independently reviewed against the current accepted ledger for that period.'
    : !then.state ? 'The comparative FX cash-effect population has not been assessed; missing data is not treated as zero.'
      : 'The comparative FX assessment is inconsistent with its effect rows or has no current independent review.');
  check('CASH_FLOW_REQUIRED_SECTIONS', !now.missing.length, now.missing.length
    ? 'Cash-flow movements are missing or have no cash amount for: ' + now.missing.join(', ') + '.'
    : 'Operating, investing and financing cash movements are all present.');
  check('CASH_FLOW_BRIDGE', now.bridge, now.bridge
    ? 'Supplied operating, investing, financing and FX amounts reconcile opening to closing cash.'
    : 'The cash-flow bridge is incomplete or does not reconcile; missing sections and FX effects are not assumed to be zero.');
  check('CASH_FLOW_PACKAGE_RECONCILIATION', now.validation?.passed === true, now.validation?.detail ??
    'No persisted package validation confirms the cash bridge and selected closing-cash account population.');
  if (then) {
    check('CASH_FLOW_COMPARATIVE_REQUIRED_SECTIONS', !then.missing.length, then.missing.length
      ? 'The bound comparative is missing one or more required cash-flow sections.'
      : 'Comparative operating, investing and financing cash movements are all present.');
    check('CASH_FLOW_COMPARATIVE_BRIDGE', then.bridge, then.bridge
      ? 'Comparative cash movements and FX reconcile opening to closing cash.'
      : 'The comparative cash-flow bridge is incomplete or does not reconcile.');
    check('CASH_FLOW_COMPARATIVE_PACKAGE_RECONCILIATION', then.validation?.passed === true, then.validation?.detail ??
      'No persisted comparative package validation confirms the cash bridge and selected closing-cash account population.');
  }
  if (keys.length) {
    const unresolved = [...current.cashFlowLines, ...(prior?.cashFlowLines ?? [])].filter(line => !line.sourceResolved).length;
    const resolved = now.movements.size > 0 && !unresolved && current.cashFlowSourceApproved &&
      (!prior?.cashFlowLines.length || prior.cashFlowSourceApproved);
    check('CASH_FLOW_SOURCE_LINEAGE', resolved, resolved
      ? 'Every cash-flow movement is fully allocated to accepted general-ledger lines and independently approved.'
      : unresolved ? unresolved + ' cash-flow movement(s) are not fully allocated to accepted general-ledger lines.'
        : 'The cash-flow source links have no current independent approval.');
    if (!resolved) warnings.push({ code: 'CASH_FLOW_LINEAGE_PENDING',
      detail: 'Cash-flow movements are a draft schedule; evidence references and classifications are not source-verified.' });
  }
  if (then && !then.movements.size) check('CASH_FLOW_COMPARATIVE', false,
    'The comparative package has no cash-flow schedule; comparative amounts are unavailable.');
  if (!now.movements.size) check('CASH_FLOW_SCHEDULE', false, 'No cash-flow movement schedule is available for this package.');
  return { statement: { code: 'CASH_FLOWS', title: 'Statement of cash flows', rows }, checks, warnings };
}
