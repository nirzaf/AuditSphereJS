// Inventory only. A route match never certifies the handler, guards, UI or persistence.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { checkMatrix, inventoryRows, literalControllerRoutes, renderedScreens, validateAreas } from './matrix-validation.ts';
import { join } from 'node:path';
const read = (path: string) => readFileSync(path, 'utf8').replaceAll('\r', '');
const normalize = (path: string) => path.replace(/\{[^/}]+\}|:[^/]+/g, '{}');
const handlers = new Map<string, string>();
const root = 'packages/server/src';
for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).sort()) {
  if (!file.endsWith('.ts') || file.includes('generated')) continue;
  const source = read(join(root, file));
  for (const route of literalControllerRoutes(source)) handlers.set(route, file.replaceAll('\\', '/'));
}
const summary = JSON.parse(read('docs/parity/source/summary.json'));
const operations = inventoryRows(read('docs/parity/source/operations.tsv'),
  ['method', 'path', 'area', 'summary'], summary.openapiOperations);
const sourceRoutes = inventoryRows(read('docs/parity/source/routes.tsv'),
  ['path', 'title', 'feature', 'component', 'guard'], summary.angularRoutes);
validateAreas(operations, summary.operationsByArea);
// Point reviewers to the focused tests. Execution results belong to the dated handoff.
const workflowMateriality = (path: string) => [
  '/api/ui/engagements/{engagementId}/workflow/tasks/{taskId}/evidence',
  '/api/ui/engagements/{engagementId}/workflow/tasks/{taskId}/evidence/receipts/{key}',
].includes(path);
const portalBranding = (path: string) => ['/api/ui/portal/branding', '/api/ui/portal/branding/{profileId}/logo'].includes(path);
const portalFinance = (path: string) => path === '/api/commercial/documents/{documentId}/download' ||
  path === '/api/ui/portal/finance' || path === '/api/ui/portal/finance/agreements/{agreementId}/receipts';
const dimensionSchema = (path: string) => path.startsWith('/api/ui/clients/{clientId}/dimension-schemas/');
const clientChart = (path: string) => /^\/api\/ui\/accounting\/clients\/\{id\}\/(charts(?:\/|$)|dimensions$)/.test(path);
const externalLedger = (path: string) => /^\/api\/ui\/engagements\/\{id\}\/general-ledger(?:\/(?:preview|import|reconcile|\{batchId\}(?:\/journal)?))?$/.test(path);
const refusedProcedureWrite = (path: string) => ['/api/ui/procedures/{id}/results', '/api/ui/procedure-results/{id}/review'].includes(path);
const paperLock = (path: string) => path === '/api/ui/engagements/{id}/locks' || path === '/api/ui/locks/{id}/release';
const reviewedPaperPath = (path: string) => ['/draft', '/draft/discard', '/submit'].some(s =>
  path === '/api/ui/audit/workpapers/{id}' + s);
const workpaperEvidence = (path: string) => reviewedPaperPath(path) || path === '/api/ui/audit/workpapers/{id}' ||
  path.startsWith('/api/ui/audit/workpapers/{id}/commands/') || path === '/api/ui/procedures/{id}/workpaper';
const periodEvidence = (path: string) => path === '/api/ui/accounting/evidence' ||
  path === '/api/ui/accounting/evidence/{kind}/{id}' || path.startsWith('/api/ui/accounting/evidence/{kind}/{id}/') ||
  path.startsWith('/api/ui/accounting/reconciliations/{id}/valuation-preparation/{kind}') ||
  path.startsWith('/api/ui/engagements/{id}/reconciliation-preparation') ||
  path === '/api/ui/accounting/reconciliations/{id}' ||
  path === '/api/ui/accounting/periods/{id}' || path === '/api/ui/accounting/periods/{id}/evidence' ||
  path === '/api/ui/accounting/clients/{id}/books' ||
  /^\/api\/ui\/accounting\/periods\/\{id\}\/evidence\/(period-references|books|trial-balances|general-ledgers|completeness|specialist-schedules|tasks|reconciliations|pbc)$/.test(path);
const ledgerProof = (path: string) => /^\/api\/ui\/(gl-sources\/\{id\}\/completeness(?:\/plan)?|gl-completeness\/\{id\}(?:\/review)?)$/.test(path);
const periodJournal = (path: string) => path.startsWith('/api/ui/datasets/{id}/adjustment-plans') ||
  path.startsWith('/api/ui/accounting/adjustment-plans') || path.startsWith('/api/ui/datasets/{id}/journal-drafts') ||
  ['/api/ui/accounting/journals', '/api/ui/accounting/journals/{id}', '/api/ui/accounting/journals/{id}/workspace', '/api/ui/accounting/journals/{id}/history/{eventId}',
    '/api/ui/accounting/journals/{id}/preview', '/api/ui/accounting/journals/{id}/actions',
    '/api/ui/accounting/journals/{id}/receipts/{requestId}', '/api/ui/accounting/journals/{id}/source-reflection'].includes(path);
const periodMapping = (path: string) => [
  '/api/ui/portal/accounting/packages/{id}', '/api/ui/portal/accounting/packages/{id}/decision',
  '/api/ui/portal/accounting/packages/{id}/decision-receipts/{requestId}',
  '/api/ui/portal/accounting/packages/{id}/compositions/{compositionId}/pdf',
  '/api/ui/accounting/packages/{id}/render',
  '/api/ui/accounting/packages/{id}/artifact', '/api/ui/accounting/packages/{id}/presentation/pins',
  '/api/ui/accounting/packages/{id}/presentation/pins/{revisionId}/candidate',
  '/api/ui/accounting/packages/{id}/presentation/pins/{revisionId}/artifacts',
  '/api/ui/accounting/packages/{id}/presentation/pins/{revisionId}/content-review',
  '/api/ui/accounting/packages/{id}/presentation/pins/{revisionId}', '/api/ui/accounting/packages/{id}/presentation', '/api/ui/accounting/packages/builds', '/api/ui/accounting/packages/{id}',
  '/api/ui/engagements/{id}/financial-package-builds/{operationId}', '/api/ui/engagements/{id}/financial-package-inputs',
  '/api/ui/engagements/{id}/specialist-preparation/source-lines'].includes(path) || path.startsWith('/api/ui/accounting/clients/{clientId}/statement-layouts') ||
  /^\/api\/ui\/accounting\/mappings\/\{id\}\/(?:approve|approval|editor|draft|draft-preview|draft-receipts\/\{requestId\})$/.test(path) ||
  ['/api/ui/accounting/mappings', '/api/ui/accounting/mappings/{id}', '/api/ui/datasets/{id}/mapping-memory', '/api/ui/datasets/{id}/draft-mapping'].includes(path);
const accountingProfile = (path: string) => ['/api/ui/accounting/clients', '/api/ui/accounting/clients/{id}',
  '/api/ui/accounting/clients/{id}/profile'].includes(path);
const nativeTaskTime = (path: string) => [
  '/api/ui/practice/time', '/api/ui/practice/time/tasks', '/api/ui/practice/time/entries', '/api/ui/practice/time/entries/{id}/submit',
  '/api/ui/practice/time/entries/{id}/return', '/api/ui/practice/time/entries/{id}/approve',
  '/api/ui/practice/time/entries/{id}/changes', '/api/ui/practice/time/entries/{id}/changes/requests/{requestId}',
].includes(path);

const maintenance = '/api/ui/accounting/period-maintenance';
const maintenanceReads = new Set([maintenance, maintenance + '/clients/{id}', maintenance + '/clients/{clientId}/context',
  maintenance + '/clients/{clientId}/receipts/{requestId}']);
const maintenanceWrites = new Set([maintenance + '/clients/{clientId}/preview', maintenance + '/clients/{clientId}/actions']);
const maintenanceState = maintenance + '/clients/{clientId}/state';

