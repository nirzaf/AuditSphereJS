import { layoutInputLimit, layoutSaveJson } from '@auditsphere/contracts/layout-receipt';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, StatementLayout, StatementLayoutReceipt } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { clientAcceptanceAuthority, readableUiScope } from '../../platform/ui-scope.js';
import { mappedStatementLines } from '../fieldwork/public.js';
import { standardLayout } from './standard-layout.js';
import { layoutHash, layoutLines, presentationReady, validateLayout } from './statement-layout.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Scope = { firmId: string; clientId: string };
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'revision.stale', 'Reload the current statement layout and review it again.');
const invalid = () => new UiError(400, 'mapping.invalid', 'Review a bounded statement layout for the exact client and version.');
const guid = z.uuid().toLowerCase().refine(id => id !== '00000000-0000-0000-0000-000000000000');
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const text = (n: number) => z.string().trim().min(1).max(n).refine(s => !s.includes('\0'));
const save = z.object({
  requestId: guid, layoutVersionId: guid.nullish().default(null), expectedLayoutHash: hash.nullish().default(null),
  draft: z.object({ clientId: guid, frameworkPolicy: text(100), name: text(200), lines: layoutLines,
    supersedesLayoutId: guid.nullish().default(null) }), reviewed: z.literal(true),
}).refine(x => !!x.layoutVersionId === !!x.expectedLayoutHash);
const publish = z.object({ requestId: guid, expectedLayoutHash: hash, reason: text(2000), reviewed: z.literal(true) });

async function permissions(tx: Tx, actor: Actor, clientId: string) {
  if (!actor.staff) throw denied();
  await requireStaffSession(tx, actor);
  const now = new Date();
  async function allowed(capability: 'ENGAGEMENT_READ' | 'FIELDWORK_WRITE' | 'FIELDWORK_FINALIZE') {
    if (!await clientAcceptanceAuthority(actor, capability, clientId, now, tx)) return false;
    const available = await readableUiScope(actor, capability, now, clientId, tx);
    return !!available?.engagements.some(e => e.clientStatus !== 'ARCHIVED' && (capability === 'ENGAGEMENT_READ' ||
      !['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'].includes(e.state)));
  }
  if (!await allowed('ENGAGEMENT_READ')) throw denied();
  return { canCreate: await allowed('FIELDWORK_WRITE'), canPublish: await allowed('FIELDWORK_FINALIZE') };
}

type Access = Awaited<ReturnType<typeof permissions>>;
function describe(row: StatementLayout, actor: Actor, access: Access) {
  const lines = layoutLines.parse(row.lines);
  if (lines.length !== row.lineCount || layoutHash(lines) !== row.layoutHash) throw stale();
  const { id: layoutVersionId, frameworkPolicy, name, versionNumber, status, lineCount, authorId, publisherId, createdAt, publishedAt } = row;
  const item = { layoutVersionId, frameworkPolicy, name, versionNumber, status, lineCount, authorId, publisherId,
    createdAt: createdAt.toISOString(), publishedAt: publishedAt?.toISOString() ?? null, layoutHash: row.layoutHash,
    canEdit: access.canCreate && authorId === actor.userId && status !== 'PUBLISHED',
    canPublish: access.canPublish && authorId !== actor.userId && status === 'VALIDATED' && presentationReady(lines) };
  return { item, lines };
}

export async function layoutCatalogue(actor: Actor, clientId: string, page: string) {
  if (typeof page !== 'string' || !/^\d{1,6}$/.test(page) || Number(page) > 100000) throw invalid();
  await permissions(db, actor, clientId);
  const pageSize = 50;
  const [count, rows] = await db.$transaction([
    db.$queryRaw<{ total: number }[]>`SELECT count(DISTINCT ("frameworkPolicy", name))::int AS total FROM "StatementLayout"
      WHERE "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid`,
    db.$queryRaw<StatementLayout[]>`SELECT DISTINCT ON ("frameworkPolicy", name) * FROM "StatementLayout"
      WHERE "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid
      ORDER BY "frameworkPolicy", name, "versionNumber" DESC LIMIT ${pageSize} OFFSET ${Number(page) * pageSize}`,
  ], { isolationLevel: 'RepeatableRead' });
  const access = await permissions(db, actor, clientId);
  const totalCount = count[0]!.total;
  return { clientId, page: Number(page), pageSize, totalCount, hasMore: (Number(page) + 1) * pageSize < totalCount,
    ...access, items: rows.map(row => describe(row, actor, access).item) };
}

