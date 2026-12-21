import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import {
  WORKPROGRAM_PROCEDURES,
  matchesWorkprogramCopy,
  type WorkprogramApplicability,
  type WorkprogramDuePhase,
  type WorkprogramProcedureStatus,
} from './workprogram-catalog.js';

type Client = PrismaClient | Prisma.TransactionClient;

export interface WorkprogramScope { readonly firmId: string; readonly clientId: string; readonly engagementId: string }

/**
 * Revision 2.3 completion gates, in lifecycle order. Each gate names the due phases whose
 * applicable procedures must reach the named status before the lifecycle may pass it.
 */
export const WORKPROGRAM_GATES = {
  /** Planning approval: the nine planning procedures independently reviewed before fieldwork starts. */
  PLANNING_APPROVAL: { phases: ['PLANNING_APPROVAL'], requires: 'REVIEWED' },
  /** Fieldwork exit: planning and fieldwork procedures submitted against current versions. */
  FIELDWORK_SUBMISSION: { phases: ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION'], requires: 'SUBMITTED' },
  /** Manager review exit: planning and fieldwork procedures independently reviewed. */
  MANAGER_REVIEW: { phases: ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION'], requires: 'REVIEWED' },
  /** Report signing: review and completion procedures reviewed as well. */
  REPORT_SIGNING: { phases: ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'PRE_SIGNING_REVIEW'], requires: 'REVIEWED' },
  /** Final release: every adopted procedure reviewed or excluded with a reviewed reason. */
  FINAL_RELEASE: {
    phases: ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'PRE_SIGNING_REVIEW', 'POST_SIGNING_BEFORE_RELEASE'],
    requires: 'REVIEWED',
  },
} as const satisfies Record<string, { phases: readonly WorkprogramDuePhase[]; requires: 'SUBMITTED' | 'REVIEWED' }>;

export type WorkprogramGate = keyof typeof WORKPROGRAM_GATES;

export interface WorkprogramProcedureState {
  readonly code: string;
  readonly duePhase: WorkprogramDuePhase;
  readonly applicability: WorkprogramApplicability;
  readonly status: WorkprogramProcedureStatus;
  readonly revision: number;
  readonly isAdHoc: boolean;
}

export interface PlanWorkprogram {
  catalogCode: string;
  catalogVersion: number;
  catalogSha256: string;
  adoptionVersion: number;
  total: number;
  libraries: { versionId: string; digest: string; procedures: number }[];
}

export interface WorkprogramReadiness {
  readonly planProgram: PlanWorkprogram | null;
  readonly catalogueMismatch?: true;
  readonly adoption: { readonly id: string; readonly version: number; readonly catalogCode: string; readonly catalogVersion: number } | null;
  readonly procedures: readonly WorkprogramProcedureState[];
  /** SHA-256 over every procedure's code, latest revision, applicability and status. */
  readonly stateDigest: string;
}

export interface GateResult {
  readonly catalogueMismatch?: true;
  readonly ready: boolean;
  readonly applicableCount: number;
  readonly satisfiedCount: number;
  /** Procedure codes that still block the gate, in catalogue order. */
  readonly outstanding: readonly string[];
  /** Canonical catalogue procedures that the adoption does not contain. */
  readonly missingFromAdoption: readonly string[];
}

const satisfies = (status: WorkprogramProcedureStatus, requires: 'SUBMITTED' | 'REVIEWED') =>
  requires === 'REVIEWED' ? status === 'REVIEWED' : status === 'SUBMITTED' || status === 'REVIEWED';

/** Pure gate evaluation over the latest procedure states. */
export function evaluateWorkprogramGate(readiness: Pick<WorkprogramReadiness, 'adoption' | 'procedures' | 'catalogueMismatch'>, gate: WorkprogramGate): GateResult {
  const { phases, requires } = WORKPROGRAM_GATES[gate];
  const inScope = readiness.procedures.filter((p) => (phases as readonly string[]).includes(p.duePhase));
  const applicable = inScope.filter((p) => p.applicability === 'APPLICABLE');
  const outstanding = applicable.filter((p) => !satisfies(p.status, requires)).map((p) => p.code);
  const adopted = new Map(readiness.procedures.filter(p => !p.isAdHoc).map(p => [p.code, p.duePhase]));
  const missingFromAdoption = WORKPROGRAM_PROCEDURES
    .filter((p) => (phases as readonly string[]).includes(p.duePhase) && adopted.get(p.code) !== p.duePhase)
    .map((p) => p.code);
  return {
    ...(readiness.catalogueMismatch ? { catalogueMismatch: true } : {}),
    ready: !readiness.catalogueMismatch && readiness.adoption !== null && outstanding.length === 0 && missingFromAdoption.length === 0,
    applicableCount: applicable.length,
    satisfiedCount: applicable.length - outstanding.length,
    outstanding,
    missingFromAdoption,
  };
}

/**
 * Unlike execution status, these inputs define what was approved. Preserve revisions
 * even when an exclusion is reversed or a risk is detached and linked again.
 */
