import { comparativeSource } from './package-comparative.js';
import { isPackageVersion, packageFormats } from './package-office.js';
import { officeDownload, retainedText } from './package-text-job.js';
import { z } from 'zod';
import { packageDecisions } from './package-decisions.js';
import { randomUUID } from 'node:crypto';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork, packageContext, requireIntakeScope } from '../fieldwork/public.js';
import { packageValidationStatus } from './package-validation.js';
import { BUILD_PACKAGE, invalidPackage, packageRequestHash, readPackageRequest } from './package-request.js';

export { BUILD_PACKAGE } from './package-request.js';
const denied = () => new UiError(403, 'scope.denied');

export async function enqueuePackage(actor: Actor, body: unknown) {
  if (!actor.staff) throw denied();
  const request = readPackageRequest(body);
  const { mappingVersionId: mappingId, adjustmentPlanId: planId, supplementaryInformation: s } = request;
  if (s?.cashFlowLines.some(m => m.scheduleSourceAllocations?.length) ||
    s?.noteLines?.some(n => n.sourceAllocations?.length))
    throw invalidPackage('Specialist components and note allocations require separate verification before building.');
  const requestHash = packageRequestHash(request);
  return db.$transaction(async tx => {
    const scope = await tx.periodMapping.findFirst({ where: { id: mappingId, firmId: actor.firmId },
      select: { firmId: true, clientId: true, engagementId: true } });
    if (!scope) throw denied();
    await requireIntakeScope(tx, actor, scope.engagementId, false);
    await lockPeriodWork(tx, actor, scope);
    const actorId = actor.userId;
    const { generation, mapping } = await packageContext(tx, scope, actorId, request);
    await comparativeSource(tx, scope, actorId, request, mapping.decision.currency);
    const prior = await tx.financialPackageBuild.findFirst({ where: { ...scope, actorId, requestHash, generation },
      select: { operationId: true } });
    if (prior) return { value: prior.operationId };
    const operationId = randomUUID();
    await tx.backgroundOperation.create({ data: { ...scope, id: operationId, type: BUILD_PACKAGE } });
    await tx.financialPackageBuild.create({ data: { ...scope, operationId, mappingId, planId, actorId, requestHash, request, generation } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId, action: 'PACKAGE_BUILD_QUEUED',
      payload: { operationId, mappingId, planId, requestHash } } });
    await requireStaffSession(tx, actor);
    return { value: operationId };
  }, { timeout: 20000 });
}

async function readable(actor: Actor, engagementId: string) {
  if (!actor.staff) throw denied();
  await requireStaffSession(db, actor);
  const scope = await requireIntakeScope(db, actor, engagementId, false);
  if (!await hasCapability(db, actor.userId, 'ADJUSTMENT_MANAGE', scope) &&
    !await hasCapability(db, actor.userId, 'ADJUSTMENT_POST', scope)) throw denied();
  return scope;
}

export async function packageStatus(actor: Actor, engagementId: string, operationId: string) {
  const scope = await readable(actor, engagementId);
  const build = await db.financialPackageBuild.findFirst({ where: { ...scope, operationId, actorId: actor.userId, operation: { type: BUILD_PACKAGE } },
    select: { package: { select: { id: true } }, operation: { select: {
      state: true, attemptCount: true, startedAt: true, completedAt: true, errorCode: true } } } });
  if (!build) throw denied();
  const { state, attemptCount, startedAt, completedAt, errorCode } = build.operation;
  const status = state === 'QUEUED' ? 'PENDING' : state === 'COMPLETED' ? 'COMPLETED' :
    state === 'CANCELLED' ? 'CANCELLED_WITH_DISPOSITION' : errorCode === 'package.authority-changed' ? 'AUTHORIZATION_BLOCKED' : 'DEAD_LETTER';
  await readable(actor, engagementId);
  return { operationId, status, attemptCount, createdAt: startedAt.toISOString(), completedAt: completedAt?.toISOString() ?? null,
    packageId: status === 'COMPLETED' ? build.package?.id ?? null : null };
}

async function packageEngagement(actor: Actor, id: string) {
  const header = await db.financialPackage.findFirst({ where: { id, build: { firmId: actor.firmId } },
    select: { build: { select: { engagementId: true } } } });
  if (!header) throw denied();
  const { engagementId } = header.build;
  return engagementId;
}

export async function packageDetail(actor: Actor, id: string) {
  const engagementId = await packageEngagement(actor, id);
  const scope = await readable(actor, engagementId);
  const result = await db.financialPackage.findFirst({ where: { id, build: { ...scope, operation: { state: 'COMPLETED' } } },
    omit: { lines: true, cashEvidence: true }, include: { build: { select: { request: true } } } });
  if (!result) throw denied();
  const request = readPackageRequest(result.build.request);
  const { framework, periodStart, periodEnd, templateVersion, supplementaryInformation: s } = request;
  const { currency, calculationHash, supplementaryHash, validations, statementTotals, cashFlow } = result;
  const status = packageValidationStatus(supplementaryHash, validations);
  const artifact = await retainedText(id);
  const history = await packageDecisions(actor, scope, id, calculationHash, status === 'VALIDATED');
  const prior = await comparativeSource(db, scope, actor.userId, request, currency);
  await readable(actor, engagementId);
  return { id, engagementId, comparativePackageId: prior?.id ?? null, comparativeRestatement: prior?.restatement ?? null, comparativeOpeningBridge: prior?.openingBridge ?? null, status, framework, periodStart, periodEnd, currency,
    templateVersion, calculationHash, supplementaryHash, revision: 1, cashBeginning: s?.cashBeginning ?? null,
    cashEnding: s?.cashEnding ?? null, cashAccountCodes: s?.cashAccountCodes ?? [], openingCashEvidenceReferences: s?.openingCashEvidenceReferences ?? [],
    closingCashEvidenceReferences: s?.closingCashEvidenceReferences ?? [], validations, statementTotals, cashFlow,
    disclosures: s?.disclosures.map(d => ({ ...d, rationale: d.rationale ?? null })) ?? [],
    artifact, ...history };
}

export async function downloadPackageArtifact(actor: Actor, id: string, body: unknown) {
  const parsed = z.strictObject({ artifactVersion: z.string() }).safeParse(body);
  if (!parsed.success || !isPackageVersion(parsed.data.artifactVersion)) throw invalidPackage('Unsupported package format.');
  const version = parsed.data.artifactVersion;
  const format = packageFormats[version];
  if (version !== 'financial-package-text.v1') return { ...format, bytes: await officeDownload(actor, id, version) };
  const engagementId = await packageEngagement(actor, id);
  const scope = await readable(actor, engagementId);
  const pkg = await db.financialPackage.findFirstOrThrow({ where: { id, build: scope },
    select: { currency: true, build: { select: { request: true } } } });
  await comparativeSource(db, scope, actor.userId, readPackageRequest(pkg.build.request), pkg.currency);
  const artifact = await retainedText(id);
  if (!artifact) throw invalidPackage('The current persisted package artifact is unavailable.');
  await readable(actor, engagementId);
  return { ...format, bytes: Buffer.from(artifact.renderedText) };
}
