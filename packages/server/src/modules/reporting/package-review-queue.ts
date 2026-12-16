import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { grantCoversScope, roleCapabilityAllowed } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { packageReviewContext } from './cash-review.js';
import { stages } from './package-decisions.js';
import { BUILD_PACKAGE } from './package-request.js';
import { requiredPackageChecks } from './package-validation.js';

const denied = () => new UiError(403, 'scope.denied');
const cursor = z.strictObject({
  afterCreatedAt: z.iso.datetime({ offset: true }).refine(v => !v.startsWith('0000') && !/\.\d{7}/.test(v) &&
    /(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(v)).optional(),
  afterId: z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000').optional(),
}).refine(v => !!v.afterCreatedAt === !!v.afterId);

async function reviewScope(actor: Actor) {
  if (!actor.staff) throw denied();
  const { userId, firmId } = actor;
  const at = new Date();
  const [members, grants] = await Promise.all([
    db.membership.findMany({ where: { firmId, userId, user: { active: true } },
      select: { role: true, engagementId: true, clientId: true, user: { select: { role: true } },
        engagement: { select: { serviceRoute: true, client: { select: { name: true } } } } } }),
    db.roleGrant.findMany({ where: { firmId, userId, capability: { in: ['ENGAGEMENT_READ', 'ADJUSTMENT_POST'] },
      grantedAt: { lte: at }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
      select: { capability: true, firmId: true, clientId: true, engagementId: true } }),
  ]);
  const visible = new Map<string, { clientId: string; clientName: string; engagementService: string; partner: boolean }>();
  for (const m of members) {
    const { engagementId, clientId } = m;
    const covers = grants.filter(g => grantCoversScope(g, { firmId, clientId, engagementId }));
    if (!roleCapabilityAllowed(m.role, 'ADJUSTMENT_POST', m.user.role) ||
        !covers.some(g => g.capability === 'ENGAGEMENT_READ') || !covers.some(g => g.capability === 'ADJUSTMENT_POST')) continue;
    visible.set(engagementId, { clientId, clientName: m.engagement.client.name, engagementService: m.engagement.serviceRoute ?? 'Service unavailable',
      partner: m.role === 'APPROVER' && covers.some(g => g.capability === 'ADJUSTMENT_POST' && g.engagementId === engagementId) });
  }
  if (!visible.size) throw denied();
  return visible;
}

type Candidate = { packageId: string; engagementId: string; clientId: string; createdAt: string; framework: string;
  periodStart: string; periodEnd: string; currency: string; packageHash: string; approved: boolean };
type Decision = { packageId: string; stage: string; decision: string; sequence: number };

export function reviewProgress(chain: Decision[], partner: boolean) {
  let predecessor = 0;
  const status = stages.map(stage => {
    const latest = chain.find(d => d.stage === stage);
    if (latest?.decision === 'APPROVED' && latest.sequence > predecessor) {
      predecessor = latest.sequence;
      return 'APPROVED';
    }
    predecessor = Infinity;
    return latest && latest.decision !== 'APPROVED' ? latest.decision : 'PENDING';
  });
  const next = stages[status.findIndex(s => s !== 'APPROVED')];
  return { managementDecision: status[0], accountingDecision: status[1], partnerDecision: status[2],
    nextAction: next === stages[2] && !partner ? 'PARTNER_APPROVAL_REQUIRED' : next ?? 'COMPLETE' };
}

export async function reviewPage(actor: Actor, query: unknown) {
  const parsed = cursor.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Invalid review queue cursor.');
  const { afterCreatedAt, afterId } = parsed.data;
  const authorized = await reviewScope(actor);
  // Keep the PostgreSQL microseconds in both directions. A JS Date would skip siblings within the same millisecond.
  const boundary = afterId ? Prisma.sql`AND (p."createdAt",p.id) < (${afterCreatedAt}::timestamptz,${afterId}::uuid)` : Prisma.empty;
  const scope = Prisma.join([...authorized].map(([id, m]) => Prisma.sql`(${m.clientId}::uuid,${id}::uuid)`));
  const checks = JSON.stringify(requiredPackageChecks.map(code => ({ code, passed: true })));
  const rows = await db.$queryRaw<Candidate[]>`
    SELECT p.id AS "packageId", b."engagementId", b."clientId", p.currency, p."calculationHash" AS "packageHash",
      b.request->>'framework' AS framework, b.request->>'periodStart' AS "periodStart", b.request->>'periodEnd' AS "periodEnd",
      to_char(p."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
      (SELECT r.decision = 'APPROVED' FROM "PackageCashReview" r WHERE r."packageId" = p.id ORDER BY r.sequence DESC LIMIT 1) IS TRUE AS approved
    FROM "FinancialPackage" p JOIN "FinancialPackageBuild" b ON b."operationId" = p."operationId"
    JOIN background_operations o ON o.id = b."operationId" AND o.type = ${BUILD_PACKAGE} AND o.state = 'COMPLETED'
    WHERE b."firmId" = ${actor.firmId}::uuid AND (b."clientId", b."engagementId") IN (${scope})
      AND p."supplementaryHash" IS NOT NULL AND p.validations @> ${checks}::jsonb
      AND (SELECT count(*) FROM jsonb_array_elements(p.validations) v WHERE v->>'code' IN (${Prisma.join(requiredPackageChecks)})) = ${requiredPackageChecks.length}
      ${boundary} ORDER BY p."createdAt" DESC, p.id DESC LIMIT 101`;
  const more = rows.length > 100;
  const window = rows.slice(0, 100);
  const pending = window.filter(row => row.approved);
  // Only the latest decision per stage in the latest management composition can affect this page.
  const decisions = pending.length ? await db.$queryRaw<Decision[]>`
    WITH management AS (
      SELECT DISTINCT ON ("packageId") "packageId", "compositionId" FROM "PackageDecision"
      WHERE "packageId" IN (${Prisma.join(pending.map(p => Prisma.sql`${p.packageId}::uuid`))}) AND stage = 'MANAGEMENT_APPROVAL'
      ORDER BY "packageId", sequence DESC)
    SELECT DISTINCT ON (d."packageId",d.stage) d."packageId",d.stage,d.decision,d.sequence
    FROM management m JOIN "PackageDecision" d ON d."packageId" = m."packageId"
      AND d."compositionId" IS NOT DISTINCT FROM m."compositionId"
    WHERE m."compositionId" IS NOT NULL OR NOT EXISTS (SELECT FROM "StatementComposition" c
      JOIN "StatementPin" p ON p.id = c."pinId" WHERE p."packageId" = m."packageId")
    ORDER BY d."packageId", d.stage, d.sequence DESC` : [];
  const eligible: Candidate[] = [];
  for (const row of pending) {
    const { view } = await packageReviewContext(actor, row.packageId);
    if (view.approved) eligible.push(row);
  }
  const current = await reviewScope(actor);
  const last = window.at(-1);
  if (more && last && current.get(last.engagementId)?.clientId !== last.clientId) throw denied();
  const items = eligible.flatMap(row => {
    const m = current.get(row.engagementId);
    if (!m || m.clientId !== row.clientId) return [];
    const { packageId, framework, periodStart, periodEnd, currency, packageHash, clientId, engagementId } = row;
    const progress = reviewProgress(decisions.filter(d => d.packageId === packageId), m.partner);
    return progress.nextAction === 'COMPLETE' ? [] : [{ packageId, framework, periodStart, periodEnd, currency, packageHash,
      ...progress, clientId, engagementId, clientName: m.clientName, engagementService: m.engagementService }];
  });
  return { items, nextCursor: more && last ? { createdAt: last.createdAt, id: last.packageId } : null };
}

export async function reviewQueue(actor: Actor) {
  const { items } = await reviewPage(actor, {});
  return items.map(({ packageId, framework, periodStart, periodEnd, currency, packageHash, managementDecision,
    accountingDecision, partnerDecision, nextAction }) => ({ packageId, framework, periodStart, periodEnd, currency,
    packageHash, managementDecision, accountingDecision, partnerDecision, nextAction }));
}
