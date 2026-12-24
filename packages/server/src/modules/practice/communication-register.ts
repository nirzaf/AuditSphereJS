import { archiveContentState } from '../governance/public.js';
import { createHash } from 'node:crypto';
import { staffRoles } from '@auditsphere/contracts';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { recordAuditEvent } from '../../platform/audit.js';
import { hasCommittedAuditFreeze } from '../reporting/public.js';
import { refusal } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import { canManageEngagement, type EngagementActor } from './engagement-authority.js';
import { dateOfDay, dayOf, hasControl, isoDay, parseDay, todayDay, trimText } from './resource-planning.js';
import { ACTIVE_GRANT } from '../../platform/authorization.js';

/**
 * Engagement communication register (source EngagementCommunicationRegister, docs/parity D-P53): an internal,
 * append-only record of meetings, telephone conversations and correspondence with any follow-up commitment. Recording a
 * note contacts no one. Reading and recording need engagement management authority (D-P46): the source's Manager,
 * Partner or Administrator, where the operational ADMIN holds none (D-P10). A committed archive lock keeps
 * historical notes readable but closes the ordinary register to new entries.
 */
type Client = Prisma.TransactionClient | typeof db;
type Tx = Prisma.TransactionClient;

export const COMMUNICATION_KINDS = ['MEETING', 'PHONE_CALL', 'CORRESPONDENCE'] as const;
const PAGE_SIZE = 20;
const STAFF_CHOICE_LIMIT = 100;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAFF_ROLES: string[] = [...staffRoles];
/** .NET default(DateOnly), 0001-01-01, which the source refuses as no date. */
const DEFAULT_DAY = parseDay('0001-01-01');

export type RecordCommunicationRequest = {
  requestId: string; kind: string | null; occurredOn: number | null; subject: string | null; notes: string | null;
  correspondenceReference: string | null; commitment: string | null; followUpOn: number | null; responsibleUserId: string | null;
};
type CanonicalCommunication = {
  requestId: string; kind: string; occurredOn: number; subject: string; notes: string;
  correspondenceReference: string | null; commitment: string | null; followUpOn: number | null; responsibleUserId: string | null;
};
export type CommunicationNoteReceipt = { engagementId: string; requestId: string; noteId: string };

const denied = () => refusal('scope.denied', 'The communication register is unavailable in your current engagement scope.');
const invalid = () => refusal('communication.invalid',
  'Choose a type and past or current date, then provide a subject and notes. A correspondence needs a reference. A follow-up needs a commitment, date and responsible staff member.');

const optionalText = (value: string | null) => value === null || trimText(value) === '' ? null : trimText(value);

/** Source Canonical: trimmed text within the source limits, a past or current date, and a complete follow-up. */
export function canonicalCommunication(request: RecordCommunicationRequest, today: number): CanonicalCommunication | null {
  const subject = request.subject === null ? null : trimText(request.subject);
  const notes = request.notes === null ? null : trimText(request.notes);
  const reference = optionalText(request.correspondenceReference);
  const commitment = optionalText(request.commitment);
  const { kind, occurredOn, followUpOn, responsibleUserId } = request;
  if (request.requestId === EMPTY_GUID || kind === null || !(COMMUNICATION_KINDS as readonly string[]).includes(kind) ||
      occurredOn === null || occurredOn > today || subject === null || notes === null ||
      subject.length < 1 || subject.length > 200 || hasControl(subject) || notes.length < 1 || notes.length > 6000 ||
      notes.includes('\0') || (reference !== null && (reference.length > 250 || hasControl(reference))) ||
      (commitment !== null && (commitment.length > 2000 || commitment.includes('\0'))) ||
      (kind === 'CORRESPONDENCE' && reference === null) || responsibleUserId === EMPTY_GUID ||
      (followUpOn === null) !== (responsibleUserId === null) ||
      (followUpOn !== null && (followUpOn < occurredOn || commitment === null)))
    return null;
  return { requestId: request.requestId, kind, occurredOn, subject, notes, correspondenceReference: reference, commitment, followUpOn, responsibleUserId };
}

/** The engagement's client when the actor holds management authority over it; otherwise null. */
async function authorizedClient(client: Client, actor: EngagementActor, engagementId: string): Promise<string | null> {
  const engagement = await client.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { clientId: true } });
  if (!engagement) return null;
  return await canManageEngagement(client, actor, { clientId: engagement.clientId, engagementId }) ? engagement.clientId : null;
}

/** A stored archive label is not freeze evidence, but an inconsistent archived record is not writable. */
async function registerWriteState(tx: Tx, firmId: string, clientId: string, engagementId: string) {
  const scope = { firmId, clientId, engagementId };
  const state = await archiveContentState(tx, scope);
  if (state !== 'ARCHIVED') return state;
  return await hasCommittedAuditFreeze(tx, scope) ? 'FROZEN' : 'ARCHIVE_UNVERIFIED';
}

