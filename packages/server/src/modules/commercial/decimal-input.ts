import type { Prisma } from '../../generated/prisma/client.js';
import { roundHalfEvenDiv } from '../../platform/decimal6.js';

/** Exact decimal text helpers for the source's commercial settings inputs and their "0.######" rendering. */
/** An exact decimal as parsed text: digits and an optional point, no sign, exponent, separator or space (source DecimalInput). */
export type ExactDecimal = { digits: bigint; scale: number };
export function decimalInput(value: unknown): ExactDecimal | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 60 || !/^(\d+\.?\d*|\.\d+)$/.test(value)) return undefined;
  const [whole, fraction = ''] = value.split('.');
  // .NET decimal holds at most 28 to 29 significant digits; anything larger fails to parse there.
  if (whole.replace(/^0+/, '').length > 28) return undefined;
  return { digits: BigInt((whole || '0') + fraction), scale: fraction.length };
}
/** Round half-to-even to `scale` decimals, as the source's MoneyPolicy.Normalize does, returning minor units. */
export function roundTo(value: ExactDecimal, scale: number): bigint {
  if (value.scale <= scale) return value.digits * 10n ** BigInt(scale - value.scale);
  return roundHalfEvenDiv(value.digits, 10n ** BigInt(value.scale - scale));
}
export const minorText = (minor: bigint, scale: number) => {
  const text = minor.toString().padStart(scale + 1, '0');
  return text.slice(0, text.length - scale) + '.' + text.slice(text.length - scale);
};
/** Stored decimal as minor units at the column's scale. */
export const storedMinor = (value: Prisma.Decimal | null, scale: number): bigint | null =>
  value === null ? null : BigInt(value.toFixed(scale).replace('.', ''));
/** The source's "0.######" rendering: exact text without trailing zeros. */
export function exact(value: Prisma.Decimal | null): string | null {
  if (value === null) return null;
  const text = value.toFixed();
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** True when the value already has at most `scale` decimals in value (source: decimal.Round(x, scale) == x). */
export function fitsScale(value: ExactDecimal, scale: number): boolean {
  return value.scale <= scale || value.digits % 10n ** BigInt(value.scale - scale) === 0n;
}
