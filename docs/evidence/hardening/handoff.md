# NestJS backend hardening

Task: make NestJS enforce access and module boundaries without changing business behaviour or the API contract.
Each phase appends its own section. Status: IN_PROGRESS.

## Phase 0 · baseline evidence

### Baseline

- Code: `af90fd3`. Its CI run finished with every job successful, which is the integration-suite baseline. The route
  files were re-checked on `495789c`, which adds no route.
- Local on `af90fd3`: `verify:affected` 667 pass, `lint` and `contracts:check` pass.
- Runtime: Bun 1.5.0, PostgreSQL 18.6 in Testcontainers, a 4-CPU cloud container.
- No failure existed before the change.

### Findings re-checked

| Reported at 374dfb5 | Now |
| :--- | :--- |
| 100+ controllers in one `AppModule` | True |
| No `APP_GUARD` | True |
| About 18 controller classes without `@UseGuards` | 19 classes have at least one unguarded handler; 69 of 1,149 routes |
| `check-boundaries.ts` omits `microsoft365` | True, re-checked in Phase 2 |
| `period-ui-controller.ts` 1,999 lines; `Bun.Image` in evidence readability | Re-checked in Phases 5 and 6 |

### Route inventory and classification

`apps/api/tests/route-baseline.txt` holds one line per route: method, path, handler and access class. Swagger routes are
the only served routes no controller declares. The realtime gateway is not an HTTP route.

| Class | Routes |
| :--- | ---: |
| staff-session | 950 |
| internal-engagement | 117 |
| internal-identity | 15 |
| portal-session | 46 |
| public | 16 |
| setup | 2 |
| staff-or-portal | 2 |
| portal-upload | 1 |

