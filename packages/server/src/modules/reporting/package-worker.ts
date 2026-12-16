import { comparativeSource } from './package-comparative.js';
import { processPackageText } from './package-text-job.js';
import { createStatementSources } from './statement-sources.js';
import { randomUUID } from 'node:crypto';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { cashLineage } from './cash-lineage.js';
import { cashDigests } from './cash-digest.js';
import { packageContext, packageLedger, packageStatement } from '../fieldwork/public.js';
import { BUILD_PACKAGE } from './package-build.js';
import { calculateStatement } from './package-calculation.js';
import { packageRequestHash, readPackageRequest } from './package-request.js';

async function calculateOne() {
  return db.$transaction(async tx => {
    const [claim] = await tx.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM background_operations o JOIN "FinancialPackageBuild" b ON b."operationId" = o.id
      WHERE o.type = ${BUILD_PACKAGE} AND o.state = 'QUEUED' ORDER BY o."startedAt", o.id
      LIMIT 1 FOR UPDATE OF o SKIP LOCKED`;
    if (!claim) return false;
    const build = await tx.financialPackageBuild.findUniqueOrThrow({ where: { operationId: claim.id } });
    const { firmId, clientId, engagementId, actorId, generation, operationId } = build;
    const scope = { firmId, clientId, engagementId };
    const fail = async (errorCode: string) => {
      await tx.backgroundOperation.update({ where: { id: operationId }, data: {
        state: 'FAILED', errorCode, failedAt: new Date(), attemptCount: { increment: 1 } } });
      return true;
    };
    try {
      const request = readPackageRequest(build.request);
      if (packageRequestHash(request) !== build.requestHash) return fail('package.invalid-digest');
      const source = await packageStatement(tx, scope, actorId, request);
      if (source.generation !== generation) return fail('package.stale');
      const s = request.supplementaryInformation;
      if (s && source.lines.some(l => l.destinationCode === 'CASH' && !s.cashAccountCodes.includes(l.sourceAccountCode)))
        return fail('package.missing-cash-account');
      const prior = await comparativeSource(tx, scope, actorId, request, source.currency);
      const calculated = calculateStatement(request, source, prior);
      const { calculationHash, validations } = calculated;
      const ids = s?.cashFlowLines.flatMap(m => m.sourceAllocations?.map(a => a.generalLedgerLineId) ?? []) ?? [];
      const ledger = s && ids.length ? await packageLedger(tx, scope, source, s.cashAccountCodes, ids) : null;
      const lineage = ledger && s ? cashLineage(s, ledger) : null;
      if (s) validations.push({ code: 'CASH_FLOW_SOURCE_LINEAGE', passed: lineage?.passed ?? false,
        detail: lineage?.passed ? 'All movements are allocated and all cash events are explained.'
          : lineage?.unexplained ? lineage.unexplained + ' cash events in the accepted ledger remain unexplained.'
          : 'The cash-flow movements require verification against the complete accepted source population.' });
      const cashFlow = (s?.cashFlowLines ?? []).map(m => ({ id: randomUUID(), section: m.section, description: m.description,
        amount: m.amount, isNonCash: m.isNonCash, calculationRole: m.calculationRole ?? null, currency: source.currency,
        movementDate: m.movementDate, activityCode: m.activityCode.toUpperCase(), sourceReferences: m.sourceReferences,
        classificationRationale: m.classificationRationale }));
      if ((await packageContext(tx, scope, actorId, request)).generation !== generation) return fail('package.stale');
      if (prior) await comparativeSource(tx, scope, actorId, request, source.currency);
      const id = randomUUID(), createdAt = new Date();
      const effectIds = (s?.fxCashEffects ?? []).map(() => randomUUID());
      const assessmentId = s?.fxCashAssessment ? randomUUID() : null;
      const { linkDigest, effectDigest } = cashDigests({ id, clientId, engagementId, generation, calculationHash, actorId,
        currency: source.currency, createdAt, cashFlow, assessmentId, effectIds, batchId: ledger?.batchId ?? null,
        movements: lineage?.movements ?? [] }, s);
      await tx.financialPackage.create({ data: { id, operationId, ...calculated, currency: source.currency, lines: source.lines,
        statementSources: createStatementSources(id, source.currency, s),
        cashFlow, createdAt, cashEvidence: { assessmentId, effectIds, effectDigest } } });
      if (ledger && lineage) {
        const { batchId, sourceHash } = ledger;
        const { movements, resolved, unexplained } = lineage;
        await tx.packageCashLineage.create({ data: { packageId: id, batchId, sourceHash, linkDigest, movements, resolved,
          unexplained, sourceLinks: ids.length } });
      }
      await tx.backgroundOperation.update({ where: { id: operationId }, data: { state: 'COMPLETED', completedAt: new Date(),
        attemptCount: { increment: 1 }, progressRows: source.lines.length, result: { id, calculationHash } } });
      return true;
    } catch (error) {
      if (!(error instanceof UiError)) throw error;
      return fail(error.getStatus() === 403 ? 'package.authority-changed' : 'package.invalid-source');
    }
  }, { timeout: 60000 });
}

export async function calculatePendingPackages() {
  let count = 0;
  while (count < 5 && await calculateOne()) count++;
  if (await processPackageText()) count++;
  return count;
}
