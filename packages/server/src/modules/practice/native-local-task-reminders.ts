import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { currentAdministrator } from '../microsoft365/tenant-administration.js';
import { workflowExperienceConfigurable } from './workflow-templates.js';
import { workflowReminderRuleDigest } from './workflow-reminder-rules.js';

type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'firmId'|'userId'|'sessionId'|'generation'>;
type Row = Record<string, unknown>;
type Input = { requestId: string; taskId: string; expectedRequestHash?: string };

const flag = { nativeLocalTaskRemindersOnly: true } as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = /^[0-9a-f]{64}$/;
const nowUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const nil = '00000000-0000-0000-0000-000000000000';
export const nativeTaskReminderEnabled = () => process.env.WORKFLOW_EXPERIENCE_ENABLED === 'true' &&
  process.env.NATIVE_LOCAL_TASK_REMINDERS_ENABLED === 'true';
const unavailable = () => new UiError(404, 'not.found');
const denied = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'request.invalid');
const blocked = () => new UiError(409, 'gate.blocked');

export function nativeReminderId(v: unknown): string {
  if (typeof v !== 'string' || !uuid.test(v) || v === nil) throw invalid();
  return v.toLowerCase();
}
function nativeHash(v: unknown): string {
  if (typeof v !== 'string' || !hash.test(v)) throw invalid();
  return v;
}
export function nativeReminderInput(raw: unknown, execute: boolean): Input {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const r = raw as Row;
  const allow = execute ? ['requestId','taskId','reviewed','expectedRequestHash'] : ['requestId','taskId'];
  if (Object.keys(r).length !== allow.length || Object.keys(r).some(k => !allow.includes(k))) throw invalid();
  const taskId = nativeReminderId(r.taskId), requestId = nativeReminderId(r.requestId);
  if (!execute) return { taskId, requestId };
  if (r.reviewed !== true) throw invalid();
  return { taskId, requestId, expectedRequestHash: nativeHash(r.expectedRequestHash) };
}

function databaseFailure(error: unknown): never {
  // The PostgreSQL adapter retains SQLSTATE inside driverAdapterError on Prisma 7.
  // Classify only known codes; never return raw adapter/statement details.
  const e = error as {code?: string; meta?: {code?: string; driverAdapterError?: {cause?: {originalCode?: string}}}};
  const state = e?.meta?.driverAdapterError?.cause?.originalCode ?? e?.meta?.code ?? e?.code;
  if (state === '42501') throw denied();
  if (state === '23514') throw blocked();
  if (state === '40001' || state === 'P2034') throw new UiError(409,'revision.stale');
  if (state === '23505' || state === 'P2002') throw new UiError(409,'idempotency.conflict');
  throw error;
}

async function compatibleRule(actor: Actor, ruleId: string, tx: Tx | typeof db = db) {
  const head = await tx.workflowReminderRule.findFirst({ where: { firmId: actor.firmId, id: ruleId } });
  if (!head) throw denied();
  if (!head.currentPublishedRevisionId || head.suspendedAt !== null) return null;
  const v = await tx.workflowReminderRuleRevision.findFirst({ where: { firmId: actor.firmId, ruleId, id: head.currentPublishedRevisionId } });
  if (!v || v.status !== 'PUBLISHED' || v.sourceKind !== 'TASK_DUE' || v.recipientKind !== 'RESPONSIBLE_STAFF' ||
      v.timeZoneId !== 'UTC' || v.repeatEveryDays !== 0 || v.maxScheduledWindowCount !== null ||
      v.publishedByUserId !== actor.userId || v.publishedSessionGeneration !== actor.generation ||
      !v.reviewedByUserId || v.reviewedByUserId === v.createdByUserId || v.reviewedByUserId === v.lastEditedByUserId ||
      v.effectiveFromUtc.getTime() > Date.now()) return null;
  const digest = workflowReminderRuleDigest({
    name:v.name,sourceKind:v.sourceKind,recipientKind:v.recipientKind, offsetDays:v.offsetDays, repeatEveryDays:v.repeatEveryDays,
    maxScheduledWindowCount:null,timeZoneId:v.timeZoneId,quietHoursStart:v.quietHoursStart,quietHoursEnd:v.quietHoursEnd,effectiveFromUtc:v.effectiveFromUtc,
  });
  if (digest !== v.contentDigest) return null;
  return v;
}
const authorizedConfig = (actor: Actor) => workflowExperienceConfigurable(actor);
async function requireConfig(actor: Actor, allowAdmin = false) {
  if (!nativeTaskReminderEnabled()) throw unavailable();
  if (await authorizedConfig(actor)) return;
  if (allowAdmin && await currentAdministrator(actor)) return;
  throw denied();
}
const initial = (x: Row) => ({ ...flag, operationId:x.id, ruleId:x.ruleId, taskId:x.taskId, requestId:x.requestId,
  requestHash:x.requestHash,ruleRevisionId:x.ruleRevisionId,dueDate:x.dueDate,recipientUserId:x.recipientUserId,
  engagementId:x.engagementId,actorUserId:x.actorUserId,actorEpoch:String(x.actorEpoch),state:'QUEUED' as const });
