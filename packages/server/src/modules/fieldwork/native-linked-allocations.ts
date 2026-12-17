import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockNativeClient, nativeAllocationAccess } from './native-bookkeeping.js';

type Tx = Prisma.TransactionClient;
type Action = 'SUBMIT' | 'REVIEW';
type Scope = { firmId: string; clientId: string; actorId: string };
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'request.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const stale = () => new UiError(400, 'revision.stale');
const conflict = () => new UiError(400, 'idempotency.conflict');
const id = z.guid().refine(v => v !== '00000000-0000-0000-0000-000000000000').transform(v => v.toLowerCase());
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const nonempty = z.string().trim().min(1).max(2000).refine(v => !v.includes('\0'));
const money = z.string().regex(/^(0|[1-9]\d{0,12})\.\d{6}$/);
const line = z.strictObject({ lineNumber:z.literal(1), targetKind:z.enum(['SALES_INVOICE','PURCHASE_INVOICE']),
  targetOpenItemId:id, amount:money.refine(v => v !== '0.000000'), reversesAllocationLineId:id.nullable() });
const sourceFields = { sourceKind:z.enum(['SALES_CREDIT','PURCHASE_CREDIT']), sourceItemId:id,
  disposition:z.enum(['ALLOCATE','UNALLOCATE']), lines:z.tuple([line]) };
const details = { ...sourceFields, reference:nonempty.pipe(z.string().max(200)), reason:nonempty };
const reviewed = { commandId:id, previewDigest:sha, reviewed:z.literal(true) };
const prepare = z.strictObject({ ...details, commandId:id, previewDigest:z.literal(''), reviewed:z.literal(false).optional() });
const submit = z.strictObject({ ...details, ...reviewed });
const review = z.strictObject({ ...reviewed, submissionId:id, decision:z.enum(['APPROVE','RETURN']), reason:nonempty });
const queryKind = z.strictObject({ kind:z.enum(['SUBMIT','REVIEW']) });
const pageQuery = z.strictObject({ page:z.string().regex(/^(0|[1-9]\d{0,4})$/).transform(Number).pipe(z.number().max(10000)),
  pageSize:z.enum(['10','25','50']).transform(Number) });
const empty = '00000000-0000-0000-0000-000000000000';
const basis = z.object({ ...sourceFields, submissionId:z.literal(empty), digest:sha, periodId:id,
  counterpartyId:id, counterpartyName:nonempty, currency:z.string().regex(/^[A-Z]{3}$/),
  sourceOriginalAmount:money, sourceAvailableAmount:money, targetAvailableAmounts:z.tuple([money]) });
const decisionBasis = basis.extend({ submissionId:id, canApprove:z.boolean(), canReturn:z.literal(true),
  postingBlock:nonempty.nullable() });

function decode<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}

function translate(error: unknown): never {
  if (error instanceof UiError) throw error;
  const e = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  switch (e?.meta?.driverAdapterError?.cause?.originalCode ?? e?.meta?.code ?? e?.code) {
    case '42501': throw deny();
    case '40001': case 'P2034': throw stale();
    case '23514': throw blocked();
    case '22023': throw new UiError(400, 'mapping.invalid');
    case '23505': case 'P2002': throw conflict();
    default: throw error;
  }
}

async function authority(tx: Tx, actor: Actor, clientId: string, action: Action | 'LIST') {
  await requireStaffSession(tx, actor);
  const access = await nativeAllocationAccess(tx,actor,clientId);
  const seat = action === 'REVIEW' ? access.reviewer : action === 'SUBMIT' ? access.maker : access.maker ?? access.reviewer;
  if (!seat || !access.periodId || !access.mandateId) throw deny();
  return { ...access, seat, periodId: access.periodId, epoch: BigInt(actor.generation) };
}
type Authority = Awaited<ReturnType<typeof authority>>;
const scope = (actor: Actor, clientId: string) =>
  ({ firmId: actor.firmId, clientId, actorId: actor.userId });

async function read<T>(actor: Actor, clientId: string, action: Action | 'LIST',
  run: (tx: Tx, s: Scope, access: Authority) => Promise<T>) {
  const view = await db.$transaction(async tx => {
    const access = await authority(tx, actor, clientId, action);
    return { access, data: await run(tx, scope(actor, clientId), access) };
  }, { isolationLevel: 'RepeatableRead' }).catch(translate);
  if (!isDeepStrictEqual(view.access, await authority(db, actor, clientId, action))) throw deny();
  return view.data;
}

