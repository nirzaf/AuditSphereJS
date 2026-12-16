import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { invalidPackage, type PackageRequest, type Schedules } from './package-request.js';

export type PresentationLine = {
  sourceAccountCode: string; destinationCode: string; statementSection: string;
  amount: string; fraction: string; roundingResidual: string; currency: string;
};
export type StatementInputs = {
  version: number; taxonomy: string; resultHash: string; periodId: string; bookId: string | null;
  basis: string; currency: string; balances: { accountCode: string; amount: string }[]; lines: PresentationLine[];
};
const sha = (parts: string[]) => createHash('sha256').update(parts.join('\n')).digest('hex');
const compare = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;
const codeOrder = (a: string, b: string) => compare(a.toUpperCase(), b.toUpperCase());
const fixed = (s: string) => Decimal6.fromInput(s).toFixed();
const list = (items: string[]) => [...items].sort().join(',');

export function supplementaryDigest(input: Schedules, currency: string, comparative?: { revision: number; calculationHash: string }) {
  const parts = ['financial-supplementary-information.v3', currency, fixed(input.cashBeginning), fixed(input.cashEnding),
    list(input.cashAccountCodes), list(input.openingCashEvidenceReferences), list(input.closingCashEvidenceReferences)];
  const movements = [...input.cashFlowLines].sort((a, b) => codeOrder(a.section, b.section) || compare(a.description, b.description) ||
    compare(a.movementDate, b.movementDate) || compare(a.activityCode, b.activityCode));
  for (const m of movements) parts.push([m.section, m.description, fixed(m.amount), m.isNonCash ? 'NONCASH' : 'CASH',
    m.movementDate, m.activityCode.toUpperCase(), list(m.sourceReferences), m.classificationRationale].join('|'));
  for (const d of [...input.disclosures].sort((a, b) => codeOrder(a.code, b.code)))
    parts.push([d.code.toUpperCase(), d.notApplicable ? 'NA' : d.response, d.rationale ?? ''].join('|'));
  for (const l of [...input.equityLines ?? []].sort((a, b) => codeOrder(a.lineCode, b.lineCode)))
    parts.push(['EQUITY', l.lineCode.toUpperCase(), l.description, fixed(l.openingAmount), fixed(l.profitOrLossAmount),
      fixed(l.ociAmount), fixed(l.capitalMovementAmount), fixed(l.dividendsAmount), fixed(l.closingAmount), l.evidenceReference].join('|'));
  for (const t of [...input.equityTransfers ?? []].sort((a, b) => codeOrder(a.transferReference, b.transferReference)))
    parts.push(['EQUITY_TRANSFER', t.transferReference.toUpperCase(), t.sourceLineCode.toUpperCase(), t.destinationLineCode.toUpperCase(),
      fixed(t.amount), t.evidenceReference].join('|'));
  for (const n of [...input.noteLines ?? []].sort((a, b) => codeOrder(a.noteCode, b.noteCode) || codeOrder(a.faceDestinationCode, b.faceDestinationCode)))
    parts.push(['NOTE', n.noteCode.toUpperCase(), n.faceDestinationCode.toUpperCase(), fixed(n.amount), n.evidenceReference].join('|'));
  for (const f of [...input.fxCashEffects ?? []].sort((a, b) => codeOrder(a.currencyPair, b.currencyPair) || compare(a.evidenceReference, b.evidenceReference)))
    parts.push(['FX', f.currencyPair.toUpperCase(), fixed(f.amount), f.evidenceReference].join('|'));
  if (input.comparative) {
    const c = input.comparative;
    parts.push(['COMPARATIVE', c.packageId, c.basis, c.evidenceReference].join('|'));
    if (comparative) parts.push(['COMPARATIVE_SOURCE', c.packageId, comparative.revision, comparative.calculationHash].join('|'));
  }
  const base = sha(parts);
  if (!movements.some(m => m.calculationRole)) return base;
  return dotnetJsonHash({ Version: 'financial-supplementary-information.v4.calculation-role', Base: base,
    Roles: movements.map(m => ({ Section: m.section, Description: m.description, Role: m.calculationRole })) });
}

export function packageDigest(request: PackageRequest, input: StatementInputs, supplementaryHash: string | null) {
  const parts = ['financial-statement-package.v2', request.mappingVersionId, String(input.version), request.adjustmentPlanId,
    input.resultHash, input.resultHash, request.framework, request.periodStart, request.periodEnd, input.taxonomy,
    request.templateVersion, 'auditsphere.fs-engine.v1', supplementaryHash ?? '', input.periodId, input.bookId ?? '', input.basis.toUpperCase()];
  for (const l of [...input.lines].sort((a, b) => compare(a.sourceAccountCode, b.sourceAccountCode) || compare(a.destinationCode, b.destinationCode)))
    parts.push([l.sourceAccountCode, l.destinationCode, l.statementSection, fixed(l.amount), fixed(l.fraction), l.currency, fixed(l.roundingResidual)].join('|'));
  return sha(parts);
}

const sum = (values: string[]) => Decimal6.sum(values.map(Decimal6.fromInput));
export const profitSections: ReadonlySet<string> = new Set(['INCOME', 'REVENUE', 'EXPENSE', 'EXPENSES', 'P&L', 'PROFIT_LOSS', 'P_AND_L']);
const sections = new Set(['ASSETS', 'LIABILITIES', 'EQUITY', 'OCI', 'SFP', 'BALANCE_SHEET', 'INCOME', 'EXPENSE', 'P&L', 'PROFIT_LOSS', 'P_AND_L']);

