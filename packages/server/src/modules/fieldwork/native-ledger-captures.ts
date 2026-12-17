import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockNativeClient, nativeCaptureAccess } from './native-bookkeeping.js';

type Tx = Prisma.TransactionClient;
type Scope = { firmId: string; clientId: string; actorId: string };
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'request.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const stale = () => new UiError(400, 'revision.stale');
const conflict = () => new UiError(400, 'idempotency.conflict');
const id = z.guid().refine(v => v !== '00000000-0000-0000-0000-000000000000').transform(v => v.toLowerCase());
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const nonempty = z.string().trim().min(1).max(2000).refine(v => !v.includes('\0'));
const text = (limit:number) => nonempty.pipe(z.string().max(limit));
const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(v => BigInt(v) <= 9223372036854775807n);
const identity = { requestId:id, clientId:id, engagementId:id, periodLedgerReviewed:z.literal(true), evidenceReference:text(2000) };
const tb = {
  ...identity, periodId:id, expectedPeriodRevision:revision, asOfDate:z.iso.date().refine(v => !v.startsWith('0000')),
  legalEntityKey:text(200), allowActivityOnly:z.boolean(),
};
const gl = { ...identity, trialBalanceDatasetId:id, expectedTrialBalanceSourceHash:sha };
const consent = { reviewed:z.literal(true), reviewBasis:sha };
const before = { reviewed:z.literal(false), reviewBasis:z.null().optional() };
const tbPreview = z.strictObject({ ...tb, ...before });
const tbSeal = z.strictObject({ ...tb, ...consent });
const glPreview = z.strictObject({ ...gl, ...before });
const glSeal = z.strictObject({ ...gl, ...consent });
const lookup = z.strictObject({ kind:z.enum(['TB','GL']) });
type Kind = z.infer<typeof lookup>['kind'];
type TB = z.infer<typeof tbPreview> | z.infer<typeof tbSeal>;
type GL = z.infer<typeof glPreview> | z.infer<typeof glSeal>;
type Seal = z.infer<typeof tbSeal> | z.infer<typeof glSeal>;
const hash = (bytes:string) => createHash('sha256').update(bytes, 'utf8').digest('hex');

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

async function authority(tx:Tx, actor:Actor, clientId:string) {
  await requireStaffSession(tx,actor);
  const access = await nativeCaptureAccess(tx,actor,clientId);
  if (!access) throw deny();
  if (access.blocked) throw blocked();
  return { ...access, epoch:BigInt(actor.generation) };
}
type Authority = Awaited<ReturnType<typeof authority>>;
const scope = (actor: Actor, clientId: string) =>
  ({ firmId: actor.firmId, clientId, actorId: actor.userId });

async function read<T>(actor: Actor, clientId: string,
  run: (tx: Tx, s: Scope, access: Authority) => Promise<T>) {
  const view = await db.$transaction(async tx => {
    const access = await authority(tx, actor, clientId);
    return { access, data: await run(tx, scope(actor, clientId), access) };
  }, { isolationLevel: 'RepeatableRead' }).catch(translate);
  if (!isDeepStrictEqual(view.access, await authority(db, actor, clientId))) throw deny();
  return view.data;
}

async function write<T>(actor: Actor, clientId: string,
  run: (tx: Tx, s: Scope, access: Authority) => Promise<T>) {
  const initial = await authority(db, actor, clientId);
  return db.$transaction(async tx => {
    // Acquire the same per-client lock as journal writers before checking
    // request ownership or comparing the latest ledger with a preview.
    await lockNativeClient(tx, actor, clientId);
    const access = await authority(tx, actor, clientId);
    if (!isDeepStrictEqual(initial, access)) throw deny();
    const result = await run(tx, scope(actor, clientId), access);
    if (!isDeepStrictEqual(access, await authority(tx, actor, clientId))) throw deny();
    return result;
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 }).catch(translate);
}

