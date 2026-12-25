import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { uiDate } from '../../platform/ui-scope.js';
import { accountingGeneration } from './period-acceptance.js';
import { DIGEST_VERSION, periodDatasetDigest } from './period-intake.js';
import { digest } from './period-journal.js';
import { reportingPeriodDigest } from './period-review.js';
import { requireIntakeScope, type IntakeScope, VALIDATE_PERIOD } from './period-ui.js';
import { nativeStatementDrilldown, nativeStatementExport, nativeStatementContexts,
  nativeStatementContributions, nativeStatementWorkspace,
  projectNativeStatement, type NativeStatementContext } from './native-statement-review.js';

type Tx = Prisma.TransactionClient;
type Kind = 'contexts' | 'workspace' | 'split' | 'contributions';
const denied = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'mapping.invalid', 'Choose a supported section, filter and page.');
const blocked = (reason = 'Choose a current accepted trial balance with a complete reviewed mapping.') =>
  new UiError(409, 'gate.blocked', reason);
const stale = () => new UiError(409, 'revision.stale', 'The reporting basis changed. Open the current mapped balances.');
const page = z.string().regex(/^(?:[1-9]\d{0,2}|1000)$/).default('1').transform(Number);
const select = { mappingId: z.uuid().transform(id => id.toLowerCase()).optional() };
const token = z.string().min(1).max(100).refine(s => !!s.trim() && !s.includes('\0'));
const filter = z.string().max(80).refine(s => !s.includes('\0')).optional();

function query(kind: Kind, input: Record<string, unknown>) {
  if (kind === 'contexts') {
    if (Object.keys(input).length) throw invalid();
    return { kind } as const;
  }
  if (kind === 'contributions') {
    const result = z.strictObject({ ...select, section: z.enum(['profit','position']), destination: token,
      statementSection: token, revision: z.string().regex(/^[a-f0-9]{64}$/), page, procedurePage: z.literal('1').optional() }).safeParse(input);
    if (!result.success) throw invalid();
    return { kind, ...result.data } as const;
  }
  if (kind === 'split') {
    const result = z.strictObject({ ...select, filter }).safeParse(input);
    if (!result.success) throw invalid();
    return { kind, ...result.data, section: 'split', page: 1 } as const;
  }
  const result = z.strictObject({ ...select, section: z.enum(['profit','position','split']).default('profit'), filter, page }).safeParse(input);
  if (!result.success) throw invalid();
  return { kind, ...result.data } as const;
}

async function authorize(tx: Tx, actor: Actor, engagementId: string) {
  if (!actor.staff) throw denied();
  await requireStaffSession(tx, actor);
  const scope = await requireIntakeScope(tx, actor, engagementId, false);
  const user = await tx.user.findFirst({ where: { id: actor.userId, active: true,
    role: { in: ['PREPARER', 'REVIEWER', 'APPROVER'] } }, select: { role: true } });
  if (!user || !await tx.membership.count({ where: { ...scope, userId: actor.userId, role: user.role } })) throw denied();
  return scope;
}

async function candidates(tx: Tx, scope: IntakeScope) {
  // Order at the database boundary: an approval timestamp may contain microseconds.
  const list = await tx.periodMapping.findMany({ where: { ...scope, review: { isNot: null } },
    take: 17, orderBy: [{ decision: { dataset: { period: { endDate: 'desc' } } } },
      { decision: { dataset: { bookId: { sort: 'asc', nulls: 'first' } } } },
      { decision: { dataset: { period: { basis: 'asc' } } } }, { decision: { currency: 'asc' } },
      { decision: { entity: 'asc' } }, { review: { reviewedAt: 'desc' } }, { version: 'desc' }, { id: 'desc' }],
    select: { id: true, version: true, generation: true, reviewRevision: true, createdByUserId: true, allocationCount: true,
      review: true, taxonomy: { select: { id: true, name: true, status: true, firmId: true, approvedAt: true,
        approvedBy: true, createdBy: true } }, chart: { select: { id: true, firmId: true, clientId: true, status: true,
          publicationDigest: true, publishedByUserId: true, createdByUserId: true, effectiveFrom: true, effectiveTo: true } },
      decision: { select: { id: true, firmId: true, clientId: true, engagementId: true, periodId: true,
        generation: true, currency: true, entity: true, acceptedByUserId: true, sourceIdentityHash: true, reviewRevision: true,
        dataset: { select: { id: true, revision: true, currency: true, importState: true, importedByUserId: true,
          rowCount: true, digestVersion: true, sourceLayout: true, importProfileVersion: true, normalizedDatasetDigest: true,
          periodRevision: true, period: true, book: true, operationId: true } } } } },
  });
  if (list.length > 16) throw blocked('More than 16 approved mappings are present. A larger reporting review is required.');
  return list;
}