`apps/api/tests/route-access.ts` gives the reason for every handler without a guard. `portal-upload` is an added class:
the PDF chunk route cannot receive the portal session cookie (its path is outside the cookie's scope) and is authorised
by the upload transport cookie, the upload capability and the portal CSRF token.

### Refusal behaviour

`apps/api/tests/route-refusals.integration.ts` calls every route except readiness without a session, with a forged one,
with a wrong origin, with expired and revoked sessions, with the other principal's session and without the CSRF token.
`route-refusals-baseline.txt` pins each status, code, message and cookie name, so later phases cannot change an answer
unnoticed. No route outside the public list served or redirected a refused caller.

Behaviour that is not a 401 or 403, recorded as it is:

- Three portal routes validate before they check the session and answer 400: the journal receipt, first password and
  proposal acceptance.
- The representation routes answer 404 to a forged or expired portal session when the test-only policy is off.
- Document comment, document acknowledgement, first sign-in and the signed-representation upload answer 400 to a forged
  session with an empty body.

### Cost before Phase 1

`scripts/measure-access-cost.ts`, 20 warm-up and 200 measured requests through `inject`, two runs:

| Request | Median ms | p95 ms | Queries per request |
| :--- | ---: | ---: | ---: |
| `GET /api/v1/system/version` | 0.42 / 0.48 | 0.82 / 0.87 | 0 |
| `GET /api/ui/session` | 5.01 / 4.95 | 6.74 / 7.01 | 5 |
| `GET /api/ui/portal/branding` (no grant, 403) | 3.12 / 3.07 | 4.23 / 4.27 | 3 |

### Assumptions

- The parity baseline is the behaviour of `af90fd3`, including the answers listed above.
- The new suite runs in integration shard 3.

### Rollback

Phase 0 adds tests, fixtures, one measurement script and this file. Reverting the commit removes them.

## Phase 1 · deny by default

### Delivered

- `AccessPolicyGuard` is the one `APP_GUARD`. A route with no policy is refused with 403 before its handler runs, and
  the log line holds the controller and handler names only.
- `@Public(reason)`, `@SelfChecked(access, reason)` and `@PortalSession(check)` in
  `platform/access-policy.ts` and `platform/portal-session-guard.ts`. A declared staff or internal guard is itself the
  policy, so no staff controller changed and no session is resolved by two guards.
- 16 portal handlers are now checked before they run: three reads, and every write whose check was already the first
  thing its handler did. Those writes moved their existing check function into the guard unchanged.
- 38 restricted handlers keep their own check, listed in `apps/api/tests/route-access.ts`.

### Why some portal routes are not guarded

Most portal reads validate query or path input before they resolve the session, and a few writes validate the body
first. A guard in front would turn those 400 or 404 answers into 401 for a caller without a session. The refusal
baseline gained malformed-request variants, captured before any code change, to show this. Guarding them needs an
owner decision to accept that change of status code.

The guard attaches the verified session token (`request.portalToken`). Portal session checks read only; nothing is
consumed or rotated by them.

### Verification

| Check | Result |
| :--- | :--- |
| `route-refusals.integration.ts` against the pre-change answers | Passes; every status, code, message and cookie name is identical |
| Route inventory against the Phase 0 baseline | Passes; no method, path, handler or access class changed |
| `contracts:check` (includes OpenAPI) | Passes, no drift |
| `test` | 675 pass, 0 fail |
| `lint`, `boundaries`, `typecheck:built` | Pass |
| Integration: portal-auth, client-acceptance-ui, cross-firm-ids-ui, security-hardening, contracts, fee-payments-ui | Pass |
| Integration: period-intake-ui | Passes only with local workarounds, see below |

`period-intake-ui.integration.ts` renders PDFs. In this container the pinned Chromium revision is absent and its
sandbox cannot run as root, so `pdf-renderer.integration.ts` fails here as well. For this one run the sandbox was
turned off in the built output, the installed revision was linked in place of the pinned one, and the suite's 180 s
limit was raised. All three were undone afterwards. CI runs it unmodified.

### Cost after Phase 1

Same script, two runs before (Phase 1 sources stashed) and two after:

| Request | Median ms before → after | Queries before → after |
| :--- | :--- | :--- |
| Public | 0.40, 0.45 → 0.46, 0.61 | 0 → 0 |
| Staff read | 5.37, 5.15 → 5.10, 5.11 | 5 → 5 |
| Portal read, self-checked | 3.32, 3.17 → 3.11, 3.11 | 3 → 3 |
| Portal read, guarded (no grant, 403) | 4.51, 4.64 → 6.10, 6.14 | 5 → 7 |

The three guarded portal reads cost two more queries, about 1.5 ms here: the guard resolves the session and the service
still resolves it inside its own snapshot. Guarded writes run the same checks as before.

### Rollback

Revert the Phase 1 commit. No migration, data or contract changed.

## Phase 2: module boundaries

Base: `c69c8fc`. No route, contract, schema or migration change.

Findings re-verified: the checker omitted `microsoft365`, which imported `uuidv7` and `firmAdministrator` from Practice;
Practice imported Microsoft 365's `tenant-administration.js`; two platform files imported modules.

| Change | Detail |
| :--- | :--- |
| Checker | Covers `microsoft365`, re-exports, dynamic imports and `require`; keeps `platform` free of modules; refuses new load-time cycles |
| Moved to platform | `uuidv7` to `platform/uuid.ts`; `firmAdministrator` and `ACTIVE_GRANT` to `platform/authorization.ts`. Microsoft 365 and Practice no longer import each other |
| Cycles broken by moving ownership | annual preparation and reviewed creation (`annual-engagement-reference.ts`); two trial-balance files (`native-tb-power.ts`); document renderer and proposals (`net-trim.ts`) |
| Platform exceptions | `portal-auth.ts` to Commercial, `ui-profile-controller.ts` to Practice, one named export each, tested |

One cycle remains and is listed in `KNOWN_CYCLES`: `governance/lifecycle.ts`, `practice/statutory-milestones.ts` and
Reporting's `audit-completion.ts`, `audit-release.ts` and `records-archive.ts`. Release authorization needs the Partner's
completion plan, which the same gate function judges while reading release evidence. Breaking it means splitting that
approval gate, which this behaviour-preserving task does not do. A file-level import graph shows a much larger cycle
because each `public.ts` re-exports many files; the checker follows symbols instead.

| Command | Result |
| :--- | :--- |
| `verify:affected` | 679 pass, 0 fail; boundaries pass |
| `lint`, `contracts:check` | Pass |
| Integration: staff session, renewals, engagement creation, annual engagement, firm ledger, workflow templates, access invitations, four Microsoft 365 suites, fee payments, Microsoft 365 records copies, acceptance-to-planning | Pass |
| Integration: client conversion, commercial documents, four proposal suites, route refusals | Pass |

Rollback: revert the Phase 2 commit.

## Phase 3: a Nest module per domain

Base: `b4119f8`. No route, contract, schema or migration change.

- Preparation: the OpenAPI document is ordered by name. The committed file changed in order only; its parsed content is
  identical, and it stayed byte-identical through every module move.
- One commit per domain moved its controllers into `<domain>.module.ts`; platform controllers went to `IdentityModule`,
  `DocumentsModule` and `PlatformHttpModule`, the global guard to `AccessModule`, and the four operational controllers
  to `OperationsModule`. `AppModule` now registers nothing itself.
- After each move: route inventory, access-policy and shell tests, `contracts:check`, boundaries and the route refusal
  suite all passed unchanged. Static and parameterised paths cannot shadow each other by order: Fastify matches static
  segments first and rejects duplicates at start-up.
- The worker now imports `@auditsphere/server/worker` instead of the package root, so it loads no controller.
  `module-composition.test.ts` pins this and the module registrations.

| Command | Result |
| :--- | :--- |
| `verify:affected` | 682 pass, 0 fail |
| `lint`, `contracts:check`, `verify-ci-workflow.ts` | Pass |
| Integration: route refusals, edit leases, realtime, outbox, queue runtime, scheduler | Pass |

Not run locally: the compiled worker against live services and the browser journeys. CI does both.

Rollback: revert the Phase 3 commits in reverse order.

## Phase 4: targeted dependency injection

Base: `61df67bc`. No route, contract, schema or migration change.

| Domain | Injected service | Why this one |
| :--- | :--- | :--- |
| Governance | `EarlyLockService` (database, clock) | Time-dependent Partner lock and recovery |
| Commercial | `CommercialMailDeliveryService` (database, clock) | Sends through an external mail provider |
| Fieldwork | `UploadSweepService` (database, clock, store) | Deletes from the evidence store |
| Reporting | `StatementRenderService` (database, PDF renderer) | Depends on a browser-based renderer |
| Practice | `ExpenseReceiptService` (database, clock, store) | Scans and stores receipt files |
| Microsoft 365 | `WorkspaceProvisioningService` (database, clock, Graph) | Calls Microsoft Graph |

- New tokens `DOCUMENT_STORAGE` and `MICROSOFT_GRAPH`; `DATABASE` moved to `platform/data.module.ts`.
- Each domain's `<domain>-services.module.ts` holds no controller; the API and worker import it.
- The function exports these classes replace are gone. Test call sites construct the service; assertions are unchanged.
- The pass clock of mail delivery and provisioning, formerly a parameter, is now the injected clock.
- `scripts/database-import-baseline.txt` (273 files) is enforced by the boundary check in both directions.

| Command | Result |
| :--- | :--- |
| `verify:affected` | 685 pass, 0 fail; includes new injected-service tests with stand-in database, renderer and store |
| `lint`, `contracts:check` | Pass |
| Integration: early lock, commercial mail, document upload, upload race, XLSX upload, provisioning, route refusals, onboarding, archive deadline, notifications, expense receipts | Pass |
| Integration: `period-intake-ui` (drives the statement renderer through the worker) | Not run for this change: the pinned browser revision is absent here. CI runs it |

Rollback: revert the Phase 4 commit.

## Phase 5: controller split

`fieldwork/period-ui-controller.ts` (1,999 lines, 287 handlers) is now ten controllers of at most 333 lines, listed in `period-ui-controllers.ts`, with shared transport helpers in `ui-controller-support.ts`. Handlers were copied unchanged. They were already thin: each parses its input, calls one domain function and maps the result, so no business rule had to move. The two retired direct procedure routes still refuse with the same answer.

- Route inventory: 1,149 routes with identical method, path, handler name and access class. Only the controller class name differs in `apps/api/tests/route-baseline.txt`.
- Route precedence: Fastify's router prefers static segments over parameters whatever the registration order.
- `docs/parity/matrix.tsv`: regenerated; only the handler file column changed (274 rows).
- Follow-up, not split here: `commercial/workspace-ui-controller.ts` (1,072 lines) is the only other controller over 800 lines.

## Phase 6: Node fallback

Bun-only API inventory for `packages/server/src`, `apps/api/src`, `apps/worker/src` and `packages/contracts/src`: one, `Bun.Image` in `platform/evidence-readability-worker.ts`. It is now behind `platform/image-decoder.ts`. No approved Node equivalent exists, so on Node the inspection of JPEG and PNG evidence is refused with `JPEG and PNG evidence cannot be validated on this runtime`. PDF, DOC and DOCX inspection are unaffected.

`scripts/node-smoke.ts` and the CI job `node-fallback` run the compiled API and worker on Node 26.15.0. The CI policy check now expects that job, and publication waits for it.

## Phase 7: parity triage (report only)

`docs/parity/backlog-2026-12-23.md` counts the 970 matrix rows (604 Partial, 324 Unverified, 1 Blocked, 41 with other wording) and ranks the open rows: security and client isolation, financial correctness, audit approval and archive integrity, go-live workflow. No row status changed.

## Correction after CI

CI on the Phase 4 commit `8e052e41` failed one suite, `apps/api/tests/screen-render-ui.integration.ts`, which composes every controller exported by the server package without the new services modules. Nest exits without output on a missing provider when logging is off, so the log showed only exit code 1. After Phase 5 the same suite would also have missed the split controllers, because only their list was exported. The suite now imports the services modules, the ten controllers are exported, and `module-composition.test.ts` checks that every domain controller is exported. The suite passes locally with the preinstalled Chromium standing in for the pinned revision. `period-intake-ui.integration.ts` still stops at its first PDF export locally, because the renderer requires Chromium's sandbox and this container runs as root; the Phase 5 run otherwise covers it up to there, and CI runs it in full.

## Final verification

CI run 51364139365 on `a689856e` passed all 16 jobs on 2026-12-23: static, unit, three UI shards, all integration shards including the browser shard, e2e, the compatibility image, `node-fallback` and the web asset. It contains every hardening phase. `verify:all` was not run as one local command, because the pinned browser revision and Chromium's sandbox are unavailable in the development container; the same suites ran as separate CI jobs.

Open: `CLAUDE.md` still says Node is only the Playwright runner's fallback, while `AGENTS.md` carries the current policy. Some portal routes keep their in-handler session check, because the global guard would answer 401 where they now answer 400 or 404.
