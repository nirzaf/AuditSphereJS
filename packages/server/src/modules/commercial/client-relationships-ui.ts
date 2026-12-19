import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

/**
 * Client organization relationships for the ported UI (source PracticeCrmService.Relationships and
 * the /api/ui/clients/{id}/hierarchy, hierarchy-pages, relationship-candidates and relationships
 * endpoints).
 *
 * A relationship links two clients of one firm as PARENT, SUBSIDIARY or AFFILIATE. It is retained
 * history: revocation records who revoked it and why, and the hierarchy keeps showing it as REVOKED.
 * A counterpart client is shown only while the actor can currently prepare it, so the hierarchy never
 * discloses a client the actor cannot open (source STE-REM-03). Seeing a relationship grants no access
 * to the counterpart's files.
 *
 * Authority is the client preparation scope, this application's form of the source's commercial
 * roles on a client. Creating a relationship needs that authority on both clients; revoking needs it
 * on the relationship's primary client, as in the source.
 *
 * A relationship change is an ownership/independence fact: creating or revoking one advances both
 * clients' input generation in this same locked transaction, so prior acceptance and risk evidence
 * is stale until the changed facts are assessed again.
 */
export const relationshipKinds = ['PARENT', 'SUBSIDIARY', 'AFFILIATE'] as const;

export type ClientRelationshipView = {
  id: string; primaryClientId: string; primaryClientName: string; relatedClientId: string; relatedClientName: string;
  relationshipKind: string; ownershipPercentage: number | null; effectiveFrom: string | null; effectiveTo: string | null;
  notes: string | null; createdAt: string; isActive: boolean; effectiveStatus: 'ACTIVE' | 'FUTURE' | 'EXPIRED' | 'REVOKED';
};
export type ClientRelationshipPage = { items: ClientRelationshipView[]; total: number; page: number; pageSize: number };
type HierarchyHead = { clientId: string; legalName: string; taxRegistrationNumber: string | null; entityType: string | null };
export type ClientOrganizationHierarchy = HierarchyHead & {
  parents: ClientRelationshipView[]; subsidiaries: ClientRelationshipView[]; affiliates: ClientRelationshipView[];
};
export type ClientOrganizationHierarchyPages = HierarchyHead & {
  parents: ClientRelationshipPage; subsidiaries: ClientRelationshipPage; affiliates: ClientRelationshipPage;
};
export type ClientRelationshipCandidates = { items: { id: string; name: string }[]; total: number; page: number; pageSize: number };

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INTEGER = /^[+-]?\d{1,10}$/;
const MAX_TEXT = 2000;
const PAGE_SIZES = [10, 25, 50];

const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const blank = (value: unknown) => typeof value !== 'string' || trim(value).length === 0;
const requestInvalid = (message?: string) => new UiError(400, 'request.invalid', message);
const displayName = (client: { legalName: string | null; name: string }) => client.legalName ?? client.name;
const dateText = (value: Date | null) => value ? value.toISOString().slice(0, 10) : null;
const today = () => calendarDate(new Date().toISOString().slice(0, 10))!;

function calendarDate(value: string): Date | null {
  const match = DATE.exec(value);
  if (!match) return null;
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return at.toISOString().slice(0, 10) === value && Number(match[1]) >= 1 ? at : null;
}

/** An optional integer query value as the source's int? binding reads it: absent means the default. */
function queryInteger(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !INTEGER.test(trim(value))) throw requestInvalid();
  const parsed = Number(trim(value));
  if (parsed > 2_147_483_647 || parsed < -2_147_483_648) throw requestInvalid();
  return parsed;
}

async function preparable(actor: StaffSessionActor): Promise<Set<string>> {
  return (await clientPreparationScope(actor))?.clientIds ?? new Set<string>();
}

function status(row: { revokedAt: Date | null; effectiveFrom: Date | null; effectiveTo: Date | null }, asOf: Date): ClientRelationshipView['effectiveStatus'] {
  if (row.revokedAt) return 'REVOKED';
  if (row.effectiveFrom && row.effectiveFrom > asOf) return 'FUTURE';
  if (row.effectiveTo && row.effectiveTo < asOf) return 'EXPIRED';
  return 'ACTIVE';
}

