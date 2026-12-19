import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { clientPreparationScope } from '../../platform/ui-scope.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');

const proposeClientMergeSchema = z.strictObject({
  sourceClientId: uuid,
  targetClientId: uuid,
  reason: z.string().trim().min(5).max(2000),
});

const decideClientMergeSchema = z.strictObject({
  decision: z.enum(['APPROVE', 'REJECT']),
  rationale: z.string().trim().min(5).max(2000),
});

const normalizedKey = (value: string | null | undefined) =>
  value ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';

function denied() {
  return new UiError(403, 'scope.denied', 'Explicit scoped authority on both client records is required.');
}

/**
 * Finds active clients within the actor's explicit scope (no ClientRelationship group-membership
 * shortcut) that share normalized legal/display name, taxId, or registrationNumber with clientId.
 */
export async function detectDuplicateClients(actor: StaffSessionActor, clientId: string) {
  const parsedId = uuid.safeParse(clientId);
  if (!parsedId.success) throw new UiError(400, 'crm.invalid', 'Invalid client identifier.');
  const scope = await clientPreparationScope(actor);
  if (!scope?.clientIds.has(parsedId.data)) throw denied();

  const subject = await db.client.findFirst({
    where: { id: parsedId.data, firmId: actor.firmId },
    select: { id: true, name: true, legalName: true, taxId: true, registrationNumber: true, status: true },
  });
  if (!subject) throw denied();

  const candidates = await db.client.findMany({
    where: {
      firmId: actor.firmId,
      id: { in: [...scope.clientIds].filter((id) => id !== subject.id) },
      status: 'ACTIVE',
    },
    select: { id: true, name: true, legalName: true, taxId: true, registrationNumber: true, status: true },
  });

  const subjectNames = new Set([normalizedKey(subject.name), normalizedKey(subject.legalName)].filter(Boolean));
  const subjectTaxId = normalizedKey(subject.taxId);
  const subjectReg = normalizedKey(subject.registrationNumber);

  const matches = candidates
    .map((candidate) => {
      const reasons: string[] = [];
      const candNames = [normalizedKey(candidate.name), normalizedKey(candidate.legalName)].filter(Boolean);
      if (candNames.some((n) => subjectNames.has(n))) reasons.push('NAME');
      if (subjectTaxId && normalizedKey(candidate.taxId) === subjectTaxId) reasons.push('TAX_ID');
      if (subjectReg && normalizedKey(candidate.registrationNumber) === subjectReg) reasons.push('REGISTRATION_NUMBER');
      return reasons.length ? { ...candidate, matchReasons: reasons } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  return { clientId: subject.id, duplicates: matches };
}

/**
 * Creates an append-only duplicate-client merge proposal (revision 1, PROPOSED) capturing an
 * immutable snapshot of the source client and its linked engagements/contacts.
 */
export async function proposeClientMerge(actor: StaffSessionActor, input: unknown) {
  const parsed = proposeClientMergeSchema.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'crm.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  const { sourceClientId, targetClientId, reason } = parsed.data;
  if (sourceClientId === targetClientId) {
    throw new UiError(400, 'crm.invalid', 'Source and target clients must be distinct records.');
  }

  const scope = await clientPreparationScope(actor);
  // Explicit scope on both records is mandatory; ClientRelationship links never grant access.
  if (!scope?.clientIds.has(sourceClientId) || !scope.clientIds.has(targetClientId)) throw denied();

  return db.$transaction(async (tx) => {
    const [source, target] = await Promise.all([
      tx.client.findFirst({
        where: { id: sourceClientId, firmId: actor.firmId },
        include: {
          engagements: { select: { id: true, name: true, state: true }, orderBy: { createdAt: 'asc' } },
          contacts: { select: { id: true, name: true, email: true }, orderBy: { id: 'asc' } },
        },
      }),
      tx.client.findFirst({
        where: { id: targetClientId, firmId: actor.firmId },
        select: { id: true, status: true },
      }),
    ]);
    if (!source || !target) throw denied();
    if (source.status !== 'ACTIVE' || target.status !== 'ACTIVE') {
      throw new UiError(409, 'gate.blocked', 'Both source and target clients must be ACTIVE before proposing a merge.');
    }

    const existingCommitted = await tx.clientDuplicateMerge.findFirst({
      where: { firmId: actor.firmId, sourceClientId, status: 'APPROVED_MERGED' },
      select: { id: true },
    });
    if (existingCommitted) {
      throw new UiError(409, 'gate.blocked', 'This source client has already been merged.');
    }

    const mergeGroupId = randomUUID();
    const snapshot = {
      id: source.id,
      name: source.name,
      legalName: source.legalName,
      taxId: source.taxId,
      registrationNumber: source.registrationNumber,
      inputGeneration: source.inputGeneration.toString(),
      engagementIds: source.engagements.map((e) => e.id),
      contactIds: source.contacts.map((c) => c.id),
    };
    const row = await tx.clientDuplicateMerge.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        mergeGroupId,
        revision: 1,
        sourceClientId,
        targetClientId,
        status: 'PROPOSED',
        proposedBy: actor.userId,
        reason,
        sourceSnapshotJson: snapshot,
      },
    });
    return {
      id: row.id,
      mergeGroupId: row.mergeGroupId,
      revision: row.revision,
      status: row.status,
      sourceClientId,
      targetClientId,
      sourceSnapshot: snapshot,
    };
  });
}

