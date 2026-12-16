import { Decimal6 } from '../../platform/decimal6.js';
import { invalidPackage, type Schedules } from './package-request.js';
import { ordinal, ReviewInstant, statementHash } from './statement-json.js';
import { noteSourceHash, type readStatementSources } from './statement-sources.js';
import type { storedCash } from './cash-digest.js';

export type SourceReview = { id: string; decision: string; reason: string; actorId: string; utc: string };
type Context = {
  id: string; firmId: string; clientId: string; engagementId: string; actorId: string; periodId: string | null;
  bookId: string | null; currency: string; periodStart: string; periodEnd: string; supplementaryHash: string | null;
  createdAt: Date; batchId: string | null; sources: ReturnType<typeof readStatementSources>;
  cash: ReturnType<typeof storedCash.parse>; schedules?: Schedules | null; reviews: SourceReview[];
};
const amount = Decimal6.fromInput;
const sorted = (items?: string[]) => [...items ?? []].sort(ordinal);
const mismatch = () => invalidPackage('The presentation source rows do not match this package.');

// Per-package projection of FinancialStatementService.ComputePresentationSourceManifestHash.
// Optional segments must not change earlier identities when their source records are absent.
function project(p: Context) {
  const { schedules: s, sources, cash: { cashFlow, movements, evidence }, currency: Currency, createdAt: CreatedAt } = p;
  const scope = { ClientId: p.clientId, EngagementId: p.engagementId };
  const owner = { FinancialPackageId: p.id, ...scope };
  if (s?.cashFlowLines.some(m => m.scheduleSourceAllocations?.length) ||
      cashFlow.length !== (s?.cashFlowLines.length ?? 0) || movements.length !== (p.batchId ? cashFlow.length : 0) ||
      (!p.batchId && p.reviews.length) || evidence.effectIds.length !== (s?.fxCashEffects?.length ?? 0) ||
      !!evidence.assessmentId !== !!s?.fxCashAssessment || !!evidence.effectDigest !== !!s?.fxCashAssessment) throw mismatch();
  const ordered = cashFlow.map((line, i) => {
    const input = s!.cashFlowLines[i]!;
    const links = movements[i]?.links ?? [];
    if (links.length !== sources.allocations[i]?.length || input.section !== line.section ||
        input.description !== line.description || input.amount !== line.amount || input.isNonCash !== line.isNonCash ||
        input.activityCode.toUpperCase() !== line.activityCode || (input.calculationRole ?? null) !== line.calculationRole)
      throw mismatch();
    return { line, input, links, i };
  }).sort((a, b) => ordinal(a.line.id, b.line.id));
  const assessment = s?.fxCashAssessment;
  return {
    Packages: [{ Id: p.id, ...scope, PeriodId: p.periodId, BookId: p.bookId, Currency, PeriodStart: p.periodStart,
      PeriodEnd: p.periodEnd, SupplementaryHash: p.supplementaryHash, CashBeginning: s ? amount(s.cashBeginning) : null,
      CashEnding: s ? amount(s.cashEnding) : null, CashAccountCodes: sorted(s?.cashAccountCodes),
      OpeningEvidence: sorted(s?.openingCashEvidenceReferences), ClosingEvidence: sorted(s?.closingCashEvidenceReferences) }],
    Cash: ordered.map(({ line, input }) => ({ Id: line.id, ...owner, Currency, Section: line.section,
      Description: line.description, Amount: amount(line.amount), IsNonCash: line.isNonCash, MovementDate: input.movementDate,
      ActivityCode: line.activityCode, ClassificationRationale: input.classificationRationale, Sources: sorted(input.sourceReferences) })),
    CashAllocations: ordered.flatMap(({ line, links, i }) => links.map((l, j) => ({
      Id: sources.allocations[i]![j]!, ...owner, CashFlowLineId: line.id, GeneralLedgerLineId: l.generalLedgerLineId,
      GeneralLedgerTransactionId: l.transactionId, SourceImportBatchId: p.batchId, SourceLineHash: l.sourceLineHash,
      SignedAmount: amount(l.signedAmount), Currency, CreatedByUserId: p.actorId, CreatedAt }))
      .sort((a, b) => ordinal(a.GeneralLedgerLineId, b.GeneralLedgerLineId) || ordinal(a.Id, b.Id))),
    Fx: (s?.fxCashEffects ?? []).map((f, i) => ({ Id: evidence.effectIds[i]!, ...owner, Currency,
      CurrencyPair: f.currencyPair.toUpperCase(), Amount: amount(f.amount), EvidenceReference: f.evidenceReference }))
      .sort((a, b) => ordinal(a.Id, b.Id)),
    Equity: (s?.equityLines ?? []).map((e, i) => ({ Id: sources.equity[i]!, ...owner, Currency,
      LineCode: e.lineCode.toUpperCase(), Description: e.description, OpeningAmount: amount(e.openingAmount),
      ProfitOrLossAmount: amount(e.profitOrLossAmount), OciAmount: amount(e.ociAmount),
      CapitalMovementAmount: amount(e.capitalMovementAmount), DividendsAmount: amount(e.dividendsAmount),
      ClosingAmount: amount(e.closingAmount), EvidenceReference: e.evidenceReference })).sort((a, b) => ordinal(a.Id, b.Id)),
    Roles: ordered.map(({ line }) => ({ Id: line.id, Role: line.calculationRole })),
    EquityTransfers: (s?.equityTransfers ?? []).map((t, i) => ({ Id: sources.transfers[i]!, ...owner,
        TransferReference: t.transferReference.toUpperCase(), SourceLineCode: t.sourceLineCode.toUpperCase(),
        DestinationLineCode: t.destinationLineCode.toUpperCase(), Amount: amount(t.amount), Currency,
        EvidenceReference: t.evidenceReference, CreatedAt })).sort((a, b) => ordinal(a.TransferReference, b.TransferReference)),
    CashSourceReviews: [...p.reviews].sort((a, b) => ordinal(a.utc, b.utc) || ordinal(a.id, b.id)).map(r => ({
        Id: r.id, ...owner, Decision: r.decision, Reason: r.reason, SourceImportBatchId: p.batchId,
        ReviewedByUserId: r.actorId, ReviewedAt: new ReviewInstant(r.utc) })),
    FxAssessments: assessment ? [{ Id: evidence.assessmentId, FirmId: p.firmId, ...scope, FinancialPackageId: p.id,
        State: assessment.state, EvidenceReference: assessment.evidenceReference, Rationale: assessment.rationale,
        EffectDigest: evidence.effectDigest, AssessedByUserId: p.actorId, AssessedAt: CreatedAt }] : [],
  };
}