function verifyScope(s:Scope, access:Authority, c:TB | GL) {
  if (c.clientId !== s.clientId || c.engagementId !== access.seat) throw deny();
  if ('periodId' in c) {
    if (c.periodId !== access.period.id) throw deny();
    if (BigInt(c.expectedPeriodRevision) !== access.period.revision) throw stale();
    if (c.asOfDate < access.period.startDate.toISOString().slice(0,10) ||
        c.asOfDate > access.period.endDate.toISOString().slice(0,10)) throw blocked();
  }
}

const facts = z.object({
  sourceIdentityHash:sha, manifestHash:sha, generatedRowsHash:sha, reviewBasis:sha,
  bookScope:z.literal('PERIOD_LEDGER_NO_BOOK'), currency:z.string().regex(/^[A-Z]{3}$/),
  postingSequence:z.string().regex(/^(0|[1-9]\d{0,18})$/),
});
const amount = z.string().regex(/^(0|[1-9]\d{0,28})(?:\.\d{1,6})?$/);
const count = z.number().int().min(1).max(250000);
const tbFacts = facts.extend({ rowCount:count,activityOnly:z.boolean() });
const glFacts = facts.extend({
  transactionCount:count, lineCount:count, totalDebit:amount, totalCredit:amount,
  originKind:z.literal('NATIVE_LEDGER'), trialBalanceDatasetId:id, periodId:id,
  asOfDate:z.iso.date(), legalEntityKey:text(200),
  nativeOpening:z.object({ openingId:id, manifestHash:sha }), unavailableMetadata:z.array(text(2000)).max(100),
});
function confirmed<T>(schema:z.ZodType<T>,value:unknown) {
  const result=schema.safeParse(value);
  if (!result.success) throw blocked();
  return result.data;
}

export function previewNativeTrialBalance(actor:Actor, clientId:string, body:unknown) {
  const c = decode(tbPreview,body);
  return read(actor,clientId,async(tx,s,a)=>{
    verifyScope(s,a,c);
    const [row] = await tx.$queryRaw<{value:unknown}[]>`SELECT public.native_tb_capture_preview(
      ${s.firmId}::uuid,${clientId}::uuid,${a.seat}::uuid,${s.actorId}::uuid,${a.epoch}::bigint,${c.requestId}::uuid,
      ${c.periodId}::uuid,${BigInt(c.expectedPeriodRevision)}::bigint,${c.asOfDate}::date,
      ${c.legalEntityKey}::text,${c.evidenceReference}::text,${c.allowActivityOnly}::boolean) AS value`;
    const value=confirmed(tbFacts.extend({trialBalance:z.object({rows:z.array(z.unknown()),fromDate:z.iso.date(),toDate:z.iso.date()}).passthrough()}),row?.value);
    if (value.currency!==a.period.currency || value.rowCount!==value.trialBalance.rows.length ||
        value.trialBalance.fromDate!==a.period.startDate.toISOString().slice(0,10) ||
        value.trialBalance.toDate!==c.asOfDate || (value.activityOnly && !c.allowActivityOnly)) throw blocked();
    return {value};
  });
}

export function previewNativeGeneralLedger(actor:Actor, clientId:string, body:unknown) {
  const c=decode(glPreview,body);
  return read(actor,clientId,async(tx,s,a)=>{
    verifyScope(s,a,c);
    const [row]=await tx.$queryRaw<{value:unknown}[]>`SELECT public.native_gl_capture_preview(
      ${s.firmId}::uuid,${clientId}::uuid,${a.seat}::uuid,${s.actorId}::uuid,${a.epoch}::bigint,${c.requestId}::uuid,
      ${c.trialBalanceDatasetId}::uuid,${c.expectedTrialBalanceSourceHash}::text,${c.evidenceReference}::text) AS value`;
    const value=confirmed(glFacts.extend({rows:z.array(z.unknown())}),row?.value);
    if (value.currency!==a.period.currency || value.periodId!==a.period.id ||
        value.trialBalanceDatasetId!==c.trialBalanceDatasetId || value.rows.length!==value.lineCount ||
        value.totalDebit!==value.totalCredit || value.transactionCount>value.lineCount) throw blocked();
    return {value};
  });
}

