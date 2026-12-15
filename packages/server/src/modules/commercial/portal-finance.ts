import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { portalFinanceSnapshot, type PortalFinanceGrant } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { portalMilestoneBilling } from '../practice/public.js';

type Tx = Prisma.TransactionClient;
type Query = Record<string, unknown>;
type Position = { time: string; id: string; kind: string };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const nonempty = (value: string) => uuid.test(value) && value !== '00000000-0000-0000-0000-000000000000';
const invalid = () => new UiError(400, 'request.invalid', 'The finance page or continuation is invalid.');
const denied = () => new UiError(403, 'scope.denied', 'Finance documents unavailable.');
const encode = (...fields: string[]) => Buffer.from(['v1', ...fields].join('\n')).toString('base64url');

export function financePageRequest(query: Query, agreementId?: string): { pageSize: number; after?: Position } {
  const size = query.pageSize === undefined ? '50' : query.pageSize;
  if (typeof size !== 'string' || !/^\d+$/.test(size) || Number(size) < 1 || Number(size) > 50) throw invalid();
  const pageSize = Number(size);
  const raw = query.cursor;
  if (raw === undefined) return { pageSize };
  if (typeof raw !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(raw)) throw invalid();
  const fields = Buffer.from(raw, 'base64url').toString('utf8').split('\n');
  if (fields.shift() !== 'v1' || encode(...fields) !== raw) throw invalid();
  if (agreementId && fields.shift() !== agreementId) throw invalid();
  const [time, id, kind = ''] = fields;
  if (fields.length !== (agreementId ? 3 : 2) || !time || !id || !nonempty(id) ||
      (agreementId && !['ADVANCE', 'BALANCE'].includes(kind)) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}0\+00:00$/.test(time) || time.startsWith('0000')) throw invalid();
  const ms = time.slice(0, 23) + 'Z';
  if (Number.isNaN(Date.parse(ms)) || new Date(ms).toISOString() !== ms) throw invalid();
  return { pageSize, after: { time, id, kind } };
}

type Agreement = { id: string; firmId: string; practiceClientId: string; proposalId: string; quotationVersionId: string;
  engagementId: string; agreedFee: Prisma.Decimal; advancePercent: Prisma.Decimal; currency: string; created: string };

async function agreements(tx: Tx, grants: PortalFinanceGrant[], limit: number, after?: Position, id?: string) {
  if (!grants.length) return [];
  const scope = Prisma.join(grants.map(g => Prisma.sql`(${g.firmId}::uuid, ${g.clientId}::uuid, ${g.engagementId}::uuid)`));
  const boundary = after ? Prisma.sql`AND (a."createdAt", a.id) < (${after.time}::timestamptz, ${after.id}::uuid)` : Prisma.empty;
  return tx.$queryRaw<Agreement[]>`
    SELECT a.id, a."firmId", a."practiceClientId", a."proposalId", a."quotationVersionId", a."engagementId",
      a."agreedFee", a."advancePercent", a.currency,
      to_char(a."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '0+00:00' AS created
    FROM "EngagementFeeAgreement" a
    JOIN "OpportunityProposal" p ON p.id = a."proposalId" AND p."firmId" = a."firmId" AND p."practiceClientId" = a."practiceClientId"
    WHERE (a."firmId", a."practiceClientId", a."engagementId") IN (${scope})
      ${id ? Prisma.sql`AND a.id = ${id}::uuid` : Prisma.empty} ${boundary}
    ORDER BY a."createdAt" DESC, a.id DESC LIMIT ${limit}`;
}

function receiptLineage(a: Agreement) {
  return { firmId: a.firmId, kind: 'PAYMENT_RECEIPT', OR: [
    { proposalId: null, quotationVersionId: null },
    { proposalId: a.proposalId, quotationVersionId: a.quotationVersionId },
  ] };
}

