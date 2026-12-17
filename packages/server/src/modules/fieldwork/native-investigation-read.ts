import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma, type RetainedAnalyticalReview } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { canEditTrialBalance } from './trial-balance-state.js';
import { db } from '../../platform/db.js';
import { type CompletionActor, type CompletionTx, blocked, denied, stale } from './completion-authority.js';
import { validateAnalyticalInputs } from './analytical-inspection.js';
import { identifier, parse } from './manual-audit-access.js';
import { accountingGeneration } from './period-acceptance.js';
import { requireIntakeScope } from './period-ui.js';
import { authorizeEvidence } from './specialist-inspection.js';

type Basis = { scope: Awaited<ReturnType<typeof authorizeEvidence>>; engagementVersion:number };
const categories = ['TRANSACTIONS', 'MOVEMENTS'] as const;
const pageLimit = 10;
const evaluationLimit = 24;

async function journals(tx: CompletionTx, ctx: Basis, generation: bigint) {
  const { firmId:f, clientId:c, engagementId:g } = ctx.scope;
  const rows = await tx.$queryRaw<{id:string;ruleCode:string;stableJournalId:string;postingDate:string}[]>(Prisma.sql`
    SELECT flag.id, flag."ruleCode", journal."stableJournalId",
      to_char(journal."postingDate", 'YYYY-MM-DD') AS "postingDate"
    FROM "NativeJournalRiskFlagPreparation" p
    JOIN "RetainedJournalRisk" flag ON (flag."batchId",flag."transactionId",flag.id) = (p."batchId",p."transactionId",p."evidenceId")
    JOIN "ClientLedgerBatch" batch ON (batch."firmId",batch."clientId",batch."engagementId",batch."periodId",batch.id) =
      (p."firmId",p."clientId",p."engagementId",p."periodId",p."batchId")
    JOIN "ClientLedgerJournal" journal ON (journal."batchId",journal.id) = (p."batchId",p."transactionId")
    JOIN "ClientReportingPeriod" period ON (period."firmId",period."clientId",period.id) =
      (p."firmId",p."clientId",p."periodId")
    JOIN LATERAL (
      SELECT d.id,d."batchId",d."sourceIdentityHash",d."acceptedByUserId" FROM "ClientLedgerDecision" d
      WHERE (d."firmId",d."clientId",d."engagementId",d."periodId") = (p."firmId",p."clientId",p."engagementId",p."periodId")
      ORDER BY d.generation DESC LIMIT 1
    ) chosen ON (chosen.id,chosen."batchId",chosen."sourceIdentityHash") = (p."sourceDecisionId",p."batchId",p."sourceIdentityHash")
    WHERE (p."firmId",p."clientId",p."engagementId") = (${f}::uuid,${c}::uuid,${g}::uuid)
      AND p."inputGeneration" = ${generation}::bigint AND p."engagementVersion" = ${ctx.engagementVersion}::int
      AND p."periodRevision" = period.revision AND period.status IN ('DRAFT','ACTIVE')
      AND chosen."acceptedByUserId" <> batch."importedByUserId" AND batch."importState" = 'SEALED'
      AND EXISTS (SELECT 1 FROM "ClientLedgerRiskProvenance" proof
        WHERE (proof."firmId",proof."clientId",proof."engagementId",proof."batchId") =
          (p."firmId",p."clientId",p."engagementId",p."batchId")
          AND (proof."parserVersion",proof."rawFileSha256",proof."normalizedDatasetDigest",proof."reviewRevision",
               proof."journalCount",proof."rowCount") =
              (batch."parserVersion",batch."rawFileSha256",batch."normalizedDatasetDigest",batch."reviewRevision",
               batch."journalCount",batch."rowCount"))
      AND batch.currency = period.currency AND batch."normalizedDatasetDigest" = p."sourceIdentityHash"
      AND flag.status = 'OPEN' AND flag."reviewedAt" IS NULL AND flag."reviewedByUserId" IS NULL AND flag.disposition = ''
      AND flag."createdByUserId" = p."actorId" AND flag."createdAt" = p."createdAt"
      AND (flag."ruleCode",flag.score,flag.reason,flag."selectedForTesting",flag."evidenceReference",
           flag."managementExplanation",flag."corroborationReference") =
          (p."ruleCode",p.score,p.reason,p."selectedForTesting",p."evidenceReference",
           p."managementExplanation",p."corroborationReference")
    ORDER BY flag.score DESC, journal."postingDate" DESC, flag.id
    LIMIT ${pageLimit + 1}`);
  return { category:'TRANSACTIONS' as const, isPartial:rows.length > pageLimit, items: rows.slice(0,pageLimit).map(row=>({
    sourceId:row.id, sourceKind:'JOURNAL_RISK' as const, subject:`Journal ${row.stableJournalId}`,
    observation:`Staff-recorded indicator: ${row.ruleCode.replaceAll('_',' ').toLowerCase()} · ${row.postingDate}`,
    nextStep:'Verify the exact journal and corroborating evidence before relying on this indicator.',
  })) };
}

