# T037 — Role-routed notifications and auditable dispatch

## Identity

Task ID: T037
Requirement IDs: R009, R019, R023, R061, R081
Implementing branch: `main`
Status: DONE

## Intended and delivered outcome

Added a scoped in-app inbox and durable email dispatch boundary. Authorized source commands may create outbound intent in their PostgreSQL transaction; the worker sends only after commit. Role routing selects MD/GM for proposals, letters and deliverables; CFO/FD for invoices, receipts and fee notes; and audit liaison for PBC/confirmation events. Recipient snapshots are immutable, role-checked and normalized. The separate Graph mail adapter is opt-in and defaults to disabled.

The workflow records provider acceptance separately from recipient delivery, stores terminal delivery attempts and append-only creation/retry/reconciliation decisions, and marks ambiguous responses or expired send claims `UNKNOWN`. Unknown outcomes never enter automatic dispatch again. Manual retry is allowed only after definite failure; reconciliation requires an authorized capability, reason and evidence reference. PREPARER has no send/reconcile capability.

## Files and contracts

- `prisma/schema.prisma`; ordered migrations `202610040001_notification_dispatch`, `202610040004_notification_action_audit`, `202610040005_notification_snapshot_integrity` add inbox, outbound intent, delivery attempts, immutable human-action records and database guards. The intermediate migration `202610040002_practice_expense_settlements` and `202610040003_practice_expense_receipts` already existed in the ordered history.
- `packages/contracts/src/index.ts`, generated `packages/contracts/schema.json` and `packages/contracts/openapi.json` define inbox, outbound status, retry and reconciliation contracts.
- `packages/server/src/platform/notifications.ts` owns role routing, trusted contact snapshot validation, Graph Mail provider and database state transitions; `notifications-controller.ts` owns scoped HTTP inbox/outbound operations.
- `packages/server/src/platform/authorization.ts` adds the read/send/reconcile capability ceilings; `apps/api/src/main.ts` registers the controller; `packages/server/src/worker.ts` polls and dispatches after commit.
- `packages/server/scripts/provision-local-roles.ts` grants least-privilege access to the new API/worker tables.
- `.env.example`, `.env.production.example`, `docs/microsoft365/permission-matrix.md`, `application-configuration.md` and `current-tenant.md` state the disabled default and separate mail-only app boundary.
- `tests/notifications.integration.ts` exercises real PostgreSQL 18.6 constraints, authorization, routing, idempotency, concurrency, retry and unknown recovery. `scripts/verify-task.mjs` and `package.json` include the test in their owning runners.

No dependency was added. No `Mail.Send` permission, app registration or tenant data was changed. `visual-prototype-simulation/` and `.zcodeignore` were not included in the implementation scope.

## Dependency evidence

No dependency changes; current lockfile and T017 compatibility record apply.

## Decisions and open gates

Microsoft Graph was selected as the provider. Its actual mail permission was not granted. Email remains disabled until a separate mail-only app registration, sender mailbox, permission review/consent and credentialed live acceptance exist. The storage app credentials are never used for email.

The T053 client contact directory does not yet exist. T037 exposes a server-only input contract and validates that fixture contacts are active, verified, role-matched and permitted; no HTTP input can supply recipient email addresses. T053 will supply persisted contact rows through this boundary. This does not block T037's platform acceptance or authorize bypassing the future contact ownership boundary.

The Graph adapter interprets HTTP 202 as accepted by Graph, never delivered. If Graph omits `request-id`, the recorded client-request correlation UUID is retained. Live tenant send acceptance is unverified.

## Executed verification

| Command / test | Tested artifact and fixture | Actual result / exit status | Evidence |
| --- | --- | --- | --- |
| `pnpm db:generate` | Prisma 7.10 generated client | Passed | Local output |
| `pnpm db:migrate` | Local PostgreSQL 18.6; applied reviewed T037 migrations | Passed | Local output |
| `pnpm db:roles` | Local API/worker least-privilege grants | Passed | Local output |
| `pnpm contracts:generate` and `pnpm openapi:generate` | Zod contracts and Nest OpenAPI | Passed | Generated contract and OpenAPI files |
| `pnpm verify:task -- T037` | Fresh PostgreSQL 18.6 Testcontainers database; post-hardening, 2 notification tests | Passed, 2/2 | Task command output |
| `pnpm verify:affected` | Post-hardening boundaries, typecheck, production Angular build, 25 Vitest files | Passed, 114/114 Vitest tests | Task command output |
| `pnpm verify:all` | Lint, server/web builds, 114 Vitest, 73 Angular, PostgreSQL/Redis integration, Playwright | Passed before the final idempotency/claim serialization refinement; integration 44/44, E2E 10 passed / 2 live-only skipped. The task and affected gates were rerun after the refinement. | Full command output |
| `pnpm lint` | Repository ESLint and boundaries | Passed with 4 pre-existing unused-disable warnings under the excluded/untracked `visual-prototype-simulation/` tree | Full command output |
| `git diff --check` | Whitespace/error-marker check | Passed | Local output |

