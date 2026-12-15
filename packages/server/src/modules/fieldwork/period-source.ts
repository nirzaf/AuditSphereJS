import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { requireIntakeScope } from './period-ui.js';

const pageSize = 100;
const exportRowLimit = 50_000;
const exportByteLimit = 25 * 1024 * 1024;
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const stale = () => new UiError(409, 'revision.stale', 'The source changed. Refresh its rows before exporting.');
const orderBy = [{ accountCode: 'asc' }, { id: 'asc' }] satisfies Prisma.PeriodDatasetRowOrderByWithRelationInput[];
const fields = { id: true, datasetId: true, accountCode: true, accountName: true, amount: true, sourceDebit: true,
  sourceCredit: true, currency: true, entity: true, mappingCode: true } as const;

function pageNumber(value: unknown, issues = false) {
  if (value === undefined) return 1;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1 || (Number(value) - 1) * pageSize > 2147483647)
    throw new UiError(400, issues ? 'import.rejected' : 'mapping.invalid', 'The page request is invalid.');
  return Number(value);
}

async function sealed(actor: StaffSessionActor, id: string) {
  const dataset = await db.periodDataset.findFirst({ where: { id, firmId: actor.firmId, importState: 'SEALED' },
    select: { id: true, clientId: true, engagementId: true, revision: true, periodId: true, currency: true,
      rawFileSha256Hex: true, normalizedDatasetDigest: true, rowCount: true, period: { select: { periodCode: true } },
      operation: { select: { id: true, state: true, result: true } } } });
  if (!dataset) throw denied();
  const scope = await requireIntakeScope(db, actor, dataset.engagementId, false);
  if (scope.clientId !== dataset.clientId) throw denied();
  return dataset;
}
type Source = Awaited<ReturnType<typeof sealed>>;

// A worker can complete validation while a page or download is being prepared.
async function checkCurrent(actor: StaffSessionActor, dataset: Source) {
  const next = await sealed(actor, dataset.id);
  if (next.operation.id !== dataset.operation.id || next.operation.state !== dataset.operation.state ||
      next.revision !== dataset.revision || next.period.periodCode !== dataset.period.periodCode) throw stale();
}

const resultShape = z.object({
  datasetId: z.uuid(), revision: z.string(), controlTotal: z.string().regex(/^-?\d+\.\d{6}$/), balanced: z.boolean(), validationStatus: z.enum(['Accepted', 'Rejected']),
  issues: z.array(z.object({ id: z.uuid(), rowKey: z.string(), severity: z.literal('ERROR'), code: z.string(),
    message: z.string(), createdAt: z.iso.datetime() })),
});
export function validation(dataset: Pick<Source, 'id' | 'revision'> & {
  operation: Pick<Source['operation'], 'state' | 'result'>;
}) {
  if (dataset.operation.state !== 'COMPLETED') return { issues: [], balanced: false, validationStatus: 'Pending', controlTotal: '0.000000' };
  const result = resultShape.parse(dataset.operation.result);
  if (result.datasetId !== dataset.id || result.revision !== dataset.revision.toString()) throw stale();
  return result;
}

