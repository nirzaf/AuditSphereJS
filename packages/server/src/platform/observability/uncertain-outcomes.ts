import type { Prisma } from '../../generated/prisma/client.js';
import type { OperationalMetrics, UncertainCounts } from './metrics.js';

/** One PostgreSQL snapshot of current work, independent of retained attempt history and Redis. */
export async function sampleUncertainOutcomes(db: Pick<Prisma.TransactionClient, '$queryRaw'>, metrics: OperationalMetrics) {
  const sampledAtMs = Date.now();
  const [counts] = await db.$queryRaw<UncertainCounts[]>`
    SELECT (SELECT count(*) FROM background_operations WHERE state = 'UNKNOWN') AS operations,
           (SELECT count(*) FROM "OutboundMessage" WHERE status = 'UNKNOWN'
             OR (status = 'FAILED' AND "failureCode" ~ '^GRAPH_HTTP_[23][0-9]{2}$')) AS engagement,
           (SELECT count(*) FROM "CommercialNotification" WHERE "deliveryState" = 'UNKNOWN')
             + (SELECT unresolved FROM public.ambiguous_commercial_mail_count) AS commercial`;
  if (!counts) throw new Error('Missing uncertainty sample');
  metrics.setUncertainSnapshot(sampledAtMs, counts);
}
