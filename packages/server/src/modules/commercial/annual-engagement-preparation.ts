import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import {
  BillingRefusal, MAX_DAY, READ_ROLES, annualTaskPlanReferences, canReadEngagement, dayOf, engagementMilestones, holdsEngagementAuthority,
  isCurrentAnnualTemplate, isoDay, lockAnnualTemplateRoot, type AnnualTemplateReference, type EngagementScope, type MilestonePlanView,
} from '../practice/public.js';
import { engagementCreationState, type EngagementCreationFields } from './engagement-creation-ui.js';
import { ANNUAL_SOURCE_SELECT, suggestAnnualFields, unavailable, type AnnualSource } from './annual-engagement-reference.js';
export { suggestAnnualFields, type AnnualSource };

/**
 * Annual engagement preparation (source AnnualEngagementPreparationWorkspace, docs/parity D-P49).
 *
 * Harmless next-period preparation over the reviewed blocked-shell creation: the workspace suggests the
 * next 365- or 366-day period for the same service route and profile, lists contacts effective on the
 * next period start, the source period's approved mappings for staff who may read mappings, and internal
 * milestone targets projected from the source's current statutory milestone plan. No approval or audit
 * evidence is copied. Creation itself stays the reviewed engagement creation, which validates the annual
 * reference again (and locks it while creating).
 *
 * The source engagement's applied task plans supply references only. Any current-period application,
 * schedule, approval and professional work remain independently reviewed.
 */

export type AnnualContactReference = { id: string; name: string; role: string; primary: boolean };
export type AnnualMappingReference = { id: string; version: string; taxonomyVersion: string; periodStart: string; periodEnd: string };
export type AnnualMilestoneKind = 'FIELDWORK_START' | 'DRAFT_REPORT' | 'FINAL_REPORT' | 'STATUTORY_CUTOFF';
export type AnnualMilestoneSuggestion = {
  kind: AnnualMilestoneKind; sourceDate: string; offsetDaysFromSourcePeriodEnd: number; suggestedDate: string | null;
  sourcePlanRevision: number; notice: string;
};
export type AnnualMilestoneSuggestionState = 'AVAILABLE' | 'MISSING' | 'RESTRICTED' | 'UNAVAILABLE';
export type AnnualEngagementPreparationState = {
  clientId: string; sourceEngagementId: string; sourcePeriodStart: string; sourcePeriodEnd: string;
  fields: EngagementCreationFields; copiedReferences: string[]; requiresFreshWork: string[];
  contactSuggestions: AnnualContactReference[]; historicalMappingState: 'AVAILABLE' | 'RESTRICTED';
  historicalMappings: AnnualMappingReference[]; taskTemplateSuggestions: AnnualTemplateReference[];
  milestoneSuggestions: AnnualMilestoneSuggestion[]; milestoneSuggestionState: AnnualMilestoneSuggestionState;
};

const UNSUPPORTED = 'This source is not a supported 365- or 366-day engagement with a service profile. Prepare and review the period manually.';
const REVIEW_AGAIN = 'Historical dates need review; no automatic date was proposed.';
const INTERNAL_TARGET = 'Suggested internal target only. Confirm current-year commitments in the planning workspace.';
const CUTOFF_NOTICE = 'Enter a separately verified current-year statutory cutoff; the previous deadline is not reused.';
const REQUIRES_FRESH_WORK = [
  'Reviewed task template and current-period schedule', 'Current-period mapping review', 'Client commercial consent',
  'Partner continuance', 'Materiality', 'Fieldwork', 'Independent review', 'Opinion', 'Signature', 'Fee agreement and advance',
];

const dayOfIso = (value: string) => dayOf(new Date(`${value}T00:00:00Z`));

function projectInternal(kind: AnnualMilestoneKind, sourceDate: string, revision: number, sourcePeriodEnd: number,
  nextPeriodEnd: number, chronologyValid: boolean): AnnualMilestoneSuggestion {
  const offset = dayOfIso(sourceDate) - sourcePeriodEnd;
  const suggested = nextPeriodEnd + offset;
  if (!chronologyValid || offset < 0 || offset > 366 || suggested > MAX_DAY) {
    return { kind, sourceDate, offsetDaysFromSourcePeriodEnd: offset, suggestedDate: null, sourcePlanRevision: revision, notice: REVIEW_AGAIN };
  }
  return { kind, sourceDate, offsetDaysFromSourcePeriodEnd: offset, suggestedDate: isoDay(suggested), sourcePlanRevision: revision, notice: INTERNAL_TARGET };
}

/** Source ProjectMilestones: internal targets keep their offset from period end; the statutory cutoff is never reused. */
export function projectAnnualMilestones(plan: Pick<MilestonePlanView, 'fieldworkStartDate' | 'draftReportDate' | 'finalReportDate' | 'statutoryFilingCutoff' | 'revision'>,
  sourcePeriodEnd: number, nextPeriodEnd: number): AnnualMilestoneSuggestion[] {
  const chronologyValid = plan.fieldworkStartDate <= plan.draftReportDate && plan.draftReportDate <= plan.finalReportDate;
  return [
    projectInternal('FIELDWORK_START', plan.fieldworkStartDate, plan.revision, sourcePeriodEnd, nextPeriodEnd, chronologyValid),
    projectInternal('DRAFT_REPORT', plan.draftReportDate, plan.revision, sourcePeriodEnd, nextPeriodEnd, chronologyValid),
    projectInternal('FINAL_REPORT', plan.finalReportDate, plan.revision, sourcePeriodEnd, nextPeriodEnd, chronologyValid),
    {
      kind: 'STATUTORY_CUTOFF', sourceDate: plan.statutoryFilingCutoff,
      offsetDaysFromSourcePeriodEnd: dayOfIso(plan.statutoryFilingCutoff) - sourcePeriodEnd, suggestedDate: null,
      sourcePlanRevision: plan.revision, notice: CUTOFF_NOTICE,
    },
  ];
}

