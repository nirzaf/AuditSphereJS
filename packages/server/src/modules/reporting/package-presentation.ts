import { readStatementSources } from './statement-sources.js';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { packageReviewContext } from './cash-review.js';
import { BUILD_PACKAGE } from './package-build.js';
import { supplementaryDigest } from './package-calculation.js';
import { invalidPackage, packageRequestHash, readPackageRequest } from './package-request.js';
import { primaryStatements } from './primary-statements.js';
import { cashStatement } from './statement-cash.js';
import { equityStatement } from './statement-equity.js';
import { layoutHash, layoutLines } from './statement-layout.js';

const selection = z.strictObject({ layoutVersionId: z.uuid().toLowerCase().optional() });
const balancesSchema = z.array(z.object({ destinationCode: z.string().min(1), statementSection: z.string().min(1),
  currency: z.string(), amount: z.string() })).min(1).max(20000);
const validations = z.array(z.object({ code: z.string(), passed: z.boolean(), detail: z.string() }));
const stale = () => new UiError(409, 'revision.stale', 'Reload the statement package and review its source evidence.');

export async function packagePresentation(actor: StaffSessionActor, id: string, query: unknown) {
  const parsed = selection.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const { scope, view } = await packageReviewContext(actor, id);
  const pack = await db.financialPackage.findFirst({ where: { id, build: { ...scope,
    operation: { state: 'COMPLETED', type: BUILD_PACKAGE } } }, select: {
    statementSources: true, calculationHash: true, supplementaryHash: true, currency: true, lines: true, validations: true,
    build: { select: { request: true, requestHash: true, operation: { select: { result: true } } } } } });
  if (!pack) throw new UiError(403, 'scope.denied');
  const { calculationHash, currency, build } = pack;
  const request = readPackageRequest(build.request);
  const { framework, periodEnd, supplementaryInformation: s } = request;
  if (s?.comparative) throw invalidPackage('The comparative package requires separate source verification.');
  if (!z.object({ id: z.literal(id), calculationHash: z.literal(calculationHash) }).safeParse(build.operation.result).success ||
      packageRequestHash(request) !== build.requestHash ||
      (s ? supplementaryDigest(s, currency) : null) !== pack.supplementaryHash) throw stale();
  if (pack.statementSources !== null) readStatementSources(pack.statementSources, id, currency, s);
  const layout = await db.statementLayout.findFirst({ where: { firmId: scope.firmId, clientId: scope.clientId,
    frameworkPolicy: framework, status: 'PUBLISHED', ...(parsed.data.layoutVersionId && { id: parsed.data.layoutVersionId }) },
    orderBy: [{ versionNumber: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, layoutHash: true, lines: true, client: { select: { name: true } } } });
  if (!layout) throw new UiError(400, 'mapping.incomplete',
    'No published statement layout applies to this package. Publish a layout for this client and framework before presenting statements.');
  const lines = layoutLines.parse(layout.lines);
  const balances = balancesSchema.safeParse(pack.lines);
  if (!balances.success) throw invalidPackage('The statement requires between 1 and 20,000 mapped balances.');
  if (layoutHash(lines) !== layout.layoutHash || balances.data.some(b => b.currency !== currency)) throw stale();
  const checks = validations.parse(pack.validations);
  const lineage = checks.filter(c => c.code === 'CASH_FLOW_SOURCE_LINEAGE');
  const sourceResolved = lineage.length === 1 && lineage[0]?.passed === true && view.resolvedMovements === view.movements;
  const calculate = () => {
    const primary = primaryStatements(lines, { balances: balances.data, currency,
      notes: (s?.noteLines ?? []).map(n => ({ ...n, currency })), disclosures: s?.disclosures ?? [] });
    const equity = equityStatement({ balances: balances.data, equityLines: s?.equityLines ?? [], equityTransfers: s?.equityTransfers ?? [] });
    const cash = cashStatement({ cashBeginning: s?.cashBeginning ?? null, cashEnding: s?.cashEnding ?? null,
      cashFlowLines: (s?.cashFlowLines ?? []).map(m => ({ ...m, sourceResolved })),
      fxCashEffects: s?.fxCashEffects ?? [], fxCashAssessment: s?.fxCashAssessment ?? null,
      cashFlowSourceApproved: view.approved, packageValidations: checks });
    return { primary, equity, cash };
  };
  let result: ReturnType<typeof calculate>;
  try { result = calculate(); } catch (error) {
    if (!(error instanceof Error) || !/^[A-Z_]+$/.test(error.message)) throw error;
    throw invalidPackage('The published layout and package failed the statement check ' + error.message + '.');
  }
  const { primary, equity, cash } = result;
  const last = await packageReviewContext(actor, id);
  if (JSON.stringify(last.view) !== JSON.stringify(view)) throw stale();
  // The target does not retain all v8 source identities yet. Never pin a partial source manifest.
  return { status: 'UNAPPROVED_DRAFT', canPin: false, displayDecimals: 0,
    header: { entity: layout.client.name, framework, currency, currentPeriodEnd: periodEnd, priorPeriodEnd: null,
      reference: 'FSP-' + id.slice(0, 8).toUpperCase() + '-' + periodEnd },
    manifest: { packageId: id, calculationHash, layoutVersionId: layout.id, layoutHash: layout.layoutHash,
      comparativePackageId: null, comparativeCalculationHash: null, builderVersion: 'auditspherejs.statement-draft.v1',
      displayPolicy: 'whole units; half-even rounding of displayed amounts; negatives in brackets; zero shown as a dash',
      noteSourceManifestHash: null },
    statements: [...primary.statements, equity.statement, cash.statement], notes: primary.notes,
    checks: [...primary.checks, ...equity.checks, ...cash.checks],
    warnings: [...primary.warnings, { code: 'NOTE_CONTENT_PENDING',
      detail: 'Displayed note text and references are preparer-supplied and unreviewed. Disclosure applicability, ordered policy approval and complete source-backed schedules remain open.' },
    ...equity.warnings, ...cash.warnings] };
}
