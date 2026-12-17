import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionAuthority, completionRead, completionWrite, denied,
  type CompletionActor as Actor, type CompletionTx as Tx } from './completion-authority.js';

const id = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i)
  .toLowerCase().refine(s => s !== '00000000-0000-0000-0000-000000000000');
const text = (maximum: number) => z.string().max(maximum).refine(s => !/\p{Cs}/u.test(s) &&
  Array.from(s).every(c => c === '\n' || c === '\t' || c === '\r' || !/\p{Cc}/u.test(c))).pipe(z.string().trim().min(1));
const declaration = z.strictObject({
  purpose: text(300), assertion: text(100), sourceReceiptReference: text(200), extractionParameters: text(20000),
  rowCount: z.number().int().min(0).max(2147483647),
  monetaryControlTotal: z.string().regex(/^(0|[1-9]\d{0,12})(\.\d{1,6})?$/),
  currency: z.string().trim().regex(/^[A-Z]{3}$/),
});
const invalid = () => new UiError(400, 'request.invalid');
const limit = 2000;
const summary = { id: true, purpose: true, assertion: true, rowCount: true,
  monetaryControlTotal: true, currency: true, status: true } as const;

// The receipt reference describes the preparer's declaration; it is not dereferenced,
// promoted to evidence or used as a source for selecting a sample.
export async function registerPopulation(actor: Actor, key: string, raw: unknown) {
  const engagement = id.safeParse(key), input = declaration.safeParse(raw);
  if (!engagement.success || !input.success) throw invalid();
  return completionWrite(actor, engagement.data, async (tx, context) => {
    if (!context.prepare || !await planningCapability(tx, actor.userId, 'NATIVE_POPULATION_REGISTER', context.scope))
      throw denied();
    if (context.obstacle) throw blocked(context.obstacle);
    if (await tx.nativeAuditPopulation.count({ where: context.scope }) >= limit) throw blocked('This register is full.');
    const row = await tx.nativeAuditPopulation.create({
      data: { ...context.scope, ...input.data, id: randomUUID(), actorId: actor.userId, actorEpoch: BigInt(actor.generation),
        activationId: context.activationId, engagementVersion: context.engagementVersion, inputGeneration: context.inputGeneration },
      select: summary,
    });
    return { populationId: row.id, purpose: row.purpose, rowCount: row.rowCount,
      monetaryControlTotal: row.monetaryControlTotal.toFixed(6), status: row.status };
  });
}

export async function populationDetail(actor: Actor, key: string, query: unknown) {
  const parsed = id.safeParse(key);
  if (!parsed.success || !z.strictObject({}).safeParse(query).success) throw invalid();
  if (!actor.staff) throw denied();
  const origin = await db.nativeAuditPopulation.findFirst({
    where: { firmId: actor.firmId, id: parsed.data, engagement: { memberships: { some: { userId: actor.userId } } } },
    select: { engagementId: true },
  });
  if (!origin) throw denied();
  return completionRead(actor, origin.engagementId, async (tx, context) => {
    const row = await tx.nativeAuditPopulation.findFirst({
      where: { ...context.scope, id: parsed.data, activationId: context.activationId },
      select: { ...summary, engagementId: true, sourceReceiptReference: true, extractionParameters: true, createdAt: true },
    });
    if (!row) throw denied();
    return { ...row, createdAt: row.createdAt.toISOString(), monetaryControlTotal: row.monetaryControlTotal.toFixed(6),
      nativeDeclaredOnly: true, exclusions: null, selections: null, evidence: null };
  });
}

export async function planningPopulations(tx: Tx, actor: Actor, scope: Scope) {
  const unavailable = { populations: [], nativeDeclaredOnly: false, canRegisterPopulation: false };
  if (!await tx.engagementActivation.findFirst({ where: scope, select: { id: true } })) return unavailable;
  let context;
  try { context = await completionAuthority(tx, actor, scope.engagementId); }
  catch (error) {
    if (error instanceof UiError && [403,409].includes(error.getStatus())) return unavailable;
    throw error;
  }
  if (context.scope.clientId !== scope.clientId) throw denied();
  const records = await tx.nativeAuditPopulation.findMany({
    where: { ...scope, activationId: context.activationId }, select: summary,
    take: limit + 1, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
  });
  if (records.length > limit) throw blocked('This population register exceeds the interactive limit.');
  const populations = records.map(row => ({ ...row, nativeDeclaredOnly: true, monetaryControlTotal: row.monetaryControlTotal.toFixed(6) }));
  const canRegisterPopulation = context.prepare && !context.obstacle && records.length < limit &&
    await planningCapability(tx, actor.userId, 'NATIVE_POPULATION_REGISTER', scope);
  return { populations, nativeDeclaredOnly: true, canRegisterPopulation };
}