const installationSetup = new Set(['GET /api/setup/session', 'POST /api/setup/bootstrap']);
const installationTest = 'Review apps/api/tests/m365-installation-bootstrap.integration.ts';
const installationEvidence = 'Partial: synthetic identity and local initial setup - docs/evidence/UI/initial-setup-2026-12-20.md';
const releaseCandidate = new Set([
  'POST /api/ui/engagements/{id}/completion/release-candidate',
  'GET /api/ui/releases/{id}',
  'POST /api/ui/releases/{id}/checkpoint',
  'POST /api/ui/releases/{id}/issue',
  'GET /api/deliverable-bundles/{bundleId}/download',
]);
const archiveRelease = new Set([
  'GET /api/ui/engagements/{id}/archive',
  'POST /api/ui/records/archives',
  'GET /api/ui/records/archives/{id}',
  'POST /api/ui/records/archives/{id}/build',
  'GET /api/ui/records/archives/{id}/commercial-bundles',
  'GET /api/ui/records/archives/{id}/export',
  'POST /api/ui/records/archives/{id}/review',
]);
const archiveCopy = new Set([
  'POST /api/ui/records/archive-copies',
  'GET /api/ui/records/archive-copies/{operationId}/evidence',
  'GET /api/ui/records/archive-copies/{operationId}/verification-plan',
  'POST /api/ui/records/archive-copy-targets',
]);

