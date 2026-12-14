import { db } from '../../platform/db.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

/**
 * Purpose-specific correspondence routing for the ported UI (source PracticeCrmService.Routing and
 * the /api/ui/clients/{id}/routings endpoints).
 *
 * A routing designates one contact of the client for one correspondence purpose (COMMERCIAL,
 * FINANCE, AUDIT_FIELDWORK, COMPLETION) over an optional date range. Assigning a primary demotes
 * the earlier primary for that purpose; revocation keeps the row with who revoked it and why.
 * Resolution returns the unique current recipient for a purpose and date, reports when there is
 * none or more than one, and accepts an explicit override recipient only with a documented reason.
 *
 * Authority is the client preparation scope, which is this application's form of the source's
 * commercial roles on the client (Administrator, Partner, Manager, Relationship Manager).
 * These routings are separate from ClientContact.role, which addresses system documents (D-P6).
 */
export const correspondencePurposes = ['COMMERCIAL', 'FINANCE', 'AUDIT_FIELDWORK', 'COMPLETION'] as const;

export type ClientContactRoutingView = {
  id: string; clientContactId: string; contactName: string; contactEmail: string; contactPhone: string | null; contactRole: string | null;
  contactTitle: string | null; signatoryAuthority: string | null; purpose: string; effectiveFrom: string | null; effectiveTo: string | null;
  isPrimaryForPurpose: boolean; createdAt: string; isActive: boolean;
};
export type RecipientResolutionStatus = 'Resolved' | 'NoRecipient' | 'Ambiguous' | 'Overridden' | 'Denied';
export type RecipientResolution = {
  status: RecipientResolutionStatus; clientContactId: string | null; fullName: string | null; email: string | null; role: string | null;
  title: string | null; purpose: string | null; message: string | null; wasOverridden: boolean; overriddenByUserId: string | null;
  overrideReason: string | null; routingId: string | null;
};

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_REASON = 2000;

const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const blank = (value: unknown) => typeof value !== 'string' || trim(value).length === 0;
const requestInvalid = () => new UiError(400, 'request.invalid');

async function authorized(actor: StaffSessionActor, clientId: string) {
  const scope = await clientPreparationScope(actor);
  return !!scope?.clientIds.has(clientId);
}

/** A calendar date in yyyy-MM-dd (what the UI's date inputs send), or null when it is not one. */
function calendarDate(value: string): Date | null {
  const match = DATE.exec(value);
  if (!match) return null;
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return at.toISOString().slice(0, 10) === value && Number(match[1]) >= 1 ? at : null;
}
const dateText = (value: Date | null) => value ? value.toISOString().slice(0, 10) : null;

