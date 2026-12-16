import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';

const money = Decimal6.fromInput;
const amount = z.string().regex(/^-?\d{1,13}(\.\d{1,6})?$/);
const nonzero = amount.refine(v => /[1-9]/.test(v));
const positive = nonzero.refine(v => !v.startsWith('-'));
const text = (max: number) => z.string().trim().min(1).max(max).refine(v => !v.includes('\0'));
const code = text(100);
const reference = text(2000);
const id = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const date = z.iso.date().refine(v => !v.startsWith('0000'));
const references = z.array(reference).min(1).max(50);
const allocation = z.strictObject({ generalLedgerLineId: id, signedAmount: nonzero });
const sourceAllocations = z.array(allocation).max(100).nullish();
const roles = {
  STARTING_PROFIT_SUBTOTAL: ['OPERATING'], NONCASH_PROFIT_ADJUSTMENT: ['OPERATING'], OPERATING_BALANCE_MOVEMENT: ['OPERATING'],
  INVESTING_CASH_MOVEMENT: ['INVESTING'], FINANCING_CASH_MOVEMENT: ['FINANCING'],
  NONCASH_INVESTING_FINANCING_DISCLOSURE: ['INVESTING', 'FINANCING'],
};
const movement = z.strictObject({
  section: z.enum(['OPERATING', 'INVESTING', 'FINANCING']), description: reference, amount, isNonCash: z.boolean().default(false),
  movementDate: date, activityCode: z.string().trim().regex(/^[a-zA-Z0-9_.-]{1,100}$/), sourceReferences: references,
  classificationRationale: reference, sourceAllocations,
  scheduleSourceAllocations: z.array(z.strictObject({ specialistScheduleId: id, componentCode: z.enum(['DEPRECIATION', 'IMPAIRMENT']),
    signedAmount: positive })).max(100).nullish(),
  calculationRole: z.enum(Object.keys(roles) as (keyof typeof roles)[]).nullish(),
});
const disclosure = z.strictObject({ code, response: z.string().trim().max(4000).refine(v => !v.includes('\0')), notApplicable: z.boolean(),
  rationale: z.string().trim().max(2000).refine(v => !v.includes('\0')).nullish() });
const equity = z.strictObject({ lineCode: code, description: reference, openingAmount: amount, profitOrLossAmount: amount,
  ociAmount: amount, capitalMovementAmount: amount, dividendsAmount: amount, closingAmount: amount, evidenceReference: reference });
const transfer = z.strictObject({ transferReference: code, sourceLineCode: code, destinationLineCode: code,
  amount: positive, evidenceReference: reference });
const note = z.strictObject({ noteCode: code, faceDestinationCode: code, amount, evidenceReference: reference, sourceAllocations });
const supplementary = z.strictObject({
  cashBeginning: amount, cashEnding: amount, cashAccountCodes: z.array(code).min(1).max(100),
  openingCashEvidenceReferences: references, closingCashEvidenceReferences: references,
  cashFlowLines: z.array(movement).min(1).max(2000), disclosures: z.array(disclosure).min(1).max(2000),
  equityLines: z.array(equity).min(1).max(2000).nullish(), equityTransfers: z.array(transfer).max(100).nullish(),
  noteLines: z.array(note).min(1).max(2000).nullish(),
  fxCashEffects: z.array(z.strictObject({ currencyPair: text(20), amount: nonzero, evidenceReference: reference })).max(2000).nullish(),
  fxCashAssessment: z.strictObject({ state: z.enum(['ASSESSED_ZERO', 'EFFECTS_RECORDED']), evidenceReference: reference, rationale: reference }).nullish(),
  comparative: z.strictObject({ packageId: id, basis: code, evidenceReference: reference }).nullish(),
});
const request = z.strictObject({
  mappingVersionId: id, adjustmentPlanId: id, framework: text(50), periodStart: date, periodEnd: date,
  templateVersion: text(200), supplementaryInformation: supplementary.nullish(),
});
export type PackageRequest = z.infer<typeof request>;
export type Schedules = z.infer<typeof supplementary>;
export const invalidPackage = (message: string) => new UiError(400, 'accounting.package-invalid', message);

function unique(values: string[], name: string) {
  if (new Set(values).size !== values.length) throw invalidPackage('Use distinct ' + name + '.');
}

export type EquitySchedule = {
  equityLines?: readonly Omit<z.infer<typeof equity>, 'evidenceReference'>[] | null;
  equityTransfers?: readonly z.infer<typeof transfer>[] | null;
};

export function equityMovements(input: EquitySchedule) {
  const lines = input.equityLines ?? [], transfers = input.equityTransfers ?? [];
  const codes = lines.map(l => l.lineCode.trim().toUpperCase());
  unique(codes, 'equity line codes');
  unique(transfers.map(t => t.transferReference.trim().toUpperCase()), 'transfer references');
  const net = new Map(codes.map(c => [c, { incoming: Decimal6.zero(), outgoing: Decimal6.zero() }]));
  for (const t of transfers) {
    const from = t.sourceLineCode.trim().toUpperCase(), to = t.destinationLineCode.trim().toUpperCase();
    if (from === to || !net.has(from) || !net.has(to)) throw invalidPackage('Choose two distinct equity components in this package.');
    const source = net.get(from)!, destination = net.get(to)!;
    const value = money(t.amount);
    if (!value.isPositive()) throw invalidPackage('Transfer amounts must be positive.');
    source.outgoing = source.outgoing.add(value);
    destination.incoming = destination.incoming.add(value);
  }
  return lines.map(l => {
    const { incoming, outgoing } = net.get(l.lineCode.trim().toUpperCase())!;
    const closing = Decimal6.sum([l.openingAmount, l.profitOrLossAmount, l.ociAmount, l.capitalMovementAmount].map(money))
      .subtract(money(l.dividendsAmount)).add(incoming).subtract(outgoing);
    return { ...l, incoming, outgoing, reconciled: closing.equals(money(l.closingAmount)) };
  });
}

