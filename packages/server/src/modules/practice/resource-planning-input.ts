import { Prisma } from '../../generated/prisma/client.js';
import { refusal } from './billing.js';
import { isoDay, parseDay } from './resource-planning.js';
import type { PlanningCommandRequest, PlanningFields } from './resource-planning-commands.js';
import type { ReviewCertificationRequest } from './resource-certification-reviews.js';

/**
 * Request decoding for the resource-planning routes (source UiEndpoints.Resources input records bound by System.Text.Json
 * web defaults). Field names match case-insensitively and a value of the wrong type refuses the request. A missing member
 * takes the record's default (null, 0, false or the empty GUID); an explicit null for a non-nullable value member is
 * refused, as the binder does. Dates inside command fields bind as DateOnly: exactly yyyy-MM-dd.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
export const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';

const invalid = () => refusal('request.invalid', 'The request is invalid.');
type Fields = Map<string, unknown>;

function fieldsOf(body: unknown): Fields {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  return new Map(Object.entries(body as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
}

function text(fields: Fields, name: string): string | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid();
  return value;
}

function int32(fields: Fields, name: string): number | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) throw invalid();
  return value;
}

function bool(fields: Fields, name: string): boolean | null {
  const value = fields.get(name);
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') throw invalid();
  return value;
}

function guid(fields: Fields, name: string): string | null {
  const value = text(fields, name);
  if (value === null) return null;
  if (!GUID.test(value)) throw invalid();
  return value.toLowerCase();
}

/** A DateOnly member: exactly yyyy-MM-dd, returned in that canonical form. */
function dateOnly(fields: Fields, name: string): string | null {
  const value = text(fields, name);
  if (value === null) return null;
  const day = parseDay(value);
  if (day === null) throw invalid();
  return isoDay(day);
}

/** A non-nullable source member: missing takes its default, but an explicit null is refused by the binder. */
function notNull<T>(fields: Fields, name: string, read: (fields: Fields, name: string) => T): T {
  if (fields.get(name) === null) throw invalid();
  return read(fields, name);
}

const userIdOf = (fields: Fields) => notNull(fields, 'userid', guid) ?? EMPTY_GUID;
const int32Of = (fields: Fields, name: string) => notNull(fields, name, int32) ?? 0;

/** Source TryDecimal: invariant digits with an optional leading sign and decimal point, inside the decimal range. */
export function sourceDecimal(value: string | null): Prisma.Decimal | null {
  if (value === null || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value)) return null;
  const parsed = new Prisma.Decimal(value);
  return parsed.abs().gt('79228162514264337593543950335') ? null : parsed;
}

/** Source TryDate: exactly yyyy-MM-dd. */
export const sourceDate = (value: string | null) => value === null ? null : parseDay(value);

/** Source StaffProfileInput(UserId, Department, Skills, WeeklyCapacityMinutes, TargetUtilizationPercent). */
export function staffProfileInput(body: unknown) {
  const fields = fieldsOf(body);
  return {
    userId: userIdOf(fields), department: text(fields, 'department'), skills: text(fields, 'skills'),
    weeklyCapacityMinutes: int32Of(fields, 'weeklycapacityminutes'), targetUtilizationPercent: text(fields, 'targetutilizationpercent'),
  };
}

/** Source CertificationInput(UserId, Name, ExpiresOn). */
export function certificationInput(body: unknown) {
  const fields = fieldsOf(body);
  return { userId: userIdOf(fields), name: text(fields, 'name'), expiresOn: text(fields, 'expireson') };
}

/** Source AvailabilityInput(UserId, StartDate, EndDate, Kind, MinutesPerDay). */
export function availabilityInput(body: unknown) {
  const fields = fieldsOf(body);
  return {
    userId: userIdOf(fields), startDate: text(fields, 'startdate'), endDate: text(fields, 'enddate'), kind: text(fields, 'kind'),
    minutesPerDay: int32Of(fields, 'minutesperday'),
  };
}

/** Source AllocationInput(EngagementId, UserId, WeekStart, PlannedMinutes, Phase, RiskArea). */
export function allocationInput(body: unknown) {
  const fields = fieldsOf(body);
  return {
    engagementId: notNull(fields, 'engagementid', guid) ?? EMPTY_GUID, userId: userIdOf(fields), weekStart: text(fields, 'weekstart'),
    plannedMinutes: int32Of(fields, 'plannedminutes'), phase: text(fields, 'phase'), riskArea: text(fields, 'riskarea'),
  };
}

/** Source CertificationReviewInput; ExpectedRevision must be digits only (NumberStyles.None) inside a signed 64-bit value. */
export function certificationReviewInput(body: unknown): { reviewed: boolean; request: ReviewCertificationRequest | null } {
  const fields = fieldsOf(body);
  const revisionText = text(fields, 'expectedrevision');
  const revision = revisionText !== null && /^\d+$/.test(revisionText) && BigInt(revisionText) <= 9_223_372_036_854_775_807n
    ? BigInt(revisionText) : null;
  const reviewed = notNull(fields, 'reviewed', bool) ?? false;
  const request = {
    certificationId: notNull(fields, 'certificationid', guid) ?? EMPTY_GUID, requestId: notNull(fields, 'requestid', guid) ?? EMPTY_GUID,
    sourceDigest: text(fields, 'sourcedigest'), decision: text(fields, 'decision'), evidenceReference: text(fields, 'evidencereference'),
    reason: text(fields, 'reason'),
  };
  return { reviewed, request: revision === null ? null : { ...request, expectedRevision: revision } };
}

function planningFieldsOf(value: unknown): PlanningFields | null {
  if (value === undefined || value === null) return null;
  const fields = fieldsOf(value);
  return {
    kind: text(fields, 'kind'), userId: userIdOf(fields), engagementId: guid(fields, 'engagementid'),
    department: text(fields, 'department'), skills: text(fields, 'skills'), weeklyCapacityMinutes: int32(fields, 'weeklycapacityminutes'),
    targetUtilizationPercent: text(fields, 'targetutilizationpercent'), name: text(fields, 'name'), expiresOn: dateOnly(fields, 'expireson'),
    startDate: dateOnly(fields, 'startdate'), endDate: dateOnly(fields, 'enddate'), availabilityKind: text(fields, 'availabilitykind'),
    minutesPerDay: int32(fields, 'minutesperday'), weekStart: dateOnly(fields, 'weekstart'), plannedMinutes: int32(fields, 'plannedminutes'),
    phase: text(fields, 'phase'), riskArea: text(fields, 'riskarea'),
  };
}

/** Source ResourcePlanningCommandRequest(RequestId, Fields, RequestHash, ReviewBasis, Reviewed). */
export function planningCommandInput(body: unknown): PlanningCommandRequest {
  const fields = fieldsOf(body);
  return {
    requestId: notNull(fields, 'requestid', guid) ?? EMPTY_GUID, fields: planningFieldsOf(fields.get('fields')),
    requestHash: text(fields, 'requesthash'), reviewBasis: text(fields, 'reviewbasis'), reviewed: notNull(fields, 'reviewed', bool) ?? false,
  };
}

/** A route GUID constraint ({id:guid}): anything else is not this route. */
export const routeGuid = (value: string) => GUID.test(value) ? value.toLowerCase() : null;

/** Optional query values bound like the source's nullable parameters: malformed int refuses the request. */
export function queryWeeks(value: unknown): number | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^[+-]?\d{1,10}$/.test(value.trim())) throw invalid();
  const parsed = Number(value.trim());
  if (parsed < INT32_MIN || parsed > INT32_MAX) throw invalid();
  return parsed;
}