const clientName = { select: { legalName: true, name: true } } as const;
const relationshipInclude = { primaryClient: clientName, relatedClient: clientName } as const;
type RelationshipRow = Prisma.ClientRelationshipGetPayload<{ include: typeof relationshipInclude }>;

function view(row: RelationshipRow, asOf: Date): ClientRelationshipView {
  return {
    id: row.id, primaryClientId: row.primaryClientId, primaryClientName: displayName(row.primaryClient),
    relatedClientId: row.relatedClientId, relatedClientName: displayName(row.relatedClient), relationshipKind: row.relationshipKind,
    // The UI shows a numeric percentage to two places, as it does for the source's decimal value.
    ownershipPercentage: row.ownershipPercentage === null ? null : Number(row.ownershipPercentage.toFixed()),
    effectiveFrom: dateText(row.effectiveFrom), effectiveTo: dateText(row.effectiveTo), notes: row.notes,
    createdAt: row.createdAt.toISOString(), isActive: row.revokedAt === null, effectiveStatus: status(row, asOf),
  };
}

type Category = 'parents' | 'subsidiaries' | 'affiliates';
/** The relationships of one hierarchy category whose counterpart is in the authorized set. */
function categoryWhere(firmId: string, clientId: string, category: Category, counterparts: string[]): Prisma.ClientRelationshipWhereInput {
  const asPrimary = (kind: string) => ({ primaryClientId: clientId, relationshipKind: kind, relatedClientId: { in: counterparts } });
  const asRelated = (kind: string) => ({ relatedClientId: clientId, relationshipKind: kind, primaryClientId: { in: counterparts } });
  const sides = category === 'parents' ? [asPrimary('SUBSIDIARY'), asRelated('PARENT')]
    : category === 'subsidiaries' ? [asPrimary('PARENT'), asRelated('SUBSIDIARY')]
      : [asPrimary('AFFILIATE'), asRelated('AFFILIATE')];
  return { firmId, OR: sides };
}
const order = [{ createdAt: 'asc' }, { id: 'asc' }] as const satisfies Prisma.ClientRelationshipOrderByWithRelationInput[];

async function hierarchyHead(actor: StaffSessionActor, clientId: string): Promise<HierarchyHead> {
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { id: true, legalName: true, name: true, taxId: true, legalForm: true } });
  if (!client) throw new UiError(403, 'scope.denied', 'Client not found.');
  return { clientId: client.id, legalName: displayName(client), taxRegistrationNumber: client.taxId, entityType: client.legalForm };
}

/**
 * Reads under the current scope, then confirms that no client used by the read lost its access
 * meanwhile. One retry absorbs a concurrent grant change; a second change refuses the read.
 */
async function underStableScope<T>(actor: StaffSessionActor, clientId: string, read: (counterparts: string[]) => Promise<T>): Promise<T> {
  let scope = await preparable(actor);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!scope.has(clientId)) throw new UiError(403, 'scope.denied', 'Client unavailable.');
    const value = await read([...scope].filter(id => id !== clientId));
    const current = await preparable(actor);
    if (!current.has(clientId)) throw new UiError(403, 'scope.denied', 'Client unavailable.');
    if ([...scope].every(id => current.has(id))) return value;
    scope = current;
  }
  throw new UiError(403, 'scope.denied', 'Client access changed. Refresh and try again.');
}

/** GET /clients/{id}/hierarchy: every authorized relationship of the client, by category. */
export async function clientHierarchy(actor: StaffSessionActor, clientId: string): Promise<ClientOrganizationHierarchy> {
  const asOf = today();
  return underStableScope(actor, clientId, async counterparts => {
    const head = await hierarchyHead(actor, clientId);
    const list = async (category: Category) => (await db.clientRelationship.findMany({
      where: categoryWhere(actor.firmId, clientId, category, counterparts), orderBy: [...order], include: relationshipInclude,
    })).map(row => view(row, asOf));
    const [parents, subsidiaries, affiliates] = await Promise.all([list('parents'), list('subsidiaries'), list('affiliates')]);
    return { ...head, parents, subsidiaries, affiliates };
  });
}

