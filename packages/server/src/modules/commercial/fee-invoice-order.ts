// Whether fee invoices are drafted automatically, and in whose name (docs/parity D-P16, D-P22 and D-P83).
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { feeInvoiceAutomationPolicy, type FeeInvoiceAutomationPolicy } from '../../platform/fee-invoice-automation-config.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { financeAuthority } from '../practice/public.js';

type Tx = Prisma.TransactionClient;
type Client = Tx | Database;
export type StandingPolicy = Extract<FeeInvoiceAutomationPolicy, { enabled: true }>;
const order = z.strictObject({ version: z.number().int().nonnegative(), financeUserId: z.uuid().toLowerCase().nullable(), reason: z.string().trim().min(5).max(1000), approved: z.literal(true) });
const latest = (client: Client, firmId: string) => client.feeInvoiceStandingOrder.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });

/** The firm's newest order. A firm without one follows the server variables of earlier installations. */
export async function standingPolicyOf(client: Client, firmId: string, server = feeInvoiceAutomationPolicy()): Promise<FeeInvoiceAutomationPolicy> {
  const current = await latest(client, firmId);
  if (!current) return server.enabled && server.firmId === firmId.toLowerCase() ? server : { enabled: false };
  return current.financeUserId ? { enabled: true, firmId, financeUserId: current.financeUserId, approverUserId: current.approvedBy } : { enabled: false };
}

/** Every firm that drafts automatically now. The worker asks before each pass, so a change needs no restart. */
export async function standingPolicies(client: Client, server = feeInvoiceAutomationPolicy()): Promise<StandingPolicy[]> {
  const firms = new Set((await client.feeInvoiceStandingOrder.findMany({ distinct: ['firmId'], select: { firmId: true } })).map(row => row.firmId));
  if (server.enabled) firms.add(server.firmId);
  const policies = await Promise.all([...firms].map(firmId => standingPolicyOf(client, firmId, server)));
  return policies.filter((policy): policy is StandingPolicy => policy.enabled);
}

@Injectable()
export class FeeInvoiceOrderService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async read(actor: StaffSessionActor) {
    return this.database.$transaction(async tx => {
      const now = this.clock.now(), partner = await firmPartnerAuthority(actor, true, now, tx);
      if (!partner && !await financeAuthority(actor, 'BILLING', null, tx) && !await financeAuthority(actor, 'REVIEWER', null, tx)) throw new UiError(403, 'scope.denied', 'Only firm-wide Partners and finance staff read this.');
      const { firmId } = actor, current = await latest(tx, firmId), policy = await standingPolicyOf(tx, firmId);
      const names = async (ids: string[]) => new Map((await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, email: true } })).map(user => [user.id, user.displayName ?? user.email]));
      const people = await names([...(policy.enabled ? [policy.financeUserId, policy.approverUserId] : []), ...(current ? [current.approvedBy] : [])]);
      const candidates = partner ? await tx.user.findMany({ where: { active: true, id: { not: actor.userId }, grants: { some: { firmId, capability: 'PRACTICE_MANAGE', clientId: null, engagementId: null, revokedAt: null } } },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }], take: 200, select: { id: true, displayName: true, email: true } }) : [];
      const managers: { userId: string; name: string }[] = [];
      for (const person of candidates) if (await financeAuthority({ userId: person.id, firmId }, 'MANAGER', null, tx)) managers.push({ userId: person.id, name: person.displayName ?? person.email });
      return {
        version: current?.version ?? 0, enabled: policy.enabled, fromServer: !current && policy.enabled, canApprove: partner,
        financeManager: policy.enabled ? people.get(policy.financeUserId) ?? 'Unavailable' : null,
        // Both people must still hold their authority, or nothing is drafted.
        working: policy.enabled && await financeAuthority({ userId: policy.financeUserId, firmId }, 'MANAGER', null, tx) && await firmPartnerAuthority({ userId: policy.approverUserId, firmId }, true, now, tx),
        latest: current && { reason: current.reason, approvedBy: people.get(current.approvedBy) ?? 'Unavailable', approvedAt: current.approvedAt.toISOString() },
        managers,
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** A Partner names the finance manager in whose name drafts are made, or nobody to switch it off. */
  async approve(actor: StaffSessionActor, input: unknown) {
    const parsed = order.safeParse(input);
    if (!parsed.success) throw new UiError(400, 'request.invalid', 'Choose a finance manager, or none, and give a reason.');
    const { version, financeUserId, reason } = parsed.data, { firmId } = actor;
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
      const now = this.clock.now();
      if (!await firmPartnerAuthority(actor, true, now, tx)) throw new UiError(403, 'scope.denied', 'Only a firm-wide Partner switches automatic invoice drafts on or off.');
      const current = await latest(tx, firmId);
      if ((current?.version ?? 0) !== version) throw new UiError(409, 'revision.stale', 'This setting changed. Review it again.');
      if (financeUserId === actor.userId) throw new UiError(400, 'invoice-order.refused', 'Name another person than yourself.');
      if (financeUserId && !await financeAuthority({ userId: financeUserId, firmId }, 'MANAGER', null, tx)) throw new UiError(400, 'invoice-order.refused', 'This person is not a firm-wide finance manager.');
      const created = await tx.feeInvoiceStandingOrder.create({ data: { id: randomUUID(), firmId, version: version + 1, financeUserId, reason, approvedBy: actor.userId, approvedAt: now } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: financeUserId ? 'AUTOMATIC_FEE_INVOICES_ON' : 'AUTOMATIC_FEE_INVOICES_OFF', detail: { firmId, version: created.version, financeUserId } });
      return { version: created.version };
    });
  }
}
