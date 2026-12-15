import { renderDocx, type DocxBlock, type DocxCustomProperty, type DocxParagraph } from '../../platform/docx.js';
import { netTrim } from './proposals-ui.js';

/**
 * Branded commercial documents as Word files (source CommercialDocumentRenderer): the firm's approved profile supplies
 * the name, contact lines, accent colour and closing text, and the caller supplies the sections. No business decision
 * is made here. Each template has an explicit identity recorded with the stored document.
 */
export const QUOTATION_TEMPLATE = 'COMMERCIAL-QUOTATION-v1';
/** The milestone settlement receipt listing every constituent payment (source SettlementReceiptTemplate). */
export const SETTLEMENT_RECEIPT_TEMPLATE = 'COMMERCIAL-RECEIPT-v2';
/** One actual payment's voucher (source PaymentVoucherTemplate). */
export const PAYMENT_VOUCHER_TEMPLATE = 'COMMERCIAL-PAYMENT-VOUCHER-v1';

export type DocumentTable = { header: string[]; rows: string[][]; rightAligned?: number[] };
export type DocumentSection = { heading: string; paragraphs: string[]; table?: DocumentTable | null };
export type CommercialDocumentModel = {
  profile: { legalName: string; address: string; contactEmail: string; contactPhone: string; accentColorHex: string; closingText: string };
  title: string; reference: string; date: Date; addressedTo: string; sections: DocumentSection[]; signatureBlock: boolean;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "dd MMMM yyyy" in the invariant culture, from the UTC date. */
export const longDate = (date: Date) =>
  `${String(date.getUTCDate()).padStart(2, '0')} ${MONTHS[date.getUTCMonth()]} ${String(date.getUTCFullYear()).padStart(4, '0')}`;

/** Splits a decimal text into sign, whole digits and fraction digits. */
function parts(text: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) throw new Error('A document amount must be a decimal text.');
  return { negative: match[1] === '-', whole: match[2], fraction: match[3] ?? '' };
}

/** Rounds a decimal text to `scale` places, midpoints away from zero (how .NET formats a decimal). */
function round(text: string, scale: number) {
  const { negative, whole, fraction } = parts(text);
  const padded = (fraction + '0'.repeat(scale + 1)).slice(0, scale + 1);
  let scaled = BigInt(whole + padded.slice(0, scale));
  const rest = fraction.slice(scale);
  if (rest.length > 0 && rest[0] >= '5') scaled += 1n;
  const digits = scaled.toString().padStart(scale + 1, '0');
  const zero = scaled === 0n;
  return { negative: negative && !zero, whole: digits.slice(0, digits.length - scale), fraction: digits.slice(digits.length - scale) };
}

/** decimal.ToString("N2", InvariantCulture): grouped thousands and two places. */
export function n2(text: string) {
  const { negative, whole, fraction } = round(text, 2);
  return `${negative ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;
}

/** decimal.ToString("0.##…", InvariantCulture) with `places` optional places. */
export function optionalPlaces(text: string, places: number) {
  const { negative, whole, fraction } = round(text, places);
  const trimmed = fraction.replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${trimmed ? '.' + trimmed : ''}`;
}

export const money = (amount: string, currency: string) => `${n2(amount)} ${currency}`;
/** A signed adjustment with a minus sign (U+2212), a plus, or no sign for zero. */
export function signed(amount: string) {
  const { negative, whole, fraction } = parts(amount);
  const zero = /^0*$/.test(whole + fraction);
  return (zero ? '' : negative ? '\u2212' : '+') + n2(`${whole}.${fraction || '0'}`);
}

const SLATE = '526176';

export function renderCommercialDocx(model: CommercialDocumentModel, custom: DocxCustomProperty[] = []): Uint8Array {
  const accent = model.profile.accentColorHex.replace(/^#/, '').toUpperCase();
  const p = (text: string, options: Omit<DocxParagraph, 'kind' | 'runs'> & { bold?: boolean; size?: number; color?: string | null } = {}): DocxParagraph => ({
    kind: 'paragraph', spaceBefore: options.spaceBefore ?? 0, spaceAfter: options.spaceAfter ?? 80,
    runs: [{ text, bold: options.bold, size: options.size ?? 20, color: options.color ?? null }],
  });
  const rule = (): DocxParagraph => ({ kind: 'paragraph', runs: [], spaceAfter: 120, bottomBorder: { color: accent, size: 12, space: 1 } });
  const labeled = (label: string, value: string): DocxParagraph => ({
    kind: 'paragraph', spaceAfter: 20, runs: [{ text: `${label}: `, bold: true, size: 20 }, { text: value, size: 20 }],
  });
  const blocks: DocxBlock[] = [p(model.profile.legalName, { bold: true, size: 32, color: accent, spaceAfter: 40 })];
  const contact = [model.profile.contactEmail, model.profile.contactPhone].filter(x => netTrim(x).length > 0).join('  ·  ');
  for (const line of [model.profile.address, contact].filter(x => netTrim(x).length > 0)) blocks.push(p(line, { size: 18, color: SLATE, spaceAfter: 0 }));
  blocks.push(rule());
  blocks.push(p(model.title.toUpperCase(), { bold: true, size: 28, color: accent, spaceAfter: 60, spaceBefore: 200 }));
  blocks.push(labeled('Reference', model.reference), labeled('Date', longDate(model.date)), labeled('Prepared for', model.addressedTo));
  for (const section of model.sections) {
    blocks.push(p(section.heading, { bold: true, size: 22, color: accent, spaceBefore: 260, spaceAfter: 80 }));
    for (const text of section.paragraphs) blocks.push(p(text, { size: 20, spaceAfter: 80 }));
    if (section.table) {
      blocks.push({
        kind: 'table', header: section.table.header, rows: section.table.rows, rightAligned: section.table.rightAligned ?? [], headerFill: accent,
        borders: { top: { color: 'CBD5E1', size: 4 }, bottom: { color: 'CBD5E1', size: 4 }, insideHorizontal: { color: 'E2E8F0', size: 4 } },
        cellSize: 19,
      });
    }
  }
  if (netTrim(model.profile.closingText).length > 0) {
    blocks.push(rule());
    for (const line of model.profile.closingText.split('\n').filter(x => x.length > 0)) blocks.push(p(netTrim(line), { size: 18, color: SLATE, spaceAfter: 60 }));
  }
  if (model.signatureBlock) {
    blocks.push(p('Acceptance', { bold: true, size: 22, color: accent, spaceBefore: 360, spaceAfter: 80 }));
    blocks.push(p(`For ${model.profile.legalName}: ______________________________   Date: ______________`, { size: 20, spaceAfter: 200, spaceBefore: 200 }));
    blocks.push(p(`For ${model.addressedTo}: ______________________________   Date: ______________`, { size: 20, spaceAfter: 80 }));
  }
  return renderDocx(blocks, custom);
}
