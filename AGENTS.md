# AuditSphereJS — agent entry point

NestJS 12 + Fastify 5 modular monolith, Angular 22 standalone SPA, one PostgreSQL 18 business database behind Prisma 7, one API process and one BullMQ worker, in a single Bun workspace. Delivery is driven by the preserved v2.1 CURRENT requirements and the 171-task pack under `docs/tasks/`. This file is the index; depth lives in `docs/guides/`.

## Read in this order

1. [docs/COMPLETION-REPORT.md](docs/COMPLETION-REPORT.md) — what is proven, the known limits and what the firm still owes. Then [docs/00-index.md](docs/00-index.md) — what is done (skip it), what remains, open decisions, and the remaining-work entry for your task. `docs/IMPLEMENTATION-STATUS.md` is history; read it only for a specific dated entry.
2. The target task `docs/tasks/<phase>/T###-*.md` — outcome, allowed areas, non-goals, acceptance criteria and the exact `CURRENT.md` line ranges it must satisfy.
3. The task's verified delta in `docs/00-index.md` §3 and §4 (the `docs/plan/stories/` files it names are not in the repository yet).
4. The owning module README `packages/server/src/modules/<module>/README.md` — purpose, owned records, exported facades, invariants, tests.
5. [docs/guides/04-architecture-contract.md](docs/guides/04-architecture-contract.md) — ownership table, mutation transaction, concurrency, financial and archive rules.
6. [docs/decisions/register.json](docs/decisions/register.json) — applicable decisions; recorded user decisions outrank earlier pending defaults.
7. [docs/guides/13-execution-ledger.md](docs/guides/13-execution-ledger.md) — task-by-task status, updated only after review.

Token budget: quote the `CURRENT.md` line ranges the task cites instead of loading the whole 41 KB file. Never edit `docs/requirements/CURRENT.md`; `bun --bun run verify:task -- T001` byte-compares it with `docs/sources/requirements-current.md`.

## Where things live

| Path | Role |
| :--- | :--- |
| `apps/api/src/main.ts`, `apps/worker/src/main.ts` | Process composition. The API imports the domain and platform modules and wires global prefix, helmet, correlation id, log redaction, error filter and Swagger here; no business logic. |
| `apps/ui/src/app/` | **The main workspace** for staff and clients, served under `/ui`: routes in `app.routes.ts`, screens in `features/<area>/`, `/api/ui/*` calls in `core/`. Its specs run with `bun --bun run test:ui`. |
| `apps/web/src/main.ts` | Earlier workspace and sign-in pages: Angular bootstrap with lazy routes `''` workspace, `'portal'` client portal, `**` redirect. |
| `apps/web/src/module-catalog.ts`, `module-workspace.ts`, `line-editor.ts` | The five modules' screens of the earlier workspace and the shared repeating-line editor; per-screen connectivity boundary in `docs/evidence/UI-MODULES.md`. |
| `packages/server/src/modules/<module>/` | Domain services plus `*-controller.ts` for `commercial`, `governance`, `fieldwork`, `reporting`, `practice`. |
| `packages/server/src/platform/` | Shared mechanisms: money, clock, unit of work, auth/authz, audit chain, leases, storage, repository, config, db, runtime. Mostly flat files. |
| `packages/server/src/worker.ts` | Outbox relay, queue consumer and import parsing behavior. |
| `packages/server/src/generated/prisma/` | Generated client and model types. Regenerate with `bun --bun run db:generate`; never hand-edit. |
| `packages/contracts/src/` | Browser-safe transport schemas, enums and generated types, including lifecycle commands. |
| `prisma/schema.prisma`, `prisma/migrations/` | Business truth and one ordered, reviewed migration history. |
| `tests/`, `scripts/`, `docs/` | Suites; boundary/verification/contract/compatibility tooling; requirements, guides, decisions, evidence, runbooks. |
| `.claude/skills/`, `skills-lock.json` | Pinned, vendored agent skills; provenance and selection in `docs/guides/15-agent-skills.md`. |

There is no `infra/` directory. `Dockerfile`, `docker-compose.yml`, `.env.example`, `.env.production.example` and `scripts/setup-local.ts` fill that role.

## Commands that exist

Bootstrap in order; compose refuses to start without generated credentials.

```
bun install --frozen-lockfile --ignore-scripts
bun --bun run setup            # setup:local, infra:up, build:server, db:migrate, db:roles, db:seed; safe to repeat
bun --bun run dev              # api :3000, worker, web :4200 proxying /api and /ui, ui :4300
```