/** GET /clients/{id}/hierarchy-pages: independently paged categories with complete authorized totals. */
export async function clientHierarchyPages(
  actor: StaffSessionActor, clientId: string, query: { parentsPage?: unknown; subsidiariesPage?: unknown; affiliatesPage?: unknown; pageSize?: unknown },
): Promise<ClientOrganizationHierarchyPages> {
  const invalid = () => requestInvalid('Invalid organization hierarchy page.');
  const pageSize = queryInteger(query.pageSize, 50);
  if (!PAGE_SIZES.includes(pageSize)) throw invalid();
  const maximumPage = Math.floor(2_147_483_647 / pageSize);
  const pages = { parents: queryInteger(query.parentsPage, 0), subsidiaries: queryInteger(query.subsidiariesPage, 0), affiliates: queryInteger(query.affiliatesPage, 0) };
  if (Object.values(pages).some(page => page < 0 || page > maximumPage)) throw invalid();
  const asOf = today();
  return underStableScope(actor, clientId, async counterparts => {
    const head = await hierarchyHead(actor, clientId);
    const page = async (category: Category): Promise<ClientRelationshipPage> => {
      const where = categoryWhere(actor.firmId, clientId, category, counterparts);
      const [total, rows] = await Promise.all([
        db.clientRelationship.count({ where }),
        db.clientRelationship.findMany({ where, orderBy: [...order], skip: pages[category] * pageSize, take: pageSize, include: relationshipInclude }),
      ]);
      return { items: rows.map(row => view(row, asOf)), total, page: pages[category], pageSize };
    };
    const [parents, subsidiaries, affiliates] = await Promise.all([page('parents'), page('subsidiaries'), page('affiliates')]);
    return { ...head, parents, subsidiaries, affiliates };
  });
}

