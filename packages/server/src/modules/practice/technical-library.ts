import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { isActive } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { refusal } from './billing.js';
import { uuidv7 } from './firm-ledger.js';
import { ACTIVE_GRANT } from './resource-planning.js';

/**
 * Permission-aware, versioned technical library (source TechnicalLibraryService and TechnicalLibraryWorkspaceQuery,
 * OV-05): IFRS, ISA and firm guidance. Entries are prepared as drafts and published by a second approver; publishing
 * supersedes the previous version, which stays readable in history. Search covers the published versions the actor's
 * audience allows and always names the version it matched.
 *
 * Source roles map onto identity roles (docs/parity D-P52): a reader is active internal staff (PREPARER, REVIEWER,
 * APPROVER or ADMIN) holding a current grant in the firm; the Partners and managers audience is a REVIEWER, APPROVER
 * or ADMIN reader; curators (source Manager, Partner, Administrator) are REVIEWER or APPROVER readers and publishers
 * (source Partner, Administrator) APPROVER readers, because ADMIN holds no business authority (D-P10).
 */
export type LibraryActor = Pick<StaffSessionActor, 'userId' | 'firmId'>;
export type LibraryCatalogueItem = {
  id: string; code: string; title: string; category: string; audience: string; publishedVersion: number | null; hasDraft: boolean;
};
export type LibraryVersionView = {
  id: string; version: number; status: string; effectiveFrom: string; sourceReference: string; contentSha256: string; body: string | null;
};
export type LibraryEntryView = { id: string; code: string; title: string; category: string; version: LibraryVersionView; history: LibraryVersionView[] };
export type LibraryHit = { documentId: string; code: string; title: string; category: string; version: number; effectiveFrom: string; snippet: string };

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

export const LIBRARY_CATEGORIES: readonly string[] = ['IFRS', 'ISA', 'FIRM_GUIDANCE'];
const ALL_STAFF = 'ALL_STAFF', PARTNERS_MANAGERS = 'PARTNERS_MANAGERS';
const DRAFT = 'DRAFT', PUBLISHED = 'PUBLISHED', SUPERSEDED = 'SUPERSEDED';
const READERS: readonly string[] = ['PREPARER', 'REVIEWER', 'APPROVER', 'ADMIN'];
const SENIOR: readonly string[] = ['REVIEWER', 'APPROVER', 'ADMIN'];
const CURATORS: readonly string[] = ['REVIEWER', 'APPROVER'];
const PUBLISHERS: readonly string[] = ['APPROVER'];
const MAX_BODY = 200_000;

const deniedAccess = () => refusal('scope.denied', 'Access denied.');
const invalidEntry = () => refusal('library.invalid', 'A code, title, category (IFRS, ISA or firm guidance) and audience are required.');
const invalidContent = () => refusal('library.invalid', 'The content and its authoritative source reference are required.');

/** .NET string.Trim: Unicode white space at either end. */
export const trimInvariant = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
/** .NET ToUpperInvariant: the simple, one-to-one upper-case mapping of each UTF-16 unit ("ß" stays "ß"). */
export const upperInvariant = (value: string) => [...value].map(char => {
  const upper = char.toUpperCase();
  return upper.length === char.length ? upper : char;
}).join('');
const upperUnit = (unit: string) => {
  const upper = unit.toUpperCase();
  return upper.length === 1 ? upper : unit;
};
/** .NET IndexOf with StringComparison.OrdinalIgnoreCase over UTF-16 units. */
export function indexOfIgnoreCase(text: string, term: string): number {
  if (term.length === 0) return 0;
  const target = Array.from({ length: term.length }, (_, i) => upperUnit(term[i]!));
  for (let start = 0; start + term.length <= text.length; start++) {
    let matched = true;
    for (let offset = 0; offset < term.length; offset++) {
      if (upperUnit(text[start + offset]!) !== target[offset]) { matched = false; break; }
    }
    if (matched) return start;
  }
  return -1;
}
const blank = (value: unknown): value is null | undefined => value === null || value === undefined || (typeof value === 'string' && trimInvariant(value).length === 0);
const day = (value: Date) => value.toISOString().slice(0, 10);
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

