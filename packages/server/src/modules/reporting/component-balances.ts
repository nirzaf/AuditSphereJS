import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { packageStatement } from '../fieldwork/public.js';
import { componentReviewDecision } from './final-statement-export.js';
import { packageDigest } from './package-calculation.js';
import { packageRequestHash, readPackageRequest } from './package-request.js';

// Only reveal signed allocations after the caller has qualified for the exact approved composition.
export async function reviewedPackageLines(tx: Prisma.TransactionClient, actor: StaffSessionActor,
  clientId: string, packageId: string, partnerDecisionId: string, expectedHash: string) {
  try {
    if (await componentReviewDecision(tx, actor, packageId) !== partnerDecisionId) return null;
    const pkg = await tx.financialPackage.findFirst({ where: { id: packageId, calculationHash: expectedHash,
      build: { firmId: actor.firmId, clientId } }, select: { currency: true, lines: true, supplementaryHash: true,
      build: { select: { engagementId: true, generation: true, request: true, requestHash: true } } } });
    if (!pkg) return null;
    const request = readPackageRequest(pkg.build.request);
    if (packageRequestHash(request) !== pkg.build.requestHash) return null;
    const scope = { firmId: actor.firmId, clientId, engagementId: pkg.build.engagementId };
    const source = await packageStatement(tx, scope, actor.userId, request);
    if (source.generation !== pkg.build.generation || source.currency !== pkg.currency || !source.lines.length ||
        !isDeepStrictEqual(source.lines, pkg.lines) || packageDigest(request, source, pkg.supplementaryHash) !== expectedHash)
      return null;
    return source.lines.map((line, index) => ({ sourceLineId: `PACKAGE:${packageId}:${partnerDecisionId}:${index + 1}`,
      taxonomyCode: line.destinationCode, amount: line.amount, currency: line.currency }));
  } catch (error) {
    if (error instanceof UiError && [400, 403, 409].includes(error.getStatus())) return null;
    throw error;
  }
}