/** GET /clients/{id}/routings: the client's current routings, purpose first, primary first, newest first. */
export async function clientRoutings(actor: StaffSessionActor, clientId: string): Promise<ClientContactRoutingView[]> {
  if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied');
  const rows = await db.clientContactRouting.findMany({
    where: { firmId: actor.firmId, clientId, revokedAt: null, contact: { firmId: actor.firmId, clientId } },
    orderBy: [{ purpose: 'asc' }, { isPrimaryForPurpose: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
    include: { contact: { select: { name: true, email: true, phone: true, contactRole: true, role: true, title: true, signatoryAuthority: true, isActive: true } } },
  });
  if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied');
  return rows.map(r => ({
    id: r.id, clientContactId: r.clientContactId, contactName: r.contact.name, contactEmail: r.contact.email, contactPhone: r.contact.phone,
    contactRole: r.contact.contactRole ?? r.contact.role, contactTitle: r.contact.title, signatoryAuthority: r.contact.signatoryAuthority,
    purpose: r.purpose, effectiveFrom: dateText(r.effectiveFrom), effectiveTo: dateText(r.effectiveTo), isPrimaryForPurpose: r.isPrimaryForPurpose,
    createdAt: r.createdAt.toISOString(), isActive: r.contact.isActive,
  }));
}

type AssignInput = { clientContactId: string; purpose: string; effectiveFrom: Date | null; effectiveTo: Date | null; isPrimaryForPurpose: boolean };

function assignInput(raw: unknown): AssignInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw requestInvalid();
  const input = raw as Record<string, unknown>;
  const contactId = input['clientContactId'], purpose = input['purpose'], primary = input['isPrimaryForPurpose'] ?? true;
  if (typeof contactId !== 'string' || !GUID.test(contactId) || contactId === EMPTY_GUID || blank(purpose) || typeof primary !== 'boolean') throw requestInvalid();
  const date = (key: string) => {
    const value = input[key];
    if (value === undefined || value === null || (typeof value === 'string' && !trim(value))) return null;
    const at = typeof value === 'string' ? calendarDate(trim(value)) : null;
    if (!at) throw requestInvalid();
    return at;
  };
  return { clientContactId: contactId.toLowerCase(), purpose: purpose as string, effectiveFrom: date('effectiveFrom'), effectiveTo: date('effectiveTo'), isPrimaryForPurpose: primary };
}

/** POST /clients/{id}/routings: assigns a contact to a purpose; a primary assignment demotes the earlier primary. */
export async function assignClientRouting(actor: StaffSessionActor, clientId: string, body: unknown): Promise<{ id: string }> {
  const input = assignInput(body);
  const purpose = trim(input.purpose).toUpperCase();
  if (!(correspondencePurposes as readonly string[]).includes(purpose))
    throw new UiError(400, 'crm.invalid', `Purpose must be one of ${correspondencePurposes.join(', ')}.`);
  if (input.effectiveFrom && input.effectiveTo && input.effectiveFrom > input.effectiveTo)
    throw new UiError(400, 'crm.invalid', 'Effective from must precede or equal effective to.');
  return db.$transaction(async tx => {
    // Serialize routing changes per client, as the source locks the firm safety state.
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!locked.length || !(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied', 'This client routing workspace is unavailable.');
    const contact = await tx.clientContact.findFirst({ where: { id: input.clientContactId, firmId: actor.firmId, clientId }, select: { isActive: true } });
    if (!contact) throw new UiError(403, 'scope.denied', 'Contact not found for this client.');
    if (!contact.isActive) throw new UiError(400, 'gate.blocked', 'Deactivated contacts cannot receive correspondence routing assignments.');
    if (input.isPrimaryForPurpose) {
      await tx.clientContactRouting.updateMany({
        where: { firmId: actor.firmId, clientId, purpose, isPrimaryForPurpose: true, revokedAt: null }, data: { isPrimaryForPurpose: false },
      });
    }
    const routing = await tx.clientContactRouting.create({
      data: {
        firmId: actor.firmId, clientId, clientContactId: input.clientContactId, purpose, effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo, isPrimaryForPurpose: input.isPrimaryForPurpose, createdBy: actor.userId,
      },
      select: { id: true },
    });
    if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied', 'This client routing workspace is unavailable.');
    return { id: routing.id };
  });
}

/** DELETE /clients/{id}/routings/{routingId}: revokes with a reason; revoking a revoked routing succeeds unchanged. */
export async function revokeClientRouting(actor: StaffSessionActor, clientId: string, routingId: string, body: unknown): Promise<{ success: true }> {
  const reasonRaw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>)['reason'] : undefined;
  if (blank(reasonRaw)) throw requestInvalid();
  const reason = trim(reasonRaw as string);
  if (reason.length > MAX_REASON || reason.includes('\u0000'))
    throw new UiError(400, 'crm.invalid', `The revocation reason must be ${MAX_REASON.toLocaleString('en-US')} characters or fewer.`);
  return db.$transaction(async tx => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
    if (!locked.length || !(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied', 'This client routing workspace is unavailable.');
    const routing = await tx.clientContactRouting.findFirst({ where: { id: routingId, firmId: actor.firmId, clientId }, select: { revokedAt: true } });
    if (!routing) throw new UiError(403, 'scope.denied', 'Routing assignment not found.');
    if (!routing.revokedAt) {
      await tx.clientContactRouting.update({ where: { id: routingId }, data: { revokedAt: new Date(), revokedBy: actor.userId, revocationReason: reason } });
    }
    if (!(await authorized(actor, clientId))) throw new UiError(403, 'scope.denied', 'This client routing workspace is unavailable.');
    return { success: true as const };
  });
}

const result = (status: RecipientResolutionStatus, purpose: string, message: string, extra: Partial<RecipientResolution> = {}): RecipientResolution => ({
  status, clientContactId: null, fullName: null, email: null, role: null, title: null, purpose, message, wasOverridden: false,
  overriddenByUserId: null, overrideReason: null, routingId: null, ...extra,
});
type ContactRow = { id: string; name: string; email: string; contactRole: string | null; role: string | null; title: string | null };
const recipient = (c: ContactRow) => ({ clientContactId: c.id, fullName: c.name, email: c.email, role: c.contactRole ?? c.role, title: c.title });

/**
 * GET /clients/{id}/routings/resolve. A denied resolution is a nondisclosing refusal (403), never a
 * business answer. An unreadable asOfDate falls back to today (UTC), as the source does.
 */
export async function resolveClientRouting(
  actor: StaffSessionActor, clientId: string, query: { purpose?: unknown; asOfDate?: unknown; overrideContactId?: unknown; overrideReason?: unknown },
): Promise<RecipientResolution> {
  if (blank(query.purpose)) throw requestInvalid();
  const override = query.overrideContactId;
  if (override !== undefined && (typeof override !== 'string' || (override !== '' && !GUID.test(override)))) throw requestInvalid();
  const purpose = trim(query.purpose as string).toUpperCase();
  const asOf = (typeof query.asOfDate === 'string' && calendarDate(trim(query.asOfDate))) || calendarDate(new Date().toISOString().slice(0, 10))!;
  const start = asOf, end = new Date(asOf.getTime() + 86_400_000);
  const denied = () => new UiError(403, 'scope.denied', 'Recipient resolution requires current commercial access to this client.');
  if (!(await authorized(actor, clientId))) throw denied();
  const contactSelect = { id: true, name: true, email: true, contactRole: true, role: true, title: true, isActive: true, validFrom: true, validTo: true } as const;

  if (typeof override === 'string' && override) {
    const reason = typeof query.overrideReason === 'string' ? trim(query.overrideReason) : '';
    if (!reason) return result('Ambiguous', purpose, 'A documented reason is mandatory when performing an authorized recipient override.');
    const contact = await db.clientContact.findFirst({ where: { id: override.toLowerCase(), firmId: actor.firmId, clientId }, select: contactSelect });
    if (!(await authorized(actor, clientId))) throw denied();
    if (!contact) return result('NoRecipient', purpose, 'The override recipient contact does not belong to the authorized client.');
    // Effective on the day: valid from before the day ends and valid to on or after it starts.
    if (!contact.isActive || (contact.validFrom && contact.validFrom >= end) || (contact.validTo && contact.validTo < start))
      return result('NoRecipient', purpose, 'The designated override recipient is inactive or outside its effective dates.');
    return result('Overridden', purpose, 'Recipient resolved via authorized override.', {
      ...recipient(contact), wasOverridden: true, overriddenByUserId: actor.userId, overrideReason: reason,
    });
  }

  // Two primary-first candidates distinguish no route, one route, one unique primary, or ambiguity.
  const candidates = await db.clientContactRouting.findMany({
    where: {
      firmId: actor.firmId, clientId, purpose, revokedAt: null,
      AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: asOf } }] }, { OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }] }],
      contact: {
        firmId: actor.firmId, clientId, isActive: true,
        AND: [{ OR: [{ validFrom: null }, { validFrom: { lt: end } }] }, { OR: [{ validTo: null }, { validTo: { gte: start } }] }],
      },
    },
    orderBy: [{ isPrimaryForPurpose: 'desc' }, { id: 'asc' }], take: 2,
    select: { id: true, isPrimaryForPurpose: true, contact: { select: contactSelect } },
  });
  if (!(await authorized(actor, clientId))) throw denied();
  if (!candidates.length)
    return result('NoRecipient', purpose, `No active recipient is designated for ${purpose}. Actionable contact assignment required.`);
  const primary = candidates.filter(c => c.isPrimaryForPurpose);
  const chosen = candidates.length === 1 ? candidates[0] : primary.length === 1 ? primary[0] : null;
  if (!chosen)
    return result('Ambiguous', purpose, `Multiple (at least ${candidates.length}) active contacts configured for ${purpose} without a unique primary recipient. Explicit selection required.`);
  return result('Resolved', purpose, 'Recipient resolved successfully.', { ...recipient(chosen.contact), routingId: chosen.id });
}
