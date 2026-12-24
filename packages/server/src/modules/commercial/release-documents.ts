import type { Prisma } from '../../generated/prisma/client.js';
import { longDate, money, optionalPlaces, renderCommercialDocx, type DocumentSection } from './commercial-document-renderer.js';
import type { FinalFeeNote } from './balance-trigger.js';

type Tx = Prisma.TransactionClient;
type Letterhead = { title: string; reference: string; date: Date; addressedTo: string; sections: DocumentSection[] };

/** A Word document with the firm's approved letterhead. Without one the document carries the firm's name. */
export async function firmDocument(tx: Tx, firmId: string, model: Letterhead) {
  const profile = await tx.firmCommercialProfile.findFirst({ where: { firmId }, orderBy: { version: 'desc' },
    select: { legalName: true, address: true, contactEmail: true, contactPhone: true, accentColorHex: true, closingText: true } });
  const { name } = await tx.firm.findUniqueOrThrow({ where: { id: firmId }, select: { name: true } });
  return Buffer.from(renderCommercialDocx({ ...model, signatureBlock: false,
    profile: profile ?? { legalName: name, address: '', contactEmail: '', contactPhone: '', accentColorHex: '1F3A5F', closingText: '' } }));
}

/** The final fee note as the client reads it. An invoice that follows later is named with the clause that allows it. */
export async function feeNoteSections(tx: Tx, firmId: string, note: FinalFeeNote): Promise<{ reference: string; sections: DocumentSection[] }> {
  if (note.kind === 'LETTER_TRIGGER') return { reference: 'Later invoice', sections: [{ heading: 'Balance of the fee',
    paragraphs: ['The balance of the audit fee is invoiced later, as the engagement letter provides:', note.clause ?? ''] }] };
  if (note.kind === 'BALANCE_INVOICE') {
    const invoice = await tx.billingInvoice.findFirstOrThrow({ where: { firmId, id: note.id }, select: { invoiceNumber: true, currency: true, subtotal: true, tax: true, total: true, postedAt: true } });
    const lines = await tx.billingInvoiceLine.findMany({ where: { firmId, invoiceId: note.id }, orderBy: { id: 'asc' }, take: 500, select: { description: true, quantity: true, unitPrice: true, lineTotal: true } });
    const terms = await tx.billingInvoicePaymentTermsRevision.findFirst({ where: { firmId, invoiceId: note.id, status: 'APPROVED' }, orderBy: { revision: 'desc' }, select: { dueDate: true, termsDescription: true } });
    const amount = (value: Prisma.Decimal) => money(value.toFixed(), invoice.currency);
    return { reference: invoice.invoiceNumber, sections: [{ heading: `Invoice ${invoice.invoiceNumber}`, 
      paragraphs: [...(invoice.postedAt ? [`Invoice date: ${longDate(invoice.postedAt)}`] : []), ...(terms ? [`Payable by ${longDate(terms.dueDate)}. ${terms.termsDescription}`] : [])],
      table: { header: ['Description', 'Quantity', 'Unit price', 'Amount'], rightAligned: [1, 2, 3], rows: [
        ...lines.map(line => [line.description, optionalPlaces(line.quantity.toFixed(), 2), amount(line.unitPrice), amount(line.lineTotal)]),
        ['Net amount', '', '', amount(invoice.subtotal)], ['VAT', '', '', amount(invoice.tax)], ['Total', '', '', amount(invoice.total)]] } }] };
  }
  const earlier = await tx.engagementInvoice.findFirst({ where: { firmId, id: note.id }, select: { amount: true, currency: true, issuedAt: true } });
  return { reference: String(note.number), sections: [{ heading: `Invoice ${note.number}`, paragraphs: earlier
    ? [`Invoice date: ${longDate(earlier.issuedAt)}`, `Amount: ${money(earlier.amount.toFixed(), earlier.currency)}`] : ['This invoice was sent to you before.'] }] };
}
