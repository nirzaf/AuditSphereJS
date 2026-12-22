# T041 handoff — operational observability

## Identity

Task ID: T041

Requirement IDs: R002, R072

Implementing commit/branch: `main` (commit pending)
Status: DONE

## Intended and delivered outcome

HTTP requests receive a validated correlation ID and establish it in async context. The ID is carried into audit writes, Trial Balance and scheduled-deadline operation/outbox records, BullMQ payloads and worker execution, then into Graph, RustFS/S3 and ClamAV provider operations. PostgreSQL remains authoritative. API and worker expose authenticated Prometheus metrics with bounded labels for API latency, queue outcomes/backlog age, dependencies, event-loop delay and PostgreSQL pool occupancy. PostgreSQL failure is unready; optional Redis failure is degraded with recovery guidance. Legacy v1 queue messages remain readable and derive correlation from their stable outbox ID.

No business workflow, provider permission, dependency or production deployment was added. `.zcodeignore` was present as unrelated untracked content and was left untouched. `visual-prototype-simulation/` is excluded from this task and all intended commit paths.

## Files and contracts

- `.env.example`, `.env.production.example`, `scripts/setup-local.mjs`, `packages/server/src/platform/config.ts` — generated metrics-token configuration, host/port settings, production requirement and silent local credential setup.
- `apps/api/src/http-security.ts`, `apps/api/src/main.ts`, `apps/api/tests/shell.test.ts` — correlation request IDs, Fastify redaction/latency hooks, readiness response and bearer-protected `/health/metrics`.
- `packages/server/src/platform/observability/{correlation,logging,metrics,metrics-http}.ts`, `packages/server/src/index.ts` — async correlation context, log-field sanitization, bounded Prometheus collector, constant-time scrape-token check and server exports.
- `packages/server/src/platform/runtime.ts`, `packages/server/src/platform/db.ts`, `packages/server/src/platform/realtime/redis-transport.ts` — PostgreSQL/Redis readiness, database pool metrics, safe dependency alerts and Redis realtime degradation.
- `packages/server/src/platform/audit.ts`, `packages/server/src/platform/outbox.ts`, `packages/server/src/platform/scheduler.ts`, `packages/server/src/worker.ts` — request-to-operation/outbox/job/worker correlation and queue health metrics.
- `packages/server/src/platform/graph-storage.ts`, `packages/server/src/platform/storage.ts`, `packages/server/src/platform/clamav.ts` — correlated Graph, RustFS/S3-compatible and scanner calls with allow-listed provider outcomes and safe recovery logs.
- `packages/server/src/platform/README.md`, `docs/tasks/03-platform/T041-platform-observability.md`, `docs/IMPLEMENTATION-STATUS.md`, `docs/guides/13-execution-ledger.md` — operating invariants, task scope, status and reviewed completion record.
- `packages/contracts/src/index.ts`, `packages/contracts/schema.json`, `packages/contracts/openapi.json` — readiness contract and generated schema/OpenAPI updates.
- `prisma/schema.prisma`, `prisma/migrations/202610040009_operational_observability/migration.sql` — nullable, checked correlation columns on durable operation/outbox/deadline records and an outbox correlation index.
- `scripts/verify-task.mjs`, `packages/server/tests/observability.test.ts`, `packages/server/tests/outbox.test.ts`, `packages/server/tests/scheduler.test.ts`, `packages/server/tests/rustfs-isolation.integration.ts`, `tests/config.test.ts`, `tests/document-version.integration.ts`, `tests/graph-storage.test.ts`, `tests/outbox.integration.ts` — the recorded task recipe and invariant/provider/integration coverage.

The migration only adds nullable correlation fields and an index. Existing rows remain valid; legacy queue envelopes use their stable outbox UUID. No direct dependency or lockfile changes.

## Dependency evidence

No dependency changes. Native `AsyncLocalStorage`, `perf_hooks`, Fastify/Pino redaction, PostgreSQL pool metrics and the existing Redis/BullMQ/Graph/RustFS/ClamAV adapters are used. No OpenTelemetry exporter was added.

## Decisions

No T041-specific pending D01–D12 policy decision applies. User-selected Microsoft Entra/Graph and SharePoint/OneDrive provider decisions remain unchanged.