type Candidate = Awaited<ReturnType<typeof candidates>>[number];
function option(m: Candidate, scope: IntakeScope): NativeStatementContext {
  const { clientId, engagementId } = scope;
  const { dataset: d, entity: legalEntityKey } = m.decision;
  const { period: p } = d;
  if (!Number.isSafeInteger(Number(d.revision)) || d.revision < 1n || !/^[a-f0-9]{64}$/.test(d.normalizedDatasetDigest)) throw blocked();
  return { clientId, engagementId, mappingId: m.id, mappingVersion: m.version, datasetId: d.id,
    datasetRevision: Number(d.revision), datasetDigest: d.normalizedDatasetDigest, currency: d.currency,
    periodId: p.id, bookId: d.book?.id ?? null, basis: p.basis, legalEntityKey,
    periodStart: uiDate(p.startDate), periodEnd: uiDate(p.endDate), eligible: true, blocker: null };
}
function cohort(m: Candidate) {
  const { dataset: d, entity } = m.decision;
  return JSON.stringify([d.period.id, d.book?.id ?? null, d.period.basis, d.currency, entity, uiDate(d.period.startDate), uiDate(d.period.endDate)]);
}

async function project(tx: Tx, actor: Actor, scope: IntakeScope, m: Candidate, generation: number) {
  const { firmId, clientId, engagementId } = scope;
  const { decision: choice, chart, taxonomy, review } = m;
  const { dataset: d } = choice;
  const { period: p, book } = d;
  const optionRow = option(m, scope);
  const { periodStart, periodEnd, currency, datasetRevision } = optionRow;
  if (choice.firmId !== firmId || choice.clientId !== clientId || choice.engagementId !== engagementId ||
      choice.periodId !== p.id || p.firmId !== firmId || p.clientId !== clientId ||
      chart.firmId !== firmId || chart.clientId !== clientId || taxonomy.firmId !== firmId) throw denied();
  if (m.generation + 1n !== BigInt(generation)) throw stale();
  if (!review || review.reviewedByUserId === m.createdByUserId || !choice.entity.trim() ||
      choice.acceptedByUserId === d.importedByUserId || choice.sourceIdentityHash !== d.normalizedDatasetDigest ||
      d.importState !== 'SEALED' || d.rowCount < 1 || d.rowCount > 20_000 || m.allocationCount < 1 || m.allocationCount > 5000 ||
      d.digestVersion !== DIGEST_VERSION || !['DEBIT_CREDIT','SIGNED_NET'].includes(d.sourceLayout) ||
      d.importProfileVersion !== (d.sourceLayout === 'DEBIT_CREDIT' ? 'tb-debit-credit.v1' : 'tb-signed-net.v1') ||
      p.currency !== currency || choice.currency !== currency || p.startDate > p.endDate || !['DRAFT','ACTIVE','CLOSED'].includes(p.status) ||
      // The import keeps the status of that day. Only the status of a period can change afterwards, so a draft or an active one is the same period.
      !['DRAFT','ACTIVE'].some(status => d.periodRevision === reportingPeriodDigest({ ...p, status, startDate: periodStart, endDate: periodEnd })) ||
      (book && (book.firmId !== firmId || book.clientId !== clientId || book.periodId !== p.id ||
        book.currency !== currency || book.basis !== p.basis || !['DRAFT','ACTIVE'].includes(book.status))) ||
      chart.status !== 'APPROVED' || !chart.publishedByUserId || chart.publishedByUserId === chart.createdByUserId ||
      !chart.publicationDigest || chart.effectiveFrom > p.startDate || (chart.effectiveTo && chart.effectiveTo < p.endDate) ||
      taxonomy.status !== 'APPROVED' || !taxonomy.approvedAt || !taxonomy.approvedBy || taxonomy.approvedBy === taxonomy.createdBy ||
      !taxonomy.name || taxonomy.name.length > 100) throw blocked();
  const selected = await tx.periodSourceDecision.findFirst({ where: { ...scope, periodId: p.id, currency,
    entity: choice.entity, dataset: { bookId: book?.id ?? null } }, orderBy: { generation: 'desc' }, select: { id: true } });
  if (selected?.id !== choice.id) throw stale();

  // Validate the worker's outcome envelope separately from the byte-level trial
  // balance digest. One is not a replacement for the other.
  const validation = await tx.backgroundOperation.findFirst({ where: { ...scope, id: d.operationId, type: VALIDATE_PERIOD,
    state: 'COMPLETED', completedAt: { not: null }, progressRows: d.rowCount }, select: { result: true } });
  const expected = { datasetId: d.id, revision: String(d.revision), controlTotal: '0.000000',
    balanced: true, validationStatus: 'Accepted', issues: [] };
  if (!validation || !isDeepStrictEqual(validation.result, { ...expected, digest: digest(expected) })) throw blocked();
  const rows = await tx.periodDatasetRow.findMany({ where: { datasetId: d.id }, take: 20_001,
    orderBy: { sourceLine: 'asc' }, select: { entity: true, accountCode: true, accountName: true, currency: true,
      amount: true, sourceDebit: true, sourceCredit: true, mappingCode: true } });
  if (rows.length !== d.rowCount || rows.some(row => row.entity !== choice.entity || row.currency !== currency)) throw blocked();
  const signed = rows.map(row => ({ ...row, amount: row.amount.toFixed(6),
    sourceDebit: row.sourceDebit?.toFixed(6) ?? null, sourceCredit: row.sourceCredit?.toFixed(6) ?? null }));
  const calculated = periodDatasetDigest(signed, d.sourceLayout === 'DEBIT_CREDIT' ? 'DEBIT_CREDIT' : 'SIGNED_NET');
  if (calculated !== d.normalizedDatasetDigest) throw blocked();
  const accounts = signed.map(({ accountCode, accountName, amount, currency: code }) => ({ accountCode, accountName, amount, currency: code }));
  const splits = await tx.periodMappingAllocation.findMany({ where: { mappingId: m.id }, take: 5001,
    orderBy: [{ sourceAccountCode: 'asc' }, { destinationCode: 'asc' }] });
  if (splits.length !== m.allocationCount) throw blocked();
  const allocations = splits.map(({ mappingId: _mappingId, fraction, ...rest }) => ({ ...rest, fraction: fraction.toFixed(6) }));
  const lines = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: taxonomy.id }, orderBy: { code: 'asc' }, take: 5001,
    select: { code: true, label: true, statementSection: true } });
  const destinations = lines.map(({ code, label, statementSection }) => ({ code, name: label, statementSection }));
  const revision = digest({ protocol: 'native.mapped-balances.v1', actorId: actor.userId, epoch: actor.generation, scope,
    generation, candidate: m, allocations, destinations, validation: validation.result });
  const basis = { engagementId, clientId, mappingId: m.id, mappingVersion: m.version, datasetId: d.id, datasetRevision,
    datasetDigest: calculated, currency, periodStart, periodEnd, taxonomyVersion: taxonomy.name, chartVersionId: chart.id,
    generation, reviewerId: review.reviewedByUserId, reviewedAt: review.reviewedAt.toISOString(), revision };
  return projectNativeStatement({ basis, accounts, allocations, destinations });
}

