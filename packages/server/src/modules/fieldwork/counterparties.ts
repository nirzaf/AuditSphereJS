import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { NativeBookkeepingCounterparty, NativeCounterpartyAmendment, NativeCounterpartyAmendmentDecision, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockNativeClient, nativeClientAccess } from './native-bookkeeping.js';
import { counterpartyCommand, counterpartyPage } from './counterparty-input.js';

type Tx = Prisma.TransactionClient;
type Amendment = NativeCounterpartyAmendment & { decision: NativeCounterpartyAmendmentDecision | null };
type Party = NativeBookkeepingCounterparty & { amendments: Amendment[] };
const deny = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(400, 'revision.stale');
const unavailable = () => new UiError(400, 'gate.blocked', 'Current native bookkeeping authority is required.');
const effective = { where: { decision: { is: { decision: 'APPROVE' } } },
  include: { decision: true }, orderBy: { revision: 'desc' }, take: 1 } as const;

function amendment(row: Amendment) {
  const { id, counterpartyId, displayName, address, taxIdentifier, contactDetails, paymentTerms, reason, decision } = row;
  return { id, counterpartyId, revision: String(row.revision), displayName, address, taxIdentifier, contactDetails,
    paymentTerms, reason, proposedByUserId: row.actorId, createdAt: row.createdAt.toISOString(),
    decision: decision?.decision ?? null, reviewReason: decision?.reason ?? null,
    reviewedByUserId: decision?.actorId ?? null };
}
function current(row: Party) {
  const { id, clientId, legalName, role, country, defaultCurrency, externalSystem, externalReference } = row;
  const approved = row.amendments[0];
  const { displayName, address, taxIdentifier, contactDetails, paymentTerms } = approved ?? row;
  return { id, clientId, legalName, displayName, role, address, country, taxIdentifier, contactDetails, paymentTerms,
    defaultCurrency, externalSystem, externalReference, createdByUserId: row.actorId, createdAt: row.createdAt.toISOString(),
    revision: String(approved?.revision ?? 1n), effectiveAmendmentId: approved?.id ?? null };
}
async function access(tx: Tx, actor: StaffSessionActor, clientId: string) {
  await requireStaffSession(tx, actor);
  const scope = await nativeClientAccess(tx, actor, clientId, 'counterparties');
  if (!scope) throw deny();
  return scope;
}

export async function readCounterparties(actor: StaffSessionActor, clientId: string, partyId: string | null, query: unknown) {
  const { page, pageSize, role } = counterpartyPage(query, !!partyId);
  const where = { firmId: actor.firmId, clientId };
  const snapshot = await db.$transaction(async tx => {
    const authority = await access(tx, actor, clientId);
    const base = { page, pageSize, bookkeepingActive: !!authority.mandateId, ...authority.permission };
    const window = { skip: page * pageSize, take: pageSize };
    if (partyId) {
      const row = await tx.nativeBookkeepingCounterparty.findFirst({ where: { ...where, id: partyId },
        include: { amendments: effective } });
      if (!row) throw deny();
      const party = { ...where, counterpartyId: partyId };
      const total = await tx.nativeCounterpartyAmendment.count({ where: party });
      const amendments = await tx.nativeCounterpartyAmendment.findMany({ where: party, ...window,
        orderBy: [{ revision: 'desc' }, { id: 'desc' }], include: { decision: true } });
      const head = row.amendments[0];
      return { authority, result: { ...base, current: current(row), total,
        effectiveAmendment: head ? amendment(head) : null, amendments: amendments.map(amendment) } };
    }
    const collection = { ...where, ...(role ? { role: { in: role === 'BOTH' ? [role] : [role, 'BOTH'] } } : {}) };
    const total = await tx.nativeBookkeepingCounterparty.count({ where: collection });
    const rows = await tx.nativeBookkeepingCounterparty.findMany({ where: collection, ...window,
      orderBy: [{ normalizedLegalName: 'asc' }, { id: 'asc' }], include: { amendments: effective } });
    return { authority, result: { ...base, clientId, role, total, counterparties: rows.map(current) } };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(snapshot.authority, await access(db, actor, clientId))) throw deny();
  return snapshot.result;
}

export async function changeCounterparty(actor: StaffSessionActor, clientId: string,
  target: { partyId?: string; amendmentId?: string }, input: unknown) {
  const command = counterpartyCommand(target.amendmentId ? 'review' : target.partyId ? 'propose' : 'create', input);
  const where = { firmId: actor.firmId, clientId };
  const initial = await access(db, actor, clientId);
  if (!(command.kind === 'review' ? initial.reviewer : initial.writer)) throw deny();
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const authority = await access(tx, actor, clientId);
    const authorityEngagementId = command.kind === 'review' ? authority.reviewer : authority.writer;
    if (!authorityEngagementId) throw deny();
    if (!authority.profile || !authority.mandateId) throw unavailable();
    if (!isDeepStrictEqual(authority, initial)) throw stale();
    const id = randomUUID();
    const audit = { ...where, id, authorityEngagementId, mandateId: authority.mandateId,
      profileRevision: 1n, actorId: actor.userId, actorEpoch: BigInt(actor.generation) };
    if (command.kind === 'create') {
      const data = command.data;
      if (data.defaultCurrency && data.defaultCurrency !== authority.profile.currency) throw unavailable();
      const { normalizedExternalReference, normalizedExternalSystem, normalizedLegalName, country } = data;
      if (normalizedExternalSystem && await tx.nativeBookkeepingCounterparty.count({ where: {
        ...where, normalizedExternalReference, normalizedExternalSystem,
      } })) throw new UiError(400, 'idempotency.conflict');
      if (await tx.nativeBookkeepingCounterparty.count({ where: { ...where, normalizedLegalName, country } }))
        throw new UiError(400, 'counterparty.possible-duplicate');
      await tx.nativeBookkeepingCounterparty.create({ data: { ...audit, ...data } });
    } else {
      const counterpartyId = target.partyId;
      if (!counterpartyId) throw deny();
      const party = await tx.nativeBookkeepingCounterparty.findFirst({ where: { ...where, id: counterpartyId },
        include: { amendments: effective } });
      if (!party) throw deny();
      const revision = party.amendments[0]?.revision ?? 1n;
      if (command.kind === 'propose') {
        if (command.expectedRevision !== revision) throw stale();
        await tx.nativeCounterpartyAmendment.create({ data: {
          ...audit, ...command.data, counterpartyId, revision: revision + 1n,
        } });
      } else {
        const amendmentId = target.amendmentId;
        if (!amendmentId) throw deny();
        const row = await tx.nativeCounterpartyAmendment.findFirst({ where: { ...where, counterpartyId, id: amendmentId },
          select: { revision: true, actorId: true, decision: { select: { id: true } } } });
        if (!row || row.actorId === actor.userId) throw deny();
        if (row.decision || row.revision !== command.expectedRevision ||
            (command.decision === 'APPROVE' && revision + 1n !== row.revision)) throw stale();
        await tx.nativeCounterpartyAmendmentDecision.create({ data: { ...audit, counterpartyId, amendmentId,
          revision: row.revision, decision: command.decision, reason: command.reason } });
      }
    }
    if (!isDeepStrictEqual(authority, await access(tx, actor, clientId))) throw deny();
    return command.kind === 'review' ? { decided: true } : { id };
  }, { isolationLevel: 'ReadCommitted' });
}