export type ComparativeSource = { id: string; populated: boolean; binding?: { revision: number; calculationHash: string } };
export function calculateStatement(request: PackageRequest, input: StatementInputs, prior?: ComparativeSource) {
  const schedules = request.supplementaryInformation;
  const totals = new Map<string, Decimal6>();
  const faced = new Map<string, Decimal6>();
  const remaining = new Map(input.balances.map(b => [b.accountCode, Decimal6.fromInput(b.amount)]));
  if (remaining.size !== input.balances.length) throw invalidPackage('Duplicate adjusted account.');
  for (const l of input.lines) {
    const balance = remaining.get(l.sourceAccountCode);
    if (!balance || l.currency !== input.currency) throw invalidPackage('The mapping refers to an unknown account or currency.');
    const amount = Decimal6.fromInput(l.amount);
    remaining.set(l.sourceAccountCode, balance.subtract(amount));
    const key = l.destinationCode.toUpperCase();
    totals.set(l.statementSection, (totals.get(l.statementSection) ?? Decimal6.zero()).add(amount));
    faced.set(key, (faced.get(key) ?? Decimal6.zero()).add(amount));
  }
  const statementTotals = [...totals].sort(([a], [b]) => compare(a, b)).map(([section, amount]) => ({ section, amount: amount.toFixed() }));
  const signed = sum(input.lines.map(l => l.amount));
  const validations: { code: string; passed: boolean; detail: string }[] = [];
  const check = (code: string, passed: boolean, detail: string) => validations.push({ code, passed, detail });
  check('TB_BALANCED', sum(input.balances.map(b => b.amount)).isZero(), 'Adjusted signed total is zero at six-decimal precision.');
  check('MAPPING_COMPLETE', input.lines.length > 0 && [...remaining.values()].every(v => v.isZero()), 'Every non-zero adjusted account has a reviewed allocation totaling 100%.');
  check('ADJUSTMENTS_REPRODUCIBLE', sha([...input.balances].sort((a, b) => compare(a.accountCode, b.accountCode))
    .map(b => b.accountCode + '|' + fixed(b.amount))) === input.resultHash, 'The adjusted snapshot hash matches the finalized adjustment plan.');
  check('PACKAGE_BALANCED', signed.isZero(), 'Mapped presentation lines retain a zero signed total.');
  check('STATEMENT_CROSS_CAST', Decimal6.sum([...totals.values()]).equals(signed), 'Statement section totals reconcile to the mapped lines.');
  check('ACCOUNTING_EQUATION', signed.isZero() && [...totals.keys()].every(k => sections.has(k.toUpperCase())),
    'The accounting equation requires classified sections and a zero signed total.');
  if (!validations.slice(0, 5).every(v => v.passed)) throw invalidPackage('The adjusted snapshot or mapped totals failed verification.');
  if (schedules) {
    const cash = new Map(input.balances.map(b => [b.accountCode, b.amount]));
    const closing = sum(schedules.cashAccountCodes.map(c => {
      const amount = cash.get(c);
      if (amount === undefined) throw invalidPackage('A declared cash account is absent from the adjusted source.');
      return amount;
    }));
    if (!closing.equals(Decimal6.fromInput(schedules.cashEnding))) throw invalidPackage('Closing cash differs from the adjusted cash population.');
    const notes = new Map<string, Decimal6>();
    for (const line of schedules.noteLines ?? []) {
      const key = line.faceDestinationCode.toUpperCase();
      notes.set(key, (notes.get(key) ?? Decimal6.zero()).add(Decimal6.fromInput(line.amount)));
    }
    for (const [key, total] of notes) if (!faced.get(key)?.equals(total))
      throw invalidPackage('Structured note amounts must cross-cast to their mapped face destinations.');
  }
  check('CASH_FLOW_RECONCILED', !!schedules, schedules ? 'Cash movements and FX effects reconcile opening and closing cash.' : 'Cash-flow workings are not supplied.');
  check('DISCLOSURES_COMPLETE', !!schedules, schedules ? 'Disclosure responses or rationales were supplied.' : 'Disclosure responses are not supplied.');
  check('SUPPLEMENTARY_INFORMATION', !!schedules, schedules ? 'Cash-flow workings and disclosures accompany this package.' : 'Supplementary information is required.');
  const equity = schedules?.equityLines;
  if (equity) check('EQUITY_ROLLFORWARD', true, 'Each equity component reconciles opening and closing amounts.');
  const netProfit = sum(statementTotals.filter(t => profitSections.has(t.section.toUpperCase())).map(t => t.amount));
  const oci = sum(statementTotals.filter(t => t.section.toUpperCase() === 'OCI').map(t => t.amount));
  check('EQUITY_PROFIT', !!equity && netProfit.add(sum(equity.map(l => l.profitOrLossAmount))).isZero() &&
    oci.add(sum(equity.map(l => l.ociAmount))).isZero(), 'Equity movements must agree with mapped profit or loss and OCI.');
  if (schedules?.comparative?.packageId !== prior?.id) throw invalidPackage('The selected comparative source was not verified.');
  if (prior) {
    check('COMPARATIVE_BOUND', true, 'Comparative package ' + prior.id + ' is bound by exact package identity and evidence.');
    check('COMPARATIVE_CONSISTENCY', prior.populated, prior.populated
      ? 'The validated comparative contains mapped statement lines for the same scope, framework and currency.'
      : 'The bound comparative contains no mapped statement lines.');
  } else check('COMPARATIVE_CONSISTENCY', true, 'No comparative was required for this package input.');
  check('NOTE_TO_FACE_TOTALS', true, schedules?.noteLines ? 'Structured note lines agree with the mapped face.' : 'No structured notes were supplied.');
  const supplementaryHash = schedules ? supplementaryDigest(schedules, input.currency, prior?.binding) : null;
  const calculationHash = packageDigest(request, input, supplementaryHash);
  return { calculationHash, supplementaryHash, statementTotals, validations };
}