| Command | Use |
| :--- | :--- |
| `bun --bun run setup:check` | Reads the settings, tries every service they name and says what to repair. In the container: `bun packages/server/dist/check-setup.js`. |
| `bun --bun run verify:affected` | Boundaries, typecheck, unit tests. Minimum before handing work back. |
| `bun --bun run verify:all` | Lint, typecheck, unit, integration, e2e. Release-candidate scope. |
| `bun --bun run verify:task -- T###` | The recorded checks for one task. |
| `bun scripts/settings-reference.ts` | Writes the settings table of `docs/guides/16-settings.md` from the settings catalogue. A unit test compares them. |
| `bun run db:grants --confirm <host>/<database>` | Applies the login rights on a server (`db:roles` is local only). Operator use, `docs/EXTERNAL-CONFIGURATION.md`. |
| `bun --bun run lint`, `bun --bun run boundaries`, `bun --bun run build`, `bun --bun run build:server`, `bun --bun run typecheck` | ESLint, import rules, server `tsc -b` and the Angular production build. |
| `bun --bun run contracts:generate`, `bun --bun run openapi:generate`, `bun --bun run contracts:check` | Canonical Zod JSON Schemas; OpenAPI generation requires a fresh `bun --bun run build:server`; contract check fails on schema or OpenAPI drift. |
| `bun --bun run dependencies:check` | Advisory, engine, peer and license evidence. |
| `bun --bun run skills:check`, `skills:restore` | Verify the pinned agent skills (runs inside `lint`); restore them from `skills-lock.json`. |
| `bun --bun run build:linux`, `smoke:linux` | Source-fingerprinted compatibility image and its runtime smoke. |
| `bun --bun run migration:inventory`, `migration:parity`, `migration:differential` | Legacy-finance parity harness under `docs/migration/`. |

## Which runner picks up which file

| Runner | Scope |
| :--- | :--- |
| Bun test (`bun --bun run test`, `test:unit`) | Only `tests/**/*.test.ts`, `apps/api/tests/**/*.test.ts`, `packages/server/tests/**/*.test.ts` via `scripts/run-bun-tests.ts`. |
| `ng test web` | `apps/web/src/*.spec.ts` through `@angular/build:unit-test`. |
| `bun scripts/run-bun-tests.ts --integration` | The explicit `.integration.ts` list in `package.json`'s `test:integration`. Needs Docker for Testcontainers PostgreSQL. HTTP requests and worker jobs run with the deployed logins' rights, fixtures with the owner's (`docs/guides/07-testing-and-invariants.md`). A new suite also goes in the lightest CI shard in `.github/workflows/ci.yml`; run `bun scripts/verify-ci-workflow.ts` before pushing. |
| Playwright (`bun --bun run test:e2e`) | `tests/e2e` against `http://127.0.0.1:4200`; live journeys self-skip without `RUN_LIVE_E2E=1`. |
| `bun --bun run test:m365:storage:live` | `tests/live/m365-storage.acceptance.ts`; real tenant credentials and never part of CI. |

A test file outside these globs is never executed, so name new tests for the runner that owns them.

## Agent skills

Skills are guidance, never authority: this file, `docs/requirements/CURRENT.md`, module READMEs and recorded decisions win on any conflict. Pick by task:

- Angular UI code: `angular-developer` (plus the Angular CLI MCP server below).
- NestJS endpoints, DTOs, guards, config: `nestjs-feature`, `nestjs-auth`, `nestjs-production`; tests: `nestjs-testing` mapped onto Bun test. For persistence use only the Prisma parts of `nestjs-data`.
- Checking a running app in a browser: `playwright-cli`. The `tests/e2e` suite remains the CI gate.
- UI review: `web-design-guidelines`, then `impeccable` limited to `audit`, `polish`, `harden` and `clarify`. AuditSphere's existing design is fixed; never restyle, add palettes or fonts, or run its redesign commands.

Do not install skills from other sources or a second copy elsewhere (`.agents/skills`, `skills/`); `skills:check` fails on both.

## Non-negotiable rules

Domain and data:
- Read docs/requirements/CURRENT.md and the target module README before business changes.
- Keep business rules in domain services, never controllers or Angular components.
- Do not mutate another module's owned tables. Do not hand-edit generated code.
- Where a ported legacy calculator and docs/requirements/CURRENT.md or an approved decision disagree, CURRENT and the decision win. A differential "match" against the source is not acceptance (see docs/00-index.md §3 items 2–4).