/** A complete first draft from the lines the client's accounts are mapped to. Nothing is stored. */
export async function standardLayoutLines(actor: Actor, clientId: string) {
  if (!(await permissions(db, actor, clientId)).canCreate) throw denied();
  const source = await mappedStatementLines(db, { firmId: actor.firmId, clientId });
  if (!source.length) throw new UiError(400, 'gate.blocked', 'Map a trial balance of this client and have the mapping approved first.');
  return { clientId, lines: standardLayout(source) };
}

export async function layoutDetail(actor: Actor, clientId: string, id: string) {
  await permissions(db, actor, clientId);
  const row = await db.statementLayout.findFirst({ where: { firmId: actor.firmId, clientId, id } });
  if (!row) throw denied();
  const access = await permissions(db, actor, clientId);
  const { item, lines } = describe(row, actor, access);
  const current = await db.statementLayout.findFirst({ where: { id, clientId, firmId: actor.firmId }, select: { revision: true } });
  if (current?.revision !== row.revision) throw stale();
  return { ...item, clientId, supersedesLayoutId: row.supersedesLayoutId, publishReason: row.publishReason,
    lines, errors: validateLayout(lines) };
}

function receiptView(row: StatementLayoutReceipt, actor: Actor) {
  if (row.actorEpoch !== actor.generation) throw stale();
  return { id: row.id, firmId: row.firmId, clientId: row.clientId, actorId: row.actorId, actorEpoch: row.actorEpoch,
    requestId: row.requestId, action: row.action, requestHash: row.requestHash, layoutVersionId: row.layoutVersionId,
    expectedLayoutHash: row.expectedLayoutHash, resultLayoutHash: row.resultLayoutHash, resultStatus: row.resultStatus,
    resultVersionNumber: row.resultVersionNumber, inputJson: row.inputJson, resultJson: row.resultJson, createdAt: row.createdAt.toISOString() };
}

export async function layoutReceipt(actor: Actor, clientId: string, requestId: string) {
  await permissions(db, actor, clientId);
  const receipt = await db.statementLayoutReceipt.findFirst({ where: { firmId: actor.firmId, clientId, actorId: actor.userId, requestId } });
  await permissions(db, actor, clientId);
  return { found: !!receipt, receipt: receipt ? receiptView(receipt, actor) : null };
}

async function saveDraft(tx: Tx, scope: Scope, actor: Actor, input: z.output<typeof save>) {
  const { name, frameworkPolicy, lines, supersedesLayoutId } = input.draft;
  const latest = await tx.statementLayout.findFirst({ where: { ...scope, name, frameworkPolicy }, orderBy: { versionNumber: 'desc' } });
  const content = { lines, lineCount: lines.length, layoutHash: layoutHash(lines), status: validateLayout(lines).length ? 'DRAFT' : 'VALIDATED' };
  if (input.layoutVersionId) {
    if (!latest || latest.id !== input.layoutVersionId || latest.status === 'PUBLISHED' ||
      latest.supersedesLayoutId !== supersedesLayoutId || latest.layoutHash !== input.expectedLayoutHash) throw stale();
    if (actor.userId !== latest.authorId) throw denied();
    return tx.statementLayout.update({ where: { id: latest.id, revision: latest.revision }, data: { ...content, revision: { increment: 1 } } });
  }
  if (latest && latest.status !== 'PUBLISHED' || (latest?.id ?? null) !== supersedesLayoutId) throw stale();
  return tx.statementLayout.create({ data: { ...scope, id: randomUUID(), ...content, revision: 1, authorId: actor.userId,
    versionNumber: (latest?.versionNumber ?? 0) + 1, name, frameworkPolicy, supersedesLayoutId, createdAt: new Date() } });
}

