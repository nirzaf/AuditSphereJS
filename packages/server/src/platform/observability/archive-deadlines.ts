import type { Prisma } from '../../generated/prisma/client.js';
import type { ArchiveCounts, OperationalMetrics } from './metrics.js';

/** A retry can replace the job but cannot extend the original enforcement date.
 * Count engagements once and report the most recent attempt's state separately. */
export async function sampleArchiveDeadlines(db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  metrics: OperationalMetrics, eventType: string, now = new Date()) {
  const [counts] = await db.$queryRaw<ArchiveCounts[]>`
    WITH deadlines AS (
      SELECT DISTINCT ON (e.id) e.id, d.state,
             min(d."dueAt") OVER (PARTITION BY e.id) AS due
        FROM "Engagement" e
        LEFT JOIN scheduled_deadlines d
          ON (d."firmId", d."clientId", d."engagementId") = (e."firmId", e."clientId", e.id)
         AND d."eventType" = ${eventType} AND d.classification = 'ENFORCEMENT'
       WHERE e.state = 'COMPLIANCE_COUNTDOWN'
       ORDER BY e.id, d."createdAt" DESC, d.id DESC
    )
    SELECT count(*) FILTER (WHERE due IS NULL) AS missing,
           count(*) FILTER (WHERE due <= ${now}) AS overdue,
           count(*) FILTER (WHERE due <= ${now} AND state = 'FAILED') AS failed,
           count(*) FILTER (WHERE due <= ${now} AND EXISTS (
             SELECT 1 FROM "EngagementHold" h WHERE h."engagementId" = deadlines.id AND h."releasedAt" IS NULL
           )) AS held,
           extract(epoch FROM min(due) FILTER (WHERE due <= ${now}))::float8 AS "oldestDue"
      FROM deadlines`;
  if (!counts) throw new Error('Missing archive deadline sample');
  metrics.setArchiveSnapshot(now.getTime(), counts);
}
