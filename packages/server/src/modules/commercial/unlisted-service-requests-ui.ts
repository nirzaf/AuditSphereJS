import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { isSupportedServiceName } from './service-routes.js';

/**
 * Requests for a service outside the supported catalogue, and their independent review (source
 * UnlistedServiceRouteRequestService; POST /api/ui/leads/{id}/unlisted-service-requests and
 * POST /api/ui/unlisted-service-requests/{id}/decision).
 *
 * The source lets commercial roles submit and only a Partner review. Here firm-wide commercial
 * authority is held only by the approver role, this application's partner, so both use it; the
 * requester can never review their own request, which keeps the review independent. Both records are
 * retained: the database refuses changes and deletion, and a request has at most one final review.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const qualifiedStates = ['QUALIFIED', 'PROPOSAL_ENTRY', 'CONVERTED'];
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clean = (value: string | null | undefined) => (value === null || value === undefined || !value.trim() ? null : value.trim());
// eslint-disable-next-line no-control-regex
const validText = (value: string | null, maximum: number): value is string => value !== null && value.length > 0 && value.length <= maximum && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);

function isoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

const commercialLock = (tx: Prisma.TransactionClient, firmId: string) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'leads:' + firmId}, 0)) IS NULL AS locked`;

function body(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UiError(400, 'request.invalid');
  return value as Record<string, unknown>;
}
const requestGuid = (value: unknown) => typeof value === 'string' && GUID.test(value) && value !== EMPTY_GUID ? value.toLowerCase() : null;
const text = (value: unknown) => (typeof value === 'string' ? value : value === null || value === undefined ? null : undefined);

/** POST /leads/{id}/unlisted-service-requests: records a request for a service the catalogue does not offer. */
export async function submitUnlistedServiceRequest(actor: StaffSessionActor, leadId: string, payload: unknown): Promise<{ id: string }> {
  const input = body(payload);
  const requestId = requestGuid(input['requestId']);
  const serviceName = text(input['requestedServiceName']), summary = text(input['serviceSummary']), legal = text(input['prospectiveLegalName']);
  const registrationRaw = text(input['prospectiveRegistrationNumber']), jurisdictionRaw = text(input['prospectiveJurisdiction']);
  const scopeRaw = text(input['entityScope']), startRaw = text(input['periodStart']), endRaw = text(input['periodEnd']);
  if (!requestId || serviceName == null || serviceName.length > 100 || summary == null || summary.length > 4000 || legal == null || legal.length > 300 ||
      registrationRaw === undefined || (registrationRaw?.length ?? 0) > 64 || jurisdictionRaw === undefined || (jurisdictionRaw?.length ?? 0) > 100 ||
      scopeRaw == null || scopeRaw.length > 10_000 || startRaw == null || startRaw.length !== 10 || endRaw == null || endRaw.length !== 10) throw new UiError(400, 'request.invalid');

  const name = clean(serviceName), description = clean(summary), legalName = clean(legal), registration = clean(registrationRaw), jurisdiction = clean(jurisdictionRaw);
  const scope = clean(scopeRaw), start = clean(startRaw), end = clean(endRaw);
  const from = start ? isoDate(start) : null, to = end ? isoDate(end) : null;
  if (!validText(name, 100) || isSupportedServiceName(name) || !validText(description, 4000) || !validText(legalName, 300) ||
      !validText(scope, 10_000) || !from || !to || from > to) throw new UiError(400, 'crm.service-request-invalid');
  const denied = () => new UiError(403, 'scope.denied');
  if (!(await firmCommercialAuthority(actor))) throw denied();

  return db.$transaction(async tx => {
    await commercialLock(tx, actor.firmId);
    if (!(await firmCommercialAuthority(actor, new Date(), tx))) throw denied();
    const requestSha256 = sha256({
      firmId: actor.firmId, userId: actor.userId, sessionId: actor.sessionId, requestId, leadId, requestedServiceName: name, serviceSummary: description,
      prospectiveLegalName: legalName, prospectiveRegistrationNumber: registration, prospectiveJurisdiction: jurisdiction, entityScope: scope, periodStart: start, periodEnd: end,
    });
    const prior = await tx.unlistedServiceRouteRequest.findUnique({ where: { firmId_requestId: { firmId: actor.firmId, requestId } } });
    if (prior) {
      if (prior.submittedByUserId === actor.userId && prior.requestSha256 === requestSha256) return { id: prior.id };
      throw new UiError(409, 'idempotency.conflict');
    }
    const lead = await tx.lead.findFirst({ where: { id: leadId, firmId: actor.firmId, status: { in: qualifiedStates } }, select: { id: true } });
    if (!lead) throw denied();
    const id = randomUUID();
    await tx.unlistedServiceRouteRequest.create({
      data: {
        id, firmId: actor.firmId, leadId, requestId, requestSha256, requestedServiceName: name, serviceSummary: description, prospectiveLegalName: legalName,
        prospectiveRegistrationNumber: registration, prospectiveJurisdiction: jurisdiction, entityScope: scope, periodStart: from, periodEnd: to, submittedByUserId: actor.userId,
      },
    });
    if (!(await firmCommercialAuthority(actor, new Date(), tx))) throw denied();
    return { id };
  });
}

