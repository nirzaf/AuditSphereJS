import { Prisma } from '../../generated/prisma/client.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { canManageEngagement } from './engagement-authority.js';

// Source 68b7367: Acceptance/EngagementCommunicationTimelineQuery.cs.
// This partial kernel is not the complete original communications endpoint.
export const engagementCommunicationLimit = 200;
export const unsupportedEngagementCommunicationSources = ['PBC_PROVIDER_EMAIL', 'AUDIT_DELIVERABLE_NOTIFICATION'] as const;

export type EngagementCommunicationScope = { firmId: string; clientId: string; engagementId: string };
type Source = 'COMMERCIAL' | 'CORRESPONDENCE';
type Status = 'RECORDED' | 'QUEUED' | 'DISPATCHED' | 'PROVIDER_ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN';
type Entry = { id: string; source: Source; kind: string; subject: string; recipient: string; status: Status;
  recordedAtUtc: string; deliveredAtUtc: string | null; sourceLink: string };
type Row = { count: bigint; id: string | null; source: Source | null; kind: string | null; subject: string | null;
  recipient: string | null; status: Status | null; recordedAtUtc: string | null; deliveredAtUtc: string | null };
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const zero = '00000000-0000-0000-0000-000000000000';

/**
 * Caller must enforce current internal management plus exact-scope identity, own an independent repeatable-read
 * transaction, then recheck session/authority after it closes. Never publish supportedCount as totalCount:
 * the two unsupported outbound sources cannot be established by native draft or routing records.
 */
async function readSupportedEngagementCommunications(tx: Prisma.TransactionClient, scope: EngagementCommunicationScope) {
  if (![scope.firmId, scope.clientId, scope.engagementId].every(id => guid.test(id) && id !== zero)) return null;

  const records = await tx.$queryRaw<Row[]>`
    ${supportedEngagementSql(scope)}, supported AS MATERIALIZED (
      SELECT d.id,'CORRESPONDENCE'::text AS source,d."documentType" AS kind,d."documentReference" AS subject,
       d."recipientName" || ' <' || d."recipientEmail" || '>' AS recipient,'RECORDED'::text AS status,
       d."dispatchedAt" AS "recordedAt",NULL::timestamptz AS "deliveredAt"
      FROM exact_scope s JOIN "CorrespondenceDispatchRecord" d
       ON (d."firmId",d."clientId",d."engagementId")=(s.firm,s.client,s.engagement)
      UNION ALL
      SELECT n.id,'COMMERCIAL',n.kind,n.subject,n.recipient,n.status,
       n."createdAt",CASE WHEN n.status='DELIVERED' THEN n."deliveredAt" ELSE NULL END
      FROM notifications n
    ), stats AS (
      SELECT (SELECT count(*) FROM supported) AS count FROM exact_scope
    ), latest AS (
      SELECT * FROM supported ORDER BY "recordedAt" DESC,id ASC,source COLLATE "C" ASC
       LIMIT ${engagementCommunicationLimit}
    )
    SELECT s.count,r.id,r.source,r.kind,r.subject,r.recipient,r.status,
     to_char(r."recordedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAtUtc",
     to_char(r."deliveredAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "deliveredAtUtc"
    FROM stats s LEFT JOIN latest r ON true
    ORDER BY r."recordedAt" DESC,r.id ASC,r.source COLLATE "C" ASC
  `;
  const count = records[0]?.count;
  if (count === undefined || count < 0n || count > 2_147_483_647n) return null;
  const entries: Entry[] = [];
  for (const row of records) {
    if (row.id === null) continue;
    if (row.source === null || row.kind === null || row.subject === null || row.recipient === null ||
        row.status === null || row.recordedAtUtc === null) return null;
    entries.push({ id: row.id, source: row.source, kind: row.kind, subject: row.subject, recipient: row.recipient,
      status: row.status, recordedAtUtc: row.recordedAtUtc, deliveredAtUtc: row.deliveredAtUtc,
      sourceLink: '/app/clients/' + scope.clientId.toLowerCase(),
    });
  }
  return { engagementId: scope.engagementId.toLowerCase(), supportedCount: Number(count), entries,
    unsupportedSources: [...unsupportedEngagementCommunicationSources] };
}

const denied = () => new UiError(403, 'scope.denied', 'Engagement unavailable.');
type Tx = Prisma.TransactionClient;

/** Contact details require their own read entitlement in addition to this
 * manager's active identity, seat and exact engagement grants. */
async function timelineScope(tx: Tx, actor: StaffSessionActor, engagementId: string) {
  const { firmId, userId } = actor;
  const engagement = await tx.engagement.findFirst({ where: { firmId, id: engagementId }, select: { clientId: true } });
  if (!engagement || !actor.staff) throw denied();
  const scope = { firmId, clientId: engagement.clientId, engagementId };
  if (!await canManageEngagement(tx, actor, scope) ||
      !await planningCapability(tx, userId, 'ENGAGEMENT_READ', scope) ||
      !await planningCapability(tx, userId, 'REVIEW_RESOLVE', scope) ||
      !await planningCapability(tx, userId, 'EXTERNAL_COMMUNICATION_READ', scope)) throw denied();
  return scope;
}

