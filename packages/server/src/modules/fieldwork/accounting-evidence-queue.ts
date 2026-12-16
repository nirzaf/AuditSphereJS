import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { blocked, denied, journalAccess } from './period-journal.js';

type Evidence = {
  clientId: string; engagementId: string; evidenceId: string; periodCode: string;
  kind: 'RECONCILIATION' | 'ECL' | 'INVENTORY' | 'SPECIALIST' | 'JOURNAL_RISK' | 'ANALYTICAL';
  workpaperId: string | null; linkedStatus: string | null;
  area: string; status: string; reference: string; inputGeneration: bigint | null; currentGeneration: bigint;
};

const maximum = 20000;

export async function accountingEvidenceQueue(actor: StaffSessionActor) {
  const allowed = await journalAccess(actor);
  const scopes = JSON.stringify([...allowed.values()].map(e => ({ engagement: e.id, client: e.clientId })));
  // One statement keeps the displayed generations and evidence on the same snapshot.
  // Aggregate the accountingGeneration inputs once per represented client, never per row.
  const records = await db.$queryRaw<Evidence[]>`
    WITH permitted AS (
      SELECT ${actor.firmId}::uuid AS "firmId", client AS "clientId", engagement AS "engagementId"
      FROM jsonb_to_recordset(${scopes}::jsonb) AS x(client uuid, engagement uuid)
    ), reconciliations AS (
      SELECT r.id, r."firmId", r."clientId", r."engagementId", r."periodId", r.area, r.status,
        r."inputGeneration", r."accountSelection"
      FROM "RetainedReconciliation" r JOIN permitted USING ("firmId", "clientId", "engagementId")
    ), evidence AS (
      SELECT r."firmId", r."clientId", r."engagementId", r."periodId", r.id AS "evidenceId",
        'RECONCILIATION' AS kind, r.area, r.status, r."inputGeneration", r."accountSelection" AS reference
      FROM reconciliations r
      UNION ALL
      SELECT r."firmId", r."clientId", r."engagementId", r."periodId", v.id, v.kind, r.area, v.status,
        v."inputGeneration", v."methodologyVersion"
      FROM "RetainedValuation" v JOIN reconciliations r ON r."firmId" = v."firmId" AND r.id = v."reconciliationId"
      UNION ALL
      SELECT s."firmId", s."clientId", s."engagementId", s."periodId", s.id, 'SPECIALIST', s.area, 'DRAFT',
        s."inputGeneration", s.fields->>'evidenceReference'
      FROM "SpecialistSchedule" s JOIN permitted USING ("firmId", "clientId", "engagementId")
      UNION ALL
      SELECT b."firmId", b."clientId", b."engagementId", b."periodId", f.id, 'JOURNAL_RISK', f."ruleCode",
        f.status, origin."inputGeneration", f."evidenceReference"
      FROM "ClientLedgerBatch" b JOIN permitted USING ("firmId", "clientId", "engagementId")
      JOIN "RetainedJournalRisk" f ON f."batchId" = b.id
      LEFT JOIN "NativeJournalRiskFlagPreparation" origin ON origin."evidenceId" = f.id
        AND origin."transactionId" = f."transactionId" AND origin."batchId" = b.id AND origin."periodId" = b."periodId"
        AND origin."firmId" = b."firmId" AND origin."clientId" = b."clientId" AND origin."engagementId" = b."engagementId"
      UNION ALL
      SELECT a."firmId", a."clientId", a."engagementId", a."periodId", a.id, 'ANALYTICAL', a.area, a.status,
        a."inputGeneration", a.explanation
      FROM "RetainedAnalyticalReview" a JOIN permitted USING ("firmId", "clientId", "engagementId")
      LIMIT ${maximum + 1}
    ), generations AS MATERIALIZED (
      SELECT c.id, c."inputGeneration"
        + coalesce((SELECT max(d.generation) FROM "PeriodSourceDecision" d
            WHERE d."firmId" = c."firmId" AND d."clientId" = c.id), 0)
        + coalesce((SELECT max(d.generation) FROM "ClientLedgerDecision" d
            WHERE d."firmId" = c."firmId" AND d."clientId" = c.id), 0)
        + (SELECT count(*) FROM "PeriodMappingReview" m JOIN "PeriodMapping" p ON p.id = m."mappingId"
            WHERE p."firmId" = c."firmId" AND p."clientId" = c.id) AS generation
      FROM "Client" c WHERE c."firmId" = ${actor.firmId}::uuid AND c.id IN (SELECT "clientId" FROM evidence)
    )
    SELECT e."clientId", e."engagementId", e."evidenceId", p."periodCode", e.kind, e.area, coalesce(decision.decision,e.status) AS status,
      e.reference, e."inputGeneration", g.generation AS "currentGeneration", link."workpaperId", link.status AS "linkedStatus"
    FROM evidence e JOIN generations g ON g.id = e."clientId"
    JOIN "ClientReportingPeriod" p ON p."firmId" = e."firmId" AND p."clientId" = e."clientId" AND p.id = e."periodId"
    LEFT JOIN "AccountingEvidenceAction" decision ON decision."firmId" = e."firmId"
      AND decision."clientId" = e."clientId" AND decision."engagementId" = e."engagementId"
      AND decision.kind = e.kind AND decision."evidenceId" = e."evidenceId" AND decision.action = 'REVIEW'
    LEFT JOIN LATERAL (
      SELECT r."workpaperId", r.status FROM "RetainedAccountingLink" l
      JOIN "RetainedProcedureResult" r ON r.id = l."resultId"
      JOIN "CurrentAuditProcedure" a ON a.id = r."procedureId"
      WHERE l."evidenceKind" = e.kind AND l."evidenceId" = e."evidenceId"
        AND a."firmId" = e."firmId" AND a."clientId" = e."clientId" AND a."engagementId" = e."engagementId"
      ORDER BY (r.status = 'REVIEWED' AND a.status = r.status AND a."currentResultRevision" = r.revision
        AND r."inputGeneration" = g.generation AND r."reviewedAt" IS NOT NULL
        AND r."reviewedByUserId" IS NOT NULL AND r."reviewedByUserId" <> r."preparedByUserId") DESC,
        (r.status = 'REVIEWED') DESC, l.id LIMIT 1
    ) link ON true`;
  const current = await journalAccess(actor);
  if (records.length > maximum) throw blocked('The complete accounting evidence queue exceeds the supported inspection bound.');
  return records.map(r => {
    const engagement = current.get(r.engagementId);
    if (engagement?.clientId !== r.clientId || typeof r.reference !== 'string') throw denied();
    const inputGeneration = r.inputGeneration === null ? null : Number(r.inputGeneration), currentGeneration = Number(r.currentGeneration);
    if ((inputGeneration !== null && !Number.isSafeInteger(inputGeneration)) || !Number.isSafeInteger(currentGeneration))
      throw blocked('Input generation exceeds the supported range.');
    return { kind: r.kind, area: r.area, clientName: engagement.clientName,
      engagementName: engagement.serviceRoute || engagement.name, periodCode: r.periodCode, status: r.status,
      inputGeneration, currentGeneration, linkStatus: r.kind === 'RECONCILIATION' ? 'SOURCE_REVIEW_REQUIRED' :
        r.linkedStatus === 'REVIEWED' ? 'REVIEWED_RESULT' : r.linkedStatus ? 'LINKED_PENDING_REVIEW' : 'LINK_PENDING',
      workpaperId: r.workpaperId, reference: r.reference, isStale: inputGeneration !== currentGeneration,
      isTerminal: r.kind === 'JOURNAL_RISK' ? ['CLEARED', 'NOT_AN_ISSUE'].includes(r.status) : r.status === 'APPROVED' || r.status === 'REJECTED', evidenceId: r.evidenceId };
  }).sort((a, b) => a.clientName.localeCompare(b.clientName, 'en') || a.periodCode.localeCompare(b.periodCode, 'en') ||
    a.kind.localeCompare(b.kind, 'en') || a.evidenceId.localeCompare(b.evidenceId));
}