async function write<T>(actor: Actor, clientId: string, action: Action,
  run: (tx: Tx, s: Scope, access: Authority) => Promise<T>) {
  const initial = await authority(db, actor, clientId, action);
  return db.$transaction(async tx => {
    // Serialize before command lookup, including same-key replays. The same
    // mutex also serializes conflicting decisions against the same principal.
    await lockNativeClient(tx, actor, clientId);
    const access = await authority(tx, actor, clientId, action);
    if (!isDeepStrictEqual(initial, access)) throw deny();
    const result = await run(tx, scope(actor, clientId), access);
    if (!isDeepStrictEqual(access, await authority(tx, actor, clientId, action))) throw deny();
    return result;
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 }).catch(translate);
}


function retained<T>(schema:z.ZodType<T>, raw:unknown) {
  const value = schema.safeParse(raw);
  if (!value.success) throw blocked();
  return value.data;
}

async function intent(tx:Tx, s:Scope, a:Authority, kind:Action, commandId:string, digest:string, payload:object) {
  const [row] = await tx.$queryRaw<{hash:string}[]>`SELECT public.native_open_item_allocation_intent(
    ${s.firmId}::uuid,${s.clientId}::uuid,${s.actorId}::uuid,${a.epoch}::bigint,${commandId}::uuid,
    ${kind}::text,${digest}::text,${JSON.stringify(payload)}::jsonb) AS hash`;
  return retained(sha,row?.hash);
}

async function storedCommand(tx:Tx,s:Scope,a:Authority,kind:Action,commandId:string,writeIntent?:string) {
  const where = { ...s, commandId };
  const proof = { line:true } as const;
  const [made,decided] = await Promise.all([
    tx.nativeOpenItemAllocationSubmission.findFirst({ where, include:proof }),
    tx.nativeOpenItemAllocationDecision.findFirst({ where, include:{ submission:{ include:proof } } }),
  ]);
  if (made && decided) throw blocked();
  const receipt = kind === 'SUBMIT' ? made : decided;
  if (writeIntent && (made || decided) && receipt?.intentHash !== writeIntent) throw conflict();
  if (!receipt) return null;
  const row = made ?? decided?.submission;
  const item = row?.line;
  if (!row || !item || row.periodId !== a.periodId || item.submissionId !== row.id || item.lineNumber !== 1 ||
      item.targetKind !== row.targetKind || item.targetOpenItemId !== row.targetOpenItemId ||
      item.reversesAllocationLineId !== row.reversesAllocationLineId || !item.amount.eq(row.amount) ||
      decided && (decided.actorId === row.actorId || decided.submissionId !== row.id)) throw blocked();
  const manifest = retained(basis,row.manifest);
  if (manifest.digest !== row.previewDigest || manifest.periodId !== a.periodId ||
      manifest.sourceItemId !== row.sourceItemId || manifest.sourceKind !== row.sourceKind ||
      manifest.lines[0].amount !== row.amount.toFixed(6) || manifest.lines[0].targetOpenItemId !== row.targetOpenItemId ||
      manifest.lines[0].targetKind !== row.targetKind || manifest.disposition !== row.disposition ||
      manifest.lines[0].reversesAllocationLineId !== row.reversesAllocationLineId) throw blocked();
  return { kind, clientId:s.clientId, actorUserId:s.actorId, commandId, submissionId:row.id, decisionId:decided?.id ?? null,
    outcome:decided ? (decided.decision === 'APPROVE' ? 'APPROVED' : 'RETURNED') : 'SUBMITTED',
    previewDigest:receipt.previewDigest, intentHash:receipt.intentHash, sourceKind:row.sourceKind, sourceItemId:row.sourceItemId,
    disposition:row.disposition, reference:row.reference, reason:row.reason, lines:manifest.lines,
    decision:decided?.decision ?? null, decisionReason:decided?.reason ?? null };
}
type Receipt = NonNullable<Awaited<ReturnType<typeof storedCommand>>>;
const brief = ({ commandId,submissionId,outcome,decisionId }:Receipt) => ({ commandId,submissionId,outcome,decisionId });

export function nativeAllocationReceipt(actor:Actor,clientId:string,commandId:string,query:unknown) {
  const { kind } = decode(queryKind,query);
  return read(actor,clientId,kind,async (tx,s,a) => {
    const receipt = await storedCommand(tx,s,a,kind,decode(id,commandId));
    return { found:!!receipt, receipt };
  });
}

export function previewNativeAllocation(actor:Actor,clientId:string,body:unknown) {
  return read(actor,clientId,'SUBMIT',async (tx,s,a) => {
    const c = decode(prepare,body);
    const item = c.lines[0];
    const [row] = await tx.$queryRaw<{value:unknown}[]>`SELECT public.native_open_item_allocation_preview(
      ${s.firmId}::uuid,${clientId}::uuid,${c.sourceKind}::text,${c.sourceItemId}::uuid,
      ${item.targetKind}::text,${item.targetOpenItemId}::uuid,${c.disposition}::text,${c.reference}::text,${c.reason}::text,
      ${item.amount}::numeric,${item.reversesAllocationLineId}::uuid,${s.actorId}::uuid,${a.epoch}::bigint) AS value`;
    const preview = retained(basis,row?.value);
    if (preview.periodId !== a.periodId || preview.sourceKind !== c.sourceKind || preview.sourceItemId !== c.sourceItemId ||
        preview.disposition !== c.disposition || !isDeepStrictEqual(preview.lines,c.lines)) throw blocked();
    return { ...preview, nativeLinkedAllocationOnly:true, clientId };
  });
}

