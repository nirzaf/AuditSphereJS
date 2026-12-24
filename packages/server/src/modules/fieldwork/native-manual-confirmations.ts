import { appendAssessment, assessmentCommand, assessmentView } from './manual-response-assessments.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { criticalConfirmation, criticalityRationale, latestConfirmationEvidence, outstandingConfirmation } from './completion-confirmations-evidence.js';
import { matchesFieldworkReceipt } from '../../platform/fieldwork-receipt.js';
import { prepareDocumentVersionDownload } from '../../platform/document-downloads.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionAuthority, completionRead, completionWrite, conflict, denied,
  type CompletionActor as Actor, type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';

const invalid = () => new UiError(400, 'request.invalid');
const stale = () => new UiError(409, 'revision.stale', 'Refresh the register and review the current case.');
const guid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i)
  .toLowerCase().refine(s => s !== '00000000-0000-0000-0000-000000000000');
const token = z.string().regex(/^[a-f0-9]{64}$/);
const text = (n: number) => z.string().max(n).refine(s => !/\p{Cs}/u.test(s) &&
  Array.from(s).every(c => c === '\n' || c === '\r' || c === '\t' || !/\p{Cc}/u.test(c))).pipe(z.string().trim().min(1));
const areaCodes = ['CASH_BANK', 'INVENTORY', 'INVESTMENTS', 'LEGAL', 'PAYABLES', 'RECEIVABLES'] as const;
const query = z.strictObject({
  page: z.string().regex(/^(0|[1-9]\d{0,5})$/).transform(Number).pipe(z.number().max(100000)).optional(),
  filter: z.enum(['ALL','OUTSTANDING','CRITICAL']).optional(),
});
const base = {
  procedureId: z.null().optional(), areaCode: z.enum(areaCodes), currency: z.string().regex(/^[A-Z]{3}$/),
  confirmationDate: z.iso.date().refine(v => !v.startsWith('0000')), reviewToken: token, reviewed: z.boolean(),
};
const itemFields = {
  sourceRecordId: text(200), respondent: text(500), contactValidationSource: text(2000),
  bookedSource: z.null().optional(), bookedAmount: z.string().regex(/^-?\d{1,13}(\.\d{1,6})?$/),
};
const single = z.strictObject({ ...base, ...itemFields });
const batch = z.strictObject({ ...base, cases: z.array(z.strictObject(itemFields)).min(1).max(100) });
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('APPROVE'), reviewToken: token, reviewed: z.boolean() }),
  z.strictObject({ action: z.literal('CRITICALITY'), reviewToken: token, reviewed: z.boolean(),
    critical: z.boolean(), rationale: text(4000) }),
]);
const registerShape = z.looseObject({
  createReviewToken: token, canPrepare: z.boolean(), canReview: z.boolean(), canSetCriticality: z.boolean(),
  activationId: guid, engagementVersion: z.number().int(), inputGeneration: z.string(),
});
const detailShape = z.looseObject({
  reviewToken: token, canApprove: z.boolean(), canSetCriticality: z.boolean(),
  current: z.looseObject({ revision: z.string(), status: z.enum(['DRAFT','APPROVED']),
    critical: z.boolean(), criticalityRationale: z.string().nullable() }),
});
type Register = z.infer<typeof registerShape>;
/** R23-D05: once a request is approved for sending, a Critical case stays Critical. The database enforces it too. */
const criticalityFixed = (current: { status: string; critical: boolean }) => current.critical && current.status === 'APPROVED';

function parse<T>(shape: z.ZodType<T>, input: unknown) {
  const parsed = shape.safeParse(input);
  if (!parsed.success) throw invalid();
  return parsed.data;
}

function signedAmount(input: string) {
  const [whole, fraction = ''] = input.replace(/^-/, '').split('.');
  const micros = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  return (input.startsWith('-') && micros ? '-' : '') + String(micros / 1_000_000n) + '.' +
    String(micros % 1_000_000n).padStart(6, '0');
}

const pins = (actor: Actor, ctx: Context) => ({
  ...ctx.scope, activationId: ctx.activationId, engagementVersion: ctx.engagementVersion,
  inputGeneration: ctx.inputGeneration, actorId: actor.userId, actorEpoch: BigInt(actor.generation),
});


async function capabilities(tx: Tx, actor: Actor, ctx: Context) {
  const { firmId, clientId, engagementId } = ctx.scope;
  const [result] = await tx.$queryRaw<{ value: unknown }[]>`
    SELECT public.native_confirmation_register_context(${firmId}::uuid, ${clientId}::uuid,
      ${engagementId}::uuid, ${actor.userId}::uuid, ${BigInt(actor.generation)}::bigint) AS value`;
  const status = registerShape.parse(result?.value);
  if (status.activationId !== ctx.activationId || status.engagementVersion !== ctx.engagementVersion ||
      status.inputGeneration !== String(ctx.inputGeneration)) throw stale();
  return status;
}

