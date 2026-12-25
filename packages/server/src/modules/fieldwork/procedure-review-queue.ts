import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { readableUiScope } from '../../platform/ui-scope.js';

const pageSize = 25;
const query = z.strictObject({ page: z.string().regex(/^[1-9]\d{0,5}$/).default('1') });
type Row = { engagementId: string; engagementName: string; clientName: string; procedureCode: string; title: string; revision: number; submittedBy: string | null; submittedAt: Date };

/** Submitted working papers that this person may review now, oldest first, over all their engagements. The paper checks the right again. */
export async function procedureReviewQueue(tx: Prisma.TransactionClient, actor: StaffSessionActor, input: unknown) {
  if (!actor.staff) throw new UiError(403, 'scope.denied');
  const parsed = query.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const page = Number(parsed.data.page);
  await requireStaffSession(tx, actor);
  const scope = await readableUiScope(actor, 'LIFECYCLE_COMMAND', new Date(), undefined, tx);
  const engagements = (scope?.engagements ?? []).filter(row => ['REVIEWER', 'APPROVER'].includes(row.membershipRole)).map(row => row.id);
  if (!engagements.length) return { page, pageSize, totalCount: 0, items: [] };
  const waiting = Prisma.sql`
    FROM "AuditWorkprogramProcedure" p
    JOIN "Engagement" e ON e.id = p."engagementId" AND e."firmId" = p."firmId"
    JOIN "Client" c ON c.id = p."clientId"
    JOIN LATERAL (SELECT * FROM "AuditWorkprogramProcedureEvent" x WHERE x."procedureId" = p.id ORDER BY x.revision DESC LIMIT 1) latest ON true
    LEFT JOIN "User" u ON u.id = latest."actorUserId"
    WHERE p."firmId" = ${actor.firmId}::uuid AND p."engagementId" = ANY(${engagements}::uuid[])
      AND p."adoptionId" = (SELECT a.id FROM "AuditWorkprogramAdoption" a WHERE a."engagementId" = p."engagementId" ORDER BY a.version DESC LIMIT 1)
      AND latest.status = 'SUBMITTED' AND latest."actorUserId" <> ${actor.userId}::uuid
      AND CASE e.state::text WHEN 'PORTAL_ACTIVE_PLANNING' THEN p."duePhase" = 'PLANNING_APPROVAL'
        WHEN 'DELIVERABLE_RELEASE' THEN p."duePhase" = 'POST_SIGNING_BEFORE_RELEASE'
        ELSE e.state::text IN ('FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL') AND p."duePhase" <> 'POST_SIGNING_BEFORE_RELEASE' END`;
  const [total] = await tx.$queryRaw<[{ count: number }]>`SELECT count(*)::int AS count ${waiting}`;
  const rows = await tx.$queryRaw<Row[]>`
    SELECT e.id AS "engagementId", e.name AS "engagementName", coalesce(c."commercialName", c.name) AS "clientName", p."procedureCode", p.title, latest.revision,
      u."displayName" AS "submittedBy", latest."occurredAt" AS "submittedAt" ${waiting}
    ORDER BY latest."occurredAt", p.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  return { page, pageSize, totalCount: total.count, items: rows.map(row => ({ ...row, submittedBy: row.submittedBy ?? 'Staff member', submittedAt: row.submittedAt.toISOString() })) };
}