const strip = (s:string) => s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
const money = (n:Prisma.Decimal) => strip(n.toFixed(6));
const percent = (n:Prisma.Decimal) => strip(n.times(100).toFixed(4, Prisma.Decimal.ROUND_HALF_EVEN));

async function movements(tx: CompletionTx, ctx: Basis, generation: bigint) {
  const { firmId:f, clientId:c, engagementId:g } = ctx.scope;
  const rows = await tx.$queryRaw<RetainedAnalyticalReview[]>(Prisma.sql`
    SELECT a.* FROM "RetainedAnalyticalReview" a
    JOIN "NativeAnalyticalPreparation" p ON (p."firmId",p."clientId",p."engagementId",p."evidenceId") =
      (a."firmId",a."clientId",a."engagementId",a.id)
    JOIN "ClientReportingPeriod" period ON (period."firmId",period."clientId",period.id) =
      (a."firmId",a."clientId",a."periodId")
    LEFT JOIN "ClientReportingPeriod" prior ON (prior."firmId",prior."clientId",prior.id) =
      (a."firmId",a."clientId",a."comparisonPeriodId")
    WHERE (a."firmId",a."clientId",a."engagementId") = (${f}::uuid,${c}::uuid,${g}::uuid)
      AND a."inputGeneration" = ${generation}::bigint AND a."inputGeneration" > 0
      AND p."inputGeneration" = a."inputGeneration" AND p."engagementVersion" = ${ctx.engagementVersion}::int
      AND (p."periodId",p."periodRevision") = (period.id,period.revision)
      AND p."comparisonPeriodId" IS NOT DISTINCT FROM a."comparisonPeriodId"
      AND p."comparisonPeriodRevision" IS NOT DISTINCT FROM prior.revision
      AND period.status IN ('DRAFT','ACTIVE') AND a.currency = period.currency
      AND (a."comparisonPeriodId" IS NULL OR (prior.currency = a.currency AND prior."endDate" < period."startDate"))
      AND a.ratio IS NOT NULL AND a.ratio <> 0 AND a.status NOT IN ('STALE','INSUFFICIENT_DATA')
      AND a."createdByUserId" = p."actorId" AND a."createdAt" = p."createdAt"
      AND (a.area,a.measure,a."currentAmount",a."priorAmount",a."denominatorBasis",a."formulaVersion",a.explanation,
           a."seasonalityExplanation") =
          (p.area,p.measure,p."currentAmount",p."priorAmount",p."denominatorBasis",p."formulaVersion",p.explanation,
           p."seasonalityExplanation")
      AND a."budgetAmount" IS NOT DISTINCT FROM p."budgetAmount"
    ORDER BY abs(a.ratio) DESC, a."createdAt" DESC, a.id
    LIMIT ${evaluationLimit + 1}`);
  const evaluated = rows.slice(0,evaluationLimit).flatMap(row => row.ratio && validateAnalyticalInputs(row, row.inputHash)
    ? [{ sourceId:row.id, sourceKind:'ANALYTICAL' as const, subject:row.measure,
      observation:`${row.currency} ${money(row.priorAmount)} to ${money(row.currentAmount)} (${percent(row.ratio)}%)`,
      nextStep:'Review the retained comparison basis and corroborate the change with period evidence.' }]
    : []);
  return {category:'MOVEMENTS' as const,isPartial:rows.length > evaluationLimit || evaluated.length > pageLimit,
    items:evaluated.slice(0,pageLimit)};
}