async function detail(tx: Tx, a: Agreement, now: Date, size: number, after?: Position) {
  const milestones = await tx.feeMilestone.findMany({
    where: { firmId: a.firmId, agreementId: a.id, invoiceId: { not: null } }, orderBy: { kind: 'asc' },
    select: { id: true, kind: true, invoiceId: true, documents: { where: receiptLineage(a), select: { id: true }, take: 2 } },
  });
  const invoices = [];
  const candidates = [];
  let outstanding = a.agreedFee;
  for (const m of milestones) {
    if (!m.invoiceId || m.documents.length > 1 || !['ADVANCE', 'BALANCE'].includes(m.kind)) throw denied();
    const { invoice, cash, payments } = await portalMilestoneBilling(tx, {
      firmId: a.firmId, clientId: a.practiceClientId, currency: a.currency, milestoneId: m.id, kind: m.kind, invoiceId: m.invoiceId,
    }, now, size + 1, after);
    invoices.push(invoice);
    // Agreement balance measures cash still due on the fee. Issued credits affect the invoice balance only.
    outstanding = outstanding.minus(cash);
    const documentId = m.documents[0]?.id ?? null;
    for (const row of payments) candidates.push({
      ...row, documentId, kind: m.kind, currency: invoice.currency,
      downloadUrl: documentId ? `/api/commercial/documents/${documentId}/download` : null,
    });
  }
  const cmp = (x: string, y: string) => x < y ? -1 : x > y ? 1 : 0;
  candidates.sort((x, y) => cmp(y.receivedAt, x.receivedAt) || cmp(y.receiptId, x.receiptId) || cmp(x.kind, y.kind));
  const receipts = candidates.slice(0, size), last = receipts.at(-1);
  const nextReceiptCursor = candidates.length > size && last ? encode(a.id, last.receivedAt, last.receiptId, last.kind) : null;
  return { agreementId: a.id, engagementId: a.engagementId, agreedFee: a.agreedFee.toFixed(6), currency: a.currency,
    advancePercent: a.advancePercent.toFixed(4), outstandingBalance: Prisma.Decimal.max(0, outstanding).toFixed(6),
    invoices, receipts, hasMoreReceipts: nextReceiptCursor !== null, nextReceiptCursor };
}

export function readPortalFinance(token: string, query: Query) {
  const { pageSize, after } = financePageRequest(query);
  return portalFinanceSnapshot(token, async (tx, grants) => {
    const now = new Date();
    const rows = await agreements(tx, grants, pageSize + 1, after);
    const result = [];
    for (const row of rows.slice(0, pageSize)) result.push(await detail(tx, row, now, 50));
    const last = rows[pageSize - 1];
    const nextCursor = rows.length > pageSize && last ? encode(last.created, last.id) : null;
    return { asOfDateUtc: now.toISOString().slice(0, 10), agreements: result, pageSize, hasMore: nextCursor !== null, nextCursor };
  });
}

export function readPortalReceipts(token: string, rawId: string, query: Query) {
  const id = rawId.toLowerCase();
  if (!nonempty(id)) throw invalid();
  const { pageSize, after } = financePageRequest(query, id);
  return portalFinanceSnapshot(token, async (tx, grants) => {
    const [a] = await agreements(tx, grants, 1, undefined, id);
    if (!a) throw denied();
    const { receipts, hasMoreReceipts, nextReceiptCursor } = await detail(tx, a, new Date(), pageSize, after);
    return { agreementId: id, receipts, pageSize, hasMore: hasMoreReceipts, nextCursor: nextReceiptCursor };
  });
}

export function portalReceiptDownload(token: string, id: string) {
  return portalFinanceSnapshot(token, async (tx, grants) => {
    if (!grants.length) throw denied();
    const link = await tx.commercialDocument.findFirst({
      where: { id, firmId: grants[0]!.firmId, kind: 'PAYMENT_RECEIPT' },
      select: { feeMilestone: { select: { id: true, agreementId: true, invoiceId: true, kind: true } } },
    });
    const milestone = link?.feeMilestone;
    if (!milestone?.invoiceId) throw denied();
    const [a] = await agreements(tx, grants, 1, undefined, milestone.agreementId);
    if (!a) throw denied();
    const document = await tx.commercialDocument.findFirst({
      where: { id, ...receiptLineage(a), feeMilestoneId: milestone.id },
      select: { bytes: true, contentType: true, fileName: true, sha256Hex: true },
    });
    if (!document || createHash('sha256').update(document.bytes).digest('hex') !== document.sha256Hex) throw denied();
    return document;
  });
}