export function submitNativeAllocation(actor:Actor,clientId:string,body:unknown) {
  return write(actor,clientId,'SUBMIT',async (tx,s,a) => {
    const c = decode(submit,body);
    const { sourceKind,sourceItemId,disposition,reference,reason,lines,commandId,previewDigest } = c;
    const payload = { sourceKind,sourceItemId,disposition,reference,reason,lines };
    const hash = await intent(tx,s,a,'SUBMIT',commandId,previewDigest,payload);
    const prior = await storedCommand(tx,s,a,'SUBMIT',commandId,hash);
    if (prior) return brief(prior);
    const item = lines[0];
    const row = await tx.nativeOpenItemAllocationSubmission.create({ data:{
      ...s, id:randomUUID(), actorEpoch:a.epoch, authorityEngagementId:a.seat, commandId, previewDigest,
      sourceKind, sourceItemId, disposition, reference, reason, targetKind:item.targetKind,
      targetOpenItemId:item.targetOpenItemId, amount:item.amount, reversesAllocationLineId:item.reversesAllocationLineId,
    }, select:{id:true} });
    const receipt = await storedCommand(tx,s,a,'SUBMIT',commandId,hash);
    if (!receipt || receipt.submissionId !== row.id) throw blocked();
    return brief(receipt);
  });
}

export function pendingNativeAllocations(actor:Actor,clientId:string,query:unknown) {
  return read(actor,clientId,'REVIEW',async (tx,s,a) => {
    decode(z.strictObject({}),query);
    const rows = await tx.$queryRaw<Array<{id:string;makerId:string;manifest:unknown;intact:boolean}>>`
      SELECT r.id, r."actorId" AS "makerId", r.manifest,
        (r."manifestHash" = encode(sha256(convert_to(r.manifest::text,'UTF8')),'hex')
          AND r."previewDigest" = r.manifest->>'digest' AND l."submissionId" IS NOT NULL) AS intact
      FROM "NativeOpenItemAllocationSubmission" r
      LEFT JOIN "NativeOpenItemAllocationLine" l ON (l."firmId",l."clientId",l."submissionId")=(r."firmId",r."clientId",r.id)
      WHERE (r."firmId",r."clientId",r."periodId")=(${s.firmId}::uuid,${clientId}::uuid,${a.periodId}::uuid)
        AND r."actorId" <> ${s.actorId}::uuid AND NOT EXISTS (
          SELECT 1 FROM "NativeOpenItemAllocationDecision" d WHERE
          (d."firmId",d."clientId",d."submissionId")=(r."firmId",r."clientId",r.id))
      ORDER BY r."createdAt",r.id LIMIT 100`;
    return rows.map(row => {
      const evidence = retained(basis,row.manifest);
      if (!row.intact || evidence.periodId !== a.periodId) throw blocked();
      // Queue uses the submitted digest only. A decision must use the distinct
      // independent, live reviewer digest returned by the single-item preview.
      return { ...evidence, clientId, nativeLinkedAllocationOnly:true, submissionId:row.id, makerId:row.makerId };
    });
  });
}

export function reviewNativeAllocationPreview(actor:Actor,clientId:string,submissionId:string,query:unknown) {
  return read(actor,clientId,'REVIEW',async (tx,s,a) => {
    decode(z.strictObject({}),query);
    const [row] = await tx.$queryRaw<Array<{value:unknown;makerId:string;reference:string;reason:string}>>`
      SELECT r."actorId" AS "makerId",r.reference,r.reason,public.native_open_item_allocation_review_preview(
        ${s.firmId}::uuid,${clientId}::uuid,r.id,${s.actorId}::uuid,${a.epoch}::bigint) AS value
      FROM "NativeOpenItemAllocationSubmission" r WHERE
        (r."firmId",r."clientId",r."periodId",r.id)=(${s.firmId}::uuid,${clientId}::uuid,${a.periodId}::uuid,${decode(id,submissionId)}::uuid)`;
    if (!row || row.makerId === actor.userId) throw deny();
    const evidence = retained(decisionBasis,row.value);
    if (evidence.periodId !== a.periodId || evidence.submissionId !== submissionId ||
        evidence.canApprove !== (evidence.postingBlock === null)) throw blocked();
    return { ...evidence, clientId, nativeLinkedAllocationOnly:true, makerId:row.makerId,
      reference:row.reference, reason:row.reason };
  });
}