async function authorizeCurrent(tx:CompletionTx,actor:CompletionActor,id:string) {
  const scope = await authorizeEvidence(actor,id,undefined,tx);
  const seat = await tx.membership.findFirst({where:{...scope,userId:actor.userId,user:{active:true}},select:{
    role:true,user:{select:{role:true}},
  }});
  if (!seat || seat.role !== seat.user.role || !['PREPARER','REVIEWER','APPROVER'].includes(seat.role)) throw denied();
  const now = new Date();
  const write = await planningCapability(tx,actor.userId,'FIELDWORK_WRITE',scope,now);
  const review = seat.role !== 'PREPARER' && await planningCapability(tx,actor.userId,'REVIEW_RESOLVE',scope,now);
  if (!await planningCapability(tx,actor.userId,'ENGAGEMENT_READ',scope,now) || (!write && !review)) throw denied();
  const engagement = await tx.engagement.findFirst({where:{firmId:scope.firmId,clientId:scope.clientId,id},
    select:{version:true,state:true,holds:{where:{releasedAt:null},select:{id:true},take:1},client:{select:{status:true}}}});
  if (!engagement || (!canEditTrialBalance(engagement.state) && engagement.state !== "MANAGERIAL_REVIEW") || engagement.holds.length || engagement.client.status !== 'ACTIVE')
    throw blocked('This engagement is not open for professional fieldwork.');
  const ledger = await requireIntakeScope(tx,actor,id,false);
  if (ledger.firmId !== scope.firmId || ledger.clientId !== scope.clientId) throw denied();
  return {scope,role:seat.role,write,review,engagement};
}

export async function planningInvestigations(tx:CompletionTx,actor:CompletionActor,scope:Scope) {
  if (!actor.staff || !await planningCapability(tx,actor.userId,'ADJUSTMENT_MANAGE',scope) &&
    !await planningCapability(tx,actor.userId,'ADJUSTMENT_POST',scope)) return false;
  try {
    const access=await authorizeCurrent(tx,actor,scope.engagementId);
    return access.scope.firmId === scope.firmId && access.scope.clientId === scope.clientId;
  } catch (error) {
    if (error instanceof UiError && [400,403,409].includes(error.getStatus())) return false;
    throw error;
  }
}

export async function nativeInvestigationSubset(actor:CompletionActor, rawId:string, rawQuery:unknown) {
  const id = parse(identifier,rawId);
  parse(z.strictObject({}),rawQuery);
  const read = async (tx:CompletionTx) => {
    const {scope,role,write,review,engagement} = await authorizeCurrent(tx,actor,id);
    const { inputGeneration } = await accountingGeneration(tx,scope);
    const generation = BigInt(inputGeneration);
    const basis = {scope,engagementVersion:engagement.version};
    const groups = [await journals(tx,basis,generation), await movements(tx,basis,generation)];
    return { basis, role, write, review, inputGeneration, data: {
      engagementId:id, nativeInvestigationSubset:true as const,
      nativeEvidenceLinksAvailable:true as const, canOpenGeneralLedger:true,
      evaluatedGroups:[...categories], groups,
    }};
  };
  const first = await db.$transaction(read,{isolationLevel:'RepeatableRead',timeout:15000});
  const current = await db.$transaction(read,{isolationLevel:'RepeatableRead',timeout:15000});
  if (!isDeepStrictEqual(first,current)) throw stale();
  return current.data;
}
