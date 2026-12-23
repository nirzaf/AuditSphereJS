import 'reflect-metadata';
import 'dotenv/config';
import { ApiDefaultResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  Controller, Get, Inject, Module, Req, Res, ServiceUnavailableException,
  SerializeOptions, StandardSchemaSerializerInterceptor, UseInterceptors,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AccessPolicyGuard, Public, CommercialController, PracticeLedgerController, NativeRepresentationScanStaffUiController, NativeRepresentationScanPortalUiController, NativeRepresentationScanDownloadController, NativeRepresentationStaffUiController, NativeRepresentationPortalUiController, PracticeRatesController, PracticeFirmController, PracticeTimeEntryController, AuditController, FieldworkController, PeriodIntakeController, StatementLayoutController, FinancialPackageController, PortalPackageController, DocumentLinksController, DocumentDownloadsController, DocumentUploadsController, DocumentTemplatesController, GovernanceController, PublicationController, TaxonomyController, MaterialityController, PlanningUiController, SubsequentEventsUiController, OpeningBalancesUiController, FindingsUiController, ManualConfirmationsUiController, PhysicalCustodyUiController, NativeSupplementalCommandUiController, NativeSupplementalReviewUiController, NativeInvestigationUiController, NativeQualitativeRiskUiController, NativePortalJournalPublicationController, NativePortalJournalController, NativeSupplementalReviewPointOriginController, NativeSupplementalReviewPointController, NativeSharedPbcStaffController, NativeSharedPbcPortalController, NativePbcPdfPortalController, NativePbcPdfTransferController, NativePbcPdfStaffController, NativePbcDelegationPermitController, NativePbcTextDelegationController, NativeVerifiedPbcTransferUiController, NativeSimulatedTaskApplicabilityUiController, NativeManualNoteUiController, NativeVarianceUiController, NativeGoingConcernUiController, NativeManualResultUiController, NativeManualProcedureUiController, NativePracticeForecastUiController, PracticeAnalyticsUiController, PracticePreviewPolicyUiController, NativeAuditDifferencesUiController, NativeDifferenceAggregateUiController, NativeDifferencesAreaUiController, NativeTbAccountSchedulesUiController, NativeTbSelectionReviewUiController, NativeTbItemLimitationUiController, NativeManagementLetterStaffUiController, NativeManagementLetterArtifactController, NativeManagementLetterPortalController, NativeBankScheduleUiController, NativeControlledCatalogueUiController, NativeBookedBankSourceUiController, NativeBankReconciliationUiController, NativeGlCutOffUiController, AnalyticalPreparationUiController, RiskController, ReviewNoteController, AdjustmentController, NotificationController, InternalGuard, InternalIdentityGuard, InternalIdentityController, PortalAuthController, PortalProposalController, PortalFinanceController, PortalBrandingController, RealtimeModule, RuntimeModule, Readiness, installRealtimeRedisAdapter, readConfiguration, EditLeaseConnection, CorrelationContextInterceptor, OPERATIONAL_METRICS, databasePool, StaffRootController, StaffSessionController, StaffSignInController, StaffSessionGuard, PortfolioUiController, FinanceUiController, EngagementWorkflowPlanUiController, WorkflowTemplatesUiController, WorkflowReminderRulesUiController, NativeLocalTaskRemindersUiController, ResourcePlanningUiController, WorkflowTasksUiController, WorkflowTaskQueueUiController, NativeTimeUiController, NativePbcDraftUiController, WorkflowEvidenceSourcesController, StatutoryMilestonesUiController, BudgetUiController, TechnicalLibraryUiController, CommunicationRegisterUiController, InstallationSetupController, AdministrationController, TenantAdministrationUiController, SelectedResourcesUiController, TenantConsentCallbackController, WorkspaceUiController, UiAccountController, CommercialDocumentDownloadController, RecordsArchiveUiController, AuditCompletionUiController, WorkprogramUiController, FieldworkProgramUiController, EarlyLockUiController, AuditDeliverablesAndAmendmentsUiController, DeliverableBundlesDownloadController, FieldworkProceduresAndIntakeUiController, AccountingMaintenanceAndSuccessorsUiController, AdminDirectoryGroupsM365UiController, RecordsArchiveCopiesUiController } from '@auditsphere/server';
