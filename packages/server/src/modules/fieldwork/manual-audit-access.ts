import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionAuthority, completionWrite, conflict, denied, stale,
  type CompletionActor as Actor, type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';

export const identifier = z.guid().toLowerCase().refine(v=>v !== '00000000-0000-0000-0000-000000000000');
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const narrative = (limit: number) => z.string().trim().min(1).max(limit)
  .refine(v => !/\p{Cs}/u.test(v) && Array.from(v).every(c => ['\n','\t','\r'].includes(c) || !/\p{Cc}/u.test(c)));
export const assent = { reviewed: z.literal(true), reviewBasis: digest };
export const invalid = () => new UiError(400, 'request.invalid');
export function parse<T>(schema: z.ZodType<T>, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) throw invalid();
  return result.data;
}

function translate(error: unknown): never {
  if (error instanceof UiError) throw error;
  const e = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  switch (e?.meta?.driverAdapterError?.cause?.originalCode ?? e?.meta?.code ?? e?.code) {
    case '42501': throw denied();
    case '40001': case 'P2034': throw stale();
    case '23514': throw blocked();
    case '22023': throw invalid();
    case '23505': case 'P2002': throw conflict();
    default: throw error;
  }
}

export type ManualPowers = {
  prepare: 'NATIVE_MANUAL_PROCEDURE_AUTHOR'|'NATIVE_MANUAL_RESULT_SUBMIT'|'NATIVE_GOING_CONCERN_PREPARE'|'NATIVE_VARIANCE_PREPARE';
  review: 'NATIVE_MANUAL_PROCEDURE_PUBLISH'|'NATIVE_MANUAL_RESULT_REVIEW'|'NATIVE_GOING_CONCERN_REVIEW'|'NATIVE_VARIANCE_REVIEW';
};
export const pins = (ctx: Context) => ({
  ...ctx.scope, activationId: ctx.activationId, engagementVersion: ctx.engagementVersion, inputGeneration: ctx.inputGeneration,
});
async function permissions(tx: Tx, actor: Actor, ctx: Context, powers: ManualPowers) {
  if (ctx.obstacle || !['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW'].includes(ctx.stage))
    throw blocked();
  const canPrepare = ctx.prepare && ctx.staffRole === 'PREPARER' &&
    await planningCapability(tx,actor.userId,powers.prepare,ctx.scope);
  const canReview = ctx.review && ctx.staffRole === 'APPROVER' &&
    (powers.review === 'NATIVE_MANUAL_PROCEDURE_PUBLISH' || ctx.prepare) &&
    await planningCapability(tx,actor.userId,powers.review,ctx.scope);
  if (!canPrepare && !canReview) throw denied();
  return {canPrepare,canReview};
}

export async function manualAvailable(tx: Tx, actor: Actor, scope: Scope, powers: ManualPowers) {
  if (!await planningCapability(tx,actor.userId,powers.prepare,scope) &&
      !await planningCapability(tx,actor.userId,powers.review,scope)) return false;
  try {
    const ctx = await completionAuthority(tx, actor, scope.engagementId);
    await permissions(tx,actor,ctx,powers);
    return ctx.scope.clientId === scope.clientId && ctx.scope.firmId === scope.firmId;
  } catch (error) {
    if (error instanceof UiError && [403,409].includes(error.getStatus())) return false;
    throw error;
  }
}

type Work<T> = (tx: Tx, ctx: Context, access: {canPrepare: boolean; canReview: boolean}) => Promise<T>;

// Check the narrow grant again after reading. The session and general
// engagement basis alone do not prove that this capability is still live.
export async function manualRead<T>(actor: Actor, key: string, query: unknown, powers: ManualPowers, operation: Work<T>) {
  const id = parse(identifier,key);
  parse(z.strictObject({}),query);
  const check = async (tx: Tx) => {
    const ctx = await completionAuthority(tx,actor,id);
    const access = await permissions(tx,actor,ctx,powers);
    return {ctx,access,mark:[ctx.basis,access.canPrepare,access.canReview].join(':')};
  };
  const snapshot = await db.$transaction(async tx=>{
    const {ctx,access,mark} = await check(tx);
    return {mark,data:await operation(tx,ctx,access)};
  },{isolationLevel:'RepeatableRead',timeout:15000});
  const fresh = await db.$transaction(check,{isolationLevel:'RepeatableRead'});
  if (fresh.mark !== snapshot.mark) throw stale();
  return snapshot.data;
}

// Previews deliberately take the same serialisation locks as the command.
// The proof is computed from locked, current data, never from a client DTO.
export async function manualCommand<T>(actor: Actor, key: string, powers: ManualPowers, review: boolean|null, operation: Work<T>) {
  const id = parse(identifier,key);
  try {
    return await completionWrite(actor,id,async(tx,ctx)=>{
      const access = await permissions(tx,actor,ctx,powers);
      if (review!==null && !(review ? access.canReview : access.canPrepare)) throw denied();
      const result = await operation(tx,ctx,access);
      await permissions(tx,actor,ctx,powers);
      return result;
    });
  } catch (error) { return translate(error); }
}