## Acceptance criteria

- AC1: verified with PostgreSQL fixtures for MD/GM deliverables, CFO/FD payment receipts and audit-liaison PBC requests.
- AC2: verified unique engagement/event identity, definite provider failure, same-row manual retry, and concurrent dispatch claiming. No duplicate outbound event is created.
- AC3: verified PREPARER rejection and absence of an outbound row.
- Additional invariant checks cover invalid provider configuration, rejected contact snapshots, app-only provider request correlation, stale claim to UNKNOWN, late-response fencing, reasoned retry, and evidence-linked reconciliation.

All tests used mocked Graph HTTP responses. The Microsoft tenant was not called.

## Recovery and authorization

Migrations were applied only to the local development database. No local-development or tenant business record was created; integration tests use disposable synthetic fixtures. Migrations are forward-only. A timeout, provider 5xx or expired claim is UNKNOWN and requires human review; only a definite rejection is eligible for reasoned retry. No deployment, permission consent, data reset or merge was authorized.

## Review and next task

Reviewer: Codex implementation review
Review result: T037 AC1–AC3 and the failure/recovery criteria pass. Graph provider coverage uses mocked HTTP; live Microsoft 365 mail permission and tenant acceptance remain a separate global gate.
Open blockers: no T037 blockers. Live Graph mail permission/acceptance remains open in the tenant integration scope.
Next dependency: T053 contact roles and routing preferences.

## 2026-12-20 · Notification outcome recovery after a database write failure

On base `d10e3a71` both existing notification tests passed. A new fault case
in `tests/notifications.integration.ts` reproduced an inconsistent outcome.
The simulated provider accepted a PBC notification with HTTP 202, then a
fixture-only PostgreSQL constraint rejected the attempt receipt update.
The message had already committed as SENT while its attempt remained STARTED.

`packages/server/src/platform/notifications.ts` now commits the fenced message
update and the matching STARTED attempt together. Sending remains outside the
transaction. An expired lease contributes to the unknown count even when the
worker has a configured provider. The existing single-send claim and bounded
lease expiry sweep remain unchanged.

`bun --bun run verify:task -- T037` passed the compiled server build, schema
and OpenAPI comparison and both tests against disposable PostgreSQL 18.6.
The injected failure retained SENDING and STARTED with no committed receipt.
At lease expiry both records became UNKNOWN. A scoped operator reconciled
them to RECONCILED_SENT with evidence. No second provider submission occurred.
The fixture removes its constraint in a finally block. No production migration,
provider call, retrospective data repair or API contract change is involved.

Historical inconsistent rows need independent provider evidence. Live mail
acceptance remains open. Reverting this change restores the prior two writes.

## Restricted commercial mail expiry

2026-12-21, baseline `b5d36df7`, Bun 1.5.0, disposable PostgreSQL 18.6. A new child process in
`apps/api/tests/commercial-mail-worker.ts` reproduced PostgreSQL 42501 on
`CommercialMailDeliveryAttempt` with delivery disabled. The worker checks expired
attempts before it looks at the provider.

Migration `202612210012_commercial_mail_expiry` and local role provisioning give
the worker EXECUTE on a fixed operation. The commercial mail service now calls it
once per pass. The database caps the cutoff at statement time, locks up to 20
overdue attempts in order and records UNKNOWN on both records atomically.
A missing matching DISPATCHED notification aborts the batch. No API contract
change. Apply the migration before updating the worker. Reverting only the worker
restores the old permission failure. Leave retained outcomes intact.

`bun scripts/run-bun-tests.ts --integration apps/api/tests/commercial-mail-delivery.integration.ts apps/api/tests/operator-commands-ui.integration.ts`
passed both suites. A future clock could not expire an active attempt. One
millisecond before expiry and a zero batch each changed nothing. Two disabled
worker processes returned counts 0 and 1 in aggregate for one expired lease.
The late receipt left UNKNOWN intact. The login lacked direct attempt access,
recipient reads and notification updates. The provider was simulated.
New sends under the restricted login and live Graph acceptance remain open.

## Restricted commercial dispatch

2026-12-21, starting revision `a93dac5d`, synchronized with `2a40d838`. Bun
1.5.0 and disposable PostgreSQL 18.6. The non-owner test processes reproduced
SQLSTATE 42501 on CommercialNotification discovery and CommercialMailDeliveryAttempt
review. Local provisioning now matches the API attempt and re-arm grants made
when those roles already exist during migration.

