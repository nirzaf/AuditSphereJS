import type { Prisma } from '../../generated/prisma/client.js';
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
    WITH exact_scope AS (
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
    ), supported AS MATERIALIZED (
      SELECT d.id,'CORRESPONDENCE'::text AS source,d."documentType" AS kind,d."documentReference" AS subject,
       d."recipientName" || ' <' || d."recipientEmail" || '>' AS recipient,'RECORDED'::text AS status,
       d."dispatchedAt" AS "recordedAt",NULL::timestamptz AS "deliveredAt"
      FROM exact_scope s JOIN "CorrespondenceDispatchRecord" d
       ON (d."firmId",d."clientId",d."engagementId")=(s.firm,s.client,s.engagement)
      UNION ALL
      SELECT n.id,'COMMERCIAL',n.kind,n.subject,n.recipient,
       CASE n."deliveryState" WHEN 'QUEUED' THEN 'QUEUED' WHEN 'DISPATCHED' THEN 'DISPATCHED'
        WHEN 'PROVIDER_ACCEPTED' THEN 'PROVIDER_ACCEPTED' WHEN 'DELIVERED' THEN 'DELIVERED'
        WHEN 'REJECTED' THEN 'FAILED' ELSE 'UNKNOWN' END,
       n."createdAt",CASE WHEN n."deliveryState"='DELIVERED' THEN n."deliveredAt" ELSE NULL END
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