async function exactCase(tx: Tx, actor: Actor, ctx: Context, caseId: string) {
  const row = await tx.nativeManualConfirmationCase.findFirst({
    where: { ...ctx.scope, id: caseId, registration: { activationId: ctx.activationId } },
    select: { id: true, areaCode: true, sourceRecordId: true, currency: true, confirmationDate: true, respondent: true,
      bookedAmount: true, contactValidationSource: true, registration: { select: { actorId: true } } },
  });
  if (!row) throw denied();
  const { firmId, clientId, engagementId } = ctx.scope;
  const [result] = await tx.$queryRaw<{ value: unknown }[]>`
    SELECT public.native_confirmation_case_context(${firmId}::uuid, ${clientId}::uuid,
      ${engagementId}::uuid, ${caseId}::uuid, ${actor.userId}::uuid, ${BigInt(actor.generation)}::bigint) AS value`;
  return { row, detail: detailShape.parse(result?.value) };
}

async function fresh<T>(actor: Actor, engagementId: string, operation: (tx: Tx, context: Context, access: Register) =>
  Promise<{ caseId?: string; caseToken?: string; data: T }>) {
  const page = await completionRead(actor, engagementId, async (tx, context) => {
    const access = await capabilities(tx, actor, context);
    return { basis: context.basis, access, ...await operation(tx, context, access) };
  });
  await db.$transaction(async tx => {
    const context = await completionAuthority(tx, actor, engagementId);
    if (context.basis !== page.basis || !isDeepStrictEqual(page.access, await capabilities(tx, actor, context))) throw stale();
    if (page.caseId && (await exactCase(tx, actor, context, page.caseId)).detail.reviewToken !== page.caseToken) throw stale();
  }, { isolationLevel: 'RepeatableRead' });
  return page.data;
}

type Projected = {
  id: string; areaCode: string; sourceRecordId: string; respondent: string; bookedAmount: string;
  currency: string; confirmationDate: string; status: string; critical: boolean; criticalityRationale: string | null;
  ownerId: string; outstanding: boolean;
};
const undispatched = { dispatchedAt: null, monitoring: 'NOT_DISPATCHED' } as const;
export async function confirmationList(actor: Actor, key: string, raw: unknown) {
  const engagementId = parse(guid, key);
  const { page = 0, filter = 'ALL' } = parse(query, raw);
  return fresh(actor, engagementId, async (tx, ctx, access) => {
    const { firmId, clientId } = ctx.scope;
    // Count unresolved critical cases before applying the selected filter and page.
    const [result] = await tx.$queryRaw<{ outstanding: number; rows: Projected[] }[]>`
      WITH cases AS MATERIALIZED (
        SELECT c.id, c."areaCode", c."sourceRecordId", c.respondent, c."bookedAmount"::text AS "bookedAmount",
          c.currency, to_char(c."confirmationDate",'YYYY-MM-DD') AS "confirmationDate", reg."actorId" AS "ownerId",
          coalesce(a.snapshot->>'status','DRAFT') AS status,
          ${criticalConfirmation} AS critical, ${outstandingConfirmation} AS outstanding, ${criticalityRationale} AS "criticalityRationale"
        FROM "NativeManualConfirmationCase" c
        JOIN "NativeManualConfirmationRegistration" reg ON (reg."firmId",reg."clientId",reg."engagementId",reg.id) =
          (c."firmId",c."clientId",c."engagementId",c."registrationId")
        ${latestConfirmationEvidence}
        WHERE (c."firmId",c."clientId",c."engagementId",reg."activationId") =
          (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${ctx.activationId}::uuid)
      ), selected AS (
        SELECT * FROM cases WHERE (NOT ${filter === 'CRITICAL'}::boolean OR critical)
          AND (NOT ${filter === 'OUTSTANDING'}::boolean OR outstanding)
        ORDER BY "areaCode" COLLATE "C", respondent COLLATE "C", id LIMIT 26 OFFSET ${page * 25}
      ) SELECT (SELECT count(*)::int FROM cases WHERE critical AND outstanding) AS outstanding,
        coalesce(jsonb_agg(to_jsonb(s) ORDER BY "areaCode" COLLATE "C", respondent COLLATE "C", id),'[]'::jsonb) AS rows
        FROM selected s`;
    if (!result) throw blocked();
    const editable = ctx.prepare && !ctx.obstacle;
    return { data: { nativeManualPreDispatchOnly: true, engagementId, page, currency: ctx.currency,
      hasMore: result.rows.length > 25, outstandingCritical: result.outstanding, areaCodes,
      items: result.rows.slice(0, 25).map(row => ({ ...row, ...undispatched })),
      createReviewToken: access.createReviewToken, canPrepare: editable && access.canPrepare,
      canReview: editable && access.canReview, canSetCriticality: editable && access.canSetCriticality } };
  });
}

