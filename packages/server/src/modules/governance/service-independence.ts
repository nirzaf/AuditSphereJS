import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { DATABASE, type Database } from '../../platform/data.module.js';
import { UiError } from '../../platform/ui-errors.js';
import { ACCOUNTS, AUDIT, INTERNAL_AUDIT, serviceFields, servicePairs, serviceStarted, serviceStatus, sharedTeam, type ServiceRow } from '../../platform/team-separation.js';
import { uiDate } from '../../platform/ui-scope.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { currentPublicInterest } from './public-interest.js';

/**
 * R23-D03: what the firm may sell to a client whose financial statements it audits. Internal audit never. Accounts
 * preparation only if it is routine, the client is not a public-interest entity, the work is done by a separate team
 * and the audit's Engagement Partner has approved independence. Agreed-upon procedures are not restricted.
 */
type Tx = Prisma.TransactionClient;
type Client = { firmId: string; clientId: string };
type Blocker = { code: string; message: string };
const describe = (row: ServiceRow) => `${row.name} (${uiDate(row.periodStart) || 'no start date'} to ${uiDate(row.periodEnd) || 'no end date'})`;

const currentApproval = (tx: Tx, scope: Client, auditEngagementId: string, serviceEngagementId: string) =>
  tx.serviceIndependenceApproval.findFirst({ where: { ...scope, auditEngagementId, serviceEngagementId }, orderBy: { version: 'desc' },
    select: { id: true, version: true, approved: true, publicInterestId: true, rationale: true, decidedAt: true } });

/** Why the firm may not carry out this service and this audit for the same client, in the order they are resolved. */
async function pairBlockers(tx: Tx, scope: Client, audit: ServiceRow, service: ServiceRow): Promise<Blocker[]> {
  if (service.serviceRoute === INTERNAL_AUDIT) return [{ code: 'independence.internal-audit',
    message: `The firm cannot audit a client's financial statements and also provide its internal audit. Internal audit: ${describe(service)}. Audit: ${describe(audit)}.` }];
  const marker = await currentPublicInterest(tx, scope);
  if (!marker) return [{ code: 'independence.public-interest-unknown',
    message: 'The quality partner must first record whether this audit client is a public-interest entity.' }];
  if (marker.publicInterest) return [{ code: 'independence.public-interest',
    message: `The firm prepares no accounts for a listed or other public-interest audit client. Accounts preparation: ${describe(service)}.` }];
  const blockers: Blocker[] = [];
  const approval = await currentApproval(tx, scope, audit.id, service.id);
  if (!approval?.approved || approval.publicInterestId !== marker.id) blockers.push({ code: 'independence.approval-missing',
    message: `The Engagement Partner of the audit must approve independence before the firm prepares this client's accounts. Audit: ${describe(audit)}.` });
  const shared = await sharedTeam(tx, scope, audit.id, service.id);
  if (shared.length) blockers.push({ code: 'independence.shared-team',
    message: `${shared.length === 1 ? 'One person works' : `${shared.length} people work`} on both the audit and the accounts preparation. A separate team must prepare the accounts.` });
  return blockers;
}

/** Blockers against every conflicting service that has started. A draft is checked when it is activated itself. */
export async function serviceIndependenceBlockers(tx: Tx, scope: Client & { engagementId: string }): Promise<Blocker[]> {
  const client = { firmId: scope.firmId, clientId: scope.clientId }, blockers: Blocker[] = [];
  for (const pair of await servicePairs(tx, client, scope.engagementId))
    if (serviceStarted(pair.other)) blockers.push(...await pairBlockers(tx, client, pair.audit, pair.service));
  return blockers.filter((row, index) => blockers.findIndex(other => other.message === row.message) === index);
}

const uuid = z.uuid().toLowerCase().refine(value => value !== '00000000-0000-0000-0000-000000000000');
const request = z.strictObject({
  serviceEngagementId: uuid,
  approved: z.boolean(),
  routineOnly: z.boolean(),
  rationale: z.string().trim().min(10).max(4000),
  requestKey: uuid,
  expectedVersion: z.number().int().min(0),
}).refine(body => !body.approved || body.routineOnly, 'Only routine accounts preparation can be approved for an audit client');

/** The Engagement Partner's decision on accounts preparation for their audit client. Every change is a new version. */
@Injectable()
export class ServiceIndependenceService {
  constructor(@Inject(DATABASE) private readonly database: Pick<Database, '$transaction'>) {}