function suite(path: string, method?: string) {
  if (releaseCandidate.has(method + ' ' + path)) return 'audit-completion-releases-bundles';
  if (archiveRelease.has(method + ' ' + path)) return 'audit-release-archive';
  if (archiveCopy.has(method + ' ' + path)) return 'admin-m365-pbc-records-copies';
  if (path.startsWith('/api/ui/administration/microsoft365/workspaces/')) return 'm365-workspace-provisioning';
  if (path.startsWith('/api/ui/engagements/{id}/analytical-preparation')) return 'fee-payments';
  if (path === '/api/ui/engagements/{id}/audit-plan/findings' || path === '/api/ui/findings/{id}' ||
      path.startsWith('/api/ui/findings/{findingId}/commands/')) return 'fee-payments';
  if (path === '/api/ui/findings/{id}/response' || path === '/api/ui/findings/{id}/management-letter-designation') return 'fee-payments';
  if (path === '/api/ui/engagements/{id}/audit-plan/populations' || path === '/api/ui/audit/populations/{id}') return 'fee-payments';
  if (['/api/ui/engagements/{id}/confirmations', '/api/ui/engagements/{id}/confirmations/{caseId}', '/api/ui/engagements/{id}/confirmations/batch', '/api/ui/engagements/{id}/confirmations/{caseId}/actions'].includes(path)) return 'fee-payments';
  if (path === '/api/ui/engagements/{id}/fieldwork/physical' || path === '/api/ui/physical-items/{id}/move') return 'fee-payments';
  if (path === '/api/ui/practice/forecasts') return 'fee-payments';
  if (path.startsWith('/api/ui/engagements/{id}/completion/opening-balances')) return 'fee-payments';
  if (path.startsWith('/api/ui/engagements/{id}/completion/going-concern-assessments/')) return 'fee-payments';
  if (path.startsWith('/api/ui/engagements/{id}/completion/variance-investigations/')) return 'fee-payments';
  if (path==='/api/ui/review-notes' || path==='/api/ui/review-notes/{id}/events') return 'fee-payments';
  if (path==='/api/ui/physical-items/{id}/link') return 'fee-payments';
  if (path === '/api/ui/procedures/{id}/review' || path === '/api/ui/work/reviews') return 'fee-payments';
  if (path === '/api/ui/procedures/{id}/applicability') return 'fee-payments';
  if (path === '/api/ui/engagements/{id}/fieldwork/investigations') return 'fee-payments';
  if (path === '/api/ui/engagements/{id}/audit-plan/risks' || ['/band','/owner','/partner-review'].some(s => path === '/api/ui/risks/{riskId}' + s)) return 'fee-payments';
  if (['/api/ui/engagements/{id}/audit-plan/materiality/calculate','/api/ui/materiality/{assessmentId}/rounding'].includes(path)) return 'period-intake';
  if (path === '/api/ui/confirmations/{caseId}/criticality') return 'fee-payments';
  if (path === '/api/ui/procedures/{id}/risk') return 'period-intake';
  if (path.startsWith('/api/ui/reviews/')) return 'fee-payments';
  if (['/api/ui/engagements/{id}/pbc','/api/ui/pbc-requests/{id}/more-files','/api/ui/portal/requests/{id}',
    '/api/ui/portal/requests/{id}/history','/api/ui/portal/requests/{id}/reply','/api/ui/portal/requests/{id}/reply-receipts/{requestId}'].includes(path)) return 'fee-payments';
  if (['/api/ui/portal/requests/{id}/uploads','/api/ui/portal/requests/{id}/uploads/{uploadId}/resume',
    '/api/pbc/uploads/{uploadId}/chunks/{chunkIndex}','/api/pbc/uploads/{uploadId}/download',
    '/api/ui/pbc-uploads/{id}/complete'].includes(path)) return 'fee-payments';
  if (path === '/api/ui/accounting/packages/{id}/presentation/export') return 'period-intake';
  if (path === '/api/ui/accounting/journals/{id}/instructions') return 'period-intake';
  if (['/api/ui/portal/requests/{id}/delegations','/api/ui/portal/requests/{id}/delegations/{delegationId}/revoke'].includes(path)) return 'fee-payments';
  if (path === '/api/ui/pbc-requests/{id}/state') return 'fee-payments';
  if (path.startsWith('/api/ui/engagements/{engagementId}/workflow/tasks/{taskId}/applicability')) return 'fee-payments';
  if ((method === 'GET' && maintenanceReads.has(path)) || (method === 'POST' && maintenanceWrites.has(path)))
    return 'accounting-maintenance-successors';
  if (method === 'GET' && path === maintenanceState) return 'period-intake';
  if (path === '/api/ui/accounting/journals/{id}/post') return 'period-intake';
  if (['/api/ui/accounting/differences','/api/ui/engagements/{id}/fieldwork/aggregate','/api/ui/area-assessments/{id}/review'].includes(path)) return 'fee-payments';
  if (path === '/api/ui/engagements/{id}/fieldwork/areas/{areaCode}/summary') return 'fee-payments';
  if (['/api/ui/engagements/{id}/fieldwork/sampling','/api/ui/engagements/{id}/fieldwork/sampling/preview','/api/ui/selections/{id}/sample-set'].includes(path)) return 'fee-payments';
  if (path === '/api/ui/selections/{id}/review') return 'fee-payments';
  if (['/api/ui/selection-items/{id}/tests','/api/ui/item-tests/{id}/review'].includes(path)) return 'fee-payments';
  if (['/api/deliverables/{deliverableId}/download','/api/ui/deliverable-comments/{id}/resolve','/api/ui/deliverables/{id}/share','/api/ui/engagements/{id}/completion/reports','/api/ui/portal/documents','/api/ui/portal/documents/{id}/acknowledge','/api/ui/portal/documents/{id}/comment','/api/ui/portal/documents/{id}/comment-receipts/{requestId}'].includes(path)) return 'fee-payments';
  if (['/api/ui/portal/documents/{id}/signed-representation','/api/ui/representation-scans/{id}/verify','/api/representation-scans/{scanId}/download'].includes(path)) return 'fee-payments';
  if (path === '/api/ui/selection-items/{id}/cut-off-test') return 'fee-payments';
  if (path.startsWith('/api/ui/engagements/{id}/confirmations/bank-sources')) return 'fee-payments';
  if (path === '/api/ui/practice/reminder-rules/{ruleId}/executions') return 'fee-payments';
  if (path.startsWith('/api/ui/audit/library')) return 'fee-payments';
  if (path.startsWith('/api/ui/engagements/{id}/fieldwork/bank-reconciliations')) return 'fee-payments';
  if (path.startsWith('/api/ui/procedures/{id}/commands/')) return 'fee-payments';
  if (path.startsWith('/api/ui/engagements/{id}/completion/subsequent-events')) return 'fee-payments';
  if (['/api/ui/portfolio', '/api/ui/portfolio/workspace'].includes(path)) return 'portfolio';
  if (nativeTaskTime(path)) return 'workflow-tasks';
  const scope = '/api/ui/consolidation/scopes/{scopeId}';
  if (/^\/api\/ui\/consolidation\/(advanced|schedules|executions)\//.test(path)) return 'advanced-consolidation';
  if (path.startsWith(scope + '/deliverables/')) return 'intercompany';
  if (path === scope + '/run' || path === '/api/ui/consolidation/runs/{id}/approve') return 'intercompany';
  if (path === scope + '/journals' || path === '/api/ui/consolidation/scopes/{id}/approve' ||
      /^\/api\/ui\/consolidation\/journals\/\{id\}\/(approve|return|resubmit)$/.test(path)) return 'intercompany';
  if (path === scope + '/intercompany-matches' || path === '/api/ui/consolidation/intercompany-matches/{matchId}/approve') return 'intercompany';
  if (path === scope + '/components') return 'period-intake';
  if (path === scope + '/external-components' || path === '/api/ui/consolidation/components/{id}/approve') return 'consolidation';
  const packs = scope + '/external-packs';
  if (['', '/{packId}', '/{packId}/reconcile', '/{packId}/return', '/{packId}/approve'].some(s => path === packs + s)) return 'consolidation';
  if (path === scope + '/ownership-interests' || (method === 'GET' && [scope, scope + '/deliverables',
    scope + '/intercompany-match-options', scope + '/intercompany-matches'].includes(path))) return 'consolidation';
  if (['/api/ui/consolidation', '/api/ui/consolidation/groups', '/api/ui/consolidation/groups/{groupId}/members',
    '/api/ui/consolidation/groups/{groupId}/scope-options', '/api/ui/consolidation/scopes'].includes(path)) return 'consolidation';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/counterparties')) return 'client-acceptance';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/purchase-credit-note') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/sales-credit-note-') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/sales-invoices/{invoiceId}/credit-notes')) return 'client-acceptance';
  if (/^\/api\/ui\/accounting\/clients\/\{clientId\}\/native-(?:tb|gl)-sources\//.test(path)) return 'client-acceptance';
  if (path === '/api/ui/accounting/clients/{id}/periods/{periodId}/readiness') return 'client-acceptance';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/manual-settlement')) return 'client-acceptance';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/open-item-allocation')) return 'client-acceptance';
  if (path === '/api/ui/accounting/clients/{clientId}/open-item-balances' ||
      path === '/api/ui/accounting/clients/{clientId}/open-item-control-reconciliation') return 'client-acceptance';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/account-roles')) return 'client-acceptance';
  if (path === '/api/ui/accounting/clients/{clientId}/sales-invoices/{invoiceId}/lifecycle' ||
      path === '/api/ui/accounting/clients/{clientId}/purchase-invoices') return 'client-acceptance';
  if (/^\/api\/ui\/accounting\/clients\/\{clientId\}\/(?:sales|purchase)-invoice(?:s\/\{invoiceId\}\/(?:preview|submit)|-submissions\/\{submissionId\}\/preview|-reviews|-requests\/\{commandId\})$/u.test(path)) return 'client-acceptance';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/sales-invoice-draft') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/purchase-invoice-drafts')) return 'client-acceptance';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/operational-opening-balances')) return 'client-acceptance';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/operational-journals') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/operational-posting-receipts/') ||
      path === '/api/ui/accounting/clients/{clientId}/operational-ledger') return 'client-acceptance';
  if (path === '/api/ui/accounting/task-owners') return 'period-intake';
  if (accountingProfile(path) || path.startsWith('/api/ui/accounting/remeasurement')) return 'period-intake';
  if (path.startsWith('/api/ui/accounting/currency-configuration')) return 'currency-configuration';
  if (path === '/api/ui/engagements/{id}/journal-risk/analyze') return 'period-intake';
  if (path === '/api/ui/engagements/{id}/journal-risk/flags') return 'period-intake';
  if (['/api/ui/engagements/{id}/statements', '/api/ui/engagements/{id}/statements/export'].includes(path)) return 'period-intake';
  if (['contexts','workspace','split','contributions'].some(kind => path === '/api/ui/engagements/{id}/statements/' + kind)) return 'period-intake';
  if (path === '/api/ui/accounting/journals/{id}/workspace/instructions') return 'period-intake';
  if (path.startsWith('/api/ui/accounting/journals/{id}/management')) return 'period-intake';
  if (periodJournal(path) || periodMapping(path) || ledgerProof(path)) return 'period-intake';
  if (periodEvidence(path) || paperLock(path) || workpaperEvidence(path) || refusedProcedureWrite(path)) return 'period-intake';
  if (externalLedger(path) || path === '/api/ui/gl-sources/{id}/acceptance') return 'period-intake';
  if (clientChart(path) || dimensionSchema(path)) return 'period-intake';
  if (path === '/api/ui/engagements/{engagementId}/task-plan/pbc-drafts' ||
      path === '/api/ui/engagements/{engagementId}/task-plan/pbc-pack/preview') return 'fee-payments';
  if (path === '/api/ui/portal') return 'period-intake';
  if (path === '/api/ui/portal/accounting/journals' || path.startsWith('/api/ui/portal/accounting/journals/')) return 'period-intake';
  if (portalFinance(path)) return 'fee-payments';
  if (path==='/api/ui/portal/activity' || path==='/api/ui/portal/first-sign-in') return 'fee-payments';
  if (['/api/ui/engagements/{engagementId}/task-plan/templates', '/api/ui/engagements/{engagementId}/task-plan/preview',
    '/api/ui/engagements/{engagementId}/task-plan/execute', '/api/ui/engagements/{engagementId}/task-plan/receipts/{idempotencyKey}'].includes(path)) return 'workflow-templates';
  if (path === '/api/ui/materiality/{assessmentId}/approve') return 'period-intake';
  if (path === '/api/ui/work/tasks') return 'workflow-tasks';
  if (workflowMateriality(path)) return 'workflow-templates';
  if (path === '/api/ui/engagements/{engagementId}/workflow-evidence-sources') return 'workflow-tasks';
  if (path === '/api/ui/datasets/{id}/currency-review') return 'currency-configuration';
  if (['/api/ui/datasets/{id}/source', '/api/ui/datasets/{id}/source/export', '/api/ui/datasets/{id}/source/acceptance'].includes(path)) return 'period-intake';
  if (path.startsWith('/api/ui/engagements/{id}/tb-intake') || path === '/api/ui/accounting/clients/{id}/periods') return 'period-intake';
  if (path.startsWith('/api/ui/clients/{id}/offboarding-')) return 'client-archive';
  if (path === '/api/ui/engagements/{id}/workflow') return 'fee-payments';
  if (path === '/api/ui/engagements/{id}/lifecycle' || path === '/api/ui/engagements/{id}/communications' || path === '/api/ui/engagements/{id}/activity') return 'fee-payments';
  if (['/api/ui/portfolio/client-progress', '/api/ui/portfolio/client-progress/{id}/engagements'].includes(path)) return 'engagement-creation';
  if (['/api/ui/engagements/{id}/progress', '/api/ui/clients/{id}/progress', '/api/ui/portfolio/progress'].includes(path)) return 'engagement-creation';
  if (path === '/api/ui/engagements/{id}/onboarding-readiness' || path.startsWith('/api/ui/engagements/{id}/activat') ||
      ['/api/ui/fee-agreements/{id}/advance-payment', '/api/ui/fee-agreements/{id}/engagement'].includes(path)) return 'fee-payments';
  if (path.startsWith('/api/ui/clients/{id}/engagement-creation')) return 'engagement-creation';
  if (['/api/ui/proposals/{id}/sent', '/api/ui/proposals/{id}/response'].includes(path)) return 'proposal-dispatch';
  if (['/api/ui/finance/allocations/{id}/reversals', '/api/ui/finance/allocation-reversals/{id}/review',
    '/api/ui/finance/receipts/{id}/allocations'].includes(path)) return 'billing-fee-invoices';
  if (path.startsWith('/api/ui/acceptance/scoring/')) return 'acceptance-scoring';
  if (path.startsWith('/api/ui/clients/{id}/acceptance')) return 'client-acceptance';
  if (path.startsWith('/api/ui/clients/{id}/assessment')) return 'client-assessment';
  if (path.includes('/unlisted-service-requests')) return 'unlisted-service-requests';
  if (['/api/ui/leads/{id}', '/api/ui/leads/{id}/opportunities'].includes(path)) return 'opportunities';
}
// A dated scenario is narrower than a full endpoint contract. Avoid turning presence into a pass.
function evidence(path: string, method: string) {
  if (installationSetup.has(method + ' ' + path)) return installationEvidence;
  if (releaseCandidate.has(method + ' ' + path)) return 'Partial: local release workflow - docs/evidence/UI/release-checkpoint-2026-12-20.md';
  if (archiveRelease.has(method + ' ' + path)) return 'Partial: local review and export - docs/evidence/UI/archive-copy-2026-12-20.md';
  if (archiveCopy.has(method + ' ' + path)) return 'Partial: local copy controls, live provider pending - docs/evidence/UI/archive-copy-2026-12-20.md';
  if (path === '/api/ui/administration/project-progress' && method === 'GET')
    return 'Partial: protected JS ledger cards, not accounting-module or audit-phase parity - docs/evidence/C02/project-progress-publication.md';
  if (['/', '/auth/landing', '/auth/sign-out'].includes(path))
    return 'Partial: same-origin staff navigation and exact-session sign-out; no portal routing - docs/evidence/C02/staff-entry-and-sign-out-2026-12-17.md';
  if (path.startsWith('/api/ui/engagements/{id}/analytical-preparation'))
    return 'Partial: manual draft and retained receipts - docs/evidence/C14/analytical-preparation-2026-12-16.md';
  if (path.startsWith('/api/ui/administration/microsoft365/workspaces/'))
    return 'Partial: synthetic provider only - docs/evidence/C03/workspace-targets-2026-12-16.md';
  if (path === '/api/ui/engagements/{id}/audit-plan/findings' || path === '/api/ui/findings/{id}' ||
      path.startsWith('/api/ui/findings/{findingId}/commands/'))
    return 'Partial: manual activated FSA findings, reviewed response and letter designation metadata only - docs/evidence/C17/native-manual-findings-2026-12-17.md';
  if (path === '/api/ui/findings/{id}/response' || path === '/api/ui/findings/{id}/management-letter-designation')
    return 'Partial: reviewed response and recommendation metadata only - docs/evidence/C17/reviewed-finding-transport-2026-12-17.md';
  if (path === '/api/ui/engagements/{id}/audit-plan/populations' || path === '/api/ui/audit/populations/{id}')
    return 'Partial: declared pending populations only; no verified source, sample or approval - docs/evidence/C17/native-manual-findings-2026-12-17.md';
  if (['/api/ui/engagements/{id}/confirmations', '/api/ui/engagements/{id}/confirmations/{caseId}', '/api/ui/engagements/{id}/confirmations/batch', '/api/ui/engagements/{id}/confirmations/{caseId}/actions'].includes(path))
    return 'Partial: manually declared nonbank cases, independent approval and criticality only, never dispatch - docs/evidence/C17/manual-confirmations-2026-12-17.md';
  if (path === '/api/ui/engagements/{id}/fieldwork/physical' || path === '/api/ui/physical-items/{id}/move')
    return 'Partial: manual unlinked custody, reviewed exact-head movement only, no physical attestation - docs/evidence/C17/native-physical-custody-2026-12-17.md';
  if (path === '/api/ui/practice/forecasts')
    return 'Partial: effort-only native active engagements, no cost, margin or fee forecast - docs/evidence/C08/native-practice-effort-2026-12-17.md';
  if (path.startsWith('/api/ui/engagements/{id}/completion/opening-balances'))
    return 'Partial: manual opening balances - docs/evidence/C17/native-opening-balances-2026-12-16.md';
  if (path.startsWith('/api/ui/engagements/{id}/completion/going-concern-assessments/'))
    return 'Partial: activated audit, reviewed supplemental evidence only, no opinion or readiness - docs/evidence/C17/native-reviewed-going-concern-2026-12-17.md';
  if (path.startsWith('/api/ui/engagements/{id}/completion/variance-investigations/'))
    return 'Partial: activated audit, declared amounts, reviewed supplemental evidence only - docs/evidence/C17/native-reviewed-variance-2026-12-17.md';
  if (path==='/api/ui/review-notes' || path==='/api/ui/review-notes/{id}/events')
    return 'Partial: current unreviewed supplemental results, exact text anchors and independent resolution - docs/evidence/C17/anchored-supplemental-notes-2026-12-17.md';
  if (path==='/api/ui/physical-items/{id}/link')
    return 'Partial: exact physical item association with applicable supplemental procedure only - docs/evidence/C17/native-physical-association-2026-12-17.md';
  if (path === '/api/ui/procedures/{id}/review' || path === '/api/ui/work/reviews')
    return 'Partial: current signed supplemental submissions only, scoped higher-grade inbox and read-only review detail - docs/evidence/C17/supplemental-procedure-review-2026-12-17.md';
  if (path === '/api/ui/procedures/{id}/applicability')
    return 'Partial: only initial applicable decisions on published supplemental procedures; additive publication pin and reviewed basis - docs/evidence/C17/supplemental-procedure-applicability-2026-12-17.md';
  if (path === '/api/ui/engagements/{id}/fieldwork/investigations')
    return 'Partial: recorded native journal flags and current analytical movements only; additional period-intake HTTP proof - docs/evidence/C17/investigation-read-2026-12-17.md';
  if (path === '/api/ui/engagements/{id}/audit-plan/risks' || ['/band','/owner','/partner-review'].some(s => path === '/api/ui/risks/{riskId}' + s)) return 'Partial: scoped qualitative initial assessment only - docs/evidence/C17/qualitative-risk-register-2026-12-17.md';
  if (['/api/ui/engagements/{id}/audit-plan/materiality/calculate','/api/ui/materiality/{assessmentId}/rounding'].includes(path)) return 'Partial: Reviewed period calculation and exact current rounding only - docs/evidence/C17/materiality-direct-2026-12-17.md';
  if (path === '/api/ui/confirmations/{caseId}/criticality') return 'Partial: Reviewed criticality on native pre-dispatch cases only - docs/evidence/C17/criticality-direct-2026-12-17.md';
  if (path === '/api/ui/procedures/{id}/risk') return 'Partial: Reviewed link or detach on eligible retained procedures only - docs/evidence/C17/procedure-risk-direct-2026-12-17.md';
  if (path.startsWith('/api/ui/reviews/')) return 'Partial: administrative disposition on reviewed supplemental workpapers only - docs/evidence/C17/supplemental-workpaper-review-points-2026-12-17.md';
  if (['/api/ui/engagements/{id}/pbc','/api/ui/pbc-requests/{id}/more-files','/api/ui/portal/requests/{id}',
    '/api/ui/portal/requests/{id}/history','/api/ui/portal/requests/{id}/reply','/api/ui/portal/requests/{id}/reply-receipts/{requestId}'].includes(path)) return 'Partial: reviewed text requests, parked notifications and scoped client replies only - docs/evidence/C17/native-shared-pbc-text-2026-12-17.md';
  if (['/api/ui/portal/requests/{id}/uploads','/api/ui/portal/requests/{id}/uploads/{uploadId}/resume',
    '/api/pbc/uploads/{uploadId}/chunks/{chunkIndex}','/api/pbc/uploads/{uploadId}/download',
    '/api/ui/pbc-uploads/{id}/complete'].includes(path)) return 'Partial: inspected local PDF bytes and parked transfer only - docs/evidence/C17/scoped-local-pbc-pdf-staging-2026-12-17.md';
  if (path === '/api/ui/accounting/packages/{id}/presentation/export') return 'Partial: exact retained independently approved statement presentation only - docs/evidence/C17/approved-statement-bytes-2026-12-17.md';
  if (path === '/api/ui/accounting/journals/{id}/instructions') return 'Partial: current reviewed journal instructions only, no posting - docs/evidence/C17/reviewed-journal-instructions-2026-12-17.md';
  if (['/api/ui/portal/requests/{id}/delegations','/api/ui/portal/requests/{id}/delegations/{delegationId}/revoke'].includes(path)) return 'Partial: approved summary only for existing members, no thread or documents - docs/evidence/C17/primary-reviewed-pbc-delegation-2026-12-17.md';
  if (path === '/api/ui/pbc-requests/{id}/state') return 'Partial: scoped, separately verified simulated PDF only; no live provider or external evidence - docs/evidence/C17/simulated-pbc-source-admission-2026-12-17.md';
  if (path.startsWith('/api/ui/engagements/{engagementId}/workflow/tasks/{taskId}/applicability')) return 'Partial: conditional task decisions for a verified local simulation only; no task progress or external evidence - docs/evidence/C17/simulated-conditional-task-applicability-2026-12-17.md';
  if (suite(path, method) === 'accounting-maintenance-successors')
    return 'Partial: ' + (path === maintenance ? 'scoped periods, predecessor and independent restatement review' :
      'AC-16 roll-forward and restatement workflow') + ' - docs/parity/handoff/2026-12-20-period-maintenance-overview-gap.md';
  if (method === 'GET' && path === maintenanceState) return 'Partial: external DRAFT roll-forward blocker only - docs/evidence/C17/external-period-maintenance-2026-12-17.md';
  if (path === '/api/ui/accounting/journals/{id}/post') return 'Partial: explicit reviewed exact current operational adjustment only - docs/evidence/C17/reviewed-adjustment-post-2026-12-17.md';
  if (['/api/ui/accounting/differences','/api/ui/engagements/{id}/fieldwork/aggregate','/api/ui/area-assessments/{id}/review'].includes(path)) return 'Partial: native uncorrected differences over explicit independent materiality ratification - docs/evidence/C17/uncorrected-difference-assessment-2026-12-17.md';
  if (path === '/api/ui/engagements/{id}/fieldwork/areas/{areaCode}/summary') return 'Partial: exact reviewed section 19 differences without procedural coverage - docs/evidence/C17/audit-differences-area-2026-12-17.md';
  if (['/api/ui/engagements/{id}/fieldwork/sampling','/api/ui/engagements/{id}/fieldwork/sampling/preview','/api/ui/selections/{id}/sample-set'].includes(path)) return 'Partial: reviewed trial balance account schedule and key item selection only - docs/evidence/C17/key-item-balance-sampling-2026-12-17.md';
  if (path === '/api/ui/selections/{id}/review') return 'Partial: independent selection disposition for current reviewed TB balances - docs/evidence/C17/tb-account-selection-review-2026-12-17.md';
  if (['/api/ui/selection-items/{id}/tests','/api/ui/item-tests/{id}/review'].includes(path)) return 'Partial: reviewed limitation for selected trial balance rows only - docs/evidence/C17/tb-item-limitations-2026-12-17.md';
  if (['/api/ui/engagements/{id}/completion/reports','/api/ui/deliverables/{id}/share'].includes(path)) return 'Partial: unsigned management letter and representation draft on the approved synthetic cohort; no opinion or independent report - docs/evidence/C17/unsigned-representation-2026-12-17.md';
  if (['/api/deliverables/{deliverableId}/download','/api/ui/deliverable-comments/{id}/resolve','/api/ui/deliverables/{id}/share','/api/ui/engagements/{id}/completion/reports','/api/ui/portal/documents','/api/ui/portal/documents/{id}/acknowledge','/api/ui/portal/documents/{id}/comment','/api/ui/portal/documents/{id}/comment-receipts/{requestId}'].includes(path)) return 'Partial: independently shared unsigned management letter drafts only - docs/evidence/C17/management-letter-2026-12-17.md';
  if (['/api/ui/portal/documents/{id}/signed-representation','/api/ui/representation-scans/{id}/verify','/api/representation-scans/{scanId}/download'].includes(path)) return 'Partial: retained manual representation PDF and independent appointed Partner review; not legal signature verification or release - docs/evidence/C17/manual-representation-scan-2026-12-17.md';
  if (path === '/api/ui/selection-items/{id}/cut-off-test') return 'Partial: approved retained GL only; date discrepancy, not clearance - docs/evidence/C17/gl-cutoff-2026-12-17.md';
  if (path.startsWith('/api/ui/engagements/{id}/confirmations/bank-sources')) return 'Partial: independently approved zero-opening booked amounts only - docs/evidence/C17/booked-bank-source-2026-12-17.md';
  if (path === '/api/ui/practice/reminder-rules/{ruleId}/executions') return 'Partial: reviewed one-shot local task follow-ups only - docs/evidence/C17/explicit-local-task-due-operations-2026-12-17.md';
  if (path.startsWith('/api/ui/audit/library')) return 'Partial: independently authored controlled catalogue only, not engagement adoption - docs/evidence/C17/independent-catalogue-2026-12-17.md';
  if (path.startsWith('/api/ui/engagements/{id}/fieldwork/bank-reconciliations')) return 'Partial: reviewed same-date closing control matches only - docs/evidence/C17/bank-closing-controls-2026-12-17.md';
  if (path.startsWith('/api/ui/procedures/{id}/commands/'))
    return 'Partial: current supplemental workpaper commands, retained manual references and independent approval only - docs/evidence/C17/supplemental-workpaper-commands-2026-12-17.md';
  if (path.startsWith('/api/ui/engagements/{id}/completion/subsequent-events'))
    return 'Partial: manual subsequent events - docs/evidence/C17/native-subsequent-events-2026-12-16.md';
  if (method === 'GET' && ['/api/ui/portfolio', '/api/ui/portfolio/workspace'].includes(path))
    return 'Partial: scoped client page and native counters - docs/evidence/C07/native-portfolio-page-2026-12-16.md';
  if (nativeTaskTime(path)) return 'Partial: self-assigned engagement tasks, nonbillable time review, revision and correction - docs/evidence/C08/native-practice-time-2026-12-16.md';
  if (path === '/api/ui/work/tasks') return 'Partial: eight bounded native views; no PBC, review filters or aggregate summary - docs/evidence/C08/engagement-workflow-queue-2026-12-16.md';
  if (workflowMateriality(path)) return 'Partial: contextual materiality, reviewed amendments and receipts only - docs/evidence/C08/engagement-workflow-materiality-2026-12-16.md';
  if (path === '/api/ui/engagements/{engagementId}/task-plan/pbc-pack/preview') return 'Partial: one immutable unsent item only; no delivery or modifications - docs/evidence/C18/linked-pbc-draft-2026-12-16.md';
  if (path === '/api/ui/engagements/{engagementId}/task-plan/pbc-drafts') return 'Partial: one reviewed native unsent draft for a retained scheduled task; no dispatch or acceptance - docs/evidence/C18/linked-pbc-draft-2026-12-16.md';
  if (path === '/api/ui/engagements/{engagementId}/task-plan/preview') return 'Partial: ordered task plans, contextual materiality and one typed scheduled document task; no procedure clearance - docs/evidence/C18/deferred-pbc-task-plans-2026-12-16.md';
  if (path === '/api/ui/engagements/{engagementId}/task-plan/execute' || path === '/api/ui/engagements/{engagementId}/task-plan/receipts/{idempotencyKey}') return 'Partial: ordered plan, live materiality and replay; single typed document task by explicit deferral only - docs/evidence/C18/deferred-pbc-task-plans-2026-12-16.md';
  if (path === '/api/ui/engagements/{engagementId}/task-plan/templates') return 'Scoped published catalog - docs/evidence/C08/engagement-workflow-templates-2026-12-16.md';
  if (path === '/api/ui/engagements/{engagementId}/workflow-evidence-sources') return 'Scoped picker reads - docs/evidence/C08/workflow-evidence-sources-2026-12-16.md';
  if (path === '/api/ui/datasets/{id}/currency-review') return 'Scoped read-only closing comparison - docs/evidence/C09/currency-review-2026-12-16.md';
  if (portalBranding(path)) return 'Scoped branding and PNG reads - docs/evidence/C24/portal-branding-2026-12-16.md';
  if (['/api/ui/administration/access/preview', '/api/ui/administration/access/assign',
    '/api/ui/administration/access', '/api/ui/administration/access/revoke', '/api/ui/administration/overview',
    '/api/ui/administration/runtime', '/api/ui/administration/role-catalogue', '/api/ui/operations', '/api/ui/operations/discovery'].includes(path))
    return 'Partial - docs/evidence/C02/platform-2026-12-16.md and apps/api/tests/m365-tenant-connection.integration.ts';
  if (path === '/api/ui/consolidation/scopes/{scopeId}/components') return 'Partial - docs/evidence/C15/handoff.md';
  if (['consolidation', 'intercompany', 'advanced-consolidation'].includes(suite(path, method) ?? '')) return 'Partial - docs/evidence/C15/handoff.md';
  if (path.startsWith('/api/ui/accounting/remeasurement')) return 'Partial - docs/evidence/C14/handoff.md';
  if (path === '/api/ui/accounting/task-owners') return 'Retained engagement tasks - docs/evidence/C14/handoff.md';
  if (accountingProfile(path)) return 'Partial - external accounting profiles - docs/evidence/C14/handoff.md';
  if (suite(path) === 'currency-configuration') return 'Partial - docs/evidence/C14/handoff.md';
  if (path.startsWith('/api/ui/clients/{id}/acceptance/') && path.includes('/evidence'))
    return 'Reviewed evidence formats and deferral - docs/evidence/C06/handoff.md';
  if (ledgerProof(path))
    return 'Partial - external v2 proof and independent review - docs/evidence/C09/handoff.md';
  if (refusedProcedureWrite(path)) return 'Direct write refusal only - docs/evidence/C17/handoff.md';
  if (path === '/api/ui/procedures/{id}/workpaper') return 'Partial - controlled workpaper creation and reopen - docs/evidence/C17/handoff.md';
  if (paperLock(path)) return 'Partial: workpaper editing only, no external document lock - docs/evidence/C17/native-workpaper-reservations-2026-12-17.md';
  if (reviewedPaperPath(path)) return 'Partial: mandatory reviewed command pins and exact decimal strings - docs/evidence/C17/reviewed-workpaper-transport-2026-12-17.md';
  if (workpaperEvidence(path)) return 'Partial - workpaper inspection, drafts and submission - docs/evidence/C17/handoff.md';
  if (periodEvidence(path)) return 'Partial - reporting books and scoped evidence - docs/evidence/C09/handoff.md';
  if (dimensionSchema(path)) return 'Partial - exact dimension drafts, independent publication and lookup - docs/evidence/C09/handoff.md';
  if (clientChart(path)) return 'Partial - chart publication and dimensions - docs/evidence/C09/handoff.md';
  if (path === '/api/ui/portal') return 'Partial: one current membership and validated financial packages only - docs/evidence/T020/portal-validated-package-list-2026-12-17.md';
  if (path === '/api/ui/portal/accounting/journals' || path.startsWith('/api/ui/portal/accounting/journals/')) return 'Partial: one specifically published draft and signed-in decision only - docs/evidence/T020/portal-published-journals-2026-12-17.md';
  if (portalFinance(path)) return 'Partial - docs/evidence/T020/handoff.md';
  if (path==='/api/ui/portal/activity' || path==='/api/ui/portal/first-sign-in')
    return 'Partial: explicitly configured local terms and verified fee activity only - docs/evidence/T020/portal-local-terms-activity-2026-12-17.md';
  if (path === '/api/ui/gl-sources/{id}/acceptance') return 'Partial - external GL decision - docs/evidence/C09/handoff.md';
  if (externalLedger(path)) return 'Partial - external GL import and inspection - docs/evidence/C09/handoff.md';
  if (method === 'POST' && ['/api/ui/clients/{id}/assessment/preview', '/api/ui/clients/{id}/assessment/commands'].includes(path))
    return 'Partial - RV-016 Partner decision - docs/evidence/C06/handoff.md';
  if (suite(path) === 'client-archive') return 'Partial - docs/evidence/C04/handoff.md';
  if (method === 'POST' && ['/api/ui/clients/{id}/engagement-creation', '/api/ui/engagements/{id}/activation-review'].includes(path))
    return 'Partial - docs/evidence/C07/handoff.md and docs/evidence/T064/handoff.md';
  if (method === 'GET' && ['/api/ui/portfolio/client-progress', '/api/ui/portfolio/client-progress/{id}/engagements'].includes(path))
    return 'Partial: scoped early audit client groups - docs/evidence/C07/native-engagement-progress-2026-12-16.md';
  if (method === 'GET' && ['/api/ui/clients/{id}/progress', '/api/ui/portfolio/progress'].includes(path))
    return 'Partial: scoped early audit summaries - docs/evidence/C07/native-engagement-progress-2026-12-16.md';
  if (method === 'GET' && path === '/api/ui/engagements/{id}/progress') return 'Partial: native audit tasks and early lifecycle gates - docs/evidence/C07/native-engagement-progress-2026-12-16.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/counterparties'))
    return 'Partial: new native clients with accepted bookkeeping only - docs/evidence/C14/native-bookkeeping-2026-12-16.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/purchase-credit-note') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/sales-credit-note-') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/sales-invoices/{invoiceId}/credit-notes'))
    return 'Partial: linked native untaxed submission, independent credit review, signed posting, private receipt; no payment or external settlement - docs/evidence/C14/native-approved-credits-2026-12-17.md';
  if (/^\/api\/ui\/accounting\/clients\/\{clientId\}\/native-(?:tb|gl)-sources\//.test(path))
    return 'Partial: sealed native first-period ledger only, GL paired to retained full TB and approved opening; no intake acceptance or schedule status - docs/evidence/C09/native-ledger-source-captures-2026-12-17.md';
  if (path === '/api/ui/accounting/clients/{id}/periods/{periodId}/readiness') return 'Partial: checked first-period native blockers only, no close decisions - docs/evidence/C14/native-period-blockers-2026-12-17.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/manual-settlement'))
    return 'Partial: manual external event recorded as a two-line internal draft only, no verification, transfer, posting or settlement - docs/evidence/C14/native-manual-settlement-drafts-2026-12-17.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/open-item-allocation'))
    return 'Partial: one linked credit to its original invoice, partial reversal and independent approval, no other payment source - docs/evidence/C14/native-linked-open-item-allocations-2026-12-17.md';
  if (path === '/api/ui/accounting/clients/{clientId}/open-item-balances' ||
      path === '/api/ui/accounting/clients/{clientId}/open-item-control-reconciliation')
    return 'Partial: dated invoice and credit principals, scoped current linked allocations and independent AR/AP balances, no cash or imported opening items - docs/evidence/C14/native-linked-open-item-allocations-2026-12-17.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/account-roles'))
    return 'Partial: approved native chart roles, including guarded AR/AP reservations - docs/evidence/C14/native-account-roles-2026-12-16.md';
  if (path === '/api/ui/accounting/clients/{clientId}/sales-invoices/{invoiceId}/lifecycle' ||
      path === '/api/ui/accounting/clients/{clientId}/purchase-invoices')
    return 'Partial: retained manual sales lifecycle and up to 100 purchase submissions, including posted principal; no issue or settlements - docs/evidence/C14/native-operational-journals-2026-12-16.md';
  if (/^\/api\/ui\/accounting\/clients\/\{clientId\}\/(?:sales|purchase)-invoice(?:s\/\{invoiceId\}\/(?:preview|submit)|-submissions\/\{submissionId\}\/preview|-reviews|-requests\/\{commandId\})$/u.test(path))
    return 'Partial: untaxed native invoice proposal, return or independent posting; no settlement or issuance - docs/evidence/C14/native-operational-journals-2026-12-16.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/sales-invoice-draft') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/purchase-invoice-drafts'))
    return 'Partial: maker-only native sales and purchase draft revisions; untaxed, no issue or post - docs/evidence/C14/native-operational-journals-2026-12-16.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/operational-opening-balances'))
    return 'Partial: manual native balance-sheet opening before first posting; excludes open items and successors - docs/evidence/C14/native-operational-journals-2026-12-16.md';
  if (path.startsWith('/api/ui/accounting/clients/{clientId}/operational-journals') ||
      path.startsWith('/api/ui/accounting/clients/{clientId}/operational-posting-receipts/') ||
      path === '/api/ui/accounting/clients/{clientId}/operational-ledger')
    return 'Partial: restricted native manual-only journals and posted period activity - docs/evidence/C14/native-operational-journals-2026-12-16.md';
  if (path === '/api/ui/engagements/{id}/activity') return 'Partial: scoped operational task, correspondence and commercial events only - docs/evidence/C07/native-engagement-activity-2026-12-17.md';
  if (path === '/api/ui/engagements/{id}/workflow') return 'Partial: current active planning and scoped task dates only - docs/evidence/C07/native-planning-workflow-2026-12-17.md';
  if (path === '/api/ui/engagements/{id}/communications') return 'Partial: recorded dispatch and commercial notifications only; excludes PBC and deliverables - docs/evidence/C07/native-engagement-communications-2026-12-16.md';
  if (path === '/api/ui/engagements/{id}/lifecycle') return 'Partial: commercial stages 1-4 and early planning - docs/evidence/C07/commercial-lifecycle-2026-12-16.md and apps/api/tests/engagement-creation-ui.integration.ts';
  if (path === '/api/ui/engagements/{id}/onboarding-readiness') return 'Partial - docs/evidence/C07/handoff.md and apps/api/tests/engagement-letter-terms-ui.integration.ts';
  if (path === '/api/ui/engagements/{id}/activate') return 'Blocked activation only - docs/evidence/C07/handoff.md';
  if (path === '/api/ui/engagements/{id}/journal-risk/analyze') return 'Partial: read-only indicators on explicit GL flags - docs/evidence/C14/gl-journal-risk-2026-12-16.md';
  if (path === '/api/ui/engagements/{id}/journal-risk/flags') return 'Partial: staff-recorded open ledger indicators - docs/evidence/C14/gl-risk-flags-2026-12-16.md';
  if (['/api/ui/engagements/{id}/statements', '/api/ui/engagements/{id}/statements/export'].includes(path)) return 'Partial: current unadjusted mapped balances, exact contribution CSV, no procedure links - docs/evidence/C17/current-statement-drilldown-export-2026-12-17.md';
  if (['contexts','workspace','split','contributions'].some(kind => path === '/api/ui/engagements/{id}/statements/' + kind))
    return 'Partial: unadjusted mapped balances - docs/evidence/C14/statement-basis-2026-12-16.md';
  if (path === '/api/ui/accounting/journals/{id}/workspace/instructions') return 'Partial: reviewed offline instructions only - docs/evidence/C14/journal-instructions-2026-12-16.md';
  if (path.startsWith('/api/ui/accounting/journals/{id}/management')) return 'Partial: offline evidence only - docs/evidence/C14/offline-journal-management-2026-12-16.md';
  if (periodJournal(path)) return 'Partial - docs/evidence/C11/handoff.md';
  if (periodMapping(path)) return 'Partial - docs/evidence/C10/handoff.md';
  if (path === '/api/ui/materiality/{assessmentId}/approve') return 'Partial: current mapped period draft, independent approval only - docs/evidence/C09/materiality-approval-2026-12-16.md';
  if (suite(path) === 'period-intake') return 'Partial - docs/evidence/C09/handoff.md';
  if (['fee-payments', 'billing-fee-invoices', 'proposal-dispatch'].includes(suite(path) ?? '')) return 'Partial - docs/evidence/C07/handoff.md';
  if (path.startsWith('/api/ui/clients/{id}/engagement-creation') && !path.includes('/receipts/')) return 'Partial - docs/evidence/C07/handoff.md';
  if (['acceptance-scoring', 'client-acceptance', 'client-assessment', 'unlisted-service-requests', 'opportunities'].includes(suite(path) ?? ''))
    return 'Partial - docs/evidence/C06/handoff.md';
  return 'Unverified';
}
const matrix = ['surface\tarea\tmethod\tpath\ttarget candidate\tverification\tscenario evidence'];
let candidates = 0;
for (const [method, path, area] of operations) {
  const handler = handlers.get(method + ' ' + normalize(path));
  if (handler) candidates++;
  const test = suite(path, method);
  const verification = !handler ? 'No literal handler found' : ['/', '/auth/landing', '/auth/sign-out'].includes(path)
    ? 'Review apps/api/tests/staff-ui-session.integration.ts' : portalBranding(path) ? 'Review apps/api/tests/portal-auth.integration.ts'
    : installationSetup.has(method + ' ' + path) ? installationTest
    : path === '/api/ui/administration/project-progress' ? 'Review apps/api/tests/m365-tenant-connection.integration.ts'
    : test ? `Review apps/api/tests/${test}-ui.integration.ts` : 'Review behavior';
  matrix.push(['HTTP', area, method, path, handler ?? '', verification, evidence(path, method)].join('\t'));
}
const routes = new Set([...read('apps/ui/src/app/app.routes.ts').matchAll(/\bpath:\s*'([^']*)'/g)].map(m => m[1]));
const screens = renderedScreens(read('docs/evidence/UI/screen-render-50632424968.tsv'),
  new Set(sourceRoutes.map(([path]) => path)), 58);
for (const [path, title] of sourceRoutes) {
  const renderedAs = routes.has(path) && screens.get(path);
  matrix.push(['Angular', title, 'GET', path, routes.has(path) ? 'apps/ui/src/app/app.routes.ts' : '',
    path === 'app' ? 'Review scripts/parity/native-portfolio.live.ts'
      : path === 'app/administration/project-progress' ? 'Review scripts/parity/admin-project-progress.live.ts'
      : path === 'app/engagements/:id/analysis/new' ? 'Review scripts/parity/analytical-preparation.live.ts'
      : path === 'app/accounting/journals/:id/management' ? 'Review scripts/parity/journal-management.live.ts'
      : path === 'app/clients/:id/assessment' ? 'Review scripts/parity/evidence.live.ts and scripts/parity/acceptance.visual.ts'
      : path === 'app/practice/leads/:id' ? 'Review scripts/parity/acceptance.visual.ts'
      : ['app/engagements/:id', 'app/engagements/:id/activation'].includes(path) ? 'Review scripts/parity/activation.live.ts and docs/evidence/C07/handoff.md'
      : path === 'app/clients/:id' ? 'Review scripts/parity/activation.live.ts and docs/evidence/C04/handoff.md'
      : ['app/accounting', 'app/audit/workpapers/:id', 'app/accounting/packages/:id', 'app/engagements/:id/financial-package', 'app/accounting/sources/:id/adjustment-plan', 'app/accounting/adjustment-plans', 'app/accounting/adjustment-plans/:id',
        'app/accounting/adjustment-plans/:id/finalize', 'app/accounting/sources/:id/journal-draft', 'app/accounting/journals', 'app/accounting/journals/:id',
        'app/accounting/clients/:clientId/statement-layouts', 'app/accounting/currency-configuration', 'app/accounting/remeasurement', 'app/accounting/mappings', 'app/accounting/mappings/:id', 'app/accounting/mappings/:id/edit', 'app/accounting/mappings/:id/approval',
        'app/engagements/:id/tb-intake', 'app/accounting/sources/:id/acceptance',
        'app/accounting/gl-sources/:id/completeness', 'app/engagements/:id/general-ledger', 'app/engagements/:id/general-ledger/upload', 'app/accounting/gl-sources/:id/acceptance'].includes(path) ? 'Review scripts/parity/intake.live.ts'
      : path === 'portal' ? 'Review scripts/parity/native-portal-text-pbc.live.ts and scripts/parity/native-portal-journal.live.ts'
      : path === 'portal/requests/:id' ? 'Review scripts/parity/native-portal-text-pbc.live.ts'
      : path === 'portal/accounting/journals/:id' ? 'Review scripts/parity/native-portal-journal.live.ts'
      : ['app/engagements/:id/audit-plan', 'app/engagements/:id/audit-fieldwork'].includes(path) ? 'Review scripts/parity/intake.live.ts and apps/api/tests/period-intake-ui.integration.ts'
      : path === 'setup/microsoft365' ? installationTest
      : path === 'app/releases/:id' ? 'Review apps/api/tests/audit-completion-releases-bundles-ui.integration.ts'
      : path === 'app/records/archives/:id' ? 'Review apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts'
      : path === 'app/overview' ? 'Review scripts/parity/progress.live.ts'
      : renderedAs ? 'Review apps/api/tests/screen-render-ui.integration.ts'
      : routes.has(path) ? 'Review rendered workflow' : 'No literal path found',
    path === 'app' ? 'Partial: scoped dashboard - docs/evidence/C07/native-portfolio-page-2026-12-16.md'
      : path === 'app/administration/project-progress' ? 'Partial: published JS ledger, real administrator and denied staff - docs/evidence/C02/project-progress-publication.md'
      : path === 'app/engagements/:id/analysis/new' ? 'Partial: manual draft and retained receipts - docs/evidence/C14/analytical-preparation-2026-12-16.md'
      : path === 'app/accounting/journals/:id/management' ? 'Partial: offline evidence only - docs/evidence/C14/offline-journal-management-2026-12-16.md'
      : path === 'app/engagements/:id/activation' ? 'Live review and recovery - docs/evidence/C07/handoff.md'
      : path === 'app/audit/workpapers/:id' ? 'Partial - autosave and reviewed submission - docs/evidence/C17/handoff.md'
      : path === 'app/engagements/:id' ? 'Partial: readiness and supported communications - docs/evidence/C07/native-engagement-communications-2026-12-16.md'
      : path === 'app/clients/:id/assessment' ? 'Live deferral and later attachment - docs/evidence/C06/handoff.md'
      : path === 'app/practice/leads/:id' ? 'Fixture screenshots - docs/evidence/C06/handoff.md'
      : path === 'app/clients/:id' ? 'Offboarding review only - docs/evidence/C04/handoff.md'
      : path === 'app/accounting/gl-sources/:id/completeness' ? 'Approved review region - docs/evidence/C09/handoff.md'
      : path === 'app/engagements/:id/general-ledger' ? 'Filtered drill-down and journal screenshots - docs/evidence/C09/handoff.md'
      : path === 'app/engagements/:id/general-ledger/upload' ? 'Review, seal, replay and preview screenshots - docs/evidence/C09/handoff.md'
      : path === 'app/engagements/:id/tb-intake' ? 'Upload and source review - docs/evidence/C09/handoff.md'
      : ['app/accounting/sources/:id/acceptance', 'app/accounting/gl-sources/:id/acceptance'].includes(path) ? 'Receipt only - docs/evidence/C09/handoff.md'
      : path === 'portal/accounting/packages/:id' ? 'Partial - figures and sealed report decisions - docs/evidence/C10/handoff.md'
      : ['app/engagements/:id/financial-package', 'app/accounting/packages/:id'].includes(path) ? 'Draft build and validation results - docs/evidence/C10/handoff.md'
      : path === 'app/accounting/sources/:id/adjustment-plan' || path.startsWith('app/accounting/adjustment-plans') ? 'Selection, recovery and retained calculation - docs/evidence/C11/handoff.md'
      : path === 'app/accounting/sources/:id/journal-draft' ? 'Draft preview and receipt recovery - docs/evidence/C11/handoff.md'
      : ['app/accounting/journals', 'app/accounting/journals/:id'].includes(path) ? 'Queue, retained creation and submission - docs/evidence/C11/handoff.md'
      : path === 'app/accounting/clients/:clientId/statement-layouts' ? 'Draft edit and receipt recovery - docs/evidence/C10/handoff.md'
      : path === 'app/accounting/mappings' ? 'Scoped queue to version 2 - docs/evidence/C10/handoff.md'
      : path === 'app/accounting/mappings/:id' ? 'Prior comparison and report impact - docs/evidence/C10/handoff.md'
      : path === 'app/accounting/mappings/:id/edit' ? 'Split preview, creation and receipt recovery - docs/evidence/C10/handoff.md'
      : path === 'app/consolidation' ? 'Group membership and scope options panels - docs/evidence/C15/handoff.md'
      : path === 'app/consolidation/advanced/:id' ? 'Asset transfer schedule review and execution - docs/evidence/C15/handoff.md'
      : path === 'app/consolidation/scopes/:id' ? 'Readiness, ownership, reviewed translations, mixed matches and retained reports - docs/evidence/C15/handoff.md'
      : path === 'app/accounting' ? 'Assigned task owners and external profile revision - docs/evidence/C14/handoff.md'
      : path === 'app/accounting/remeasurement' ? 'Preparation and approved review panels - docs/evidence/C14/handoff.md'
      : path === 'app/accounting/currency-configuration' ? 'Reviewed set panel only - docs/evidence/C14/handoff.md'
      : path === 'app/accounting/mappings/:id/approval' ? 'Retained approval panel only - docs/evidence/C10/handoff.md'
      : path === 'portal' ? 'Partial: signed-in request and journal navigation - docs/evidence/UI/portal-links-2026-12-20.md'
      : path === 'portal/requests/:id' ? 'Partial: saved request link and reviewed text reply - docs/evidence/UI/portal-links-2026-12-20.md'
      : path === 'portal/accounting/journals/:id' ? 'Partial: signed-in journal read and retained decision - docs/evidence/UI/portal-links-2026-12-20.md'
      : ['app/engagements/:id/audit-plan', 'app/engagements/:id/audit-fieldwork'].includes(path) ? 'Partial: retained procedure risk links and plan readback - docs/evidence/UI/plan-risk-links-2026-12-20.md'
      : path === 'setup/microsoft365' ? installationEvidence
      : path === 'app/releases/:id' ? 'Partial: exact manifest and issue controls - docs/evidence/UI/release-checkpoint-2026-12-20.md'
      : path === 'app/records/archives/:id' ? 'Partial: historical copy plan and blocked provider state - docs/evidence/UI/archive-copy-2026-12-20.md'
      : path === 'app/overview' ? 'Partial: redirect, supported progress and withheld figures - docs/evidence/UI/screen-render-2026-12-20.md'
      : renderedAs ? `Partial: rendered as ${renderedAs} only - docs/evidence/UI/screen-render-2026-12-20.md (run 50632424968)`
      : 'Unverified'].join('\t'));
}
const output = 'docs/parity/matrix.tsv';
const expected = matrix.join('\n') + '\n';
if (process.argv.includes('--check')) checkMatrix(read(output), expected);
else writeFileSync(output, expected);
console.log(candidates + ' HTTP candidates, ' + (matrix.length - 1) + ' total rows');