import type { OperationalMetrics } from '@auditsphere/server';
import { metricsAuthorized } from '@auditsphere/server';
import { apiProblemSchema, healthResponseSchema, identityConfigurationSchema, readinessResponseSchema, systemVersionSchema } from '@auditsphere/contracts';
import { configureHttpSecurity, createFastifyAdapter } from './http-security.js';
export { createFastifyAdapter, createRequestId } from './http-security.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

@Public('Liveness and readiness probes; they report service and dependency state only.')
@ApiTags('Health') @ApiDefaultResponse({ standardSchema: apiProblemSchema }) @UseInterceptors(StandardSchemaSerializerInterceptor)
@Controller('health')
class HealthController {
  constructor(private readonly readiness: Readiness) {}

  @Get(['', 'live'])
  @ApiOkResponse({ standardSchema: healthResponseSchema })
  @SerializeOptions({ schema: healthResponseSchema })
  health() { return { status: 'ok', service: 'auditsphere-api' }; }

  @Get('ready')
  @ApiOkResponse({ standardSchema: readinessResponseSchema })
  @SerializeOptions({ schema: readinessResponseSchema })
  async ready() {
    const result = await this.readiness.check();
    if (result.status === 'unready') throw new ServiceUnavailableException({ code: 'DEPENDENCY_NOT_READY', message: 'A required service is unavailable.' });
    return result;
  }
}

@Public('Checks its own scrape bearer token and answers 404 when none is configured.')
@ApiExcludeController()
@Controller('health')
class MetricsController {
  constructor(@Inject(OPERATIONAL_METRICS) private readonly metrics: OperationalMetrics) {}

  @Get('metrics')
  metricsEndpoint(@Req() request: { headers: { authorization?: string } }, @Res() reply: { code(status: number): typeof reply; header(name: string, value: string): typeof reply; type(value: string): typeof reply; send(value?: string): unknown }) {
    const token = process.env.OBSERVABILITY_METRICS_TOKEN;
    if (!token) return reply.code(404).send();
    if (!metricsAuthorized(request.headers.authorization, token)) {
      return reply.code(401).header('www-authenticate', 'Bearer realm="auditsphere-metrics"').send();
    }
    const pool = databasePool;
    return reply.type('text/plain; version=0.0.4; charset=utf-8').header('cache-control', 'no-store').send(this.metrics.render({
      total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options.max ?? 0,
    }));
  }
}