export async function engagementCommunicationTimeline(actor: StaffSessionActor, engagementId: string) {
  const { scope, timeline } = await db.$transaction(async tx => {
    const scope = await timelineScope(tx, actor, engagementId);
    return { scope, timeline: await readSupportedEngagementCommunications(tx, scope) };
  }, { isolationLevel: 'RepeatableRead' });
  // Outbound addresses must not survive a scope or authority change.
  const fresh = await db.$transaction(tx => timelineScope(tx, actor, engagementId), { isolationLevel: 'RepeatableRead' });
  if (fresh.clientId !== scope.clientId) throw denied();
  if (!timeline) throw new UiError(409, 'communications.evidence-unsupported', 'The recorded communications cannot be verified.');
  return timeline;
}

function supportedEngagementSql(scope: EngagementCommunicationScope) {
  return Prisma.sql`WITH exact_scope AS (
      SELECT e."firmId" AS firm, e."clientId" AS client, e.id AS engagement
      FROM "Engagement" e
      JOIN "Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId")
      WHERE (e."firmId",e."clientId",e.id)=(
        ${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.engagementId}::uuid)
    ), agreement AS MATERIALIZED (
      SELECT a.id,a."firmId",a."proposalId",a."quotationVersionId"
      FROM exact_scope s JOIN "EngagementFeeAgreement" a
       ON (a."firmId",a."practiceClientId",a."engagementId")=(s.firm,s.client,s.engagement)
    ), milestone AS MATERIALIZED (
      SELECT m.id,m."firmId",a."proposalId",a."quotationVersionId"
      FROM agreement a JOIN "FeeMilestone" m ON (m."firmId",m."agreementId")=(a."firmId",a.id)
    ), notifications AS NOT MATERIALIZED (
      SELECT n.id,n.kind,n."createdAt",n.subject,n.recipient,n."deliveredAt",
       CASE n."deliveryState" WHEN 'QUEUED' THEN 'QUEUED' WHEN 'DISPATCHED' THEN 'DISPATCHED'
        WHEN 'PROVIDER_ACCEPTED' THEN 'PROVIDER_ACCEPTED' WHEN 'DELIVERED' THEN 'DELIVERED'
        WHEN 'REJECTED' THEN 'FAILED' ELSE 'UNKNOWN' END AS status
      FROM exact_scope s JOIN "CommercialNotification" n ON n."firmId"=s.firm
       AND (n."practiceClientId" IS NULL OR n."practiceClientId"=s.client)
      WHERE (
       n.kind <> 'PAYMENT_VOUCHER' AND (
        EXISTS (SELECT 1 FROM agreement a WHERE a."proposalId"=n."proposalId") OR
        EXISTS (SELECT 1 FROM milestone m WHERE m.id=n."feeMilestoneId")
       )
      ) OR (
       n.kind='PAYMENT_VOUCHER' AND n."practiceClientId"=s.client AND n."receiptId" IS NOT NULL AND
       EXISTS (
        SELECT 1 FROM "CommercialDocument" d
        JOIN milestone m ON (m."firmId",m.id,m."proposalId",m."quotationVersionId")=
          (d."firmId",d."feeMilestoneId",d."proposalId",d."quotationVersionId")
        JOIN "BillingReceipt" r ON (r."firmId",r.id)=(d."firmId",d."receiptId")
        WHERE (d."firmId",d.id,d.kind,d."receiptId")=(n."firmId",n."documentId",'PAYMENT_VOUCHER',n."receiptId")
       )
      )
    )`;
}