/** Source Snippet: up to 160 units around the first match, or the start of the body. */
export function librarySnippet(body: string, term: string): string {
  const index = indexOfIgnoreCase(body, term);
  if (index < 0) return body.length <= 160 ? body : `${body.slice(0, 157)}…`;
  const start = Math.max(0, index - 60);
  const length = Math.min(body.length - start, 160);
  return (start > 0 ? '…' : '') + body.slice(start, start + length) + (start + length < body.length ? '…' : '');
}

/** The actor's identity role when they are an active library reader with a current grant in the firm, else null. */
async function libraryRole(actor: LibraryActor, client: Client = db): Promise<string | null> {
  const at = new Date();
  const [identity, grants] = await Promise.all([
    client.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    client.roleGrant.findMany({ where: { userId: actor.userId, ...ACTIVE_GRANT(actor.firmId, at) } }),
  ]);
  if (!identity?.active || !READERS.includes(identity.role)) return null;
  return grants.some(grant => isActive(grant, at)) ? identity.role : null;
}

/** Source AudiencesAsync: no audience for a non-reader, the senior audience for Partners and managers. */
const audiencesFor = (role: string | null): string[] => role === null ? [] : SENIOR.includes(role) ? [ALL_STAFF, PARTNERS_MANAGERS] : [ALL_STAFF];

async function requireRole(actor: LibraryActor, allowed: readonly string[], client: Client): Promise<void> {
  const role = await libraryRole(actor, client);
  if (role === null || !allowed.includes(role)) throw deniedAccess();
}

function uniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; message?: string; meta?: { driverAdapterError?: { cause?: { originalCode?: string } } } } | null;
  return candidate?.code === 'P2002' || candidate?.meta?.driverAdapterError?.cause?.originalCode === '23505' || /unique constraint|duplicate key/i.test(candidate?.message ?? '');
}

