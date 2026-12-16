import { refusal } from './billing.js';
import { parseDay, trimText } from './resource-planning.js';
import type { DeadlineQuery, MilestoneRequest } from './statutory-milestones.js';

/**
 * Request decoding for the statutory milestone routes and the deadline calendar (source MilestonePlanInput and the
 * route checks in UiEndpoints.AuditPlan and UiEndpoints.Portfolio, docs/parity D-P47).
 */
const invalid = (message = 'The request is invalid.') => refusal('request.invalid', message);
const CUTOFF = 'Enter the statutory filing cutoff date in YYYY-MM-DD format.';
const OPTIONAL = 'Enter each supplied milestone date in YYYY-MM-DD format, or leave it blank to use the calculated default.';

function fieldsOf(body: unknown): Map<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  return new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
}

function text(fields: Map<string, unknown>, name: string): string | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid();
  return value;
}

/** Source route checks: the cutoff must be a yyyy-MM-dd date; each other date is blank or a yyyy-MM-dd date. */
export function milestoneInput(body: unknown): MilestoneRequest {
  const fields = fieldsOf(body);
  const cutoff = parseDay(text(fields, 'statutoryfilingcutoff'));
  if (cutoff === null) throw invalid(CUTOFF);
  const optional = ['fieldworkstartdate', 'draftreportdate', 'finalreportdate'].map(name => {
    const value = text(fields, name);
    if (value === null || trimText(value) === '') return null;
    const day = parseDay(value);
    if (day === null) throw invalid(OPTIONAL);
    return day;
  });
  return {
    statutoryFilingCutoff: cutoff, fieldworkStartDate: optional[0], draftReportDate: optional[1], finalReportDate: optional[2],
    adjustmentReason: text(fields, 'adjustmentreason'), warningOverrideReason: text(fields, 'warningoverridereason'),
  };
}

const WINDOW = 'Choose a valid deadline window and page.';

function queryInteger(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^-?\d{1,9}$/.test(value)) throw invalid(WINDOW);
  return Number(value);
}

/** Source query binding: days (default 30), timing (default all) and page (default 0). */
export function deadlineQuery(query: Record<string, unknown>): DeadlineQuery {
  const timing = query.timing === undefined ? 'all' : query.timing;
  if (typeof timing !== 'string') throw invalid(WINDOW);
  return { days: queryInteger(query.days, 30), timing, page: queryInteger(query.page, 0) };
}