type ActivityRow = { id:string; source:3|6|7; kind:string; actorUserId:string|null; atUtc:string; currentStatus:Status|null };
const pageError = () => new UiError(400, 'activity.cursor-invalid');
const rangeError = () => new UiError(400, 'activity.range-invalid');
const dayMs = 86_400_000;
function validUtcDay(day:string) {
  if (!/^(?!0000)\d{4}-\d\d-\d\d$/.test(day)) return false;
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === day;
}
function micros(value:string) {
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value);
  if (!match || !validUtcDay(match[1]!)) throw pageError();
  return value.slice(0,19)+'.'+(match[2]??'').padEnd(6,'0')+'Z';
}
function activityPage(query:Record<string,unknown>,now:Date) {
  const allowed = new Set(['from','to','snapshotAtUtc','afterAtUtc','afterId','afterSource','pageSize']);
  if (Object.entries(query).some(([key,value])=>!allowed.has(key)||typeof value!=='string')) throw pageError();
  const q = query as Record<string,string|undefined>;
  const size = q.pageSize ?? '50';
  const cursor = q.afterAtUtc!==undefined || q.afterSource!==undefined || q.afterId!==undefined;
  if (!/^(?:[1-9]\d?|100)$/.test(size) || (q.from===undefined)!==(q.to===undefined) ||
      cursor && (!q.snapshotAtUtc || !q.afterAtUtc || !q.afterId || !guid.test(q.afterId) ||
        q.afterId===zero || !/^(3|6|7)$/.test(q.afterSource??''))) throw pageError();
  const today = now.toISOString().slice(0,10);
  const from = q.from ?? new Date(now.valueOf()-89*dayMs).toISOString().slice(0,10);
  const to = q.to ?? today;
  if (!validUtcDay(from) || !validUtcDay(to) || from>to || to>today || Date.parse(to)-Date.parse(from)>=90*dayMs) throw rangeError();
  const snapshotAtUtc = q.snapshotAtUtc ?? now.toISOString();
  const snapshot = micros(snapshotAtUtc);
  if (snapshot>micros(now.toISOString())) throw pageError();
  if (cursor) {
    const stamp = micros(q.afterAtUtc!);
    if (stamp>snapshot || stamp.slice(0,10)<from || stamp.slice(0,10)>to) throw pageError();
  }
  return { from,to,snapshotAtUtc,pageSize:Number(size),after:cursor ?
    {atUtc:q.afterAtUtc!,source:Number(q.afterSource),id:q.afterId!} : null };
}

async function readActivity(tx:Tx,scope:EngagementCommunicationScope,query:Record<string,unknown>) {
  const { engagementId } = scope;
  const {from,to,snapshotAtUtc,pageSize,after} = activityPage(query,new Date());
  // Use the database timestamp and UUID at their full precision for keyset pagination.
  const seek = after ? Prisma.sql`AND (e.at < ${after.atUtc}::timestamptz OR
    (e.at = ${after.atUtc}::timestamptz AND (e.source > ${after.source}::int OR
      (e.source = ${after.source}::int AND e.id < ${after.id}::uuid))))` : Prisma.empty;
  const rows = await tx.$queryRaw<ActivityRow[]>`
    ${supportedEngagementSql(scope)}, events AS NOT MATERIALIZED (
      SELECT a.id,3 AS source,a.kind,a."actorUserId",a."occurredAt" AS at,NULL::text AS "currentStatus"
        FROM exact_scope s JOIN "WorkflowTaskActivity" a
          ON (a."firmId",a."clientId",a."engagementId")=(s.firm,s.client,s.engagement)
      UNION ALL
      SELECT d.id,6,'CORRESPONDENCE_RECORDED',d."dispatchedByUserId",d."dispatchedAt",'RECORDED'
        FROM exact_scope s JOIN "CorrespondenceDispatchRecord" d
          ON (d."firmId",d."clientId",d."engagementId")=(s.firm,s.client,s.engagement)
      UNION ALL
      SELECT n.id,7,n.kind,NULL::uuid,n."createdAt",n.status FROM notifications n
    )
    SELECT e.id,e.source,e.kind,e."actorUserId",e."currentStatus",
      to_char(e.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "atUtc"
    FROM events e WHERE e.at >= (${from}::date::timestamp AT TIME ZONE 'UTC')
      AND e.at < ((${to}::date + 1)::timestamp AT TIME ZONE 'UTC')
      AND e.at <= ${snapshotAtUtc}::timestamptz ${seek}
    ORDER BY e.at DESC,e.source ASC,e.id DESC LIMIT ${pageSize+1}
  `;
  const labels = {3:'Operational task activity',6:'Correspondence routing recorded',7:'Commercial notification recorded'};
  const items = rows.slice(0,pageSize).map(row=>({...row,label:labels[row.source],
    sourceHref:row.source===3?'/app/work':'/app/engagements/'+engagementId+'/completion'}));
  const last = items.at(-1);
  const hasMore = rows.length>pageSize;
  return {nativeActivityOnly:true,supportedSources:[3,6,7],engagementId,from,to,snapshotAtUtc,items,hasMore,
    nextCursor:hasMore && last ? {atUtc:last.atUtc,source:last.source,id:last.id} : null};
}

export async function engagementActivity(actor:StaffSessionActor,engagementId:string,query:Record<string,unknown>) {
  const {scope,page} = await db.$transaction(async tx=>{
    const scope = await timelineScope(tx,actor,engagementId);
    return {scope,page:await readActivity(tx,scope,query)};
  },{isolationLevel:'RepeatableRead'});
  const fresh = await db.$transaction(tx=>timelineScope(tx,actor,engagementId),{isolationLevel:'RepeatableRead'});
  if (fresh.clientId!==scope.clientId) throw denied();
  return page;
}
