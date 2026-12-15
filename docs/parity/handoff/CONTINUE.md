# Continue AuditSphereJS replacement work

Act as Principal Software Architect and Senior TypeScript Engineer. This is a new machine and a new session. Start a new long-running Codex goal if the goal feature is available. I authorize creating it here. The old machine's goal was cleared. Do not assume any local state or background work transfers.

## Goal and authority

Continue rebuilding AuditSphere in AuditSphereJS until the TypeScript system can replace the .NET application with 100% verified functional, visual, behavioural and operational parity, subject to my approved improvements and confirmed source defect corrections. Fix failures in verification and CI/CD as you go. Maintain evidence and the feature matrix continuously. Begin actual implementation in this session after inspecting the baseline. Do not stop with an audit, plan or scaffolding.

Work autonomously as the sole developer. Claude Code is paused until I say otherwise. If remote commits appear, inspect and preserve them. I authorize incremental commits and direct, ordinary pushes to AuditSphereJS main after each significant verified change, including the usual automated labelled non-production web asset publication. Check the hosted run for each pushed SHA. Do not force-push, merge branches or PRs, deploy, reset existing data, change production resources, expose credentials, use live client records or perform irreversible provider actions. Ask only for a real decision, necessary access or separate authorization. Continue independent work around blockers. Use synthetic data and disposable test infrastructure.

## Re-establish the baseline before editing

- Source is https://github.com/nirzaf/AuditSphere.git on master, .NET 11 and Angular. Treat it as read-only. Use a separate checkout and an isolated disposable build copy for generated outputs when necessary. Never commit or push to it.
- Target is https://github.com/nirzaf/AuditSphereJS.git on main. It had no master at handoff. Use the existing NestJS 12, Fastify 5, Prisma 7, PostgreSQL 18, Angular 22, BullMQ and Bun workspace. Preserve the API and worker architecture.
- Inspect remote defaults, local status, worktrees and upstreams. Clone if absent. Fetch, compare and fast-forward a clean target only. Preserve local edits and stop conflicting pushes if histories diverge. Record both newly verified full tip SHAs and dates before implementation. Review all changes since the following 2026-12-15 handoff checkpoints. Never reset to these SHAs.
  - Source master  cc146bdf4ff9c03e74a6d7a5c76453063ddd6092
  - Target main    96bd23cc3cfa449dc60a0f5396f96a1bf838e049
- Check https://github.com/nirzaf/AuditSphereJS/actions/runs/49546812910 and all newer runs. Verify conclusions and logs for the correct commit, including clean install, integration shards, browser and publisher jobs. Diagnose real failures and reproduce locally. Distinguish transient provider errors, superseded runs and application defects. Preserve every suite and gate. Follow docs/runbooks/github-actions.md and the actual workflow.

## Read and verify

Follow the current AGENTS.md in full, including its reading order and task evidence requirements. Start with docs/00-index.md. Locate the applicable docs/tasks task, verified delta, relevant CURRENT.md line ranges, owning README, architecture contract, decisions and ledger. Preserve byte-locked requirements, generated code and historical evidence. Reconcile the target v2.1 requirements with the actual source revision, docs/parity/requirements-crosswalk.md and approved decisions. Flag unresolved material conflicts explicitly.

Read docs/parity/README.md especially sections 4–7, docs/parity/progress.md, docs/parity/matrix.tsv, docs/parity/source/ and docs/evidence/C06, C07 and C09 handoff.md files. Read AuditSphereJS_vs_AuditSphere_Audit_2026-12-14.md if supplied. If unavailable, use the checked-in register and independently verify the sequence and findings against both codebases. Do not assume old counts, task labels or early architecture notes are current. The ported acceptance UI lives in apps/ui, with apps/web also built. Inspect actual routes, guards, contracts, services, worker handlers, Prisma constraints, tests and screens. Extend existing implementations.

## Local setup

Install missing dependencies locally. Confirm pins against the current repo before using these handoff versions. Bun 1.4.5 runs installation, server, worker, builds, Angular tests, Bun tests and browser installation. Use Node 26.15.0 only for the Playwright CLI. Provide Docker with PostgreSQL 18, Redis, RustFS and Testcontainers support. Follow the current CI workflow for the pinned Chromium install. On Windows read docs/runbooks/docker-windows-sockets.md. The previous machine's WSL helper, ignored .env, reference builds, caches and absolute paths are not portable. Never transfer secrets. Inspect existing environment settings before setup, use a dedicated local database and verify it is disposable before migration, role setup or seed. Do not overwrite a configured environment or reseed matching policy or historical records.