const preview = (x: Row) => ({ ...flag, ruleId:x.ruleId,taskId:x.taskId,requestId:x.requestId,requestHash:x.requestHash,
  ruleRevisionId:x.ruleRevisionId,dueDate:x.dueDate,recipientUserId:x.recipientUserId,engagementId:x.engagementId,canProceed:true });

export async function nativeTaskReminderState(actor: Actor, ruleId: string) {
  await requireConfig(actor,true);
  const v = await compatibleRule(actor,ruleId);
  await requireConfig(actor,true);
  return { ...flag, ruleId, canRunNativePulse: v !== null && await authorizedConfig(actor) };
}

export async function nativeTaskReminderPulse(actor: Actor, ruleId: string, input: Input, execute: boolean) {
  await requireConfig(actor);
  try {
    return await db.$transaction(async tx => {
      const ep = BigInt(actor.generation);
      if (!execute) {
        const [{ row }] = await tx.$queryRaw<{ row:Row }[]>`
          SELECT native_task_reminder_basis(${actor.firmId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
            ${ep}::bigint,${ruleId}::uuid,${input.taskId}::uuid,${input.requestId}::uuid) AS row`;
        if (!(await compatibleRule(actor,ruleId,tx))) throw blocked();
        // Prevent offering a second review for a previously retained one-shot occurrence.
        const exists = await tx.$queryRaw<{found:boolean}[]>`
          SELECT EXISTS (SELECT 1 FROM "NativeTaskReminderRun" WHERE "firmId"=${actor.firmId}::uuid AND "ruleId"=${ruleId}::uuid
            AND "taskId"=${input.taskId}::uuid AND "dueRevision"=${BigInt(String(row.dueRevision))}::bigint
            AND "recipientUserId"=${String(row.recipientUserId)}::uuid) AS found`;
        if (exists[0]?.found) throw new UiError(409,'idempotency.conflict');
        return preview(row);
      }
      // A durable exact replay can recover even after a reviewed rule is superseded.
      const own = await tx.$queryRaw<{ found:boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM "NativeTaskReminderRun" WHERE "firmId"=${actor.firmId}::uuid AND "ruleId"=${ruleId}::uuid
         AND "actorUserId"=${actor.userId}::uuid AND "requestId"=${input.requestId}::uuid) AS found`;
      if (!own[0]?.found && !(await compatibleRule(actor,ruleId,tx))) throw blocked();
      const [{ row }] = await tx.$queryRaw<{ row:Row }[]>`
        SELECT native_task_reminder_admit(${actor.firmId}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,
          ${ep}::bigint,${ruleId}::uuid,${input.taskId}::uuid,${input.requestId}::uuid,${input.expectedRequestHash!}::text) AS row`;
      return initial(row);
    });
  } catch (error) { databaseFailure(error); }
}

export async function nativeTaskReminderReceipt(actor: Actor, ruleId: string, requestId: string, rawHash: unknown) {
  await requireConfig(actor);
  const h = nativeHash(rawHash);
  const rows = await db.$queryRaw<{row:Row}[]>`
   SELECT to_jsonb(n) AS row FROM "NativeTaskReminderRun" n WHERE "firmId"=${actor.firmId}::uuid AND "ruleId"=${ruleId}::uuid
    AND "actorUserId"=${actor.userId}::uuid AND "actorSessionId"=${actor.sessionId}::uuid
    AND "actorEpoch"=${BigInt(actor.generation)}::bigint AND "requestId"=${requestId}::uuid AND "requestHash"=${h}`;
  await requireConfig(actor);
  return { found:rows.length === 1, receipt:rows[0] ? initial(rows[0].row) : null };
}

export async function nativeTaskReminderExecutions(actor: Actor, ruleId: string, query: Row) {
  await requireConfig(actor,true);
  if (Object.keys(query).some(k => !['pageSize','afterCreatedAt','afterOperationId'].includes(k))) throw invalid();
  const raw = query.pageSize ?? '25';
  if (typeof raw !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(raw)) throw invalid();
  const pageSize = Number(raw);
  const date = query.afterCreatedAt ?? null;
  const after = query.afterOperationId === undefined ? null : nativeReminderId(query.afterOperationId);
  if ((date === null) !== (after === null) || (date !== null &&
      (typeof date !== 'string' || !nowUtc.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,23) !== date.slice(0,23)))) throw invalid();
  if (!(await db.workflowReminderRule.findFirst({where:{firmId:actor.firmId,id:ruleId},select:{id:true}}))) throw denied();
  if (date !== null) {
    const p = await db.$queryRaw<{found:boolean}[]>`
      SELECT EXISTS(SELECT 1 FROM "NativeTaskReminderRun" WHERE "firmId"=${actor.firmId}::uuid AND "ruleId"=${ruleId}::uuid
       AND "createdAt"=${date}::timestamptz AND id=${after}::uuid) AS found`;
    if (!p[0]?.found) throw invalid();
  }
  const rows = await db.$queryRaw<Row[]>`
    SELECT n.id AS "operationId", n."ruleRevisionId", n."ruleVersion",n."clientId",n."engagementId",
      CASE WHEN op.state='COMPLETED' AND o.status='COMPLETED' AND fb.id IS NOT NULL
         AND op.result->>'taskId'=o."followUpTaskId"::text AND op.result->>'outcome'='TASK_CREATED' THEN 'COMPLETED'
       WHEN op.state='COMPLETED' AND o.status='SUPPRESSED' AND op.result->>'outcome'='SUPPRESSED' THEN 'SUPPRESSED'
       WHEN op.state='QUEUED' AND o."operationId" IS NULL THEN 'QUEUED' ELSE 'EVIDENCE_UNAVAILABLE' END AS state,
      o."reasonCode" AS "errorCode",to_char(n."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
      to_char(CASE WHEN op.state='QUEUED' AND native_task_reminder_quiet(statement_timestamp(),v."quietHoursStart",v."quietHoursEnd")
       THEN (statement_timestamp() AT TIME ZONE 'UTC')::date + v."quietHoursEnd"::time +
         CASE WHEN v."quietHoursStart">v."quietHoursEnd" AND to_char(statement_timestamp() AT TIME ZONE 'UTC','HH24:MI')>=v."quietHoursStart"
           THEN interval '1 day' ELSE interval '0 days' END
       ELSE n."createdAt" AT TIME ZONE 'UTC' END,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "nextAttemptAt",
      'TASK_DUE' AS "sourceKind",n."taskId" AS "sourceId",n."dueRevision"::text AS "dueRevision",
      n."dueDate"::text AS "sourceDueDate",n."recipientUserId",NULL::text AS "sourceHref",fb."workTaskId" AS "createdTaskId"
    FROM "NativeTaskReminderRun" n
    JOIN background_operations op ON (op."firmId",op."clientId",op."engagementId",op.id)=(n."firmId",n."clientId",n."engagementId",n.id)
    JOIN "WorkflowReminderRuleRevision" v ON (v."firmId",v."ruleId",v.id)=(n."firmId",n."ruleId",n."ruleRevisionId")
    LEFT JOIN "NativeTaskReminderOutcome" o ON (o."firmId",o."clientId",o."engagementId",o."operationId")=(n."firmId",n."clientId",n."engagementId",n.id)
    LEFT JOIN "WorkflowTaskBinding" fb ON (fb."firmId",fb."clientId",fb."engagementId",fb.id,fb."workTaskId")=
      (n."firmId",n."clientId",n."engagementId",o."followUpBindingId",o."followUpTaskId")
     AND fb."sourceKey"='LOCAL-REMINDER:'||n.id::text AND fb."creationRequestDigest"=n."requestHash"
    WHERE n."firmId"=${actor.firmId}::uuid AND n."ruleId"=${ruleId}::uuid AND op.type='CreateWorkflowReminderTask.v1'
      AND (${date}::timestamptz IS NULL OR (n."createdAt",n.id)<(${date}::timestamptz,${after}::uuid))
    ORDER BY n."createdAt" DESC,n.id DESC LIMIT ${pageSize+1}`;
  await requireConfig(actor,true);
  const hasMore=rows.length>pageSize;
  const items: Row[]=rows.slice(0,pageSize).map(r => ({ ...r, dueRevision:Number(r.dueRevision),
    errorCode:r.state==='EVIDENCE_UNAVAILABLE'?'workflow-reminder-result-evidence-unavailable':r.errorCode,
    createdTaskId:r.state==='COMPLETED'?r.createdTaskId:null }));
  const last=items.at(-1);
  return { ...flag,ruleId,items,hasMore,nextCursor:hasMore&&last?{createdAt:last.createdAt,operationId:last.operationId}:null,canOpenOperations:false };
}
