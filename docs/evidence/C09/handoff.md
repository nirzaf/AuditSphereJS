# C09 · 2026-12-15 · Reviewed trial balance intake

Source `3dc784f4cbfd233b4c8bb28d7e7d13edc195a7d6`, target baseline `522f0873094dbb790330bdb05e4744a2a5bf29aa`, then fast-forwarded to `3cdbe7c1a993097f482ed7a6cc221281fbe78754` for the concurrent C22 report. Compared `ClientAccountingService.Periods.cs`, `TrialBalanceUploadWorkspace.cs`, `TrialBalanceIntakeWorkspaceQuery.cs` and the Angular upload contract. The source snapshot used for the browser has the same UI tree as that source revision. See [parser checks](../T045/handoff.md).

- `202612150023_client_period_intake` adds client reporting periods, sealed datasets and exact rows. Client periods are separate from practice ledger periods. Only initial DRAFT creation is available. Creation records the author and timestamp. A prior period must belong to that client.
- `period-ui-controller.ts` and `period-ui.ts` expose client period creation, workspace, preview, import and reconciliation to the staff UI. Session and XSRF checks apply. The server resolves the client and engagement, checks membership and grants and requires FIELDWORK_EXECUTION for import. A client-wide write grant is required to create a period.
- The caller must review the current file SHA and revision. Each period transaction rechecks scope, periods and assent, then seals rows, validation intent and an audit event together. Imported rows retain the split CSV line number. Exact splits can be recovered after a partially successful batch. Reordered equivalents conflict. The original upload hash and per-period canonical CSV and cached-formula evidence are retained. A separate original workbook archive is still outstanding.
- `period-validation.ts` runs in the worker, locking one queued validation at a time. It checks row identity, currency and exact control totals and writes its result and validation audit event in the same transaction. The trigger constrains the operation lifecycle. This status alone grants no mapping, source approval, review or release rights.
- `apps/api/tests/period-intake-ui.integration.ts` runs in integration shard 3. `scripts/parity/intake.live.ts` is opt-in with `RUN_INTAKE_BROWSER=1`, `AUDITSPHERE_REFERENCE_BUILD` and the pinned Playwright CLI. Both Angular builds connect to the same isolated Nest application with synthetic data. No live .NET server comparison or external provider acceptance is implied.
- The contracts here use the existing staff UI routes outside the generated v1 API document. Remaining work includes GL, source acceptance, client books, validation under production load and a migration of historical accounting records. No cutover or production rollback was attempted.

### Verification

`bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` initially returned 415 at the multipart boundary. Added only the three UUID-scoped POST paths in `apps/api/src/security-controls.ts`. `bun scripts/run-bun-tests.mjs tests/security-hardening.test.ts` passed 5 tests with 62 assertions. The browser fixture uses a second listener with the same security configuration and database so each scenario has the normal upload budget.

The integration rerun passed in 158.54 seconds with PostgreSQL 18.6 and `RUN_INTAKE_BROWSER=1`. It covers session XSRF, access outside the assigned engagement, a missing grant, invalid date and prior period, duplicate period, missing period and stale assent, two concurrent imports, six-place amounts, immutable rows, competing validators, partial recovery after a later conflict and write-grant revocation. The validator was called directly against real durable operations. This does not test worker process restart or a production-sized backlog.

Playwright Chromium passed in 10.5 seconds. The complete upload panel before assent matched byte for byte with no masks. The target imported the reviewed upload. Refreshing the original Angular page's receipts returned the same table. Four 404 responses occurred elsewhere in the minimal browser fixture. This comparison covers the upload panel only.

| Width | Original | Target | SHA-256 of both PNG files |
| --- | --- | --- | --- |
| 390 | [Reference](reference-390.png) | [Target](target-390.png) | `2C134282119BECEE31A7ADE49381846ACCEEDDE3B2F8A718F827D51E66DEBCB9` |
| 1440 | [Reference](reference-1440.png) | [Target](target-1440.png) | `12548BFA1E8823331A5F4667D2A1C91313DD42EEC3EDA005C60191D653CD03F2` |

`bun scripts/parity/rehearse-upgrade.mjs` passed 108 → 113 PostgreSQL 18.6 migrations, replay, eight table privilege checks, column and validator privileges and isolated dump restoration of two synthetic firms. Period dataset state is the only dataset column the API can update. Neither direct CSV modification nor direct worker audit insertion is granted. Role tests query grants and the intake integration fixture connects as the test database owner. These checks do not establish a production legacy-data migration.

The C22 firm ledger landed in `dc4c74ff3419dd4573d646585d52707b185a765a` while this work was under test. Intake uses `202612150023_client_period_intake` after `202612150022_firm_ledger`. Both the multipart allowlist and the integration suite list include the ledger and intake paths. The local provisioner was missing all nine new ledger grants. It now allows API reads and inserts with updates limited to journal workflow fields and period status, revision and close time. The rehearsal also checks that supporting evidence and period codes cannot be changed by that API role.

With both migrations present, `bun --bun run verify:affected` passed server and Angular builds, test type checks and 221 Bun tests across 42 files with 81,562 assertions. `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs` passed. The matrix has 160 HTTP candidates and 970 total rows. The controller permits the reference's 25 MiB transport ceiling while the parser separately enforces 25,000,000 workbook bytes or 10,000,000 CSV bytes. The live browser run used a small CSV before that ceiling correction.

The combined rerun of `bun scripts/parity/rehearse-upgrade.mjs` passed 108 → 114 migrations, replay, 17 table checks, ledger and validator privileges and isolated restore of both synthetic firms on PostgreSQL 18.6.

## 2026-12-15 · Inspect and export the entire sealed source

Compared `TrialBalanceSourceWorkspace.cs`, `TrialBalanceDatasetQuery.cs`, `UiEndpoints.AccountingRecords.cs` and `tb-source.ts`. `period-source.ts` resolves dataset scope on the server. Rows are ordered by account and ID. A literal prefix filter affects totals across all pages, including a requested page past the end. The validation result is checked again before release. The CSV route requires session, XSRF and a current positive revision, ignores the view filter, neutralizes text formula prefixes, preserves numeric signs, and sends dataset and revision headers. The source's 50,000-row and 25 MiB download ceilings are enforced. Both routes use the expensive read policy. This change adds no migrations.

