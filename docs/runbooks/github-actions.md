# GitHub build and delivery

The Build and test workflow runs on pushes, pull requests and manual dispatch. It installs locked dependencies, provisions isolated PostgreSQL/Redis/RustFS fixtures, migrates and provisions database roles, compiles before seeding, runs unit/integration/browser tests, checks contracts and dependency advisories, builds the Linux image and exercises its runtime against real services.

Every verification job runs `bun --bun run setup:local` after install and before `bun --bun run build:server`. Prisma's project config requires `DATABASE_URL` even for client generation, so the setup creates an ignored, disposable `.env` on the fresh runner; jobs that use services start infrastructure only after the build. Integration shards pass their multiline file list as an argument array. The PDF-renderer, document-version and document-template suites stay together in the browser-enabled shard, which installs Chromium and applies the Ubuntu 24 AppArmor user-namespace setting required by sandboxed Chromium. The image gate installs the same browser and starts migrated, seeded PostgreSQL/Redis/RustFS before T035 and the Linux runtime smoke, then extracts the Angular bundle from that exact tested image for publication. The CI policy checker enforces this ordering, safe shard invocation and complete integration-suite assignment.

Successful push runs publish two seven-day artifacts: `verified-build-<sha>` (the Angular build and its SHA256 checksum, the only thing the publisher downloads) and `compatibility-image-<sha>` (the compatibility container image, `pigz -1` compressed, with its checksum). Pull-request runs execute every check but skip packaging, which only feeds publication. Successful main-branch runs also create public prereleases with static web assets and their checksum file, as requested by the user. Diagnostic service logs and browser test outputs are retained even after failures; local fixture infrastructure is stopped afterward. Private generated environment files are never uploaded.

Commit and push coherent verified milestones as implementation continues, as requested by the user. Inspect the worktree and remote first, preserve unrelated work, and inspect the GitHub Actions conclusion for the exact pushed commit. A queued or running workflow is not a passing check.

The user explicitly requested no deployment. The workflow only builds, tests and publishes downloadable assets. The compatibility image includes test tooling and is not a hardened production runtime. Web assets require an API and Microsoft tenant/drive configuration for connected workflows; publishing them does not establish complete product acceptance.