export async function procedurePlanDigest(client: Client, scope: WorkprogramScope) {
  const [adoption, retained, tailoring] = await Promise.all([
    client.auditWorkprogramAdoption.findFirst({
      where: scope, orderBy: { version: 'desc' },
      select: { id: true, catalogSha256: true, procedures: {
        orderBy: { id: 'asc' }, select: { id: true, procedureCode: true, duePhase: true,
          riskLinks: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true, riskId: true } },
          events: {
            where: { eventKind: 'SET_APPLICABILITY' }, orderBy: { revision: 'desc' }, take: 1,
            select: { revision: true, applicability: true },
          } },
      } },
    }),
    client.retainedAuditProcedure.findMany({
      where: scope, orderBy: { id: 'asc' },
      select: { id: true, definition: { select: { definitionRevision: true, applicabilityStatus: true, policyGeneration: true } },
        procedureRiskLinks: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true, riskId: true } } },
    }),
    client.auditProcedureTailoring.groupBy({ by: ['procedureId'], where: scope,
      orderBy: { procedureId: 'asc' }, _max: { definitionRevision: true } }),
  ]);
  // Explicit tuples avoid depending on ORM object-key order. No paper content or staff details.
  const inputs = ['procedure-plan.v1', adoption?.id, adoption?.catalogSha256,
    adoption?.procedures.map(p => [p.id, p.procedureCode, p.duePhase, p.events[0]?.revision, p.events[0]?.applicability,
      ...(p.riskLinks[0] ? [p.riskLinks[0].revision.toString(), p.riskLinks[0].riskId] : [])]),
    retained.map(p => [p.id, p.definition?.definitionRevision, p.definition?.applicabilityStatus,
      p.definition?.policyGeneration.toString(), p.procedureRiskLinks[0]?.revision.toString(), p.procedureRiskLinks[0]?.riskId]),
    tailoring.map(t => [t.procedureId, t._max.definitionRevision])];
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}

/** Keep membership stable through ordinary reviews and later completion work. */
export function fieldworkMembershipDigest(adoptionId: string, procedures: readonly WorkprogramProcedureState[]) {
  const phases: readonly WorkprogramDuePhase[] = WORKPROGRAM_GATES.FIELDWORK_SUBMISSION.phases;
  const members = procedures.filter(p => phases.includes(p.duePhase) && p.applicability === 'APPLICABLE')
    .map(p => p.code).sort();
  return createHash('sha256').update(JSON.stringify(['fieldwork.membership.v1', adoptionId, members])).digest('hex');
}

export function workprogramStateDigest(procedures: readonly WorkprogramProcedureState[]): string {
  return createHash('sha256')
    .update(JSON.stringify(procedures.map((p) => [p.code, p.revision, p.applicability, p.status])))
    .digest('hex');
}

/**
 * Reads the engagement's latest adoption and each procedure's latest event. Status is taken
 * from authoritative procedure events only; nothing supplied by a caller is trusted.
 */
export async function loadWorkprogramReadiness(client: Client, scope: WorkprogramScope): Promise<WorkprogramReadiness> {
  const adoption = await client.auditWorkprogramAdoption.findFirst({
    where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, catalogCode: true, catalogVersion: true, catalogSha256: true, procedureCount: true },
  });
  if (!adoption) return { adoption: null, planProgram: null, procedures: [], stateDigest: workprogramStateDigest([]) };

  const rows = await client.auditWorkprogramProcedure.findMany({
    where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId, adoptionId: adoption.id },
    orderBy: { ordinal: 'asc' },
    select: {
      procedureCode: true, areaCode: true, title: true, ordinal: true, libraryVersionId: true, libraryDigest: true,
      duePhase: true,
      isAdHoc: true,
      events: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true, applicability: true, status: true } },
    },
  });
  const procedures = rows.map((row): WorkprogramProcedureState => {
    const latest = row.events[0];
    const applicability: WorkprogramApplicability = latest?.applicability === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'APPLICABLE';
    const status: WorkprogramProcedureStatus = applicability === 'NOT_APPLICABLE'
      ? 'NOT_APPLICABLE'
      : (latest?.status as WorkprogramProcedureStatus | undefined) ?? 'OPEN';
    return {
      code: row.procedureCode,
      duePhase: row.duePhase as WorkprogramDuePhase,
      applicability,
      status,
      revision: latest?.revision ?? 0,
      isAdHoc: row.isAdHoc,
    };
  });
  // Only immutable engagement references belong in the review. Two published
  // versions can legitimately have identical content. Keep first-use order.
  const libraries = new Map<string, PlanWorkprogram['libraries'][number]>();
  for (const row of rows) {
    if (!row.libraryVersionId || !row.libraryDigest) continue;
    const pin = libraries.get(row.libraryVersionId);
    if (pin) pin.procedures++;
    else libraries.set(row.libraryVersionId, { versionId: row.libraryVersionId, digest: row.libraryDigest, procedures: 1 });
  }
  const { id, version, catalogCode, catalogVersion } = adoption;
  const planProgram = { catalogCode, catalogVersion, catalogSha256: adoption.catalogSha256,
    adoptionVersion: version, total: rows.length, libraries: [...libraries.values()] };
  return { adoption: { id, version, catalogCode, catalogVersion }, planProgram, procedures, stateDigest: workprogramStateDigest(procedures),
    ...(matchesWorkprogramCopy(adoption, rows) ? {} : { catalogueMismatch: true }) };
}

/** Human-readable reason for an unmet gate, naming at most five blocking procedures. */
export function describeGate(gate: WorkprogramGate, result: GateResult): string {
  if (result.catalogueMismatch) return 'The copied procedures do not match the adopted catalogue. Review the adoption before continuing.';
  if (result.missingFromAdoption.length) {
    return `Adopt the current workprogram catalogue; ${result.missingFromAdoption.length} required procedures are not adopted`;
  }
  const verb = WORKPROGRAM_GATES[gate].requires === 'REVIEWED' ? 'independently reviewed' : 'submitted';
  const shown = result.outstanding.slice(0, 5).join(', ');
  const more = result.outstanding.length > 5 ? ` and ${result.outstanding.length - 5} more` : '';
  return `${result.outstanding.length} applicable procedures are not yet ${verb}: ${shown}${more}`;
}
