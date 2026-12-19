import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { bookkeepingSeat, currentBookkeepingDecision, nativeBookkeepingEnabled, profileSetup } from './native-bookkeeping.js';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import { hasCapability } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied } from './period-journal.js';

type Tx = Prisma.TransactionClient;
const invalid = () => new UiError(400, 'request.invalid');
const field = (max: number) => z.string().max(max).refine(v => !v.includes('\0')).transform(v => v.trim());
const profileInput = z.strictObject({
  profileId: z.uuid().toLowerCase().nullable(), revision: z.string().regex(/^(0|[1-9]\d{0,18})$/),
  acceptanceDecisionId: z.uuid().toLowerCase().optional(),
  reviewed: z.literal(true), jurisdiction: field(100).pipe(z.string().min(1)),
  currency: z.string().regex(/^[a-zA-Z]{3}$/).toUpperCase(),
  fiscalMonth: z.int().min(1).max(12), fiscalDay: z.int().min(1).max(31),
  sourceSystem: field(100).pipe(z.string().min(1)), sourceIdentifier: field(200),
  sourceMode: z.enum(['EXTERNAL_SOURCE', 'NATIVE_BOOKKEEPING']), reason: field(2000).nullish(),
}).refine(v => (v.profileId === null) === (v.revision === '0') &&
  v.fiscalDay <= new Date(Date.UTC(2001, v.fiscalMonth, 0)).getUTCDate());