export function reviewNativeAllocation(actor:Actor,clientId:string,body:unknown) {
  return write(actor,clientId,'REVIEW',async (tx,s,a) => {
    const c = decode(review,body);
    const { commandId,submissionId,decision,reason,previewDigest } = c;
    const hash = await intent(tx,s,a,'REVIEW',commandId,previewDigest,{ submissionId,decision,reason });
    const prior = await storedCommand(tx,s,a,'REVIEW',commandId,hash);
    if (prior) return brief(prior);
    const row = await tx.nativeOpenItemAllocationDecision.create({ data:{ ...s, id:randomUUID(),
      actorEpoch:a.epoch, authorityEngagementId:a.seat, commandId,submissionId,decision,reason,previewDigest },
      select:{id:true} });
    const receipt = await storedCommand(tx,s,a,'REVIEW',commandId,hash);
    if (!receipt || receipt.decisionId !== row.id) throw blocked();
    return brief(receipt);
  });
}

type History = { allocationLineId:string; submissionId:string; sourceKind:string; sourceItemId:string;
  targetKind:string; targetOpenItemId:string; counterpartyId:string; counterpartyName:string; currency:string;
  originalAmount:string; reversedAmount:string; reversibleAmount:string; reference:string; reason:string;
  manifestHash:string; createdByUserId:string; approvedByUserId:string; approvedAt:Date; intact:boolean };

export function nativeAllocationHistory(actor:Actor,clientId:string,query:unknown) {
  return read(actor,clientId,'LIST',async (tx,s,a) => {
    const { page,pageSize } = decode(pageQuery,query);
    const totals = await tx.$queryRaw<{n:number}[]>`SELECT count(*)::integer AS n FROM "NativeOpenItemAllocationEffect"
      WHERE ("firmId","clientId","periodId")=(${s.firmId}::uuid,${clientId}::uuid,${a.periodId}::uuid) AND disposition='ALLOCATE'`;
    const total = totals[0]?.n;
    if (total === undefined || total < 0) throw blocked();
    const evidence = await tx.$queryRaw<History[]>`
      WITH originals AS (
        SELECT * FROM "NativeOpenItemAllocationEffect" e
        WHERE (e."firmId",e."clientId",e."periodId")=(${s.firmId}::uuid,${clientId}::uuid,${a.periodId}::uuid)
          AND e.disposition='ALLOCATE'
        ORDER BY e."approvedAt" DESC,e."lineId" DESC LIMIT ${pageSize} OFFSET ${page*pageSize}
      )
      SELECT o."lineId" AS "allocationLineId",o."submissionId",o."sourceKind",o."sourceItemId",o."targetKind",o."targetOpenItemId",
        s.manifest->>'counterpartyId' AS "counterpartyId",s.manifest->>'counterpartyName' AS "counterpartyName",
        s.manifest->>'currency' AS currency,o."signedAmount"::text AS "originalAmount",trunc(v.reversed,6)::text AS "reversedAmount",
        trunc(o."signedAmount"-v.reversed,6)::text AS "reversibleAmount",s.reference,s.reason,s."manifestHash",
        s."actorId" AS "createdByUserId", d."actorId" AS "approvedByUserId",o."approvedAt",
        (s."manifestHash"=encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex') AND v.reversed BETWEEN 0 AND o."signedAmount"
          AND s."actorId"<>d."actorId" AND v.proven) AS intact
      FROM originals o
      JOIN "NativeOpenItemAllocationSubmission" s ON (s."firmId",s."clientId",s.id)=(o."firmId",o."clientId",o."submissionId")
      JOIN "NativeOpenItemAllocationDecision" d ON (d."firmId",d."clientId",d.id)=(o."firmId",o."clientId",o."decisionId")
      CROSS JOIN LATERAL (
        SELECT -coalesce(sum(r."signedAmount"),0) AS reversed,coalesce(bool_and(
          (r."sourceItemId",r."targetOpenItemId")=(o."sourceItemId",o."targetOpenItemId") AND r.disposition='UNALLOCATE'),true) AS proven
        FROM "NativeOpenItemAllocationEffect" r WHERE (r."firmId",r."clientId",r."periodId",r."reversesAllocationLineId")
          =(o."firmId",o."clientId",o."periodId",o."lineId")
      ) v ORDER BY o."approvedAt" DESC,o."lineId" DESC`;
    if (evidence.length !== Math.min(pageSize,Math.max(0,total-page*pageSize))) throw blocked();
    const lines = evidence.map(({intact,...row}) => {
      if (!intact || !row.counterpartyId || !row.counterpartyName || !row.currency) throw blocked();
      return row;
    });
    return { nativeLinkedAllocationOnly:true, clientId, page, pageSize, total, bookkeepingActive:true, lines };
  });
}
