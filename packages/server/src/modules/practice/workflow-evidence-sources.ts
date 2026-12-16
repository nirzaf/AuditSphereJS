import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { canReadEngagement, type EngagementActor } from './engagement-authority.js';

const integer = z.string().trim().regex(/^[+-]?\d{1,9}$/).transform(Number);
const invalid = () => new UiError(400, 'request.invalid',
  'Choose one supported evidence kind, a search of at most 120 characters, page 0 to 10000, and page size 10, 25 or 50.');
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const args = z.object({
  kind: z.enum(['PBC_ACCEPTED_OR_CLOSED', 'CURRENT_PROCEDURE_REVIEWED']),
  query: z.string().trim().max(120).refine(s => !s.includes('\0')).default(''),
  page: integer.pipe(z.int().min(0).max(10000)).default(0),
  pageSize: integer.pipe(z.int().refine(s => [10, 25, 50].includes(s))).default(25),
  selectedId: z.guid().toLowerCase().optional(),
});
const label = (first: string, second: string) => [first.trim(), second.trim()].filter(Boolean).join(' — ');
const revision = (value: number | bigint) => value > 0 ? value.toString() : null;

async function scopeOf(tx: Prisma.TransactionClient | typeof db, actor: EngagementActor, engagementId: string) {
  const engagement = await tx.engagement.findFirst({ where: { firmId: actor.firmId, id: engagementId }, select: { clientId: true } });
  if (!engagement || !await canReadEngagement(tx, actor, { engagementId, clientId: engagement.clientId })) throw denied();
  return { firmId: actor.firmId, clientId: engagement.clientId, engagementId };
}

/** Candidate lookup only. A recorded state is not evidence approval or a fulfilled workflow gate. */
export async function workflowEvidenceSources(actor: EngagementActor, engagementId: string, raw: Record<string, unknown>) {
  const input = args.safeParse(raw);
  if (!input.success || engagementId === '00000000-0000-0000-0000-000000000000') throw invalid();
  const { kind, page, pageSize, query, selectedId } = input.data;
  const filter = query ? { contains: query.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const } : null;
  const paging = { orderBy: { id: 'asc' as const }, skip: page * pageSize, take: pageSize + 1 };
  const result = await db.$transaction(async tx => {
    const scope = await scopeOf(tx, actor, engagementId);
    if (kind === 'PBC_ACCEPTED_OR_CLOSED') {
      const select = { id: true, area: true, objective: true, state: true, revision: true } as const;
      const [rows, selected] = await Promise.all([
        tx.retainedPbcRequest.findMany({ where: { ...scope, ...(filter ? { OR: [{ area: filter }, { objective: filter }] } : {}) }, select, ...paging }),
        selectedId ? tx.retainedPbcRequest.findFirst({ where: { ...scope, id: selectedId }, select }) : null,
      ]);
      const view = (r: typeof rows[number]) => ({ id: r.id, label: label(r.area, r.objective), state: r.state, revision: revision(r.revision) });
      return { scope, items: rows.slice(0, pageSize).map(view), hasMore: rows.length > pageSize, selected: selected ? view(selected) : null };
    }
    // Use the effective procedure view: a committed workpaper can change status/revision
    // without mutating the retained import. Only the derived state and narrow label leave the API.
    type Procedure = { id: string; procedureCode: string; status: string; currentResultRevision: bigint; title: string | null };
    const scoped = Prisma.sql`
      SELECT p.id, p."procedureCode", p.status, p."currentResultRevision", d.title
      FROM "CurrentAuditProcedure" p LEFT JOIN "RetainedProcedureDefinition" d ON d."procedureId" = p.id
      WHERE p."firmId" = ${scope.firmId}::uuid AND p."clientId" = ${scope.clientId}::uuid
        AND p."engagementId" = ${scope.engagementId}::uuid`;
    const search = query ? Prisma.sql`AND (position(upper(${query}) in upper(p."procedureCode")) > 0 OR
      position(upper(${query}) in upper(d.title)) > 0)` : Prisma.empty;
    const [rows, selectedRows] = await Promise.all([
      tx.$queryRaw<Procedure[]>`${scoped} ${search} ORDER BY p.id ASC LIMIT ${paging.take} OFFSET ${paging.skip}`,
      selectedId ? tx.$queryRaw<Procedure[]>`${scoped} AND p.id = ${selectedId}::uuid` : [],
    ]);
    const selected = selectedRows[0];
    const view = (r: Procedure) => ({
      id: r.id, label: label(r.procedureCode, r.title ?? ''), state: r.status, revision: revision(r.currentResultRevision),
    });
    return { scope, items: rows.slice(0, pageSize).map(view), hasMore: rows.length > pageSize, selected: selected ? view(selected) : null };
  }, { isolationLevel: 'RepeatableRead', timeout: 20_000 });
  const current = await scopeOf(db, actor, engagementId);
  if (current.clientId !== result.scope.clientId) throw denied();
  return { engagementId, kind, page, pageSize, hasMore: result.hasMore, items: result.items, selected: result.selected };
}
