import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type ClientReportingPeriod } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { clientAcceptanceAuthority, readableUiScope, uiDate } from '../../platform/ui-scope.js';
import { createNativePeriod } from './native-operational-journals.js';
import { parsePeriodUpload } from './period-parser.js';
import { DIGEST_VERSION, IntakeRefusal } from './period-intake.js';
import { canEditTrialBalance } from './trial-balance-state.js';
import { reviewIntake } from './period-review.js';

type Tx = Prisma.TransactionClient;
type File = Awaited<ReturnType<typeof parsePeriodUpload>>;
export type IntakeScope = { engagementId: string; firmId: string; clientId: string };
export type IntakeForm = { signal: AbortSignal; bookId?: string; filename: string; bytes: Buffer; reviewed?: string; revision?: string; fileSha256?: string };
export const VALIDATE_PERIOD = 'ValidateTrialBalance.v1';
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const stale = () => new UiError(409, 'revision.stale', 'Upload or reporting-period inputs changed. Preview and review the exact current file again.');
const invalid = () => new UiError(400, 'request.invalid');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const reject = (message: string) => new UiError(400, 'import.rejected', message);
const conflict = () => new UiError(400, 'import.duplicate', 'Equivalent content is already retained. Reconcile the existing source.');
function date(raw: unknown) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || raw.startsWith('0000')) throw invalid();
  const value = new Date(raw + 'T00:00:00Z');
  if (Number.isNaN(value.getTime()) || uiDate(value) !== raw) throw invalid();
  return value;
}
export async function requireClientWrite(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const at = new Date();
  if (!await clientAcceptanceAuthority(actor, 'FIELDWORK_WRITE', clientId, at, tx)
      || !await readableUiScope(actor, 'FIELDWORK_WRITE', at, clientId, tx)) throw denied();
}

/** Client reporting periods and firm ledger periods have independent identities and authority. */
export async function createReportingPeriod(actor: StaffSessionActor, clientId: string, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  const input = body as Record<string, unknown>;
  const text = (key: string) => typeof input[key] === 'string' ? input[key].trim() : '';
  const code = text('code'), basis = text('basis'), currency = text('currency').toUpperCase();
  const startDate = date(input['start']), endDate = date(input['end']);
  const prior = input['priorPeriodId'] ?? null;
  if (input['reviewed'] !== true || !code || code.length > 50 || !basis || basis.length > 50 ||
      (code + basis).includes('\0') || typeof input['currency'] !== 'string' || input['currency'].length !== 3 ||
      (prior !== null && (typeof prior !== 'string' || !uuid.test(prior)))) throw invalid();
  if (startDate > endDate || !/^[A-Z]{3}$/.test(currency)) throw new UiError(400, 'mapping.invalid');
  if ('nativeProfileId' in input || 'acceptanceDecisionId' in input) {
    if (prior !== null || Object.keys(input).some(key =>
      !['nativeProfileId','acceptanceDecisionId','code','basis','start','end','currency','priorPeriodId','reviewed'].includes(key)))
      throw invalid();
    const profile = input['nativeProfileId'], mandate = input['acceptanceDecisionId'];
    if (typeof profile !== 'string' || !uuid.test(profile) || typeof mandate !== 'string' || !uuid.test(mandate)) throw invalid();
    return createNativePeriod(actor, clientId, profile.toLowerCase(), mandate.toLowerCase(),
      { periodCode: code, basis, startDate, endDate, currency });
  }
  const { firmId, userId } = actor;
  await requireClientWrite(db, actor, clientId);
  return db.$transaction(async tx => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    if (!locked.length) throw denied();
    await lockStaffSession(tx, actor);
    await requireClientWrite(tx, actor, clientId);
    if (await tx.accountingProfileRevision.count({ where: { firmId, clientId, sourceMode: 'NATIVE_BOOKKEEPING' } }))
      throw new UiError(400, 'gate.blocked', 'External reporting-period setup is unavailable on a native profile.');
    if (prior && !(await tx.clientReportingPeriod.count({ where: { id: prior, firmId, clientId } }))) throw denied();
    const existing = await tx.clientReportingPeriod.findFirst({ where: { firmId, clientId, periodCode: code, basis } });
    if (existing) throw new UiError(400, 'idempotency.conflict');
    return tx.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: code, basis, startDate, endDate,
      currency, priorPeriodId: prior, createdByUserId: userId, createdAt: new Date() }, select: { id: true } });
  });
}

