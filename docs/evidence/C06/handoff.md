# C05 and C06 verification, 2026-12-15

## Scope and provenance

Work in progress against the [two pinned repositories](../../parity/README.md). The prior audit file named by the register was unavailable locally. This pass followed its recorded sequence and checked the source walkthrough in `docs/execution/auditsphere-execution-current-slice.md`, the source QuestionnaireSeed, AcceptanceRules, AcceptanceQuestionEvidenceService, AcceptanceWorkspaceQuery, UiEndpoints.Acceptance and the corresponding Angular files. No provider, release or production data changes.

## Changes and controls

- The commercial module owns client questionnaire evidence. Migration `202612150018_acceptance_question_evidence` adds one table, two unique indexes, scoped client and actor keys, payload and hash checks and row and truncate protections. The local API role receives SELECT and INSERT. No historical evidence references were converted into attachments. Previously approved scoring rules remain bound to their original template versions. New versions require fresh firm approval.
- The source and target share 62 CE and 32 RV prompts. CE 1.1 and RV 1.2 carry 21 and 3 required attachments respectively. Five responses have no evaluation impact. Sixteen mandatory favorable policies can force Red. RV-016 remains pending and blocks continuance readiness. The separate engagement dual-key gate stays in place.
- `question-evidence.ts`, `client-acceptance-ui.ts`, `acceptance-questions.ts`, `acceptance-rules.ts`, `workspace-ui-controller.ts`, `apps/api/src/security-controls.ts` and the Prisma schema implement the source upload, skip and download routes in [the matrix](../../parity/matrix.tsv). The UI endpoints follow the existing API exclusion from v1 Swagger. Static contract verification alone cannot verify them.
- An immutable action records actor, request, hash, question, bank, generation and revision. Current attachments are shared by client and generation as in the source. Unlike the source's target-filtered decision check, a decision on another route for the same client, path and generation also closes evidence changes. Otherwise the shared evidence could change after approval. The decision digest includes attachment metadata. Test separate opportunity and engagement combinations before cutover.
- Uploads use the existing bounded PDF worker. Stored bytes are checked against length and SHA-256 on read. There is no separate malware clearance or external storage acceptance in this slice. Confirm retention, data residency, scanning and backup handling before rollout.
- Rollback must preserve the evidence table and revisions. The prior binary uses text references, so disable acceptance writes before reverting it. Do not authorize decisions against the old readiness rule. No rollback rehearsal or historical .NET data transfer has been performed.

## Reproduction

Run `bun scripts/parity/source-inventory.mjs <read-only-checkout>`, then `bun scripts/parity/matrix.mjs`. Run `bun --bun run build:server` before tests. The focused unit command is `bun scripts/run-bun-tests.mjs packages/server/tests/acceptance-rules.test.ts tests/security-hardening.test.ts`.

The integration suites are `apps/api/tests/{client-acceptance,client-assessment,acceptance-scoring,opportunities,unlisted-service-requests}-ui.integration.ts`. Pass their expanded paths to `bun scripts/run-bun-tests.mjs --integration` on a Docker host. Windows lacked a native Docker engine. The local runs used temporary test copies with the Testcontainers start/stop replaced by WSL Docker, isolated databases, the Compose PostgreSQL 18.6 image and increased startup timeouts. Prisma deployed the actual migration history. These runs do not certify the standard Testcontainers harness. The PDF fixture is synthetic. CE-001 goes through HTTP and other prerequisite PDF rows are seeded to stay below the upload limit. The test verifies a decision is blocked with text references alone.

For screenshots, build a disposable copy of the source `src/AuditSphereOps.Ui` with its own angular.json and the workspace Angular dependencies linked as node_modules. Run the pinned CLI under Bun with `build --output-path=build` inside the copy. Build the target with `bun --bun node_modules/@angular/cli/bin/ng.js build ui`. Set `AUDITSPHERE_REFERENCE_BUILD` to the absolute path of the independent build/browser directory. Run `node node_modules/@playwright/test/cli.js test --config scripts/parity/visual.config.ts` with Node 26.15.0. The Playwright 1.58.2 comparisons intercept HTTP using fixed session, qualified lead and one-question assessment fixtures. They assert live controls before full-page PNG comparison. They do not exercise the .NET runtime or prove authenticated parity.

| Fixture | Width | Matched SHA-256 prefix |
|---|---:|---|
| Discovery with jurisdiction edited | 390 | 7EDDDCF426C2 |
| Discovery with jurisdiction edited | 1440 | A7A213525AE0 |
| Evidence deferral reason entered | 390 | 61A1B1F696A1 |
| Evidence deferral reason entered | 1440 | 4B125A39B729 |

