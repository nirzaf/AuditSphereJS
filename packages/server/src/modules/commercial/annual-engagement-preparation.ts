import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import {
  BillingRefusal, MAX_DAY, READ_ROLES, canReadEngagement, dayOf, engagementMilestones, holdsEngagementAuthority, isoDay,
  type EngagementScope, type MilestonePlanView,
} from '../practice/public.js';
import { engagementCreationState, type EngagementCreationFields } from './engagement-creation-ui.js';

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
 * The source finds task template suggestions through the source engagement's task-plan receipts. The
 * task plan is not ported, so no engagement has a receipt: the suggestions are empty, no schedule basis is
 * listed, and a template revision in an annual request is refused as no longer current, as the source
 * answers for a source engagement without a receipt.
 */
type Reader = Prisma.TransactionClient | typeof db;

export type AnnualContactReference = { id: string; name: string; role: string; primary: boolean };
export type AnnualMappingReference = { id: string; version: string; taxonomyVersion: string; periodStart: string; periodEnd: string };
export type AnnualTemplateReference = { templateId: string; revisionId: string; version: number; name: string; contentDigest: string };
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

export type AnnualSource = {
  id: string; serviceRoute: string | null; serviceProfileId: string | null; periodStart: Date | null; periodEnd: Date | null;
};

const unavailable = () => new UiError(403, 'scope.denied', 'Annual preparation unavailable.');
const UNSUPPORTED = 'This source is not a supported 365- or 366-day engagement with a service profile. Prepare and review the period manually.';
const SOURCE_STALE = 'The annual reference or suggested fields changed. Refresh the source and review again.';
const TEMPLATE_CHANGED = 'The selected annual template changed. Refresh and review again.';
const TEMPLATE_NOT_CURRENT = 'The selected annual template is no longer a current published reference. Refresh and review again.';
const REVIEW_AGAIN = 'Historical dates need review; no automatic date was proposed.';
const INTERNAL_TARGET = 'Suggested internal target only. Confirm current-year commitments in the planning workspace.';
const CUTOFF_NOTICE = 'Enter a separately verified current-year statutory cutoff; the previous deadline is not reused.';
const REQUIRES_FRESH_WORK = [
  'Reviewed task template and current-period schedule', 'Current-period mapping review', 'Client commercial consent',
  'Partner continuance', 'Materiality', 'Fieldwork', 'Independent review', 'Opinion', 'Signature', 'Fee agreement and advance',
];

/** .NET string.Trim: char.IsWhiteSpace at both ends. */
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const leap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const utcDay = (year: number, month: number, day: number) => {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return dayOf(date);
};

/** DateOnly.AddYears(1): Feb 29 becomes Feb 28 in a common year; null past 9999-12-31. */
function addOneYear(day: number): number | null {
  const date = new Date(day * 86_400_000);
  const year = date.getUTCFullYear() + 1, month = date.getUTCMonth() + 1;
  if (year > 9999) return null;
  const dayOfMonth = month === 2 && date.getUTCDate() === 29 && !leap(year) ? 28 : date.getUTCDate();
  return utcDay(year, month, dayOfMonth);
}

/** Source Suggest: the next one-year period for the same route and profile, or null for an unsupported source. */
export function suggestAnnualFields(source: AnnualSource): EngagementCreationFields | null {
  if (!source.periodStart || !source.periodEnd || source.serviceRoute === null || source.serviceProfileId === null) return null;
  const start = dayOf(source.periodStart), end = dayOf(source.periodEnd);
  const length = end - start + 1;
  const route = trim(source.serviceRoute), profile = trim(source.serviceProfileId);
  if (length < 365 || length > 366 || route === '' || profile === '') return null;
  const next = end + 1;
  if (next > MAX_DAY) return null;
  const following = addOneYear(next);
  if (following === null) return null;
  return { serviceRoute: route, serviceProfile: profile, periodStart: isoDay(next), periodEnd: isoDay(following - 1), annualSourceEngagementId: source.id };
}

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

const ANNUAL_SOURCE_SELECT = { id: true, serviceRoute: true, serviceProfileId: true, periodStart: true, periodEnd: true } as const;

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
  const templates = currentTemplateReferences();
  if (templates.length === 1) fields = { ...fields, annualTemplateRevisionId: templates[0]!.revisionId };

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

/**
 * Source CurrentTemplates: published, unarchived revisions for the source route of the templates whose task plans were
 * applied to the source engagement. Task plans are not ported (D-P49), so no source engagement has an applied plan.
 */
function currentTemplateReferences(): AnnualTemplateReference[] {
  return [];
}

const sameFields = (left: EngagementCreationFields, right: EngagementCreationFields) =>
  left.serviceRoute === right.serviceRoute && left.serviceProfile === right.serviceProfile && left.periodStart === right.periodStart &&
  left.periodEnd === right.periodEnd && left.annualSourceEngagementId === right.annualSourceEngagementId;

/**
 * Source ValidateAsync: an annual request must still match the suggestion for its source engagement. While creating,
 * the source engagement and the chosen template root are locked FOR SHARE so the reviewed reference stays stable.
 */
export async function validateAnnualReference(reader: Reader, actor: StaffSessionActor, clientId: string,
  fields: EngagementCreationFields, lock: boolean): Promise<void> {
  const sourceId = fields.annualSourceEngagementId;
  if (!sourceId) return;
  if (lock) {
    await (reader as Prisma.TransactionClient).$queryRaw`SELECT id FROM "Engagement" WHERE "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid AND id = ${sourceId}::uuid FOR SHARE`;
  }
  const source = await reader.engagement.findFirst({ where: { firmId: actor.firmId, clientId, id: sourceId }, select: ANNUAL_SOURCE_SELECT });
  if (!source) throw unavailable();
  const suggested = suggestAnnualFields(source);
  if (!suggested || !sameFields(suggested, fields)) throw new UiError(409, 'generation.stale', SOURCE_STALE);
  const revisionId = fields.annualTemplateRevisionId;
  if (!revisionId) return;
  if (lock) {
    const root = await (reader as Prisma.TransactionClient).$queryRaw<{ id: string }[]>`SELECT t.id FROM "WorkflowTemplate" t WHERE t."firmId" = ${actor.firmId}::uuid AND t.id = (SELECT r."templateId" FROM "WorkflowTemplateRevision" r WHERE r."firmId" = ${actor.firmId}::uuid AND r.id = ${revisionId}::uuid) FOR SHARE`;
    if (!root.length) throw new UiError(409, 'generation.stale', TEMPLATE_CHANGED);
  }
  if (!currentTemplateReferences().some(template => template.revisionId === revisionId)) throw new UiError(409, 'generation.stale', TEMPLATE_NOT_CURRENT);
}