/** Source EligibleStaff: active firm staff holding a current grant for the whole firm, the client or this engagement; here also on its team (R23-D08). */
const eligibleStaff = (firmId: string, clientId: string, engagementId: string, at: Date) => ({
  active: true, role: { in: STAFF_ROLES }, memberships: { some: { firmId, clientId, engagementId } },
  grants: { some: { AND: [ACTIVE_GRANT(firmId, at), { OR: [
    { clientId: null, engagementId: null },
    { clientId, OR: [{ engagementId: null }, { engagementId }] },
  ] }] } },
}) satisfies Prisma.UserWhereInput;

const nameOf = (user: { displayName: string | null; email: string }) => user.displayName ?? user.email;
const receiptOf = (note: { engagementId: string; requestId: string; id: string }): CommunicationNoteReceipt =>
  ({ engagementId: note.engagementId, requestId: note.requestId, noteId: note.id });

/** Source ReadAsync: one register page of 20 newest-first notes and up to 100 follow-up staff choices from one snapshot. */
export async function communicationRegister(actor: EngagementActor, engagementId: string, page: number) {
  if (!Number.isInteger(page) || page < 0 || page > 1000) throw refusal('request.invalid', 'Choose a valid register page.');
  const now = new Date();
  const result = await db.$transaction(async tx => {
    const clientId = await authorizedClient(tx, actor, engagementId);
    if (!clientId) throw denied();
    const canRecord = await registerWriteState(tx, actor.firmId, clientId, engagementId) === 'WRITABLE';
    const rows = await tx.engagementCommunicationNote.findMany({
      where: { firmId: actor.firmId, clientId, engagementId },
      orderBy: [{ occurredOn: 'desc' }, { recordedAt: 'desc' }, { id: 'desc' }],
      skip: page * PAGE_SIZE, take: PAGE_SIZE + 1,
    });
    const hasMore = rows.length > PAGE_SIZE;
    const notes = rows.slice(0, PAGE_SIZE);
    const ids = [...new Set(notes.flatMap(n => n.responsibleUserId ? [n.authorUserId, n.responsibleUserId] : [n.authorUserId]))];
    const [people, staff] = await Promise.all([
      tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, email: true } }),
      canRecord ? tx.user.findMany({
        where: eligibleStaff(actor.firmId, clientId, engagementId, now),
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: STAFF_CHOICE_LIMIT, select: { id: true, displayName: true, email: true },
      }) : [],
    ]);
    const names = new Map(people.map(user => [user.id, nameOf(user)]));
    return {
      clientId,
      view: {
        engagementId, canRecord, page, hasMore,
        entries: notes.map(note => ({
          id: note.id, kind: note.kind, occurredOn: isoDay(dayOf(note.occurredOn)), subject: note.subject, notes: note.notes,
          correspondenceReference: note.correspondenceReference, commitment: note.commitment,
          followUpOn: note.followUpOn ? isoDay(dayOf(note.followUpOn)) : null,
          responsibleName: note.responsibleUserId ? names.get(note.responsibleUserId) ?? null : null,
          recordedByName: names.get(note.authorUserId) ?? null, recordedAtUtc: note.recordedAt.toISOString(),
        })),
        eligibleStaff: staff.map(user => ({ userId: user.id, name: nameOf(user) })),
      },
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (await authorizedClient(db, actor, engagementId) !== result.clientId) throw denied();
  return result.view;
}

