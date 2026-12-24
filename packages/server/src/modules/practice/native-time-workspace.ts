import { archiveContentCutoffs, projectedArchiveContentState } from '../governance/public.js';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied } from './billing.js';
import { holdsEngagementAuthority } from './engagement-authority.js';
import { covers, workAuthority } from './native-work-authority.js';
import type { NativeTimeQuery } from './native-time-input.js';

type Tx = Prisma.TransactionClient;
type TimeRow = {
  id: string; workDate: string; taskId: string; taskTitle: string; userId: string; durationMinutes: number; startMinute: number;
  activity: string; narrative: string; phase: string; mappingVersionId: string | null; fsliCode: string | null;
  status: string; lastReturnReason: string | null; createdAt: string; revision: string;
  hasChanges: boolean; clientId: string; engagementId: string; supersedesId: string | null; correctionReason: string | null;
};
const MAX_OPTIONS = 5000;
const unavailable = () => new UiError(409, 'time.scope-unsupported',
  'The whole authorized time scope cannot be verified. No partial history was returned.');

/** Both independent keysets are exclusive, and PostgreSQL receives the original
 * timestamp token. Date would erase microseconds and could skip another entry. */
async function rows(tx: Tx, actor: StaffSessionActor, q: NativeTimeQuery, taskIds: string[], approvals: boolean) {
  if (!taskIds.length) return [];
  const filter = approvals
    ? Prisma.sql`e."ownerUserId" <> ${actor.userId}::uuid AND c.status='SUBMITTED'`
    : Prisma.sql`e."ownerUserId" = ${actor.userId}::uuid`;
  const after = approvals && q.approvalAfterEntryId
    ? Prisma.sql`AND (c."workDate",e.id) > (${q.approvalAfterWorkDate}::date,${q.approvalAfterEntryId}::uuid)`
    : !approvals && q.entriesBeforeEntryId
      ? Prisma.sql`AND (c."workDate",e."createdAt",e.id) <
          (${q.entriesBeforeWorkDate}::date,${q.entriesBeforeCreatedAt}::timestamptz,${q.entriesBeforeEntryId}::uuid)`
      : Prisma.empty;
  const order = approvals
    ? Prisma.sql`c."workDate" ASC, e.id ASC`
    : Prisma.sql`c."workDate" DESC, e."createdAt" DESC, e.id DESC`;
  const records = await tx.$queryRaw<TimeRow[]>`
    SELECT e.id, e."clientId", e."engagementId", to_char(c."workDate", 'YYYY-MM-DD') AS "workDate", t.id AS "taskId",
      t.title AS "taskTitle", e."ownerUserId" AS "userId", c."durationMinutes", c."startMinute", c.activity,
      c.narrative, e.phase, e."mappingVersionId", e."fsliCode", c.status, c.revision::text AS revision,
      c."supersedesEntryId" AS "supersedesId", c."correctionReason",
      EXISTS (SELECT 1 FROM "NativePracticeTimeChangeReceipt" r
        WHERE (r."firmId",r."clientId",r."engagementId")=(e."firmId",e."clientId",e."engagementId")
          AND (r."sourceEntryId"=e.id OR r."resultEntryId"=e.id)) AS "hasChanges",
      (SELECT r.reason FROM "NativePracticeTimeEvent" r
        WHERE r."firmId"=e."firmId" AND r."entryId"=e.id AND r.action='RETURNED'
        ORDER BY r.sequence DESC LIMIT 1) AS "lastReturnReason",
      to_char(e."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
    FROM "NativePracticeTimeEntry" e
    JOIN "WorkTask" t ON (t."firmId",t."clientId",t."engagementId",t.id)
      = (e."firmId",e."clientId",e."engagementId",e."workTaskId")
    JOIN "NativePracticeTimeCurrent" c ON (c."firmId",c."clientId",c."engagementId",c."entryId",c."ownerUserId")
      = (e."firmId",e."clientId",e."engagementId",e.id,e."ownerUserId")
    WHERE e."firmId"=${actor.firmId}::uuid AND e."workTaskId" IN (${Prisma.join(taskIds.map(id => Prisma.sql`${id}::uuid`))})
      AND ${filter} ${after}
    ORDER BY ${order}
    LIMIT ${(approvals ? q.approvalPageSize : q.entriesPageSize) + 1}`;
  // Only the actor's own records offer a change on this surface. An approval
  // queue item can only be decided; a superseded entry only exposes history.
  // Only a Partner makes time no-charge (R23-D07). Managers see the queue and can return an entry.
  const partner = new Map<string, boolean>();
  if (approvals) for (const { clientId, engagementId } of records) if (!partner.has(engagementId))
    partner.set(engagementId, await holdsEngagementAuthority(tx, actor, { clientId, engagementId }, ['APPROVER'], 'REVIEW_RESOLVE'));
  return records.map(({ clientId: _client, engagementId, ...row }) => ({ ...row, canApprove: partner.get(engagementId) ?? false, billableClassification: 'NON_BILLABLE',
    canEdit: !approvals && ['DRAFT', 'RETURNED'].includes(row.status),
    canCorrect: !approvals && row.status === 'APPROVED' }));
}

