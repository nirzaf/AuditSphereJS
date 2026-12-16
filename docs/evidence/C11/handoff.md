# C11 adjustment journals and plans

## 2026-12-15 · Reversal projection regression

Base ccc3057dbb6ee4c40d60de2985f8e7abb3cb362a and source cc146bdf4ff9c03e74a6d7a5c76453063ddd6092. In the target a reversal changes the original status to REVERSED and posts a second journal with opposite entries. The adjusted balance projection formerly selected only POSTED rows. Its existing test expected an expense of 650 after reversing two accruals of 150 and 200 on a published 1,000. This left a negative adjustment even though each pair of postings should cancel.

With stronger per-FSLI assertions and before the fix, `bun scripts/run-bun-tests.mjs --integration tests/adjustments.integration.ts` reproduced 850 instead of 1,000 after the first reversal. The projection now includes the original posted entries as well as their reversals. The first pair restores expenses to 1,000 and payables to zero. The next accrual increases expenses to 1,200 and its reversal restores the exact initial rows. Both references remain visible for each pair. The published row remains 1,000 and drafts are excluded.

`bun --bun run verify:task -- T104` and `bun --bun run verify:task -- T103` both passed with PostgreSQL. No migrations or contract changes. This is the existing engagement projection only. The .NET CreateReversalDraftAsync workflow creates a draft for independent review and requires further work in the source-bound journal workspace. Plan reconciliation, frozen adjusted balances and downstream reassessment remain open.

The clean tracked copy passed `bun --bun run verify:affected` (250 tests), `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs`. No browser change. The original untracked duplicate skills remain in place.

## 2026-12-15 · Original adjustment journal creation

Base 182e2a700923bd6f58bfdb44971c58acb054b8f4 and source cc146bdf4ff9c03e74a6d7a5c76453063ddd6092. Migration 202612150034_period_journal binds the existing adjustment journal to one independently selected reporting dataset. The new immutable row retains the purpose, origin, preparer, review basis, reason, evidence reference, original lines and request identity. A database trigger checks the scoped source accounts and exact line values. The API role has select and insert access to this record. The existing journal service writes the balanced draft and audit event within the same transaction. The old direct posting command refuses period-bound drafts. These records are separate from the engagement-wide projection.

The QAR 2025 fixture uses the selected HQ dataset in a disposable engagement. The tests checked a planning-state refusal, fieldwork access, unselected sources, reviewer-only denial, wrong accounts, malformed amounts, imbalance, explicit review, stale context, concurrent replay of AJ-001, changed intent, receipt scope, grant revocation, retained history and refusal of direct posting. The exact source UI permits only ADJUSTMENT_MANAGE in existing adjustment states. Engagement references remain unique across datasets. Native sources, returned predecessors, independent actions, final plans and external posting are outside this checkpoint.

`RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed in 29.94s. Both builds rejected the one-millionth difference, displayed a balanced AJ-LIVE preview, then inspected the same retained revision. The target lost a successful response, reloaded and recovered the exact receipt before opening the draft. The reference reached it through the queue. Preview [390](journal-preview-390.png) and [1440](journal-preview-1440.png) and retained history [390](journal-history-390.png) and [1440](journal-history-1440.png) matched byte-for-byte. Both builds used Nest. Independent .NET persistence and runtime API-role acceptance remain open.

`bun --bun run verify:task -- T103` and `bun --bun run verify:task -- T104` passed. The clean copy with byte-compared code passed `bun --bun run verify:affected` (250 tests), `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs`. The untracked duplicate skills were preserved.

## 2026-12-15 · Submission, review, independent posting and reconciliation

Base 9e70d22f689add7e0f4819e30f74255b6f52c6f5. Read-only reference cc146bdf4ff9c03e74a6d7a5c76453063ddd6092, AdjustmentJournalWorkspace.Commands.cs, AdjustmentJournalService.cs and AdjustmentPlanService.cs. Migration 202612150035_journal_actions retains revision lines, action receipts and source reconciliation evidence. Existing records start at line revision one. A deferred constraint ties new lines to an accepted edit. The posting check uses only the current revision for source-bound journals and revision one for legacy journals. The API role receives SELECT and INSERT on the two new evidence tables. Legacy reversal refuses source-bound entries.

In the QAR 2025 fixture AJ-001 went through submission, return, correction from 10.000001 to 10.000002, resubmission, independent posting and two reflection decisions. The edit alone advanced the business revision. The original and both sides of the correction remained readable. The initial author, anyone who edited that revision and its submitter are excluded from review even if later granted both capabilities. A client book correction stays blocked until management decision support is available. Unlike the reference's replacement of draft lines, old revisions remain immutable.

`RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed twice, most recently in 30.52s. Checks include concurrent duplicate submission, changed intent, stale review, scoped receipt recovery, unbalanced corrections, dual authority, missing reflection evidence, direct posting and orphan line rejection, and immutable history. Both Angular builds showed identical AJ-LIVE submission previews at [390](journal-submit-390.png) and [1440](journal-submit-1440.png). After explicit confirmation in the target, both displayed the retained submission and removed preparer actions. Return, posting and reflection were exercised through Nest and PostgreSQL. Independent .NET execution, reviewer browser flows, runtime API-role verification, reversal drafts, management responses, plan membership and finalized balances remain open.

