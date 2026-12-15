# T016 CI and supply-chain handoff

**Review state:** DONE under the user's direct-push policy (implementation and automated checks pass; branch protection is not configured)

**Code commit:** `ba46d5db5efc5bc1fff184b97c672208c4e761cb`

**Hosted run:** [Build and test #37006033506](https://github.com/nirzaf/AuditSphereJS/actions/runs/37006033506) — success, 2026-10-02.

**Generated public assets:** [verified build release](https://github.com/nirzaf/AuditSphereJS/releases/tag/build-ba46d5db5efc5bc1fff184b97c672208c4e761cb). It contains `web.tar.gz` and `web-SHA256SUMS`; the web archive SHA-256 is `2f39f5162da6f522bff8d8e0adb8924bdf94f208b121af4d2b764d62922a91fc`. This publishes static assets only; no application deployment occurred.

## Verification

- `pnpm verify:task -- T016` passed locally: lint/boundaries, server and Angular production builds, 67 server unit tests, 29 Angular tests, 16 PostgreSQL/RustFS integration tests, 9 browser tests, contract parity, audit, workflow policy assertions and all three pnpm denial fixtures. Two live-only browser scenarios are intentionally skipped without their explicit acceptance flag; the hosted workflow runs `verify:all` with `RUN_LIVE_E2E=1`.
- `pnpm verify:affected` passed: boundaries, type/build checks and 67 unit tests.
- `pnpm install --frozen-lockfile` passed under pnpm 12.8.1; no lockfile changes were produced.
- `pnpm contracts:check` passed; `pnpm audit --audit-level=moderate` reported no known vulnerabilities.
- `node scripts/verify-ci-workflow.mjs` passed. The hosted verify job uses read-only `contents`, `pnpm/setup@v3` with cache disabled, exact pnpm 12.8.1 and Node 24.21.0, and a frozen install. The only `contents: write` permission and `GH_TOKEN` are in the post-verification publisher, which is skipped for pull requests and non-main refs.
- `pnpm exec node scripts/verify-pnpm-install-policy.mjs` proved that an unapproved dependency build script, an incompatible peer and a lockfile mismatch each fail installation in isolated temporary workspaces.
- Hosted `verify:all`, contract check, audit, Linux compatibility build, Linux runtime smoke, artifact packaging/upload, and the gated asset publication all passed in run #37006033506.

The dependency/license/version inventory and recorded advisory review remain in [T005 evidence](../T005/). The lockfile and image identities are source-controlled; published web assets carry a SHA-256 manifest.

## Repository policy

Read-only GitHub inspection found no `main` branch protection and no repository rulesets. On 2026-10-02, the user explicitly chose to keep direct pushes. That instruction supersedes T016's planned no-direct-push policy for this repository. The branch-rule checklist was revised accordingly; no protection is claimed or configured. Required CI checks still run, and asset publication remains gated on successful verification.

## CI pipeline parallelization — 2026-10-04

The single-job `verify` workflow (9m49s wall time on recent runs) was split into five parallel read-only jobs: `static` (policy gates, lint, typecheck, contracts, audit), `unit` (vitest + Angular), `integration` (the 38 PostgreSQL/Testcontainers suites sharded into a 3-way fail-open matrix), `e2e` (compose infra, compiled services, Chromium, live Playwright suite with diagnostics artifact), and `image` (T035 PDF runtime gate, Linux image build/smoke, verified-build artifact packaging). `publish-web-assets` now needs all five jobs, so publication still happens only after every verification job succeeds on the same commit.

`scripts/verify-ci-workflow.mjs` was rewritten to assert the same security invariants across every job — read-only permissions, frozen-lockfile install, pinned pnpm 12.8.1 / Node 24.21.0 setup with `install: false` / `cache: false`, no dependency cache anywhere, no credentials outside the publisher — plus new structural checks: publication must wait for all five jobs, and every integration suite listed in `package.json test:integration` must appear in a CI shard and exist on disk, so shard lists cannot silently rot. The deliberate no-cache supply-chain policy is preserved (no pnpm/browser caches were introduced); the speedup comes from parallelism and per-job scoping of infra and Chromium installation only where needed. Runners are pinned to `ubuntu-24.04` to match the Chromium sandbox allowance ahead of the ubuntu-latest migration to 26.

Validated locally in the integration worktree: `node scripts/verify-ci-workflow.mjs` passes the rewritten invariants; `verify-pnpm-install-policy.mjs` passes; the workflow parses as YAML with the expected job/matrix structure. The first hosted run on main is the remaining acceptance evidence for actual wall-time savings.

Coordination note: the shard-coverage check intentionally fails CI when a suite is added to `package.json test:integration` without being placed into an integration shard. The in-flight T036 work adds `tests/document-templates.integration.ts`; when that change is committed, the suite must be added to one of the three `integration` matrix shards in the same change (the suite file must be committed too, or the shard would reference a missing file). Against the committed tree the gate passes; the observed local failure was against the uncommitted T036 working state and is expected.

## 2026-12-14 dependency audit repair

The acceptance fixture repair passed all hosted integration and browser jobs in [run 49338728059](https://github.com/nirzaf/AuditSphereJS/actions/runs/49338728059). Publication was blocked by the unchanged moderate-level pnpm audit. The candidate pins patched versions of the affected dependency families in the existing lockfile: Zod, Vitest, MCP server, cross-spawn, Effect, css-what, engine.io, fast-uri, glob, ip-address, minimatch, Undici, unzipper, Vite and ws. Existing override conventions and platform build approvals are retained. Scoped transitive overrides keep the affected parents explicit. Registry versions, Node engine ranges, licenses and lockfile integrity were reviewed; archive/glob compatibility remains subject to the existing full hosted suite.

Pinned Node 24.21.0 and pnpm 12.8.1: frozen install, dependency policy, lint, build, contract verification and the affected run (176 tests in 33 files) passed. The same mandatory audit reported zero moderate, high or critical findings and two low findings. A local full spreadsheet task encountered a missing storage fixture; the complete task and hosted suite are not claimed green. No application behavior, production settings, test selection or audit policy was changed. The existing workflow runs its full gates before it can publish static assets; it does not deploy.

## 2026-12-14 Bun and Angular migration

Bun 1.4.5 is pinned for dependency installation, compilation, API and worker execution, native server tests, GitHub Actions and the digest-pinned Linux image. Angular framework, CDK and Material are 22.3.3; Angular build and CLI tooling are 22.3.1. Each integration file runs in a fresh Bun process. Baseline GitHub security and publication controls are retained: no lifecycle scripts, isolated dependencies, frozen text lockfile, one-day version age policy, validated engine/peer graph, full verification and the moderate vulnerability threshold. No deployment is performed.

Upgraded Angular compiles on Bun, but its current Vitest module loader loses Zod exports when forced onto Bun; the existing Playwright CLI also has a Bun module-loading incompatibility. Only those two test-runner entry points use Node 26.15.0 LTS. This fallback does not apply to the application, build, or backend tests. Bun 1.4.5 and Node 26.15.0 were verified against their official stable release metadata; Angular exact versions and peer ranges were checked against npm.

Local Ubuntu checks passed: boundary and compiler checks, Angular production build, 176 native Bun unit tests across 33 files, 97 Angular component tests under Node across 17 files, real disposable PostgreSQL migration/precision, invoice idempotency and the Nest API contract, OpenAPI drift, lint, installer denial and peer checks, and the Bun audit (no moderate, high or critical findings; two low). Playwright discovered all 14 tests; full browser execution and the exact upgraded image are verified by the hosted workflow, not by this local listing. The pre-Angular-upgrade Bun image built and ran as a non-root Bun container locally.

The preceding [pnpm build](https://github.com/nirzaf/AuditSphereJS/actions/runs/49344263055) was green and published static assets. A cold/warm and hosted timing comparison is separate; an imported-lock install is not an end-to-end benchmark.

### 2026-12-15 — Bun and image verification

Baseline c7b03d833eed39db928b1261f4196b321e346b0f passed hosted run 49572496566 in 400 s including both published asset receipts. Rebalanced all 101 suites using durations from run 49569715138 plus the incoming workflow-template suite. Retained isolated processes and fresh installs. Static verification reuses its compiled server. The publisher extracts the exact Angular output from the tested compatibility image. Removed tsx from the identity mapping test after exercising the same CLI on Bun. No application contract, schema or authorization changes.

Both baseline and candidate passed frozen installation with scripts disabled, setup:local, verify:affected, lint, contracts:check, test:unit (260 Bun and 97 Angular), bun audit --audit-level=moderate (one below threshold) and the workflow verifier in tracked snapshots. The workstation has a pre-existing extra .agents skill tree rejected by the duplicate guard. Left it and the guard intact. T035 passed on the candidate including sandboxed Chromium. The image measured 2,177,982,697 bytes locally on arm64. Its compatibility smoke passed Nest readiness, NUMERIC, Fastify 429, Redis queue, socket and PDF checks against synthetic services. Docker extraction yielded a nonempty browser index. Full hosted integration, browser and publication results follow separately. Roll back this change as one unit to restore the earlier image, sharding and CLI.

### 2026-12-15 — Strict tooling and native execution

Verified both published web assets on 6a871f6d96f8d0ab1bc77e600a5d308aff74ffaf and incoming 092a3b115620c6b1a4e8317b712380c716211dd2. All jobs passed. See [job and step durations](bun-hosted-20261215.md). The long Chromium download on the preceding run materially affected the comparison.

On the reminder-rules base, moved all 40 first-party JavaScript files to TypeScript, including the test runner, deterministic fixtures, parity tooling and ESLint configuration. Added a strict Bun tooling project to avoid changing global application fetch types. Direct Bun tests replace nine unit imports from node:test. Discovery returned identical sorted lists of 52 files before adding coverage. Three 500-scan runs on macOS arm64 took 108/124/93 ms with recursive readdir and 102/93/84 ms with Bun.Glob. Each isolated child is awaited even after failure. All seven shards and both Angular builds remain required. The separate Angular UI suite now runs for affected or uncertain inputs. Roll back renames, references, configuration and workflow together. No migration or contract change in this patch.

A tracked snapshot, byte-compared against the checkout, passed verify:affected, lint, contracts:check, test:unit (267 Bun, 97 Angular), both production Angular builds, strict test and tool checks, db:typed-sql:check and workflow verification. The extra UI suite passed 2,290 tests. Install denial paths, moderate audit, T002–T004 policy scripts and migration:differential passed (50 matches, three policy exceptions, zero differences). T035 and Linux smoke passed, with original and corrected runtime labels retained in T017. The local full integration pass is still running. The first DI case hit its five-second limit and passed on isolated rerun in 1.28 seconds. The absent ClamAV service was started and its clean/EICAR test passed. No timeouts or detection rules were relaxed. Exact-revision hosted results remain pending. Existing .agents copies remain outside the tracked snapshot.

### 2026-12-15 — Separate affected Angular UI shards

Run 49576872634 passed for b7e39d76df11577b343f9ad56c57f33a1af17639, including all 102 integration suites, the ten exact fixture files, the 14 live Playwright tests, both published web assets and the complete Angular UI suite. Its 203-second Angular UI step extended the unit job to 262 seconds. The step-level comparison is in [the stage ledger](bun-hosted-20261215.md) and [the benchmark report](../../benchmarks-ci.md).

Three independently installed read-only runners now compare the Angular CLI inventory to the UI source files and partition the sorted paths. The publisher waits for every shard. The original unit and web job, all backend gates and CI cache and credential restrictions remain intact. UI jobs do not use server code. A rollback to the preceding workflow and checker restores one serial UI gate.

Local bun scripts/ui-affected.ts with arguments 1, 2 and 3 passed 67 files each and 844, 710 and 736 tests respectively. Total 201 files and 2,290 tests, equal to the unpartitioned run. Three focused selection tests, workflow policy, ESLint and strict checking passed. The first local live browser run logged a transient Vite syntax error and missed the Lead pipeline navigation control. The unchanged full repeat passed 14/14 in 28.3 seconds with five workers. The cause remains unconfirmed. Under overlapping load the profile suite's Prisma deploy timed out locally. The same test passed alone in 7.32 seconds. No timeout changes. Hosted timings for the partitioned revision must be checked after push.

### 2026-12-15 — Browser provisioning and dependency audit

All 15 jobs passed for 54af7f81ef36f6c7845ad549ef36a8ec430727e1 (199 seconds, maximum verification job 176 seconds) and incoming resource planning ab7bb3198aa26451bc259e4af57f51f89c3fd65f (235 seconds). Both published assets were verified for each SHA. See the [stage ledger](bun-hosted-20261215.md).

Bun audit at low severity found [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) on the original and optimized locks. Updated the five existing 11.0.8 overrides to 11.0.13. A comparison of all resolved identities found this single change. The separately required 5.x line stays intact. Frozen installation, install denial tests and bun audit --audit-level=low passed with 992 packages checked and zero findings. The tracked candidate passed verify:affected, lint, contracts:check, test:unit (283 Bun and 97 web), workflow policy and db:typed-sql:check. A second local checkout is unnecessary for normal development. The snapshot excludes pre-existing untracked workstation skills.

The three headless jobs previously downloaded both Chrome for Testing and Chrome Headless Shell. Using an empty Playwright browser directory with only chromium_headless_shell-1208 and ffmpeg-1011, all 14 live Playwright journeys passed in 21.3 seconds. The T035 sandbox and Linux image checks passed. The final resource-planning build also passed all six smoke checks (2,179,197,192 arm64 bytes). Restore the browser install flags and their assertions together if a headed channel becomes necessary.

The local integration command started with 101 files before two upstream additions. All ran. Three failed on the first pass (DI timeout, absent scanner and profile migration timeout). All passed on focused repeats. The two incoming suites passed locally. The five-second DI test remained intermittent immediately after rebuilding, with one failure followed by passes in 1.64 and 1.24 seconds. No gate was relaxed. The combined final SHA still requires its own hosted receipts.

## 2026-12-15 · T035 build reuse and integration inventory

Baseline fab4aa11fad2a246f9309136742a89fc0c072090, [run 49640983918](https://github.com/nirzaf/AuditSphereJS/actions/runs/49640983918). Image took 184 s, shards 2 and 4 took 189 and 166 s. In six earlier pushes ending at 49638783621, summed Bun file durations were higher on shard 2 in five runs. Three proposal suites moved to shard 4. Four previously omitted files now cover practice rates, rate APIs, session revocation and PDF inspection in the regular gate. All 107 suites retain fresh processes. T035 now overlaps its host tests with the existing image build and consumes both background results once.

On macOS arm64 with Bun 1.4.5 the staged snapshot passed frozen installation, verify:affected (296 Bun tests and both Angular builds), lint, contracts:check, verify-ci-workflow and bun audit (992 packages, no findings). The four suites passed 13 tests directly. An unlisted integration probe failed inventory validation. Injected Chromium and image failures propagated 43 and 47 respectively, with the latter after real PDF, document and seccomp checks. Standalone T035 retains its own builds. No runtime, dependency, schema or contract changes. Revert the CI scheduling changes independently of the expanded inventory if hosted results regress. No PR timing or production workload claim.