const captureSource = (s:Scope,a:Authority) =>
  ({firmId:s.firmId,clientId:s.clientId,periodId:a.period.id,engagementId:a.seat});
type Capture = Prisma.NativeLedgerSourceCaptureGetPayload<Record<string,never>>;

async function retained(tx:Tx, s:Scope, a:Authority, source:Capture, artifact=false) {
  const [current] = await tx.$queryRaw<{valid:boolean}[]>`SELECT public.native_ledger_capture_current(
    ${s.firmId}::uuid,${s.clientId}::uuid,${a.seat}::uuid,${s.actorId}::uuid,${a.epoch}::bigint,${source.id}::uuid) AS valid`;
  if (typeof current?.valid !== 'boolean' || source.clientId!==s.clientId || source.firmId!==s.firmId ||
      source.engagementId!==a.seat || source.periodId!==a.period.id || source.periodRevision!==a.period.revision ||
      !['TB','GL'].includes(source.kind) || source.currency!==a.period.currency ||
      hash(source.manifestJson)!==source.manifestHash || hash(source.generatedRowsJson)!==source.generatedRowsHash) throw blocked();
  const {sourceIdentityHash,generatedRowsHash,manifestHash}=source;
  const provenance=confirmed(facts,source.previewJson);
  if (provenance.sourceIdentityHash!==sourceIdentityHash || provenance.manifestHash!==manifestHash ||
      provenance.generatedRowsHash!==generatedRowsHash || provenance.reviewBasis!==source.reviewBasis ||
      provenance.currency!==source.currency || provenance.postingSequence!==source.postingSequence.toString()) throw blocked();
  const proof={sourceIdentityHash,generatedRowsHash,manifestHash,isCurrent:current.valid,
    currentnessBlocker:current.valid ? null : 'The current native ledger and opening no longer match this retained source.'};
  if (artifact) return {
    ...proof, ...(source.kind==='TB' ? {datasetId:source.id,fileName:'auditsphere-native-tb-'+source.id+'.json'}
      : {importBatchId:source.id,fileName:'native-gl-'+source.id+'.json'}),
    contentType:'application/json', generatedRowsJson:source.generatedRowsJson, manifestJson:source.manifestJson,
  };
  const shared={...proof,clientId:source.clientId,engagementId:source.engagementId,periodId:source.periodId,
    legalEntityKey:source.legalEntityKey,asOfDate:source.asOfDate.toISOString().slice(0,10),
    capturedByUserId:source.actorId, createdAt:source.createdAt.toISOString(),bookScope:provenance.bookScope};
  if (source.kind==='TB') {
    const basis=confirmed(tbFacts,source.previewJson);
    if (basis.rowCount!==source.rowCount || basis.activityOnly!==source.activityOnly) throw blocked();
    return {...shared,datasetId:source.id,sourceKind:'Native',activityOnly:source.activityOnly,rowCount:source.rowCount,
      validationStatus:'Pending',nativeCaptureOnly:true};
  }
  const basis=confirmed(glFacts,source.previewJson);
  if (basis.trialBalanceDatasetId!==source.trialBalanceCaptureId || basis.periodId!==source.periodId ||
      basis.asOfDate!==shared.asOfDate || basis.legalEntityKey!==shared.legalEntityKey ||
      basis.lineCount!==source.rowCount || basis.transactionCount!==source.transactionCount ||
      basis.nativeOpening.openingId!==source.openingId || basis.nativeOpening.manifestHash!==source.openingManifestHash ||
      basis.totalDebit!==basis.totalCredit || source.activityOnly) throw blocked();
  return {...shared,importBatchId:source.id,status:'SEALED',originKind:basis.originKind,
    trialBalanceDatasetId:basis.trialBalanceDatasetId,currency:basis.currency,transactionCount:basis.transactionCount,
    lineCount:basis.lineCount,totalDebit:basis.totalDebit,totalCredit:basis.totalCredit,postingSequence:basis.postingSequence,
    nativeOpening:basis.nativeOpening,unavailableMetadata:basis.unavailableMetadata,nativeCaptureOnly:true};
}