export async function readPeriodSource(actor: StaffSessionActor, datasetId: string, query: Record<string, unknown>) {
  const dataset = await sealed(actor, datasetId);
  const page = pageNumber(query['page']), issuePage = pageNumber(query['issuePage'], true);
  const raw = query['filter'] === undefined ? '' : query['filter'];
  if (typeof raw !== 'string' || raw.length > 100 || raw.includes('\0')) throw new UiError(400, 'mapping.invalid');
  const filter = raw.trim();
  // Prefix means literal account characters. Do not interpret SQL pattern metacharacters.
  const where = { datasetId, accountCode: { startsWith: filter.replace(/[\\%_]/g, '\\$&') } };
  const [totals, items, first] = await Promise.all([
    db.periodDatasetRow.aggregate({ where, _count: true, _sum: { amount: true, sourceDebit: true, sourceCredit: true } }),
    db.periodDatasetRow.findMany({ where, orderBy, skip: (page - 1) * pageSize, take: pageSize, select: fields }),
    db.periodDatasetRow.findFirstOrThrow({ where: { datasetId }, select: { entity: true } }),
  ]);
  const { validationStatus, balanced, issues } = validation(dataset);
  issues.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.rowKey.localeCompare(b.rowKey) || a.id.localeCompare(b.id));
  await checkCurrent(actor, dataset);
  return {
    datasetId, clientId: dataset.clientId, engagementId: dataset.engagementId, periodId: dataset.periodId,
    periodCode: dataset.period.periodCode, revision: Number(dataset.revision), currency: dataset.currency, entity: first.entity,
    sourceKind: 'Raw', importState: 'SEALED', validationStatus, balanced, rawFileSha256: dataset.rawFileSha256Hex,
    normalizedDigest: dataset.normalizedDatasetDigest, accountCodeFilter: filter, exportRowLimit, exportByteLimit,
    rows: { items: items.map(r => ({ ...r, amount: r.amount.toFixed(6), sourceDebit: r.sourceDebit?.toFixed(6) ?? null,
      sourceCredit: r.sourceCredit?.toFixed(6) ?? null })), page, pageSize, totalCount: totals._count,
      totalAmount: totals._sum.amount?.toFixed(6) ?? '0.000000', totalDebit: totals._sum.sourceDebit?.toFixed(6) ?? null,
      totalCredit: totals._sum.sourceCredit?.toFixed(6) ?? null },
    issues: { items: issues.slice((issuePage - 1) * pageSize, issuePage * pageSize), page: issuePage, pageSize, totalCount: issues.length },
  };
}

function cell(value: string | null) {
  const raw = value ?? '';
  const safe = /^[=+@-]/.test(raw.trimStart()) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"', '""') + '"';
}
const amount = (value: Prisma.Decimal | null) => value ? Decimal6.from(value.toFixed(6)).toTrimmed() : '';

export async function exportPeriodSource(actor: StaffSessionActor, datasetId: string, body: unknown) {
  const input = z.object({ revision: z.number().int().positive() }).safeParse(body);
  if (!input.success) throw new UiError(400, 'request.invalid', 'Load a current source revision before exporting.');
  const { revision } = input.data;
  const dataset = await sealed(actor, datasetId);
  if (BigInt(revision) !== dataset.revision) throw stale();
  if (dataset.rowCount > exportRowLimit) throw new UiError(400, 'import.rejected', 'Inspect the source using pages.');
  const header = ['account_code', 'account_name', 'amount', 'debit', 'credit', 'currency', 'entity', 'mapping_code',
    'dataset_id', 'dataset_revision'].map(cell).join(',') + '\n';
  const chunks = [Buffer.from(header)];
  let bytes = chunks[0]!.byteLength;
  // Bound database materialization and yield between pages. No bytes are sent before the last scope check.
  for (let skip = 0; skip < dataset.rowCount; skip += 500) {
    const rows = await db.periodDatasetRow.findMany({ where: { datasetId }, select: fields, orderBy, take: 500, skip });
    if (rows.length !== Math.min(500, dataset.rowCount - skip)) throw stale();
    const part = Buffer.from(rows.map(row => [cell(row.accountCode), cell(row.accountName), amount(row.amount),
      amount(row.sourceDebit), amount(row.sourceCredit), cell(row.currency), cell(row.entity), cell(row.mappingCode),
      cell(dataset.id), revision.toString()].join(',') + '\n').join(''));
    bytes += part.byteLength;
    if (bytes > exportByteLimit) throw new UiError(400, 'import.rejected', 'This source exceeds the direct CSV byte limit. Inspect its paged rows.');
    chunks.push(part);
  }
  await checkCurrent(actor, dataset);
  return { revision, csv: Buffer.concat(chunks, bytes), filename: `auditsphere-tb-${dataset.id}-r${revision}.csv` };
}