## Executed verification

| Command / test | Tested artifact and fixture | Actual result / exit status | Evidence |
| :--- | :--- | :--- | :--- |
| `pnpm verify:task -- T041` | Exact task recipe: server build, generated contract/OpenAPI checks, configuration, observability, API security/shell, outbox/scheduler contracts, Graph storage, PostgreSQL + Redis outbox, RustFS integration and boundaries | PASS, exit 0; 36 focused Vitest tests, PostgreSQL/Redis outbox integration 1/1, RustFS integration 1/1 | Terminal output in this task; test image pins in test sources |
| PostgreSQL/Redis trace inside T041 recipe | PostgreSQL 18.6 Testcontainer and Redis 8.10 immutable test image | PASS; same correlation ID asserted from request command context through persisted operation/outbox/job, worker context and completed operation | `tests/outbox.integration.ts` |
| RustFS trace inside T041 recipe | Two isolated RustFS Testcontainers using the repository-pinned RustFS image | PASS; object upload/read/delete exercised under an async correlation context; provider health/metrics asserted | `packages/server/tests/rustfs-isolation.integration.ts` |
| `pnpm verify:affected` | Boundary checks, server and test TypeScript, Angular production build, Vitest | PASS, exit 0; 137 Vitest tests; Angular production bundle generated | Build/test output in this task |
| `pnpm lint` | ESLint and module/browser boundaries | PASS, exit 0 | Command output in this task |
| `pnpm contracts:generate`, `pnpm openapi:generate`, `pnpm contracts:check` | Runtime schemas and API decorator contract | PASS; generated artifacts match | Command output in this task |
| `pnpm setup:local` | Existing ignored local `.env` | PASS; added missing observability settings without printing credentials | Safe command output in this task |
| `git diff --check` | Reviewed T041 diff | PASS, exit 0; Git reported the repository's existing LF-to-CRLF working-copy notices | Command output in this task |

The exact task recipe discovered and passed: config 6/6; observability 5/5; API security 5/5; API shell 3/3; outbox contract 4/4; scheduler contract 3/3; Graph storage 10/10; two real-service integration cases 1/1 each. API shell verified metrics authorization failure and success, no-store text response and generated metrics. Unit assertions cover redaction, fixed-cardinality metric labels, correlation validation, and PostgreSQL-unready/Redis-degraded recovery actions.

## Acceptance criteria

- **AC1 PASS:** The PostgreSQL + Redis integration starts a scoped operation inside a known correlation context; the durable operation/outbox/job preserve it, the worker observes it, and the completed operation retains it. API shell tests independently prove validated request correlation and the protected metrics route. Graph and RustFS provider tests exercise correlation context and provider request IDs.
- **AC2 PASS:** Fastify/Pino redacts request URLs, bodies and credential/evidence fields; the recursive structured-log sanitizer test proves token/password/evidence values are replaced. Provider/worker failures log only safe correlation IDs, allow-listed error codes and actionable recovery text. No secret or evidence payload is placed in metric labels or emitted by setup commands.
- **AC3 PASS:** Readiness tests prove PostgreSQL outage returns `unready`, while a healthy database and failed Redis returns `degraded`; both include safe, actionable recovery guidance. Provider and queue failure paths record bounded metrics and dependency transitions.

Limitations: metrics are process-local counters/gauges and reset on restart; an external Prometheus-compatible collector must scrape the authenticated endpoints. Live Microsoft Graph tenant acceptance was not repeated because it is not required by T041; Graph HTTP behavior is unit-tested and RustFS is exercised against real isolated containers. No deployment or provider permission changes occurred.

## Recovery and authorization

The schema change is additive and existing records remain readable. Previous v1 BullMQ messages without `correlationId` remain accepted using the outbox UUID, avoiding a queue flush or forced coordinated restart. Redis is optional for readiness; queued intents stay durable in PostgreSQL for retry. No production migration, data repair, merge or deployment was performed. The existing user instruction authorizes regular direct pushes to `main`; CI will be checked after push.

## Review and next task

Reviewer: Codex implementation review

Review result: All T041 acceptance criteria checked against code and tests; focused task, affected, lint and diff checks pass.

Open blockers: Hosted Actions for the implementation commit is pending push; live M365 provider acceptance is outside T041.

