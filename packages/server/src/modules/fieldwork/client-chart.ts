import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma, type ClientLedgerChart, type ClientLedgerAccount, type ClientLedgerAlias } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { jsonText } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { clientAcceptanceAuthority, readableUiScope, uiDate } from '../../platform/ui-scope.js';
import { codeKey } from './ledger-csv.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Scope = { firmId: string; clientId: string };
type Chart = Pick<ClientLedgerChart, 'id' | 'version' | 'status' | 'createdByUserId'>;
type Authority = 'ENGAGEMENT_READ' | 'FIELDWORK_WRITE' | 'FIELDWORK_FINALIZE';
const invalid = () => new UiError(400, 'request.invalid');
const denied = () => new UiError(403, 'scope.denied');
const blocked = () => new UiError(400, 'protected-state.denied');
const conflict = () => new UiError(400, 'idempotency.conflict');
const badMapping = () => new UiError(400, 'mapping.invalid');
const stale = () => new UiError(400, 'revision.stale');

const text = (max: number) => z.string().max(max).trim().min(1).refine(value => !value.includes('\0'));
const ordinal = (min: number, max = 2147483647) => z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(min).max(max));
const draftSchema = z.object({ latestVersion: ordinal(0, 2147483646), sourceScope: text(200),
  effectiveFrom: z.iso.date().refine(x => !x.startsWith('0000')), reviewed: z.literal(true) });
const accountSchema = z.object({ stableIdentity: text(200), accountCode: text(100), accountName: text(200),
  accountType: text(50), normalBalance: z.enum(['DEBIT', 'CREDIT']), isPosting: z.boolean(), parentStableIdentity: text(200).nullish() });
const aliasSchema = z.object({ clientAccountId: z.guid().toLowerCase().refine(x => x !== '00000000-0000-0000-0000-000000000000'),
  sourceSystem: text(100), aliasCode: text(100), aliasName: z.string().max(200).trim().refine(x => !x.includes('\0')).nullish() });
const revision = z.object({ version: ordinal(1), reviewed: z.literal(true) });
const batch = <T extends z.ZodType>(schema: T) => z.array(schema).min(1).max(100);
/** A whole trial balance is taken over in one step. */
const accountInput = revision.extend({ accounts: z.array(accountSchema).min(1).max(2000) });
const aliasInput = revision.extend({ aliases: batch(aliasSchema) });
const publishInput = revision.extend({ digest: z.string().regex(/^[a-f0-9]{64}$/) });
const dimensionInput = z.object({ reviewed: z.literal(true), dimensions: batch(z.object({
  dimensionType: z.string().trim().pipe(z.enum(['BRANCH', 'COST_CENTRE', 'DEPARTMENT', 'PROJECT', 'INTERCOMPANY_COUNTERPARTY'])),
  code: text(100), name: text(300),
})) });
const pagination = z.object({ page: ordinal(1, 10000).default(1), pageSize: ordinal(1, 500).default(50) });
function decode<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalid();
  return parsed.data;
}

async function authorized(tx: Tx, actor: Actor, clientId: string, capability: Authority) {
  const at = new Date();
  if (!actor.staff || !await clientAcceptanceAuthority(actor, capability, clientId, at, tx)) return false;
  const scope = await readableUiScope(actor, capability, at, clientId, tx);
  return !!scope?.engagements.some(e => e.clientStatus !== 'ARCHIVED' && (capability === 'ENGAGEMENT_READ' ||
    !['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'].includes(e.state)));
}

async function read<T>(actor: Actor, clientId: string, query: (tx: Tx, scope: Scope) => Promise<T>) {
  const result = await db.$transaction(async tx => {
    if (!await authorized(tx, actor, clientId, 'ENGAGEMENT_READ')) throw denied();
    return query(tx, { firmId: actor.firmId, clientId });
  }, { isolationLevel: 'RepeatableRead' });
  if (!await authorized(db, actor, clientId, 'ENGAGEMENT_READ')) throw denied();
  return result;
}

