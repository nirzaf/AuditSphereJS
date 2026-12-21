import type { Prisma } from '../../generated/prisma/client.js';
import type { BindingCounts, OperationalMetrics } from './metrics.js';

/** The provisioning path chooses the highest active, consented revision per firm.
 * Only aggregate observations leave PostgreSQL. This is not a live Graph probe. */
export async function sampleRepositoryBindings(db: Pick<Prisma.TransactionClient, '$queryRaw'>, metrics: OperationalMetrics) {
  const sampledAtMs = Date.now();
  const [counts] = await db.$queryRaw<BindingCounts[]>`
    WITH current_connection AS (
      SELECT DISTINCT ON ("firmId") "firmId", id, "tenantId"
      FROM "M365ConnectionRevision"
      WHERE state = 'ACTIVE' AND "consentState" = 'VERIFIED'
      ORDER BY "firmId", revision DESC
    )
    SELECT count(*) AS total,
      count(*) FILTER (WHERE b."healthStatus" <> 'VERIFIED' OR b."observedAccess" <> b."desiredAccess") AS failed,
      count(*) FILTER (WHERE f.id IS NULL OR w.id IS NULL) AS drifted,
      count(*) FILTER (WHERE b."testedAt" > statement_timestamp()) AS future,
      EXTRACT(EPOCH FROM min(b."testedAt") FILTER (WHERE b."healthStatus" = 'VERIFIED'))::float8 AS "oldestVerified"
    FROM "M365RepositoryBinding" b
    LEFT JOIN current_connection c ON c."firmId" = b."firmId" AND c.id = b."connectionRevisionId" AND c."tenantId" = b."tenantId"
    LEFT JOIN "M365FirmWorkspaceConfiguration" f ON f."firmId" = b."firmId" AND f."connectionRevisionId" = c.id
      AND f."tenantId" = b."tenantId" AND f."siteId" = b."siteId" AND f."driveId" = b."driveId" AND f."accessProfile" = 'APP_MEDIATED'
    LEFT JOIN "ClientWorkspace" w ON w.id = b."clientWorkspaceId" AND w."firmId" = b."firmId" AND w."clientId" = b."clientId"
      AND w.state = 'READY' AND w."tenantId" = b."tenantId" AND w."driveId" = b."driveId" AND w."remoteItemId" IS NOT NULL
    WHERE b.classification = 'working' AND b."capabilityProfile" = 'selected-site'`;
  if (!counts) throw new Error('Missing repository binding sample');
  metrics.setBindingSnapshot(sampledAtMs, counts);
}