/** POST /unlisted-service-requests/{id}/decision: the one final review, by someone other than the requester. */
export async function decideUnlistedServiceRequest(actor: StaffSessionActor, serviceRequestId: string, payload: unknown): Promise<{ id: string }> {
  const input = body(payload);
  const requestId = requestGuid(input['requestId']);
  const decisionRaw = text(input['decision']), rationaleRaw = text(input['rationale']);
  if (!requestId || decisionRaw == null || decisionRaw.length > 30 || rationaleRaw == null || rationaleRaw.length > 2000) throw new UiError(400, 'request.invalid');
  const decision = decisionRaw.trim().toUpperCase(), rationale = clean(rationaleRaw);
  if ((decision !== 'APPROVE_FOR_PROFILE' && decision !== 'REJECT') || !validText(rationale, 2000)) throw new UiError(400, 'crm.service-review-invalid');
  const denied = () => new UiError(403, 'scope.denied');
  if (!(await firmCommercialAuthority(actor))) throw denied();

  return db.$transaction(async tx => {
    await commercialLock(tx, actor.firmId);
    if (!(await firmCommercialAuthority(actor, new Date(), tx))) throw denied();
    const serviceRequest = await tx.unlistedServiceRouteRequest.findFirst({ where: { id: serviceRequestId, firmId: actor.firmId }, select: { id: true, submittedByUserId: true } });
    if (!serviceRequest) throw denied();
    if (serviceRequest.submittedByUserId === actor.userId) throw new UiError(409, 'gate.blocked');
    const requestSha256 = sha256({ firmId: actor.firmId, userId: actor.userId, sessionId: actor.sessionId, requestId, serviceRequestId: serviceRequest.id, decision, rationale });
    const prior = await tx.unlistedServiceRouteDecision.findUnique({ where: { firmId_requestId: { firmId: actor.firmId, requestId } } });
    if (prior) {
      if (prior.requestSha256 === requestSha256) return { id: prior.id };
      throw new UiError(409, 'idempotency.conflict');
    }
    if (await tx.unlistedServiceRouteDecision.findFirst({ where: { firmId: actor.firmId, serviceRouteRequestId: serviceRequest.id }, select: { id: true } })) {
      throw new UiError(409, 'protected-state.denied');
    }
    const id = randomUUID();
    await tx.unlistedServiceRouteDecision.create({
      data: { id, firmId: actor.firmId, serviceRouteRequestId: serviceRequest.id, requestId, requestSha256, decision, rationale, decidedByUserId: actor.userId },
    });
    if (!(await firmCommercialAuthority(actor, new Date(), tx))) throw denied();
    return { id };
  });
}
