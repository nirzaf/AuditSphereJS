import { renderDocx, type DocxBlock, type DocxParagraph } from './docx.js';
import { readPngSize } from './png.js';

/**
 * Source AuditDeliverableRenderer.RenderDocx: a plain Word deliverable (firm name, title, reference, date and
 * addressee, then headed sections), with an optional signature block that embeds the signatory's registered PNG
 * signature and an optional official firm seal. Embedding a picture is not a cryptographic signature.
 */
export const AUDIT_DELIVERABLE_TEMPLATE = 'AUDIT-DELIVERABLE-v1';

export type DeliverableSection = { heading: string; paragraphs: string[] };
export type DeliverableSignature = { png: Uint8Array; widthPixels: number; heightPixels: number; signatoryName: string; signatoryRole: string; date: Date };
export type DeliverableModel = {
  firmName: string; title: string; reference: string; date: Date; addressedTo: string; sections: DeliverableSection[];
  signatureLabel?: string | null; signatureLines?: string[]; signature?: DeliverableSignature | null; firmSeal?: Uint8Array | null;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** The source's "dd MMMM yyyy" with the invariant culture, from the UTC calendar day. */
export const deliverableDate = (date: Date) =>
  `${String(date.getUTCDate()).padStart(2, '0')} ${MONTHS[date.getUTCMonth()]} ${String(date.getUTCFullYear()).padStart(4, '0')}`;

const text = (value: string, { bold = false, size = 20, spaceBefore = 0, spaceAfter = 80 } = {}): DocxParagraph =>
  ({ kind: 'paragraph', spaceBefore, spaceAfter, runs: [{ text: value, bold, size, font: null }] });

export function renderDeliverableDocx(model: DeliverableModel): Uint8Array {
  const blocks: DocxBlock[] = [
    text(model.firmName, { bold: true, size: 30, spaceAfter: 40 }),
    text(model.title.toUpperCase(), { bold: true, size: 28, spaceBefore: 200, spaceAfter: 60 }),
    text(`Reference: ${model.reference}`, { size: 18 }),
    text(`Date: ${deliverableDate(model.date)}`, { size: 18 }),
    text(`To: ${model.addressedTo}`, { size: 18 }),
  ];
  for (const section of model.sections) {
    blocks.push(text(section.heading, { bold: true, size: 22, spaceBefore: 240, spaceAfter: 80 }));
    for (const paragraph of section.paragraphs) blocks.push(text(paragraph, { size: 20 }));
  }
  if (model.signatureLabel !== null && model.signatureLabel !== undefined) {
    blocks.push(text(model.signatureLabel, { bold: true, size: 20, spaceBefore: 360 }));
    if (model.signature) {
      const s = model.signature;
      blocks.push({ kind: 'image', png: s.png, widthPixels: s.widthPixels, heightPixels: s.heightPixels, imageId: 1, name: 'Signature' });
      blocks.push(text(`${s.signatoryName}, ${s.signatoryRole}`, { size: 20 }));
      blocks.push(text(deliverableDate(s.date), { size: 18 }));
    } else if (model.signatureLines) {
      for (const row of model.signatureLines) blocks.push(text(row, { size: 20, spaceBefore: 200 }));
    } else {
      blocks.push(text('Signature: ______________________________   (unsigned draft)', { size: 20, spaceBefore: 200 }));
    }
  }
  const sealSize = model.firmSeal ? readPngSize(model.firmSeal) : null;
  if (model.firmSeal && sealSize && sealSize.width > 0 && sealSize.height > 0) {
    blocks.push(text('Official firm seal', { size: 18 }));
    blocks.push({ kind: 'image', png: model.firmSeal, widthPixels: sealSize.width, heightPixels: sealSize.height, imageId: 2, name: 'Firm seal' });
  }
  return renderDocx(blocks);
}