async function scope(tx: Tx, actor: Actor, clientId?: string) {
  if (!actor.staff) throw denied();
  const now = new Date();
  const visible = await readableUiScope(actor, 'FIELDWORK_WRITE', now, clientId, tx);
  const grants = await tx.roleGrant.findMany({ where: { firmId: actor.firmId, userId: actor.userId,
    capability: 'FIELDWORK_WRITE', engagementId: null, revokedAt: null, grantedAt: { lte: now },
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { clientId: true } });
  const covered = new Set(grants.map(g => g.clientId));
  const ids = new Set(visible?.engagements.map(e => e.clientId).filter(id => covered.has(null) || covered.has(id)));
  if (!ids.size) throw denied();
  return [...ids].sort();
}

const query = z.strictObject({ search: field(100).optional(), page: z.string().regex(/^\d{1,5}$/).optional(),
  pageSize: z.string().regex(/^\d{1,3}$/).optional() });
export async function accountingClients(actor: Actor, raw: unknown) {
  const parsed = query.safeParse(raw);
  if (!parsed.success) throw invalid();
  const page = Number(parsed.data.page ?? 0), pageSize = Number(parsed.data.pageSize ?? 25);
  if (page > 10000 || !pageSize || pageSize > 100) throw invalid();
  const ids = await scope(db, actor);
  const filter = Prisma.sql`c."firmId" = ${actor.firmId}::uuid AND c.id = ANY(${ids}::uuid[])
    AND strpos(lower(coalesce(c."legalName",c.name)), lower(${parsed.data.search ?? ''})) > 0`;
  const [count, items] = await db.$transaction([
    db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM "Client" c WHERE ${filter}`,
    db.$queryRaw<{ id: string; name: string; profileConfigured: boolean }[]>`
      SELECT c.id, coalesce(c."legalName",c.name) AS name, EXISTS (
        SELECT FROM "AccountingProfileRevision" p WHERE p."firmId" = c."firmId" AND p."clientId" = c.id
      ) AS "profileConfigured" FROM "Client" c WHERE ${filter}
      ORDER BY 2, c.id LIMIT ${pageSize} OFFSET ${page * pageSize}`,
  ], { isolationLevel: 'RepeatableRead' });
  if ((await scope(db, actor)).join() !== ids.join()) throw denied();
  return { items, total: count[0]!.total, page, pageSize };
}

export async function accountingClient(actor: Actor, clientId: string) {
  await scope(db, actor, clientId);
  const where = { firmId: actor.firmId, clientId };
  const result = await db.$transaction(async tx => {
    const client = await tx.client.findFirst({ where: { firmId: actor.firmId, id: clientId }, select: { legalName: true, name: true } });
    if (!client) throw denied();
    const p = await tx.accountingProfileRevision.findFirst({ where, orderBy: { revision: 'desc' } });
    const periods = await tx.clientReportingPeriod.findMany({ where, orderBy: [{ endDate: 'desc' }, { id: 'asc' }], take: 101 });
    const books = await tx.clientReportingBook.findMany({ where: { ...where, periodId: { in: periods.slice(0, 100).map(r => r.id) } },
      orderBy: [{ periodId: 'asc' }, { code: 'asc' }, { id: 'asc' }], take: 501 });
    // Opening bridges for the displayed periods: residual/status and the retained review chain.
    const displayed = periods.slice(0, 100).map(r => r.id);
    const bridges = await tx.clientPeriodRollforwardReceipt.findMany({
      where: { ...where, successorPeriodId: { in: displayed } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 101,
      include: { bridgeReviews: { orderBy: [{ reviewedAt: 'asc' }, { id: 'asc' }] } } });
    const priorIds = [...new Set(bridges.map(b => b.priorPeriodId))];
    const priorRows = await tx.clientReportingPeriod.findMany({ where: { ...where, id: { in: priorIds } },
      select: { id: true, revision: true } });
    const priorRevision = new Map(priorRows.map(row => [row.id, row.revision]));
    const restatements = await tx.clientPeriodRestatement.findMany({ where: { ...where, periodId: { in: priorIds }, approval: { isNot: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select: { periodId: true, originalPackageId: true } });
    const restated = new Map(restatements.map(row => [row.periodId, row.originalPackageId]));
    const at = new Date();
    const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', at, clientId, tx);
    let canReviewOpening = false;
    for (const engagement of readable?.engagements ?? []) {
      const engScope = { firmId: actor.firmId, clientId, engagementId: engagement.id };
      if (await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', engScope, at) ||
          await hasCapability(tx, actor.userId, 'REVIEW_RESOLVE', engScope, at) ||
          await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', engScope, at)) { canReviewOpening = true; break; }
    }
    const openingBridges = bridges.slice(0, 100).map(b => {
      const reviews = b.bridgeReviews;
      const first = reviews[0], latest = reviews[reviews.length - 1];
      const revision = priorRevision.get(b.priorPeriodId);
      const restatedSource = restated.get(b.priorPeriodId) === b.sourcePackageId;
      const current = !!latest && revision !== undefined && latest.priorRevision === revision &&
        latest.sourceHash === b.sourceHash && !restatedSource;
      const independent = b.actorUserId !== actor.userId;
      const reconciled = b.status === 'RECONCILED';
      const canReview = canReviewOpening && independent && reconciled && !current;
      const reviewBlocker = current ? null
        : !reconciled ? 'An unexplained opening balance residual must be reconciled before the bridge can be approved.'
        : restatedSource ? 'The prior closing was restated; review the bridge against the restated closing basis.'
        : revision !== undefined && revision !== b.priorRevision ? 'The prior closing revision changed.'
        : !independent ? 'Opening bridge approval must be performed by an independent reviewer.'
        : !canReviewOpening ? 'Independent accounting review authority is required.' : null;
      return { id: b.id, periodId: b.successorPeriodId, priorPeriodId: b.priorPeriodId,
        sourcePackageId: b.sourcePackageId, sourceHash: b.sourceHash,
        priorClosing: b.priorClosing.toFixed(6), currentOpening: b.currentOpening.toFixed(6), residual: b.residual.toFixed(6),
        status: b.status, evidence: b.evidence, approvedBy: first?.reviewerUserId ?? null,
        approvedAt: first?.reviewedAt.toISOString() ?? null, priorRevision: b.priorRevision.toString(),
        current, canReview, reviewBlocker,
        currentReviewId: current ? latest!.id : null, currentReviewerId: current ? latest!.reviewerUserId : null,
        currentReviewedAt: current ? latest!.reviewedAt.toISOString() : null };
    });
    return { clientId, name: client.legalName ?? client.name, nativeBookkeepingSetup: await profileSetup(tx, actor, clientId),
      profile: p && { id: p.profileId, revision: String(p.revision), jurisdiction: p.jurisdiction, currency: p.currency,
        fiscalMonth: p.fiscalMonth, fiscalDay: p.fiscalDay, sourceMode: p.sourceMode, sourceSystem: p.sourceSystem,
        sourceIdentifier: p.sourceIdentifier, status: 'DRAFT' },
      periods: periods.slice(0, 100).map(r => ({ id: r.id, code: r.periodCode, revision: String(r.revision),
        start: r.startDate.toISOString().slice(0, 10), end: r.endDate.toISOString().slice(0, 10),
        currency: r.currency, basis: r.basis, status: r.status })), hasMorePeriods: periods.length > 100,
      books: books.slice(0, 500).map(b => ({ id: b.id, periodId: b.periodId, revision: String(b.revision), code: b.code,
        basis: b.basis, inclusionRule: b.inclusionRule, currency: b.currency, status: b.status })), hasMoreBooks: books.length > 500,
      // Amendments are still not supported in the target; opening bridges now come from the retained receipts.
      amendments: [], hasMoreAmendments: false, openingBridges, canReviewOpening };
  }, { isolationLevel: 'RepeatableRead' });
  await scope(db, actor, clientId);
  if (!isDeepStrictEqual(result.nativeBookkeepingSetup, await profileSetup(db, actor, clientId)))
    throw new UiError(409, 'revision.stale');
  await requireStaffSession(db, actor);
  return result;
}

export async function saveAccountingProfile(actor: Actor, clientId: string, body: unknown) {
  const parsed = profileInput.safeParse(body);
  if (!parsed.success) throw invalid();
  const v = parsed.data;
  const native = v.sourceMode === 'NATIVE_BOOKKEEPING';
  if (native !== !!v.acceptanceDecisionId) throw invalid();
  if (native && !nativeBookkeepingEnabled()) throw new UiError(400, 'gate.blocked', 'Native profile setup is not enabled.');
  const where = { firmId: actor.firmId, clientId };
  await scope(db, actor, clientId);
  return db.$transaction(async tx => {
    const locked = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Client"
      WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!locked.length || locked[0]!.status === 'ARCHIVED') throw denied();
    await lockStaffSession(tx, actor);
    await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId" = ${actor.userId}::uuid
      AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId" = ${actor.userId}::uuid
      AND "firmId" = ${actor.firmId}::uuid AND capability IN ('FIELDWORK_WRITE','NATIVE_BOOKKEEPING_PROFILE') AND "engagementId" IS NULL FOR SHARE`;
    await scope(tx, actor, clientId);
    const previous = await tx.accountingProfileRevision.findFirst({ where, orderBy: { revision: 'desc' } });
    if (!v.profileId && previous) throw new UiError(400, 'idempotency.conflict');
    if (v.profileId && previous?.profileId !== v.profileId) throw denied();
    if (previous && String(previous.revision) !== v.revision) throw new UiError(400, 'revision.stale');
    if (previous?.sourceMode === 'NATIVE_BOOKKEEPING' || (previous && native))
      throw new UiError(400, 'gate.blocked', 'Source conversion needs a reviewed cutover.');
    let nativeAuthorityEngagementId: string | null = null;
    if (native) {
      nativeAuthorityEngagementId = await bookkeepingSeat(tx, actor, clientId, 'NATIVE_BOOKKEEPING_PROFILE');
      if (!nativeAuthorityEngagementId) throw denied();
      const accepted = await currentBookkeepingDecision(tx, actor.firmId, clientId);
      if (!accepted || await tx.clientReportingPeriod.count({ where }))
        throw new UiError(400, 'gate.blocked', 'A new native profile needs current client-wide bookkeeping acceptance and no existing reporting periods.');
      if (accepted !== v.acceptanceDecisionId) throw new UiError(400, 'revision.stale');
    }
    if (previous) {
      const basis = previous.currency !== v.currency || previous.jurisdiction !== v.jurisdiction ||
        previous.fiscalMonth !== v.fiscalMonth || previous.fiscalDay !== v.fiscalDay;
      if (basis && !v.reason) throw new UiError(400, 'mapping.invalid');
      if ((basis || previous.sourceSystem !== v.sourceSystem || previous.sourceIdentifier !== v.sourceIdentifier ||
          previous.sourceMode !== v.sourceMode) && await tx.clientReportingPeriod.count({ where }))
        throw new UiError(400, 'gate.blocked', 'Changing an established book requires a reviewed cutover.');
    }
    const profileId = previous?.profileId ?? randomUUID(), revision = (previous?.revision ?? 0n) + 1n;
    await tx.accountingProfileRevision.create({ data: { ...where, profileId, revision, actorId: actor.userId,
      ...(native ? { nativeAcceptanceDecisionId: v.acceptanceDecisionId!, nativeAuthorityEngagementId,
        nativeActorEpoch: BigInt(actor.generation) } : {}),
      jurisdiction: v.jurisdiction, currency: v.currency, fiscalMonth: v.fiscalMonth, fiscalDay: v.fiscalDay,
      sourceSystem: v.sourceSystem, sourceIdentifier: v.sourceIdentifier, sourceMode: v.sourceMode, reason: v.reason || null } });
    await tx.securityEvent.create({ data: { actorId: actor.userId, action: previous ? 'accounting.profile.revised' : 'accounting.profile.created',
      detail: { ...where, profileId, revision: String(revision) } } });
    await requireStaffSession(tx, actor);
    await scope(tx, actor, clientId);
    if (native && (nativeAuthorityEngagementId !== await bookkeepingSeat(tx, actor, clientId, 'NATIVE_BOOKKEEPING_PROFILE') ||
        v.acceptanceDecisionId !== await currentBookkeepingDecision(tx, actor.firmId, clientId))) throw denied();
    return previous ? { revision: String(revision) } : { id: profileId };
  });
}