/**
 * Source MappingWorkbenchQuery roles, as the mapping workbench reads them here: internal staff who may read the
 * engagement and prepare or finalize its fieldwork.
 */
async function canReadMappings(actor: StaffSessionActor, scope: EngagementScope) {
  if (!await canReadEngagement(db, actor, scope)) return false;
  return await holdsEngagementAuthority(db, actor, scope, READ_ROLES, 'FIELDWORK_WRITE')
    || await holdsEngagementAuthority(db, actor, scope, READ_ROLES, 'FIELDWORK_FINALIZE');
}


/** Source StateAsync: the scoped source-engagement context for preparing the subsequent engagement. */
export async function annualPreparationState(actor: StaffSessionActor, clientId: string, sourceId: string): Promise<AnnualEngagementPreparationState> {
  await engagementCreationState(actor, clientId);
  const source = await db.engagement.findFirst({ where: { firmId: actor.firmId, clientId, id: sourceId }, select: ANNUAL_SOURCE_SELECT });
  if (!source) throw unavailable();
  let fields = suggestAnnualFields(source);
  if (!fields) throw new UiError(400, 'annual.period-unsupported', UNSUPPORTED);
  const sourcePeriodEnd = dayOf(source.periodEnd!);

  let milestoneSuggestionState: AnnualMilestoneSuggestionState;
  let milestoneSuggestions: AnnualMilestoneSuggestion[] = [];
  try {
    const plan = await engagementMilestones(actor, sourceId);
    if (plan === null) milestoneSuggestionState = 'MISSING';
    else {
      milestoneSuggestionState = 'AVAILABLE';
      milestoneSuggestions = projectAnnualMilestones(plan, sourcePeriodEnd, dayOfIso(fields.periodEnd));
    }
  } catch (error) {
    if (!(error instanceof BillingRefusal)) throw error;
    milestoneSuggestionState = error.code === 'scope.denied' ? 'RESTRICTED' : 'UNAVAILABLE';
  }

  const copiedReferences = ['Client identity', 'Service route', 'Service profile', 'Prior period calendar reference'];
  const { templates, dates } = await annualTaskPlanReferences({ firmId: actor.firmId, clientId, engagementId: sourceId }, source.serviceRoute!);
  if (templates.length === 1) fields = { ...fields, annualTemplateRevisionId: templates[0]!.revisionId };
  for (const template of templates) {
    copiedReferences.push(`Published task template reference: revision ${template.revisionId}, version ${template.version}; review again before use`);
  }
  for (const date of dates) {
    copiedReferences.push(`Prior task-plan schedule basis: ${isoDay(dayOf(date))}; do not reuse as a current deadline`);
  }

  const nextStart = new Date(`${fields.periodStart}T00:00:00Z`);
  const contacts = await db.clientContact.findMany({
    where: {
      firmId: actor.firmId, clientId, isActive: true,
      AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: nextStart } }] }, { OR: [{ validTo: null }, { validTo: { gte: nextStart } }] }],
    },
    orderBy: [{ clientPrimary: 'desc' }, { name: 'asc' }, { id: 'asc' }], take: 10,
    select: { id: true, name: true, contactRole: true, role: true, clientPrimary: true },
  });

  const scope = { clientId, engagementId: sourceId };
  let mappingsReadable = await canReadMappings(actor, scope);
  let historicalMappings: AnnualMappingReference[] = [];
  if (mappingsReadable) {
    const rows = await db.periodMapping.findMany({
      where: {
        firmId: actor.firmId, clientId, engagementId: sourceId, review: { isNot: null },
        decision: { dataset: { period: { startDate: source.periodStart!, endDate: source.periodEnd! } } },
      },
      orderBy: [{ version: 'desc' }, { id: 'desc' }], take: 5,
      select: { id: true, version: true, taxonomy: { select: { name: true, version: true } } },
    });
    historicalMappings = rows.map(row => ({
      id: row.id, version: String(row.version), taxonomyVersion: `${row.taxonomy.name} v${row.taxonomy.version}`,
      periodStart: isoDay(dayOf(source.periodStart!)), periodEnd: isoDay(sourcePeriodEnd),
    }));
    mappingsReadable = await canReadMappings(actor, scope);
    if (!mappingsReadable) historicalMappings = [];
  }

  await engagementCreationState(actor, clientId);
  return {
    clientId, sourceEngagementId: sourceId, sourcePeriodStart: isoDay(dayOf(source.periodStart!)), sourcePeriodEnd: isoDay(sourcePeriodEnd),
    fields, copiedReferences, requiresFreshWork: [...REQUIRES_FRESH_WORK],
    contactSuggestions: contacts.map(contact => ({ id: contact.id, name: contact.name, role: contact.contactRole ?? contact.role ?? '', primary: contact.clientPrimary })),
    historicalMappingState: mappingsReadable ? 'AVAILABLE' : 'RESTRICTED', historicalMappings,
    taskTemplateSuggestions: templates, milestoneSuggestions, milestoneSuggestionState,
  };
}
