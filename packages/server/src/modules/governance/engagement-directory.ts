import { documentUploadCategories } from '@auditsphere/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { storageProvider } from '../../platform/storage.js';

type Scope = { id: string; firmId: string; clientId: string };
type Authority = { decisionId: string; clearanceId?: never } | { clearanceId: string; decisionId?: never };

/**
 * D04. The caller has authorized the risk or engagement command and resolved the current clearance.
 * Provision private logical categories in that transaction. The unique insert arbitrates concurrent
 * retries. The deferred database guard prevents a receipt from committing with a partial tree.
 */
export async function ensureEngagementDirectory(tx: Prisma.TransactionClient, actorId: string,
  engagement: Scope, authority: Authority) {
  const { firmId, clientId, id: engagementId } = engagement;
  const scope = { firmId, clientId, engagementId };
  const provider = storageProvider();
  if (provider !== 'graph' && (provider !== 'local-s3' || process.env.NODE_ENV === 'production'))
    throw new Error('Unsupported engagement directory provider');
  const binding = provider === 'graph' && await tx.clientRepository.findFirst({
    where: { firmId, clientId, purpose: 'evidence', provider, retiredAt: null }, select: { id: true },
  });
  // The binding alone does not establish a usable remote tree. Never mark Graph ready on this path.
  const initialState = provider === 'local-s3' ? 'LOGICAL_READY' : binding ? 'PENDING_PROVIDER' : 'WAITING_FOR_BINDING';
  const inserted = await tx.engagementDirectory.createMany({
    data: [{ ...scope, provider, initialState, ...authority }], skipDuplicates: true,
  });
  if (!inserted.count) return;
  await tx.engagementDirectoryCategory.createMany({
    data: documentUploadCategories.map((name, index) => ({
      ...scope, ordinal: index + 1, name, prefix: `${engagementId}/${name}/`,
    })),
  });
  await tx.auditEvent.create({ data: {
    engagementId, actorId, action: 'ENGAGEMENT_DIRECTORY_CREATED', resourceType: 'EngagementDirectory',
    resourceId: engagementId, resourceVersion: 1,
    payload: { ...authority, provider, initialState, categoryCount: documentUploadCategories.length },
  } });
}
