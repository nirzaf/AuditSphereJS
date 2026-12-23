import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { DATABASE, type Database } from '../../platform/data.module.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { UiError } from '../../platform/ui-errors.js';
import { isQualityPartner } from './partner-authority.js';

/**
 * R23-D09: the public-interest marker of a client. Listed companies, banks, insurers and other public-interest
 * entities always need an engagement quality review. The quality partner records it; every change is a new version.
 */
export const PUBLIC_INTEREST_CATEGORIES = ['LISTED', 'BANK', 'INSURER', 'OTHER'] as const;

const uuid = z.uuid().toLowerCase().refine(value => value !== '00000000-0000-0000-0000-000000000000');
const request = z.strictObject({
  publicInterest: z.boolean(),
  category: z.enum(PUBLIC_INTEREST_CATEGORIES).nullable(),
  rationale: z.string().trim().min(10).max(4000),
  requestKey: uuid,
  expectedVersion: z.number().int().min(0),
}).refine(body => body.publicInterest === (body.category !== null),
  'Name the category of a public-interest client, and leave it empty for any other client');

export function currentPublicInterest(tx: Pick<Prisma.TransactionClient, 'clientPublicInterestClassification'>, scope: { firmId: string; clientId: string }) {
  return tx.clientPublicInterestClassification.findFirst({
    where: { firmId: scope.firmId, clientId: scope.clientId }, orderBy: { version: 'desc' },
    select: { id: true, version: true, publicInterest: true, category: true, rationale: true, decidedAt: true },
  });
}

/** Records the marker. Only the quality partner may, and every change is a new version. */
@Injectable()
export class PublicInterestService {
  constructor(@Inject(DATABASE) private readonly database: Pick<Database, '$transaction'>) {}

  async record(actor: { userId: string; firmId: string }, clientId: string, input: unknown) {
    const id = uuid.safeParse(clientId), parsed = request.safeParse(input);
    if (!id.success) throw new UiError(400, 'request.invalid', 'Invalid client ID');
    if (!parsed.success) throw new UiError(400, 'request.invalid', parsed.error.issues.map(issue => issue.message).join('; '));
    const body = parsed.data, scope = { firmId: actor.firmId, clientId: id.data };
    return this.database.$transaction(async tx => {
      if (!await isQualityPartner(tx, scope.firmId, actor.userId)) {
        throw new UiError(403, 'access.denied', 'Only the quality partner records whether a client is a public-interest entity');
      }
      const [client] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Client"
        WHERE "firmId" = ${scope.firmId}::uuid AND id = ${scope.clientId}::uuid FOR UPDATE`;
      if (!client) throw new UiError(404, 'not.found', 'Client not found');
      const existing = await tx.clientPublicInterestClassification.findUnique({ where: { requestKey: body.requestKey } });
      if (existing) {
        const same = existing.firmId === scope.firmId && existing.clientId === scope.clientId && existing.decidedByUserId === actor.userId &&
          existing.version === body.expectedVersion + 1 && existing.publicInterest === body.publicInterest &&
          existing.category === body.category && existing.rationale === body.rationale;
        if (!same) throw new UiError(409, 'idempotency.conflict', 'This request key was already used with a different payload');
        return { id: existing.id, version: existing.version, publicInterest: existing.publicInterest, category: existing.category };
      }
      if (client.status === 'ARCHIVED') throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
      const current = await currentPublicInterest(tx, scope);
      if ((current?.version ?? 0) !== body.expectedVersion) {
        throw new UiError(409, 'PUBLIC_INTEREST_STALE', 'The public-interest marker changed; refresh before recording a new one');
      }
      const record = await tx.clientPublicInterestClassification.create({
        data: { id: randomUUID(), ...scope, version: body.expectedVersion + 1, requestKey: body.requestKey,
          publicInterest: body.publicInterest, category: body.category, rationale: body.rationale, decidedByUserId: actor.userId },
        select: { id: true, version: true, publicInterest: true, category: true },
      });
      // The marker belongs to the client, not to one engagement, so it goes to the firm's security record.
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'CLIENT_PUBLIC_INTEREST_RECORDED',
        detail: { ...scope, classificationId: record.id, version: record.version, publicInterest: record.publicInterest, category: record.category } });
      return record;
    });
  }
}
