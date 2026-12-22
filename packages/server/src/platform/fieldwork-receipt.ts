import type { Prisma } from '../generated/prisma/client.js';
import type { Scope } from './authorization.js';

/** Verify a finalized upload receipt without exposing storage locators or granting byte access. */
export async function matchesFieldworkReceipt(tx: Prisma.TransactionClient, scope: Scope, uploader: string,
  receipt: { documentVersionId: string; sha256: string }): Promise<boolean> {
  const category = '03_Fieldwork & Testing';
  const upload = await tx.documentUploadSession.findFirst({
    where: { ...scope, actorId: uploader, category, status: 'FINALIZED', documentVersionId: receipt.documentVersionId,
      actualSha256: receipt.sha256, document: { category },
      documentVersion: { createdBy: uploader, sha256: receipt.sha256, engagementId: scope.engagementId } },
    select: { documentId: true, storageKey: true, storageReference: true, actualSizeBytes: true,
      documentVersion: { select: { sizeBytes: true, storageReference: true } } },
  });
  if (!upload?.documentId || !upload.storageReference || !upload.documentVersion ||
      upload.actualSizeBytes !== upload.documentVersion.sizeBytes ||
      upload.storageReference !== upload.documentVersion.storageReference) return false;
  return !!await tx.storedObject.findFirst({
    where: { engagementId: scope.engagementId, documentId: upload.documentId, status: 'REFERENCED',
      key: upload.storageKey, reference: upload.storageReference, sha256: receipt.sha256 },
    select: { id: true },
  });
}