The UI intake and the older v1 TB path now admit the planning state required by [CURRENT line 592](../../requirements/CURRENT.md#L592). Archive and review states cannot upload. The UI path checks client archive and active holds, uses client-before-engagement lock ordering, and holds membership and grant locks during import. The source review page and upload panel share the same live integration fixture. The first inspection run completed both Angular downloads, then failed its last assertion because revoking every grant invalidated the session with 401. The revised fixture distinguishes that case from loss of read access while another active grant still permits sign-in.

`bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` with `RUN_INTAKE_BROWSER=1` passed in 134.63 seconds on PostgreSQL 18.6. Both Angular builds selected the uploaded dataset, filtered it, disabled export while the edit was unapplied, and saved the complete CSV in Chromium. The 15.3-second browser scenario checked both debit and credit as well as escaping of formula-like mapping text. The API fixture checked literal wildcard characters, empty pages with all-match totals, exact six-place amounts, stale revision, XSRF, download headers and both revocation paths. `bun scripts/run-bun-tests.mjs tests/security-hardening.test.ts` passed 5 tests and 64 assertions. Source acceptance and downstream consumption remain separate work.

Fast-forwarded to the shared firm-expense revision `d185055ef09121a54577c93fe16832c4a766143d`. The combined `bun --bun run verify:affected` passed both production Angular builds, TypeScript checks and 221 tests with 81,564 assertions. `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs` passed. Regenerating the matrix from both sets of changes produced 168 HTTP candidates in 970 entries.

## 2026-12-15 · Independent raw TB source decisions

Compared `SourceAcceptanceWorkspace.cs`, `AccountingSourceAcceptanceService.cs`, `MappedTrialBalanceSource.cs`, `UiEndpoints.AccountingRecords.cs` and the Angular `decodeAcceptance` shape. The staff GET and POST routes cover external TB splits. The staff principal must be assigned and have current `ENGAGEMENT_READ`. Acceptance additionally uses the existing reviewer-level `FIELDWORK_FINALIZE` permission. The importer cannot accept their own source even after a role change. An operational administrator has no independent business approval capability.

`202612150025_period_source_acceptance` adds append-only decision receipts. Current selection uses the latest serialized generation within firm, client, engagement, reporting period, currency and entity. These external splits have no native book. Their period fixes the accounting basis. PostgreSQL checks the relationship to the sealed source, identity hash, accepted balanced operation, different reviewer, active period and open engagement before insert. The command locks the client and engagement before rebuilding the actor-specific review, checks the supplied revision and evidence, then commits its audit event and receipt together.

The target combines the client profile generation with the client-wide accounting decision sequence for accounting views. Changing a source must invalidate a stale source review. Updating the commercial profile generation here would also revoke current AML approval and portal access. This separation preserves the ownership boundary. The review hash is server-local and covers target fields. Cross-runtime review hashes, native books, GL decisions and all downstream consumers remain unverified. The target models a frozen file through state and active holds. A separate amendment workflow remains open.

`bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed on PostgreSQL 18.6 in 140.70 seconds with `RUN_INTAKE_BROWSER=1`. A reviewer was blocked before technical validation, after grant revocation and during a hold. The importer still failed after being assigned reviewer authority. Stale and unchecked reviews and blank evidence failed. Two concurrent requests by the same independent reviewer gave one success and one duplicate refusal, one receipt and one audit event. Updating or deleting the receipt failed. The second reporting period stayed unselected and its earlier review went stale. The test did not switch between two accepted sources for the same period.

The Chromium comparison passed in 14.7 seconds. Both Angular builds read the same retained decision from the local Nest service. The panel images include the actual synthetic IDs, decision time, evidence reference and current selection. There are no masks. These images check the retained state. The reviewer write test uses authenticated HTTP. Other routes outside the minimal fixture still return 404.

| Width | Original | Target | SHA-256 of both PNG files |
| --- | --- | --- | --- |
| 390 | [Reference](receipt-reference-390.png) | [Target](receipt-target-390.png) | `3892890FC6A319DCD8959D40000EF81F5545EF4E360DA1F4C4F1B56846B370E1` |
| 1440 | [Reference](receipt-reference-1440.png) | [Target](receipt-target-1440.png) | `7CD4F5DE161E9E39492A4884C6DEF5D737113948ED60415A58A0686E9189C1E1` |

The isolated `bun scripts/parity/rehearse-upgrade.mjs` run passed the 108 to 116 migration upgrade, replay, 19 table checks, privilege checks and restore of the two synthetic firms. This is a PostgreSQL upgrade rehearsal. Conversion of the legacy production database still needs validation. After syncing the firm trial balance change, `bun --bun run verify:affected` passed (221 tests), as did `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs`.

## 2026-12-15 · Client general ledger CSV profile

Verified `GeneralLedgerCsvProfile.cs`, `ClientAccountingService.GeneralLedger.cs` and `GeneralLedgerUploadWorkspace.cs` against the TypeScript implementation. The source change through `583595d6` did not touch this profile. The GL and TB workers share the two concurrent parser slots and 60-second deadline. File identity preserves the original bytes. Journal and line order are canonicalized separately for the chunk and dataset digests. Decimal strings preserve the input scale. Validation requires a matching period and book, a published overlapping chart, active posting accounts and active dimension values. Monetary validation uses integer millionths.

- `pwsh -File docs/evidence/C09/ledger-digest-reference.ps1` uses System.Text.Json to produce `dff32a5eafd6b84fae7e176f7b5d44884b9d48b74e60a83dad21f36aea330c3d` and `090668dfb34bc516f43601aaf92e66a94bb5797e534ac76f18f15299d7c5be3b`. Both matched the TypeScript parser for the two-line leap-day fixture including Arabic, embedded quotes, a foreign currency and a 14-digit integer part.
- `bun scripts/run-bun-tests.mjs packages/server/tests/ledger-csv.test.ts packages/server/tests/workbook.test.ts` passed 25 tests, 125 assertions. Refusals include mixed scope, mismatched metadata, non-UTF-8 bytes, invalid dates, unsupported amounts, duplicate identities, invalid signs, offsetting unbalanced journals, inactive dimensions and worker saturation.
- `bun --bun run verify:affected` passed 227 tests. `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs` passed. No migration or HTTP handler added.
- These tests use a supplied context and a separately serialized reference fixture. The scope query, authenticated upload, immutable import, reconciliation, actual .NET API comparison and exhaustive Unicode case-folding comparison remain open.

## 2026-12-15 · C12 chart prerequisite for external client GL

Reviewed `UiEndpoints.Charts.cs`, `ChartWorkspaceQuery.cs`, `ChartPublicationQuery.cs`, `ClientAccountingService.Charts.cs` and the Angular chart contracts at source `583595d6`. The target baseline was `20c119e`. Client chart data is separate from the firm's own practice accounts. A client or firm-wide grant must cover the selected client, with an eligible engagement membership. Reads use ENGAGEMENT_READ, preparation uses FIELDWORK_WRITE and publication requires FIELDWORK_FINALIZE. The target refuses publication by the creator and anyone who supplied accounts or aliases. The source only checks the chart creator. The target also handles mixed existing and new parents in topological order and rejects an invalid tree before writing.

`202612150027_client_ledger_chart` retains author and creation time on charts, accounts, aliases and dimension definitions. Composite foreign keys bind parents and aliases to the chart. Child records are append-only. The only chart update is publication, retaining the reviewer, time and reviewed digest. The API role has column-level permission for publication. Client-wide changes are serialized under the client lock. Child additions check the draft and chart version and publication checks the complete account and alias digest. These client-level artifacts have no synthetic engagement audit entry.

- `pwsh -NoProfile -File docs/evidence/C09/chart-digest-reference.ps1` produced `ce8b6fd7696fde673f6c05caf305bf6bfccd56d1f814452ae80f04d1a647f439`. `bun scripts/run-bun-tests.mjs packages/server/tests/client-chart.test.ts` matched this value including Unicode, UUID order, parent, nullable fields and aliases. Changing the parent or alias changed the hash.
- `bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed with PostgreSQL 18.6 in 133.88 seconds. The fixture denied engagement-only read access, missing client scope and unknown alias accounts. It checked two competing creations, invalid dates, cycles, posting parents, duplicate identities, child-first batches, paged inspection, stale publication after alias insertion, a two-reviewer race with exactly one success, immutable published records and case-insensitive dimension uniqueness.
- `bun scripts/parity/rehearse-upgrade.mjs` passed migrations 108 to 118, replay, 23 table checks, column privileges and isolated restore of two synthetic firms. This rehearsal used the Windows WSL bridge. No production migration ran.
- The target returns false for versioned dimension-schema capabilities pending the separate schema workflow. No claim of chart UI parity, browser comparison, cross-runtime API exercise or full accounting parity. The ten HTTP patterns cover chart and dimension prerequisites only.
- After correcting a TypeScript UUID comparison in the author check, `bun --bun run verify:affected` passed with 231 tests, 0 failures. `bun --bun run lint` passed including 188 candidate routes and 970 matrix rows. `bun --bun run contracts:check` matched schemas and OpenAPI. `bun scripts/verify-ci-workflow.mjs` passed.

## 2026-12-15 · Reviewed external GL import and inspection

Compared `GeneralLedgerUploadWorkspace.cs`, `GeneralLedgerWorkspace.cs`, `GeneralLedgerQuery.cs`, `ClientAccountingService.GeneralLedger.cs` and UI decoders against source master `583595d6e5177eb8818f7283083c1e1c895f937e` and JS main `3c63b29a86ce786ec6208e7229e7d46bb0bd9343`. Six routes in `period-ui-controller.ts` use the staff session and the UI multipart allowlist. The ledger profile limits input to 10,000,000 bytes, 5,000 lines and 1,000 journals. `ledger-upload.ts` uses the existing parsing worker and resolves the engagement, unique client period, newest overlapping approved chart and active dimensions from PostgreSQL. Ambiguous periods and unavailable books fail closed.

Migration `202612150028_client_ledger_import` adds a batch, journals and postings. A transaction creates the staged rows, verifies the seal and appends the audit event. The seal trigger checks journal membership and dates, line counts, posting accounts, dimensions, exact functional balance per journal, currencies and active holds. Child changes are append-only during staging. Only the seal column is updatable by the API. `ledger-source.ts` reads sealed batches under the exact authorized engagement, computes totals over the full filtered population and bounds drill-down at 1,000 lines. The trial balance and GL share an intake lock order. Staff session revocation is checked again inside the locked transaction.

- `bun --bun run db:generate` and `bun --bun run build:server` passed. `bun scripts/parity/rehearse-upgrade.mjs` passed migrations 108 to 119, replay, 26 table checks, seal-column privileges and restore of two synthetic firms. `bun scripts/verify-ci-workflow.mjs` passed.
- `bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed on PostgreSQL 18.6 in 127.24 seconds before the session race was added. Concurrent imports returned one batch and one seal event. Changed file bytes or dimensions invalidated review, equivalent normalized postings were blocked, and nonposting accounts, unknown dimensions, unauthorized access, invalid filters and sealed row changes were refused. Exact debit and credit each reached `100000000000000.000000`. Filtering by intercompany code returned an unbalanced subset. A page beyond the last line still reported the full totals.

- `RUN_INTAKE_BROWSER=1` with the same command, `AUDITSPHERE_REFERENCE_BUILD=dist/parity-reference-4e1a935b/build/browser` and the pinned Node Playwright CLI passed in 157.45 seconds. A second staff session was revoked while its import waited for the client row lock. The write failed with HTTP 401 and zero batches. The source and target Angular builds previewed the same 2027 GL CSV. The target submitted, the reference replayed and both returned the same receipt. Each then opened the source, applied a stable journal ID filter and inspected both lines. The test reran the TB comparison and byte-compared four GL region pairs. SHA-256 for both PNGs in each pair follows.

| Region | Width in CSS pixels | SHA-256 |
| --- | --- | --- |
| [Preview](gl-preview-reference-390.png) and [target](gl-preview-target-390.png) | 390 | `dc9068b3dbec0038338994c1abcbaa78bca0c14ea88644e82887e4fd294a2666` |
| [Preview](gl-preview-reference-1440.png) and [target](gl-preview-target-1440.png) | 1440 | `4ba67ef4557a213e6ff9849b8126411e01b92141a3524c79e7a7b0c8713c6ab2` |
| [Journal](gl-journal-reference-390.png) and [target](gl-journal-target-390.png) | 390 | `5d66af7d44556353721ce8e5a7aea746dd36806574c654a5b74d135de9a0531c` |
| [Journal](gl-journal-reference-1440.png) and [target](gl-journal-target-1440.png) | 1440 | `892ff8933de5f2cb7e63a96b2d3ec6f7b205eff18fb7138a415b8ac1709934b1` |

Both clients used the same isolated Nest service. This covers selected panels, with no real .NET backend exercise. GL acceptance, completeness, books, native capture, larger chunked uploads and journal-risk decisions remain separate. No production database was touched.

After typing the shared Playwright page and locator collection to resolve TS7034, TS7005 and TS7006, `bun --bun run verify:affected` passed with both Angular builds and 231 tests, 0 failures. `bun --bun run lint` passed with 194 candidate handlers across 970 rows. `bun --bun run contracts:check` matched runtime schemas and OpenAPI.

## 2026-12-15 · Independent GL acceptance

Reviewed `SourceAcceptanceWorkspace.GeneralLedger.cs` and `AccountingSourceAcceptanceService.cs` at `583595d6e5177eb8818f7283083c1e1c895f937e` against target `ac73e15d12be0e0e8b0991a49fd7185e090cf8b0`. `period-acceptance.ts` and `period-ui-controller.ts` now handle the two GL acceptance routes. `ledger-source.ts` reads the current GL decision for the assigned engagement and period. The selection is ordered by serialized decision generation to avoid clock ties. GL and TB approvals advance the combined accounting generation without changing the client's commercial approval inputs.

`202612150029_client_ledger_decision` binds each append-only decision to a sealed batch and independent user. The insert guard checks scope, source hash, reviewer identity, engagement state, active holds and period. Only one decision per batch can be retained. The evidence reference, decision and audit event are written together under client and engagement locks.

- `bun --bun run build:server` and `bun scripts/verify-ci-workflow.mjs` passed. `bun scripts/parity/rehearse-upgrade.mjs` passed 108 to 120 migrations, replay, 27 table checks, privileges and restore of the two synthetic firms.
- `RUN_INTAKE_BROWSER=1` with `bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed in 163.91 seconds. Missing evidence, unconfirmed submission, importer self-approval, an active hold and stale reviews after a TB decision failed. A second reviewer could not reuse the first reviewer's revision. Two correctly bound approvals produced one decision and one audit entry. The GL workspace showed the retained decision and the TB selection retained its prior decision. PostgreSQL blocked changes and deletion.
- `scripts/parity/intake.live.ts` passed in 25.1 seconds including both prior intake workflows. The [390 px reference](gl-decision-reference-390.png) and [target](gl-decision-target-390.png) receipts matched SHA-256 `08c99928ec05dba7f663ca78af9a8cbaaba6a42284fe4781ad4d7b605eedb131`. The [1440 px reference](gl-decision-reference-1440.png) and [target](gl-decision-target-1440.png) matched `842611d3e17e923be5eae1fa835a8ff8bbb627e645749b20aaace6b3c1d6c0f1`. Both Angular builds read the same isolated NestJS database. The screenshots cover the retained decision only. No independent .NET server run or professional completeness determination.
- `bun --bun run verify:affected` passed builds and 231 tests, 0 failures. `bun --bun run lint` passed including 196 candidate routes and 970 matrix rows. `bun --bun run contracts:check` matched runtime schemas and decorated API contracts.

## 2026-12-15 · Reporting books, period evidence and completeness calculation

Source master `583595d6` and target `955f549`. Reviewed `ClientAccountingService.Books.cs`, `UiEndpoints.Accounting.cs`, `AccountingPeriodEvidenceQuery.cs`, `ReportingScopeResolver.cs`, `GeneralLedgerUploadWorkspace.cs`, `AccountingAnalysisService.GeneralLedger.cs` and `GeneralLedgerCompletenessWorkspace.Review.cs`.

`202612150030_client_reporting_book` adds the client book and a nullable, scope-bound GL reference. Existing unbooked GL batches retain their original identity. A book stores its inclusion rule, basis, currency, status, revision and author. The GL upload now binds the exact period and optional book to the review, persisted batch, audit event, inspection and acceptance. It refuses a functional currency different from the selected book. The source checks the period currency but does not enforce this additional book currency check. The target also restricts period evidence to readable engagements even for a user who has client-level authority. Reads check the scope again after a repeatable-read snapshot. This change covers four evidence pages, excluding the index and other categories.

- `bun --bun run db:generate`, `bun --bun run build:server` and `bun scripts/verify-ci-workflow.mjs` passed. `bun scripts/parity/rehearse-upgrade.mjs` passed migrations 108 to 121, replay, 28 table checks and isolated restoration of two synthetic firms.
- `RUN_INTAKE_BROWSER=1` with `bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed in 173.20 seconds including the prior browser journeys. The fixture checked a duplicate book race, invalid codes and currencies, permissions, prior and subsequent periods, book identity through GL import, independent source receipt IDs, worker control totals, and two engagements in one client and period. A user assigned only the first engagement saw two ledger batches. A second user with both memberships saw all three. No book-specific browser screenshots were taken.
- `pwsh -NoProfile -File docs/evidence/C09/completeness-reference.ps1` used independent .NET decimal arithmetic, ordinal sort and invariant formatting. Two opposite account differences with a third unknown opening produced absolute residual `0.000004` and SHA-256 identities `2fc9097193edf72dd73a9f419c2ec8cb55499bc86c6d2a25820a0d4bd0be19b6` and `335148b8cdda788522ce4ba446d3b8d0fde7fe48f3708a067c3b2365257ddaa9`.
- `bun scripts/run-bun-tests.mjs packages/server/tests/ledger-completeness.test.ts` passed two tests against those identities, including non-BMP text, exact sums beyond safe integer precision, missing versus explicit zero openings, ordinal account keys, malformed groups, partial counts and date bounds. This verifies the pure v2 calculation. It does not establish completeness preparation, durable work, review or approval.
- `bun --bun run verify:affected` passed with 233 tests across 46 files, 0 failures. `bun --bun run lint` and `bun --bun run contracts:check` passed. Matrix generation and `bun scripts/verify-ci-workflow.mjs` passed with 201 HTTP candidates across 970 rows. Source advanced to `cc146bdf4ff9c03e74a6d7a5c76453063ddd6092` during verification. Its three commits touch tests only and do not change these accounting contracts.

## 2026-12-15 · External GL completeness v2

Reviewed source master `cc146bdf4ff9c03e74a6d7a5c76453063ddd6092` against target main `ec5c473ffd807466e605542cfb59aafaa76896c8`. Compared the three `GeneralLedgerCompletenessWorkspace` partials, the calculation handler, `AccountingPeriodEvidenceQuery` and the Angular completeness view. Source Angular is unchanged from the initial `4e1a935b` browser snapshot.

- `202612150031_client_ledger_proof` binds a retained request to its engagement, operation, sealed ledger, closing dataset and optional prior-period dataset. A v2 request is unique per ledger and closing dataset. The SQL guards reject changed requests, terminal results and decisions. Completion and failure retain a service audit record in the same transaction. A decision is independent and cannot replace another review.
- `ledger-proof.ts` serves workspace, plan, preparation, residual pages and decisions. `ledger-proof-worker.ts` claims queued operations with row locks, checks preparer authority before and after calculation and retains the exact result. The period evidence page excludes residual populations. The worker processes at most five operations per poll. Jobs that fail a business check require investigation.
- The scoped single-period TB endpoint accepts an optional `bookId` to provide an opening and closing dataset for matching reporting books. This is an additive transport choice. The copied multi-period Angular form still sends no book. The same file cannot be relabelled with another book by replay. The Angular fixture inspects an already prepared proof.
- `bun scripts/parity/rehearse-upgrade.mjs` passed 108 to 122 migrations, replay, 30 table checks, role provisioning and isolated restore of two synthetic firms. This rehearsal does not cover conversion from legacy .NET databases.
- The first HTTP run found that a supplied opening ID replaced the empty eligibility filter for an unbooked GL. A conjunctive lookup now keeps both constraints. The rerun passed in 197.60 seconds including `RUN_INTAKE_BROWSER=1` with `bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts`. Competing requests and independent decisions each gave HTTP 200 and 409. Two concurrent workers processed one proof. Missing opening was unknown, blocked approval and allowed rejection. The fully covered two-account proof matched at six decimals and retained its approver. Direct changes to a completed result and a review were refused.
- The approved review region matched at [390 px](gl-proof-target-390.png) and [1440 px](gl-proof-target-1440.png) against [mobile](gl-proof-reference-390.png) and [desktop](gl-proof-reference-1440.png) reference builds. Paired SHA-256 values were `d9ad9ec1a4cf6222636dec88968d93ede4743e540ef14b1e4d9cdca693d175b4` and `132c7c31cf97c3346944e013239fa0ec5634d54ea52a87e3aab679b88ec56a24`. Both builds used the isolated NestJS server. No live .NET differential, historical v1 import, native opening, high-volume stress result or operational release is claimed.
- The worker login check first failed with PostgreSQL 42501 on `RoleGrant`. The role needs column-level SELECT on `id` in addition to the grant filters and projected scope. No grant author, free-text reason or update privilege was added.
- `bun --bun run verify:affected` passed both Angular builds, the server build and 233 tests in 46 files. `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs` passed. The generated matrix has 207 candidate HTTP handlers and 970 total rows.
- After the grant fix, the complete `RUN_INTAKE_BROWSER=1` integration command above passed in 255.34 seconds, including Playwright in 36.6 seconds. The disposable PostgreSQL 18.6 database used the repository provisioner in an isolated temporary directory. A separate Bun process connected as `auditsphere_worker` and produced the balanced result. Revoking FIELDWORK_WRITE after a third enqueue gave a retained FAILED operation, null result and exactly one failure audit event. Approved and rejected period evidence and the empty second page matched the review detail. The API fixture still connects as its test owner.

### 2026-12-15 · Specialist schedule history by reporting period

Source cc146bdf4ff9c03e74a6d7a5c76453063ddd6092 AccountingPeriodEvidenceQuery.SpecialistSchedulesAsync and target base 097f00adb8607f1d8ac23b24cfefb66c961b9da8. Added GET /api/ui/accounting/periods/{id}/evidence/specialist-schedules in period-ui-controller.ts and period-evidence.ts. Shared retained-profile checks with specialist-inspection.ts. No database, public contract, or mutation changes.

The target also limits rows to readable engagements with preparation or posting authority. Counts and pages use the same filter. The snapshot includes all retained revisions, ordered by ID. The target currently stores drafts only. The exact period record, full nine-category evidence index, independent decisions and browser navigation to this category remain open.

- bun --bun run build:server and RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed on disposable PostgreSQL. Two revisions, UUID ordering, exact money, predecessor identity, hidden internal fields, reviewer access, missing period, invalid page, empty second page and post-revocation denial for both actors were checked. Four existing browser journeys passed against the same service.
- A tracked snapshot with byte-compared code passed verify:affected (292 Bun tests and both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. The untracked .agents/ directory remained outside the snapshot.

### 2026-12-15 · Exact period record

Compared AccountingPeriodRecordQuery at cc146bdf4ff9c03e74a6d7a5c76453063ddd6092 against b20affea50994bee3befd58160dc82aafd6d69ff. Added the read-only reporting period route, client and engagement scope recheck, first reporting book and latest visible completed package with its approved mapping. No migration or public OpenAPI change.

- RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in 72.98 s on disposable PostgreSQL. Checked a pending build, completed package and mapping, separate subsequent period, unknown ID, reviewer read and revoked authority. The first run exposed a shadowed variable in the new assertion. The second matched both refresh buttons. Renamed the fixture and matched the exact accessible name.
- Four Playwright journeys passed. Both Angular builds opened the period route, rendered the package link and correct mapping URL and refreshed with HTTP 200. Two workflow handoff screenshot pairs matched at 390 and 1440 px. Both builds used NestJS. The separate evidence index remains unavailable. PBC and work task handoffs are absent in target storage. No browser acceptance for those capabilities or the complete page.
- Byte-checked tracked code passed verify:affected including 293 Bun tests and both Angular builds. Lint, contracts:check and bun scripts/verify-ci-workflow.ts passed. The pre-existing untracked .agents/ directory stayed outside the snapshot.

### 2026-12-15 · Period evidence index and retained handoffs

Compared AccountingPeriodEvidenceQuery and AccountingPeriodRecordQuery on source cc146bdf4ff9c03e74a6d7a5c76453063ddd6092 to target base 8ebb9dd560839e7223b72a8c1d0a8d5e7756f3d8. Migration 202612150046 adds four immutable retained projections. API SELECT only. No worker grants, public OpenAPI changes or application write paths. The period record now includes the first visible open task and non-closed request. The new index and three paged routes use the same scope filters as the corresponding counts.

- RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in 128.79 s on disposable PostgreSQL 18.6. Compared all nine counts with pages, checked inaccessible engagements, an off-by-one request start date, closed requests, completed tasks, revocation, immutable records, an Int64 above the JavaScript safe range, six-place amounts and same-time proof ordering by UUID.
- All four Playwright journeys passed. Both Angular builds opened the period, displayed nine choices, paged 25 then one task, switched to two requests and three specialist revisions, then displayed the proof with signed item total -0.000001. The proof table matched at 390 and 1440 px. Both builds used the same NestJS fixture.
- bun scripts/parity/rehearse-upgrade.ts passed 108 to 137 migrations, replay, provisioning, API read-only and worker exclusion on each projection, and isolated pre-upgrade restoration for two synthetic firms. Reverting application code leaves the additive tables intact.

The fixture inserted synthetic retained data as the disposable database owner. No source extraction, production migration, live PBC or task lifecycle, professional reconciliation or downstream approval was verified. The PBC projection retains the latest receipt ID supplied with its snapshot. Owner display is restricted to visible memberships. Existing sealed-source and completed-proof filters remain in effect.

The byte-compared tracked code snapshot passed verify:affected (293 Bun tests and both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. The untracked .agents/ directory was preserved outside that snapshot.

### 2026-12-15 · Reconciliation inspection

Compared ReconciliationWorkspaceQuery and ComputeReconciliationItemManifestDigest on source cc146bdf4ff9c03e74a6d7a5c76453063ddd6092 with target 14fc6279bcfa4b44db047b36c2429c2b70ea5003. Migration 202612150047 adds immutable parent-scoped items. GET /api/ui/accounting/reconciliations/{id} checks the current exact source and book, ordered item population, journal revisions and retained proof across two snapshots. The reference explicitly blocks reuse without an independent control population. No approval, valuation or public OpenAPI change.

- RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed on disposable PostgreSQL 18.6 in 85.83 s. Tested TB, GL, ambiguous binding, missing proof, historical zero residual, inaccessible engagement, revoked grants, unsafe integer refusal, changed page-two items blocking page one, invalid pages, 20,000 items at page 799 and rejection at 20,001.
- Four Playwright journeys passed. Both Angular builds followed the evidence link, displayed independent control and journal blockers and paged through 26 items and back. Blockers and latest proof matched in four screenshot pairs at 390 and 1440 px against shared NestJS data.
- bun scripts/parity/rehearse-upgrade.ts passed 108 to 138 migrations, replay, API read-only privileges, worker exclusion and isolated restoration. Code rollback can leave the additive table intact.
- Byte-compared tracked snapshot verify:affected passed both Angular builds and 293 Bun tests. Lint, contracts:check and bun scripts/verify-ci-workflow.ts passed. The existing untracked .agents/ was left outside that snapshot.

Synthetic retained data only. Cross-runtime digest interchange, real data migration, live reconciliation preparation and subsequent valuation are open. The period page preserves decimal Int64 strings. The detail decoder requires safe numeric integers, so oversized revisions are refused.

### 2026-12-15 · Generic reconciliation preparation

Compared ReconciliationPreparationWorkspace and AccountingPreparationAuthorization at cc146bdf4ff9c03e74a6d7a5c76453063ddd6092 with target d8b98e3bb5e68f56d80917c8dd6ac633835c80da. Added five UI routes for source selection, state, preview, save and historical receipt recovery. The source unconditionally refuses both generic commands without a distinct independently evidenced control. No reconciliation or receipt is written by these commands. Migration 202612150048 adds read-only historical receipts.

- Initial context requests failed because the ledger query selected createdAt. Switching UUID parameter binding alone did not resolve it. Corrected to importedAt and narrowed the optional trial balance hash fallback. Removed the temporary compiled diagnostic.
- The unchanged reference rendered a general ledger while showing the deep-linked trial balance details. The two-option Angular regression failed before the selection fix and passed afterward with bun --bun run test:ui --include='**/reconciliation-create.spec.ts'. The browser explicitly selects the requested trial balance on the reference. The target must display it on arrival. Both then select the ledger.
- RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in 73.58 s. Verified distinct account counts, ledger row count, actor-specific basis, inaccessible scope, mismatched kind, missing assent, duplicate accounts, blocked preview and save, absent receipt, historical actor-only receipt and conflicting hash. Four browser journeys passed. Current source and period matched at 390 and 1440 px with the same NestJS service.
- bun scripts/parity/rehearse-upgrade.ts passed 108 to 139 migrations, replay, read-only privileges and isolated restore. A byte-compared tracked snapshot passed verify:affected including 293 Bun tests, both Angular builds, lint, contracts:check and bun scripts/verify-ci-workflow.ts. Existing untracked .agents/ remained outside this snapshot.

Historical receipts use synthetic owner-loaded records. Actual migration, independently controlled native AR/AP and bank preparation and valuation remain open. No public OpenAPI change.

### 2026-12-15 · C13 valuation preview and historical receipt replay

Base 4db7b53, source cc146bdf. Fieldwork now serves preparation, preview, confirmation and receipt lookup under the reconciliation for ECL and inventory. No public contract change. Independent control remains unavailable for generic source-only schedules. A confirmation can replay a matching historical receipt but cannot publish a new result.

- bun test packages/server/tests/valuation-calculation.test.ts passed 3 tests and 21 assertions. Seven calculation vectors and one intent hash matched a .NET 11 harness using the source expressions and serializer. This comparison covers only those vectors.
- bun scripts/parity/rehearse-upgrade.ts passed migration from 108 to 140, replay, grants and isolated restore. Migration 049 stores historical receipts with API read access and no worker access.
- bun --bun run build:server and RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed. A malformed exponent returned 400. Verified stale actor basis, blocked save without receipt, actor isolation, exact replay and conflicts using synthetic records. Four browser journeys passed, including blocked valuation preparation and reference panel comparisons at 390 and 1440 px against the same NestJS service.
- bun --bun run test:ui --include='**/valuation-preparation.spec.ts' passed 7 tests. Byte-compared tracked implementation passed verify:affected (296 Bun tests and both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. Existing untracked .agents/ excluded from the snapshot.

Actual historical import, full .NET service comparison, native control preparation, valuation evidence review and approval remain open.

### 2026-12-15 · C13 historical ECL and inventory inspection

Target 88423d9 against source 6213c33. Migration 050 adds immutable, firm-scoped RetainedValuation records. The fieldwork analysis route preserves retained amounts, checks the calculation, verifies related journal scope and exposes source and independent review blockers. No public OpenAPI change.

- bun scripts/parity/rehearse-upgrade.ts passed 108 to 141 migrations, replay, 30 table checks, API read and worker denial checks and isolated restore of two synthetic firms.
- bun --bun run build:server and RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in a final integration run of 81.75 seconds. Verified valid ECL and inventory amounts, stale inventory, a difference off by one millionth, malformed assumptions, self-review, immutable records, revoked access, wrong engagement, kind and page, missing journal and a journal from a different trial balance. Four browser journeys passed. Both Angular builds rendered matching retained amount panels at 390 and 1440 px and navigated back to the exact reconciliation.
- bun --bun run test:ui --include='**/analysis-review.spec.ts' passed 7 tests. The byte-compared implementation snapshot passed verify:affected (296 Bun tests and both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. Existing untracked .agents/ stayed outside that snapshot.

The reference browser build at cc146bdf shares the unchanged accounting UI with 6213c33. Both browsers used NestJS and synthetic historical data. No independent .NET HTTP comparison, production data conversion, linked procedure results, analytical or journal-risk inspection, or new approval is claimed.

### 2026-12-15 · C13 scoped evidence queue

Base a6799b6 against 6213c33. Fieldwork now reads reconciliations, ECL, inventory and specialist schedules from one snapshot, rechecking staff access and engagement ownership. No migration or public contract change. Revert the queue commit to roll back.

- Installation on the default external cache stalled. Used a temporary local Bun home and byte-compared staged implementation with frozen dependencies, excluding existing untracked .agents/. Bun 1.4.5 verify:affected passed 296 tests and both Angular builds. Lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun --bun run test:ui --include='**/evidence.spec.ts' passed.
- RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in 72.97 seconds with synthetic PostgreSQL data. Verified denied, empty and populated queues, sibling engagement isolation, revoked access, generation agreement and terminal status without review. Four browser journeys passed with Node 26.15.0. Both Angular builds changed page size, advanced, refreshed, opened the exact ECL record and produced byte-identical queue panels at 390 and 1440 px. The earlier redundant standalone API run on the slow home directory was stopped after the full run passed.
- Both browsers used NestJS. Independent .NET HTTP comparison, the 20,000 row boundary at scale, analytical reviews, journal risk and linked procedure results remain open.

Correction for 357bad8. The original standalone API run finished before the stop request reached it. Its final output confirms one pass, zero failures in 198.89 seconds including startup. The separate 72.97-second browser-enabled run remains the functional comparison.

### 2026-12-15 · C13 historical journal-risk flags

Base c709a4c against 6213c33. Fieldwork reads retained flags through their scoped ledger batch. Migration 051 preserves missing transaction references for explicit historical warnings. No public contract change. Roll back the service separately while retaining the additive table.

- bun scripts/parity/rehearse-upgrade.ts passed 108 to 142 migrations, replay, role grants and isolated restore of two synthetic firms.
- bun --bun run build:server and RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed. Integration took 73.79 seconds. Checked missing transaction, score above 100, exact six-place score, self-review, immutable history, revoked access, page bounds and actor-specific review basis. Four browser journeys passed. Both Angular builds opened a queued flag and showed the missing original digest warning and decision authority. Rationale panels matched at 390 and 1440 px.
- The byte-compared implementation snapshot excluding untracked .agents/ passed verify:affected (296 Bun tests and both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and test:ui for analysis-review and evidence (8 tests).

Both browsers used NestJS. Fixtures map a source transaction to a ledger line in its batch. Real migration mapping, independent .NET service comparison, new indicators and procedure review remain open.

### 2026-12-15 · C13 retained analytical review

Base 24da1b1 against 6213c33. Migration 052 adds immutable, scoped analytical observations and comparison-period references. The fieldwork reader verifies original JSON bytes, typed inputs, currency, generation and signed movement over absolute prior. Roll back the service separately and preserve retained rows. No public contract change.

- bun scripts/parity/rehearse-upgrade.ts passed 108 to 143 migrations, replay, role provisioning and two-firm isolated restore.
- bun --bun run build:server and RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed. Integration took 73.72 seconds. Verified a near-limit amount and one-millionth mismatch, negative and zero prior, null budget, changed digest, wrong ratio, actor-specific basis, revoked access and immutable history. Four browser journeys passed. Both Angular builds opened the queued review, displayed the six-place amount and ratio and rendered byte-identical replay panels at 390 and 1440 px.
- Byte-compared implementation snapshot excluding untracked .agents/ passed verify:affected, both Angular builds, lint, contracts:check, bun scripts/verify-ci-workflow.ts and eight Angular analysis-review and evidence tests.

Both browser builds used NestJS and synthetic records. Source-system import, independent .NET HTTP comparison, native preparation and procedure approval remain open.

### 2026-12-15 · C13 retained procedure evidence

Base 975498c against 6213c33. Migration 053 retains scoped procedure, workpaper, result and link metadata. Fieldwork now projects links across analysis types and exposes eligible results. The source queue prefers reviewed status alone. The target breaks ties in favor of a current independently reviewed result. No public OpenAPI change. Roll back the service separately and retain the additive tables.

- bun scripts/parity/rehearse-upgrade.ts passed 108 to 144 migrations, replay, role checks and isolated restore.
- bun --bun run build:server and RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed. Integration took 77.33 seconds. Of 30 results, 27 were eligible and 28 linked in scope. Verified self-review, stale generation, supersession, sibling engagement, missing grants, immutable history, changed review basis and both 500/501 limits. All four journeys passed. Both Angular builds paged through 25 then three links and matched the second page at 390 and 1440 px.
- Byte-compared implementation excluding existing untracked .agents/ passed verify:affected (296 Bun tests and both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and 20 Angular evidence, analysis-review and evidence-actions tests.

Browser comparison used synthetic retained metadata and one NestJS backend. The selection API was exercised directly. Live import, .NET HTTP equivalence, workpaper content, action state, new links and review writes remain unverified.

### 2026-12-15 · C13 native accounting actions

Base 094614e against 6213c33. Migration 054 adds immutable accounting receipts, a unique review per evidence identity and API-only insert access for links and actions. Existing observations remain unchanged. State, preview, confirmation, history and lookup use the staff UI transport. Authorization maps review to ADJUSTMENT_POST. Each successful command commits a before view, decision or link and after-view audit event together. No public OpenAPI change.

- bun scripts/parity/rehearse-upgrade.ts passed 108 to 145 migrations, replay, role checks and isolated restore.
- bun --bun run build:server and RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed. Final integration took 77.75 seconds. Verified blocked self-approval, denied approval without procedure review, specialist changes requested, hold after preview, missing assent, competing identical approvals, one audit record per decision, actor-only lookup, conflicting intent, stale selection, immutable history and link persistence. Browser tests inspected an approved review, compared action history at 390 and 1440 px, selected a result, previewed a link, required assent, lost the response after commit and recovered the receipt. The first journal-reversal screenshot comparison differed. Two subsequent complete runs passed unchanged at that assertion. Cause unconfirmed.
- Byte-compared staged implementation excluding untracked .agents/ passed verify:affected (296 Bun tests, both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and 20 Angular tests covering actions, review and queue.

Both browser builds used NestJS and disposable synthetic data. The source stores changed status on mutable records. The target overlays append-only decisions. Historical conversion, native procedure execution, direct .NET HTTP comparison and production rollout remain open. Before rollback stop writers and reconcile committed decisions. Older readers cannot display the action overlay. Preserve the tables and audit trail.

## 2026-12-16 · Exact client dimension schema revisions (C12)

Baseline: `f96a676` and read-only .NET `bf9f4413`. Sources:
[HTTP contracts](https://github.com/nirzaf/AuditSphere/blob/bf9f44137377c850af4f750dc42fd75f71a67755/src/AuditSphereOps.Api/Ui/UiEndpoints.Charts.cs),
[exact draft mapping](https://github.com/nirzaf/AuditSphere/blob/bf9f44137377c850af4f750dc42fd75f71a67755/src/AuditSphereOps.Application/Accounting/ClientAccountingDimensionSchema.Application.cs),
[revision rules](https://github.com/nirzaf/AuditSphere/blob/bf9f44137377c850af4f750dc42fd75f71a67755/src/AuditSphereOps.Domain/Accounting/ClientAccountingDimensionSchema.cs) and
[transaction/approval checks](https://github.com/nirzaf/AuditSphere/blob/bf9f44137377c850af4f750dc42fd75f71a67755/src/AuditSphereOps.Application/Accounting/ClientAccounting/ClientAccountingService.Dimensions.cs).

- An authorized client preparer saves definitions, effective dates and stable
  IDs. Edits must carry the original revision, base and SHA-256; a successor
  needs the immediately preceding published revision. Published lookup checks
  the exact firm, client, schema, revision ID, ordinal and versioned digest,
  then rebuilds the stored snapshot. No lookup substitutes the latest record.
- Existing chart authorization is the local boundary: client- or firm-wide
  capability plus eligible scoped membership, with a fresh check before return
  or commit. Saving and resolving require `FIELDWORK_WRITE`; publishing requires
  `FIELDWORK_FINALIZE`. Exact independent review requires that finalization
  capability and `ENGAGEMENT_READ`. These capabilities are not proof of
  complete equivalence with the upstream accounting role matrix.
- Corrected two source handoff gaps. The original chart editor retains the
  publish payload only in the preparer's session, while its API rejects the
  creator but does not retain all intervening editors. The target keeps
  immutable editor receipts and disallows *any* author or editor as publisher.
  A second staff member can open the preparer's client-specific review link
  and supply the exact schema ID, draft ID and digest. The separate read-only
  form cannot list clients or edit drafts. A reviewed definition set and
  impact acknowledgement are required before publication. This extra
  exact-review read and Angular page do not count as upstream API operations.
- Migration `202612160103` is additive. Composite foreign keys, a single client
  sequence, a locked draft and retained edit seals protect member identities.
  PostgreSQL disallows rewriting published records. There is no implicit
  selection of a schema in GL intake, or change to postings, flat dimensions,
  existing reporting periods or archived evidence.

Local verification: the focused schema rules, six Angular chart tests, the
production UI build, lint, type checks and 422 Bun tests passed. On an isolated
PostgreSQL 18.6 database, the authenticated period-intake HTTP suite exercises
competing edits, rejection of stale and cross-client requests, creator/editor
separation, published immutability, successive revisions and historical lookup.
The opt-in `RUN_DIMENSION_BROWSER=1` path in that suite also exercised the
built UI and the listening API in two independent Chromium contexts, from
draft entry through reviewer-only publication. PostgreSQL upgrade, role and
restore rehearsal passed on synthetic data. Local database startup used a
loopback adapter in place of container provisioning, not a mocked application
or mock database.

Digest tests use an independently framed UTF-8 example, not a live .NET oracle.
Ordinal case handling across all Unicode characters, downstream schema use,
external practitioner-role equivalence and production rollout are unverified.

The full period-intake run above used UTC. A separate local Asia/Qatar
cluster passed the two-browser handoff but failed a later financial-package
review cursor assertion (`statement-candidate-fixture.ts`, timestamp equality).
This remains a separate issue to diagnose, not proof of non-UTC compatibility.

## 2026-12-16 · Time-zone regression in the accounting review cursor

Reproduced against a fresh PostgreSQL 18.6 server with Asia/Qatar as the
default time zone: both API and worker read a stored 12:00:00.123 UTC as
15:00:00.123 UTC. PostgreSQL retained the correct epoch. The pinned adapter
rewrites the offset on the returned text without shifting its wall time.
The full period-intake fixture consequently included an item at its own
exclusive cursor. On `f021d20` the same suite passed against UTC.

Each new application connection now enters UTC before first use, without
altering the server, stored values or the public cursor contract. The API
test keeps a separate statement timeout while requesting Qatar time; a
separate worker process connects with New York time. Both returned the same
actual instant. The original exact-boundary and one-microsecond-later HTTP
assertions passed unchanged on the Asia/Qatar server. This does not verify
arbitrary transaction-pooling proxies, deployed data or live operation.

## 2026-12-23 — GL fingerprint memory

[Incremental ledger fingerprints](../C26/ac48-intake-envelope.md#incremental-ledger-fingerprints)
preserve the original digests while reducing peak allocations. Interactive
limits and accounting rules stay unchanged.

## 2026-12-23 — OPS-02 staged ledger validation

[Numbered ledger preflight](../C26/ac48-intake-envelope.md#numbered-ledger-preflight)
checked 250,000 synthetic postings locally. Durable staged import, recovery
and authorization remain open.

## 2026-12-23 — Private ledger parts

[Authenticated part storage and resume](../C26/ac48-intake-envelope.md#private-postgresql-ledger-staging)
use the existing preview and a separate upload and progress API documented
in the fieldwork README. Apply 202612230001_ledger_staging and provision
the API grants before use. Roll back the application first, retaining
ClientLedgerPart and its audit events. No automatic purge or publication.

## 2026-12-23 — Stored ledger review

[API process recovery and 250,000 posting read-back](../C26/ac48-intake-envelope.md#stored-ledger-review-and-process-recovery)
use the restricted API role. Review only reads existing staged evidence.
Rollback removes the review endpoint and retains all staged parts. There
is no new migration, accounting publication or retention policy.

## 2026-12-23 — Atomic stream publication

[OPS-02 measured ledger publication](../C26/ac48-intake-envelope.md#atomic-stream-publication)
uses 202612230002_ledger_stream_seal. Deploy the migration before the new
API. PostgreSQL verifies ordered file and normalized manifests against
the staged uploader, engagement, client and firm, and validates balance
by journal. The API inserts rows, marks the batch sealed and records the
audit event within the same intake transaction. Source acceptance remains
independent. The stream profile does not confer journal-risk authority.

Rollback must preserve the new schema, staged parts, immutable batches
and audit events. Stop new stream submissions and retain compatible
readers for published streams. Restoring the old row limit over existing
large batches would fail. No production migration ran.

Lint, verify:affected (649 unit tests and both Angular builds), contracts:check,
traceability and migration:rehearse (108 to 335, replay, grants and restore)
passed. The separate RUN_INTAKE_BROWSER=1 RUN_DIMENSION_BROWSER=1 period
intake suite passed in 119.83 seconds with six automated Chromium checks
of existing workflows. New publication cases ran through authenticated HTTP.

## 2026-12-23 — Multi-part Angular upload

[Resume and lost publication response](../C26/ac48-intake-envelope.md#multi-part-browser-recovery)
passed in the disposable period intake integration (119.77 seconds,
six automated Chromium cases). Ten focused Angular tests passed, including
wrong stream, mismatched totals and wrong digest refusals. Lint,
verify:affected (649 tests and both builds) and contract checks passed.
Rollback can remove the Angular entry point while retaining the API,
stored parts and sealed batches. The single-file flow remains available.