export async function confirmationDetail(actor: Actor, key: string, caseKey: string, raw: unknown) {
  parse(z.strictObject({}), raw);
  const engagementId = parse(guid, key), caseId = parse(guid, caseKey);
  return fresh(actor, engagementId, async (tx, ctx, access) => {
    const { row, detail } = await exactCase(tx, actor, ctx, caseId);
    const { contactValidationSource, registration, ...identity } = row;
    const preparedByMe = registration.actorId === actor.userId, editable = ctx.prepare && !ctx.obstacle;
    const { status, critical, criticalityRationale } = detail.current;
    return { caseId, caseToken: detail.reviewToken, data: { nativeManualPreDispatchOnly: true,
      case: { ...identity, ...undispatched, confirmationDate: row.confirmationDate.toISOString().slice(0,10),
        bookedAmount: row.bookedAmount.toFixed(6), ownerId: registration.actorId, status, critical, criticalityRationale },
      reviewToken: detail.reviewToken, contactValidationSource, preparedByMe, dispatchReference: null,
      assessment: await assessmentView(tx, actor, ctx, caseId, detail.current, access),
      responses: null, alternatives: null, closure: null, bookedSource: null,
      canApprove: editable && !preparedByMe && access.canReview && detail.canApprove,
      canSetCriticality: editable && access.canSetCriticality && detail.canSetCriticality && !criticalityFixed(detail.current),
    } };
  });
}

type Entry = z.infer<typeof single> | z.infer<typeof batch>;
function register(actor: Actor, engagementId: string, input: Entry) {
  const { areaCode, currency, reviewToken } = input;
  const confirmationDate = new Date(input.confirmationDate + 'T00:00:00.000Z');
  const items = ('cases' in input ? input.cases : [input]).map(item => ({
    sourceRecordId: item.sourceRecordId, respondent: item.respondent,
    contactValidationSource: item.contactValidationSource, bookedAmount: signedAmount(item.bookedAmount),
  }));
  return completionWrite(actor, engagementId, async (tx, ctx) => {
    const access = await capabilities(tx, actor, ctx);
    if (!ctx.prepare || !access.canPrepare) throw denied();
    if (ctx.obstacle) throw blocked(ctx.obstacle);
    if (!input.reviewed || reviewToken !== access.createReviewToken) throw stale();
    if (currency !== ctx.currency) throw invalid();
    const sources = items.map(item => item.sourceRecordId);
    if (new Set(sources).size !== items.length || await tx.nativeManualConfirmationCase.findFirst({
      where: { ...ctx.scope, areaCode, confirmationDate, sourceRecordId: { in: sources } }, select: { id: true },
    })) throw conflict();
    // The database materializes every ordinal in this transaction, after
    // validating the current preparation authority and register fingerprint.
    const retained = await tx.nativeManualConfirmationRegistration.create({
      data: { id: randomUUID(), ...pins(actor, ctx), areaCode, currency, confirmationDate, reviewToken, reviewed: true, items },
      select: { id: true, caseCount: true, totalBookedAmount: true },
    });
    const rows = await tx.nativeManualConfirmationCase.findMany({
      where: { ...ctx.scope, registrationId: retained.id }, orderBy: { ordinal: 'asc' },
      select: { id: true, sourceRecordId: true, bookedAmount: true },
    });
    if (retained.caseCount !== items.length || rows.length !== items.length ||
        rows.some((row, i) => row.sourceRecordId !== sources[i] || row.bookedAmount.toFixed(6) !== items[i].bookedAmount))
      throw blocked('Confirmation items were not retained together.');
    return { areaCode, createdCount: rows.length, totalBookedAmount: retained.totalBookedAmount.toFixed(6),
      cases: rows.map(row => ({ confirmationCaseId: row.id, status: 'DRAFT' as const })) };
  });
}

export async function createConfirmation(actor: Actor, key: string, raw: unknown) {
  const result = await register(actor, parse(guid, key), parse(single, raw));
  return result.cases[0];
}

export function createConfirmationBatch(actor: Actor, key: string, raw: unknown) {
  return register(actor, parse(guid, key), parse(batch, raw));
}