The byte-compared tracked copy passed `bun --bun run verify:affected` (250 tests and both Angular builds), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.mjs` and both T103 and T104 recipes. The original untracked duplicate skills remain untouched.

## 2026-12-15 · Linked reversal drafts

Base b092814b8acdbad014e1f4d9af03cad0d620b795, reference cc146bdf4ff9c03e74a6d7a5c76453063ddd6092. AdjustmentJournalService.CreateReversalDraftAsync swaps the posted sides. The target creates one linked draft on the same selected dataset, purpose and origin. Migration 036 checks the opposite lines against the posted revision and protects the link. A safety difference from the general .NET draft editor is that reversal amounts cannot be edited after creation. This keeps the posting and its reversal equal and opposite. Return and resubmission remain available. A reversal needs independent posting and its own reconciliation. The original posting is unchanged.

`RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed in 36.78s. Two simultaneous AJ-001-R requests returned one receipt, a second reversal was refused, and both timelines retained the exact 10.000002 correction after independent posting. Both Angular builds navigated from the original to the linked journal and compared the retained Posted revision 2 and Draft revision 1 at [390](journal-reversal-390.png) and [1440](journal-reversal-1440.png) with byte-identical screenshots. These are synthetic records served by Nest. Separate .NET persistence and management decision flows remain unverified.

The tracked copy passed `bun --bun run verify:affected` (250 tests), lint, contracts, CI workflow checks and both T103 and T104 recipes. The untracked duplicate skills remain in place.

## 2026-12-15 · Adjustment plans and immutable balances

Base 69e75349b30a9fd1474f03b0037be9cfd87bd641, source cc146bdf4ff9c03e74a6d7a5c76453063ddd6092. Migration 037 adds immutable AdjustmentPlan and AdjustedSnapshot records. The API has SELECT and INSERT. Draft creation pins up to 100 distinct posted journal revisions and exact reflection receipts for the selected dataset. An empty selection is explicit. A change to the reflection evidence invalidates prior eligibility even if the treatment returns to the same state. Finalization requires current scoped preparer authority and the exact plan review. The source and approved mapping stay separate. PostgreSQL recomputes the selected adjustments against the raw balances, checks totals and verifies the proposed hash before insertion. One plan can retain only one snapshot. Source replacement and journals from another dataset cannot silently reuse reflection decisions.

The .NET 11.0.100 comparison used the source TrialBalanceCalculator.ApplyJournal, Kernel.cs MoneyPolicy and Hashing, and the total and hash expressions from AdjustmentPlanWorkspace.Commands.cs in a disposable console project. The matrix used opening 001 amounts 0, 1, −1 and ±9999999999999.999999, opposite account a, zero Z and Å, journal amounts 0.000001, 10.000002 and 9999999999999.999999, with no journal, one journal or the journal and reversal. All 45 matched TypeScript debit, credit, applied count and ordinal SHA-256 results. Two representative hashes and failure cases are pinned in packages/server/tests/adjustment-calculation.test.ts. This comparison covers the arithmetic and result hash only.

`bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed. Synthetic QAR 2025 retained 10000000000010.000001 per side with one adjustment and 9999999999999.999999 for the unadjusted plan. Duplicate create and finalize requests returned the same results. The fixture refused repeated membership, unresolved reflection, stale revisions, authority loss, direct snapshot substitution and retained-record mutation. A later reflection change blocked reuse while preserving the old calculation.

The combined browser scenario reached HTTP 429. The plan scenario now uses its own Nest listener and signed-in synthetic session against the same disposable PostgreSQL database. Rate limits are unchanged. `RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.mjs --integration apps/api/tests/period-intake-ui.integration.ts` passed in 42.45s including both Chromium scenarios. The target recovered the draft after a lost response and reload. Both builds showed one eligible and one excluded entry and the same final hash. Matched captures cover selection [390](plan-selection-390.png) and [1440](plan-selection-1440.png), final preview [390](plan-final-390.png) and [1440](plan-final-1440.png), and retained calculation [390](plan-retained-390.png) and [1440](plan-retained-1440.png). Both builds used Nest. Separate .NET service persistence, restricted API database role, larger operational volumes, management decisions, downstream financial packages and reassessment remain open.

The initial test type check caught a nullable JSON input in the attempted snapshot substitution. With the fixture corrected, the byte-compared tracked copy passed `bun --bun run verify:affected` (252 tests), lint, contracts, CI workflow checks, parity inventory and the T103 and T104 recipes. Untracked local skills remain untouched.

## 2026-12-16 · Native adjustment journal detail

Read-only source [AccountingRecordsQuery.JournalAsync](https://github.com/nirzaf/AuditSphere/blob/bf9f44137377c850af4f750dc42fd75f71a67755/src/AuditSphereOps.Application/Accounting/AccountingRecordsQuery.cs).
`GET /api/ui/accounting/journals/{id}` returns a scoped, non-cacheable view
of one retained native period journal. It takes two repeatable-read snapshots,
rechecks current membership, effective adjustment authority, exact dataset
and retained creator, and refuses mixed revisions. Responses include the
current lines by account code and exact six-place decimal totals. They do not
include action history, reasons, review hashes or evidence references.

This is a narrower compatibility read, not a new browser journey. The Angular
screen still uses `/workspace`. The legacy source exposes JSON numeric
amounts and broader role-based posting hints. The target keeps decimal strings
and only exposes posting for an independent reviewer when the current
workspace permits it. It does not infer external management consent from an
internal approval. Management decision fields are null and export stays
disabled; imported or historic rows without native creation evidence and
their policy equivalence remain open.

Verification on local PostgreSQL 18.6 with synthetic data: the existing
period-intake integration exercised the authenticated Nest/Fastify route
through draft, submission, independent review and posting. It verified an
exact change from 10.000001 to 10.000002, refused a read-only member and an
unknown ID, and checked the complete narrow response shape. Local lint,
builds, type checks and unit tests also passed. No production, independent
.NET runtime comparison, management consent or deployment is inferred.