/**
 * Independently approves or rejects a duplicate-client merge proposal. Approval preserves the
 * source Client row, engagements, contacts, proposals and audit trail untouched while marking
 * the source status 'ARCHIVED' (reusing existing status <> 'ARCHIVED' guards) and advancing
 * inputGeneration on both clients.
 */
export async function decideClientMerge(actor: StaffSessionActor, mergeGroupId: string, input: unknown) {
  const parsedGroup = uuid.safeParse(mergeGroupId);
  const parsed = decideClientMergeSchema.safeParse(input);
  if (!parsedGroup.success || !parsed.success) {
    throw new UiError(400, 'crm.invalid', 'Provide a valid mergeGroupId, decision and rationale.');
  }

  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } });
  if (!user?.active || user.role !== 'APPROVER') {
    throw new UiError(403, 'scope.denied', 'Only an authorized Partner (APPROVER) may decide a client merge.');
  }

  const proposal = await db.clientDuplicateMerge.findFirst({
    where: { firmId: actor.firmId, mergeGroupId: parsedGroup.data, revision: 1 },
  });
  if (!proposal) throw new UiError(404, 'not.found', 'Client merge proposal not found.');

  const scope = await clientPreparationScope(actor);
  if (!scope?.clientIds.has(proposal.sourceClientId) || !scope.clientIds.has(proposal.targetClientId)) {
    throw denied();
  }
  if (proposal.proposedBy === actor.userId) {
    throw new UiError(403, 'scope.denied', 'The proposer cannot approve or reject their own client merge.');
  }

  return db.$transaction(async (tx) => {
    const [firstId, secondId] = [proposal.sourceClientId, proposal.targetClientId].sort();
    await tx.$queryRaw`SELECT id FROM "Client" WHERE "firmId" = ${actor.firmId}::uuid AND id = ${firstId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Client" WHERE "firmId" = ${actor.firmId}::uuid AND id = ${secondId}::uuid FOR UPDATE`;

    const existingDecision = await tx.clientDuplicateMerge.findFirst({
      where: { firmId: actor.firmId, mergeGroupId: parsedGroup.data, revision: { gt: 1 } },
      select: { id: true },
    });
    if (existingDecision) {
      throw new UiError(409, 'conflict', 'This client merge proposal has already been decided.');
    }

    const status = parsed.data.decision === 'APPROVE' ? 'APPROVED_MERGED' : 'REJECTED';
    if (status === 'APPROVED_MERGED') {
      const [source, target] = await Promise.all([
        tx.client.findFirst({ where: { id: proposal.sourceClientId, firmId: actor.firmId }, select: { status: true } }),
        tx.client.findFirst({ where: { id: proposal.targetClientId, firmId: actor.firmId }, select: { status: true } }),
      ]);
      if (source?.status !== 'ACTIVE' || target?.status !== 'ACTIVE') {
        throw new UiError(409, 'gate.blocked', 'Both source and target clients must remain ACTIVE to execute the merge.');
      }
      const alreadyMerged = await tx.clientDuplicateMerge.findFirst({
        where: { firmId: actor.firmId, sourceClientId: proposal.sourceClientId, status: 'APPROVED_MERGED' },
        select: { id: true },
      });
      if (alreadyMerged) {
        throw new UiError(409, 'gate.blocked', 'This source client has already been merged.');
      }
      await tx.client.update({
        where: { id: proposal.sourceClientId },
        data: { status: 'ARCHIVED', inputGeneration: { increment: 1 } },
      });
      await tx.client.update({
        where: { id: proposal.targetClientId },
        data: { inputGeneration: { increment: 1 } },
      });
    }

    const decisionRow = await tx.clientDuplicateMerge.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        mergeGroupId: proposal.mergeGroupId,
        revision: 2,
        sourceClientId: proposal.sourceClientId,
        targetClientId: proposal.targetClientId,
        status,
        proposedBy: proposal.proposedBy,
        decidedBy: actor.userId,
        reason: proposal.reason,
        rationale: parsed.data.rationale,
        sourceSnapshotJson: proposal.sourceSnapshotJson as object,
      },
    });
    return {
      id: decisionRow.id,
      mergeGroupId: decisionRow.mergeGroupId,
      revision: decisionRow.revision,
      status: decisionRow.status,
      sourceClientId: decisionRow.sourceClientId,
      targetClientId: decisionRow.targetClientId,
      decidedBy: decisionRow.decidedBy,
      rationale: decisionRow.rationale,
    };
  });
}

/**
 * Returns the preserved history of all source clients merged into targetClientId.
 */
export async function getClientMergeLineage(actor: StaffSessionActor, targetClientId: string) {
  const parsedId = uuid.safeParse(targetClientId);
  if (!parsedId.success) throw new UiError(400, 'crm.invalid', 'Invalid client identifier.');
  const scope = await clientPreparationScope(actor);
  if (!scope?.clientIds.has(parsedId.data)) throw denied();

  const rows = await db.clientDuplicateMerge.findMany({
    where: { firmId: actor.firmId, targetClientId: parsedId.data, status: 'APPROVED_MERGED' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      mergeGroupId: true,
      sourceClientId: true,
      targetClientId: true,
      proposedBy: true,
      decidedBy: true,
      reason: true,
      rationale: true,
      sourceSnapshotJson: true,
      createdAt: true,
    },
  });
  return { targetClientId: parsedId.data, mergedSources: rows };
}
