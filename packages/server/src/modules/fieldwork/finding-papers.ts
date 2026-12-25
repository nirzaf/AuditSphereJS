import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { planningCapability } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionRead, completionWrite, denied, type CompletionActor as Actor, type CompletionAuthority, type CompletionTx as Tx } from './completion-authority.js';
import { findingEngagement } from './native-findings.js';

const link = z.strictObject({ procedureCode: z.string().min(1).max(32), revision: z.number().int().min(1), reviewed: z.literal(true) });

/** Procedures with work on file, each with its current version. */
async function papers(tx: Tx, scope: CompletionAuthority['scope']) {
  const adoption = await tx.auditWorkprogramAdoption.findFirst({ where: { engagementId: scope.engagementId }, orderBy: { version: 'desc' }, select: { id: true } });
  if (!adoption) return [];
  const rows = await tx.auditWorkprogramProcedure.findMany({ where: { ...scope, adoptionId: adoption.id }, orderBy: [{ ordinal: 'asc' }, { id: 'asc' }], take: 5000,
    select: { id: true, procedureCode: true, title: true, events: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true, status: true } } } });
  return rows.flatMap(({ events: [latest], ...row }) => latest && ['SUBMITTED', 'REVIEWED'].includes(latest.status) ? [{ ...row, revision: latest.revision }] : []);
}

export async function findingPapers(actor: Actor, key: string) {
  const { findingId, engagementId } = await findingEngagement(actor, key);
  return completionRead(actor, engagementId, async (tx, context) => {
    const linked = await tx.auditFindingPaper.findMany({ where: { ...context.scope, findingId }, orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
      select: { revision: true, linkedAt: true, linker: { select: { displayName: true } },
        procedure: { select: { id: true, procedureCode: true, title: true, events: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true } } } } } });
    const canLink = context.prepare && !context.obstacle && await planningCapability(tx, actor.userId, 'NATIVE_FINDING_RESPOND', context.scope);
    return { findingId, engagementId, canLink,
      papers: linked.map(({ procedure, linker, ...row }) => ({ procedureCode: procedure.procedureCode, title: procedure.title, revision: row.revision,
        currentRevision: procedure.events[0]?.revision ?? row.revision, linkedBy: linker.displayName ?? 'Staff member', linkedAt: row.linkedAt.toISOString() })),
      available: canLink ? (await papers(tx, context.scope)).filter(row => !linked.some(item => item.procedure.id === row.id && item.revision === row.revision))
        .map(({ id: _, ...row }) => row) : [] };
  }, { allowPostReleaseRead: true });
}

/** Records the version that is current now. A later version of the paper leaves this link as it is. */
export async function linkFindingPaper(actor: Actor, key: string, body: unknown) {
  const input = link.safeParse(body);
  if (!input.success) throw new UiError(400, 'request.invalid', 'Choose a working paper.');
  const { findingId, engagementId } = await findingEngagement(actor, key);
  return completionWrite(actor, engagementId, async (tx, context) => {
    if (!context.prepare || !await planningCapability(tx, actor.userId, 'NATIVE_FINDING_RESPOND', context.scope)) throw denied();
    if (context.obstacle) throw blocked(context.obstacle);
    const paper = (await papers(tx, context.scope)).find(row => row.procedureCode === input.data.procedureCode);
    if (!paper) throw new UiError(400, 'request.invalid', 'This procedure has no submitted work yet.');
    if (paper.revision !== input.data.revision) throw new UiError(409, 'revision.stale');
    const version = { findingId, procedureId: paper.id, revision: paper.revision };
    if (!await tx.auditFindingPaper.findFirst({ where: version, select: { id: true } }))
      await tx.auditFindingPaper.create({ data: { ...version, ...context.scope, id: randomUUID(), linkedBy: actor.userId } });
    return { findingId, procedureCode: paper.procedureCode, revision: paper.revision };
  });
}