async function change<T>(actor: Actor, clientId: string, capability: Authority, apply: (tx: Tx, scope: Scope) => Promise<T>) {
  const firmId = actor.firmId;
  if (!await authorized(db, actor, clientId, capability)) throw denied();
  try {
    return await db.$transaction(async tx => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client"
        WHERE id=${clientId}::uuid AND "firmId"=${firmId}::uuid FOR UPDATE`;
      if (!locked.length || !await authorized(tx, actor, clientId, capability)) throw denied();
      await lockStaffSession(tx, actor);
      const result = await apply(tx, { firmId, clientId });
      if (!await authorized(tx, actor, clientId, capability)) throw denied();
      await requireStaffSession(tx, actor);
      return result;
    }, { timeout: 30_000 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw conflict();
    throw error;
  }
}

async function chartOf(tx: Tx, scope: Scope, id: string, version?: number) {
  if (version !== undefined) {
    await tx.$queryRaw`SELECT id FROM "ClientLedgerChart" WHERE "firmId"=${scope.firmId}::uuid
      AND "clientId"=${scope.clientId}::uuid AND id=${id}::uuid FOR UPDATE`;
  }
  const chart = await tx.clientLedgerChart.findFirst({ where: { ...scope, id } });
  if (!chart) throw denied();
  if (version !== undefined && chart.version !== version) throw stale();
  if (version !== undefined && chart.status !== 'DRAFT') throw blocked();
  return chart;
}

export { authorized as clientChartAuthorized, change as changeClientChart };

export function clientCharts(actor: Actor, clientId: string) {
  return read(actor, clientId, async (tx, scope) => {
    const rows = await tx.clientLedgerChart.findMany({ where: scope, orderBy: { version: 'desc' }, take: 101 });
    return { clientId, items: rows.slice(0, 100).map(c => ({
      id: c.id, version: String(c.version), sourceScope: c.sourceScope, status: c.status, effectiveFrom: uiDate(c.effectiveFrom),
      effectiveTo: c.effectiveTo && uiDate(c.effectiveTo), preparedBy: c.createdByUserId, publishedBy: c.publishedByUserId, publishedAt: c.publishedAt,
    })), hasMore: rows.length > 100,
      canSaveDimensionSchema: await authorized(tx, actor, clientId, 'FIELDWORK_WRITE'),
      canPublishDimensionSchema: await authorized(tx, actor, clientId, 'FIELDWORK_FINALIZE') };
  });
}

export function createClientChart(actor: Actor, clientId: string, body: unknown) {
  const { latestVersion, sourceScope, effectiveFrom } = decode(draftSchema, body);
  return change(actor, clientId, 'FIELDWORK_WRITE', async (tx, scope) => {
    const latest = await tx.clientLedgerChart.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { version: true } });
    if ((latest?.version ?? 0) !== latestVersion) throw stale();
    return tx.clientLedgerChart.create({ data: { ...scope, version: latestVersion + 1, sourceScope,
      effectiveFrom: new Date(effectiveFrom + 'T00:00:00Z'), createdByUserId: actor.userId, createdAt: new Date() }, select: { id: true } });
  });
}

export function chartAccounts(actor: Actor, clientId: string, chartId: string, query: unknown) {
  const { page, pageSize } = decode(pagination, query);
  return read(actor, clientId, async (tx, scope) => {
    await chartOf(tx, scope, chartId);
    const totalCount = await tx.clientLedgerAccount.count({ where: { ...scope, chartId } });
    type AccountRow = Pick<ClientLedgerAccount, 'id' | 'stableIdentity' | 'accountCode' | 'accountName' | 'accountType' |
      'normalBalance' | 'isPosting' | 'parentAccountId'> & { parentAccountCode: string | null; childCount: number };
    const items = await tx.$queryRaw<AccountRow[]>`
      SELECT a.id, a."stableIdentity", a."accountCode", a."accountName", a."accountType", a."normalBalance", a."isPosting",
        a."parentAccountId", p."accountCode" AS "parentAccountCode",
        (SELECT count(*)::int FROM "ClientLedgerAccount" child WHERE child."chartId"=a."chartId" AND child."parentAccountId"=a.id) AS "childCount"
      FROM "ClientLedgerAccount" a LEFT JOIN "ClientLedgerAccount" p ON a."parentAccountId"=p.id AND a."chartId"=p."chartId"
      WHERE a."firmId"=${scope.firmId}::uuid AND a."clientId"=${clientId}::uuid AND a."chartId"=${chartId}::uuid
      ORDER BY a."accountCode" COLLATE "C", a.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    return { items, totalCount, page, pageSize };
  });
}