Migration `202612210013_commercial_mail_dispatch` scopes worker access to the
oldest eligible message and its associated document and authorization facts.
The service checks actual bytes, linkage and current authority before committing
a start. A reviewed retry still requires a fresh check. Provider I/O occurs
after commit. Completion atomically changes both records or neither. The operator
service and re-arm guard use a firm-scoped row lock without direct notification
update permission. No public contract or tenant configuration changed.

`bun scripts/run-bun-tests.ts --integration apps/api/tests/commercial-mail-delivery.integration.ts apps/api/tests/operator-commands-ui.integration.ts`
passed. Two worker processes produced one submission with the expected message
and attachment digest. A completed message was inaccessible through the queue
lock. Preflight failure deferred work. A changed route remained blocked.
A definite refusal allowed one retry through the restricted API and replaying
the command returned the same receipt. An ambiguous response refused retry.
The provider was simulated. Production Graph acceptance remains open.

Apply the migration before the API and worker. On rollback disable sending,
restore the prior application and retain attempts, receipts and re-arms for
reconciliation. The prior application cannot dispatch with these restricted logins.

## Unexpected Graph submission responses

On base `7ad6ea9`, the simulated sendMail HTTP 200 response recorded a definite failure and allowed the manual retry path. The shared adapter now recognizes 202 as acceptance and treats unexpected success or redirect responses as uncertain. The existing 4xx rejection and 5xx reconciliation paths remain unchanged.

The PostgreSQL notification test injected HTTP 200, 201, 204 and 307 with request IDs. Each resulted in one submission, UNKNOWN on the message and attempt, refusal of manual retry, no automatic retry and evidence-based reconciliation to RECONCILED_SENT. The commercial mail suite separately verified its existing simulated refusal and uncertain outcome paths. No live mailbox was used. Historical statuses remain unchanged. See [operator guidance](../../microsoft365/verification-and-troubleshooting.md#graph-mail-retry-decisions) before retrying older messages.

## Historical mail retries and repeat reconciliation

At base `a25f16b`, a second UNKNOWN decision after a verified non-send and manual retry failed the immutable message trigger. A commercial retry preview classified a historical HTTP 307 refusal as provider-blocked. Keep the original message receipt intact. The transactional attempt transitions and append-only reconciliation actions retain each subsequent decision and evidence reference.

The engagement command refuses historical Graph HTTP 2xx and 3xx failures. A previously queued retry becomes UNKNOWN before provider contact. Commercial command review reports an uncertain result. Migration `202612230004_uncertain_mail_retry` rejects new re-arms of these historical commercial refusals and excludes existing ones from worker selection. The migration replaces two existing functions without changing grants or stored attempts. Reverting either dispatch guard can reopen duplicate delivery risk. Keep workers paused during rollback until the affected queue is reviewed.

Disposable PostgreSQL tests exercised both decisions, preserved the first receipt, blocked a historical engagement retry, withheld a queued retry, rejected a commercial retry preview and execution and refused a direct re-arm insert. Existing HTTP 400 and 403 retry checks passed. The upgrade rehearsal verified 108 to 337 migrations, replay and both restore points. Live mailbox traces and the disposition of any historical failures require operator review.

## Historical Graph uncertainty monitoring

At base `837d71a`, the notification and commercial integration fixtures reported 1 of 2 and 2 of 3 unresolved messages respectively. OPS-04 now includes ambiguous historical failures in the existing gauges. The engagement fixture verified a count of two before and after a previously queued retry was withheld, then one after reconciliation. The commercial fixture verified three including one historical redirect.

Migration `202612230005_uncertain_mail_monitor` provides one aggregate for commercial messages without exposing attempt rows. The 108 to 338 upgrade and restore rehearsal checked role boundaries. The compiled worker read the aggregate, received SQLSTATE 42501 on attempt codes, retained its last observation on failed sampling, recovered at 120 seconds and shut down cleanly. The AC-49 outbox restore passed in a separate clean cluster. These local checks used disposable services and simulated mail. Live paging and historical disposition remain open. Apply the migration before updating workers. Rolling back the sampler would omit the historical cases again.

## Mail token audience and lifetime

On base `f3ee638`, an incorrect token audience reached the simulated mail endpoint once, and two preflights with 30 seconds of token validity but 3,600 seconds of reported lifetime made only one exchange. With the shared Graph audience and time checks, a wrong audience, expired token or zero lifetime caused no submission and recorded a definite pre-submission failure. The PostgreSQL fixture verified explicit retry of the same event. Separate preflight checks confirmed refresh when either supplied lifetime was short and reuse when both were long.

Local verification included 656 unit tests and seven integration tests covering notifications, commercial mail, release, selected resources and workspace provisioning. Microsoft endpoints were simulated. Live mailbox acceptance and tenant consent remain open.