Runtime policy: Bun 1.5.0 runs installation, builds, the API and worker, backend unit/integration tests, browser installation and the compatibility container. Angular 22.3.3 builds and runs its Vitest unit tests under Bun (`apps/web/vitest.config.mts` pins `zod` to the contracts package's copy, which fixed the export loss seen in T016). Only the Playwright CLI runs on pinned Node 26.15.0 LTS, because Playwright 1.58.2 always loads TypeScript config and specs through a Node module-loader hook (`*.esm.preflight`) that Bun does not provide. The compiled API and worker are also smoke-tested on that Node release (`scripts/node-smoke.ts`, CI job `node-fallback`): startup, readiness, an authenticated read, a write with its audit event, one queued job and graceful shutdown. Bun remains the production runtime and test runner, and no `bun:test` suite is ported. One limit on Node: JPEG and PNG evidence needs `Bun.Image` (`platform/image-decoder.ts`), so it is refused there with a clear error. Only the browser and Node fallback CI jobs install Node. No suites are removed.

## Speed without caches (2026-12-14)

The supply-chain policy forbids restoring dependency caches, so CI speed comes from overlap and balance instead. `scripts/ci-background.sh` starts `infra:up` and the Chromium install in the background while `build:server` compiles, and every job waits for each background task (printing its log and failing with its exit status) before the first step that needs it; `scripts/verify-ci-workflow.ts` enforces that ordering. Integration runs in seven shards balanced by measured per-file duration; each file still runs in its own process against its own PostgreSQL container, so per-file isolation is unchanged. When you add an integration suite, put it in the lightest compatible shard and in the package script. The policy checker rejects duplicate entries and differences between the two lists in either direction.

On 2026-12-15 [run 49521229541](https://github.com/nirzaf/AuditSphereJS/actions/runs/49521229541) measured 369 seconds in shard 2, compared with 96, 114, 176 and 125 seconds in the other four. The rebalance moved 27 suites with a combined 185.76 seconds of measured test time to the browser, third and fifth shards. All 100 suites present at this change remain assigned once. Check actual elapsed times on subsequent builds before using these figures for future scheduling.

The image job starts the Chromium installation after setup. T035 compiles the host server once, then starts the compatibility build, waits for Chromium before the first renderer test and waits for the image before the sandboxed runtime test. Until 2026-12-26 the compatibility build started before the host compile. One server compile peaks at about 8 GB, and two at once are more than the 16 GB runner has. GitHub stopped the runner twice at this point, without a test failure ([run 51929182861](https://github.com/nirzaf/AuditSphereJS/actions/runs/51929182861)). Each wait propagates the original failure. Only the GitHub Actions image job may use `--ci-background`. Local T035 still performs both builds. Keep all workspace manifests in the Dockerfile before installation. The workflow check compares the filesystem with both suite lists so a file omitted from both also fails CI.

Measured baseline before this change (run 49352251072, commit 8a3be37, all on Bun): 6m22s wall clock for the full push pipeline, with the image job at 4m37s and the publisher spending 77s downloading the compatibility image it never uses. Record later measurements in `docs/benchmarks-ci.md`.


## Local verification of the 2026-12-15 failures

The [baseline run](https://github.com/nirzaf/AuditSphereJS/actions/runs/49476431240) failed on main at `4f1511dff46f6ce4da1c79912edaf62fd49400ab`. The publish job skipped. Reproduce the affected checks from a locked install with a disposable test database and Docker available.

```sh
bun scripts/verify-ci-workflow.ts
bun scripts/verify-bun-install-policy.ts
bun --bun run verify:affected
bun --bun run contracts:check
bun --bun run db:typed-sql:check
bun audit --audit-level=moderate
bun scripts/run-bun-tests.ts --integration apps/api/tests/proposal-dispatch-ui.integration.ts
bun --bun run build:linux
```

The TypedSQL query implementations and index in `packages/server/src/typed-sql/generated` must enter the Docker context. The generated Prisma runtime client remains excluded. The fingerprint includes both the query snapshot and the Docker ignore rules. The comparison normalizes line endings and compares just the generated star exports in sorted order. A changed module path, query body or duplicate export still fails. If the queries or schema change, regenerate with `bun --bun run db:typed-sql` against a disposable database, then review all generated differences.

The proposal dispatch test asserts that both new payment references are null on a proposal notification. This distinguishes the frozen proposal offer from later payment vouchers and settlement receipts. Integration test startup on Windows can take longer through a WSL Docker engine. The longer Windows migration deadlines do not change Linux runner limits.

A local rerun produces evidence for the working tree. Check the GitHub Actions run for the actual commit before reporting a passing hosted build.

## Parity register

The static job runs `bun --bun run parity:check` through lint. This uses the checked-in source inventory and requires no source credentials. For a count mismatch, duplicate operation or invalid route, inspect the inventory against the pinned source first. For a stale matrix, run `bun scripts/parity/matrix.ts`, review affected scenarios and commit the resulting changes with the code. The check compares literal route candidates and recorded scenario references. There is no functional coverage threshold.

## Recovering a web publication after a GitHub outage

On 2026-12-15 [run 49531004249](https://github.com/nirzaf/AuditSphereJS/actions/runs/49531004249) passed every verification job for `ac73e15`. The release create call returned HTTP 500. A paginated release lookup and tag lookup showed no matching release or tag. Rerunning only the failed publisher succeeded on attempt 2. The tag points to the verified SHA and the prerelease has the tarball and checksum.

The publisher now checks the local checksum before any write. It checks the main tip, release receipt and existing tag before retrying creation. It waits 5, 15 and 30 seconds between observations and makes at most three creation attempts. After a successful create it only reads. A matching prerelease must have exactly two matching SHA-256 digests and the correct commit and tag. A conflicting tag, draft, unexpected file or digest mismatch stops the job. Inspect these cases manually without overwriting published bytes. A newer main tip retains the prior skip behavior. No production deployment is performed.

Run `bash scripts/test-web-publisher.sh` from the repository root under Linux or WSL. It extracts the workflow shell block and exercises eleven offline cases, including a failed create, response loss, conflicting tags, failed lookups, supersession and tampering. The read-only static job runs the same test. `bun scripts/verify-ci-workflow.ts` checks the job boundaries and release safeguards.

### Bun verification and affected UI tests

The static job compiles the server once before lint and the two strict type checks. Angular builds use separate output directories. The unit job always runs backend and web tests. Three read-only UI jobs run the Angular UI suite for UI, shared package, workspace, configuration and unknown changes. Each compares the source files with Angular CLI discovery before selecting every third path in sorted order. Run `bun scripts/ui-affected.ts 1` through `3` to reproduce the partitions or `bun --bun run test:ui` for the complete suite. The UI workspace has no server imports, so those jobs omit Prisma generation and server compilation. Publication requires all three to pass. The diff uses the PR base or push predecessor and includes both sides of renames. Missing history selects the full suite. This extra selection never filters an existing gate.

The compatibility image installs frozen production dependencies and only the Chromium headless shell needed by the PDF renderer. BuildKit runs that stage alongside the full build. After T035 and Linux smoke, extract the browser directory from the image and check its index before packaging. Do not rebuild a different release bundle. Keep the permission boundary between read-only verification and the publisher. A rollback should restore the Dockerfile, workflow and policy assertions together.

The three Linux browser installations use Playwright's `--with-deps --only-shell chromium`. CI exercises the default headless channel. Keep the sandbox settings, PDF runtime probe, browser and live API tests. A future headed test or explicit full browser channel needs a compatible browser install in its owning job. The desktop developer profile is independent of these disposable CI installs.

## Collect candidate evidence

From the repository root with the candidate checked out and read access
through GitHub CLI, run `bun scripts/candidate-evidence.ts RUN_ID`. Use the
numeric ID of a successful main push or manual Build and test run. Save
stdout privately with the release review only on exit 0. The command reads
Git objects from HEAD, so uncommitted changes are excluded. It performs
no deployment or GitHub writes. Collect before seven-day artifacts expire.

The JSON records the commit, workflow and per-job attempts, required steps,
Angular file counts, GitHub artifact IDs and digests, prerelease tag and
web asset digests. SHA-256 covers the committed requirements, package and
runtime pins, lockfiles, Prisma schema and workflow. The Git tree ID covers
all migration paths and bytes. Inspect it with `git ls-tree -r HEAD:prisma/migrations`.
The web checksum file digest must match the expected checksum line derived
from the published tarball digest. The command relies on GitHub metadata.
It does not download or independently hash the artifact archives.

A job that skipped Angular tests cannot supply full-suite evidence.
Use a full run on the same candidate. Missing logs, expired artifacts,
incomplete jobs, mismatched tags or a different commit also prevent a
receipt. The collector checks the current 15-job workflow. Review its
expected jobs and step names when the workflow changes.

On fc22343b9aa8f48796ba5aa313f60a974dda0dfa the collector read run
51309642348, matched all 15 jobs, 88 + 87 + 87 Angular files and 338
migration scripts, and verified the web checksum metadata. Run 51306634445
belonged to another commit and returned exit 1 with no receipt.

This covers the CI portion of AC-53. Attach separate provider results,
upgrade and recovery evidence and signed professional decisions for that
same commit. Never infer approval or a release decision from this JSON.