const digitTypes: Record<string, string> = { 1: 'ASSET', 2: 'LIABILITY', 3: 'EQUITY', 4: 'INCOME', 5: 'EXPENSE', 6: 'EXPENSE', 7: 'EXPENSE', 8: 'EXPENSE', 9: 'EXPENSE' };
/** A first classification from the usual numbering and the side of the balance. `sure` is false when the two disagree. */
export function suggestedAccountType(accountCode: string, balance: Prisma.Decimal) {
  const debit = balance.gte(0), byCode = digitTypes[accountCode.trim()[0] ?? ''];
  const agrees = byCode !== undefined && (balance.isZero() || debit === ['ASSET', 'EXPENSE'].includes(byCode));
  return { accountType: byCode ?? (debit ? 'ASSET' : 'LIABILITY'), sure: agrees };
}

/** Accounts of the accepted trial balances that the draft chart does not have yet, for a person to classify. */
export function suggestedChartAccounts(actor: Actor, clientId: string, chartId: string) {
  return read(actor, clientId, async (tx, scope) => {
    await chartOf(tx, scope, chartId);
    const accepted = await tx.periodSourceDecision.findMany({ where: scope, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 12, select: { datasetId: true } });
    const datasetIds = [...new Set(accepted.map(row => row.datasetId))];
    const rows = await tx.periodDatasetRow.findMany({ where: { datasetId: { in: datasetIds } }, select: { datasetId: true, accountCode: true, accountName: true, amount: true },
      orderBy: { accountCode: 'asc' }, take: 40_001 });
    if (rows.length > 40_000) throw new UiError(400, 'window.exceeded', 'The trial balances are too large to take the accounts over.');
    const known = new Set((await tx.clientLedgerAccount.findMany({ where: { ...scope, chartId }, select: { accountCode: true }, take: 10_001 })).map(row => codeKey(row.accountCode)));
    const found = new Map<string, { accountCode: string; accountName: string; newest: number; balance: Prisma.Decimal }>();
    for (const row of rows) {
      const key = codeKey(row.accountCode), age = datasetIds.indexOf(row.datasetId), seen = found.get(key);
      if (known.has(key)) continue;
      if (!seen) found.set(key, { accountCode: row.accountCode, accountName: row.accountName, newest: age, balance: row.amount });
      else { seen.balance = seen.balance.add(row.amount); if (age < seen.newest) Object.assign(seen, { accountName: row.accountName, newest: age }); }
    }
    return { trialBalances: datasetIds.length, accounts: [...found.values()].sort((a, b) => a.accountCode < b.accountCode ? -1 : 1).slice(0, 2000)
      .map(({ accountCode, accountName, balance }) => ({ accountCode, accountName, ...suggestedAccountType(accountCode, balance) })) };
  });
}

function unique(keys: string[]) {
  if (new Set(keys).size !== keys.length) throw badMapping();
}