/** GET /clients/{id}/relationship-candidates: other clients the actor can prepare, by legal name. */
export async function relationshipCandidates(
  actor: StaffSessionActor, clientId: string, query: { search?: unknown; page?: unknown; pageSize?: unknown },
): Promise<ClientRelationshipCandidates> {
  const invalid = () => requestInvalid('Invalid relationship-candidate search or page.');
  const page = queryInteger(query.page, 0), pageSize = queryInteger(query.pageSize, 25);
  if (query.search !== undefined && typeof query.search !== 'string') throw invalid();
  const search = query.search as string | undefined;
  if (page < 0 || page > 10_000 || !PAGE_SIZES.includes(pageSize) || (search?.length ?? 0) > 100) throw invalid();
  const term = search && trim(search) ? trim(search).toLowerCase() : null;

  const scope = await preparable(actor);
  if (!scope.has(clientId)) throw new UiError(403, 'scope.denied', 'Client unavailable.');
  const ids = [...scope].filter(id => id !== clientId);
  const matches = Prisma.sql`"firmId" = ${actor.firmId}::uuid AND id = ANY(${ids}::uuid[])
    AND (${term}::text IS NULL OR strpos(lower(COALESCE("legalName", name)), ${term}::text) > 0 OR strpos(lower(COALESCE("commercialName", '')), ${term}::text) > 0)`;
  const [counted, items] = await Promise.all([
    db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM "Client" WHERE ${matches}`,
    db.$queryRaw<{ id: string; name: string }[]>`SELECT id::text AS id, COALESCE("legalName", name) AS name FROM "Client" WHERE ${matches}
      ORDER BY COALESCE("legalName", name), id LIMIT ${pageSize} OFFSET ${page * pageSize}`,
  ]);

  // The total also depends on off-page choices, so every client used by the projection is rechecked.
  const current = await preparable(actor);
  if (!current.has(clientId)) throw new UiError(403, 'scope.denied', 'Client unavailable.');
  if (ids.some(id => !current.has(id))) throw new UiError(403, 'scope.denied', 'Relationship choices changed. Refresh and try again.');
  return { items, total: counted[0]?.total ?? 0, page, pageSize };
}

type CreateInput = {
  relatedClientId: string; relationshipKind: string; ownershipPercentage: string | null;
  effectiveFrom: Date | null; effectiveTo: Date | null; notes: string | null;
};

function createInput(raw: unknown): CreateInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw requestInvalid();
  const input = raw as Record<string, unknown>;
  const related = input['relatedClientId'], kind = input['relationshipKind'];
  if (typeof related !== 'string' || !GUID.test(related) || related === EMPTY_GUID || blank(kind)) throw requestInvalid();
  const date = (key: string) => {
    const value = input[key];
    if (value === undefined || value === null || (typeof value === 'string' && !trim(value))) return null;
    const at = typeof value === 'string' ? calendarDate(trim(value)) : null;
    if (!at) throw requestInvalid();
    return at;
  };
  const percentage = input['ownershipPercentage'];
  if (percentage !== undefined && percentage !== null && (typeof percentage !== 'number' || !Number.isFinite(percentage))) throw requestInvalid();
  const notes = input['notes'];
  if (notes !== undefined && notes !== null && typeof notes !== 'string') throw requestInvalid();
  return {
    relatedClientId: related.toLowerCase(), relationshipKind: trim(kind as string).toUpperCase(),
    ownershipPercentage: typeof percentage === 'number' ? String(percentage) : null,
    effectiveFrom: date('effectiveFrom'), effectiveTo: date('effectiveTo'),
    notes: typeof notes === 'string' && trim(notes) ? trim(notes) : null,
  };
}

/**
 * Whether making parentId the parent of childId closes an ownership loop: true exactly when the
 * parent already sits below the child. UNION de-duplicates nodes, so even an existing loop ends.
 */
async function createsCycle(tx: Prisma.TransactionClient, firmId: string, parentId: string, childId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`
    WITH RECURSIVE below(client_id) AS (
      SELECT CASE WHEN "relationshipKind" = 'PARENT' THEN "relatedClientId" ELSE "primaryClientId" END
      FROM "ClientRelationship"
      WHERE "firmId" = ${firmId}::uuid AND "revokedAt" IS NULL
        AND (("relationshipKind" = 'PARENT' AND "primaryClientId" = ${childId}::uuid)
          OR ("relationshipKind" = 'SUBSIDIARY' AND "relatedClientId" = ${childId}::uuid))
      UNION
      SELECT CASE WHEN r."relationshipKind" = 'PARENT' THEN r."relatedClientId" ELSE r."primaryClientId" END
      FROM below JOIN "ClientRelationship" r ON r."firmId" = ${firmId}::uuid AND r."revokedAt" IS NULL
        AND ((r."relationshipKind" = 'PARENT' AND r."primaryClientId" = below.client_id)
          OR (r."relationshipKind" = 'SUBSIDIARY' AND r."relatedClientId" = below.client_id))
    )
    SELECT EXISTS (SELECT 1 FROM below WHERE client_id = ${parentId}::uuid) AS found`;
  return !!row?.found;
}

const relationshipLock = (tx: Prisma.TransactionClient, firmId: string) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'client-relationships:' + firmId}, 0)) IS NULL AS locked`;

/** Both clients' facts changed, so their current acceptance and risk evidence is stale. */
async function advanceClientGeneration(tx: Prisma.TransactionClient, firmId: string, clientIds: readonly string[]) {
  await tx.client.updateMany({
    where: { firmId, id: { in: [...new Set(clientIds)] } },
    data: { inputGeneration: { increment: 1 } },
  });
}

/** POST /clients/{id}/relationships: links the client to another authorized client of the firm. */
export async function createClientRelationship(actor: StaffSessionActor, clientId: string, body: unknown): Promise<{ id: string }> {
  const input = createInput(body);
  if (input.relatedClientId === clientId)
    throw new UiError(400, 'crm.invalid', 'A client cannot form an organization relationship with itself.');
  if (!(relationshipKinds as readonly string[]).includes(input.relationshipKind))
    throw new UiError(400, 'crm.invalid', `Relationship kind must be one of ${relationshipKinds.join(', ')}.`);
  if (input.ownershipPercentage !== null) {
    const value = Number(input.ownershipPercentage);
    if (value < 0 || value > 100) throw new UiError(400, 'crm.invalid', 'Ownership percentage must be between 0 and 100.');
    // The column keeps six decimal places; more would be rounded silently, so it is refused instead.
    // (A value small enough to print with an exponent has more than six places.)
    if (/e/i.test(input.ownershipPercentage) || (input.ownershipPercentage.split('.')[1]?.length ?? 0) > 6)
      throw new UiError(400, 'crm.invalid', 'Ownership percentage can have at most six decimal places.');
  }
  if (input.effectiveFrom && input.effectiveTo && input.effectiveFrom > input.effectiveTo)
    throw new UiError(400, 'crm.invalid', 'Effective from must precede or equal effective to.');
  if (input.notes !== null && (input.notes.length > MAX_TEXT || input.notes.includes('\u0000')))
    throw new UiError(400, 'crm.invalid', `Notes must be ${MAX_TEXT.toLocaleString('en-US')} characters or fewer.`);

  const denied = () => new UiError(403, 'scope.denied', 'Client relationships require current commercial access to both clients.');
  const bothAuthorized = async () => { const scope = await preparable(actor); return scope.has(clientId) && scope.has(input.relatedClientId); };
  if (!(await bothAuthorized())) throw denied();
  return db.$transaction(async tx => {
    await relationshipLock(tx, actor.firmId);
    if (!(await bothAuthorized())) throw denied();
    const clients = await tx.client.count({ where: { firmId: actor.firmId, id: { in: [clientId, input.relatedClientId] } } });
    if (clients !== 2) throw new UiError(403, 'scope.denied', 'Both entities must exist in the authorized firm scope.');
    const duplicate = await tx.clientRelationship.findFirst({
      where: { firmId: actor.firmId, primaryClientId: clientId, relatedClientId: input.relatedClientId, relationshipKind: input.relationshipKind, revokedAt: null },
      select: { id: true },
    });
    if (duplicate) throw new UiError(400, 'crm.duplicate', 'An active relationship of this kind already exists between these entities.');
    if (input.relationshipKind !== 'AFFILIATE') {
      const parent = input.relationshipKind === 'PARENT' ? clientId : input.relatedClientId;
      const child = input.relationshipKind === 'PARENT' ? input.relatedClientId : clientId;
      if (await createsCycle(tx, actor.firmId, parent, child))
        throw new UiError(400, 'crm.relationship-cycle', 'Adding this relationship creates an ownership-tree cycle.');
    }
    const created = await tx.clientRelationship.create({
      data: {
        firmId: actor.firmId, primaryClientId: clientId, relatedClientId: input.relatedClientId, relationshipKind: input.relationshipKind,
        ownershipPercentage: input.ownershipPercentage === null ? null : new Prisma.Decimal(input.ownershipPercentage),
        effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, notes: input.notes, createdBy: actor.userId,
      },
      select: { id: true },
    });
    await advanceClientGeneration(tx, actor.firmId, [clientId, input.relatedClientId]);
    if (!(await bothAuthorized())) throw denied();
    return { id: created.id };
  });
}

/** DELETE /clients/{id}/relationships/{relationshipId}: revokes with a reason; a revoked one succeeds unchanged. */
export async function revokeClientRelationship(actor: StaffSessionActor, clientId: string, relationshipId: string, body: unknown): Promise<{ success: true }> {
  const reasonRaw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>)['reason'] : undefined;
  if (blank(reasonRaw)) throw requestInvalid();
  const reason = trim(reasonRaw as string);
  if (reason.length > MAX_TEXT || reason.includes('\u0000'))
    throw new UiError(400, 'crm.invalid', `The revocation reason must be ${MAX_TEXT.toLocaleString('en-US')} characters or fewer.`);
  const notFound = () => new UiError(403, 'scope.denied', 'Relationship not found.');
  const find = (client: Prisma.TransactionClient | typeof db) => client.clientRelationship.findFirst({
    where: { id: relationshipId, firmId: actor.firmId, OR: [{ primaryClientId: clientId }, { relatedClientId: clientId }] },
    select: { primaryClientId: true, relatedClientId: true, revokedAt: true },
  });
  // As in the source, authority is checked on the relationship's primary client.
  const authorized = async (primaryClientId: string) => (await preparable(actor)).has(primaryClientId);
  const preflight = await find(db);
  if (!preflight) throw notFound();
  if (!(await authorized(preflight.primaryClientId))) throw new UiError(403, 'scope.denied', 'Client relationships require current commercial access to this client.');
  return db.$transaction(async tx => {
    await relationshipLock(tx, actor.firmId);
    const relationship = await find(tx);
    if (!relationship) throw notFound();
    if (!(await authorized(relationship.primaryClientId))) throw new UiError(403, 'scope.denied', 'Client relationships require current commercial access to this client.');
    if (!relationship.revokedAt) {
      await tx.clientRelationship.update({ where: { id: relationshipId }, data: { revokedAt: new Date(), revokedBy: actor.userId, revocationReason: reason } });
      await advanceClientGeneration(tx, actor.firmId, [relationship.primaryClientId, relationship.relatedClientId]);
    }
    return { success: true as const };
  });
}