async function currentMappings(tx: Tx, actor: Actor, engagementId: string) {
  const scope = await authorize(tx, actor, engagementId);
  const { client, inputGeneration } = await accountingGeneration(tx, scope);
  if (client.status !== 'ACTIVE') throw denied();
  const mappings = await candidates(tx, scope);
  // A later approval invalidates implicit selection, even for a different book.
  // Never silently substitute a current mapping for an explicit older request.
  const heads = new Map<string, string>();
  for (const m of mappings) if (!heads.has(cohort(m))) heads.set(cohort(m), m.id);
  const load = (m: Candidate) => {
    if (heads.get(cohort(m)) !== m.id) throw stale();
    return project(tx, actor, scope, m, inputGeneration);
  };
  return { scope, inputGeneration, mappings, heads, load };
}

async function read(tx: Tx, actor: Actor, engagementId: string, q: ReturnType<typeof query>) {
  const { scope, inputGeneration, mappings, heads, load } = await currentMappings(tx, actor, engagementId);
  if (q.kind === 'contexts') {
    const options: NativeStatementContext[] = [];
    const revisions: string[] = [];
    for (const m of mappings) {
      const row = option(m, scope);
      try {
        const projection = await load(m);
        revisions.push(projection.basis.revision);
        options.push(row);
      } catch (error) {
        if (!(error instanceof UiError) || error.getStatus() !== 409) throw error;
        options.push({ ...row, eligible: false,
          blocker: 'This retained mapping no longer proves the current, complete native balance basis.' });
      }
    }
    return { scope, response: nativeStatementContexts(options), fence: digest({ inputGeneration, mappings, revisions }) };
  }
  if (!q.mappingId && heads.size !== 1) throw blocked('Select an approved mapping in one reporting context.');
  const selected = q.mappingId ? mappings.find(m => m.id === q.mappingId) : mappings[0];
  if (!selected) throw denied();
  const result = await load(selected);
  if (q.kind === 'contributions') {
    if (q.revision !== result.basis.revision) throw stale();
    return { scope, response: nativeStatementContributions(result, { section: q.section, destinationCode: q.destination,
      statementSection: q.statementSection, page: q.page }) };
  }
  if (q.section === 'split' && q.page !== 1) throw invalid();
  const workspace = nativeStatementWorkspace(result, { section: q.section, page: q.page, filter: q.filter ?? null });
  return { scope, response: { ...workspace, nativeStatementDrilldownAvailable: heads.size === 1,
    nativeStatementExportAvailable: true } };
}

