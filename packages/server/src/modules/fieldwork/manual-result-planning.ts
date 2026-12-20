import { z } from 'zod';
import { planningBasis } from '../governance/public.js';
import { blocked, type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';
import { digest, identifier } from './manual-audit-access.js';

// Only independently approved, replayable, period-backed assessment inputs
// qualify. SQL pins the exact rows; the governance service independently
// verifies the policy calculation and recomputes the mapped source figures.
const planning = z.object({
  assessmentId: identifier, assessmentInputHash: digest, materialityPolicyVersion:z.string(),
  materialityApproverId: identifier, currency:z.string(), mappingId:identifier,
  mappingVersion:z.number().int(), taxonomyId:identifier, datasetId:identifier,
  datasetRevision:z.string(), datasetDigest:digest, periodId:identifier, bookId:identifier.nullable(),
  legalEntityKey:z.string(), sourceDecisionId:identifier, sourceDecisionGeneration:z.string(),
  accountingGeneration:z.string(),
}).passthrough();

export async function supplementalPlanning(tx:Tx,ctx:Pick<Context,'scope'|'periodStart'|'periodEnd'|'currency'>,
  basis?: Awaited<ReturnType<typeof planningBasis>>) {
  const {firmId, clientId, engagementId}=ctx.scope;
  const [row]=await tx.$queryRaw<{snapshot:unknown}[]>`
    SELECT native_manual_result_planning_basis(${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid) AS snapshot
  `;
  if (!row?.snapshot) return null;
  const stored=planning.safeParse(row.snapshot);
  if (!stored.success) throw blocked('The retained accounting basis is incomplete.');
  const p=stored.data;
  const state=basis ?? await planningBasis(tx, engagementId);
  const a=state.assessment;
  const m=state.periodSource?.context;
  if (!state.ready || !a || !m || a.firmId!==firmId || a.clientId!==clientId ||
      a.id!==p.assessmentId || a.approvedBy!==p.materialityApproverId || a.inputHash!==p.assessmentInputHash ||
      a.policyVersion!==p.materialityPolicyVersion || a.taxonomyVersionId!==p.taxonomyId ||
      m.mappingId!==p.mappingId || m.mappingVersion!==p.mappingVersion || m.periodId!==p.periodId ||
      m.periodStart!==ctx.periodStart || m.periodEnd!==ctx.periodEnd || m.bookId!==p.bookId ||
      m.currency!==p.currency || ctx.currency!==m.currency || m.legalEntityKey!==p.legalEntityKey ||
      m.datasetId!==p.datasetId || m.datasetDigest!==p.datasetDigest || String(m.datasetRevision)!==p.datasetRevision) return null;
  return p;
}

export async function noOpenReviewNotes(tx:Tx,ctx:Context) {
  return !await tx.reviewNote.findFirst({where:{...ctx.scope,status:'OPEN'},select:{id:true}});
}