export async function lockPeriodWork(tx: Tx, actor: StaffSessionActor, scope: IntakeScope) {
  const { firmId, clientId, engagementId } = scope;
  await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  await lockStaffSession(tx, actor);
  await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId" = ${actor.userId}::uuid AND "firmId" = ${firmId}::uuid FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId" = ${actor.userId}::uuid AND "firmId" = ${firmId}::uuid AND "revokedAt" IS NULL FOR SHARE`;
}

export async function requireIntakeScope(tx: Tx, actor: StaffSessionActor, id: string, writing: boolean, kind = 'trial-balance'): Promise<IntakeScope> {
  if (writing) await requireStaffSession(tx, actor);
  const membership = await tx.membership.findFirst({
    where: { userId: actor.userId, engagementId: id, firmId: actor.firmId }, select: { clientId: true },
  });
  if (!membership) throw denied();
  const scope = await readableUiScope(actor, writing ? 'FIELDWORK_WRITE' : 'ENGAGEMENT_READ', new Date(), membership.clientId, tx);
  const engagement = scope?.engagements.find(e => e.id === id);
  if (!engagement) throw denied();
  if (writing && (!canEditTrialBalance(engagement.state) || engagement.clientStatus === 'ARCHIVED' ||
      await tx.engagementHold.count({ where: { engagementId: id, firmId: actor.firmId, clientId: membership.clientId, releasedAt: null } })))
    throw new UiError(400, 'gate.blocked', `The engagement is not open for ${kind} import.`);
  return { firmId: actor.firmId, clientId: membership.clientId, engagementId: id };
}

export async function periodWorkspace(actor: StaffSessionActor, engagementId: string) {
  const scope = await requireIntakeScope(db, actor, engagementId, false);
  const rows = await db.periodDataset.findMany({ where: { ...scope, importState: 'SEALED' },
    select: { id: true, currency: true, importedAt: true, period: { select: { periodCode: true } } },
    orderBy: [{ importedAt: 'desc' }, { id: 'desc' }], take: 50 });
  await requireIntakeScope(db, actor, engagementId, false);
  return { engagementId, clientId: scope.clientId, datasets: rows.map(row => ({
    id: row.id, currency: row.currency, importedAt: row.importedAt.toISOString(), periodCode: row.period.periodCode,
  })) };
}

async function assessment(tx: Tx, actor: StaffSessionActor, scope: IntakeScope, file: File, bookId?: string) {
  const { firmId, clientId } = scope;
  // Treat %, _ and backslash literally. Case-insensitive Prisma comparisons use ILIKE patterns.
  const codes = file.periods.map(p => p.periodCode);
  if (!codes.length) throw reject('The upload has no reporting periods.');
  const periods = await tx.$queryRaw<ClientReportingPeriod[]>`
    SELECT * FROM "ClientReportingPeriod"
    WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid
      AND upper("periodCode") IN (${Prisma.join(codes)})
    LIMIT 25`;
  if (periods.length > 24) throw reject('Reporting period codes must be unique for the client.');
  // Multi-period UI imports remain unbooked. An explicit book must identify one exact split.
  let bookRevision: string | null = null;
  if (bookId !== undefined) {
    if (!uuid.test(bookId) || periods.length !== 1 || codes.length !== 1) throw reject('Choose exactly one period for a reporting book.');
    const book = await tx.clientReportingBook.findFirst({ where: { firmId, clientId, id: bookId, periodId: periods[0]!.id } });
    if (!book) throw denied();
    if (!['DRAFT', 'ACTIVE'].includes(book.status) || book.basis !== periods[0]!.basis || book.currency !== periods[0]!.currency)
      throw reject('The book must be open and match the reporting period basis and currency.');
    bookRevision = [book.id, String(book.revision), book.status].join(':');
  }
  const sources = await tx.periodDataset.findMany({
    where: { ...scope, periodId: { in: periods.map(p => p.id) },
      rawFileSha256Hex: { in: file.periods.flatMap(p => p.parsed ? [p.parsed.rawFileSha256Hex] : []) } },
    select: { id: true, periodId: true, bookId: true, rawFileSha256Hex: true, importState: true, operationId: true,
      operation: { select: { state: true, result: true } } },
  });
  if (sources.some(s => s.bookId !== (bookId?.toLowerCase() ?? null))) throw conflict();
  const review = reviewIntake({ ...scope, userId: actor.userId, generation: actor.generation }, file,
    periods.map(p => ({ ...p, startDate: uiDate(p.startDate), endDate: uiDate(p.endDate) })),
    sources.map(s => {
      const result = s.operation.result;
      const status = result && typeof result === 'object' && !Array.isArray(result) ? result['validationStatus'] : null;
      return { ...scope, periodId: s.periodId, rawFileSha256Hex: s.rawFileSha256Hex, datasetId: s.id, importState: s.importState,
        validationStatus: status === 'Accepted' || status === 'Rejected' ? status : 'Pending',
        operationId: s.operationId, operationState: s.operation.state };
    }));
  if (bookRevision) review.revision = createHash('sha256').update(review.revision + ':' + bookRevision).digest('hex');
  return review;
}

export async function lockIntake(tx: Tx, actor: StaffSessionActor, scope: IntakeScope) {
  const { engagementId, clientId, firmId } = scope;
  // Use the same client-before-engagement lock order as activation and source approval.
  await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR SHARE`;

  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid
    AND "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE`;
  if (!locked.length) throw denied();
  await lockStaffSession(tx, actor);
  await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId" = ${actor.userId}::uuid AND "engagementId" = ${engagementId}::uuid FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId" = ${actor.userId}::uuid AND "firmId" = ${firmId}::uuid
    AND capability = 'FIELDWORK_WRITE' AND "revokedAt" IS NULL FOR SHARE`;
}

async function importPeriod(actor: StaffSessionActor, scope: IntakeScope, file: File, index: number, expectedRevision: string, signal: AbortSignal, bookId?: string) {
  const { engagementId, clientId, firmId } = scope;
  signal.throwIfAborted();
  const parsed = file.periods[index]?.parsed;
  if (!parsed) throw reject('Every period must pass preview before any new period is imported.');
  await db.$transaction(async tx => {
    await lockIntake(tx, actor, scope);
    signal.throwIfAborted();
    await requireIntakeScope(tx, actor, engagementId, true);
    const current = await assessment(tx, actor, scope, file, bookId);
    const period = current.periods[index];
    if (!current.canImport || current.revision !== expectedRevision || !period?.periodId || !period.periodRevision) throw stale();
    if (period.datasetId) {
      if (period.importState !== 'SEALED') throw new UiError(400, 'gate.blocked', 'An existing source is not sealed.');
      return;
    }
    const duplicate = await tx.periodDataset.findFirst({ where: { ...scope, OR: [
      { rawFileSha256Hex: parsed.rawFileSha256Hex },
      { normalizedDatasetDigest: parsed.normalizedDatasetDigest, digestVersion: DIGEST_VERSION },
    ] }, select: { id: true } });
    if (duplicate) throw conflict();
    const id = randomUUID(), operationId = randomUUID();
    await tx.backgroundOperation.create({ data: { ...scope, id: operationId, type: VALIDATE_PERIOD } });
    await tx.periodDataset.create({ data: {
      ...scope, id, operationId, bookId: bookId ?? null, periodId: period.periodId, periodRevision: period.periodRevision, reviewRevision: expectedRevision,
      importProfileVersion: parsed.importProfileVersion, sourceLayout: parsed.layout, digestVersion: DIGEST_VERSION,
      sourceFileSha256: file.fileSha256, rawFileSha256Hex: parsed.rawFileSha256Hex, normalizedDatasetDigest: parsed.normalizedDatasetDigest,
      canonicalCsv: parsed.canonicalCsv, formulaEvidence: file.formulas.filter(f => f.periodCode === period.periodCode), rowCount: parsed.rows.length, currency: parsed.currency,
      importedAt: new Date(), importedByUserId: actor.userId,
    }, select: { id: true } });
    for (let i = 0; i < parsed.rows.length; i += 1000) {
      signal.throwIfAborted();
      await tx.periodDatasetRow.createMany({ data: parsed.rows.slice(i, i + 1000).map((row, offset) => ({
        ...row, datasetId: id, sourceLine: i + offset + 2,
      })) });
    }
    await requireIntakeScope(tx, actor, engagementId, true);
    await tx.periodDataset.update({ where: { id }, data: { importState: 'SEALED' }, select: { id: true } });
    await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId, action: 'PERIOD_DATASET_SEALED',
      resourceType: 'PeriodDataset', resourceId: id, resourceVersion: 1,
      payload: { clientId, operationId, bookId: bookId ?? null, periodId: period.periodId, reviewRevision: expectedRevision,
        fileSha256: file.fileSha256, rawFileSha256Hex: parsed.rawFileSha256Hex, rowCount: parsed.rows.length } } });
    signal.throwIfAborted();
  }, { timeout: 60000 });
}

export async function periodUpload(actor: StaffSessionActor, id: string, write: boolean, read: () => Promise<IntakeForm>) {
  const scope = await requireIntakeScope(db, actor, id, write);
  const input = await read();
  try {
    const file = await parsePeriodUpload(input.filename, input.bytes, input.signal);
    input.signal.throwIfAborted();
    const observe = () => db.$transaction(tx => assessment(tx, actor, scope, file, input.bookId),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const view = await observe();
    if (write) {
      if (input.reviewed !== 'true' || input.revision !== view.revision || input.fileSha256 !== view.fileSha256) throw stale();
      if (!view.canImport) throw reject('Every period must pass preview before any new period is imported.');
      for (let i = 0; i < view.periods.length; i++) await importPeriod(actor, scope, file, i, view.revision, input.signal, input.bookId);
    }
    const value = write ? await observe() : view;
    await requireIntakeScope(db, actor, id, write);
    return { value };
  } catch (error) {
    if (error instanceof IntakeRefusal) throw reject(error.message);
    throw error;
  }
}