export async function nativeTimeWorkspace(actor: StaffSessionActor, q: NativeTimeQuery) {
  const { stamp, workspace } = await db.$transaction(async tx => {
    const access = await workAuthority(tx, actor, new Date(), unavailable);
    if (!access) throw denied();
    const firmId = actor.firmId;
    const visible = await tx.engagement.findMany({ where: { firmId, id: { in: access.work.map(e => e.engagementId) } },
      select: { id: true, clientId: true, name: true, state: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: MAX_OPTIONS + 1 });
    if (!visible.length) throw denied();
    if (visible.length > MAX_OPTIONS) throw unavailable();
    const mapping = new Map(visible.map(e => [e.id, e.clientId]));
    const bindings = await tx.workflowTaskBinding.findMany({ where: { firmId, engagementId: { in: [...mapping.keys()] } },
      select: { engagementId: true, clientId: true, workTaskId: true, heldAt: true, assigneeUserIdSnapshot: true },
      take: MAX_OPTIONS + 1 });
    const timeOnly = await tx.nativePracticeTimeTask.findMany({ where: { firmId, engagementId: { in: [...mapping.keys()] } },
      select: { engagementId: true, clientId: true, workTaskId: true, createdByUserId: true }, take: MAX_OPTIONS + 1 });
    for (const { createdByUserId, ...scope } of timeOnly)
      bindings.push({ ...scope, assigneeUserIdSnapshot: createdByUserId, heldAt: null });
    if (bindings.length > MAX_OPTIONS || bindings.some(b => mapping.get(b.engagementId) !== b.clientId)) throw unavailable();
    const byId = new Map(bindings.map(b => [b.workTaskId, b]));
    const tasks = await tx.workTask.findMany({ where: { firmId, id: { in: [...byId.keys()] } },
      select: { id: true, clientId: true, engagementId: true, status: true, title: true, assigneeUserId: true,
        phase: true, mappingVersionId: true, fsliCode: true }, orderBy: [{ title: 'asc' }, { id: 'asc' }] });
    if (tasks.length !== bindings.length) throw unavailable();
    const reviewTasks: string[] = [];
    const openTasks = tasks.flatMap(task => {
      const b = byId.get(task.id);
      if (!b || task.engagementId !== b.engagementId || task.clientId !== b.clientId ||
          task.assigneeUserId !== b.assigneeUserIdSnapshot || !covers(access.work, b)) throw unavailable();
      const manager = covers(access.management, b);
      if (manager) reviewTasks.push(task.id);
      if (b.heldAt || !['OPEN', 'IN_PROGRESS'].includes(task.status) ||
          (!manager && task.assigneeUserId !== actor.userId)) return [];
      const { id, title, status, phase, mappingVersionId, fsliCode } = task;
      return [{ id, title, status, phase, mappingVersionId, fsliCode }];
    });
    const own = await rows(tx, actor, q, [...byId.keys()], false);
    const approvals = await rows(tx, actor, q, reviewTasks, true);
    const myEntries = own.slice(0, q.entriesPageSize);
    const awaitingApproval = approvals.slice(0, q.approvalPageSize);
    const last = myEntries.at(-1), review = awaitingApproval.at(-1);
    const moreEntries = own.length > myEntries.length, moreApprovals = approvals.length > awaitingApproval.length;
    // Keep history visible. Only the new task selector needs writable engagements.
    const now = new Date();
    const cutoffs = await archiveContentCutoffs(tx, firmId, visible);
    const writable = visible.filter(e => projectedArchiveContentState(e, now, cutoffs.get(e.id)) === 'WRITABLE');
    const workspace = {
      nativeNonbillableOnly: true, nativeEngagementTasks: true, nativeTimeChanges: true,
      firmWide: access.broad.firmWide,
      isApprover: visible.some(e => covers(access.management, { clientId: e.clientId, engagementId: e.id })),
      // No unsupported period or FSLI is selectable in this mode.
      periods: [], engagements: writable.map(e => ({ id: e.id, clientId: e.clientId, label: e.name,
        mappingVersionId: null, fsliCodes: [] })),
      openTasks, myEntries, awaitingApproval,
      approvalPage: { pageSize: q.approvalPageSize, hasMore: moreApprovals,
        nextCursor: moreApprovals && review ? { workDate: review.workDate, entryId: review.id } : null },
      entriesPage: { pageSize: q.entriesPageSize, hasMore: moreEntries,
        nextCursor: moreEntries && last ? { workDate: last.workDate, createdAt: last.createdAt, entryId: last.id } : null },
    };
    return { workspace, stamp: access.stamp };
  }, { isolationLevel: 'RepeatableRead', timeout: 20000 });
  const fresh = await db.$transaction(tx => workAuthority(tx, actor, new Date(), unavailable), { isolationLevel: 'RepeatableRead' });
  if (!fresh || stamp !== fresh.stamp || fresh.expiresAt <= Date.now()) throw denied();
  return workspace;
}