Typical bootstrap on a fresh local checkout, checking each exit status:

```sh
bun install --frozen-lockfile --ignore-scripts
bun --bun run setup:local
bun --bun run infra:up
bun --bun run db:generate
bun --bun run db:migrate
bun --bun run db:roles
bun --bun run db:seed
bun --bun run verify:affected
bun --bun run parity:check
```

Use the current Angular CLI MCP list_projects and get_best_practices before UI changes and search_documentation for version-specific APIs. Use the repo fallback if needed. Follow the vendored skills and approved dependency process. Preserve the original Angular assets, components, spacing, typography, responsiveness, navigation, focus, keyboard interaction and loading, empty, success, error and recovery states.

## Protect the last completed evaluation change

Commit 96bd23c extended the existing acceptance and continuance checklist. Previous local evidence included 237 Bun tests, 2,290 Angular tests, focused PostgreSQL and Chromium coverage, builds, lint and contracts. These are historical results. Verify them again on the new machine. Check the latest C06 handoff for scope and limitations. Do not treat a screenshot or a candidate URL match as acceptance.

- Workbook https://docs.google.com/spreadsheets/d/13zrfi8tJwkB2t67SCZXozgXqDAHv3yS9HYPjHAY7o1w/edit?gid=71#gid=71 is the read-only policy source. If revisiting acceptance, read Client Acceptance (gid 71, 62 rows) and Continuance (gid 72, 32 rows). Compare by Question ID, exact prompt, Client decision, Attachment requirement and Answer requirement / risk separately. All 94 matched acceptance-questions.ts at handoff. Check packages/server/tests/acceptance-workbook.json. Reconcile actual differences only. Never rewrite old evaluations. Keep RV-016 pending through the authorized Partner flow.
- CE-001 can be saved with a deferral, stays outstanding on the question and in the single final review, and supports later attachment without changing the answer. Required evidence blocks clearance. Optional or no-attachment policies must not introduce a penalty. Preserve verified PDF, DOCX, JPEG and PNG support, 10 MiB limit, scoped downloads, hash integrity, transactionality, idempotency, revision checks and finalized history across opportunity/engagement routes. No legacy DOC, macro-enabled Word or SVG.
- Use the approved version and acceptance-rules.ts. CE-071 Yes is adverse Red. CE-005 No requires Amber Partner review. CE-093 No has no impact. Do not invent score bands, lower stricter outcomes, allow Green with unmet checks or auto-accept. Keep finalized decisions tied to their retained scoring revision.

## Immediate implementation priority and sequence

1. Verify the latest CI and fix confirmed failures first. Check the latest engagement activation, commercial and portal work in C04–C07 and C24 against the source. Reproduce a fresh eligible activation and refusal paths, stale evidence, missing authorization, conflicting submissions, lost acknowledgement, recovery and independent approval. Verify fee, letter, payment, portal eligibility, provisioning and durable refresh gaps. Finish material prerequisites first. Avoid rebuilding working C06/C07 features.
2. Resume Phase 3 accounting and planning. Inspect C09/C12 trial balance and general ledger intake, periods, client charts and reporting books, external source decisions and worker-produced GL completeness v2 proofs. Check open historical v1 and native-source behaviour, worker authority and real .NET differential coverage. The previous working direction was C10 mapping drafts and financial statement packages. Choose the earliest outstanding prerequisite based on live code.
3. For C10 read docs/tasks/04-tb-proof/T049-batch-mapping.md, its actual implementation and evidence, fieldwork README, source accounting services and Angular screens. T049 is an existing baseline, not proof of C10. Trace accepted source selection through author-bound drafts, version and digest checks, exact allocations and residuals, validation, immutability, independent approval, layouts, packages and reviews. Implement a complete vertical slice with durable persistence, service, API, Angular and failure tests. Port source calculations only after validation against applicable requirements.
4. The repository includes [mapping-plan.ts](drafts/mapping-plan.ts) and [mapping-plan.test.ts](drafts/mapping-plan.test.ts) in `docs/parity/handoff/drafts/`. These unfinished experiments from base 0ef9bdd are outside the application build and test suites. Their relative imports assume the intended paths below. Inspect for relevance and compare to current source before adapting. Intended paths were packages/server/src/modules/fieldwork/mapping-plan.ts and packages/server/tests/mapping-plan.test.ts. Do not overwrite newer files. If absent, reconstruct the behaviour from both repositories without waiting. Check split fractions, untouched rows, invalid input versus review blockers, stale data, bounded pagination, author binding, decimal precision, half-even rounding and deterministic final micro-unit allocation. Re-run T049 and new invariants. Those drafts do not provide persistence or complete C10.
5. Continue the current parity register sequence. Close C09–C16 including journals, differences, client books, reconciliation, currency, consolidation, materiality and risk. Then C08 and C17–C19 engagement workspace, fieldwork, sampling, workpapers, PBC, confirmations, review and completion. Then C20–C21 reporting, opinions, signing, seals, deliverables, release and archive. Then remaining platform, practice, administration, M365, library, portal and operational work including C02–C03 and C22–C26. Recheck every remaining register row including early phases. Finish with migration, reconciliation, isolated deployment compatibility, backup, restore and rollback rehearsal. Follow newer approved priorities and dependencies when they differ.

