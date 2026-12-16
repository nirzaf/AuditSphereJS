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

## 2026-12-15 · Client evaluation and deferred evidence

Verified local main and origin/main at `0ef9bdd1bfaf56028faee1405d052b27fe5c3277` before making these changes. The [Client Acceptance](https://docs.google.com/spreadsheets/d/13zrfi8tJwkB2t67SCZXozgXqDAHv3yS9HYPjHAY7o1w/edit?gid=71#gid=71) and [Continuance](https://docs.google.com/spreadsheets/d/13zrfi8tJwkB2t67SCZXozgXqDAHv3yS9HYPjHAY7o1w/edit?gid=72#gid=72) tabs were read without edits. Compared Question ID, exact prompt, Client decision, Attachment requirement and Answer requirement / risk for 62 CE and 32 RV rows. Zero differences. The test fixture `packages/server/tests/acceptance-workbook.json` maps the ID in column A to the SHA-256 of the compact UTF-8 JSON array of columns C, D, F and G. No second question bank, policy reseed, migration or history rewrite.

- `question-evidence.ts` and `client-acceptance-ui.ts` append the optional answer and skip record together using the existing staff scope, client lock, generation, evidence revision, answer revision and request key. An empty deferral note records the evaluator's explicit choice. A skip or a free-text note never satisfies a required document. Attaching later leaves the answer untouched. The existing separate save, skip, upload and download operations remain available.
- `workspace-ui-controller.ts` checks the multipart media type with the name and verified bytes through the evidence service. The shared 10 MiB limit and exact content SHA-256 remain in force. The download repeats integrity and content checks before returning an attachment with the verified media type and nosniff. PDF continues to use the existing reader. The new worker uses the pinned Bun image decoder with a 40 megapixel ceiling, checks PNG chunk CRCs and image framing and checks bounded WordprocessingML packages, their main document, relationships and macro exclusions. ZIP limits are 512 parts and 64 MiB expanded. No new runtime dependencies. These checks establish file format and readability, not malware clearance or authenticity of the submitted business facts.
- `acceptance-rules.ts` retains the approved scoring version and the more restrictive outcome. A mandatory adverse response such as CE-071 Yes is Red. An adverse Partner-review answer needs a Partner decision even after specialist clearance. Adverse no-impact answers do not change the score. Missing required evidence still blocks approval. RV-016 remains pending under the existing authorized Partner flow. A finalized evaluation uses its recorded scoring revision, including an unscored decision if no approved version was in effect.
- `checklist.ts`, `checklist.html` and `checklist.scss` keep the existing single checklist and final review. They show the saved answer independently of the attachment, identify outstanding evidence and let staff return to the file input. The final outcome combines text, color, score, reasons, missing evidence, unanswered items and identified risks. No automatic acceptance.
- The HTTP and Angular matrix entries point to the focused tests. The earlier fixture screenshots describe the earlier build. Live screenshots for this policy change use synthetic staff, clients and evidence with a real NestJS server and disposable PostgreSQL. The stakeholder changes intentionally extend the original UI.

### Verification on synthetic records

- `bun --bun node_modules/typescript/bin/tsc -b` and `bun --bun run build:server` refresh the worker entry points. The live run used `RUN_EVIDENCE_BROWSER=1` with `bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-acceptance-ui.integration.ts` against PostgreSQL 18.6. The fixture launched the pinned Node Playwright CLI against the built Angular UI, a real NestJS API and development sign-in. The integration passed in 361.50 seconds, including a Chromium pass in 40.1 seconds. The Windows-only container and migration budgets allow for WSL startup. No approval or assertion was disabled.
- The combined write rejected stale answer and file revisions, retried a request without appending duplicates and blocked acceptance with a deferral. The later attachment preserved the original response. HTTP checks covered all four media types, exact bytes, SHA-256, mismatches, macro parts, unsupported formats, another client in the same firm, a different firm and writes after finalization. The final decision kept its score and snapshot digest after retirement of the approved version.
- Browser checks used an approved synthetic rule fixture reused from the scoring tests. CE-001 remained Yes at revision 1 through a reload, deferral and upload of a synthetic registration certificate. A missing file kept the evaluation Amber. After attachment the synthetic score was 49 and the review became Green. CE-071 Yes produced Red and CE-005 No produced Amber. CE-093 No had no impact. No score bands were introduced into the application. [Mobile CE-001](deferred-390.png) shows the retained answer and outstanding document at 390 px.
- `bun --bun run verify:affected` passed boundaries, server and test type checks, production builds for web and ui and 237 Bun tests in 47 files with 81,876 assertions. `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.mjs` and `git diff --check` passed. The matrix check counted 207 HTTP candidates and 970 rows.
- `bun --bun run test:ui` initially found an outdated expected heading. The updated assertion checks the outstanding heading, return control and outcome. The complete rerun passed 2,290 tests in 201 files. The test environment logged two unimplemented Window.scrollTo warnings. Chromium exercised the real focus return.
- `bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-assessment-ui.integration.ts` passed in 368.23 seconds including the authorized Partner command and retained decision for a continuance with RV-016 pending.
- `bun scripts/run-bun-tests.mjs --integration apps/api/tests/acceptance-scoring-ui.integration.ts` passed in 128.98 seconds. The scoring test now uses the same Windows startup and migration allowances as client assessment. Independent Partner approval still controls whether a proposed revision takes effect.

### Finalization across routes

Response and attachment revisions are stored per client, generation and question bank. Decision authority remains specific to the opportunity or engagement. The response save path used to check only the decision on the selected route. The new test closes a synthetic client evaluation with a decline and then tries to change CE-001 through another confirmed opportunity for that client. The checklist, answer and review commands, deferred evidence and `client-assessment-ui.ts` preview now share the same finalization check. This does not grant a different route the original decision or prevent a fresh generation from collecting new responses.

- After the route protection change, `bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-acceptance-ui.integration.ts` passed in 239.79 seconds using the HTTP-only path. A new opportunity could not revise the finalized response. The retained score and decision digest survived scoring retirement. `bun --bun run verify:affected` again passed both builds and 237 Bun tests. Lint, boundaries, the matrix and contract checks passed again.
- The first desktop captures (`complete-1440.png`, `amber-1440.png` and `red-1440.png`) show a sticky workspace header across the tall review. The browser test now centers the review in a taller viewport and checks both bounds before capture.

### File inventory for this change

| Directory | Files |
| --- | --- |
| `packages/server/src/modules/commercial` | `acceptance-rules.ts`, `client-acceptance-ui.ts`, `client-assessment-ui.ts`, `question-evidence.ts`, `workspace-ui-controller.ts` |
| `packages/server/src/platform` | `pdf-readability.ts`, `evidence-readability-worker.ts`, `workbook-archive.ts` |
| `apps/ui/src/app/features/acceptance` | `checklist.ts`, `checklist.html`, `checklist.scss`, `checklist.spec.ts`, `assessment-command.spec.ts` |
| `packages/server/tests` | `acceptance-workbook.json`, `acceptance-rules.test.ts` |
| `apps/api/tests` | `client-acceptance-ui.integration.ts`, `acceptance-scoring-ui.integration.ts`, `question-evidence-fixture.ts`, `question-file-fixture.ts`, `question-file.test.ts` |
| `scripts/parity` | `evidence.live.ts`, `visual.config.ts`, `matrix.mjs` |
| `docs/parity` | `README.md`, `matrix.tsv`, `progress.md` |
| `docs/evidence/C06` | `handoff.md` and the synthetic screenshots recorded here |

RV-016 asks “Were significant deficiencies reported?” Its Client decision is pending, its attachment is optional and an unfavorable answer requires Partner review. The workbook and authorized Partner process remain the source of those decisions. No live client records, third-party storage, production identity or deployment were used.

### Final live verification

With the shared finalization check in place, `RUN_EVIDENCE_BROWSER=1` and `bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-acceptance-ui.integration.ts` passed in 222.27 seconds, including a Chromium pass in 17.3 seconds. The full [Green](complete-review-1440.png), [Amber](amber-review-1440.png) and [Red](red-review-1440.png) reviews fit inside the checked capture bounds at 1440 px wide. These are synthetic workflow captures. They do not establish complete application parity.

## 2026-12-15 · Second continuance

At JS 1f5e3a6 compared source cc146bdf AcceptanceJourneyTests.cs lines 170–189. Extended apps/api/tests/client-acceptance-ui.integration.ts. The first attempt hit the upload rate limit. The test now seeds prerequisite records as in the existing CE fixture. The HTTP workflow refuses an adverse answer, accepts the corrected Amber review with RV-016 pending, opens generation three and checks prior answer and reference retention with all 32 current responses and attachments empty. No policy change.

With the local OrbStack Docker socket and container socket override /var/run/docker.sock, `bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-acceptance-ui.integration.ts` passed one PostgreSQL test in 85.83 seconds. This run did not enable the browser.

A subsequent browser run timed out during disposable database migration while concurrent installs were active. After reducing disk contention, `RUN_EVIDENCE_BROWSER=1 bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-acceptance-ui.integration.ts` passed with Node 26.15.0 and Chromium 145.0.7632.6. The API test took 84.07 seconds, including a 6.0 second Playwright pass for deferral and subsequent evidence. The new second continuance assertions run over HTTP. Browser coverage of the second continuance itself remains open.

Using the same socket settings, separate runs of `bun scripts/run-bun-tests.mjs --integration` for apps/api/tests/client-assessment-ui.integration.ts and apps/api/tests/acceptance-scoring-ui.integration.ts each passed one test (30.40 and 17.52 seconds respectively).

## 2026-12-16 · Scoped image preview and admission checks

Compared the source at `bf9f44137377c850af4f750dc42fd75f71a67755`
(`UiEndpoints.Acceptance.cs`, `AcceptanceEvidenceFile.cs`, `AcceptanceQuestionEvidenceService.cs`)
with the target at `2c95fc95c8d5aea48efeaa027af4ad5975f3677c`. This extends existing operations,
not the route inventory. No database migration, assignment of access, or scoring-policy change.

- The checklist opens attached JPEG/PNG images separately using the existing scoped download URL
  plus `?preview=true`. The server verifies the exact stored byte count and SHA-256, decodes the
  image, checks current read authority and session again, and sends `inline` only for a qualifying
  image. The ordinary link remains an attachment. Responses are no-store, nosniff and sandboxed.
- New images and inline previews allow up to 16 million pixels. Previously accepted images can
  still download within their old 40 million limit. Newly submitted DOCX files face additional
  relationship, embedded-part and field checks. A retained, authorized, exact request can be
  replayed without re-admitting that file in a new revision. Historical files are not rewritten.
- The JS questionnaire's required-evidence, deferral and final decision gates are unchanged. The
  reference's newer optional-evidence policy is not applied here. Word files and PDFs remain
  attachment-only. Binary Word `.doc`, full resolved PDF object validation, PDF previews and
  persisted canonical MIME metadata remain open. These checks do not establish malware clearance.

### Verification on synthetic data

- `bun --bun run verify:affected`: boundaries, server build, type checks, both Angular builds and
  411 Bun tests. Focused: four question-file tests and 25 Angular assessment tests. After the
  fixture split below, the test TypeScript project and lint were checked again.
- `client-assessment-ui.integration.ts`: real HTTP and PostgreSQL 18.6. New DOCX rejection,
  exact retained download/replay, JPEG and PNG, PDF/DOCX fallback, malformed preview flags,
  byte equality, revocation and wrong-client/wrong-firm denial.
- `client-acceptance-ui.integration.ts`: passed with the direct HTTP path and separately with
  `RUN_EVIDENCE_BROWSER=1`. The browser and protocol suite initially shared one loopback rate
  bucket and hit 429. Each test client now uses its own secured Nest listener over the same
  isolated database, with unchanged production limits. Playwright drove the built Angular page:
  answered and deferred CE-001, attached DOCX later, uploaded and opened a PNG from CE-005 in a
  separate tab without an opener, retrieved the original bytes, and checked Green/Amber/Red.
- Local infrastructure: disposable native loopback PostgreSQL replaced container startup only.
  The browser used Debian Chromium 156 and Node 26.15.0; it was not a run against Playwright's
  pinned Chromium build or a pixel comparison to the reference. Hosted workflows and a live
  deployment are separate checks.