export async function readMappedBalances(actor: Actor, engagementId: string, kind: Kind, raw: Record<string, unknown>) {
  const params = query(kind, raw);
  const snapshot = () => db.$transaction(tx => read(tx, actor, engagementId, params),
    { isolationLevel: 'RepeatableRead', timeout: 15_000 });
  const initial = await snapshot();
  const fresh = await snapshot();
  if (!isDeepStrictEqual(initial, fresh)) throw stale();
  const final = await authorize(db, actor, engagementId);
  if (!isDeepStrictEqual(final, fresh.scope)) throw denied();
  return fresh.response;
}

// A single, unambiguous current head is required for the original queryless
// drill-down. Export may name a specific head, always with its reviewed revision.
async function statementDocument<T>(actor: Actor, engagementId: string, mappingId: string | undefined,
  revision: string | undefined, render: (projected: Awaited<ReturnType<typeof project>>) => T) {
  const readDocument = () => db.$transaction(async tx => {
    const { scope, heads, mappings, load } = await currentMappings(tx, actor, engagementId);
    if (!mappingId && heads.size !== 1) throw blocked('Select one current statement context.');
    const chosen = mappingId ? mappings.find(m => m.id === mappingId) : mappings[0];
    if (!chosen) throw denied();
    const basis = await load(chosen);
    if (revision !== undefined && revision !== basis.basis.revision) throw stale();
    return { scope, identity: basis.basis, document: render(basis) };
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 });
  const first = await readDocument();
  const final = await readDocument();
  if (!isDeepStrictEqual(first, final)) throw stale();
  if (!isDeepStrictEqual(await authorize(db, actor, engagementId), final.scope)) throw denied();
  return final.document;
}

export function statementDrillDown(actor: Actor, engagementId: string, raw: unknown) {
  if (!z.strictObject({}).safeParse(raw).success) throw invalid();
  return statementDocument(actor, engagementId, undefined, undefined, nativeStatementDrilldown);
}

export function exportMappedStatement(actor: Actor, engagementId: string, raw: unknown, body: unknown) {
  const parsed = z.strictObject({ ...select, revision: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(body);
  if (!parsed.success || !z.strictObject({}).safeParse(raw).success) throw invalid();
  return statementDocument(actor, engagementId, parsed.data.mappingId, parsed.data.revision, nativeStatementExport);
}
