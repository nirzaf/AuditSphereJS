import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockNativeClient, nativeSettlementAccess } from './native-bookkeeping.js';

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
const money = z.string().regex(/^(0|[1-9]\d{0,12})(?:\.\d{1,6})?$/).transform(value=>{
  const [whole,fraction='']=value.split('.');
  return whole+'.'+fraction.padEnd(6,'0');
});
const sourceKind = z.enum(['SALES_RECEIPT','SUPPLIER_PAYMENT']);
const postingDate = z.iso.date().refine(v => !v.startsWith('0000'));
const options = z.strictObject({ postingDate, sourceKind });
const caption = (n:number) => nonempty.pipe(z.string().max(n));
const fields = { periodId:id, counterpartyId:id, sourceKind, journalNumber:caption(100), description:caption(1000),
  postingDate, cashAccountCode:caption(100), amount:money.refine(v => v !== '0.000000'),
  reference:caption(200), evidenceReference:caption(1000) };
const preview = z.strictObject({ ...fields, commandId:id, previewDigest:z.literal(''), reviewed:z.boolean().optional() });
const save = z.strictObject({ ...fields, commandId:id, previewDigest:sha, reviewed:z.literal(true) });
const snapshot = z.object({ ...fields, clientId:id, currency:z.string().regex(/^[A-Z]{3}$/),
  controlAccountCode:caption(100), digest:sha });
type DraftInput = z.infer<typeof save> | z.infer<typeof preview>;
const payload = (c:DraftInput) => ({ periodId:c.periodId, counterpartyId:c.counterpartyId, sourceKind:c.sourceKind,
  journalNumber:c.journalNumber, description:c.description, postingDate:c.postingDate, cashAccountCode:c.cashAccountCode,
  amount:c.amount, reference:c.reference, evidenceReference:c.evidenceReference });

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
  const access = await nativeSettlementAccess(tx,actor,clientId);
  if (!access) throw deny();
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
    // Serialize before command lookup, including same-key replays. The same
    // mutex protects journal numbers, role assignments and external references.
    await lockNativeClient(tx, actor, clientId);
    const access = await authority(tx, actor, clientId);
    if (!isDeepStrictEqual(initial, access)) throw deny();
    const result = await run(tx, scope(actor, clientId), access);
    if (!isDeepStrictEqual(access, await authority(tx, actor, clientId))) throw deny();
    return result;
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 }).catch(translate);
}


function retained<T>(schema:z.ZodType<T>, raw:unknown) {
  const value = schema.safeParse(raw);
  if (!value.success) throw blocked();
  return value.data;
}

async function intent(tx:Tx,s:Scope,a:Authority,c:DraftInput,digest:string) {
  const [row] = await tx.$queryRaw<{hash:string}[]>`SELECT public.native_manual_settlement_intent(
    ${s.firmId}::uuid,${s.clientId}::uuid,${s.actorId}::uuid,${a.epoch}::bigint,${c.commandId}::uuid,
    ${digest}::text,${JSON.stringify(payload(c))}::jsonb) AS hash`;
  return retained(sha,row?.hash);
}

export function nativeSettlementOptions(actor:Actor,clientId:string,query:unknown) {
  return read(actor,clientId,async (tx,s,a)=>{
    const {postingDate,sourceKind} = decode(options,query);
    const where = {firmId:s.firmId,clientId};
    const {period} = a;
    const day = new Date(postingDate);
    if (day < period.startDate || day > period.endDate) throw blocked();
    const charts = await tx.clientLedgerChart.findMany({ where:{ ...where, status:'APPROVED',
      effectiveFrom:{lte:day}, OR:[{effectiveTo:null},{effectiveTo:{gte:day}}] }, take:2,
      select:{id:true,publicationDigest:true,publishedAt:true,createdByUserId:true,publishedByUserId:true} });
    const chart = charts[0];
    if (charts.length!==1 || !chart?.publicationDigest || !chart.publishedAt || chart.publishedAt>new Date() ||
        !chart.publishedByUserId || chart.publishedByUserId===chart.createdByUserId) throw blocked();
    const kind = sourceKind === 'SALES_RECEIPT' ? 'CUSTOMER' : 'SUPPLIER';
    const candidates = await tx.nativeBookkeepingCounterparty.findMany({ where:{ ...where,role:{in:[kind,'BOTH']} },
      select:{id:true,role:true,displayName:true,amendments:{where:{decision:{is:{decision:'APPROVE'}}},
        orderBy:{revision:'desc'},take:1,select:{displayName:true}}}, orderBy:{id:'asc'},take:501 });
    const counterparties = candidates.map(p=>({id:p.id,role:p.role,displayName:p.amendments[0]?.displayName ?? p.displayName}))
      .sort((l,r)=>l.displayName<r.displayName ? -1 : l.displayName>r.displayName ? 1 : 0);
    const cashAccounts = await tx.$queryRaw<{accountCode:string;accountName:string}[]>`
      SELECT x."accountCode",x."accountName" FROM "ClientLedgerAccount" x
      WHERE (x."firmId",x."clientId",x."chartId")=(${s.firmId}::uuid,${clientId}::uuid,${chart.id}::uuid)
      AND x.status='ACTIVE' AND x."isPosting" AND x."accountType"='ASSET'
      AND NOT public.native_operational_control_account(x."firmId",x."clientId",x."chartId",x.id,${postingDate}::date)
      ORDER BY x."accountCode" COLLATE "C",x.id LIMIT 501`;
    if (cashAccounts.length>500 || counterparties.length>500) throw blocked();
    return { nativeSettlementDraftOnly:true, clientId,sourceKind,postingDate,periods:[{id:period.id,code:period.periodCode,
      startDate:period.startDate.toISOString().slice(0,10),endDate:period.endDate.toISOString().slice(0,10),currency:period.currency}],
      counterparties,cashAccounts };
  });
}