Next eligible task by dependency order: T042 — build deterministic Trial Balance fixtures and a test-only engagement seed.
Stop after this task; do not implement the next feature without assignment.

## CI failure follow-up — 2026-10-04

The first hosted run for the observability implementation (`38ac6990cbedffb444cb013e51959bb7b204cfbb`, [Actions run 37228375653](https://github.com/nirzaf/AuditSphereJS/actions/runs/37228375653)) passed static, unit, e2e, image and one integration shard. Two integration shards exposed the same test-isolation regression: importing `operationalMetrics` from the `@auditsphere/server` root barrel in `apps/api/src/http-security.ts` eagerly loaded the database module before document upload/download tests pointed it at their Testcontainers database. Their fixed development-fixture UUID then collided with the already seeded local application database.

Correction: the server package now exports the side-effect-free metrics module at `@auditsphere/server/observability/metrics`, and the API security layer imports that narrow entry point instead of the server barrel. Production HTTP metrics behavior is unchanged. The observed regression was reproduced before the fix and both document integration tests passed after it.

| Follow-up command | Actual result |
| :--- | :--- |
| `pnpm exec node --import tsx --test apps/api/tests/document-download.integration.ts` | PASS, 1/1; disposable PostgreSQL container and full authorized/denied download path |
| `pnpm exec node --import tsx --test apps/api/tests/document-upload.integration.ts` | PASS, 1/1; disposable PostgreSQL container, malware scanner fixture and full upload/finalization path |
| `pnpm verify:task -- T041` | PASS, exit 0; full recorded recipe including PostgreSQL/Redis outbox, RustFS isolation and boundaries |
| `pnpm verify:affected` | PASS, exit 0; server/test typecheck, Angular production build and 137 unit tests |
| `pnpm lint` | PASS, exit 0 |
| `git diff --check` | PASS, exit 0 |

Hosted Actions for the correction is pending push; the successful result will be appended after the run completes. `.zcodeignore` remains unrelated untracked content and was not staged. `visual-prototype-simulation/` remains excluded.

## Hosted verification result — 2026-10-04

Correction and the already-committed work on the current `main` branch were pushed at `1700063f653ffe831a71f3f4b0e726f059979d37`. [GitHub Actions run 37229786868](https://github.com/nirzaf/AuditSphereJS/actions/runs/37229786868) completed with `success` for that exact SHA: static, unit, e2e, all three PostgreSQL integration shards, Linux compatibility image and `publish-web-assets` all passed. The two shards containing document upload and document download both pass after the metrics-import isolation fix. The workflow published its labelled non-production web asset; it performed no application deployment.

The local `main` branch and `origin/main` both resolve to `1700063f653ffe831a71f3f4b0e726f059979d37`. `.zcodeignore` is still untracked and excluded from commits; no path under `visual-prototype-simulation/` is present in the pushed commits. The previous “pending push/hosted Actions” note above records the state before this result and is now resolved.

## 2026-12-21 — Queue sample freshness

At 91aea7a5 the worker exposed its last Redis counts indefinitely after a failed read. The worker now timestamps each queue before reading counts and waiting jobs. OperationalMetrics publishes the start time only for a successful snapshot and ignores earlier or invalid samples. The timestamp remains absent until first success. No queue writes, contracts, schema, permissions, polling frequency or new labels changed. See the [triage instructions](../../runbooks/queue-monitor.md).

Bun 1.5.0 on the local synthetic fixtures. `bun test packages/server/tests/observability.test.ts` passed 5 tests before and 6 after (35 assertions), covering missing, independent, delayed, invalid and recovered samples. `bun --bun run verify:task -- T041` passed all 40 tests, server compilation, contracts and boundaries including outbox reconciliation and RustFS isolation. `bun scripts/run-bun-tests.ts --integration tests/queue-runtime.integration.ts` passed in 12.25s on Redis 8.10. This checks queue behavior separately from the metric assertions. A deployed scrape, clock synchronization, freshness threshold and alert acknowledgement remain unverified.

## OPS-04 · Uncertain outcomes · 2026-12-21

Baseline `d37fa348`, Bun 1.5.0, synthetic PostgreSQL 18.6 and disposable Redis and RustFS. The existing worker logged individual failures but lacked a current count after restart. The new observability sampler reads three aggregate counts in one SQL statement. Worker startup and a non-overlapping 60-second timer feed the protected registry. Shutdown stops the timer and waits for the active read. Fixed source labels carry no identifying data. Failed reads leave the previous observation and timestamp intact.

- The new metric test first failed with the absent snapshot method. `bun --bun run verify:task -- T041` then passed including eight observability tests, API security, outbox recovery and RustFS isolation. The expired external operation counted once without an automatic resend.
- `bun scripts/run-bun-tests.ts --integration tests/notifications.integration.ts apps/api/tests/commercial-mail-delivery.integration.ts` passed three tests. Fresh registries read one uncertain engagement message and zero after reconciliation. Commercial counts were zero after definite rejection, one after ambiguous submission and two after lease expiry.
- `bun scripts/parity/rehearse-upgrade.ts` first failed with PostgreSQL 42501 reading CommercialNotification as auditsphere_worker. Added local SELECT on deliveryState only. The rerun passed 108 to 327 migrations, replay, both isolated restores and the worker aggregate. Separate reads of recipient, subject and body and a delivery-state update were denied.

No schema, message dispatch or API contract changes. Reverting the worker loses the new metrics. Review the local column grant separately before removing it. The [runbook](../../runbooks/queue-monitor.md#uncertain-external-outcomes) covers sampling gaps, triage and deployment checks. These fixtures exercised the query and rendering directly. Worker timer cadence, external collection, production-scale query latency, pager receipt and live Graph effects remain unverified.

Final local checks passed with the role change. `bun --bun run lint`, `bun --bun run verify:affected` (622 tests in 127 files, both Angular production builds and TypeScript checks), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` exited successfully. No interactive UI changes.

## Worker metrics rehearsal

2026-12-21 · OPS-04 · baseline `4bc62cef` · Bun 1.5.0, PostgreSQL 18.6,
Redis 8.10 and RustFS in disposable containers. The direct registry tests
did not establish whether the compiled worker actually scraped and
recovered on schedule.

`bun --bun run monitor:rehearse` built the server and launched
`apps/worker/dist/main.js` with the locally provisioned worker role,
isolated settings, local S3 and disabled mail. The listener rejected missing
and incorrect bearer values with empty 401 responses. The authorized
no-store response showed one synthetic unresolved operation. Removing
delivery-state read access in the fixture produced the expected application
operations event and runbook reference. The first scheduled failure kept
the previous count and timestamp. After restoring access, the sample
reported two unresolved operations **120.00 seconds** after the initial
reading. SIGTERM exited with status zero. The preliminary run also measured
120.00 seconds. No administrative database access was supplied to the worker.

`bun --bun run verify:task -- T041`, `bun --bun run lint`,
`bun --bun run verify:affected` (622 tests, 127 files, both Angular builds),
`bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check`
and `bun scripts/verify-ci-workflow.ts` passed.

The new script and package command can be removed without a migration
or runtime change. The rehearsal covers metrics and shutdown only. It does
not qualify unrelated worker jobs, production query cost, independent
scrape scheduling, alert delivery or acknowledgement. See the
[runbook](../../runbooks/queue-monitor.md#rehearse-worker-sampling-and-recovery).

## 2026-12-22 · OPS-04 selected-site binding observations

Base `5fe924f1`. The worker now samples the current recorded repository
bindings once a minute through platform observability. Sampling is read-only
and independent of the existing uncertainty query. The protected registry
retains the last completed sample, reports only fixed conditions, and omits
the oldest verified timestamp if no recorded test is currently successful.
The [runbook](../../runbooks/queue-monitor.md#selected-site-repository-bindings)
covers interpretation, owner actions and the limits of database observations.

Bun 1.5.0 and isolated PostgreSQL 18.6 with simulated Graph. The baseline
passed eight observability tests and the workspace fixture. No new migration,
permission, Graph call or API contract. Revert worker and metrics changes
together and remove dependent scrape rules on rollback.

- `bun test packages/server/tests/observability.test.ts` passed 9 tests, including rejected invalid or older observations, absence of private error text and removal of the last verified timestamp.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-workspace-provisioning.integration.ts` passed in 29.65s. One successful binding, a failed probe, a newer draft and a temporary active connection replacement yielded drift counts of 0, 0, 0 and 2. Rolling back the replacement restored zero drift and retained one failure. Sampling made no simulated provider requests.
- `bun --bun run verify:task -- T041`, `bun --bun run lint`, `bun --bun run verify:affected` (623 tests, type checks, server and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `bun --bun run build:server` and `bun scripts/parity/rehearse-worker-monitor.ts` passed with the compiled worker, restricted login, PostgreSQL, Redis and RustFS. Missing or incorrect scrape credentials received empty 401 responses. Consecutive one-minute permission failures affected each query separately. The uncertainty sample recovered at 120.00 seconds. The binding sample retained its original observation during its own failure and advanced again at the next scheduled check. SIGTERM exited cleanly.

No tenant or production action. Monitoring cannot certify a current remote grant. D08 operations thresholds, live tenant checks, independent scraping and production alert acknowledgement remain open.

## 2026-12-22 · OPS-04 release and freeze failures

Started at `5fdfe35a` and synced through `7ac9110c`. Bun 1.5.0, isolated
PostgreSQL 18.6, synthetic staff and local signing. The unmodified deliverables
and deadline suites passed. A forced release insert failure originally emitted
no stage event. The first deadline injection used the Prisma model name and
was corrected to the mapped table in the disposable database.

Reporting bundle assembly, governance release, manual lock, scheduled freeze
and the separate post-lock transaction identify their failure stage and
correlation ID. [Operations guidance](../../runbooks/queue-monitor.md#release-and-freeze-failures)
covers reconciliation. Ordinary HTTP refusals retain their original errors.
No migration, new permission, changed business rule or new response field.
Revert this application commit and remove dependent alert routing to roll back.

- `bun test packages/server/tests/observability.test.ts` passed 10 tests. The post-lock event was tested at the logging boundary only. No post-commit failure was forced.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts tests/compliance-archive-deadline.integration.ts` passed both fixtures. Temporary database checks forced failures at bundle insert, deadline insert and both freeze paths. Each emitted one event matching the exact allowed fields. Failed writes rolled back. Partner retry and authorized deadline rearm recovered. A stale digest returned 409 without an infrastructure event.
- `bun --bun run verify:task -- T041`, `bun --bun run lint`, `bun --bun run verify:affected` (624 unit tests, type checks, server and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

No browser surface changed. Production routing, acknowledgement, external
provider failures and staging load remain open. No deployment or live action.

## 2026-12-22 · OPS-04 · Unresolved archive deadlines

Baseline 32b7f8fd. Failure events identified individual attempts but left
operations without a current count of overdue files. The worker now samples
one PostgreSQL snapshot each minute with the existing worker role, queue
observation timer and protected metrics listener. It counts each countdown
engagement once. The earliest enforcement deadline controls overdue status.
The latest enforcement attempt determines failure. An active hold can overlap
a failed attempt. Missing schedules have their own count. No evidence values
or identifiers are metric labels. No migration or grant changes.

- Bun 1.5.0 `bun --bun run build:server`, `bun test packages/server/tests/observability.test.ts` and `bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts` passed at baseline and after the change. The unit suite increased from 10 to 11 tests. PostgreSQL 18.6 covered one millisecond before cutoff, exact cutoff, hold deferral, failure, authorized rearm, retained attempts and committed freeze. Rearm cleared the failed flag while preserving the original overdue time. The freeze cleared the overdue count and oldest timestamp.
- `bun --bun run verify:task -- T041` passed including API security, scheduler, outbox, storage isolation and boundaries. Lint, verify:affected (both Angular builds, type checks and 626 Bun tests), contracts:check, traceability and CI workflow checks passed.

[Operator guidance](../../runbooks/queue-monitor.md#archive-deadlines) describes
stale scrapes, role ownership and reconciliation. This worker-only change has
no browser surface. Production alert routing, acknowledgement, external
monitoring and staging load remain open. To roll back, remove dependent alert
rules and revert this worker change. Preserve all schedules and attempts.

`bun --bun run monitor:rehearse` passed on loopback with disposable
PostgreSQL, Redis and RustFS. The authenticated scrape showed zero missing
deadlines before access loss. A denied hold-column read kept the counts
and timestamp intact and emitted the bounded failure event. After permission
restoration the second minute tick detected one missing schedule. Uncertainty
recovered in 120.00 seconds, binding sampling recovered independently and
SIGTERM exited cleanly.

## 2026-12-22 · OPS-04 active queue attempt age

The pinned [OPS-04 requirement](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1212-L1216) calls for monitoring old jobs. The previous waiting-age gauge did not say whether an active job was taking too long. On base `1c793c21`, the [queue monitor](../../runbooks/queue-monitor.md) now samples the oldest current attempt among up to 25 active jobs per queue from BullMQ `processedOn`, not the original enqueue timestamp. Zero means an idle observation. Inconsistent counts and missing or future attempt timestamps do not publish an age. Counts and sample timestamps remain visible, and a failed Redis read retains the last successful sample. No payload or job identifier is added to metric labels.

The pinned isolated Redis integration passed in 11.17 seconds. A real active job was deliberately held with no waiting jobs and an enqueue time five minutes earlier. The test clock read 60.125 seconds since the stored attempt start, then the job completed normally and the age returned to zero. Focused unit checks cover the 25-job bound, incomplete samples, an absent metric and old samples. `verify:affected` passed 630 tests, strict checks and both Angular production builds; lint, contracts, fresh TypedSQL, dependency audit, traceability and workflow inventory also passed. The compiled worker rehearsal passed in 191 seconds with disposable PostgreSQL, Redis and RustFS. The protected startup scrape reported zero for both idle queues, missing or wrong credentials still returned empty 401s, and the existing separate failure, recovery and shutdown checks passed.

This does not measure the oldest attempt outside the sample or establish a live alert threshold, pager delivery or authority to retry. No queue, authentication or database policy changed. OPS-04 and AC-48 still require separate staging evidence.

## 2026-12-22 · OPS-04 · Pending release monitoring

Base 8c2a8870. The countdown-only sampler omitted reports still awaiting
release. Bun 1.5.0 server build, 11 observability tests and the PostgreSQL
deadline fixture passed at baseline. The new pre-release metric assertion
failed on the previous worker implementation.

Migration `202612220001_pending_release_monitor` provides a read-only
aggregate view of UTC approval days and counts. It matches the scoped
authorization version, opinion, approval and both report digests used by
the content guard. Unmatched rows have a null day. The worker uses the
existing archive observation time and signed-report day limit to distinguish
overdue and unverified engagements. The new metric contains only those two
fixed labels. The countdown series and its semantics remain unchanged.

- `bun test packages/server/tests/observability.test.ts` passed 11 tests with 87 assertions including malformed counts and stale sample rejection.
- `bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts` passed on PostgreSQL 18.6 in 31.01 s. One millisecond before day 60 the pending overdue count was zero. At the cutoff it was one. Final release moved the engagement into countdown. A sibling referencing the same approval was unverified.
- `bun --bun run migration:rehearse` passed 108 to 331 migrations, replay, both isolated restore points and reapplication with an existing worker role. This role could read the aggregate and was denied raw transition evidence and signed report bytes.
- `bun --bun run verify:task -- T041`, lint, verify:affected (both Angular builds, type checking, 630 Bun tests), contracts:check, CI workflow and traceability checks passed.

Apply the migration before rolling out the worker. For rollback revert the
worker and remove dependent alerts first. The additive view can remain.
No business data changes or browser surface. Live scraping, routing,
acknowledgement, production privileges and staging load remain unverified.

`bun --bun run monitor:rehearse` passed on isolated PostgreSQL, Redis and
RustFS with a newly provisioned worker role. The protected startup scrape
showed one unverified release. Failed reads preserved the counts and sample
time. Recovery at 120.00 seconds cleared the pending count and identified
one missing countdown schedule. The independent binding sample recovered
and SIGTERM shut the worker down cleanly.

## 2026-12-22 — Global queue pause visibility

Revision 2.3 OPS-04 and AC-48 require useful queue monitoring without granting
an operator new control. BullMQ moves waiting jobs into a separate list while
globally paused; zero waiting and active jobs did not establish that a queue
was open. The same protected worker snapshot now includes the observed global
pause state for each existing named queue. An invalid observation preserves the
last sample. Neither a zero pause flag nor the existing counts establish
end-to-end worker health or permission to resume.

On the initial `695a8e0bca91577824ef692368b5726842230c09` base, the compiled
worker without the change failed the new authenticated scrape assertion in
33.65 seconds. With the change, the isolated PostgreSQL, Redis and RustFS
rehearsal passed in 213.03 seconds: a paused empty import queue was distinct
from the open empty deadlines queue, the queue sample advanced while separate
database samples failed, and both queues were observed open after the fixture
resumed its disposable import queue. Missing and incorrect credentials still
returned empty 401s; stale database reads, subsequent recovery and worker
shutdown remained covered. The existing Redis queue-runtime integration
passed in 8.41 seconds, with strict and both production builds and 631 Bun
tests also green. No deployment settings, pause/resume control, threshold, or
staging/on-call acceptance changed.

## 2026-12-22 — Interrupted upload monitoring

Base `9c4daf36`, Bun 1.5.0, disposable PostgreSQL 18.6. The API HTTP hook
in `apps/api/src/http-security.ts` uses the existing matched upload policy
after envelope validation. Premature response close increments a label-free
counter in `platform/observability/metrics.ts` and emits a correlated warning
with an owner and [recovery guidance](../../runbooks/queue-monitor.md#interrupted-uploads).
No changes to access, rate limits, import decisions, migrations or HTTP contracts.

- `bun --bun run verify:task -- T041` passed, including protected API metrics, outbox reconciliation and RustFS isolation. The API shell test checked the initial zero count.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 88.97 s. The test observed one counter increment per disconnect across trial balance and general ledger lock waits and insert waits, then a multi-period interruption after one seal. Completed requests between cases did not increment it.
- Local JSON log inspection found five distinct warnings. Each correlation ID matched its Fastify request ID. The only other fields were event, owner, runbook, time, level, hostname and pid. None had a corresponding completed response log.
- `bun --bun run lint`, `bun --bun run verify:affected` (637 tests passed, both Angular builds and type checks), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

No UI change. These tests exercised real local socket closes after body receipt.
They do not prove detection of upstream proxy failures, every upload route,
or live alert delivery. Reverting this change removes the counter and warning
without changing receipts or requiring database rollback.

## Archive release conflicts

On 2026-12-22 at `46d3f20`, the observability suite passed 11 tests and
the PostgreSQL deadline fixture passed in 13.20 s. The engagement-wide
latest enforcement attempt can be a cancelled job for a different release
while Partner readiness still shows a failed freeze. The additional metric
assertion failed on the baseline in 10.12 s because no warning distinguished
those histories.

The worker now compares explicit release references in the existing
per-engagement window. It counts a countdown engagement once when they
disagree. This preserves the earliest deadline and latest attempt across the
engagement, including retained jobs. The metric does not identify which
release is correct. It needs no transition evidence and no new grants.
[Operators](../../runbooks/queue-monitor.md#archive-deadlines) should escalate
conflicts independently of overdue and failure counts. A rollback removes
the warning and requires manual reconciliation. No historical row changes.

With Bun 1.5.0, all 11 observability tests passed, including rejection of a
negative count and preservation of the last valid sample. The PostgreSQL
deadline integration passed in 19.96 s. An informational reference did not
raise a warning. A cancelled enforcement attempt for another release raised
one before and at the cutoff. The warning remained after a valid Partner
retry and cleared after the committed freeze. Neither release ID appeared
in the scrape.

The compiled worker rehearsal (`bun --no-env-file scripts/parity/rehearse-worker-monitor.ts`)
passed with the provisioned local worker on isolated PostgreSQL, Redis and
RustFS. The protected scrape rejected absent and invalid credentials. A
failed sample preserved its count and timestamp. On the second minute tick
the worker detected one missing deadline and one engagement with conflicting
references. The uncertainty sample recovered in 120.00 seconds, binding
observations recovered independently, queue pause and resume were visible
and SIGTERM shut down cleanly. This proves the aggregate read in the local
fixture. It does not verify automatic freeze permissions or production alerts.

Lint, verify:affected (641 unit tests, type checks and both Angular builds),
verify:task T041 including contracts, outbox and RustFS isolation,
traceability and CI workflow checks passed. No browser surface changed.
