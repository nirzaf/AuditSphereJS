import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { latestConfirmationEvidence, outstandingConfirmation } from './completion-confirmations-evidence.js';

const findings = z.object({ findings: z.array(z.object({ findingType: z.string(), impact: z.string(), recommendation: z.string(), managementResponse: z.string().nullable() })).min(1) });

/** The points of the newest management letter that was shared with the client. Null means that none was shared. */
export async function sharedManagementLetter(tx: Prisma.TransactionClient, scope: Scope) {
  const shared = await tx.nativeManagementLetterDisclosure.findFirst({ where: { ...scope, action: 'SHARE' }, orderBy: [{ draft: { version: 'desc' } }, { createdAt: 'desc' }],
    select: { draft: { select: { version: true, sourceModel: true } } } });
  return shared && { version: shared.draft.version, findings: findings.parse(shared.draft.sourceModel).findings };
}

/** External confirmations with their present outcome, in the order of the register. */
export async function confirmationResults(tx: Prisma.TransactionClient, { firmId, clientId, engagementId }: Scope) {
  return tx.$queryRaw<{ area: string; respondent: string; amount: string; currency: string; date: string; open: boolean }[]>`
    SELECT c."areaCode" AS area, c.respondent, c."bookedAmount"::text AS amount, c.currency, c."confirmationDate"::text AS date, ${outstandingConfirmation} AS open
    FROM "NativeManualConfirmationCase" c ${latestConfirmationEvidence}
    WHERE (c."firmId", c."clientId", c."engagementId") = (${firmId}::uuid, ${clientId}::uuid, ${engagementId}::uuid) ORDER BY c."createdAt", c.ordinal, c.id LIMIT 2000`;
}

/** The copy that management signed and the Partner checked. */
export async function checkedRepresentation(tx: Prisma.TransactionClient, scope: Scope, verificationId: string) {
  const { scanId } = await tx.nativeRepresentationScanVerification.findFirstOrThrow({ where: { ...scope, id: verificationId }, select: { scanId: true } });
  return Buffer.from((await tx.nativeRepresentationScan.findFirstOrThrow({ where: { ...scope, id: scanId }, select: { content: true } })).content);
}
