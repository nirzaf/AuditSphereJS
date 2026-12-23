import { componentReviewDecision } from '../reporting/public.js';
import { foreignMethod, replayTranslation } from './component-translation-evidence.js';
import { readComponentPeriodBlocker } from './consolidation-period-alignment.js';
import { advancedMethods } from './advanced-calculation.js';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { guarded, groupAccess } from './consolidation-groups.js';
import type { Context } from './consolidation-workspace.js';

/** R23-D10 launch cases: wholly owned all year, in the group currency or translated. Other methods need a partner. */
const launchMethods: readonly string[] = ['FULLY_OWNED_SAME_CURRENCY', foreignMethod];
const denied = () => new UiError(403, 'scope.denied');
const field = z.string().trim().min(1).max(200);
const profile = z.strictObject({ groupId: z.uuid(), method: z.enum(['FULLY_OWNED_SAME_CURRENCY', 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1', ...advancedMethods]),
  currency: z.string().regex(/^[A-Z]{3}$/), framework: field, edition: field, periodRule: field,
  accountingMethod: field, reviewHierarchy: field, templateFamily: field });
const acceptance = z.strictObject({ profileId: z.uuid(), stage: z.enum(['LOCAL_CONSTRUCTION', 'METHOD_OWNER_APPROVAL', 'LIVE_EVIDENCE', 'RELEASED']),
  evidence: z.string().trim().min(1).max(2000) });

// Internal accounting service, as in the reference. No public capability administration route.
export const createGroupProfile = (a: Actor, input: unknown) => guarded(a, true, async (tx, role) => {
  const parsed = profile.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  const { groupId, method, currency, framework, ...details } = parsed.data;
  if (!(await groupAccess(tx, a, role, groupId)).manage) throw denied();
  const p = await tx.groupProfile.create({ data: { groupId, method, currency, framework, details, creatorId: a.userId, firmId: a.firmId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.profile.created',
    detail: { firmId: a.firmId, groupId, profileId: p.id, method, currency } } });
  if (!(await groupAccess(tx, a, role, groupId)).manage) throw denied();
  return p.id;
});

export const acceptGroupProfile = (a: Actor, input: unknown) => guarded(a, true, async (tx, role) => {
  const parsed = acceptance.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'mapping.invalid');
  const { profileId, stage, evidence } = parsed.data;
  const p = await tx.groupProfile.findFirst({ where: { id: profileId, firmId: a.firmId } });
  if (!p || !(await groupAccess(tx, a, role, p.groupId)).manage) throw denied();
  if (['METHOD_OWNER_APPROVAL', 'RELEASED'].includes(stage) && p.creatorId === a.userId)
    throw new UiError(400, 'mapping.invalid', 'The capability preparer cannot provide independent acceptance.');
  if (stage === 'METHOD_OWNER_APPROVAL' && !launchMethods.includes(p.method) && role !== 'APPROVER')
    throw new UiError(403, 'scope.denied', 'A partner must accept a worked example before this consolidation method is enabled.');
  if (await tx.groupAcceptance.findUnique({ where: { profileId_stage: { profileId, stage } } }))
    throw new UiError(409, 'idempotency.conflict');
  const record = await tx.groupAcceptance.create({ data: { profileId, stage, evidence, actorId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.profile.accepted',
    detail: { firmId: a.firmId, groupId: p.groupId, profileId, stage, acceptanceId: record.id } } });
  if (!(await groupAccess(tx, a, role, p.groupId)).manage) throw denied();
  return record.id;
});

export async function perimeterReadiness(tx: Prisma.TransactionClient, a: Actor, ctx: Context) {
  const { scope: s, access, basis, window } = ctx;
  if (!access.manage) return { blocker: 'Current consolidation reviewer authorization is required.' };
  if (s.approval) return { blocker: 'Only a draft perimeter can be approved.' };
  if (s.createdByUserId === a.userId) return { blocker: 'Only a separate reviewer can approve a consolidation perimeter.' };
  if (s.groupRevision !== basis.currentGroupRevision) return { blocker: 'The group perimeter changed; create a new scope version.' };
  if (s._count.ownershipInterests) return { blocker: 'Ownership hierarchy data is recorded but intermediate and nested consolidation is not enabled for this calculation profile.' };
  const record = await tx.groupAcceptance.findFirst({ where: { stage: 'METHOD_OWNER_APPROVAL',
    profile: { firmId: a.firmId, groupId: s.groupId, method: s.method, currency: s.reportingCurrency,
      ...(s.method === foreignMethod ? { framework: { equals: s.period.basis, mode: 'insensitive' } } : {}) } },
    orderBy: [{ acceptedAt: 'desc' }, { id: 'desc' }], select: { id: true } });
  if (!record) return { blocker: 'An independently accepted group capability profile is required before perimeter approval.' };
  const members = await tx.client.count({ where: { firmId: a.firmId, consolidationMembers: { some: window } } });
  // R23-D10: the launch case is a wholly owned subsidiary controlled for the whole period, whatever its component source.
  if (launchMethods.includes(s.method)) {
    const unsupported = await tx.consolidationMember.findFirst({ where: { ...window, NOT: {
      controlMethod: 'CONTROLLED', ownershipPercent: 100, economicInterestPercent: 100,
      effectiveFrom: { lte: s.period.startDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: s.period.endDate } }],
    } }, select: { id: true } });
    if (unsupported) return { blocker: (s.method === foreignMethod ? 'Translated consolidation' : 'Fully owned consolidation') +
      ' requires evidenced full control and 100% ownership and economic interest for the entire period.' };
  }
  if (s.method === foreignMethod) {
    const periodBlocker = await readComponentPeriodBlocker(tx, s.id, s.period);
    if (periodBlocker) return { blocker: periodBlocker };
    const components = await tx.componentPin.findMany({ where: { scopeId: s.id },
      include: { pack: true, approval: { include: { translation: { include: { approval: true } } } },
        client: { select: { consolidationMembers: { where: window, select: { id: true } } } } } });
    if (!members || components.length !== members || components.some(p => !p.approval || !p.pack ||
      !p.ownershipPercent.eq(100) || p.client.consolidationMembers.length !== 1))
      return { blocker: 'Every controlled period member requires one approved external pack.' };
    const foreign = components.filter(p => p.pack?.reportingCurrency !== s.reportingCurrency);
    if (!foreign.length) return { blocker: 'A translated perimeter requires a foreign component.' };
    for (const pin of foreign) {
      const row = pin.approval?.translation;
      if (!pin.pack || pin.pack.packDigest !== pin.packageHash || !row?.approval || row.digest !== row.approval.digest ||
        row.createdByUserId === row.approval.actorId)
        return { blocker: 'Every foreign component requires an independently reviewed translation.' };
      await replayTranslation(tx, s, pin.pack, row);
    }
    return { blocker: null, acceptanceId: record.id };
  }
  const internal = await tx.componentPin.findMany({ where: { scopeId: s.id, packageId: { not: null } },
    orderBy: { clientId: 'asc' }, select: { packageId: true, approval: { select: { partnerDecisionId: true } } } });
  if (internal.length) {
    const unavailable = { blocker: 'Every internal component requires current package access, aligned membership and an independently reviewed composition.' };
    if (s.method !== 'FULLY_OWNED_SAME_CURRENCY' || !members ||
        members !== await tx.componentPin.count({ where: { scopeId: s.id } })) return unavailable;
    for (const pin of internal) {
      if (!pin.packageId || !pin.approval?.partnerDecisionId ||
          await componentReviewDecision(tx, a, pin.packageId) !== pin.approval.partnerDecisionId) return unavailable;
    }
    const [row] = await tx.$queryRaw<{ valid: boolean }[]>`SELECT internal_perimeter_current(${s.id}::uuid, ${record.id}::uuid) AS valid`;
    return row?.valid ? { blocker: null, acceptanceId: record.id } : unavailable;
  }
  const pins = await tx.componentPin.count({ where: { scopeId: s.id, approval: { isNot: null },
    pack: { reportingCurrency: s.reportingCurrency, engagement: { client: { consolidationMembers: { some: window } } } } } });
  if (s.method !== 'FULLY_OWNED_SAME_CURRENCY' && !advancedMethods.some(m => m === s.method && m !== 'FOREIGN_CURRENCY_RESERVE_V1')) return { blocker: 'Verified translation inputs and results are required for this profile.' };
  if (!members || pins !== members) return { blocker: 'Every approved perimeter member needs one approved compatible component package.' };
  return { blocker: null, acceptanceId: record.id };
}