function digestOf(actor: EngagementActor, clientId: string, engagementId: string, input: CanonicalCommunication): string {
  const canonical = {
    firmId: actor.firmId, clientId, engagementId, userId: actor.userId,
    input: { ...input, occurredOn: isoDay(input.occurredOn), followUpOn: input.followUpOn === null ? null : isoDay(input.followUpOn) },
  };
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

/** Source RecordAsync: appends one note under the author's request key; the same key with the same note answers its receipt. */
export async function recordCommunication(actor: EngagementActor, engagementId: string, request: RecordCommunicationRequest): Promise<CommunicationNoteReceipt> {
  const input = canonicalCommunication(request, todayDay());
  if (!input) throw invalid();
  const clientId = await authorizedClient(db, actor, engagementId);
  if (!clientId) throw denied();
  const result = await db.$transaction(async (tx: Tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Engagement"
      WHERE id = ${engagementId}::uuid AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE`;
    if (locked.length !== 1 || await authorizedClient(tx, actor, engagementId) !== clientId) throw denied();
    const digest = digestOf(actor, clientId, engagementId, input);
    const prior = await tx.engagementCommunicationNote.findFirst({
      where: { firmId: actor.firmId, clientId, engagementId, authorUserId: actor.userId, requestId: input.requestId },
    });
    if (prior) {
      if (prior.requestDigest !== digest) throw refusal('idempotency.conflict', 'This request key is already bound to different notes.');
      return { receipt: receiptOf(prior) } as const;
    }
    // The original command and the manual/scheduled archive lock take the same
    // engagement row. Replay is checked first; it does not append a new note.
    const state = await registerWriteState(tx, actor.firmId, clientId, engagementId);
    if (state === 'ARCHIVE_UNVERIFIED')
      throw refusal('gate.blocked', 'The archived state cannot be reconciled with its retained lock.');
    if (state === 'UNVERIFIED')
      throw refusal('gate.blocked', 'The archive deadline is unavailable. Ask the Records owner to review the file.');
    if (state === 'FROZEN' || state === 'OVERDUE') {
      await recordAuditEvent(tx, { engagementId, actorId: actor.userId,
        action: state === 'OVERDUE' ? 'OVERDUE_ENGAGEMENT_WRITE_REFUSED' : 'FROZEN_ENGAGEMENT_WRITE_REFUSED',
        resource: { type: 'engagement-communication-register', id: engagementId },
        payload: { writeType: 'ENGAGEMENT_COMMUNICATION_NOTE' } });
      // Record the authorized refusal without storing the submitted notes or rolling back the audit entry.
      return { blocked: state } as const;
    }
    if (input.responsibleUserId !== null && !await tx.user.findFirst({
      where: { id: input.responsibleUserId, ...eligibleStaff(actor.firmId, clientId, engagementId, new Date()) }, select: { id: true },
    }))
      throw refusal('communication.staff-unavailable', 'Choose a current staff member for this engagement.');
    const note = await tx.engagementCommunicationNote.create({
      data: {
        id: uuidv7(), firmId: actor.firmId, clientId, engagementId, authorUserId: actor.userId,
        requestId: input.requestId, requestDigest: digest, kind: input.kind, occurredOn: dateOfDay(input.occurredOn),
        subject: input.subject, notes: input.notes, correspondenceReference: input.correspondenceReference,
        commitment: input.commitment, followUpOn: input.followUpOn === null ? null : dateOfDay(input.followUpOn),
        responsibleUserId: input.responsibleUserId, recordedAt: new Date(),
      },
    });
    if (await authorizedClient(tx, actor, engagementId) !== clientId) throw denied();
    return { receipt: receiptOf(note) } as const;
  });
  if ('blocked' in result) throw refusal('protected-state.denied', result.blocked === 'OVERDUE'
    ? 'The archive deadline has passed. The register is read-only.'
    : 'The archived engagement is read-only. An amendment never reopens the original file.');
  return result.receipt;
}

/** Source ReceiptAsync: the author's own note for a request key. */
export async function communicationReceipt(actor: EngagementActor, engagementId: string, requestId: string): Promise<CommunicationNoteReceipt> {
  const clientId = await authorizedClient(db, actor, engagementId);
  if (!clientId) throw denied();
  const note = await db.engagementCommunicationNote.findFirst({
    where: { firmId: actor.firmId, clientId, engagementId, authorUserId: actor.userId, requestId },
  });
  if (await authorizedClient(db, actor, engagementId) !== clientId) throw denied();
  if (!note) throw refusal('communication.receipt-not-found', 'No matching register receipt has been observed.');
  return receiptOf(note);
}

// ---------------------------------------------------------------- request decoding

/**
 * Source RecordEngagementCommunication bound by System.Text.Json web defaults: names match case-insensitively, a value of
 * the wrong type, a malformed GUID or date, or an explicit null for the request key refuses the request; a missing
 * member takes its default (the empty GUID, the default date or null), which the register then refuses as invalid.
 */
export function communicationInput(body: unknown): RecordCommunicationRequest {
  const bad = () => refusal('request.invalid', 'The request is invalid.');
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw bad();
  const fields = new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
  const text = (name: string) => {
    const value = fields.get(name);
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw bad();
    return value;
  };
  const guid = (name: string) => {
    const value = text(name);
    if (value === null) return null;
    if (!GUID.test(value)) throw bad();
    return value.toLowerCase();
  };
  const day = (name: string, required: boolean) => {
    if (required && fields.get(name) === null) throw bad();
    const value = text(name);
    if (value === null) return null;
    const parsed = parseDay(value);
    if (parsed === null) throw bad();
    return parsed;
  };
  if (fields.get('requestid') === null) throw bad();
  const occurredOn = day('occurredon', true);
  return {
    requestId: guid('requestid') ?? EMPTY_GUID, kind: text('kind'), occurredOn: occurredOn === DEFAULT_DAY ? null : occurredOn,
    subject: text('subject'), notes: text('notes'), correspondenceReference: text('correspondencereference'),
    commitment: text('commitment'), followUpOn: day('followupon', false), responsibleUserId: guid('responsibleuserid'),
  };
}
