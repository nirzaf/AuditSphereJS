import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import { clientPreparationScope, firmCommercialAuthority } from '../../platform/ui-scope.js';
import { db } from '../../platform/db.js';
import { requireCapability, type Scope } from '../../platform/authorization.js';
import { createClientSchema, setClientParentSchema, updateClientProfileSchema } from '@auditsphere/contracts';
import { loadEngagement } from './proposals.js';
import { appendClientLifecycleEvent } from './client-archive-ui.js';

/**
 * T052: scoped client legal profiles and the organizational hierarchy. Similar legal names
 * never merge clients implicitly — every client is a distinct row. Profile edits never rewrite
 * issued-letter snapshots: the letter pins the client name at issuance and is immutable.
 */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
  return parsed.data;
}
type EngagementRow = { firmId: string; clientId: string; id: string };
const scopeOf = (engagement: EngagementRow): Scope => ({ firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id });

export async function createClient(actorId: string, engagementId: string, input: unknown) {
  const body = parse(createClientSchema, input);
  const engagement = await loadEngagement(db, engagementId);
  return db.$transaction(async tx => {
    await requireCapability(tx, actorId, 'COMMERCIAL_MANAGE', scopeOf(engagement));
    if (!await firmCommercialAuthority({ userId: actorId, firmId: engagement.firmId }, new Date(), tx))
      throw new ForbiddenException('Firm commercial authority is required to create a client');
    if (body.parentClientId && !await tx.client.findFirst({
      where: { firmId: engagement.firmId, id: body.parentClientId }, select: { id: true },
    })) throw new NotFoundException('Parent client not found in this firm');
    const client = await tx.client.create({
      data: {
        firmId: engagement.firmId,
        name: body.name,
        legalName: body.legalName ?? body.name,
        taxId: body.taxId ?? null,
        legalForm: body.legalForm ?? null,
        address: body.address ?? null,
        parentClientId: body.parentClientId ?? null,
      },
    });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'CLIENT_CREATED', payload: { clientId: client.id, name: client.name, parentClientId: client.parentClientId } } });
    return { id: client.id, name: client.name, legalName: client.legalName, status: client.status, parentClientId: client.parentClientId };
  });
}

export async function updateClientProfile(actorId: string, engagementId: string, clientId: string, input: unknown) {
  const body = parse(updateClientProfileSchema, input);
  const engagement = await loadEngagement(db, engagementId);
  return db.$transaction(async tx => {
    const authorize = async () => {
      await requireCapability(tx, actorId, 'COMMERCIAL_MANAGE', scopeOf(engagement));
      if (clientId !== engagement.clientId && !await firmCommercialAuthority({ userId: actorId, firmId: engagement.firmId }, new Date(), tx))
        throw new NotFoundException('Client not found');
    };
    await authorize();
    // Serialize status comparisons with the archive-state command and other profile writers.
    const [client] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${engagement.firmId}::uuid FOR UPDATE`;
    if (!client) throw new NotFoundException('Client not found');
    await authorize();
    if (!Object.keys(body).some(key => key !== 'idempotencyKey' && body[key as keyof typeof body] !== undefined)) {
      throw new BadRequestException('At least one profile field is required');
    }
    // An archive or restore through the profile keeps the archive revision the UI fences on.
    if (body.status && body.status !== client.status && (body.status === 'ARCHIVED' || client.status === 'ARCHIVED')) {
      const preparation = await clientPreparationScope({ userId: actorId, firmId: engagement.firmId }, new Date(), tx);
      if (!preparation?.clientIds.has(clientId)) throw new ForbiddenException('Client-wide authority is required to archive or restore a client');
      await appendClientLifecycleEvent(tx, engagement.firmId, clientId, actorId, body.status === 'ARCHIVED');
    }
    const updated = await tx.client.update({
      where: { id: clientId },
      data: {
        legalName: body.legalName ?? undefined,
        taxId: body.taxId ?? undefined,
        legalForm: body.legalForm ?? undefined,
        address: body.address ?? undefined,
        status: body.status ?? undefined,
        inputGeneration: { increment: 1 },
      },
    });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'CLIENT_PROFILE_UPDATED', payload: { clientId, fields: Object.keys(body).filter(k => k !== 'idempotencyKey') } } });
    return { id: updated.id, legalName: updated.legalName, taxId: updated.taxId, legalForm: updated.legalForm, address: updated.address, status: updated.status };
  });
}


export async function setClientParent(actorId: string, engagementId: string, clientId: string, input: unknown) {
  const body = parse(setClientParentSchema, input);
  const engagement = await loadEngagement(db, engagementId);
  return db.$transaction(async tx => {
    await requireCapability(tx, actorId, 'COMMERCIAL_MANAGE', scopeOf(engagement));
    if (!await firmCommercialAuthority({ userId: actorId, firmId: engagement.firmId }, new Date(), tx))
      throw new ForbiddenException('Firm commercial authority is required to change client relationships');
    const client = await tx.client.findFirst({ where: { id: clientId, firmId: engagement.firmId } });
    if (!client) throw new NotFoundException('Client not found');
    if (body.parentClientId) {
      const parent = await tx.client.findFirst({ where: { id: body.parentClientId, firmId: engagement.firmId } });
      if (!parent) throw new NotFoundException('Parent client not found in this firm');
      // Walk up from the proposed parent following parentClientId links; the walk is bounded
      // so a pre-existing cycle cannot loop forever either.
      let cursor: string | null = parent.id;
      for (let depth = 0; cursor && depth < 100; depth += 1) {
        if (cursor === clientId) throw new ConflictException('Setting this parent would create an organizational cycle');
        const row: { parentClientId: string | null } | null = await tx.client.findUnique({ where: { id: cursor }, select: { parentClientId: true } });
        cursor = row?.parentClientId ?? null;
      }
    }
    const updated = await tx.client.update({ where: { id: clientId }, data: { parentClientId: body.parentClientId, inputGeneration: { increment: 1 } } });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'CLIENT_PARENT_SET', payload: { clientId, parentClientId: body.parentClientId } } });
    return { id: updated.id, parentClientId: updated.parentClientId };
  });
}

export async function listClientDirectory(engagementId: string, actorId: string) {
  const engagement = await loadEngagement(db, engagementId);
  await requireCapability(db, actorId, 'ENGAGEMENT_READ', scopeOf(engagement));
  const firmAccess = await firmCommercialAuthority({ userId: actorId, firmId: engagement.firmId });
  const clients = await db.client.findMany({
    where: { firmId: engagement.firmId, ...(firmAccess ? {} : { id: engagement.clientId }) },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, name: true, legalName: true, taxId: true, legalForm: true, address: true, status: true, parentClientId: true,
      contacts: { select: { id: true, clientId: true, name: true, email: true, role: true, isPrimary: true, createdAt: true } },
    },
  });
  return clients.map(client => ({ ...client, parentClientId: firmAccess ? client.parentClientId : null, contacts: client.contacts.map(contact => ({ ...contact, createdAt: contact.createdAt.toISOString() })) }));
}
