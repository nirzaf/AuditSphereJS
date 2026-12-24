import 'reflect-metadata';
import 'dotenv/config';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Queue, Worker } from 'bullmq';
import { db } from './platform/db.js';
import { ensureBucket, retrieveBytes } from './platform/storage.js';
import { resolveClientRepository } from './platform/repository.js';
import { UploadSweepService } from './modules/fieldwork/uploads.js';
import { FieldworkServicesModule } from './modules/fieldwork/fieldwork-services.module.js';
import { ExpenseReceiptService } from './modules/practice/expense-receipts.js';
import { PracticeServicesModule } from './modules/practice/practice-services.module.js';
import { sweepUnfinishedDocumentTemplateAssetUploads } from './platform/document-templates.js';
import { StatementRenderService } from './modules/reporting/statement-render-worker.js';
import { ReportingServicesModule } from './modules/reporting/reporting-services.module.js';
import { calculatePendingPackages } from './modules/reporting/package-worker.js';
import { calculatePendingProofs } from './modules/fieldwork/ledger-proof-worker.js';
import { processNativeTaskReminderPass } from './modules/practice/native-local-task-reminder-worker.js';
import { validatePendingPeriods } from './modules/fieldwork/period-validation.js';
import { createTrialBalanceImportProcessor } from './modules/fieldwork/import-worker.js';
import { dispatchPendingOutbox } from './platform/outbox.js';
import { createScheduledDeadlineProcessor, enqueueDueDeadlines } from './platform/scheduler.js';
import { COMPLIANCE_ARCHIVE_LOCK_DAYS, COMPLIANCE_ARCHIVE_LOCK_EVENT, enforceComplianceArchiveDeadline } from './modules/governance/lifecycle.js';
import { configuredGraphMailProvider, dispatchPendingNotifications } from './platform/notifications.js';
import { ClientLoginMailService } from './modules/commercial/client-login-mail.js';
import { CommercialMailDeliveryService } from './modules/commercial/commercial-mail-delivery.js';
import { CommercialServicesModule } from './modules/commercial/commercial-services.module.js';
import { standingPolicies } from './modules/commercial/fee-invoice-order.js';
import { feeInvoiceDiscovery, runFeeInvoiceDrafts } from './modules/commercial/fee-invoice-drafting.js';
import { WorkspaceProvisioningService } from './modules/microsoft365/workspace-provisioning.js';
import { Microsoft365ServicesModule } from './modules/microsoft365/microsoft365-services.module.js';
import { selectedSiteConfig } from './platform/selected-site-config.js';
import { RuntimeModule, Readiness, OPERATIONAL_METRICS } from './platform/runtime.js';
import { CLOCK } from './platform/clock.js';
import { readConfiguration } from './platform/config.js';
import { runWithCorrelationId } from './platform/observability/correlation.js';
import { sampleArchiveDeadlines } from './platform/observability/archive-deadlines.js';
import { sampleRepositoryBindings } from './platform/observability/repository-bindings.js';
import { sampleUncertainOutcomes } from './platform/observability/uncertain-outcomes.js';
import { safeOperationalCode } from './platform/observability/logging.js';
import { createMetricsServer, listenMetricsServer } from './platform/observability/metrics-http.js';
import { databasePool } from './platform/db.js';
import {
  durableQueueJobOptions,
  onceAsync,
  publishWithTimeout,
  queueDeliveryFailure,
  queueOwner,
  redisConnectionOptions,
  registerWorkerShutdown,
  safeQueueErrorCode,
  sampleOldestActiveAge,
  trialBalanceWorkerOptions,
} from './platform/queue-runtime.js';

@Module({ imports: [
  RuntimeModule, CommercialServicesModule, FieldworkServicesModule, ReportingServicesModule, PracticeServicesModule, Microsoft365ServicesModule,
] })
class WorkerModule {}