export async function recordConfirmationAction(actor: Actor, key: string, caseKey: string, raw: unknown) {
  const engagementId = parse(guid, key), caseId = parse(guid, caseKey), input = parse(action, raw);
  return completionWrite(actor, engagementId, async (tx, ctx) => {
    const access = await capabilities(tx, actor, ctx);
    if (!ctx.prepare || !(input.action === 'APPROVE' ? access.canReview : access.canSetCriticality)) throw denied();
    if (ctx.obstacle) throw blocked(ctx.obstacle);
    const { row, detail } = await exactCase(tx, actor, ctx, caseId);
    if (input.action === 'APPROVE' && row.registration.actorId === actor.userId) throw denied();
    if (!input.reviewed || detail.reviewToken !== input.reviewToken) throw stale();
    if (input.action === 'APPROVE' && (!detail.canApprove || detail.current.status !== 'DRAFT')) throw blocked();
    if (input.action === 'CRITICALITY' && !detail.canSetCriticality) throw denied();
    if (input.action === 'CRITICALITY' && !input.critical && criticalityFixed(detail.current))
      throw blocked('This Critical request is approved for sending, so it stays Critical.');
    await tx.nativeManualConfirmationAction.create({
      data: { id: randomUUID(), ...pins(actor, ctx), caseId, action: input.action, reviewed: true, reviewToken: input.reviewToken,
        critical: input.action === 'CRITICALITY' ? input.critical : null,
        rationale: input.action === 'CRITICALITY' ? input.rationale : null },
      select: { id: true },
    });
    return true;
  });
}

export async function recordSourceConfirmationCriticality(actor: Actor, caseKey: string, raw: unknown) {
  const caseId=parse(guid,caseKey);
  const body=parse(z.strictObject({critical:z.boolean(),rationale:text(4000),reviewed:z.literal(true),reviewToken:token}),raw);
  if (!actor.staff) throw denied();
  const row=await db.nativeManualConfirmationCase.findFirst({where:{id:caseId,firmId:actor.firmId},select:{engagementId:true}});
  if (!row) throw denied();
  return recordConfirmationAction(actor,row.engagementId,caseId,{action:'CRITICALITY',...body});
}

export function recordManualAssessment(actor: Actor, key: string, caseKey: string, raw: unknown) {
  const engagementId = parse(guid, key), caseId = parse(guid, caseKey), input = parse(assessmentCommand, raw);
  return completionWrite(actor, engagementId, async (tx, ctx) => {
    const access = await capabilities(tx, actor, ctx);
    if (!ctx.prepare || !(input.action === 'OBSERVE' ? access.canPrepare : access.canReview)) throw denied();
    if (ctx.obstacle) throw blocked(ctx.obstacle);
    const { row, detail } = await exactCase(tx, actor, ctx, caseId);
    if (detail.reviewToken !== input.reviewToken) throw stale();
    return appendAssessment(tx, actor, ctx, row, detail.current, input);
  });
}

const downloadRequest = z.strictObject({
  reviewToken: token, revision: z.int().positive(), headRevision: z.int().positive(), documentVersionId: guid, sha256: token,
});

export async function confirmationOriginal(actor: Actor, key: string, caseKey: string, raw: unknown) {
  const engagementId = parse(guid, key), caseId = parse(guid, caseKey), input = parse(downloadRequest, raw);
  const resolve = () => fresh(actor, engagementId, async (tx, ctx, access) => {
    if (!access.canPrepare && !access.canReview) throw denied();
    const { detail } = await exactCase(tx, actor, ctx, caseId);
    if (detail.reviewToken !== input.reviewToken) throw stale();
    const view = await assessmentView(tx, actor, ctx, caseId, detail.current, access);
    if (!view || view.revision !== input.headRevision) throw stale();
    const entry = [view, ...view.history].find(item => item.revision === input.revision);
    const receipt = entry?.source?.original;
    if (!receipt || !entry?.preparerId || receipt.documentVersionId !== input.documentVersionId ||
        receipt.sha256 !== input.sha256 || !await matchesFieldworkReceipt(tx, ctx.scope, entry.preparerId, receipt)) throw stale();
    const version = await tx.documentVersion.findFirst({
      where: { id: receipt.documentVersionId, engagementId, sha256: receipt.sha256 }, select: { documentId: true },
    });
    if (!version) throw stale();
    return { caseId, caseToken: detail.reviewToken, data: version.documentId };
  });
  const documentId = await resolve();
  const file = await prepareDocumentVersionDownload(actor.userId, documentId, input.documentVersionId);
  try {
    if (file.engagementId !== engagementId || file.sha256 !== input.sha256 || await resolve() !== documentId) throw stale();
    return { file, revision: input.revision };
  } catch (error) {
    file.stream.destroy();
    await file.finish(false);
    throw error;
  }
}