  /** The other services of an audit client, as the audit's own page shows them. */
  async view(actor: { userId: string; firmId: string }, engagementId: string) {
    const id = uuid.safeParse(engagementId);
    if (!id.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
    return this.database.$transaction(async tx => {
      const { audit, scope, client } = await this.audit(tx, actor, id.data);
      if (!await hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw new UiError(403, 'access.denied', 'Engagement read access is required');
      const marker = await currentPublicInterest(tx, client);
      const services = [];
      for (const { service } of await servicePairs(tx, client, audit.id)) {
        const approval = service.serviceRoute === ACCOUNTS ? await currentApproval(tx, client, audit.id, service.id) : null;
        services.push({ engagementId: service.id, name: service.name, serviceRoute: service.serviceRoute, status: serviceStatus(service),
          periodStart: uiDate(service.periodStart), periodEnd: uiDate(service.periodEnd),
          approval: approval && { version: approval.version, approved: approval.approved, rationale: approval.rationale,
            decidedAt: approval.decidedAt.toISOString(), current: approval.publicInterestId === marker?.id },
          blockers: await pairBlockers(tx, client, audit, service) });
      }
      return { engagementId: audit.id, publicInterest: marker && { publicInterest: marker.publicInterest, category: marker.category }, services,
        canDecide: serviceStatus(audit) !== 'Closed' && !!await partnerAssignmentAt(tx, scope, actor.userId, new Date()) };
    });
  }

  async record(actor: { userId: string; firmId: string }, engagementId: string, input: unknown) {
    const id = uuid.safeParse(engagementId), parsed = request.safeParse(input);
    if (!id.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
    if (!parsed.success) throw new UiError(400, 'request.invalid', parsed.error.issues.map(issue => issue.message).join('; '));
    const body = parsed.data;
    return this.database.$transaction(async tx => {
      const { audit, scope, client } = await this.audit(tx, actor, id.data);
      if (!await partnerAssignmentAt(tx, scope, actor.userId, new Date())) {
        throw new UiError(403, 'access.denied', 'Only the Engagement Partner of this audit approves independence');
      }
      // The client row orders this decision with the public-interest marker and with activations.
      await tx.$queryRaw`SELECT id FROM "Client" WHERE "firmId" = ${scope.firmId}::uuid AND id = ${scope.clientId}::uuid FOR UPDATE`;
      const receipt = { id: true, version: true, approved: true, serviceEngagementId: true } as const;
      const existing = await tx.serviceIndependenceApproval.findUnique({ where: { requestKey: body.requestKey } });
      if (existing) {
        const same = existing.auditEngagementId === audit.id && existing.serviceEngagementId === body.serviceEngagementId && existing.decidedByUserId === actor.userId &&
          existing.version === body.expectedVersion + 1 && existing.approved === body.approved && existing.routineOnly === body.routineOnly && existing.rationale === body.rationale;
        if (!same) throw new UiError(409, 'idempotency.conflict', 'This request key was already used with a different payload');
        return { id: existing.id, version: existing.version, approved: existing.approved, serviceEngagementId: existing.serviceEngagementId };
      }
      if (serviceStatus(audit) === 'Closed') throw new UiError(409, 'state.conflict', 'The audit file is closed');
      const service = (await servicePairs(tx, client, audit.id)).find(pair => pair.service.id === body.serviceEngagementId)?.service;
      if (service?.serviceRoute !== ACCOUNTS) throw new UiError(404, 'not.found', 'No accounts preparation for this audit client was found');
      const marker = await currentPublicInterest(tx, client);
      if (!marker) throw new UiError(409, 'PUBLIC_INTEREST_UNCLASSIFIED', 'The quality partner must first record whether the client is a public-interest entity');
      if (body.approved && marker.publicInterest) {
        throw new UiError(409, 'PUBLIC_INTEREST_CLIENT', 'The firm prepares no accounts for a listed or other public-interest audit client');
      }
      const current = await currentApproval(tx, client, audit.id, service.id);
      if ((current?.version ?? 0) !== body.expectedVersion) {
        throw new UiError(409, 'SERVICE_INDEPENDENCE_STALE', 'The independence decision changed; refresh before recording a new one');
      }
      const record = await tx.serviceIndependenceApproval.create({ data: { id: randomUUID(), ...client, auditEngagementId: audit.id,
        serviceEngagementId: service.id, version: body.expectedVersion + 1, requestKey: body.requestKey, approved: body.approved,
        routineOnly: body.routineOnly, publicInterestId: marker.id, rationale: body.rationale, decidedByUserId: actor.userId }, select: receipt });
      await tx.auditEvent.create({ data: { engagementId: audit.id, actorId: actor.userId, action: 'SERVICE_INDEPENDENCE_DECIDED',
        payload: { approvalId: record.id, version: record.version, serviceEngagementId: service.id, approved: record.approved, publicInterestId: marker.id } } });
      return record;
    });
  }

  private async audit(tx: Tx, actor: { firmId: string }, engagementId: string) {
    const audit = await tx.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { ...serviceFields, clientId: true } });
    if (!audit) throw new UiError(404, 'not.found', 'Engagement not found');
    if (audit.serviceRoute !== AUDIT) throw new UiError(409, 'AUDIT_SERVICE_ROUTE_REQUIRED', 'This check belongs to a financial statement audit');
    const client = { firmId: actor.firmId, clientId: audit.clientId };
    return { audit, client, scope: { ...client, engagementId: audit.id } };
  }
}