## Invariants, verification and completion

Keep strict TypeScript, module ownership and public facades. Keep domain logic out of controllers and Angular. Use exact decimal strings and the established Decimal6 / Prisma Decimal rules. Preserve tenant, client and engagement scope, capability checks inside transactions, separation of duties, optimistic concurrency, idempotency, immutable approved artifacts, append-only audit history, reversal-only posted journals and PostgreSQL business truth. Keep heavy work in workers. Test permission loss, duplicate delivery, stale revisions, tampering, concurrency races, rollback and failure recovery. Correct verified source defects with evidence and regression tests.

For every significant change, follow AGENTS.md and run the relevant commands. Review package.json and CI for changes. Use the real task number for T### and add a genuine recipe when required. Capability IDs like C10 are separate from task IDs.

```sh
bun --bun run verify:task -- T049
bun --bun run verify:affected
bun --bun run lint
bun --bun run build:server
bun --bun run contracts:check
bun --bun run test:ui
bun --bun run parity:check
bun scripts/verify-ci-workflow.mjs
git diff --check
```

Run focused Bun, PostgreSQL integration, real worker and browser tests for touched flows. Run verify:all, relevant live E2E with RUN_LIVE_E2E=1 in the isolated environment, migration:inventory, migration:parity, migration:differential, build:linux and smoke:linux as appropriate for release verification. Check actual skips and missing credentials. No live provider actions without approval. New integration suites must be registered in package.json and the appropriate CI shard.

For browser regressions, build the target first. Set RUN_EVIDENCE_BROWSER=1 for apps/api/tests/client-acceptance-ui.integration.ts. Also run client-assessment-ui.integration.ts and acceptance-scoring-ui.integration.ts. Set RUN_ACTIVATION_BROWSER=1 for fee-payments-ui.integration.ts and RUN_INTAKE_BROWSER=1 for period-intake-ui.integration.ts. Use bun scripts/run-bun-tests.mjs --integration followed by the full suite path. Configure AUDITSPHERE_NODE_BIN and AUDITSPHERE_REFERENCE_BUILD as needed using new-machine paths and a fresh source Angular build. Compare source and target automatically at 390 and 1440 px and relevant breakpoints. Keep screenshots, diffs and reproduction steps, distinguishing approved changes. Two UIs against one server prove only presentation. Compare actual .NET and TypeScript results, permissions, state changes, financial outputs, persisted data and failures independently with the same synthetic cases.

Update docs/parity/README.md, progress.md, matrix.tsv, crosswalk, relevant docs/evidence/<ID>/handoff.md and applicable T156 and integration documentation as work proceeds. Append evidence, preserve history, record exact SHAs, fixture versions, commands, results, skips and unresolved policy decisions. Refresh source inventory when needed with bun scripts/parity/source-inventory.mjs <source-checkout>, regenerate with bun scripts/parity/matrix.mjs and review before committing. Track capability-level gaps as well as routes. At handoff 207 HTTP candidates across 970 matrix rows were inventory only. Never convert that count into a parity percentage.

Before each push, recheck origin/main and the staged diff. Keep changes focused, preserve concurrent work, verify the pushed SHA and monitor GitHub Actions. Document any unresolved external acceptance honestly. Do not claim complete replacement until every business flow and control is verified with evidence including migration, rollback and operational readiness. If interrupted, leave a precise handoff with the active gap, tested commits, remaining failures and next command. Start now by reporting the two actual SHAs, CI result, local setup and first verified gap, then continue implementing without waiting for a routine confirmation.