export function addChartAccounts(actor: Actor, clientId: string, chartId: string, body: unknown) {
  const { accounts, version } = decode(accountInput, body);
  return change(actor, clientId, 'FIELDWORK_WRITE', async (tx, scope) => {
    await chartOf(tx, scope, chartId, version);
    unique(accounts.map(a => codeKey(a.stableIdentity)));
    unique(accounts.map(a => codeKey(a.accountCode)));
    const existing = await tx.clientLedgerAccount.findMany({ where: { ...scope, chartId }, take: 10001,
      select: { id: true, stableIdentity: true, accountCode: true, isPosting: true } });
    if (existing.length + accounts.length > 10000) throw blocked();
    const codes = new Set(existing.map(a => codeKey(a.accountCode)));
    const known = new Map(existing.map(a => [codeKey(a.stableIdentity), a]));
    if (accounts.some(a => known.has(codeKey(a.stableIdentity)) || codes.has(codeKey(a.accountCode)))) throw conflict();

    // Batches can name a parent later in the input or under an already persisted ancestor.
    const pending = new Set(accounts);
    const data: Prisma.ClientLedgerAccountCreateManyInput[] = [];
    const createdAt = new Date();
    while (pending.size) {
      const before = pending.size;
      for (const item of pending) {
        const { parentStableIdentity, ...values } = item;
        const parent = parentStableIdentity ? known.get(codeKey(parentStableIdentity)) : undefined;
        if (parentStableIdentity && !parent) continue;
        if (parent?.isPosting) throw badMapping();
        const record = { ...values, id: randomUUID(), ...scope, chartId, parentAccountId: parent?.id ?? null, createdByUserId: actor.userId, createdAt };
        data.push(record);
        known.set(codeKey(item.stableIdentity), record);
        pending.delete(item);
      }
      if (pending.size === before) throw badMapping();
    }
    await tx.clientLedgerAccount.createMany({ data });
  });
}

export function chartAliases(actor: Actor, clientId: string, chartId: string) {
  return read(actor, clientId, async (tx, scope) => {
    await chartOf(tx, scope, chartId);
    const rows = await tx.clientLedgerAlias.findMany({ where: { ...scope, chartId },
      orderBy: [{ sourceSystem: 'asc' }, { aliasCode: 'asc' }], take: 1001,
      select: { id: true, clientAccountId: true, account: { select: { accountCode: true } }, sourceSystem: true, aliasCode: true, aliasName: true, createdAt: true } });
    return rows.map(({ account, ...row }) => ({ ...row, accountCode: account.accountCode }));
  });
}

export function addChartAliases(actor: Actor, clientId: string, chartId: string, body: unknown) {
  const { version, aliases } = decode(aliasInput, body);
  return change(actor, clientId, 'FIELDWORK_WRITE', async (tx, scope) => {
    await chartOf(tx, scope, chartId, version);
    unique(aliases.map(a => codeKey(a.sourceSystem) + '\0' + codeKey(a.aliasCode)));
    const ids = [...new Set(aliases.map(a => a.clientAccountId))];
    const count = await tx.clientLedgerAccount.count({ where: { ...scope, chartId, id: { in: ids } } });
    if (count !== ids.length) throw denied();
    if (await tx.clientLedgerAlias.count({ where: { ...scope, chartId } }) + aliases.length > 10000) throw blocked();
    const createdAt = new Date();
    await tx.clientLedgerAlias.createMany({ data: aliases.map(a => ({
      ...scope, chartId, ...a, aliasName: a.aliasName ?? '', createdAt, createdByUserId: actor.userId,
    })) });
  });
}

export function clientDimensions(actor: Actor, clientId: string) {
  return read(actor, clientId, (tx, scope) => tx.clientLedgerDimension.findMany({ where: scope,
    orderBy: [{ dimensionType: 'asc' }, { code: 'asc' }], take: 1001,
    select: { id: true, dimensionType: true, code: true, name: true, status: true, revision: true, createdAt: true },
  }));
}

export function addClientDimensions(actor: Actor, clientId: string, body: unknown) {
  const { dimensions } = decode(dimensionInput, body);
  return change(actor, clientId, 'FIELDWORK_WRITE', async (tx, scope) => {
    unique(dimensions.map(d => d.dimensionType + '\0' + codeKey(d.code)));
    const createdAt = new Date();
    await tx.clientLedgerDimension.createMany({ data: dimensions.map(d => ({
      ...scope, ...d, createdAt, createdByUserId: actor.userId,
    })) });
  });
}

