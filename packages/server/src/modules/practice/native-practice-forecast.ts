import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { activeGrants } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { ENGAGEMENT_WORK_OPEN_STATES } from '../../platform/ui-scope.js';
import { projectPracticeEffort, type EffortRow } from './native-practice-effort.js';

const query = z.strictObject({ afterEngagementId: z.string()
  .regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i)
  .refine(id => id !== '00000000-0000-0000-0000-000000000000').optional() });
const denied = () => new UiError(403, 'scope.denied');
const pageSize = 25;

async function authorize(tx: Prisma.TransactionClient, actor: StaffSessionActor) {
  if (!actor.staff) throw denied();
  await requireStaffSession(tx, actor);
  if (!await tx.user.findFirst({ where: { id: actor.userId, role: 'APPROVER', active: true }, select: { id: true } }))
    throw denied();
  const grants = await activeGrants(tx, actor.userId, 'NATIVE_PRACTICE_FORECAST_READ', new Date());
  const firms = new Set(grants.filter(g => g.firmId && g.clientId === null && g.engagementId === null).map(g => g.firmId));
  if (firms.size !== 1 || !firms.has(actor.firmId)) throw denied();
}

export async function readPracticeForecast(actor: StaffSessionActor, input: unknown) {
  const parsed = query.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const after = parsed.data.afterEngagementId ?? null;
  const page = await db.$transaction(async tx => {
    await authorize(tx, actor);
    const asOfDateUtc = new Date().toISOString().slice(0,10);
    // Only activated native audits are included. A commercial prospect or an
    // archived record is not an active engagement. Never infer payroll cost
    // from a charge-out rate or an approved quote.
    const rows = await tx.$queryRaw<EffortRow[]>`
      WITH page AS MATERIALIZED (
        SELECT e."firmId",e."clientId",e.id AS "engagementId",
          coalesce(nullif(btrim(c."commercialName"),''),nullif(btrim(c."legalName"),''),c.name) ||
          ' · ' || e."serviceRoute" || ' ' || to_char(e."periodEnd",'YYYY-MM-DD') AS label
        FROM "Engagement" e
        JOIN "Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId")
        JOIN "EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(e."firmId",e."clientId",e.id)
        WHERE e."firmId"=${actor.firmId}::uuid AND c.status='ACTIVE' AND e."periodEnd" IS NOT NULL
          AND e."serviceRoute"='FinancialStatementAudit'
          AND e.state IN (${Prisma.join(ENGAGEMENT_WORK_OPEN_STATES)})
          AND (${after}::uuid IS NULL OR e.id>${after}::uuid)
        ORDER BY e.id LIMIT 26
      )
      SELECT p."engagementId",p.label,
        EXISTS(SELECT FROM "WorkTask" w WHERE (w."firmId",w."clientId",w."engagementId")=
          (p."firmId",p."clientId",p."engagementId") AND w.status <> 'CANCELLED') AS "hasPlan", effort.*
      FROM page p
      CROSS JOIN LATERAL (
        WITH approved AS MATERIALIZED (
          SELECT t."workTaskId", t.billable, h."ownerUserId", h."workDate", h."durationMinutes"
          FROM "NativePracticeTimeCurrent" h
          JOIN "NativePracticeTimeEntry" t ON (t."firmId",t."clientId",t."engagementId",t.id,t."ownerUserId")=
            (h."firmId",h."clientId",h."engagementId",h."entryId",h."ownerUserId")
          WHERE (h."firmId",h."clientId",h."engagementId")=(p."firmId",p."clientId",p."engagementId")
            AND h.status='APPROVED' AND h."workDate"<=${asOfDateUtc}::date
        ), summaries AS MATERIALIZED (
          SELECT sum("durationMinutes") AS minutes FROM approved
          GROUP BY "workDate","ownerUserId",billable ORDER BY "workDate","ownerUserId",billable LIMIT 2001
        ), by_task AS (
          SELECT "workTaskId",sum("durationMinutes") AS minutes FROM approved GROUP BY "workTaskId"
        ), tasks AS (
          SELECT w.id,b."plannedEffortMinutes" AS plan,b."assignedRole" AS role,
            coalesce(t.minutes,0)::text AS approved,
            EXISTS(
              SELECT FROM "Membership" m
              JOIN "User" u ON u.id=m."userId" AND u.active AND u.role=m.role
              JOIN "RoleGrant" g ON g."userId"=u.id AND g."firmId"=w."firmId"
              WHERE (m."firmId",m."clientId",m."engagementId",m."userId")=
                (w."firmId",w."clientId",w."engagementId",w."assigneeUserId")
                AND g.capability='ENGAGEMENT_READ' AND g."revokedAt" IS NULL AND g."grantedAt"<=CURRENT_TIMESTAMP
                AND (g."expiresAt" IS NULL OR g."expiresAt">CURRENT_TIMESTAMP)
                AND ((g."clientId" IS NULL AND g."engagementId" IS NULL) OR
                  (g."clientId"=w."clientId" AND (g."engagementId" IS NULL OR g."engagementId"=w."engagementId")))
            ) AS staffed
          FROM "WorkTask" w
          LEFT JOIN "WorkflowTaskBinding" b ON (b."firmId",b."clientId",b."engagementId",b."workTaskId")=
            (w."firmId",w."clientId",w."engagementId",w.id)
          LEFT JOIN by_task t ON t."workTaskId"=w.id
          WHERE (w."firmId",w."clientId",w."engagementId")=(p."firmId",p."clientId",p."engagementId")
            AND w.status IN ('OPEN','IN_PROGRESS')
          ORDER BY w.id LIMIT 501
        )
        SELECT (SELECT count(*)::int FROM summaries) AS "summaryCount",
          (SELECT coalesce(sum(minutes),0)::text FROM summaries) AS "actualMinutes",
          coalesce((SELECT jsonb_agg(to_jsonb(t) - 'id' ORDER BY t.id) FROM tasks t),'[]'::jsonb) AS tasks
      ) effort
      ORDER BY p."engagementId"`;
    const hasMore = rows.length > pageSize;
    const items = rows.slice(0,pageSize).map(projectPracticeEffort);
    return { nativeEffortOnly: true, asOfDateUtc, pageSize, hasMore, nextEngagementId: hasMore ? items[pageSize-1].engagementId : null, items };
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 });
  await db.$transaction(tx => authorize(tx, actor), { isolationLevel: 'RepeatableRead' });
  return page;
}