export function previewNativeSettlement(actor:Actor,clientId:string,body:unknown) {
  return read(actor,clientId,async (tx,s,a)=>{
    const c = decode(preview,body);
    if (c.periodId !== a.period.id) throw deny();
    const [row] = await tx.$queryRaw<{value:unknown}[]>`SELECT public.native_manual_settlement_preview(
      ${s.firmId}::uuid,${clientId}::uuid,${s.actorId}::uuid,${a.epoch}::bigint,${c.commandId}::uuid,
      ${c.periodId}::uuid,${c.counterpartyId}::uuid,${c.sourceKind}::text,${c.journalNumber}::text,
      ${c.description}::text,${c.postingDate}::date,${c.cashAccountCode}::text,${c.amount}::numeric,
      ${c.reference}::text,${c.evidenceReference}::text) AS value`;
    const saved = retained(snapshot,row?.value);
    if (saved.clientId!==clientId || saved.currency!==a.period.currency ||
        !isDeepStrictEqual(payload({...c,...saved}),payload(c))) throw blocked();
    return { view:{nativeSettlementDraftOnly:true,...saved}, intentHash:await intent(tx,s,a,c,saved.digest) };
  });
}

async function recover(tx:Tx,s:Scope,a:Authority,commandId:string) {
  const row=await tx.nativeManualSettlementDraft.findFirst({ where:{...s,commandId},
    include:{lines:{orderBy:{lineNumber:'asc'}}} });
  if (!row) return null;
  const [dr,cr]=row.lines;
  const view=retained(snapshot,row.manifest);
  const sales=row.sourceKind==='SALES_RECEIPT';
  if (row.status!=='DRAFT' || row.revision!==1n || row.periodId!==a.period.id ||
      row.currency!==a.period.currency || view.clientId!==s.clientId || view.periodId!==row.periodId ||
      view.sourceKind!==row.sourceKind || view.digest!==row.previewDigest || view.amount!==row.amount.toFixed(6) ||
      view.journalNumber!==row.journalNumber || view.description!==row.description ||
      view.postingDate!==row.postingDate.toISOString().slice(0,10) || view.reference!==row.reference ||
      view.evidenceReference!==row.evidenceReference || view.counterpartyId!==row.counterpartyId ||
      row.lines.length!==2 || !dr || !cr || dr.lineNumber!==1 || cr.lineNumber!==2 ||
      !dr.debit.eq(row.amount) || !dr.credit.isZero() || !cr.debit.isZero() || !cr.credit.eq(row.amount) ||
      (sales ? dr : cr).accountId!==row.cashAccountId || (sales ? cr : dr).accountId!==row.controlAccountId ||
      (sales ? dr : cr).accountCode!==view.cashAccountCode || (sales ? cr : dr).accountCode!==view.controlAccountCode)
    throw blocked();
  return { intentHash:row.intentHash, receipt:{commandId,journalId:row.journalId,outcome:'DRAFT' as const},
    draft:{journalId:row.journalId,journalNumber:row.journalNumber,postingDate:view.postingDate,
      description:row.description,status:'DRAFT' as const,revision:'1',
      lines:row.lines.map(l=>({lineNumber:l.lineNumber,accountCode:l.accountCode,accountName:l.accountName,
        debit:l.debit.toFixed(6),credit:l.credit.toFixed(6)}))} };
}

export function draftNativeSettlement(actor:Actor,clientId:string,body:unknown) {
  return write(actor,clientId,async (tx,s,a)=>{
    const c=decode(save,body);
    if (c.periodId!==a.period.id) throw deny();
    const hash=await intent(tx,s,a,c,c.previewDigest);
    const prior=await recover(tx,s,a,c.commandId);
    if (prior) {
      if (prior.intentHash!==hash) throw conflict();
      return prior.receipt;
    }
    const row=await tx.nativeManualSettlementDraft.create({data:{...s,id:randomUUID(),actorEpoch:a.epoch,
      authorityEngagementId:a.seat,...c,postingDate:new Date(c.postingDate)},select:{journalId:true}});
    const saved=await recover(tx,s,a,c.commandId);
    if (!saved || saved.intentHash!==hash || saved.receipt.journalId!==row.journalId) throw blocked();
    return saved.receipt;
  });
}

export function nativeSettlementReceipt(actor:Actor,clientId:string,commandId:string,query:unknown) {
  return read(actor,clientId,async (tx,s,a)=>{
    decode(z.strictObject({}),query);
    const saved=await recover(tx,s,a,decode(id,commandId));
    return {found:!!saved,clientId,actorUserId:s.actorId,commandId, intentHash:saved?.intentHash ?? null,
      receipt:saved?.receipt ?? null, draft:saved?.draft ?? null, nativeSettlementDraftOnly:true};
  });
}
