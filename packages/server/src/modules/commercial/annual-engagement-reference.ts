import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { MAX_DAY, dayOf, isCurrentAnnualTemplate, isoDay, lockAnnualTemplateRoot } from '../practice/public.js';
import type { EngagementCreationFields } from './engagement-creation-ui.js';

/**
 * The annual reference rule shared by preparation and reviewed creation (source ValidateAsync). It depends on neither,
 * so the two no longer import each other.
 */
type Reader = Prisma.TransactionClient | typeof db;

export type AnnualSource = {
  id: string; serviceRoute: string | null; serviceProfileId: string | null; periodStart: Date | null; periodEnd: Date | null;
};

export const unavailable = () => new UiError(403, 'scope.denied', 'Annual preparation unavailable.');
const SOURCE_STALE = 'The annual reference or suggested fields changed. Refresh the source and review again.';
const TEMPLATE_CHANGED = 'The selected annual template changed. Refresh and review again.';
const TEMPLATE_NOT_CURRENT = 'The selected annual template is no longer a current published reference. Refresh and review again.';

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

export const ANNUAL_SOURCE_SELECT = { id: true, serviceRoute: true, serviceProfileId: true, periodStart: true, periodEnd: true } as const;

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
  if (lock && !await lockAnnualTemplateRoot(reader, actor.firmId, revisionId)) {
    throw new UiError(409, 'generation.stale', TEMPLATE_CHANGED);
  }
  if (!await isCurrentAnnualTemplate(reader, { firmId: actor.firmId, clientId, engagementId: sourceId }, source.serviceRoute!, revisionId)) {
    throw new UiError(409, 'generation.stale', TEMPLATE_NOT_CURRENT);
  }
}