// System.Text.Json's declaration order and default escaping are part of ChartPublicationQuery.Digest.
type DigestAccount = Pick<ClientLedgerAccount, 'id' | 'stableIdentity' | 'accountCode' | 'accountName' | 'accountType' |
  'normalBalance' | 'isPosting' | 'parentAccountId' | 'status'>;
type DigestAlias = Pick<ClientLedgerAlias, 'id' | 'clientAccountId' | 'sourceSystem' | 'aliasCode' | 'aliasName'>;
export function clientChartDigest(accounts: DigestAccount[], aliases: DigestAlias[]) {
  const ordered = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const object = (values: Record<string, string | boolean | null>) =>
    '{' + Object.entries(values).map(([k, v]) => jsonText(k) + ':' + (typeof v === 'string' ? jsonText(v) : String(v))).join(',') + '}';
  const rows = [...accounts].sort(ordered).map(a => object({
    Id: a.id, StableIdentity: a.stableIdentity, AccountCode: a.accountCode, AccountName: a.accountName, AccountType: a.accountType,
    NormalBalance: a.normalBalance, IsPosting: a.isPosting, ParentAccountId: a.parentAccountId, Status: a.status,
  }));
  const links = [...aliases].sort(ordered).map(a => object({
    Id: a.id, ClientAccountId: a.clientAccountId, SourceSystem: a.sourceSystem, AliasCode: a.aliasCode, AliasName: a.aliasName,
  }));
  return createHash('sha256').update('{"Accounts":[' + rows.join(',') + '],"Aliases":[' + links.join(',') + ']}').digest('hex');
}

async function publication(tx: Tx, actor: Actor, scope: Scope, chart: Chart) {
  const where = { ...scope, chartId: chart.id };
  const accounts = await tx.clientLedgerAccount.findMany({ where, take: 10001 });
  const aliases = await tx.clientLedgerAlias.findMany({ where, take: 10001 });
  if (accounts.length > 10000 || aliases.length > 10000) throw blocked();
  const byId = new Map(accounts.map(a => [a.id, a]));
  const visited = new Set<string>();
  for (const account of accounts) {
    const path = new Set<string>();
    let cursor = account;
    while (cursor.parentAccountId && !visited.has(cursor.id)) {
      const parent = byId.get(cursor.parentAccountId);
      if (!parent || parent.isPosting || path.has(parent.id)) throw badMapping();
      path.add(cursor.id);
      cursor = parent;
    }
    for (const id of path) visited.add(id);
  }
  const contributed = chart.createdByUserId === actor.userId || accounts.some(a => a.createdByUserId === actor.userId)
    || aliases.some(a => a.createdByUserId === actor.userId);
  const canPublish = chart.status === 'DRAFT' && !contributed && accounts.length > 0 &&
    await authorized(tx, actor, scope.clientId, 'FIELDWORK_FINALIZE');
  return { chartId: chart.id, version: String(chart.version), digest: clientChartDigest(accounts, aliases), accountCount: accounts.length, canPublish };
}

export function reviewClientChart(actor: Actor, clientId: string, chartId: string) {
  return read(actor, clientId, async (tx, scope) => publication(tx, actor, scope, await chartOf(tx, scope, chartId)));
}

export function publishClientChart(actor: Actor, clientId: string, chartId: string, body: unknown) {
  const { version, digest } = decode(publishInput, body);
  return change(actor, clientId, 'FIELDWORK_FINALIZE', async (tx, scope) => {
    const chart = await chartOf(tx, scope, chartId, version);
    const review = await publication(tx, actor, scope, chart);
    if (!review.canPublish) throw badMapping();
    if (review.digest !== digest) throw new UiError(400, 'generation.stale');
    const updated = await tx.clientLedgerChart.updateMany({
      where: { ...scope, id: chartId, version, status: 'DRAFT' },
      data: { status: 'APPROVED', publishedByUserId: actor.userId, publishedAt: new Date(), publicationDigest: digest },
    });
    if (updated.count !== 1) throw stale();
  });
}