async function publishDraft(tx: Tx, scope: Scope, actor: Actor, id: string, input: z.output<typeof publish>) {
  const row = await tx.statementLayout.findFirst({ where: { ...scope, id } });
  if (!row || row.authorId === actor.userId) throw denied();
  if (row.status === 'PUBLISHED' || row.layoutHash !== input.expectedLayoutHash) throw stale();
  const lines = layoutLines.parse(row.lines);
  if (layoutHash(lines) !== row.layoutHash || row.status !== 'VALIDATED' || validateLayout(lines).length || !presentationReady(lines))
    throw new UiError(400, 'gate.blocked', 'Only a validated layout supported by the statement renderer can be published.');
  return tx.statementLayout.update({ where: { id, revision: row.revision }, data: { status: 'PUBLISHED', revision: { increment: 1 },
    publisherId: actor.userId, publishedAt: new Date(), publishReason: input.reason } });
}

export async function layoutCommand(actor: Actor, clientId: string, body: unknown, layoutVersionId?: string) {
  const parsed = layoutVersionId ? publish.safeParse(body) : save.safeParse(body);
  if (!parsed.success) throw invalid();
  const input = parsed.data;
  if ('draft' in input && input.draft.clientId !== clientId) throw invalid();
  const action = 'draft' in input ? 'SAVE' : 'PUBLISH';
  const { firmId, userId: actorId, generation: actorEpoch } = actor;
  const scope = { firmId, clientId };
  const identity = { ...scope, actorId, requestId: input.requestId };
  const inputJson = 'draft' in input ? layoutSaveJson(input) : JSON.stringify({ action, clientId, layoutVersionId, input });
  if (inputJson.length > layoutInputLimit) throw invalid();
  const requestHash = createHash('sha256').update(JSON.stringify({ ...identity, actorEpoch, inputJson })).digest('hex');
  async function authorize(tx: Tx) {
    const access = await permissions(tx, actor, clientId);
    if (!(action === 'SAVE' ? access.canCreate : access.canPublish)) throw denied();
  }
  await authorize(db);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "firmId" = ${firmId}::uuid AND "userId" = ${actorId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "firmId" = ${firmId}::uuid AND "userId" = ${actorId}::uuid AND "revokedAt" IS NULL FOR SHARE`;
    await authorize(tx);
    const prior = await tx.statementLayoutReceipt.findFirst({ where: identity });
    if (prior) {
      const value = receiptView(prior, actor);
      if (prior.requestHash !== requestHash || prior.inputJson !== inputJson) throw new UiError(409, 'idempotency.conflict');
      return { value };
    }
    const row = 'draft' in input ? await saveDraft(tx, scope, actor, input) : await publishDraft(tx, scope, actor, layoutVersionId!, input);
    const errors = validateLayout(layoutLines.parse(row.lines));
    const resultJson = JSON.stringify({
      layout: { layoutVersionId: row.id, status: row.status, lineCount: row.lineCount, layoutHash: row.layoutHash, revision: row.versionNumber },
      validation: { layoutVersionId: row.id, isValid: !errors.length, layoutHashDirectory: row.layoutHash, errors },
    });
    if (resultJson.length > 1000000) throw invalid();
    const receipt = await tx.statementLayoutReceipt.create({ data: { ...identity, actorEpoch, requestHash, id: randomUUID(), action,
      layoutVersionId: row.id, revision: row.revision, expectedLayoutHash: input.expectedLayoutHash, resultLayoutHash: row.layoutHash,
      resultStatus: row.status, resultVersionNumber: row.versionNumber, inputJson, resultJson, createdAt: new Date() } });
    await authorize(tx);
    return { value: receiptView(receipt, actor) };
  }, { timeout: 15000 });
}