Money and time:
- Use decimal strings and Prisma Decimal for money. Never JavaScript monetary arithmetic.

Authority, concurrency and audit:
- Every protected mutation needs engagement scope and workflow authorization.
- Every editable aggregate needs optimistic versions. Never overwrite approved artifacts.
- Audit events are append-only. Never update/delete posted journals; reverse them.
- PostgreSQL owns business truth. Redis leases are advisory.

Process and evidence:
- Heavy parsing and rendering belong in workers. Use explicit reviewed migrations.
- Run bun --bun run verify:affected. Add meaningful invariant tests and record evidence honestly.
- Do not deploy, publish or claim functional acceptance from scaffold tests alone.
- Do not fabricate external acceptance evidence. Update docs/evidence/T156 with actual verification, without overwriting prior evidence.
- Keep docs/microsoft365/*.md current in the same change when modifying tenant configuration, Entra/Graph integrations, permissions, repository bindings, credentials or their acceptance tests. Record verification dates and limitations; never document secret values.
- For Angular work, use the workspace-pinned Angular CLI MCP server: call list_projects and get_best_practices before changes, search_documentation for version-specific APIs, and run affected Angular build/tests. If native MCP tools are unavailable, use `bun scripts/angular-mcp.ts` (Claude Code loads the server from `.mcp.json`, Codex from `.codex/config.toml`, both under Bun). Follow Angular 22 guidance, including default standalone/OnPush, signal inputs/state, native control flow, typed boundaries and accessible templates. Record remaining deviations honestly; MCP guidance is not functional acceptance.

## Git Workflow (Auto-Sync to `main`)

After completing every minor task or logical unit of work, follow these steps in order.

1. Verify that the workspace builds and the relevant checks and tests pass.
2. Stage all changes with `git add -A` and commit with a concise, descriptive message using a prefix such as `feat:`, `fix:` or `chore:`.
3. Sync with the remote using `git pull --rebase origin main`.
4. Push immediately to `main` using `git push origin main`.
5. If a merge conflict or push rejection occurs, stop and resolve it before starting the next task.

## Traps

- `bun --bun run verify:task` has no fallback. An ID absent from the recipe map in `scripts/verify-task.ts` throws `Task T### has no recorded verification recipe. It cannot be verified.` Implementing a task means adding its recipe in the same change, and it must run through Bun.
- Cross-module access is permitted only through `../<module>/public.js` (`scripts/check-boundaries.ts`). Every module has a `public.ts`; add exports there rather than importing implementation files. Browser code may import nothing matching `@auditsphere/server`, `@prisma/` or `packages/server`.
- Health routes are excluded from the `api/v1` global prefix: `/health`, `/health/live`, `/health/ready`. Everything else is `/api/v1/...`, `/api/docs` exists only outside production, and Angular emits to `dist/web/browser` and `dist/ui/browser`. The API serves both when `WEB_ROOT` is set (`apps/api/src/web-files.ts`), and CI packages both. `dev:web` proxies `/api`, so browser code uses relative paths.
- `docs/evidence/<T###>/` and `docs/benchmarks-local.json` are measured history. Append; never overwrite a prior result or reuse an older pass on a new build.
- Bun 1.5.0 is pinned by `engines` and `packageManager`. Node 26.15.0 LTS is the narrow tooling fallback pinned in `.node-version`, used only for the Playwright CLI and the Node fallback smoke check. No new package without `docs/guides/02-compatibility-matrix.md` and `docs/guides/03-library-register.md` review.
- Docker socket and `host.docker.internal` failures on Windows: `docs/runbooks/docker-windows-sockets.md`.

- The execution ledger can lag the code. Before trusting a status, check `git log -- docs/evidence/<T###>` and the task's remaining-work entry. T045, T049 and T079 were implemented on 2026-10-08 while still listed NOT_STARTED.

## When I need

| Need | Start at |
| :--- | :--- |
| Decimal or accounting-date behavior | `packages/server/src/platform/decimal6.ts`, `clock.ts` |
| Scope, grants or capability checks | `packages/server/src/platform/authorization.ts`, `auth.ts`, `entra.ts` |
| Engagement state transitions | `packages/server/src/modules/governance/lifecycle.ts` |
| Immutable audit or checkpoints | `packages/server/src/platform/audit-chain.ts` |
| Edit leases and fencing | `packages/server/src/platform/leases.ts`, `tests/integration/leases.ts` |
| One-transaction command or deferred work | `packages/server/src/platform/unit-of-work.ts` |
| Queue, outbox or lost-job recovery | `packages/server/src/worker.ts`, `packages/server/tests/outbox-recovery.ts` |
| Evidence bytes, SharePoint or OneDrive | `packages/server/src/platform/storage.ts`, `graph-storage.ts`, `docs/microsoft365/` |
| Firm ledger, periods, reversals | `packages/server/src/modules/practice/ledger.ts` |
| Requirement coverage or mandatory invariants | `docs/guides/06-requirements-traceability.md`, `docs/guides/07-testing-and-invariants.md` |
| Legacy finance feature parity | `docs/migration/epics.md`, `docs/migration/destination-status.json` |
| CI, release automation and plan corrections | `.github/workflows/ci.yml`, `docs/runbooks/github-actions.md`, `docs/guides/10-corrections-to-prior-plan.md` |

## Definition of done

- Task acceptance criteria checked against real code, with that task's `bun --bun run verify:task -- T###` plus `bun --bun run verify:affected` executed.
- Evidence appended in `docs/evidence/<T###>/handoff.md` using `docs/templates/task-handoff.md`: changed files, migrations and contracts, exact commands and output, fixture versions, unresolved decisions, limitations.
- Contracts, lint and boundaries re-checked after any contract or import change, and the ledger updated only after review; a green scaffold test is not functional acceptance.
- No merge, deploy, data reset or irreversible provider action without separate authorization. CI verifies and publishes a labelled non-production web asset and deploys nothing; release stays gated by `docs/guides/09-release-checklist.md`.


Runtime policy: Bun 1.5.0 runs installation, builds, the API and worker, backend unit/integration tests, browser installation and the compatibility container. Angular 22.3.3 builds and runs its Vitest unit tests under Bun (`apps/web/vitest.config.mts` pins `zod` to the contracts package's copy, which fixed the export loss seen in T016). Only the Playwright CLI runs on pinned Node 26.15.0 LTS, because Playwright 1.58.2 always loads TypeScript config and specs through a Node module-loader hook (`*.esm.preflight`) that Bun does not provide. The compiled API and worker are also smoke-tested on that Node release (`scripts/node-smoke.ts`, CI job `node-fallback`): startup, readiness, an authenticated read, a write with its audit event, one queued job and graceful shutdown. Bun remains the production runtime and test runner, and no `bun:test` suite is ported. One limit on Node: JPEG and PNG evidence needs `Bun.Image` (`platform/image-decoder.ts`), so it is refused there with a clear error. Only the browser and Node fallback CI jobs install Node. No suites are removed.

## Runtime and performance standards

- Use the exact Bun pin, isolated workspaces and one root `bun.lock`. Install with `bun install --frozen-lockfile --ignore-scripts`. CI verification also uses `--no-cache`. Review runtime, lockfile, image digest and workflow pins together.
- Write first-party tools, fixtures and tests in strict TypeScript. Run them directly with Bun. Include new entry points in the owning TypeScript project. Keep Bun ambient types in `tsconfig.tools.json` for native tooling. Run `bun --bun run typecheck` from a clean checkout. Only use `typecheck:built` immediately after a successful server build at the same revision.
- Prefer `bun:test` for backend tests. Keep fresh processes for integration files and keep Angular CLI, Vitest and the pinned Playwright runner for their respective suites. Use the official Angular CLI guidance described above and NestJS modules, explicit providers, validation pipes and guards. Preserve TypeScript decorator metadata and test compiled dependency injection.
- Choose native Bun APIs when representative measurements show a benefit and compatibility tests pass. Retain compatible Node APIs where they are clearer or equally effective. Keep Prisma transactions, BullMQ delivery semantics, decimal strings and cryptographic byte output intact. Avoid parallel implementations and extra build wrappers.
- Record the baseline SHA, commands, fixture, environment, sampling method, security and functional results, elapsed time and rollback in the change evidence. Reject regressions. Keep CI clean-install checks, sandboxing, independent isolation and publication permissions intact. Document each runtime exception with its reason and removal test.

Keep every integration suite under the three Bun test roots in both the package command and exactly one compatible CI shard. Verify the filesystem inventory with `bun scripts/verify-ci-workflow.ts`. Reuse a background build only within its originating job, wait for its exit status before first use and retain a standalone verification path. Follow official Angular CLI and NestJS guidance for affected projects, including compiled provider injection tests.