function checkEquity(input: Schedules) {
  if (equityMovements(input).some(line => !line.reconciled))
    throw invalidPackage('Each equity component must reconcile through its transfers to closing.');
}

export function includedInBridge(role: string | null | undefined, isNonCash: boolean) {
  return role ? role !== 'NONCASH_INVESTING_FINANCING_DISCLOSURE' : !isNonCash;
}

function checkCash(input: Schedules, start: string, end: string) {
  unique(input.cashAccountCodes.map(s => s.toUpperCase()), 'cash accounts');
  unique(input.openingCashEvidenceReferences, 'opening evidence references');
  unique(input.closingCashEvidenceReferences, 'closing evidence references');
  const effects = input.fxCashEffects ?? [];
  if (input.fxCashAssessment && (input.fxCashAssessment.state === 'EFFECTS_RECORDED') !== !!effects.length)
    throw invalidPackage('Reconcile the FX assessment with the recorded effects.');
  const lines = input.cashFlowLines;
  unique(lines.map(l => JSON.stringify([l.section, l.description])), 'cash-flow descriptions within each section');
  const classified = lines.some(l => l.calculationRole);
  let closing = money(input.cashBeginning).add(Decimal6.sum(effects.map(f => money(f.amount))));
  for (const line of lines) {
    const { calculationRole: role, isNonCash, movementDate, section } = line;
    if (movementDate < start || movementDate > end) throw invalidPackage('Choose a movement date within the reporting period.');
    unique(line.sourceReferences, 'movement evidence references');
    if (classified && (!role || !roles[role].includes(section) ||
      role !== 'OPERATING_BALANCE_MOVEMENT' && role.startsWith('NONCASH_') !== isNonCash))
      throw invalidPackage('Use consistent calculation roles, sections and noncash flags for all movements.');
    const gl = line.sourceAllocations ?? [], specialist = line.scheduleSourceAllocations ?? [];
    if (specialist.length && (gl.length || !isNonCash)) throw invalidPackage('Use specialist components only for separate noncash movements.');
    unique(gl.map(a => a.generalLedgerLineId), 'ledger lines per movement');
    unique(specialist.map(a => a.specialistScheduleId + '/' + a.componentCode), 'specialist components per movement');
    const total = Decimal6.sum([...gl, ...specialist].map(a => money(a.signedAmount)));
    const contribution = isNonCash ? total : total.negate();
    const value = money(line.amount);
    if (!contribution.isZero() && (contribution.isPositive() !== value.isPositive() || contribution.abs().compare(value.abs()) > 0))
      throw invalidPackage('Source contributions exceed or oppose the movement.');
    if (includedInBridge(role, isNonCash)) closing = closing.add(value);
  }
  if (!closing.equals(money(input.cashEnding))) throw invalidPackage('Cash movements and FX effects must reconcile opening and closing cash.');
}

export function readPackageRequest(body: unknown) {
  const parsed = request.safeParse(body);
  if (!parsed.success) throw invalidPackage('Provide bounded schedules, exact decimal strings and a valid reporting context.');
  const { periodStart, periodEnd, supplementaryInformation: input } = parsed.data;
  if (periodStart > periodEnd) throw invalidPackage('Reporting period must be an ordered ISO date range.');
  if (input) {
    checkCash(input, periodStart, periodEnd);
    checkEquity(input);
    unique(input.disclosures.map(d => d.code.toUpperCase()), 'disclosure codes');
    if (input.disclosures.some(d => d.notApplicable ? !d.rationale : !d.response))
      throw invalidPackage('Provide a response or not-applicable rationale for each disclosure.');
    unique((input.noteLines ?? []).map(n => JSON.stringify([n.noteCode.toUpperCase(), n.faceDestinationCode.toUpperCase()])), 'note and face identities');
    for (const n of input.noteLines ?? []) {
      const lines = n.sourceAllocations ?? [];
      unique(lines.map(a => a.generalLedgerLineId), 'source lines per note');
      if (lines.length && !Decimal6.sum(lines.map(a => money(a.signedAmount))).equals(money(n.amount)))
        throw invalidPackage('The source lines must cross-cast to the note amount.');
    }
  }
  return parsed.data;
}

// The source calculation digest omits allocations and FX assessment evidence.
// Hash the entire validated projection in schema order, including after a JSONB round trip.
export function packageRequestHash(value: PackageRequest) {
  return createHash('sha256').update(JSON.stringify(request.parse(value))).digest('hex');
}

export const BUILD_PACKAGE = 'BuildFinancialPackage.v1';
