import { z } from 'zod';
import { Decimal6, roundHalfEvenDiv } from '../../platform/decimal6.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { UiError } from '../../platform/ui-errors.js';

export const valuationKind = z.enum(['ECL', 'INVENTORY']);
export const valuationId = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
export const valuationHash = z.string().regex(/^[a-f0-9]{64}$/i);
const text = (limit: number) => z.string().max(limit).refine(v => !!v.trim());
const amount = z.string().regex(/^-?\d{1,13}(?:\.\d{1,6})?$/, { abort: true }).refine(v => Decimal6.fromInput(v).minor >= 0n);
const rate = amount.refine(v => Decimal6.fromInput(v).minor <= 1000000n);
const empty = z.null().default(null);
const common = { methodologyVersion: text(100), assumptionsHash: valuationHash };
const reason = { reason: text(4000), evidenceReference: text(2000) };
const methods = [
  z.strictObject({ method: z.literal('PROVISION_MATRIX_V1'), ...common, probabilityOfDefault: rate,
    lossGivenDefault: rate, managementOverlay: amount, managementExpectedLoss: amount, bookedAmount: amount,
    quantity: empty, unitCost: empty, nrvPerUnit: empty, obsolescenceReserve: empty, bookAmount: empty }),
  z.strictObject({ method: z.literal('LOWER_COST_NRV_V1'), ...common, probabilityOfDefault: empty,
    lossGivenDefault: empty, managementOverlay: empty, managementExpectedLoss: empty, bookedAmount: empty,
    quantity: amount, unitCost: amount, nrvPerUnit: amount, obsolescenceReserve: amount, bookAmount: amount }),
] as const;
export const valuationInputs = z.discriminatedUnion('method', methods);
const fields = z.discriminatedUnion('method', [methods[0].extend(reason), methods[1].extend(reason)]);
const command = z.strictObject({ requestId: valuationId, reviewBasis: valuationHash, fields, reviewed: z.boolean().default(false) });
const rejected = (message: string) => new UiError(400, 'accounting.reconciliation-rejected', message);

export function valuationRequest(kind: string, body: unknown, save: boolean) {
  const parsed = command.safeParse(body);
  if (!parsed.success || !valuationKind.safeParse(kind).success || (save && !parsed.data.reviewed) ||
    (kind === 'ECL') !== (parsed.data.fields.method === 'PROVISION_MATRIX_V1'))
    throw rejected(save ? 'Preview and explicitly confirm this exact valuation intent.'
      : 'Use the supported method and all explicit bounded six-decimal inputs, assumptions, reason and evidence reference.');
  return parsed.data;
}

export function valuationIntent(actor: { firmId: string; userId: string; generation: string }, kind: string, id: string,
  request: z.infer<typeof command>) {
  const epoch = Number(actor.generation);
  if (!Number.isSafeInteger(epoch)) throw rejected('Invalid session generation.');
  const Fields = Object.fromEntries(Object.entries(request.fields).map(([k, v]) => [k.charAt(0).toUpperCase() + k.slice(1), v]));
  return dotnetJsonHash({ FirmId: actor.firmId, UserId: actor.userId, SessionEpoch: epoch, kind, id,
    RequestId: request.requestId, ReviewBasis: request.reviewBasis, Fields });
}

const minor = (v: string) => Decimal6.fromInput(v).minor;
const unit = 1000000n;
const maximum = 10n ** 19n - 1n;
function fixed(v: bigint) {
  if (v > maximum || v < -maximum)
    throw rejected('The calculated amount exceeds the supported accounting precision. No result is published.');
  return Decimal6.from(v).divide(Decimal6.from(unit)).toFixed();
}

// System.Decimal reduces scale only when a product or sum exceeds its 96-bit coefficient.
// Keep the original scale for addition, then normalize the complete amount once.
function decimalCoefficient(value: bigint) {
  const limit = (1n << 96n) - 1n;
  let divisor = 1n;
  while (roundHalfEvenDiv(value, divisor) > limit) divisor *= 10n;
  return roundHalfEvenDiv(value, divisor) * divisor;
}

export function valuationAmounts(sourceTotal: string, f: z.infer<typeof valuationInputs>) {
  let exposure = 0n, result: bigint, booked: bigint;
  if (f.method === 'PROVISION_MATRIX_V1') {
    const total = minor(sourceTotal);
    exposure = total > 0n ? total : 0n;
    const product = decimalCoefficient(exposure * minor(f.probabilityOfDefault) * minor(f.lossGivenDefault));
    result = roundHalfEvenDiv(decimalCoefficient(product + minor(f.managementOverlay) * unit * unit), unit * unit);
    booked = minor(f.bookedAmount);
  } else {
    const cost = minor(f.unitCost), nrv = minor(f.nrvPerUnit);
    result = roundHalfEvenDiv(minor(f.quantity) * (cost < nrv ? cost : nrv) - minor(f.obsolescenceReserve) * unit, unit);
    booked = minor(f.bookAmount);
  }
  return { eligibleExposure: fixed(exposure), calculatedAmount: fixed(result), bookedAmount: fixed(booked),
    difference: fixed(result - booked) };
}