## Verification results

Local Windows, Bun 1.4.5, pinned Angular CLI 22.3.1, Angular 22.3.3, PostgreSQL 18.6 through Ubuntu WSL. The source question text, section, category, answer type and adverse lists were compared with both TS banks. No differing prompts or adverse codes were found. The independent UI tree comparison ignoring CRLF showed only the accounting presentation and practice time tracker specs and the source proxy file differed. Public assets matched.

| Check | Result |
|---|---|
| `bun --bun run verify:affected` | Boundaries, Prisma generation, server build, tests typecheck and both Angular production builds passed. Bun tests 203 passed, 1 failed on duplicate skills. |
| `bun --bun run lint` | ESLint and boundaries passed. The final skills check rejects the pre-existing untracked .agents/skills. Two files differ from .claude/skills. Neither copy was removed. |
| `bun --bun run contracts:generate`, `bun --bun run openapi:generate`, `bun --bun run contracts:check` | Passed after LF regeneration. No tracked JSON content differences. .gitattributes now pins both outputs to LF to avoid fresh Windows checkout drift. |
| Focused Bun command above | 17 passed, 111 assertions. |
| Five PostgreSQL suites above | Each passed in isolation with WSL bootstrap substitutions. Earlier attempts hit connection loss and migration timeouts. The upload test initially returned 415 until the HTTP envelope recognized the PDF route. Retained PDF integrity, authorization, request replay, stale generation and revision, blocked deletion, continuance, scoring independence, reviewed receipts, discovery and service disposition were exercised. |
| `bun --bun run test:ui` | First run 2,277 passed and 5 failures in presentation.spec.ts. Added a jsdom object URL and download spy, answered the content review request and made teardown unconditional. Focused rerun 62 passed. Final full run 2,282 passed across 201 files. jsdom still logs scrollTo warnings. |
| Playwright visual config above | 4 passed. Source and target PNG files in dist/parity-screenshots are local outputs. |
| `bun --bun run test:e2e --workers=1` | Served dist/web/browser on loopback. 10 passed, 2 live journeys skipped, 2 Profit and Loss tests failed because Connect received 404 from the static server. Both passed separately with a synthetic empty GET imports response. No live journey or clean full-suite pass claimed. |
| `git diff --check` | Passed for tracked changes. |

The C06 register identifier is outside the T### task recipe map. No execution-ledger status was promoted. Release verification, provider acceptance, data migration parity, financial reconciliation, backup restoration and rollback remain open. The literal HTTP matrix is an inventory across all modules. No success can be inferred for untested paths from a matching Angular implementation.

## 2026-12-15 · Partner decision for a pending questionnaire policy

Source `583595d6e5177eb8818f7283083c1e1c895f937e`, reviewed after the target reached `3ed771cbb9d342369eab2981feb6bff497971e76`. Implementation started on `e96ca29` and synced through `dbcd3de`. Compared the source AcceptanceRules, AssessmentCommandWorkspace, AcceptanceDecisionService, assessment-command decoder and Angular spec. No schema change. The preview and write both require Partner authority. A nonempty list consisting solely of pending policy items may be resolved by that decision. The evaluation names RV-016, remains Amber unless Red, and leaves the readiness flag unchanged. The Angular decoder accepts the authorized preview with false readiness. Missing evidence, adverse answers without clearance, open reviews and Red still prevent acceptance.

- `bun scripts/run-bun-tests.mjs packages/server/tests/acceptance-rules.test.ts` passed 13 tests and 70 assertions. Includes a Green score held at Amber, a preserved Red result, an empty list and mixed blockers.
- `bun --bun node_modules/@angular/cli/bin/ng.js test ui --watch=false --include="apps/ui/src/app/features/acceptance/assessment-command.spec.ts"` passed 17 tests. Angular CLI MCP reported Angular 22 with web and ui workspaces under one angular.json.
- `bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-assessment-ui.integration.ts` passed in 194.20 seconds with PostgreSQL 18.6 and NestJS. The first generation includes an HTTP evidence upload. Generation two refused missing evidence, then used three seeded PDF records. The remaining policy item appeared in the Amber evaluation. The Partner preview remained unready, the command returned a generation-two receipt, and the retained decision disabled further decisions. The application build was refreshed during database startup. Hosted verification on a clean checkout remains a separate check.
- The Windows test startup and migration budgets account for the local WSL bridge. No test assertions were disabled. No fresh .NET backend run, production identity, external evidence store, or post-decision browser comparison was exercised.

After syncing through `dbcd3de`, `bun --bun run verify:affected` passed with 228 tests and both Angular builds. `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs` passed. The refreshed register has 176 literal HTTP candidates and 970 total rows.