async function lockDocument(tx: Tx, firmId: string, documentId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "TechnicalLibraryDocument" WHERE id = ${documentId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
  return rows.length === 1;
}

/** Source DraftVersionAsync input check: content up to 200,000 characters and a source reference. */
function contentOf(body: unknown, sourceReference: unknown): { body: string; sourceReference: string } {
  if (typeof body !== 'string' || blank(body) || body.length > MAX_BODY || typeof sourceReference !== 'string' || blank(sourceReference)) throw invalidContent();
  return { body: trimInvariant(body), sourceReference: trimInvariant(sourceReference) };
}

async function insertDraft(tx: Tx, actor: LibraryActor, documentId: string, content: { body: string; sourceReference: string }, effectiveFrom: string): Promise<string> {
  if (await tx.technicalLibraryVersion.count({ where: { firmId: actor.firmId, documentId, status: DRAFT } }) > 0)
    throw refusal('protected-state.denied', 'A draft version is already awaiting publication.');
  const latest = await tx.technicalLibraryVersion.aggregate({ where: { firmId: actor.firmId, documentId }, _max: { version: true } });
  const id = uuidv7();
  await tx.technicalLibraryVersion.create({ data: {
    id, firmId: actor.firmId, documentId, version: (latest._max.version ?? 0) + 1, body: content.body, sourceReference: content.sourceReference,
    effectiveFrom: new Date(`${effectiveFrom}T00:00:00Z`), status: DRAFT, contentSha256: sha256(content.body), preparedByUserId: actor.userId,
    preparedAt: new Date(),
  } });
  return id;
}

/**
 * Source CreateAsync: a new entry and its first draft, effective today (UTC). The code is trimmed and upper-cased and
 * unique in the firm. Unlike the source, the content is checked before anything is written and the entry and its draft
 * are written together, so a refused draft never leaves an entry without a version that holds its code (D-P52).
 */
export async function createLibraryEntry(actor: LibraryActor, input: {
  code: unknown; title: unknown; category: unknown; audience: unknown; body: unknown; sourceReference: unknown;
}): Promise<string> {
  const category = upperInvariant(trimInvariant(typeof input.category === 'string' ? input.category : ''));
  const audience = upperInvariant(trimInvariant(typeof input.audience === 'string' ? input.audience : ''));
  if (typeof input.code !== 'string' || blank(input.code) || trimInvariant(input.code).length > 40 || typeof input.title !== 'string' || blank(input.title) ||
      !LIBRARY_CATEGORIES.includes(category) || (audience !== ALL_STAFF && audience !== PARTNERS_MANAGERS)) throw invalidEntry();
  const content = contentOf(input.body, input.sourceReference);
  const code = upperInvariant(trimInvariant(input.code)), title = trimInvariant(input.title);
  const duplicate = () => refusal('library.duplicate-code', 'That library code already exists. Choose another code or open the entry to prepare a new version.');
  try {
    return await db.$transaction(async tx => {
      await requireRole(actor, CURATORS, tx);
      if (await tx.technicalLibraryDocument.findUnique({ where: { firmId_code: { firmId: actor.firmId, code } }, select: { id: true } })) throw duplicate();
      const id = uuidv7();
      await tx.technicalLibraryDocument.create({ data: { id, firmId: actor.firmId, code, title, category, audience, createdByUserId: actor.userId, createdAt: new Date() } });
      await insertDraft(tx, actor, id, content, day(new Date()));
      return id;
    });
  } catch (error) {
    if (uniqueViolation(error)) throw duplicate();
    throw error;
  }
}

/** Source DraftVersionAsync: the next version of an entry as its one draft awaiting publication. */
export async function draftLibraryVersion(actor: LibraryActor, documentId: string, input: { body: unknown; sourceReference: unknown }, effectiveFrom: string): Promise<string> {
  const content = contentOf(input.body, input.sourceReference);
  try {
    return await db.$transaction(async tx => {
      await requireRole(actor, CURATORS, tx);
      if (!await lockDocument(tx, actor.firmId, documentId)) throw deniedAccess();
      return insertDraft(tx, actor, documentId, content, effectiveFrom);
    });
  } catch (error) {
    if (uniqueViolation(error)) throw refusal('protected-state.denied', 'A draft version is already awaiting publication.');
    throw error;
  }
}

/** Source PublishAsync: another Partner publishes the draft and the previous published version is superseded. */
export async function publishLibraryVersion(actor: LibraryActor, versionId: string): Promise<boolean> {
  return db.$transaction(async tx => {
    await requireRole(actor, PUBLISHERS, tx);
    const located = await tx.technicalLibraryVersion.findFirst({ where: { id: versionId, firmId: actor.firmId }, select: { documentId: true } });
    if (!located || !await lockDocument(tx, actor.firmId, located.documentId)) throw deniedAccess();
    const version = await tx.technicalLibraryVersion.findFirstOrThrow({ where: { id: versionId, firmId: actor.firmId } });
    if (version.status === PUBLISHED) return true;
    if (version.status !== DRAFT) throw refusal('protected-state.denied', 'Only a draft can be published.');
    if (version.preparedByUserId === actor.userId) throw refusal('scope.denied', 'Another Partner or administrator must publish what you prepared.');
    await tx.technicalLibraryVersion.updateMany({ where: { firmId: actor.firmId, documentId: version.documentId, status: PUBLISHED }, data: { status: SUPERSEDED } });
    await tx.technicalLibraryVersion.update({ where: { id: version.id }, data: { status: PUBLISHED, approvedByUserId: actor.userId, publishedAt: new Date() } });
    return true;
  });
}

/** Source ListAsync through CatalogueAsync: the entries the actor's audience allows, by category then code. */
export async function libraryCatalogue(actor: LibraryActor): Promise<LibraryCatalogueItem[]> {
  return db.$transaction(async tx => {
    const audiences = audiencesFor(await libraryRole(actor, tx));
    if (audiences.length === 0) return [];
    const documents = await tx.technicalLibraryDocument.findMany({
      where: { firmId: actor.firmId, audience: { in: audiences } }, orderBy: [{ category: 'asc' }, { code: 'asc' }],
    });
    const versions = await tx.technicalLibraryVersion.findMany({
      where: { firmId: actor.firmId, documentId: { in: documents.map(document => document.id) }, status: { in: [PUBLISHED, DRAFT] } },
      select: { documentId: true, version: true, status: true },
    });
    const published = new Map<string, number>();
    const drafts = new Set<string>();
    for (const version of versions) {
      if (version.status === PUBLISHED) published.set(version.documentId, version.version);
      if (version.status === DRAFT) drafts.add(version.documentId);
    }
    return documents.map(document => ({
      id: document.id, code: document.code, title: document.title, category: document.category, audience: document.audience,
      publishedVersion: published.get(document.id) ?? null, hasDraft: drafts.has(document.id),
    }));
  }, { isolationLevel: 'RepeatableRead' });
}

const libraryVersionMetadata = {
  id: true, version: true, status: true, effectiveFrom: true, sourceReference: true, contentSha256: true,
} as const satisfies Prisma.TechnicalLibraryVersionSelect;

type LibraryVersionMetadata = Prisma.TechnicalLibraryVersionGetPayload<{ select: typeof libraryVersionMetadata }>;
const versionView = (version: LibraryVersionMetadata, body: string | null = null): LibraryVersionView => ({
  id: version.id, version: version.version, status: version.status, effectiveFrom: day(version.effectiveFrom), sourceReference: version.sourceReference,
  contentSha256: version.contentSha256, body,
});

/**
 * Source OpenAsync: an entry the actor's audience allows, with its history (drafts only for curators), opened at the
 * requested version, else the published version, else the newest readable one.
 */
export async function openLibraryEntry(actor: LibraryActor, documentId: string, requested: number | null): Promise<LibraryEntryView> {
  return db.$transaction(async tx => {
    const role = await libraryRole(actor, tx);
    const document = await tx.technicalLibraryDocument.findFirst({ where: { id: documentId, firmId: actor.firmId } });
    if (!document || !audiencesFor(role).includes(document.audience)) throw deniedAccess();
    const curator = role !== null && CURATORS.includes(role);
    const scope = { firmId: actor.firmId, documentId, ...(curator ? {} : { status: { not: DRAFT } }) };
    const history = await tx.technicalLibraryVersion.findMany({
      where: scope, orderBy: { version: 'desc' }, select: libraryVersionMetadata,
    });
    const chosen = requested === null ? history.find(version => version.status === PUBLISHED) ?? history[0] : history.find(version => version.version === requested);
    if (!chosen) throw refusal('gate.blocked', 'No readable version exists yet.');
    // History never returns text. Read only the chosen immutable body from the same authorized snapshot.
    const content = await tx.technicalLibraryVersion.findFirst({
      where: { ...scope, id: chosen.id }, select: { body: true },
    });
    if (!content) throw refusal('gate.blocked', 'No readable version exists yet.');
    return {
      id: document.id, code: document.code, title: document.title, category: document.category,
      version: versionView(chosen, content.body), history: history.map(version => versionView(version)),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

/**
 * Source SearchAsync through the workspace query: a term over 100 characters is refused; a trimmed term of 2 to 100
 * characters matches the title, code or body of the published versions the actor's audience allows, ignoring case,
 * 20 at most by code.
 */
export async function searchLibrary(actor: LibraryActor, rawTerm: string): Promise<LibraryHit[]> {
  if (rawTerm.length > 100) throw refusal('request.invalid', 'Search terms are limited to 100 characters.');
  const term = trimInvariant(rawTerm);
  if (term.length < 2) return [];
  return db.$transaction(async tx => {
    const audiences = audiencesFor(await libraryRole(actor, tx));
    if (audiences.length === 0) return [];
    // Source searches literal substrings, not SQL wildcard patterns. Keep scope, sorting and
    // the first-20 limit inside the same PostgreSQL query, before materializing large bodies.
    const rows = await tx.$queryRaw<{
      documentId: string; code: string; title: string; category: string;
      version: number; effectiveFrom: Date; body: string;
    }[]>`
      SELECT d.id AS "documentId", d.code, d.title, d.category, v.version, v."effectiveFrom", v.body
      FROM public."TechnicalLibraryDocument" AS d
      JOIN public."TechnicalLibraryVersion" AS v ON (v."firmId", v."documentId") = (d."firmId", d.id)
      WHERE d."firmId" = ${actor.firmId}::uuid AND d.audience IN (${Prisma.join(audiences)})
        AND v.status = ${PUBLISHED}
        AND (strpos(lower(d.title), lower(${term}::text)) > 0 OR strpos(lower(d.code), lower(${term}::text)) > 0
          OR strpos(lower(v.body), lower(${term}::text)) > 0)
      ORDER BY d.code ASC
      LIMIT 20`;
    return rows.map(({ effectiveFrom, body, ...row }) => ({
      ...row, effectiveFrom: day(effectiveFrom), snippet: librarySnippet(body, term),
    }));
  }, { isolationLevel: 'RepeatableRead' });
}