export async function runWorker() {
  const config = readConfiguration();
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const readiness = await app.get(Readiness).assertRequired();
  if (readiness.status === 'degraded') console.error(JSON.stringify({ event: 'startup.degraded', service: 'auditsphere-worker', dependencies: readiness.dependencies, alerts: readiness.alerts }));
  await ensureBucket();
  const metrics = app.get(OPERATIONAL_METRICS);
  const metricsServer = createMetricsServer(metrics, config.OBSERVABILITY_METRICS_TOKEN ?? '', () => ({
    total: databasePool.totalCount, idle: databasePool.idleCount, waiting: databasePool.waitingCount, max: databasePool.options.max ?? 0,
  }), { host: config.OBSERVABILITY_METRICS_HOST, port: config.OBSERVABILITY_METRICS_PORT, service: 'auditsphere-worker' });
  try {
    await listenMetricsServer(metricsServer, config.OBSERVABILITY_METRICS_HOST, config.OBSERVABILITY_METRICS_PORT);
  } catch (error) {
    await Promise.allSettled([db.$disconnect(), app.close()]);
    throw new Error(`Worker metrics listener could not start (${safeOperationalCode(error, 'METRICS_LISTENER_ERROR')}); check OBSERVABILITY_METRICS_HOST and OBSERVABILITY_METRICS_PORT.`);
  }

  const queue = new Queue('tb-import', {
    connection: redisConnectionOptions(process.env.REDIS_URL!, 'producer'),
  });
  const deadlineQueue = new Queue('scheduled-deadlines', {
    connection: redisConnectionOptions(process.env.REDIS_URL!, 'producer'),
  });
  const processImportCore = createTrialBalanceImportProcessor(async (document, batch) => {
    const repository = document.key.startsWith('graph:')
      ? await resolveClientRepository(db, batch.firmId, batch.clientId, 'evidence')
      : undefined;
    return retrieveBytes(document.key, repository);
  });
  const processImport = (job: Parameters<typeof processImportCore>[0], token?: string, signal?: AbortSignal) =>
    runWithCorrelationId(job.data.correlationId ?? job.data.outboxEventId, () => processImportCore(job, token, signal));
  const worker = new Worker('tb-import', processImport, {
    connection: redisConnectionOptions(process.env.REDIS_URL!, 'worker'),
    ...trialBalanceWorkerOptions,
  });
  const reportRedisState = (up: boolean, code = 'REDIS_CONNECTION_ERROR') => {
    const previous = metrics.dependencyState('redis');
    metrics.setDependency('redis', up ? 'up' : 'down');
    const state = up ? 'up' : 'down';
    if (previous === state) return;
    const event = { event: 'dependency.health_transition', owner: queueOwner, dependency: 'redis', state, code, action: up ? undefined : 'Restore Redis; durable PostgreSQL outbox jobs remain available for automatic retry.' };
    if (up && previous === 'down') console.info(JSON.stringify(event));
    else if (!up) console.error(JSON.stringify(event));
  };
  worker.on('error', error => { metrics.recordQueueOutcome('tb-import', 'error'); reportRedisState(false, safeQueueErrorCode(error)); });
  worker.on('failed', (job, error) => {
    metrics.recordQueueOutcome('tb-import', 'failed');
    console.error('Trial-balance worker delivery failed', JSON.stringify(queueDeliveryFailure('tb-import', job, error)));
  });
  worker.on('completed', () => metrics.recordQueueOutcome('tb-import', 'completed'));
  worker.on('stalled', () => metrics.recordQueueOutcome('tb-import', 'stalled'));

  const deadlineProcessorCore = createScheduledDeadlineProcessor(
    { [COMPLIANCE_ARCHIVE_LOCK_EVENT]: enforceComplianceArchiveDeadline },
    () => app.get(CLOCK).now(),
  );
  const deadlineProcessor = (job: Parameters<typeof deadlineProcessorCore>[0]) =>
    runWithCorrelationId(job.data.correlationId ?? job.data.outboxEventId, () => deadlineProcessorCore(job));
  const deadlineWorker = new Worker('scheduled-deadlines', deadlineProcessor, {
    connection: redisConnectionOptions(process.env.REDIS_URL!, 'worker'),
    ...trialBalanceWorkerOptions,
  });
  deadlineWorker.on('error', error => { metrics.recordQueueOutcome('scheduled-deadlines', 'error'); reportRedisState(false, safeQueueErrorCode(error)); });
  deadlineWorker.on('failed', (job, error) => {
    metrics.recordQueueOutcome('scheduled-deadlines', 'failed');
    console.error('Deadline worker delivery failed', JSON.stringify(queueDeliveryFailure('scheduled-deadlines', job, error)));
  });
  deadlineWorker.on('completed', () => metrics.recordQueueOutcome('scheduled-deadlines', 'completed'));
  deadlineWorker.on('stalled', () => metrics.recordQueueOutcome('scheduled-deadlines', 'stalled'));

  queue.on('error', error => { metrics.recordQueueOutcome('tb-import', 'error'); reportRedisState(false, safeQueueErrorCode(error)); });
  deadlineQueue.on('error', error => { metrics.recordQueueOutcome('scheduled-deadlines', 'error'); reportRedisState(false, safeQueueErrorCode(error)); });
  const refreshQueueMetrics = async () => {
    const entries = [[queue, 'tb-import'], [deadlineQueue, 'scheduled-deadlines']] as const;
    for (const [target, name] of entries) {
      try {
        const sampledAtMs = Date.now();
        const [counts, paused] = await Promise.all([
          target.getJobCounts('waiting', 'active', 'delayed', 'failed'),
          target.isPaused(),
        ]);
        const waiting = await target.getWaiting(0, 99);
        const oldestTimestamp = waiting.reduce((oldest, job) => Math.min(oldest, job.timestamp), Number.POSITIVE_INFINITY);
        metrics.setQueueSnapshot(name, {
          sampledAtMs, paused,
          waiting: counts.waiting ?? 0,
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
          failed: counts.failed ?? 0,
          oldestWaitingAgeSeconds: Number.isFinite(oldestTimestamp) ? Math.max(0, Date.now() - oldestTimestamp) / 1_000 : 0,
          oldestActiveAgeSeconds: await sampleOldestActiveAge(target, counts.active),
        });
        reportRedisState(true);
      } catch (error) {
        reportRedisState(false, safeQueueErrorCode(error));
        metrics.recordQueueOutcome(name, 'error');
      }
    }
  };
  const queueMetricsTimer = setInterval(() => { void refreshQueueMetrics(); }, 15_000);
  queueMetricsTimer.unref();
  void refreshQueueMetrics();

  // Keep reconciliation monitoring independent of Redis and outbound delivery configuration.
  let uncertaintyInFlight: Promise<void> | undefined;
  const refreshUncertainty = () => uncertaintyInFlight ??= sampleUncertainOutcomes(db, metrics)
    .catch(() => {
      console.error(JSON.stringify({ event: 'uncertain_outcomes.sample_failed', owner: queueOwner,
        action: 'Check PostgreSQL and sample freshness before interpreting counts. See docs/runbooks/queue-monitor.md.' }));
    }).finally(() => { uncertaintyInFlight = undefined; });
  let bindingsInFlight: Promise<void> | undefined;
  const refreshBindings = () => bindingsInFlight ??= sampleRepositoryBindings(db, metrics)
    .catch(() => {
      console.error(JSON.stringify({ event: 'repository_bindings.sample_failed', owner: queueOwner,
        action: 'Check PostgreSQL access and repository binding sample freshness. See docs/runbooks/queue-monitor.md.' }));
    }).finally(() => { bindingsInFlight = undefined; });
  let archiveInFlight: Promise<void> | undefined;
  const refreshArchive = () => archiveInFlight ??= sampleArchiveDeadlines(db, metrics, COMPLIANCE_ARCHIVE_LOCK_EVENT, COMPLIANCE_ARCHIVE_LOCK_DAYS)
    .catch(() => {
      console.error(JSON.stringify({ event: 'archive_deadlines.sample_failed', owner: queueOwner,
        action: 'Check PostgreSQL access and archive sample freshness. See docs/runbooks/queue-monitor.md#archive-deadlines.' }));
    }).finally(() => { archiveInFlight = undefined; });
  const refreshObservations = () => {
    void refreshArchive();
    void refreshUncertainty();
    void refreshBindings();
  };
  const observationTimer = setInterval(refreshObservations, 60_000);
  observationTimer.unref();
  refreshObservations();

  let relayInFlight: Promise<void> | undefined;
  let sweepInFlight: Promise<void> | undefined;
  let notificationInFlight: Promise<void> | undefined;
  let deadlineScanInFlight: Promise<void> | undefined;
  let publishing = false;
  const relay = async () => {
    if (publishing) return;
    publishing = true;
    try {
      const result = await dispatchPendingOutbox(async dispatch => {
        await runWithCorrelationId(dispatch.data.correlationId, async () => {
          const targetQueue = dispatch.queue === 'tb-import' ? queue : deadlineQueue;
          try {
            await publishWithTimeout(() => targetQueue.add(dispatch.name, dispatch.data, {
              jobId: dispatch.jobId,
              ...durableQueueJobOptions,
            }));
            reportRedisState(true);
          } catch (error) {
            reportRedisState(false, safeQueueErrorCode(error));
            metrics.recordQueueOutcome(dispatch.queue, 'error');
            console.error(JSON.stringify({ event: 'queue.publish_failed', owner: queueOwner, queue: dispatch.queue, correlationId: dispatch.data.correlationId, errorCode: safeQueueErrorCode(error), action: 'PostgreSQL outbox intent will be retried by the next relay pass.' }));
            throw error;
          }
        });
      });
      if (result.claimed) console.log('Outbox relay', JSON.stringify(result));
    } catch {
      console.error('Outbox relay pass failed; PostgreSQL intent remains available for recovery');
    } finally {
      publishing = false;
    }
  };
  const relayOnce = () => relayInFlight ??= relay().finally(() => { relayInFlight = undefined; });
  const timer = setInterval(() => { void relayOnce(); }, 1_000);
  void relayOnce();

  let scanningDeadlines = false;
  const scanDeadlines = async () => {
    if (scanningDeadlines) return;
    scanningDeadlines = true;
    try {
      const result = await enqueueDueDeadlines({ now: app.get(CLOCK).now(), batchSize: 50 });
      if (result.scanned) console.log('Deadline scanner', JSON.stringify(result));
    } catch {
      // Due intents remain in PostgreSQL and will be picked up by the next bounded scan.
      console.error('Deadline scan failed; durable deadlines remain available for recovery');
    } finally {
      scanningDeadlines = false;
    }
  };
  const scanDeadlinesOnce = () => deadlineScanInFlight ??= scanDeadlines().finally(() => { deadlineScanInFlight = undefined; });
  const deadlineTimer = setInterval(() => { void scanDeadlinesOnce(); }, 15_000);
  void scanDeadlinesOnce();

  const notificationProvider = configuredGraphMailProvider();
  const dispatchNotifications = async () => {
    try {
      const result = await dispatchPendingNotifications(notificationProvider);
      if (result.claimed || result.unknown) console.log('Notification dispatch', JSON.stringify(result));
    } catch {
      // Never log a provider body, recipient, message body, token, or credential.
      console.error('Notification dispatch pass failed; durable PostgreSQL intent remains available');
    }
  };
  const dispatchNotificationsOnce = () => notificationInFlight ??= dispatchNotifications().finally(() => { notificationInFlight = undefined; });
  const notificationTimer = setInterval(() => { void dispatchNotificationsOnce(); }, 2_000);
  void dispatchNotificationsOnce();

  // Queued proposal, receipt and voucher emails (source CommercialMailDeliveryHandler). One email per pass.
  let commercialMailInFlight: Promise<void> | undefined;
  const deliverCommercialMail = async () => {
    try {
      const result = await app.get(CommercialMailDeliveryService).deliver(notificationProvider);
      if (result.claimed || result.unknown) console.log('Commercial mail delivery', JSON.stringify(result));
    } catch {
      // Never log a provider body, recipient, message body, token, or credential.
      console.error('Commercial mail delivery pass failed; queued emails remain in PostgreSQL');
    }
  };
  const deliverCommercialMailOnce = () => commercialMailInFlight ??= deliverCommercialMail().finally(() => { commercialMailInFlight = undefined; });
  const commercialMailTimer = setInterval(() => { void deliverCommercialMailOnce(); }, 5_000);
  void deliverCommercialMailOnce();

  // Sign-in links of client contacts. One e-mail per pass.
  let loginMailInFlight: Promise<void> | undefined;
  const sendLoginLinkOnce = () => loginMailInFlight ??= app.get(ClientLoginMailService).deliver(notificationProvider).then(pass => {
    if (pass.sent || pass.refused || pass.unknown) console.log('Client login links', JSON.stringify(pass));
  }).catch(() => { console.error('Client login link pass failed; requested links remain in PostgreSQL'); })
    .finally(() => { loginMailInFlight = undefined; });
  const loginMailTimer = setInterval(() => { void sendLoginLinkOnce(); }, 5_000);
  void sendLoginLinkOnce();

  // Discover the sealed period sources retained in PostgreSQL. Only one local scan at a time.
  let validationInFlight: Promise<void> | undefined;
  const validateOnce = () => validationInFlight ??= validatePendingPeriods().then(() => calculatePendingProofs()).then(() => calculatePendingPackages()).then(() => undefined)
    .catch(() => { console.error('Accounting validation failed. Queued operations remain available.'); })
    .then(() => processNativeTaskReminderPass().catch(() => {
      console.error('Local task reminder pass failed. Reviewed requests remain queued.');
    }))
    .then(() => undefined)
    .finally(() => { validationInFlight = undefined; });
  const validationTimer = setInterval(() => { void validateOnce(); }, 5000);
  void validateOnce();

  let renderInFlight: Promise<void> | undefined;
  const renderOnce = () => renderInFlight ??= app.get(StatementRenderService).renderNext().then(() => undefined)
    .catch(() => { console.error('Statement rendering pass failed. Queued requests remain available.'); })
    .finally(() => { renderInFlight = undefined; });
  const renderTimer = setInterval(() => { void renderOnce(); }, 2000);
  void renderOnce();

  // Microsoft 365 folders for activated engagements (docs/parity C03 and D-P58), only once the selected-site check is configured.
  let workspaceInFlight: Promise<void> | undefined;
  const provisionWorkspacesOnce = () => workspaceInFlight ??= app.get(WorkspaceProvisioningService).provisionPending().then(pass => {
    if (pass.queued || pass.completed || pass.failed || pass.retried) console.log('Microsoft 365 workspaces', JSON.stringify(pass));
  }).catch(() => { console.error('Microsoft 365 workspace provisioning pass failed; queued operations remain available for the next pass'); })
    .finally(() => { workspaceInFlight = undefined; });
  const workspaceTimer = selectedSiteConfig(process.env) ? setInterval(() => { void provisionWorkspacesOnce(); }, 15_000) : undefined;

  // Automatic fee invoice drafts (docs/parity D-P16 and D-P83), off by default: queue eligible milestones, then draft queued ones.
  // Each pass asks again which firms want them, so a Partner's order counts without a restart.
  const feeDiscoveries = new Map<string, ReturnType<typeof feeInvoiceDiscovery>>();
  let feeDraftInFlight: Promise<void> | undefined;
  const draftFeeInvoices = async () => {
    try {
      for (const policy of await standingPolicies(db)) {
        const discovery = feeDiscoveries.get(policy.firmId) ?? feeInvoiceDiscovery();
        feeDiscoveries.set(policy.firmId, discovery);
        const queued = await discovery.enqueue(policy), drafted = await runFeeInvoiceDrafts(policy);
        if (queued || drafted.completed || drafted.blocked || drafted.retried) console.log('Fee invoice drafts', JSON.stringify({ queued, ...drafted }));
      }
    } catch {
      console.error('Fee invoice drafting pass failed; queued operations remain available for the next pass');
    }
  };
  const draftFeeInvoicesOnce = () => feeDraftInFlight ??= draftFeeInvoices().finally(() => { feeDraftInFlight = undefined; });
  const feeDraftTimer = setInterval(() => { void draftFeeInvoicesOnce(); }, 30_000);
  void draftFeeInvoicesOnce();

  // Unreferenced uploads are cleaned only after a grace period, and Graph evidence is never deleted.
  const sweepOnce = () => {
    sweepInFlight ??= Promise.all([
      app.get(UploadSweepService).sweep({ olderThanMinutes: 60 }),
      app.get(ExpenseReceiptService).sweep({ staleCleaningMinutes: 60 }),
      sweepUnfinishedDocumentTemplateAssetUploads({ olderThanMinutes: 60 }),
    ])
      .then(([fieldwork, practice, templates]) => {
        if (fieldwork.scanned || practice.scanned || templates.scanned) console.log('Upload sweep', JSON.stringify({
          fieldwork: { scanned: fieldwork.scanned, cleaned: fieldwork.cleaned, reviewRequired: fieldwork.reviewRequired },
          practice: { scanned: practice.scanned, cleaned: practice.cleaned, reviewRequired: practice.reviewRequired },
          templateAssets: { scanned: templates.scanned, cleaned: templates.cleaned, reviewRequired: templates.reviewRequired },
        }));
      })
      .catch(() => console.error('Upload sweep failed'))
      .then(() => { sweepInFlight = undefined; });
  };
  // Recover stale upload stages promptly after a worker restart; the sweepers claim rows
  // atomically and enforce their own grace periods before any provider deletion.
  void sweepOnce();
  const sweepTimer = setInterval(sweepOnce, 600_000);

  const shutdown = onceAsync(async () => {
    clearInterval(timer);
    clearInterval(queueMetricsTimer);
    clearInterval(observationTimer);
    clearInterval(deadlineTimer);
    clearInterval(sweepTimer);
    clearInterval(validationTimer);
    clearInterval(renderTimer);
    clearInterval(notificationTimer);
    clearInterval(commercialMailTimer);
    clearInterval(loginMailTimer);
    clearInterval(feeDraftTimer);
    if (workspaceTimer) clearInterval(workspaceTimer);
    await Promise.allSettled([uncertaintyInFlight, bindingsInFlight, archiveInFlight, relayInFlight, renderInFlight, validationInFlight, sweepInFlight, notificationInFlight, commercialMailInFlight, loginMailInFlight, deadlineScanInFlight, feeDraftInFlight, workspaceInFlight].filter((job): job is Promise<void> => !!job));
    // close() stops new claims and waits for the current import to reach its transaction boundary.
    await Promise.all([worker.close(), deadlineWorker.close()]);
    await Promise.all([queue.close(), deadlineQueue.close()]);
    await new Promise<void>(resolve => metricsServer.close(() => resolve()));
    await db.$disconnect();
    await app.close();
  });
  registerWorkerShutdown(process.once.bind(process), shutdown, () => {
    console.error('Worker shutdown failed');
    process.exitCode = 1;
  });
}
