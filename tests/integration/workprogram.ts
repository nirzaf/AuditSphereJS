/**
 * Shared integration fixture: drives an engagement's Revision 2.3 workprogramme through the
 * real fieldwork services (adoption, preparer submission, independent review) so completion
 * gates see authoritative procedure evidence instead of counts typed into a request body.
 */

type ServerWorkprogram = {
  db: {
    auditWorkprogramProcedure: {
      findMany(args: unknown): Promise<Array<{ procedureCode: string; duePhase: string }>>;
    };
  };
  adoptAuditWorkprogram(actorId: string, engagementId: string): Promise<{ adoptionId: string; catalogCode: string; catalogVersion: number }>;
  setProcedureApplicability(actorId: string, engagementId: string, code: string, input: unknown): Promise<unknown>;
  submitProcedureWork(actorId: string, engagementId: string, code: string, input: unknown): Promise<unknown>;
  reviewProcedureWork(actorId: string, engagementId: string, code: string, input: unknown): Promise<unknown>;
};

const PHASES = ['PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'PRE_SIGNING_REVIEW', 'POST_SIGNING_BEFORE_RELEASE'] as const;
export type WorkprogramPhase = (typeof PHASES)[number];

export interface WorkprogramFixtureOptions {
  readonly engagementId: string;
  /** Staff member who submits procedure work (PREPARER, REVIEWER or APPROVER). */
  readonly preparerId: string;
  /** Independent REVIEWER or APPROVER who adopts the catalogue and reviews submissions. */
  readonly reviewerId: string;
  /** Last due phase to complete; every applicable procedure up to it is driven. */
  readonly through: WorkprogramPhase;
  /** submit: stop at SUBMITTED; review: review procedures already submitted; both (default). */
  readonly mode?: 'submit' | 'review' | 'both';
  /** First due phase to drive (defaults to the first phase). */
  readonly from?: WorkprogramPhase;
  /** Procedure codes excluded as NOT_APPLICABLE (reviewer rationale recorded). */
  readonly notApplicable?: readonly string[];
  /** Procedure codes left untouched, for denial cases. */
  readonly skip?: readonly string[];
}

export interface WorkprogramFixtureResult {
  readonly catalogCode: string;
  readonly catalogVersion: number;
  readonly applicableCount: number;
  readonly drivenCount: number;
}

export async function driveWorkprogram(server: ServerWorkprogram, options: WorkprogramFixtureOptions): Promise<WorkprogramFixtureResult> {
  const adoption = await server.adoptAuditWorkprogram(options.reviewerId, options.engagementId);
  const procedures = await server.db.auditWorkprogramProcedure.findMany({
    where: { engagementId: options.engagementId, adoptionId: adoption.adoptionId },
    orderBy: { ordinal: 'asc' },
    select: { procedureCode: true, duePhase: true },
  });
  const first = PHASES.indexOf(options.from ?? 'PLANNING_APPROVAL');
  const last = PHASES.indexOf(options.through);
  const inScope = procedures.filter((p) => {
    const at = PHASES.indexOf(p.duePhase as WorkprogramPhase);
    return at >= first && at <= last;
  });
  const mode = options.mode ?? 'both';
  const excluded = new Set(options.notApplicable ?? []);
  const skipped = new Set(options.skip ?? []);
  let driven = 0;
  for (const proc of inScope) {
    const code = proc.procedureCode;
    if (excluded.has(code) && mode !== 'review') {
      await server.setProcedureApplicability(options.reviewerId, options.engagementId, code, {
        applicability: 'NOT_APPLICABLE',
        rationale: `${code} is outside the scope of this engagement's risk assessment`,
      });
      continue;
    }
    if (excluded.has(code) || skipped.has(code)) continue;
    if (mode !== 'review') await server.submitProcedureWork(options.preparerId, options.engagementId, code, {
      workPerformed: `Performed ${code} against the finalized trial balance`,
      evidenceReferences: [`WP-${code}`],
      conclusion: `${code} satisfactory`,
    });
    if (mode !== 'submit') {
      await server.reviewProcedureWork(options.reviewerId, options.engagementId, code, {
        decision: 'ACCEPT',
        rationale: `Reviewed ${code} evidence and conclusion`,
      });
    }
    driven += 1;
  }
  return {
    catalogCode: adoption.catalogCode,
    catalogVersion: adoption.catalogVersion,
    applicableCount: inScope.length - [...excluded].filter((c) => inScope.some((p) => p.procedureCode === c)).length,
    drivenCount: driven,
  };
}