function view(kind:Kind, artifact:boolean) {
  return (actor:Actor,clientId:string,captureId:string,query:unknown) => {
    decode(z.strictObject({}),query);
    return read(actor,clientId,async(tx,s,a)=>{
      const source=await tx.nativeLedgerSourceCapture.findFirst({where:{...captureSource(s,a),kind,id:captureId}});
      if (!source) throw deny();
      return retained(tx,s,a,source,artifact);
    });
  };
}
export const viewNativeTrialBalance=view('TB',false);
export const nativeTrialBalanceArtifact=view('TB',true);
export const viewNativeGeneralLedger=view('GL',false);
export const nativeGeneralLedgerArtifact=view('GL',true);

export function nativeLedgerCaptureReceipt(actor:Actor,clientId:string,requestId:string,query:unknown) {
  const {kind}=decode(lookup,query);
  return read(actor,clientId,async(tx,s,a)=>{
    const source=await tx.nativeLedgerSourceCapture.findFirst({where:{
      ...captureSource(s,a),kind,requestId,actorId:s.actorId,
    }});
    return source ? {found:true,receipt:{value:await retained(tx,s,a,source)}} : {found:false,receipt:null};
  });
}

function seal(actor:Actor,clientId:string,c:Seal) {
  return write(actor,clientId,async(tx,s,a)=>{
    verifyScope(s,a,c);
    const ref = 'trialBalanceDatasetId' in c ? await tx.nativeLedgerSourceCapture.findFirst({
      where:{...captureSource(s,a),kind:'TB',id:c.trialBalanceDatasetId},
      select:{id:true,asOfDate:true,legalEntityKey:true,sourceIdentityHash:true,activityOnly:true},
    }) : null;
    if ('trialBalanceDatasetId' in c && !ref) throw deny();
    if (ref && (ref.activityOnly || !('expectedTrialBalanceSourceHash' in c) ||
        ref.sourceIdentityHash!==c.expectedTrialBalanceSourceHash)) throw blocked();
    const input = {
      ...captureSource(s,a),actorId:s.actorId,actorEpoch:a.epoch,requestId:c.requestId,
      periodRevision:a.period.revision,kind:'asOfDate' in c ? 'TB' : 'GL',
      asOfDate:'asOfDate' in c ? new Date(c.asOfDate+'T00:00:00.000Z') : ref!.asOfDate,
      legalEntityKey:'legalEntityKey' in c ? c.legalEntityKey : ref!.legalEntityKey,
      allowActivityOnly:'allowActivityOnly' in c && c.allowActivityOnly,
      trialBalanceCaptureId:ref?.id ?? null,expectedTbSourceHash:ref?.sourceIdentityHash ?? null,
      evidenceReference:c.evidenceReference,reviewed:true,reviewBasis:c.reviewBasis,
    };
    const existing=await tx.nativeLedgerSourceCapture.findFirst({where:{
      firmId:s.firmId,actorId:s.actorId,requestId:c.requestId,
    },select:{id:true}});
    if (existing) {
      const exact=await tx.nativeLedgerSourceCapture.findFirst({where:{...input,id:existing.id}});
      if (!exact) throw conflict();
      return {value:await retained(tx,s,a,exact)};
    }
    const saved=await tx.nativeLedgerSourceCapture.create({data:{...input,id:randomUUID()}});
    const value=await retained(tx,s,a,saved);
    if (!value.isCurrent) throw stale();
    return {value};
  });
}
export function sealNativeTrialBalance(actor:Actor,clientId:string,body:unknown) {
  return seal(actor,clientId,decode(tbSeal,body));
}
export function sealNativeGeneralLedger(actor:Actor,clientId:string,body:unknown) {
  return seal(actor,clientId,decode(glSeal,body));
}