@Public('Reports the service name and version.')
@ApiTags('System') @ApiDefaultResponse({ standardSchema: apiProblemSchema }) @UseInterceptors(StandardSchemaSerializerInterceptor)
@Controller('system')
class SystemController {
  @Get('version')
  @ApiOkResponse({ standardSchema: systemVersionSchema })
  @SerializeOptions({ schema: systemVersionSchema })
  version() { return { service: 'auditsphere-api', version: '0.1.0' }; }
}
@Public('The browser reads the identity provider settings before anyone signs in.')
@ApiTags('Identity')
@ApiDefaultResponse({ standardSchema: apiProblemSchema })
@Controller('identity')
@UseInterceptors(StandardSchemaSerializerInterceptor)
class IdentityController {
  @Get('config')
  @ApiOkResponse({ standardSchema: identityConfigurationSchema })
  @SerializeOptions({ schema: identityConfigurationSchema })
  config() {
    if (process.env.AUTH_PROVIDER !== 'entra' && process.env.NODE_ENV !== 'production') return { provider: 'development' };
    return { provider: 'entra', tenantId: process.env.M365_TENANT_ID, clientId: process.env.ENTRA_BROWSER_CLIENT_ID, scopes: [process.env.ENTRA_BROWSER_API_SCOPE], redirectUri: process.env.ENTRA_BROWSER_REDIRECT_URI };
  }
}
@Module({ imports: [RuntimeModule, RealtimeModule], controllers: [HealthController, MetricsController, NativeRepresentationScanStaffUiController, NativeRepresentationScanPortalUiController, NativeRepresentationScanDownloadController, NativeRepresentationStaffUiController, NativeRepresentationPortalUiController, SystemController, IdentityController, InternalIdentityController, PortalAuthController, PortalProposalController, PortalFinanceController, PortalBrandingController, DocumentUploadsController, DocumentDownloadsController, DocumentTemplatesController, FieldworkController, PeriodIntakeController, StatementLayoutController, FinancialPackageController, PortalPackageController, DocumentLinksController, PublicationController, TaxonomyController, MaterialityController, PlanningUiController, SubsequentEventsUiController, OpeningBalancesUiController, FindingsUiController, ManualConfirmationsUiController, PhysicalCustodyUiController, NativeSupplementalCommandUiController, NativeSupplementalReviewUiController, NativeInvestigationUiController, NativeQualitativeRiskUiController, NativePortalJournalPublicationController, NativePortalJournalController, NativeSupplementalReviewPointOriginController, NativeSupplementalReviewPointController, NativeSharedPbcStaffController, NativeSharedPbcPortalController, NativePbcPdfPortalController, NativePbcPdfTransferController, NativePbcPdfStaffController, NativePbcDelegationPermitController, NativePbcTextDelegationController, NativeVerifiedPbcTransferUiController, NativeSimulatedTaskApplicabilityUiController, NativeManualNoteUiController, NativeVarianceUiController, NativeGoingConcernUiController, NativeManualResultUiController, NativeManualProcedureUiController, NativePracticeForecastUiController, PracticeAnalyticsUiController, PracticePreviewPolicyUiController, NativeAuditDifferencesUiController, NativeDifferenceAggregateUiController, NativeDifferencesAreaUiController, NativeTbAccountSchedulesUiController, NativeTbSelectionReviewUiController, NativeTbItemLimitationUiController, NativeManagementLetterStaffUiController, NativeManagementLetterArtifactController, NativeManagementLetterPortalController, NativeBankScheduleUiController, NativeControlledCatalogueUiController, NativeBookedBankSourceUiController, NativeBankReconciliationUiController, NativeGlCutOffUiController, AnalyticalPreparationUiController, RiskController, ReviewNoteController, AdjustmentController, NotificationController, GovernanceController, AuditController, PracticeLedgerController, PracticeRatesController, PracticeFirmController, PracticeTimeEntryController, CommercialController, StaffRootController, StaffSessionController, StaffSignInController, PortfolioUiController, FinanceUiController, EngagementWorkflowPlanUiController, WorkflowTemplatesUiController, WorkflowReminderRulesUiController, NativeLocalTaskRemindersUiController, ResourcePlanningUiController, WorkflowTasksUiController, WorkflowTaskQueueUiController, NativeTimeUiController, NativePbcDraftUiController, WorkflowEvidenceSourcesController, StatutoryMilestonesUiController, BudgetUiController, TechnicalLibraryUiController, CommunicationRegisterUiController, InstallationSetupController, AdministrationController, TenantAdministrationUiController, SelectedResourcesUiController, TenantConsentCallbackController, WorkspaceUiController, UiAccountController, CommercialDocumentDownloadController, RecordsArchiveUiController, AuditCompletionUiController, WorkprogramUiController, FieldworkProgramUiController, EarlyLockUiController, AuditDeliverablesAndAmendmentsUiController, DeliverableBundlesDownloadController, FieldworkProceduresAndIntakeUiController, AccountingMaintenanceAndSuccessorsUiController, AdminDirectoryGroupsM365UiController, RecordsArchiveCopiesUiController], providers: [{ provide: APP_GUARD, useClass: AccessPolicyGuard }, InternalGuard, InternalIdentityGuard, StaffSessionGuard, EditLeaseConnection] })
export class AppModule {}

const byName = <T extends object>(record: T) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) as T;

/** Paths, operations and component schemas are listed by name, so the document does not depend on module registration order. */
export function createOpenApiDocument(app: NestFastifyApplication) {
  const document = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('AuditSphere').setVersion('0.1').addBearerAuth().build());
  document.paths = byName(Object.fromEntries(Object.entries(document.paths).map(([path, item]) => [path, byName(item)])));
  if (document.components?.schemas) document.components.schemas = byName(document.components.schemas);
  return document;
}

export async function configureApiHttp(app: NestFastifyApplication, config = readConfiguration()): Promise<void> {
  await configureHttpSecurity(app, config);
  app.useGlobalInterceptors(new CorrelationContextInterceptor());
  if (config.NODE_ENV !== 'production') SwaggerModule.setup('api/docs', app, createOpenApiDocument(app));
}

export async function main() {
  const config = readConfiguration();
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createFastifyAdapter());
  await installRealtimeRedisAdapter(app, config.REDIS_URL);
  app.enableShutdownHooks();
  await configureApiHttp(app, config);
  const readiness = await app.get(Readiness).assertRequired();
  if (readiness.status === 'degraded') console.error(JSON.stringify({ event: 'startup.degraded', service: 'auditsphere-api', dependencies: readiness.dependencies, alerts: readiness.alerts }));
  await app.listen(config.PORT, config.HOST);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