export function statementManifest(p: Context, prior?: Context) {
  if (p.schedules?.comparative?.packageId !== prior?.id ||
      prior && (p.firmId !== prior.firmId || p.clientId !== prior.clientId || p.currency !== prior.currency ||
        prior.periodEnd >= p.periodStart)) throw mismatch();
  const packages = prior ? [p, prior].sort((a, b) => ordinal(a.id, b.id)) : [p];
  const rows = packages.map(project);
  let hash = statementHash({ Version: 'auditsphere.statement-source-manifest.v3',
    NoteHash: prior ? noteSourceHash(packages) : p.sources.noteHash,
    Packages: rows.flatMap(r => r.Packages), Cash: rows.flatMap(r => r.Cash),
    CashAllocations: rows.flatMap(r => r.CashAllocations), Fx: rows.flatMap(r => r.Fx), Equity: rows.flatMap(r => r.Equity) });
  const Roles = rows.flatMap(r => r.Roles);
  if (Roles.some(r => r.Role))
    hash = statementHash({ Version: 'auditsphere.statement-source-manifest.v4.calculation-role', Base: hash, Roles });
  const EquityTransfers = rows.flatMap(r => r.EquityTransfers);
  if (EquityTransfers.length)
    hash = statementHash({ Version: 'auditsphere.statement-source-manifest.v4.equity-transfers', Base: hash, EquityTransfers });
  const CashSourceReviews = rows.flatMap(r => r.CashSourceReviews);
  if (CashSourceReviews.length)
    hash = statementHash({ Version: 'auditsphere.statement-source-manifest.v3.reviewed', Base: hash, CashSourceReviews });
  const FxAssessments = rows.flatMap(r => r.FxAssessments);
  if (FxAssessments.length)
    hash = statementHash({ Version: 'auditsphere.statement-source-manifest.v5.fx-assessment', Base: hash, FxAssessments });
  return hash;
}
