import { z } from 'zod';
import { nativePeriodAccess } from './native-bookkeeping.js';
import { planningTeam } from '../governance/public.js';
import { nativeWorkflowPostReleaseSummary } from '../reporting/public.js';
import { UiError } from '../../platform/ui-errors.js';
import { completionRead, denied, type CompletionActor, type CompletionTx, type CompletionAuthority } from './completion-authority.js';

const engagement = z.guid().refine(value => value !== '00000000-0000-0000-0000-000000000000');
const blocked = () => new UiError(400, 'gate.blocked', 'The active audit workflow is unavailable for this engagement.');
const states = new Set(['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
const postReleaseStages = new Set(['DELIVERABLE_RELEASE', 'COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY']);

const activePhases = new Map([
  ['PORTAL_ACTIVE_PLANNING', { currentPhase: 'AUDIT_PLANNING', canonicalLabel: 'Active audit planning' }],
  ['FIELDWORK_EXECUTION', { currentPhase: 'AUDIT_FIELDWORK', canonicalLabel: 'Audit fieldwork' }],
  ['MANAGERIAL_REVIEW', { currentPhase: 'MANAGER_REVIEW', canonicalLabel: 'Manager review' }],
  ['PARTNER_APPROVAL', { currentPhase: 'PARTNER_SIGNOFF', canonicalLabel: 'Partner sign-off' }],
  ['DELIVERABLE_RELEASE', { currentPhase: 'REPORT_DELIVERY', canonicalLabel: 'Report & delivery' }],
  ['COMPLIANCE_COUNTDOWN', { currentPhase: 'ARCHIVE_CLOSE', canonicalLabel: 'Compliance countdown' }],
  ['ARCHIVED_READ_ONLY', { currentPhase: 'ARCHIVE_CLOSE', canonicalLabel: 'Archived (read-only)' }],
]);

// A client profile alone cannot establish which source covers this audit.
async function workflowSourceMode(tx: CompletionTx, actor: CompletionActor, context: CompletionAuthority) {
  const { scope, currency, periodStart, periodEnd } = context;
  const { firmId, clientId } = scope;
  const profile = await tx.accountingProfileRevision.findFirst({
    where: { firmId, clientId }, orderBy: { revision: 'desc' }, select: { sourceMode: true, currency: true },
  });
  if (profile?.currency !== currency) return null;
  const startDate = new Date(periodStart), endDate = new Date(periodEnd);
  if (profile.sourceMode === 'EXTERNAL_SOURCE') {
    const decision = await tx.periodSourceDecision.findFirst({
      where: { ...scope, currency, dataset: { ...scope, currency, importState: 'SEALED',
        period: { firmId, clientId, startDate, endDate, currency } } },
      select: { periodId: true, dataset: { select: { periodId: true } } }, orderBy: { generation: 'desc' },
    });
    return decision && decision.periodId === decision.dataset.periodId ? profile.sourceMode : null;
  }
  if (profile.sourceMode !== 'NATIVE_BOOKKEEPING') return null;
  const access = await nativePeriodAccess(tx, actor, clientId);
  const period = access?.period;
  return period && period.mandateId === access.mandateId && period.currency === currency &&
    period.startDate.getTime() === startDate.getTime() && period.endDate.getTime() === endDate.getTime()
    ? profile.sourceMode : null;
}

/**
 * Operational task dates are not phase deadlines. No synthetic phase, staffing,
 * handoff, archive, approval or completion state is inferred from their presence.
 */
export function nativeEngagementWorkflow(
  actor: CompletionActor,
  id: string,
  query: unknown,
  readGate: (tx: CompletionTx, scope: CompletionAuthority['scope'], actorId: string) =>
    Promise<{ command: string; unmet: string[]; decision?: { expectedVersion: number } } | null>,
) {
  if (!engagement.safeParse(id).success) throw denied();
  if (!z.object({}).strict().safeParse(query).success) throw new UiError(400, 'request.invalid');
  return completionRead(actor, id.toLowerCase(), async (tx, context) => {
    if (!context.prepare || !context.review) throw denied();
    const phase = activePhases.get(context.stage);
    if (context.obstacle || !phase) throw blocked();
    const { scope } = context;
    const isPostRelease = postReleaseStages.has(context.stage);
    const postRelease = isPostRelease ? await nativeWorkflowPostReleaseSummary(tx, scope, context.stage) : null;
    if (isPostRelease && !postRelease) throw blocked();
    const client = await tx.client.findFirstOrThrow({
      where: { firmId: scope.firmId, id: scope.clientId },
      select: { name: true, commercialName: true, legalName: true },
    });
    const sourceMode = await workflowSourceMode(tx, actor, context);
    const plan = await tx.engagementMilestonePlan.findFirst({
      where: scope,
      orderBy: { revision: 'desc' },
      select: {
        periodEnd: true, fieldworkStartDate: true, draftReportDate: true, finalReportDate: true,
        statutoryFilingCutoff: true, archiveDeadlineDate: true,
      },
    });
    const day = (date: Date) => date.toISOString().slice(0, 10);
    // Do not fall back to an older plan when the latest revision has a different period.
    const schedule = plan && day(plan.periodEnd) === context.periodEnd ? {
      fieldworkStart: day(plan.fieldworkStartDate), draftReport: day(plan.draftReportDate),
      finalReport: day(plan.finalReportDate), filingCutoff: day(plan.statutoryFilingCutoff),
      plannedArchive: day(plan.archiveDeadlineDate),
    } : null;
    const bindings = await tx.workflowTaskBinding.findMany({
      where: scope,
      select: { workTaskId: true, assigneeUserIdSnapshot: true },
      orderBy: [{ phase: 'asc' }, { ordinal: 'asc' }, { id: 'asc' }],
      take: 501,
    });
    if (bindings.length > 500) throw blocked();
    const work = await tx.workTask.findMany({
      where: { ...scope, id: { in: bindings.map(b => b.workTaskId) } },
      select: { id: true, title: true, status: true, dueDate: true, assigneeUserId: true },
    });
    const rows = new Map(work.map(task => [task.id, task]));
    if (rows.size !== bindings.length) throw blocked();
    const { team } = await planningTeam(tx, scope);
    const owners = new Map<string, string>();
    const staffing: { role: string; name: string }[] = [];
    for (const member of team) {
      const name = member.name.trim();
      if (name && name !== member.userId) {
        owners.set(member.userId, name);
        staffing.push({ role: member.levelLabel, name });
      }
    }
    const tasks = bindings.map(binding => {
      const row = rows.get(binding.workTaskId);
      if (!row || !states.has(row.status) || !row.title.trim()) throw blocked();
      const staffedOwner = row.assigneeUserId && row.assigneeUserId === binding.assigneeUserIdSnapshot
        ? owners.get(row.assigneeUserId) ?? null
        : null;
      return { id: row.id, title: row.title, staffedOwner, status: row.status, dueDate: row.dueDate?.toISOString().slice(0, 10) ?? null };
    });
    return {
      nativeActivePlanningOnly: context.stage === 'PORTAL_ACTIVE_PLANNING',
      engagementId: scope.engagementId,
      clientId: scope.clientId,
      auditContext: {
        sourceMode,
        clientName: client.commercialName?.trim() || client.name,
        legalName: client.legalName?.trim() || null,
        periodStart: context.periodStart,
        periodEnd: context.periodEnd,
        schedule,
        staffing,
      },
      serviceRoute: context.serviceRoute,
      canonicalStage: context.stage,
      canonicalIndex: null,
      ...phase,
      phases: null,
      evidenceGate: await readGate(tx, scope, actor.userId),
      postRelease,
      responsibleRole: null,
      responsibleUsers: null,
      blockers: null,
      nextActions: null,
      archive: null,
      tasks,
      evaluatedAtUtc: new Date().toISOString(),
    };
  }, { allowPostReleaseRead: true });
}
